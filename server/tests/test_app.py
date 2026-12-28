"""The server as browsers see it, over real WebSocket messages."""

import json
import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parent.parent))

from fastapi.testclient import TestClient  # noqa: E402

import app as server  # noqa: E402

JOIN = {"t": "join", "v": 1, "code": None, "name": "Ana", "aircraft": "kestrel", "livery": "slate"}


def wait_for(ws, kind, tries=400):
    for _ in range(tries):
        msg = ws.receive_json()
        if msg["t"] == kind:
            return msg
    raise AssertionError(f"no {kind}")


class Server(unittest.TestCase):
    def setUp(self):
        server.hall = server.Hall()
        self.client = TestClient(server.app)
        self.client.__enter__()

    def tearDown(self):
        self.client.__exit__(None, None, None)

    def test_two_friends_meet_and_fly(self):
        with self.client.websocket_connect("/ws") as a, self.client.websocket_connect("/ws") as b:
            a.send_json(JOIN)
            seat = wait_for(a, "joined")
            code = seat["room"]["code"]
            b.send_json({**JOIN, "code": code.lower(), "name": "Ben"})
            other = wait_for(b, "joined")
            self.assertEqual([p["name"] for p in other["room"]["players"]], ["Ana", "Ben"])
            self.assertNotIn(seat["token"], json.dumps(other), "tokens stay private")
            a.send_json({"t": "setup", "mode": "fly", "weather": "clear", "hour": 9, "bots": 0})
            a.send_json({"t": "start"})
            begin = wait_for(b, "begin")
            self.assertEqual(begin["setup"]["mode"], "fly")
            world = wait_for(b, "w")
            self.assertEqual({c[0] for c in world["c"]}, {seat["you"], other["you"]})
            s = begin["spawn"]
            b.send_json({"t": "s", "s": [world["now"], s["x"] + 5, s["y"], s["z"], 0, 0, 0, 1, 0, 0, -200, 1, 1, 0, 0, 0, 0, 1]})
            for _ in range(40):
                mine = next(c for c in wait_for(a, "w")["c"] if c[0] == other["you"])
                if mine[13 - 1] == 1:
                    break
            self.assertAlmostEqual(mine[2], s["x"] + 5, places=1)
            a.send_json({"t": "ping", "c": 12.5})
            self.assertEqual(wait_for(a, "pong")["c"], 12.5)

    def test_reconnect_with_the_token(self):
        with self.client.websocket_connect("/ws") as a:
            a.send_json(JOIN)
            seat = wait_for(a, "joined")
            code = seat["room"]["code"]
            with self.client.websocket_connect("/ws") as again:
                again.send_json({**JOIN, "code": code, "token": seat["token"]})
                back = wait_for(again, "joined")
                self.assertEqual(back["you"], seat["you"])
                self.assertEqual(len(back["room"]["players"]), 1)

    def test_refusals_and_rubbish(self):
        with self.client.websocket_connect("/ws") as a:
            a.send_json({**JOIN, "code": "QQQQ"})
            self.assertEqual(wait_for(a, "refused")["reason"], "missing")
            a.send_json({**JOIN, "v": 99})
            self.assertEqual(wait_for(a, "refused")["reason"], "version")
            for text in ("{", "[]", "7", '{"t":"join","v":1,"code":null,"name":1,"aircraft":[]}', "[" * 3000):
                a.send_text(text)
                self.assertEqual(wait_for(a, "invalid"), {"t": "invalid"})
            a.send_json(JOIN)
            room = wait_for(a, "joined")["room"]["code"]
            for k in range(7):
                server.hall.rooms[room].join({"name": str(k), "aircraft": "wasp", "livery": "slate"}, 0)
            with self.client.websocket_connect("/ws") as b:
                b.send_json({**JOIN, "code": room})
                self.assertEqual(wait_for(b, "refused")["reason"], "full")

    def test_health(self):
        self.assertEqual(self.client.get("/api/health").json()["ok"], True)


if __name__ == "__main__":
    unittest.main()
