"""Checks what browsers send. Everything that passes is safe to use as it is."""

import math
import unicodedata
from typing import Any

from .world import AIRCRAFT, LIVERIES

VERSION = 1
MODES = ("dogfight", "teams", "coop", "fly")
WEATHERS = ("clear", "cloudy", "storm")
NAME_LENGTH = 16
MAX_BOTS = 6
# Time stamp, position, attitude, velocity, flags and six numbers for the moving parts.
STATE_LENGTH = 18


class Invalid(ValueError):
    """The message makes no sense, and the sender may be told so."""


def number(v: Any, lo: float, hi: float) -> float:
    if isinstance(v, bool) or not isinstance(v, (int, float)) or not math.isfinite(v):
        raise Invalid("Expected a number")
    if not lo <= v <= hi:
        raise Invalid("Number out of range")
    return float(v)


def whole(v: Any, lo: int, hi: int) -> int:
    if isinstance(v, bool) or not isinstance(v, int) or not lo <= v <= hi:
        raise Invalid("Expected a whole number")
    return v


def choice(v: Any, options) -> str:
    if not isinstance(v, str) or v not in options:
        raise Invalid("Unknown choice")
    return v


def clean_name(v: Any) -> str:
    """Printable text on one line, short enough for the scoreboard."""
    if not isinstance(v, str):
        return "Pilot"
    kept = "".join(c for c in unicodedata.normalize("NFKC", v[:200]) if c == " " or unicodedata.category(c)[0] in "LNPS")
    return " ".join(kept.split())[:NAME_LENGTH].strip() or "Pilot"


def profile(msg: dict) -> dict:
    return {
        "name": clean_name(msg.get("name")),
        "aircraft": choice(msg.get("aircraft"), AIRCRAFT),
        "livery": choice(msg.get("livery"), LIVERIES),
    }


def setup(msg: dict) -> dict:
    return {
        "mode": choice(msg.get("mode"), MODES),
        "weather": choice(msg.get("weather"), WEATHERS),
        "hour": number(msg.get("hour"), 0, 24),
        "bots": whole(msg.get("bots"), 0, MAX_BOTS),
    }


def flight_state(s: Any) -> tuple[float, tuple, tuple, tuple, int, tuple]:
    """Splits a state array into time (s), position, attitude, velocity, flags and motion."""
    if not isinstance(s, list) or len(s) != STATE_LENGTH:
        raise Invalid("Bad flight state")
    stamp = number(s[0], 0, 1e13) / 1000
    pos = tuple(number(v, -60000, 60000) for v in s[1:4])
    quat = tuple(number(v, -1.01, 1.01) for v in s[4:8])
    size = math.sqrt(sum(v * v for v in quat))
    if not 0.9 < size < 1.1:
        raise Invalid("Bad attitude")
    vel = tuple(number(v, -900, 900) for v in s[8:11])
    flags = whole(s[11], 0, 63)
    motion = tuple(number(v, -20, 20) for v in s[12:18])
    return stamp, pos, tuple(v / size for v in quat), vel, flags, motion
