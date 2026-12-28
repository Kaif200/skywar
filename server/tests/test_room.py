"""Match rules, played out on a simulated clock. Run with `npm run test:server`."""

import math
import sys
import unittest
from pathlib import Path
from random import Random

sys.path.insert(0, str(Path(__file__).parent.parent))

from match import protocol, world  # noqa: E402
from match.craft import FIRING  # noqa: E402
from match.protocol import Invalid  # noqa: E402
from match.room import GOAL, GRACE, PROTECTION, RESPAWN, WAVES, Room  # noqa: E402

DT = 1 / 30
WHO = {"name": "Ana", "aircraft": "kestrel", "livery": "slate"}


class Match:
    """A room with a clock and pilots that send their position like browsers do."""

    def __init__(self, mode="dogfight", people=2, bots=0, seed=1):
        self.now = 100.0
        self.quiet = False
        self.room = Room("TEST", rng=Random(seed))
        self.log: list[tuple[int | None, dict]] = []
        self.ids = [self.room.join({**WHO, "name": f"P{k}"}, self.now) for k in range(people)]
        self.host = self.ids[0]
        self.say(self.host, t="setup", mode=mode, weather="clear", hour=12, bots=bots)
        self.say(self.host, t="start")

    def say(self, i, **msg):
        self.room.handle(i, msg, self.now)
        self.collect()

    def collect(self):
        self.log += self.room.outbox
        self.room.outbox = []

    def of(self, kind):
        return [m for _, m in self.log if m["t"] == kind]

    def craft(self, i):
        return self.room.craft(i)

    def listen(self):
        """Browsers that are still there, as far as the room can tell."""
        for p in self.room.pilots.values():
            p.seen_at = self.now

    def report(self, i, pos=None, heading=0.0, flags=0):
        pos = pos or self.craft(i).pos
        q = world.attitude(heading, 0, 0)
        v = world.add((0, 0, 0), world.heading_vector(heading, 0), 200)
        self.say(i, t="s", s=[self.now * 1000, *pos, *q, *v, flags, 0.6, 0, 0, 0, 0, 1])

    def run(self, seconds, each=None):
        for _ in range(round(seconds / DT)):
            self.now += DT
            if not self.quiet:
                self.listen()
            if each:
                each()
            self.room.tick(self.now, DT)
            self.collect()

    def duel(self, gap=600.0):
        """Puts the second pilot in front of the first and waits until nobody is protected."""
        a, b = self.ids[:2]
        self.run(PROTECTION + 3.5)
        spot = (0.0, 5000.0, 0.0)
        for i in (a, b):
            self.craft(i).pos = spot
        self.report(a, spot, flags=FIRING)
        self.report(b, (0.0, 5000.0, -gap))
        return a, b


