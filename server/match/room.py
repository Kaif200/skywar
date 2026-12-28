"""
One room: the lobby, the match and its rules.

Every player's own browser decides how their jet flies. The server decides
everything that players could disagree about: damage, missiles, who shot down
whom, when to come back and who won. Times are in seconds on the server's clock;
messages carry milliseconds.
"""

import math
import secrets
from dataclasses import dataclass, field
from random import Random
from typing import Any

from .bots import PROFILES, Bot, new_bot
from .craft import EVADING, FIRING, ON_GROUND, Craft
from .protocol import Invalid, flight_state, profile, setup, whole
from .world import (
    AIRCRAFT, Vec, add, angle, attitude, distance, length, nose, obstacle_height, segment_distance, sub, turn_towards, unit,
)

MAX_PILOTS = 8
SNAPSHOT_EVERY = 0.05

CANNON_DAMAGE = 4.0
CANNON_RATE = 20.0
CANNON_REACH = 2100.0
BOT_CANNON_DAMAGE = 2.5
MISSILE_DAMAGE = 45.0
MISSILE_SPEED = 560.0
MISSILE_TURN = 1.15
MISSILE_LIFE = 9.0
MISSILE_FUSE = 18.0
MISSILE_REACH = 4600.0
MISSILE_PAUSE = 3.5
RELOAD = 11.0

EVADE_TIME = 1.5
EVADE_PAUSE = 6.8
FLARE_REACH = 2600.0

RESPAWN = 5.0
PROTECTION = 4.0
CREDIT = 10.0
HEAL_AFTER = 12.0
HEAL_RATE = 4.0

SILENT = 4.0
"""A browser in the background stops flying. After this long without news its jet is taken out of the sky."""
GRACE = 20.0
"""How long a pilot who lost the connection keeps their place."""
TIME_LIMIT = 600.0
GOAL = {"dogfight": 10, "teams": 15}
WAVES = 5
TEAM_NAMES = {1: "Amber", 2: "Mint"}

FIRST_BOT = 100


@dataclass
class Pilot:
    craft: Craft
    token: str
    ready: bool = False
    connected: bool = True
    lost_at: float = 0.0
    # The last state that was accepted, for spotting impossible jumps.
    heard_at: float = 0.0
    misses: int = 0
    # The last time anything about the flight arrived, accepted or not.
    seen_at: float = 0.0
    away: bool = False


@dataclass
class Missile:
    id: int
    owner: int
    target: int
    pos: Vec
    vel: Vec
    life: float = MISSILE_LIFE
    decoyed: bool = False
    defended: bool = False


