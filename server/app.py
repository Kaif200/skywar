"""
Sky Warriors AI, multiplayer server.

FastAPI serves one WebSocket (`/ws`), a health check, and the built game from
`dist` when there is one. No video ever comes here: browsers read the hand
gestures themselves and send only where their jet is.
"""

import asyncio
import json
import logging
import secrets
import time
from contextlib import asynccontextmanager
from pathlib import Path

from fastapi import FastAPI, WebSocket, WebSocketDisconnect
from fastapi.staticfiles import StaticFiles

from match.protocol import VERSION, Invalid, profile
from match.room import Room

log = logging.getLogger("uvicorn.error")

TICK = 1 / 30
MAX_ROOMS = 40
MAX_CONNECTIONS = 400
MAX_MESSAGE = 4096
# Messages a browser may send: a steady rate and a short burst.
RATE, BURST = 60.0, 150.0
# Letters that are hard to mistake for each other when read out loud.
LETTERS = "ABCDEFGHJKLMNPQRSTUVWXYZ"
JOIN_WITHIN = 20.0
SILENCE = 30.0
KEEP_EMPTY = 25.0
MAX_BACKLOG = 600

clock = time.monotonic


class Line:
    """One connection. Sends in order, but only ever the newest snapshot, so a slow network never falls behind."""

    def __init__(self, socket: WebSocket):
        self.socket = socket
        self.waiting: list[str] = []
        self.snapshot: str | None = None
        self.news = asyncio.Event()
        self.broken = False

    def send(self, text: str, snapshot: bool = False) -> None:
        if snapshot:
            self.snapshot = text
        else:
            self.waiting.append(text)
            if len(self.waiting) > MAX_BACKLOG:
                self.broken = True
        self.news.set()

    async def pump(self) -> None:
        while not self.broken:
            await self.news.wait()
            self.news.clear()
            texts, self.waiting = self.waiting, []
            if self.snapshot:
                texts.append(self.snapshot)
                self.snapshot = None
            for text in texts:
                await self.socket.send_text(text)
        await self.socket.close(1013)


class Hall:
    """All rooms, and which connection belongs to which pilot."""

    def __init__(self) -> None:
        self.rooms: dict[str, Room] = {}
        self.lines: dict[tuple[str, int], Line] = {}
        self.empty_since: dict[str, float] = {}
        self.connections = 0

    def open_room(self) -> Room | None:
        if len(self.rooms) >= MAX_ROOMS:
            return None
        while (code := "".join(secrets.choice(LETTERS) for _ in range(4))) in self.rooms:
            pass
        self.rooms[code] = Room(code)
        return self.rooms[code]

    def flush(self, room: Room) -> None:
        out, room.outbox = room.outbox, []
        for to, msg in out:
            text = json.dumps(msg, separators=(",", ":"), allow_nan=False)
            for i in [to] if to is not None else list(room.pilots):
                if line := self.lines.get((room.code, i)):
                    line.send(text, snapshot=msg["t"] == "w")

    def tick(self, now: float, dt: float) -> None:
        for code, room in list(self.rooms.items()):
            try:
                room.tick(now, dt)
            except Exception:
                # One broken match must not stop the others.
                log.exception("Room %s failed and was closed", code)
                room.tell(None, "refused", reason="broken", text="Something went wrong in this room. Please open a new one.")
                self.flush(room)
                self.close(code)
                continue
            self.flush(room)
            if not room.empty:
                self.empty_since.pop(code, None)
            elif now - self.empty_since.setdefault(code, now) > KEEP_EMPTY:
                self.close(code)

    def close(self, code: str) -> None:
        self.rooms.pop(code, None)
        self.empty_since.pop(code, None)
        for key in [k for k in self.lines if k[0] == code]:
            del self.lines[key]

    async def run(self) -> None:
        last = clock()
        while True:
            await asyncio.sleep(max(0.0, TICK - (clock() - last)))
            now = clock()
            # After a hiccup, carry on from here instead of racing to catch up.
            self.tick(now, min(0.1, now - last))
            last = now


