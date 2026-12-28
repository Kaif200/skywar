"""What the server knows about the game world, and a little vector maths."""

import base64
import json
import math
from array import array
from pathlib import Path

_data = json.loads((Path(__file__).parent.parent / "world_data.json").read_text(encoding="utf-8"))

AIRCRAFT: dict[str, dict] = _data["aircraft"]
LIVERIES: list[str] = _data["liveries"]
PLAY_RADIUS: float = _data["playRadius"]

_size = _data["heights"]["size"]
_cells = _data["heights"]["cells"]
_heights = array("H")
_heights.frombytes(base64.b64decode(_data["heights"]["data"]))

Vec = tuple[float, float, float]
Quat = tuple[float, float, float, float]


def obstacle_height(x: float, z: float) -> float:
    """Highest thing in the 160 m cell around a point: sea, ground or rooftop."""
    i = int((x / _size + 0.5) * _cells)
    j = int((z / _size + 0.5) * _cells)
    if 0 <= i < _cells and 0 <= j < _cells:
        return _heights[j * _cells + i]
    return 0.0


def add(a: Vec, b: Vec, k: float = 1.0) -> Vec:
    return (a[0] + b[0] * k, a[1] + b[1] * k, a[2] + b[2] * k)


def sub(a: Vec, b: Vec) -> Vec:
    return (a[0] - b[0], a[1] - b[1], a[2] - b[2])


def length(a: Vec) -> float:
    return math.sqrt(a[0] * a[0] + a[1] * a[1] + a[2] * a[2])


def distance(a: Vec, b: Vec) -> float:
    return length(sub(a, b))


def unit(a: Vec) -> Vec:
    n = length(a) or 1.0
    return (a[0] / n, a[1] / n, a[2] / n)


def angle(a: Vec, b: Vec) -> float:
    n = length(a) * length(b)
    if n == 0:
        return 0.0
    return math.acos(max(-1.0, min(1.0, (a[0] * b[0] + a[1] * b[1] + a[2] * b[2]) / n)))


def turn_towards(a: Vec, b: Vec, most: float) -> Vec:
    """Turns unit vector `a` towards `b` by at most `most` radians."""
    off = angle(a, b)
    if off < 1e-5:
        return a
    k = min(1.0, most / off)
    return unit(add((a[0] * (1 - k), a[1] * (1 - k), a[2] * (1 - k)), b, k))


def segment_distance(a: Vec, b: Vec, p: Vec) -> float:
    """Distance from `p` to the line between `a` and `b`."""
    ab = sub(b, a)
    n = ab[0] ** 2 + ab[1] ** 2 + ab[2] ** 2
    ap = sub(p, a)
    t = max(0.0, min(1.0, (ap[0] * ab[0] + ap[1] * ab[1] + ap[2] * ab[2]) / n)) if n else 0.0
    return distance(add(a, ab, t), p)


def nose(q: Quat) -> Vec:
    """Direction a jet with this attitude points in. Its own axes: -z forward, +y up."""
    x, y, z, w = q
    return (-2 * (x * z + w * y), -2 * (y * z - w * x), -1 + 2 * (x * x + y * y))


def heading_vector(heading: float, pitch: float) -> Vec:
    c = math.cos(pitch)
    return (math.sin(heading) * c, math.sin(pitch), -math.cos(heading) * c)


def attitude(heading: float, pitch: float, bank: float) -> Quat:
    """The same convention as `attitudeQuaternion` in the game."""
    cy, sy = math.cos(-heading / 2), math.sin(-heading / 2)
    cx, sx = math.cos(pitch / 2), math.sin(pitch / 2)
    cz, sz = math.cos(-bank / 2), math.sin(-bank / 2)
    return (
        cy * sx * cz + sy * cx * sz,
        sy * cx * cz - cy * sx * sz,
        cy * cx * sz - sy * sx * cz,
        cy * cx * cz + sy * sx * sz,
    )


def wrap(a: float) -> float:
    return (a + math.pi) % (2 * math.pi) - math.pi


def clamp(v: float, lo: float, hi: float) -> float:
    return lo if v < lo else hi if v > hi else v