@dataclass
class Room:
    code: str
    rng: Random = field(default_factory=Random)
    host: int = 0
    phase: str = "lobby"
    setup: dict = field(default_factory=lambda: {"mode": "dogfight", "weather": "cloudy", "hour": 16.6, "bots": 2})
    pilots: dict[int, Pilot] = field(default_factory=dict)
    bots: dict[int, Bot] = field(default_factory=dict)
    missiles: dict[int, Missile] = field(default_factory=dict)
    # Messages waiting to be sent: (pilot id or None for everyone, message).
    outbox: list[tuple[int | None, dict]] = field(default_factory=list)
    started: float = 0.0
    team_score: dict[int, int] = field(default_factory=lambda: {1: 0, 2: 0})
    wave: int = 0
    next_wave: float = 0.0
    lives: int = 0
    result: dict | None = None
    _next_id: int = 1
    _next_bot: int = FIRST_BOT
    _next_missile: int = 1
    _snapshot_at: float = 0.0

    # --- Messages ---

    def tell(self, to: int | None, kind: str, **body: Any) -> None:
        self.outbox.append((to, {"t": kind, **body}))

    def describe(self) -> dict:
        return {
            "code": self.code, "host": self.host, "phase": self.phase, "setup": self.setup,
            "players": [
                {
                    "id": i, "name": p.craft.name, "aircraft": p.craft.aircraft, "livery": p.craft.livery,
                    "team": p.craft.team, "ready": p.ready, "connected": p.connected,
                }
                for i, p in self.pilots.items()
            ],
        }

    def tell_room(self) -> None:
        self.tell(None, "room", room=self.describe())

    def tell_score(self) -> None:
        crafts = [p.craft for p in self.pilots.values()]
        if self.setup["mode"] != "coop":
            crafts += [b.craft for b in self.bots.values()]
        self.tell(
            None, "score",
            table=[[c.id, c.kills, c.deaths, c.assists] for c in crafts],
            teams=[self.team_score[1], self.team_score[2]], wave=self.wave, waves=WAVES, lives=self.lives,
        )

    def roster(self) -> list[dict]:
        """Everybody in the air, as the game needs them to draw their jets."""
        return [
            {
                "id": c.id, "name": c.name, "kind": c.kind, "aircraft": c.aircraft, "livery": c.livery, "team": c.team,
                "health": round(c.health, 1), "max": c.max_health, "alive": c.alive,
            }
            for c in self.crafts()
        ]

    def tell_begin(self, to: int, now: float) -> None:
        c = self.pilots[to].craft
        self.tell(
            to, "begin", setup=self.setup, elapsed=round(now - self.started, 2), roster=self.roster(), team=c.team,
            goal=GOAL.get(self.setup["mode"], 0), limit=TIME_LIMIT if self.setup["mode"] in GOAL else 0,
            spawn=self.spawn_message(c, now),
        )

    # --- Coming and going ---

    @property
    def empty(self) -> bool:
        return not any(p.connected for p in self.pilots.values())

    @property
    def full(self) -> bool:
        return len(self.pilots) >= MAX_PILOTS

    def find(self, token: Any) -> int | None:
        if not isinstance(token, str):
            return None
        return next((i for i, p in self.pilots.items() if secrets.compare_digest(p.token.encode(), token.encode())), None)

    def join(self, who: dict, now: float) -> int:
        i = self._next_id
        self._next_id += 1
        taken = {p.craft.name for p in self.pilots.values()}
        name, n = who["name"], 2
        while name in taken:
            name = f"{who['name'][:13]} {n}"
            n += 1
        craft = Craft(id=i, name=name, aircraft=who["aircraft"], livery=who["livery"])
        self.pilots[i] = Pilot(craft=craft, token=secrets.token_urlsafe(18))
        if not self.host:
            self.host = i
        self._outfit(craft)
        if self.phase == "match":
            self._assign_team(craft)
            self.lives += 1
        self._welcome(i, now)
        return i

    def rejoin(self, i: int, now: float) -> None:
        self.pilots[i].connected = True
        self._choose_host()
        self._welcome(i, now)

    def _welcome(self, i: int, now: float) -> None:
        p = self.pilots[i]
        self.tell(i, "joined", you=i, token=p.token, room=self.describe())
        self.tell_room()
        if self.phase == "results":
            self.tell(i, "over", result=self.result)
        if self.phase != "match":
            return
        if not p.craft.alive and not self.out_of_lives:
            self._spawn(p.craft, now)
            self.tell_arrival(p.craft)
        self.tell_begin(i, now)
        self.tell_score()

    def tell_arrival(self, c: Craft) -> None:
        self.tell(None, "arrive", craft=next(r for r in self.roster() if r["id"] == c.id))

    @property
    def out_of_lives(self) -> bool:
        return self.setup["mode"] == "coop" and self.lives < 0

    def drop(self, i: int, now: float) -> None:
        """The connection broke. Their jet leaves the sky, their score waits for them."""
        p = self.pilots.get(i)
        if not p:
            return
        p.connected, p.lost_at, p.ready = False, now, False
        if self.phase == "match" and p.craft.alive:
            p.craft.alive = False
            p.craft.respawn_at = now + 1
            self.tell(None, "gone", id=i)
        self._choose_host()
        self.tell_room()

    def leave(self, i: int) -> None:
        p = self.pilots.pop(i, None)
        if not p:
            return
        self.tell(None, "gone", id=i, forever=True)
        self._choose_host()
        self.tell_room()

    def _choose_host(self) -> None:
        # Whoever has been here longest. That way a host who only reloaded the page is host again.
        self.host = min((i for i, p in self.pilots.items() if p.connected), default=min(self.pilots, default=0))

    # --- What pilots ask for ---

    def handle(self, i: int, msg: dict, now: float) -> None:
        p = self.pilots.get(i)
        if not p:
            return
        match msg.get("t"):
            case "s":
                self._heard(p, msg.get("s"), now)
            case "hit":
                self._claim(p.craft, whole(msg.get("id"), 0, 10**6), whole(msg.get("n"), 1, 12), now)
            case "launch":
                self._launch(p.craft, whole(msg.get("id"), 0, 10**6), now)
            case "evade":
                self._evade(p.craft, now)
            case "crash":
                if self.phase == "match" and p.craft.alive:
                    self._down(p.craft, None, "crash", now)
            case "profile" if self.phase != "match":
                who = profile(msg)
                others = {q.craft.name for j, q in self.pilots.items() if j != i}
                p.craft.name = p.craft.name if who["name"] in others else who["name"]
                p.craft.aircraft, p.craft.livery = who["aircraft"], who["livery"]
                self._outfit(p.craft)
                self.tell_room()
            case "ready":
                p.ready = msg.get("on") is True
                self.tell_room()
            case "setup" if i == self.host and self.phase != "match":
                self.setup = setup(msg)
                self.tell_room()
            case "start" if i == self.host and self.phase != "match":
                self.start(now)
            case "lobby" if i == self.host and self.phase != "lobby":
                self._to_lobby()
            case "profile" | "setup" | "start" | "lobby":
                pass  # Too late, or not theirs to decide.
            case _:
                raise Invalid("Unknown message")

    def _heard(self, p: Pilot, state: Any, now: float) -> None:
        stamp, pos, quat, vel, flags, motion = flight_state(state)
        c = p.craft
        p.seen_at = now
        if self.phase == "match" and p.away:
            p.away = False
            c.respawn_at = now
        if self.phase != "match" or not c.alive:
            return
        # A jet cannot be somewhere else all of a sudden. Accept it anyway if it stays there.
        if distance(pos, c.pos) > 900 * min(3.0, now - p.heard_at) + 150 and p.misses < 12:
            p.misses += 1
            return
        p.misses = 0
        p.heard_at = now
        # Trust the sender's clock only as far as it is plausible.
        c.stamp = max(c.stamp, min(now + 0.05, max(now - 1.0, stamp)))
        c.pos, c.quat, c.vel, c.motion = pos, quat, vel, motion
        c.flags = flags & ~EVADING | (EVADING if now < c.evade_until else 0)
        if flags & FIRING:
            c.fired_at = now
            c.protected_until = min(c.protected_until, now)
        c.record(now)

    # --- Weapons ---

    def crafts(self):
        for p in self.pilots.values():
            yield p.craft
        for b in self.bots.values():
            yield b.craft

    def craft(self, i: int) -> Craft | None:
        if i in self.pilots:
            return self.pilots[i].craft
        return self.bots[i].craft if i in self.bots else None

    def hostile(self, a: Craft, b: Craft) -> bool:
        mode = self.setup["mode"]
        if a.id == b.id or mode == "fly":
            return False
        return True if mode == "dogfight" else a.team != b.team

    def _claim(self, by: Craft, target_id: int, rounds: int, now: float) -> None:
        """A pilot reports cannon hits. Believed only if the jets really were placed for it."""
        target = self.craft(target_id)
        if self.phase != "match" or not target or not by.alive or not target.alive or not self.hostile(by, target):
            return
        if now - by.fired_at > 0.6 or now < target.protected_until or now < target.evade_until:
            return
        rounds = min(rounds, int(by.rounds))
        if rounds < 1 or not self._could_hit(by, target):
            return
        by.rounds -= rounds
        self._hurt(target, rounds * CANNON_DAMAGE, by, "cannon", now)

    @staticmethod
    def _could_hit(by: Craft, target: Craft) -> bool:
        """Whether the target was in front of the guns at any moment the shooter may have been looking at."""
        for _, spot, attitude_then in by.past or [(0, by.pos, by.quat)]:
            ahead = nose(attitude_then)
            for _, there, _q in target.past or [(0, target.pos, target.quat)]:
                to = sub(there, spot)
                far = length(to)
                # Up close the target fills more of the view and jumps around more.
                if far < CANNON_REACH and angle(ahead, to) < 0.2 + 40 / max(far, 40):
                    return True
        return False

    def _launch(self, by: Craft, target_id: int, now: float) -> None:
        target = self.craft(target_id)
        if self.phase != "match" or not target or not by.alive or not target.alive or not self.hostile(by, target):
            return
        to = sub(target.pos, by.pos)
        if by.flags & ON_GROUND or by.ammo < 1 or now < by.missile_ready or length(to) > MISSILE_REACH or angle(by.nose(), to) > 0.55:
            self.tell(by.id, "ammo", ammo=by.ammo)
            return
        by.ammo -= 1
        by.missile_ready = now + MISSILE_PAUSE
        by.protected_until = min(by.protected_until, now)
        self.tell(by.id, "ammo", ammo=by.ammo)
        self._fire_missile(by, target)

    def _fire_missile(self, by: Craft, target: Craft) -> None:
        ahead = by.nose()
        m = Missile(self._next_missile, by.id, target.id, add(by.pos, ahead, 8), add((0, 0, 0), ahead, length(by.vel) + 80))
        self._next_missile += 1
        self.missiles[m.id] = m
        self.tell(
            None, "missile", id=m.id, by=by.id, target=target.id,
            pos=[round(v, 1) for v in m.pos], vel=[round(v, 1) for v in m.vel],
        )

    def _evade(self, c: Craft, now: float) -> None:
        if self.phase != "match" or not c.alive or now < c.evade_ready:
            return
        c.evade_until = now + EVADE_TIME
        c.evade_ready = now + EVADE_PAUSE
        self.tell(None, "flares", id=c.id)
        for m in self.missiles.values():
            if m.target == c.id and distance(m.pos, c.pos) < FLARE_REACH:
                self._decoy(m)

    def _decoy(self, m: Missile) -> None:
        if not m.decoyed:
            m.decoyed = True
            self.tell(None, "decoy", id=m.id)

    def _hurt(self, c: Craft, amount: float, by: Craft | None, how: str, now: float) -> None:
        if not c.alive or now < c.protected_until:
            return
        c.health = max(0.0, c.health - amount)
        c.hurt_at = now
        if by:
            done, _ = c.damage.get(by.id, (0.0, 0.0))
            c.damage[by.id] = (done + amount, now)
        self.tell(None, "hurt", id=c.id, health=round(c.health, 1), by=by.id if by else 0, how=how)
        if c.health <= 0:
            self._down(c, by, how, now)

    def _down(self, c: Craft, by: Craft | None, how: str, now: float) -> None:
        """Somebody went down. Flying into a hill while being shot at counts for the one shooting."""
        c.alive = False
        c.deaths += 1
        c.respawn_at = now + RESPAWN
        recent = {i: done for i, (done, at) in c.damage.items() if now - at < CREDIT}
        if by is None and recent:
            by = self.craft(max(recent, key=recent.__getitem__))
        c.damage.clear()
        if by and by.id != c.id:
            by.kills += 1
            if by.team:
                self.team_score[by.team] += 1
            for i, done in recent.items():
                helper = self.craft(i)
                if helper and i != by.id and done >= 20:
                    helper.assists += 1
        if self.setup["mode"] == "coop" and c.kind == "pilot":
            self.lives -= 1
        again = c.kind == "pilot" and (self.setup["mode"] != "coop" or self.lives >= 0)
        self.tell(None, "down", id=c.id, by=by.id if by else 0, how=how, back=RESPAWN if again else 0)
        self.tell_score()

    # --- Match flow ---

    def _outfit(self, c: Craft) -> None:
        spec = AIRCRAFT[c.aircraft]
        c.max_health = c.health = float(spec["armor"])
        c.max_ammo = c.ammo = spec["missiles"]

    def _assign_team(self, c: Craft) -> None:
        mode = self.setup["mode"]
        if mode == "teams":
            sizes = {t: sum(1 for o in self.crafts() if o.team == t and o.id != c.id) for t in (1, 2)}
            c.team = 1 if sizes[1] <= sizes[2] else 2
        else:
            c.team = {"coop": 1}.get(mode, 0) if c.kind == "pilot" else {"coop": 2}.get(mode, 0)

    def start(self, now: float) -> None:
        self.phase = "match"
        self.started = now
        self.result = None
        self.bots.clear()
        self.missiles.clear()
        self.team_score = {1: 0, 2: 0}
        self.wave = 0
        self.next_wave = now + 6
        self.lives = 2 + len(self.pilots)
        for p in self.pilots.values():
            c = p.craft
            c.kills = c.deaths = c.assists = c.team = 0
            c.alive = False
        for p in self.pilots.values():
            self._assign_team(p.craft)
        if self.setup["mode"] in GOAL:
            for _ in range(self.setup["bots"]):
                self._add_bot(self.rng.choice(("fighter", "fighter", "ace")), now)
        for p in self.pilots.values():
            if p.connected:
                self._spawn(p.craft, now, first=True)
        self.tell_room()
        for i, p in self.pilots.items():
            if p.connected:
                self.tell_begin(i, now)
        self.tell_score()

    def _add_bot(self, kind: str, now: float) -> Craft:
        bot = new_bot(self._next_bot, kind, 0, self.rng)
        self._next_bot += 1
        self.bots[bot.craft.id] = bot
        c = bot.craft
        self._assign_team(c)
        if self.setup["mode"] != "coop":
            number_of_kind = sum(1 for b in self.bots.values() if b.craft.kind == kind)
            c.name = f"{PROFILES[kind].name} {number_of_kind}"
        if self.setup["mode"] == "teams":
            c.livery = "slate" if c.team == 1 else "fjord"
        self._spawn(c, now)
        return c

    def _spawn_point(self, c: Craft, first: bool) -> tuple[Vec, float]:
        """Dogfighters start on a ring facing inwards, teams on opposite sides, everybody else together."""
        mode = self.setup["mode"]
        middle = (-2800.0, 800.0)
        spots: list[tuple[float, float]] = []
        if mode == "dogfight" or (mode == "coop" and c.kind != "pilot"):
            spots = [(middle[0] + 5200 * math.sin(k * math.pi / 5), middle[1] + 5200 * math.cos(k * math.pi / 5)) for k in range(10)]
        elif mode == "teams":
            side = -1 if c.team == 1 else 1
            spots = [(middle[0] + side * 5600, middle[1] + (k - 3.5) * 520) for k in range(8)]
        else:
            spots = [(-2600 + (k - 3.5) * 90, 5200 + abs(k - 3.5) * 70) for k in range(8)]
        others = [o for o in self.crafts() if o.alive and o.id != c.id]

        def room(s: tuple[float, float]) -> float:
            foes = [math.hypot(o.pos[0] - s[0], o.pos[2] - s[1]) for o in others if self.hostile(c, o)]
            friends = [math.hypot(o.pos[0] - s[0], o.pos[2] - s[1]) for o in others if not self.hostile(c, o)]
            # Far from enemies, and never on top of a friend.
            return min(foes, default=9000.0) + min(400.0, min(friends, default=400.0)) * 30 + self.rng.random()

        x, z = max(spots, key=room)
        y = max(obstacle_height(x + dx, z + dz) for dx in (-160, 0, 160) for dz in (-160, 0, 160)) + 650
        if mode in ("fly", "coop") and c.kind == "pilot":
            heading = 0.0
        else:
            heading = math.atan2(middle[0] - x, -(middle[1] - z))
        return (x, y, z), heading

    def _spawn(self, c: Craft, now: float, first: bool = False) -> None:
        pos, heading = self._spawn_point(c, first)
        c.pos, c.quat = pos, attitude(heading, 0, 0)
        c.vel = add((0, 0, 0), nose(c.quat), 190)
        c.flags, c.stamp = 0, now
        c.health, c.ammo, c.reload = c.max_health, c.max_ammo, 0.0
        c.alive = True
        c.protected_until = now + PROTECTION + (3.0 if first else 0.0)
        c.evade_until = c.evade_ready = c.missile_ready = 0.0
        c.damage.clear()
        c.past.clear()
        c.record(now)
        if c.id in self.bots:
            self.bots[c.id].place(pos, heading)
        elif c.id in self.pilots:
            self.pilots[c.id].heard_at = now
            self.pilots[c.id].seen_at = now
            self.pilots[c.id].misses = 0
            self.pilots[c.id].away = False

    def spawn_message(self, c: Craft, now: float) -> dict:
        ahead = nose(c.quat)
        return {
            "id": c.id, "x": round(c.pos[0], 1), "y": round(c.pos[1], 1), "z": round(c.pos[2], 1),
            "heading": round(math.atan2(ahead[0], -ahead[2]), 4), "health": c.health, "max": c.max_health,
            "ammo": c.ammo, "safe": round(max(0.0, c.protected_until - now), 2),
        }

    def _to_lobby(self) -> None:
        self.phase = "lobby"
        self.bots.clear()
        self.missiles.clear()
        for p in self.pilots.values():
            p.ready = False
            p.craft.alive = False
            p.craft.team = 0
        self.tell_room()

    def _finish(self, title: str, detail: str, winners: list[int]) -> None:
        self.phase = "results"
        crafts = [p.craft for p in self.pilots.values()]
        if self.setup["mode"] != "coop":
            crafts += [b.craft for b in self.bots.values()]
        crafts.sort(key=lambda c: (-c.kills, c.deaths))
        self.result = {
            "title": title, "detail": detail, "winners": winners,
            "teams": [self.team_score[1], self.team_score[2]],
            "table": [
                {"id": c.id, "name": c.name, "team": c.team, "kills": c.kills, "deaths": c.deaths, "assists": c.assists, "bot": c.kind != "pilot"}
                for c in crafts
            ],
        }
        self.missiles.clear()
        for p in self.pilots.values():
            p.ready = False
        self.tell(None, "over", result=self.result)
        self.tell_room()

    # --- Time ---

    def tick(self, now: float, dt: float) -> None:
        for i, p in list(self.pilots.items()):
            if not p.connected and now - p.lost_at > GRACE:
                self.leave(i)
        if self.phase != "match":
            return
        for p in self.pilots.values():
            if p.connected and p.craft.alive and now - p.seen_at > SILENT:
                p.away, p.craft.alive, p.craft.respawn_at = True, False, math.inf
                self.tell(None, "gone", id=p.craft.id)
        for c in list(self.crafts()):
            c.rounds = min(12.0, c.rounds + CANNON_RATE * dt)
            if not c.alive:
                continue
            if c.kind == "pilot":
                if c.ammo < c.max_ammo:
                    c.reload += dt
                    if c.reload > RELOAD:
                        c.reload = 0.0
                        c.ammo += 1
                        self.tell(c.id, "ammo", ammo=c.ammo)
                if now - c.hurt_at > HEAL_AFTER and c.health < c.max_health:
                    before = c.health
                    c.health = min(c.max_health, c.health + HEAL_RATE * dt)
                    if int(before / 5) != int(c.health / 5) or c.health == c.max_health:
                        self.tell(None, "heal", id=c.id, health=round(c.health, 1))
        self._fly_bots(now, dt)
        self._fly_missiles(now, dt)
        self._respawn(now)
        if self.setup["mode"] == "coop":
            self._run_waves(now)
        self._check_end(now)
        if self.phase == "match" and now >= self._snapshot_at:
            self._snapshot_at = now + SNAPSHOT_EVERY * 0.9
            self.tell(None, "w", now=round(now * 1000), c=[c.state() for c in self.crafts() if c.alive])

    def _fly_bots(self, now: float, dt: float) -> None:
        for b in list(self.bots.values()):
            c = b.craft
            if not c.alive:
                continue
            prey = [o for o in self.crafts() if o.alive and self.hostile(c, o) and not o.flags & ON_GROUND]
            # Keep after the same one unless somebody else is much nearer.
            target = min(prey, key=lambda o: distance(o.pos, c.pos) + 300 * sum(x is not b and x.prey == o.id for x in self.bots.values()), default=None)
            b.prey = target.id if target else 0
            hits, launch = b.think(now, dt, target)
            c.stamp = now
            c.record(now)
            if c.flags & FIRING:
                c.fired_at = now
            if target and hits and now > target.evade_until:
                self._hurt(target, hits * BOT_CANNON_DAMAGE, c, "cannon", now)
            if target and launch:
                self._fire_missile(c, target)

    def _fly_missiles(self, now: float, dt: float) -> None:
        for m in list(self.missiles.values()):
            m.life -= dt
            target = self.craft(m.target)
            chased = target if target and target.alive and not m.decoyed else None
            speed = min(length(m.vel) + 260 * dt, MISSILE_SPEED)
            ahead = unit(m.vel)
            if chased:
                bot = self.bots.get(chased.id)
                if bot and not m.defended and distance(m.pos, chased.pos) < 650:
                    m.defended = True
                    if self.rng.random() < bot.profile.flares:
                        self.tell(None, "flares", id=chased.id)
                        self._decoy(m)
                        chased = None
            if chased:
                lead = add(chased.pos, chased.vel, min(2.0, distance(m.pos, chased.pos) / speed))
                ahead = turn_towards(ahead, unit(sub(lead, m.pos)), MISSILE_TURN * dt)
            before = m.pos
            m.vel = add((0, 0, 0), ahead, speed)
            m.pos = add(m.pos, m.vel, dt)
            if chased and segment_distance(before, m.pos, chased.pos) < MISSILE_FUSE:
                self._end_missile(m, chased.id)
                self._hurt(chased, MISSILE_DAMAGE if now > chased.evade_until else 10, self.craft(m.owner), "missile", now)
            elif m.life <= 0 or m.pos[1] < obstacle_height(m.pos[0], m.pos[2]) - 60:
                self._end_missile(m, 0)

    def _end_missile(self, m: Missile, hit: int) -> None:
        del self.missiles[m.id]
        self.tell(None, "boom", id=m.id, hit=hit, pos=[round(v, 1) for v in m.pos])

    def _respawn(self, now: float) -> None:
        for p in self.pilots.values():
            c = p.craft
            if not c.alive and p.connected and now >= c.respawn_at and not self.out_of_lives:
                self._spawn(c, now)
                self.tell(None, "spawn", **self.spawn_message(c, now))
        for i, b in list(self.bots.items()):
            c = b.craft
            if c.alive or now < c.respawn_at:
                continue
            if self.setup["mode"] == "coop":
                del self.bots[i]
            else:
                self._spawn(c, now)
                self.tell(None, "spawn", **self.spawn_message(c, now))

    def _run_waves(self, now: float) -> None:
        if any(b.craft.alive for b in self.bots.values()):
            self.next_wave = now + 6
            return
        if now < self.next_wave:
            return
        if self.wave >= WAVES:
            self._finish("The island is safe", f"All {WAVES} waves are down.", list(self.pilots))
            return
        self.wave += 1
        people = sum(1 for p in self.pilots.values() if p.connected)
        count = min(1 + self.wave + people // 2, 8)
        aces = max(0, self.wave - 2)
        for k in range(count):
            kind = "ace" if k < aces else "drone" if self.wave == 1 and k == 0 else "fighter"
            self.tell_arrival(self._add_bot(kind, now))
        for p in self.pilots.values():
            c = p.craft
            if c.alive:
                c.health = min(c.max_health, c.health + 30)
                self.tell(None, "heal", id=c.id, health=round(c.health, 1))
        self.tell(None, "notice", text=f"Wave {self.wave} of {WAVES}.")
        self.tell_score()

    def _check_end(self, now: float) -> None:
        mode = self.setup["mode"]
        if mode == "coop":
            if self.out_of_lives and not any(p.craft.alive for p in self.pilots.values()):
                self._finish("Shot down", f"The raiders won in wave {self.wave}.", [])
            return
        if mode not in GOAL:
            return
        out_of_time = now - self.started > TIME_LIMIT
        if mode == "dogfight":
            crafts = list(self.crafts())
            best = max((c.kills for c in crafts), default=0)
            if best < GOAL[mode] and not out_of_time:
                return
            top = [c for c in crafts if c.kills == best]
            if len(top) == 1:
                self._finish(f"{top[0].name} wins", f"{best} shot down.", [top[0].id])
            else:
                self._finish("Shared victory", f"{' and '.join(c.name for c in top[:3])} with {best} each.", [c.id for c in top])
            return
        a, b = self.team_score[1], self.team_score[2]
        if max(a, b) < GOAL[mode] and not out_of_time:
            return
        if a == b:
            self._finish("A draw", f"{a} to {b}.", [])
            return
        won = 1 if a > b else 2
        self._finish(f"{TEAM_NAMES[won]} team wins", f"{max(a, b)} to {min(a, b)}.", [c.id for c in self.crafts() if c.team == won])
