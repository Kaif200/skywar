"""Pilots flown by the server. The same tactics as the single-player ones in src/combat/combat.ts."""

import math
from dataclasses import dataclass
from random import Random

from .craft import AFTERBURNER, FIRING, Craft
from .world import (
    AIRCRAFT, PLAY_RADIUS, Vec, add, angle, attitude, clamp, distance, heading_vector, length, obstacle_height, sub, wrap,
)

GUN_RANGE = 1000.0
BULLET_SPEED = 1100.0


@dataclass(frozen=True)
class Profile:
    name: str
    aircraft: str
    health: float
    speed: float
    turn: float
    # Share of rounds that hit at point-blank range.
    aim: float
    missiles: bool
    # Chance to shake off a missile with flares.
    flares: float


PROFILES = {
    "drone": Profile("Drone", "kestrel", 30, 110, 0.16, 0.0, False, 0.0),
    "fighter": Profile("Raider", "wasp", 60, 195, 0.36, 0.34, False, 0.35),
    "ace": Profile("Ace", "halberd", 120, 225, 0.47, 0.5, True, 0.65),
}


class Bot:
    """Flies one craft. `think` moves it and returns what it did with its weapons."""

    def __init__(self, craft: Craft, rng: Random, heading: float = 0.0):
        self.craft = craft
        self.rng = rng
        self.profile = PROFILES[craft.kind]
        self.heading = heading
        self.pitch = 0.0
        self.bank = 0.0
        self.speed = self.profile.speed
        self.state = "patrol"
        self.since = 0.0
        self.waypoint: Vec | None = None
        self.gun_rest = rng.uniform(1, 3)
        self.burst = 0
        self.missile_rest = rng.uniform(6, 12)
        # Who it is after, so that others can choose somebody else.
        self.prey = 0

    def place(self, pos: Vec, heading: float) -> None:
        self.heading, self.pitch, self.bank = heading, 0.0, 0.0
        self.speed = self.profile.speed
        self.craft.pos = pos
        self.craft.vel = add((0, 0, 0), heading_vector(heading, 0), self.speed)
        self.craft.quat = attitude(heading, 0, 0)
        self.waypoint = None
        self.state, self.since, self.burst = "patrol", 0.0, 0

    def _somewhere(self) -> Vec:
        r = self.rng.uniform(0, 8500)
        a = self.rng.uniform(0, 2 * math.pi)
        x, z = r * math.sin(a), r * math.cos(a)
        return (x, obstacle_height(x, z) + self.rng.uniform(500, 1400), z)

    def _set(self, state: str) -> None:
        if state != self.state:
            self.state, self.since = state, 0.0

    def think(self, now: float, dt: float, prey: Craft | None) -> tuple[int, bool]:
        """Returns the number of rounds that hit the prey, and whether to launch a missile at it."""
        c, p = self.craft, self.profile
        self.since += dt
        nose = heading_vector(self.heading, self.pitch)
        goal = self.waypoint
        speed = p.speed
        far = math.inf
        off = math.pi

        if prey and p.aim > 0:
            to = sub(prey.pos, c.pos)
            far = length(to)
            off = angle(nose, to)
            chased = far < 1300 and off > 2.18 and angle(prey.nose(), sub(c.pos, prey.pos)) < 0.44
            if self.state == "evade":
                if self.since > 3.5:
                    self._set("attack")
            elif chased and self.since > 4:
                self._set("evade")
                side = self.heading + self.rng.choice((-1, 1)) * self.rng.uniform(1.4, 2.4)
                goal = self.waypoint = add(c.pos, heading_vector(side, self.rng.uniform(-0.25, 0.4)), 3000)
            else:
                self._set("attack")
        else:
            self._set("patrol")

        if self.state == "attack" and prey:
            if far < 260:
                # After a head-on pass, extend before turning back in to avoid ramming.
                goal = add(add(c.pos, nose, 1500), (0, 300, 0))
            else:
                t = far / BULLET_SPEED
                goal = add(add(prey.pos, prey.vel, t), c.vel, -t)
            speed *= 1.25 if far > 2500 else 0.85 if far < 700 else 1.0
        elif self.state == "evade":
            speed *= 1.15
        elif goal is None or distance(c.pos, goal) < 500:
            goal = self.waypoint = self._somewhere()
        assert goal is not None
        if math.hypot(c.pos[0], c.pos[2]) > PLAY_RADIUS - 800:
            goal = (0.0, 1500.0, 0.0)

        d = sub(goal, c.pos)
        climb = math.atan2(d[1], math.hypot(d[0], d[2]))
        for t in (1.5, 4.0):
            room = c.pos[1] + c.vel[1] * t - obstacle_height(c.pos[0] + c.vel[0] * t, c.pos[2] + c.vel[2] * t)
            if room < 180:
                climb = max(climb, clamp((180 - room) / 220, 0.1, 0.9))
        turn = clamp(wrap(math.atan2(d[0], -d[2]) - self.heading) * 1.4, -1, 1)
        self.heading = wrap(self.heading + turn * p.turn * dt)
        self.pitch += clamp((clamp(climb, -0.6, 0.9) - self.pitch) * 1.6, -0.6, 0.6) * dt
        self.bank += (turn * 1.257 - self.bank) * (1 - math.exp(-2.5 * dt))
        self.speed += (speed - self.speed) * (1 - math.exp(-0.7 * dt))

        c.quat = attitude(self.heading, self.pitch, self.bank)
        c.vel = add((0, 0, 0), heading_vector(self.heading, self.pitch), self.speed)
        x, y, z = add(c.pos, c.vel, dt)
        c.pos = (x, max(y, obstacle_height(x, z) + 25), z)
        g = min(8.0, 1 / max(0.12, math.cos(self.bank)))
        c.motion = (0.8, turn * 0.6, clamp((g - 1) / 5, 0, 1), 0.0, g * 0.03, g)
        c.flags = AFTERBURNER if speed > p.speed * 1.1 else 0

        if self.state != "attack" or not prey:
            return 0, False
        hits = 0
        self.gun_rest -= dt
        self.missile_rest -= dt
        if self.burst and self.gun_rest <= 0:
            self.burst -= 1
            self.gun_rest = 0.09 if self.burst else self.rng.uniform(1.3, 2.4)
            if self.rng.random() < p.aim * (1 - far / (GUN_RANGE * 1.3)) * clamp(1.4 - off / 0.12, 0, 1):
                hits = 1
        elif not self.burst and self.gun_rest <= 0 and off < 0.12 and far < GUN_RANGE:
            self.burst = 6
        if self.burst:
            c.flags |= FIRING
        launch = p.missiles and off < 0.28 and 900 < far < 3200 and self.missile_rest <= 0
        if launch:
            self.missile_rest = self.rng.uniform(12, 18)
        return hits, launch


def new_bot(id: int, kind: str, team: int, rng: Random) -> Bot:
    p = PROFILES[kind]
    craft = Craft(id=id, name=p.name, aircraft=p.aircraft, livery="hostile", kind=kind, team=team)
    craft.max_health = craft.health = p.health
    craft.max_ammo = craft.ammo = AIRCRAFT[p.aircraft]["missiles"]
    return Bot(craft, rng)