class Rules(unittest.TestCase):
    def test_maths_agrees_with_the_game(self):
        for h, p, b in [(0.3, 0.2, 0.7), (-2.0, -0.5, 1.2), (3.0, 1.2, -2.0)]:
            ahead = world.nose(world.attitude(h, p, b))
            for x, y in zip(ahead, world.heading_vector(h, p)):
                self.assertAlmostEqual(x, y, places=6)
        self.assertGreater(world.obstacle_height(-5700, 3900), 9)
        self.assertGreater(max(world.obstacle_height(x, -4000) for x in range(-4000, 4000, 160)), 600)

    def test_cannon_hits_need_a_plausible_position(self):
        m = Match()
        a, b = m.duel()
        m.say(a, t="hit", id=b, n=3)
        self.assertEqual(m.craft(b).health, 88)
        # The other one is not firing, and faces away.
        m.say(b, t="hit", id=a, n=3)
        self.assertEqual(m.craft(a).health, 100)
        # Too far away.
        m.report(b, (0.0, 5000.0, -650.0))
        m.craft(b).pos = (0.0, 5000.0, -6000.0)
        m.craft(b).past.clear()
        m.say(a, t="hit", id=b, n=3)
        self.assertEqual(m.craft(b).health, 88)

    def test_nobody_fires_faster_than_the_cannon(self):
        m = Match()
        a, b = m.duel()
        for _ in range(50):
            m.say(a, t="hit", id=b, n=12)
        self.assertGreaterEqual(m.craft(b).health, 100 - 12 * 4)

    def test_kill_respawn_and_protection(self):
        m = Match()
        a, b = m.duel()

        def shoot():
            m.report(a, flags=FIRING)
            if m.craft(b).alive:
                m.report(b)
            m.say(a, t="hit", id=b, n=2)

        m.run(3, shoot)
        down = m.of("down")
        self.assertEqual([(d["id"], d["by"], d["how"]) for d in down], [(b, a, "cannon")])
        self.assertEqual((m.craft(a).kills, m.craft(b).deaths), (1, 1))
        self.assertFalse(m.craft(b).alive)
        m.run(RESPAWN)
        self.assertTrue(m.craft(b).alive)
        self.assertEqual(m.of("spawn")[-1]["id"], b)
        m.report(a, flags=FIRING)
        health = m.craft(b).health
        m.room._hurt(m.craft(b), 50, m.craft(a), "cannon", m.now)
        self.assertEqual(m.craft(b).health, health, "fresh pilots are protected")

    def test_crash_counts_for_whoever_was_shooting(self):
        m = Match()
        a, b = m.duel()
        m.say(a, t="hit", id=b, n=5)
        m.say(b, t="crash")
        self.assertEqual((m.craft(a).kills, m.of("down")[-1]["how"]), (1, "crash"))
        m.run(RESPAWN + 1)
        m.say(b, t="crash")
        self.assertEqual(m.craft(a).kills, 1, "an old fight gives no credit")

    def test_missile_hits_and_flares_save(self):
        for evade in (False, True):
            m = Match()
            a, b = m.duel(1800)
            m.say(a, t="launch", id=b)
            self.assertEqual(len(m.of("missile")), 1)
            m.say(a, t="launch", id=b)
            self.assertEqual(len(m.of("missile")), 1, "one at a time")
            m.run(1)
            if evade:
                m.say(b, t="evade")
            m.run(9)
            self.assertEqual(len(m.of("boom")), 1)
            self.assertEqual(bool(m.of("boom")[0]["hit"]), not evade)
            self.assertEqual(m.craft(a).ammo, m.craft(a).max_ammo - 1)
            if not evade:
                self.assertEqual(m.of("hurt")[0]["health"], 55)

    def test_teleporting_is_ignored(self):
        m = Match()
        a, _ = m.duel()
        m.report(a, (9000.0, 5000.0, 0.0))
        self.assertEqual(m.craft(a).pos, (0.0, 5000.0, 0.0))
        for _ in range(20):
            m.report(a, (9000.0, 5000.0, 0.0))
        self.assertEqual(m.craft(a).pos, (9000.0, 5000.0, 0.0), "but a jet is never stuck for good")

    def test_flying_together_is_peaceful(self):
        m = Match("fly")
        a, b = m.duel()
        m.say(a, t="hit", id=b, n=5)
        m.say(a, t="launch", id=b)
        self.assertEqual((m.craft(b).health, m.of("missile")), (100, []))

    def test_teams_are_even_and_do_not_hurt_each_other(self):
        m = Match("teams", people=3, bots=3)
        crafts = list(m.room.crafts())
        self.assertEqual(sorted(c.team for c in crafts), [1, 1, 1, 2, 2, 2])
        one = [c for c in crafts if c.team == 1]
        self.assertFalse(m.room.hostile(one[0], one[1]))
        m.run(8)
        m.room._hurt(one[0], 999, next(c for c in crafts if c.team == 2), "cannon", m.now)
        self.assertEqual(m.room.team_score, {1: 0, 2: 1})

    def test_first_to_the_goal_wins(self):
        m = Match()
        a, b = m.duel()
        m.craft(a).kills = GOAL["dogfight"] - 1
        m.room._hurt(m.craft(b), 999, m.craft(a), "missile", m.now)
        m.run(0.1)
        over = m.of("over")[0]["result"]
        self.assertEqual((m.room.phase, over["winners"], over["title"]), ("results", [a], "P0 wins"))
        m.say(b, t="start")
        self.assertEqual(m.room.phase, "results", "only the host may restart")
        m.say(a, t="start")
        self.assertEqual((m.room.phase, m.craft(a).kills), ("match", 0))

    def test_waves_until_the_island_is_safe_or_everybody_is_down(self):
        m = Match("coop")

        def win():
            for b in list(m.room.bots.values()):
                if b.craft.alive and m.now - m.room.started > 8:
                    m.room._hurt(b.craft, 999, m.craft(m.host), "cannon", m.now + 60)

        m.run(200, win)
        self.assertEqual(m.of("over")[0]["result"]["title"], "The island is safe")
        self.assertEqual(m.room.wave, WAVES)

        m = Match("coop")
        lives = m.room.lives

        def lose():
            for i in m.ids:
                if m.craft(i).alive:
                    m.say(i, t="crash")

        m.run(120, lose)
        self.assertEqual(m.of("over")[0]["result"]["winners"], [])
        self.assertGreaterEqual(sum(m.craft(i).deaths for i in m.ids), lives)

    def test_bots_fight_without_leaving_the_map_or_hitting_the_ground(self):
        m = Match("dogfight", people=1, bots=6)

        def cruise():
            c = m.craft(m.host)
            if c.alive:
                x, y, z = c.pos
                h = m.now / 12
                step = world.heading_vector(h, 0)
                m.report(m.host, (x + step[0] * 200 * DT, max(y, world.obstacle_height(x, z) + 300), z + step[2] * 200 * DT), h)
            for b in m.room.bots.values():
                p = b.craft.pos
                self.assertTrue(all(math.isfinite(v) for v in p))
                self.assertLess(math.hypot(p[0], p[2]), 16000)
                self.assertGreater(p[1], world.obstacle_height(p[0], p[2]) + 20)

        m.run(240, cruise)
        self.assertGreater(len(m.of("hurt")), 10)
        self.assertGreater(sum(c.kills for c in m.room.crafts()), 0)

    def test_reconnecting_keeps_the_score_and_the_seat_expires(self):
        m = Match(people=3)
        a, b, c = m.ids
        m.craft(b).kills = 4
        token = m.room.pilots[b].token
        m.room.drop(b, m.now)
        m.run(5)
        self.assertEqual(m.room.find(token), b)
        self.assertIsNone(m.room.find("nonsense"))
        self.assertIsNone(m.room.find(None))
        m.room.rejoin(b, m.now)
        m.collect()
        self.assertTrue(m.craft(b).alive)
        self.assertEqual(m.craft(b).kills, 4)
        m.room.drop(a, m.now)
        self.assertEqual(m.room.host, b, "somebody else takes over as host")
        m.room.rejoin(a, m.now)
        self.assertEqual(m.room.host, a, "until the first one is back")
        m.room.drop(a, m.now)
        m.run(GRACE + 1)
        self.assertEqual(sorted(m.room.pilots), [b, c])

    def test_a_browser_in_the_background_leaves_the_sky_and_returns(self):
        m = Match()
        a, b = m.duel()
        m.quiet = True
        m.run(6, lambda: m.report(a))
        self.assertEqual((m.craft(a).alive, m.craft(b).alive, m.craft(b).deaths), (True, False, 0))
        m.report(b)
        m.run(0.1, lambda: m.report(a))
        self.assertTrue(m.craft(b).alive)

    def test_joining_a_match_that_is_under_way(self):
        m = Match("teams", people=1)
        late = m.room.join({**WHO, "name": "P0"}, m.now)
        m.collect()
        self.assertEqual(m.craft(late).name, "P0 2")
        self.assertEqual(m.craft(late).team, 2)
        begin = [msg for to, msg in m.log if to == late and msg["t"] == "begin"]
        self.assertEqual(len(begin), 1)
        self.assertEqual({r["id"] for r in begin[0]["roster"]}, {m.host, late})


