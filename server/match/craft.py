"""One jet in the air, flown by a person or by the server."""

from collections import deque
from dataclasses import dataclass, field

from .world import Quat, Vec, nose

# Bits of the flags field. The same numbers are in src/net/protocol.ts.
AFTERBURNER = 1
AIRBRAKE = 2
LANDING = 4
ON_GROUND = 8
EVADING = 16
FIRING = 32


@dataclass
class Craft:
    id: int
    name: str
    aircraft: str
    livery: str
    kind: str = "pilot"
    team: int = 0

    pos: Vec = (0.0, 3000.0, 0.0)
    quat: Quat = (0.0, 0.0, 0.0, 1.0)
    vel: Vec = (0.0, 0.0, 0.0)
    flags: int = 0
    # Throttle, roll, pitch and yaw demand, angle of attack, g.
    motion: tuple[float, ...] = (0.6, 0.0, 0.0, 0.0, 0.0, 1.0)
    stamp: float = 0.0
    # Where it was over the last second, for judging shots aimed at an older picture.
    past: deque[tuple[float, Vec, Quat]] = field(default_factory=lambda: deque(maxlen=26))

    max_health: float = 100.0
    health: float = 100.0
    alive: bool = False
    respawn_at: float = 0.0
    protected_until: float = 0.0
    evade_until: float = 0.0
    evade_ready: float = 0.0
    fired_at: float = -9.0
    hurt_at: float = -99.0
    # Rounds that may still be claimed as hits; refills at the cannon's rate.
    rounds: float = 10.0
    ammo: int = 6
    max_ammo: int = 6
    reload: float = 0.0
    missile_ready: float = 0.0
    # Who did how much damage, and when last.
    damage: dict[int, tuple[float, float]] = field(default_factory=dict)

    kills: int = 0
    deaths: int = 0
    assists: int = 0

    def record(self, now: float) -> None:
        self.past.append((now, self.pos, self.quat))

    def nose(self) -> Vec:
        return nose(self.quat)

    def state(self) -> list:
        """The wire form used in snapshots. Order as in src/net/protocol.ts."""
        r = round
        return [
            self.id, r(self.stamp * 1000),
            *(r(v, 2) for v in self.pos), *(r(v, 4) for v in self.quat), *(r(v, 1) for v in self.vel),
            self.flags, *(r(v, 2) for v in self.motion),
        ]