hall = Hall()


@asynccontextmanager
async def lifespan(_: FastAPI):
    heart = asyncio.create_task(hall.run())
    yield
    heart.cancel()


app = FastAPI(title="Sky Warriors AI", docs_url=None, redoc_url=None, openapi_url=None, lifespan=lifespan)


@app.get("/api/health")
def health() -> dict:
    return {"ok": True, "version": VERSION, "rooms": len(hall.rooms)}


def enter(msg: dict, line: Line, now: float) -> tuple[Room, int] | dict:
    """Handles the first message. Returns the seat, or why there is none."""

    def refuse(reason: str, text: str) -> dict:
        return {"t": "refused", "reason": reason, "text": text}

    if msg.get("t") != "join" or msg.get("v") != VERSION:
        return refuse("version", "The game has been updated. Reload the page.")
    who = profile(msg)
    code = msg.get("code")
    if code is None:
        room = hall.open_room()
        if not room:
            return refuse("busy", "All rooms are taken. Try again in a few minutes.")
    else:
        room = hall.rooms.get(code.upper()) if isinstance(code, str) else None
        if not room:
            return refuse("missing", "There is no room with that code.")
        seat = room.find(msg.get("token"))
        if seat is not None:
            if old := hall.lines.pop((room.code, seat), None):
                old.broken = True
                old.news.set()
            hall.lines[(room.code, seat)] = line
            room.rejoin(seat, now)
            return room, seat
        if room.full:
            return refuse("full", "That room is full.")
    # The seat number is not known yet, so messages wait in the room until it is.
    seat = room.join(who, now)
    hall.lines[(room.code, seat)] = line
    return room, seat


@app.websocket("/ws")
async def play(socket: WebSocket) -> None:
    if hall.connections >= MAX_CONNECTIONS:
        await socket.close(1013)
        return
    await socket.accept()
    hall.connections += 1
    line = Line(socket)
    pump = asyncio.create_task(line.pump())
    room: Room | None = None
    seat = 0
    gone = False
    allowance, last = BURST, clock()
    try:
        while True:
            text = await asyncio.wait_for(socket.receive_text(), SILENCE if room else JOIN_WITHIN)
            now = clock()
            allowance = min(BURST, allowance + (now - last) * RATE) - 1
            last = now
            if allowance < 0 or len(text) > MAX_MESSAGE:
                await socket.close(1008)
                break
            try:
                msg = json.loads(text)
                if not isinstance(msg, dict):
                    raise Invalid("Expected an object")
                if msg.get("t") == "ping":
                    line.send(json.dumps({"t": "pong", "c": msg.get("c") if isinstance(msg.get("c"), (int, float)) else 0, "s": round(now * 1000, 1)}))
                elif not room:
                    seated = enter(msg, line, now)
                    if isinstance(seated, dict):
                        line.send(json.dumps(seated))
                    else:
                        room, seat = seated
                        hall.flush(room)
                elif hall.lines.get((room.code, seat)) is not line:
                    break  # The same pilot came back on another connection, or the room closed.
                elif msg.get("t") == "leave":
                    gone = True
                    break
                else:
                    room.handle(seat, msg, now)
                    hall.flush(room)
            except (Invalid, ValueError, RecursionError):
                line.send('{"t":"invalid"}')
    except (WebSocketDisconnect, TimeoutError, RuntimeError):
        pass
    finally:
        hall.connections -= 1
        pump.cancel()
        if room and hall.lines.get((room.code, seat)) is line:
            del hall.lines[(room.code, seat)]
            if gone:
                room.leave(seat)
            else:
                room.drop(seat, clock())
            hall.flush(room)
        try:
            await socket.close()
        except RuntimeError:
            pass


# The built game, so that one server is enough to play with friends.
dist = Path(__file__).parent.parent / "dist"
if dist.is_dir():
    app.mount("/", StaticFiles(directory=dist, html=True), name="game")