class Messages(unittest.TestCase):
    def test_names(self):
        for given, kept in [
            ("  Ana  Li ", "Ana Li"), ("<b>x</b>\n\u202e", "<b>x</b>"), ("", "Pilot"), (None, "Pilot"), ("a" * 99, "a" * 16), ("Zoë 飞行员", "Zoë 飞行员"),
        ]:
            self.assertEqual(protocol.clean_name(given), kept)

    def test_nonsense_is_refused(self):
        good = [1000, 0, 500, 0, 0, 0, 0, 1, 0, 0, -200, 0, 0.6, 0, 0, 0, 0, 1]
        protocol.flight_state(good)
        for k, bad in [(1, math.nan), (2, math.inf), (3, "7"), (4, True), (7, 0), (8, 5000), (11, 1.5), (11, 99), (0, -1)]:
            with self.assertRaises(Invalid):
                protocol.flight_state([*good[:k], bad, *good[k + 1:]])
        for state in (None, [], good[:-1], {"a": 1}):
            with self.assertRaises(Invalid):
                protocol.flight_state(state)
        with self.assertRaises(Invalid):
            protocol.setup({"mode": "dogfight", "weather": "clear", "hour": 12, "bots": 500})
        with self.assertRaises(Invalid):
            protocol.profile({"name": "x", "aircraft": "ufo", "livery": "slate"})
        m = Match()
        for msg in ({"t": "fly"}, {}, {"t": "hit", "id": 1}, {"t": "launch", "id": -4}, {"t": "s", "s": "x"}):
            with self.assertRaises(Invalid):
                m.room.handle(m.host, msg, m.now)


if __name__ == "__main__":
    unittest.main()
