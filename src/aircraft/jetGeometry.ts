import { BufferAttribute, BufferGeometry, Color, CylinderGeometry, Matrix4, SphereGeometry, Vector3 } from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { clamp, lerp } from '../utils/math.ts';
import type { AircraftSpec, Livery } from './specs.ts';

type V3 = [number, number, number];

/** A moving part: it turns about `axis` through `pivot`, carried along by its parent. */
export interface Hinge {
  parent: string | null;
  pivot: Vector3;
  axis: Vector3;
}

export interface JetModel {
  /** Everything opaque, skinned so that each vertex follows exactly one hinge. */
  geometry: BufferGeometry;
  canopy: BufferGeometry;
  hinges: Map<string, Hinge>;
  exhausts: V3[];
  nozzleRadius: number;
  missile: BufferGeometry;
  hardpoints: V3[];
  /** Left and right wingtip trailing edges, in the frame of their wing hinge. */
  tips: [Vector3, Vector3];
  eye: V3;
  length: number;
}

/** Metalness, roughness and kind of surface: 0 paint, 1 bare metal, 2 rubber and dark parts, 3 light. */
type Finish = [number, number, number];
const PAINT: Finish = [0.18, 0.46, 0];
const METAL: Finish = [0.92, 0.36, 1];
const DARK: Finish = [0.1, 0.78, 2];

const PETALS = 14;

interface Section {
  z: number;
  w: number;
  h: number;
  y?: number;
  /** Superellipse exponent: 2 is round, higher is boxier. */
  n?: number;
}

const cubic = (a: number, b: number, c: number, d: number, t: number) =>
  b + 0.5 * t * (c - a + t * (2 * a - 5 * b + 4 * c - d + t * (3 * (b - c) + d - a)));

/** Adds smooth intermediate cross-sections between the given ones. */
function refine(sections: Section[], steps: number) {
  const out: Section[] = [];
  const at = (i: number) => sections[clamp(i, 0, sections.length - 1)];
  for (let i = 0; i < sections.length - 1; i++)
    for (let k = 0; k < steps; k++) {
      const t = k / steps;
      const pick = (f: (s: Section) => number) => cubic(f(at(i - 1)), f(at(i)), f(at(i + 1)), f(at(i + 2)), t);
      out.push({ z: lerp(at(i).z, at(i + 1).z, t), w: Math.max(0.01, pick((s) => s.w)), h: Math.max(0.01, pick((s) => s.h)), y: pick((s) => s.y ?? 0), n: Math.max(2, pick((s) => s.n ?? 2)) });
    }
  out.push(sections[sections.length - 1]);
  return out;
}

/** Skins a tube through superellipse cross-sections, smooth-shaded, with flat end caps. */
function loft(sections: Section[], segments = 32) {
  const pos: number[] = [];
  const idx: number[] = [];
  const ring = ({ z, w, h, y = 0, n = 2 }: Section) => {
    for (let i = 0; i < segments; i++) {
      const a = (i / segments) * Math.PI * 2;
      const c = Math.cos(a);
      const s = Math.sin(a);
      pos.push((Math.sign(c) * Math.abs(c) ** (2 / n) * w) / 2, y + (Math.sign(s) * Math.abs(s) ** (2 / n) * h) / 2, z);
    }
  };
  sections.forEach(ring);
  for (let j = 0; j < sections.length - 1; j++)
    for (let i = 0; i < segments; i++) {
      const a = j * segments + i;
      const b = j * segments + ((i + 1) % segments);
      idx.push(a, b, a + segments, b, b + segments, a + segments);
    }
  for (const [s, flip] of [[sections[0], true], [sections[sections.length - 1], false]] as const) {
    const first = pos.length / 3;
    ring(s);
    pos.push(0, s.y ?? 0, s.z);
    for (let i = 0; i < segments; i++) {
      const a = first + i;
      const b = first + ((i + 1) % segments);
      idx.push(first + segments, flip ? b : a, flip ? a : b);
    }
  }
  const g = new BufferGeometry();
  g.setAttribute('position', new BufferAttribute(new Float32Array(pos), 3));
  g.setIndex(idx);
  g.computeVertexNormals();
  return g;
}

/** Half thickness of a thin aerofoil, 0 at both edges, for chord position 0..1. */
const aerofoil = (c: number) => {
  const x = clamp(c, 0, 1);
  return 5 * (0.2969 * Math.sqrt(x) - 0.126 * x - 0.3516 * x * x + 0.2843 * x ** 3 - 0.1036 * x ** 4);
};

/**
 * Part of a flying surface between spanwise stations t0..t1 and chord positions
 * c0..c1, as a closed solid. `point` gives the mean surface and `up` its normal.
 */
function panel(point: (t: number, c: number) => Vector3, up: Vector3, thickness: (t: number) => number, t0: number, t1: number, c0: number, c1: number, nt = 6, nc = 6) {
  const pos: number[] = [];
  const idx: number[] = [];
  // Mirrored surfaces run the other way round and need their winding flipped.
  const flip = point(0, 1).sub(point(0, 0)).cross(point(1, 0).sub(point(0, 0))).dot(up) < 0;
  const tri = (a: number, b: number, c: number) => (flip ? idx.push(a, c, b) : idx.push(a, b, c));
  const at = (t: number, c: number, side: number) => point(t, c).addScaledVector(up, side * aerofoil(c) * thickness(t));
  const put = (v: Vector3) => pos.push(v.x, v.y, v.z) / 3 - 1;
  for (const side of [1, -1]) {
    const first = pos.length / 3;
    for (let i = 0; i <= nt; i++) for (let j = 0; j <= nc; j++) put(at(lerp(t0, t1, i / nt), lerp(c0, c1, j / nc), side));
    for (let i = 0; i < nt; i++)
      for (let j = 0; j < nc; j++) {
        const a = first + i * (nc + 1) + j;
        const d = a + nc + 1;
        if (side > 0) (tri(a, a + 1, d + 1), tri(a, d + 1, d));
        else (tri(a, d + 1, a + 1), tri(a, d, d + 1));
      }
  }
  const wall = (a: Vector3, b: Vector3, c: Vector3, d: Vector3) => {
    const k = put(a);
    put(b);
    put(c);
    put(d);
    tri(k, k + 1, k + 2);
    tri(k, k + 2, k + 3);
  };
  for (let i = 0; i < nt; i++) {
    const [p, q] = [lerp(t0, t1, i / nt), lerp(t0, t1, (i + 1) / nt)];
    wall(at(p, c0, -1), at(p, c0, 1), at(q, c0, 1), at(q, c0, -1));
    wall(at(p, c1, 1), at(p, c1, -1), at(q, c1, -1), at(q, c1, 1));
  }
  for (let j = 0; j < nc; j++) {
    const [p, q] = [lerp(c0, c1, j / nc), lerp(c0, c1, (j + 1) / nc)];
    wall(at(t0, p, 1), at(t0, p, -1), at(t0, q, -1), at(t0, q, 1));
    wall(at(t1, p, -1), at(t1, p, 1), at(t1, q, 1), at(t1, q, -1));
  }
  const g = new BufferGeometry();
  g.setAttribute('position', new BufferAttribute(new Float32Array(pos), 3));
  g.setIndex(idx);
  g.computeVertexNormals();
  return g;
}

export function buildJet(spec: AircraftSpec, livery: Livery): JetModel {
  const { length: L, span, sweep, tipChord, rootChord, twinEngine, twinTail, canards, swing, girth: G } = spec.shape;
  const base = new Color(livery.base);
  const shade = base.clone().multiplyScalar(0.7);
  const accent = new Color(livery.accent);
  const dark = new Color('#1d2126');
  const metal = new Color('#8a857d');
  const z = (t: number) => L * (-0.52 + 0.98 * t);

  const hinges = new Map<string, Hinge>();
  hinges.set('root', { parent: null, pivot: new Vector3(), axis: new Vector3(1, 0, 0) });
  const hinge = (name: string, parent: string, from: Vector3, to: Vector3) =>
    hinges.set(name, { parent, pivot: from.clone(), axis: to.clone().sub(from).normalize() });

  const parts: { g: BufferGeometry; color: Color; finish: Finish; bone: string }[] = [];
  const add = (g: BufferGeometry, color: Color, finish = PAINT, bone = 'root') => void parts.push({ g, color, finish, bone });

  // ── Fuselage: needle nose, cockpit hump, broad flat engine section ──
  const bodyW = (twinEngine ? 2.5 : 1.75) * G;
  add(loft(refine([
    { z: z(0.055), w: 0.34 * G, h: 0.32 * G, y: -0.1 },
    { z: z(0.14), w: 0.82 * G, h: 0.8 * G, y: -0.05 },
    { z: z(0.25), w: 1.18 * G, h: 1.18 * G, y: 0.03, n: 2.2 },
    { z: z(0.36), w: 1.36 * G, h: 1.34 * G, y: 0.08, n: 2.4 },
    { z: z(0.5), w: bodyW * 0.86, h: 1.4 * G, y: 0.05, n: 2.8 },
    { z: z(0.72), w: bodyW, h: 1.28 * G, n: 3 },
    { z: z(0.9), w: bodyW * 0.93, h: 1.04 * G, n: 3 },
    { z: z(0.955), w: bodyW * 0.84, h: 0.94 * G, n: 2.8 },
  ], 5), 40), base);
  add(loft(refine([
    { z: z(0), w: 0.03, h: 0.03, y: -0.14 }, { z: z(0.02), w: 0.15 * G, h: 0.14 * G, y: -0.125 }, { z: z(0.056), w: 0.35 * G, h: 0.33 * G, y: -0.1 },
  ], 4), 24), dark, [0.1, 0.4, 2]);
  add(new CylinderGeometry(0.012, 0.022, L * 0.05, 8).rotateX(-Math.PI / 2).translate(0, -0.14, z(-0.024)), metal, METAL);

  // Spine fairing behind the cockpit.
  add(loft(refine([
    { z: z(0.345), w: 0.66, h: 0.66, y: 0.68 * G },
    { z: z(0.42), w: 0.78 * G, h: 0.78, y: 0.68 * G },
    { z: z(0.6), w: 0.74 * G, h: 0.6, y: 0.6 * G },
    { z: z(0.88), w: 0.4 * G, h: 0.3, y: 0.46 * G },
  ], 4), 20), shade);

  // Intakes with a sloping lip and dark ducts.
  const intakeX = bodyW / 2 + 0.05 - 0.28 * G;
  for (const s of [-1, 1]) {
    add(loft(refine([
      { z: z(0.375), w: 0.7 * G, h: 0.98 * G, n: 4.5 }, { z: z(0.5), w: 0.88 * G, h: 1.08 * G, n: 4 }, { z: z(0.8), w: 0.6 * G, h: 0.8 * G, n: 3 },
    ], 4), 28).translate(s * intakeX, -0.1, 0), shade);
    add(loft([{ z: z(0.3745), w: 0.58 * G, h: 0.86 * G, n: 4.5 }, { z: z(0.3765), w: 0.58 * G, h: 0.86 * G, n: 4.5 }], 28).translate(s * intakeX, -0.1, 0), new Color('#020303'), DARK);
    // Splitter plate between the duct and the fuselage.
    add(panel((t, c) => new Vector3(s * (intakeX - 0.42 * G), lerp(-0.58, 0.4, t) * G, z(lerp(0.352, 0.43, c))), new Vector3(1, 0, 0), () => 0.05, 0, 1, 0, 1, 1, 6), shade);
  }

  // ── Wings ──
  const half = span / 2;
  const rootX = bodyW * 0.42;
  const pivotX = swing ? bodyW * 0.5 + 0.55 : rootX;
  const wingZ = z(swing ? 0.47 : 0.46);
  const wy = 0.02;
  const wingAt = (side: number) => (t: number, c: number) => {
    const le = wingZ + sweep * t;
    return new Vector3(side * lerp(swing ? pivotX - 0.5 : rootX, half, t), wy - t * 0.1, le + lerp(rootChord, tipChord, t) * c);
  };
  const up = new Vector3(0, 1, 0);
  const wingT = (t: number) => lerp(rootChord, tipChord, t) * lerp(0.058, 0.042, t);
  const tips: Vector3[] = [];
  for (const side of [-1, 1]) {
    const S = side < 0 ? 'L' : 'R';
    const at = wingAt(side);
    const wing = `wing${S}`;
    const pivot = new Vector3(side * pivotX, wy, swing ? at(0, 0.4).z : at(0, 0.45).z);
    hinges.set(wing, { parent: 'root', pivot, axis: new Vector3(0, 1, 0) });
    const p = (t0: number, t1: number, c0: number, c1: number, color: Color, bone: string, nt = 5, nc = 6) =>
      add(panel(at, up, wingT, t0, t1, c0, c1, nt, nc), color, PAINT, bone);
    p(0, 0.8, 0.13, 0.73, base, wing, 8, 8);
    p(0.8, 0.9, 0.13, 0.73, accent, wing, 2, 8);
    p(0.9, 1, 0.13, 0.73, shade, wing, 2, 8);
    p(0, 0.05, 0, 0.13, base, wing, 1, 5);
    p(0.97, 1, 0, 0.13, shade, wing, 1, 5);
    p(0, 0.05, 0.73, 1, base, wing, 1, 5);
    p(0.93, 1, 0.73, 1, shade, wing, 1, 5);
    p(0.052, 0.968, 0, 0.127, base, `slat${S}`, 6, 5);
    p(0.053, 0.5, 0.735, 1, base, `flap${S}`, 4, 5);
    p(0.505, 0.927, 0.735, 1, base, `aileron${S}`, 4, 5);
    hinge(`slat${S}`, wing, at(0.052, 0.13), at(0.968, 0.13));
    hinge(`flap${S}`, wing, at(0.053, 0.735), at(0.5, 0.735));
    hinge(`aileron${S}`, wing, at(0.505, 0.735), at(0.927, 0.735));
    // Tip rail with its navigation light.
    const tip = at(1, 0.5);
    add(new CylinderGeometry(0.055, 0.055, tipChord * 1.25, 10).rotateX(Math.PI / 2).translate(tip.x, tip.y, tip.z), shade, PAINT, wing);
    const front = at(1, 0);
    add(new SphereGeometry(0.075, 10, 8).scale(1, 1, 2).translate(front.x, front.y, front.z), new Color(side < 0 ? '#ff1c12' : '#14ff5a'), [0, 0.3, 3], wing);
    tips.push(at(1, 1).sub(pivot));

    // Leading-edge root extension, or the fixed glove the swing wing slides into.
    const glove = swing
      ? (t: number, c: number) => new Vector3(side * lerp(bodyW * 0.24, pivotX + 0.45, t), 0.05, lerp(z(lerp(0.27, 0.47, t ** 0.8)), z(lerp(0.8, 0.72, t)), c))
      : (t: number, c: number) => new Vector3(side * lerp(bodyW * 0.2, rootX + 0.75, t), lerp(0.14, wy, t), lerp(z(0.25 + 0.21 * t ** 0.75), wingZ + 1.4, c));
    add(panel(glove, up, () => (swing ? 0.36 : 0.16), 0, 1, 0, 1, 8, 8), shade);

    if (canards) {
      const canard = (t: number, c: number) => new Vector3(side * lerp(0.5, 2.1, t), lerp(0.18, 0.3, t), lerp(z(lerp(0.265, 0.345, t)), z(lerp(0.365, 0.385, t)), c));
      add(panel(canard, up, () => 0.085, 0, 1, 0, 1, 5, 7), base, PAINT, `canard${S}`);
      hinge(`canard${S}`, 'root', canard(0, 0.45), canard(0, 0.45).add(new Vector3(side, 0, 0)));
    }

    // All-moving tailplane.
    const stab = (t: number, c: number) =>
      new Vector3(side * lerp(bodyW * 0.44, bodyW * 0.44 + half * 0.52, t), -0.04 * t, z(0.93) + lerp(lerp(-1, 0.42, t), lerp(0.72, 1.02, t), c));
    if (!canards) {
      add(panel(stab, up, (t) => lerp(0.11, 0.05, t), 0, 0.84, 0, 1, 5, 8), shade, PAINT, `stab${S}`);
      add(panel(stab, up, (t) => lerp(0.11, 0.05, t), 0.84, 1, 0, 1, 2, 8), accent, PAINT, `stab${S}`);
      hinge(`stab${S}`, 'root', stab(0, 0.5), stab(0, 0.5).add(new Vector3(side, 0, 0)));
    }
  }

  // ── Fins and rudders ──
  const finH = (twinTail ? 2.2 : 2.7) * G;
  for (const side of twinTail ? [-1, 1] : [0]) {
    const lean = 0.62;
    const fin = (t: number, c: number) =>
      new Vector3(side * (bodyW * 0.42 + lean * t), 0.4 * G + finH * t, lerp(z(lerp(twinTail ? 0.7 : 0.62, twinTail ? 0.895 : 0.9, t)), z(lerp(0.935, 0.992, t)), c));
    const normal = side ? new Vector3(finH, -side * lean, 0).normalize() : new Vector3(1, 0, 0);
    const thick = (t: number) => lerp(0.17, 0.08, t);
    const bone = side < 0 ? 'rudderL' : 'rudderR';
    add(panel(fin, normal, thick, 0, 0.84, 0, 0.7, 5, 8), base);
    add(panel(fin, normal, thick, 0.84, 1, 0, 1, 2, 8), accent);
    add(panel(fin, normal, thick, 0, 0.06, 0.7, 1, 1, 4), base);
    add(panel(fin, normal, thick, 0.065, 0.835, 0.705, 1, 4, 4), base, PAINT, bone);
    hinge(bone, 'root', fin(0.065, 0.705), fin(0.835, 0.705));
    const top = fin(1, 0.9);
    add(new SphereGeometry(0.05, 8, 6).translate(top.x, top.y, top.z), new Color('#ffffff'), [0, 0.3, 3]);
  }

  // Air brake on the spine, hinged at its front edge.
  const brakeAt = (t: number, c: number) => new Vector3(lerp(-0.34, 0.34, t) * G, 0.95 * G - 0.02 * c, z(lerp(0.44, 0.555, c)));
  add(panel(brakeAt, up, () => 0.09, 0, 1, 0, 1, 3, 4), shade, PAINT, 'airbrake');
  hinge('airbrake', 'root', brakeAt(0, 0), brakeAt(1, 0));

  // ── Engines: overlapping petals round a dark liner ──
  const nozzleRadius = (twinEngine ? 0.53 : 0.68) * G;
  const exhausts: V3[] = (twinEngine ? [-bodyW * 0.235, bodyW * 0.235] : [0]).map((x) => [x, 0, z(1.012)]);
  exhausts.forEach(([x], e) => {
    const start = z(0.948);
    const reach = L * 0.066;
    add(new CylinderGeometry(nozzleRadius * 1.03, nozzleRadius * 1.06, L * 0.03, 32, 1, true).rotateX(-Math.PI / 2).translate(x, 0, z(0.945)), metal, METAL);
    for (let k = 0; k < PETALS; k++) {
      const a = (k / PETALS) * Math.PI * 2;
      const wide = (Math.PI / PETALS) * 1.12;
      const petal = (inner: number) => (t: number, c: number) => {
        const q = a + lerp(-wide, wide, t);
        const r = nozzleRadius * lerp(1, 0.86, c) * inner;
        return new Vector3(x + Math.cos(q) * r, Math.sin(q) * r, start + reach * c);
      };
      const out = new Vector3(Math.cos(a), Math.sin(a), 0);
      const bone = `petal${e}-${k}`;
      add(panel(petal(1), out, () => 0.045, 0, 1, 0, 1, 2, 4), metal, METAL, bone);
      const pivot = new Vector3(x, 0, start).addScaledVector(out, nozzleRadius);
      hinges.set(bone, { parent: 'root', pivot, axis: new Vector3(Math.sin(a), -Math.cos(a), 0) });
    }
    const liner = new CylinderGeometry(nozzleRadius * 0.84, nozzleRadius * 0.9, L * 0.06, 28, 1, true).rotateX(-Math.PI / 2).translate(x, 0, z(0.962));
    liner.setIndex(Array.from(liner.index!.array).reverse());
    add(liner, dark, [0.4, 0.6, 1]);
    add(new CylinderGeometry(nozzleRadius * 0.9, nozzleRadius * 0.9, 0.04, 28).rotateX(Math.PI / 2).translate(x, 0, z(0.935)), dark, DARK);
  });

  // ── Pylons and missiles. A missile's hinge shrinks to nothing once it is fired ──
  const missileParts = (): [BufferGeometry, Color, Finish][] => {
    const fin = (a: number) => {
      const m = new Matrix4().makeRotationZ(a);
      const blade = (z0: number, reach: number, chord: number) =>
        panel((t, c) => new Vector3(lerp(0.08, reach, t), 0, z0 + lerp(chord * 0.55 * t, chord, c)), up, () => 0.02, 0, 1, 0, 1, 1, 3).applyMatrix4(m);
      return [blade(0.72, 0.34, 0.46), blade(-0.95, 0.2, 0.24)];
    };
    return [
      [loft(refine([{ z: -1.5, w: 0.02, h: 0.02 }, { z: -1.36, w: 0.13, h: 0.13 }, { z: -1.12, w: 0.2, h: 0.2 }, { z: 1.22, w: 0.2, h: 0.2 }], 3), 16), new Color('#d8dad6'), [0.1, 0.4, 0]],
      ...[0, 1, 2, 3].flatMap((k) => fin(Math.PI / 4 + (k * Math.PI) / 2).map((g): [BufferGeometry, Color, Finish] => [g, new Color('#5b6066'), [0.3, 0.5, 0]])),
    ];
  };
  const hardpoints: V3[] = [];
  for (const t of [0.34, 0.6])
    for (const side of [1, -1]) {
      const at = wingAt(side);
      const lead = at(t, 0.15);
      const chord = at(t, 0.8).z - lead.z;
      const wing = side < 0 ? 'wingL' : 'wingR';
      add(panel((s, c) => new Vector3(lead.x, lead.y - lerp(0.02, 0.36, s), lead.z + chord * lerp(0.08 + 0.12 * s, 0.82 - 0.1 * s, c)), new Vector3(1, 0, 0), () => 0.09, 0, 1, 0, 1, 1, 5), shade, PAINT, wing);
      const spot = new Vector3(lead.x, lead.y - 0.47, lead.z + chord * 0.42);
      const bone = `store${hardpoints.length}`;
      hinges.set(bone, { parent: wing, pivot: spot, axis: up.clone() });
      for (const [g, c, f] of missileParts()) add(g.translate(spot.x, spot.y, spot.z), c, f, bone);
      hardpoints.push([spot.x, spot.y, spot.z]);
    }

  // ── Cockpit: seat, pilot and the frame round the glass ──
  const eyeZ = z(0.265);
  add(new SphereGeometry(0.17, 18, 14).translate(0, 0.76 * G, eyeZ + 0.25), new Color('#e4e2da'), [0, 0.3, 0]);
  add(new SphereGeometry(0.155, 18, 10, 0, Math.PI, 0.9, 1.1).rotateY(Math.PI).translate(0, 0.765 * G, eyeZ + 0.215), new Color('#0b0d10'), [0.9, 0.08, 2]);
  add(loft([{ z: eyeZ + 0.36, w: 0.42, h: 0.62, y: 0.6 * G, n: 4 }, { z: eyeZ + 0.55, w: 0.4, h: 0.6, y: 0.62 * G, n: 4 }], 16), dark, DARK);
  add(loft([{ z: eyeZ + 0.05, w: 0.56, h: 0.3, y: 0.42 * G, n: 3 }, { z: eyeZ + 0.36, w: 0.56, h: 0.34, y: 0.44 * G, n: 3 }], 16), new Color('#39443a'), DARK);
  const glassAt = (a: number, b: number) =>
    new Vector3(Math.sin(a) * Math.cos(b) * 0.47 * G, 0.46 * G + Math.sin(b) * 0.64 * G, eyeZ + 0.2 - Math.cos(a) * Math.cos(b) * L * 0.128);
  for (const s of [-0.34, 0.36]) {
    const bow: number[] = [];
    const idx: number[] = [];
    const n = 24;
    for (let i = 0; i <= n; i++) {
      const q = (i / n) * Math.PI;
      const r = Math.sqrt(1 - s * s);
      for (const [wide, high] of [[-0.028, 1], [0.028, 1], [0.028, 1.045], [-0.028, 1.045]])
        bow.push(Math.cos(q) * r * 0.475 * G * high, 0.46 * G + Math.sin(q) * r * 0.645 * G * high, eyeZ + 0.2 + s * L * 0.128 + wide);
    }
    for (let i = 0; i < n; i++)
      for (let k = 0; k < 4; k++) {
        const a = i * 4 + k;
        const b = i * 4 + ((k + 1) % 4);
        idx.push(a, a + 4, b, b, a + 4, b + 4);
      }
    const g = new BufferGeometry();
    g.setAttribute('position', new BufferAttribute(new Float32Array(bow), 3));
    g.setIndex(idx);
    g.computeVertexNormals();
    add(g, dark, DARK);
  }
  const canopy = new BufferGeometry();
  {
    const pos: number[] = [];
    const idx: number[] = [];
    const [na, nb] = [40, 16];
    for (let j = 0; j <= nb; j++) for (let i = 0; i <= na; i++) pos.push(...glassAt((i / na) * Math.PI * 2, (j / nb) * (Math.PI / 2)).toArray());
    for (let j = 0; j < nb; j++)
      for (let i = 0; i < na; i++) {
        const a = j * (na + 1) + i;
        idx.push(a, a + na + 1, a + 1, a + 1, a + na + 1, a + na + 2);
      }
    canopy.setAttribute('position', new BufferAttribute(new Float32Array(pos), 3));
    canopy.setIndex(idx);
    canopy.computeVertexNormals();
  }

  // ── Landing gear, folding forwards into the body ──
  const legs: [string, number, number, number][] = [['gearN', 0, z(0.24), 0.3], ['gearL', -bodyW * 0.52, z(0.66), 0.42], ['gearR', bodyW * 0.52, z(0.66), 0.42]];
  for (const [bone, x, gz, r] of legs) {
    const strut = new Color('#c9ccd0');
    add(new CylinderGeometry(0.07, 0.085, 1.7, 14).translate(x, -1.1, gz), strut, [0.5, 0.35, 1], bone);
    add(new CylinderGeometry(0.045, 0.045, 1.05, 10).rotateX(0.62).translate(x, -0.72, gz - 0.3), strut, [0.5, 0.35, 1], bone);
    add(new CylinderGeometry(r, r, 0.24, 28).rotateZ(Math.PI / 2).translate(x, -2.3 + r, gz), new Color('#0e0f11'), [0, 0.9, 2], bone);
    add(new CylinderGeometry(r * 0.52, r * 0.52, 0.26, 20).rotateZ(Math.PI / 2).translate(x, -2.3 + r, gz), strut, [0.7, 0.3, 1], bone);
    hinges.set(bone, { parent: 'root', pivot: new Vector3(x, -0.25, gz), axis: new Vector3(1, 0, 0) });
  }
  add(new SphereGeometry(0.09, 10, 8).translate(0, -1.15, z(0.24) - 0.12), new Color('#fff6e0'), [0, 0.3, 3], 'gearN');

  const bones = [...hinges.keys()];
  const paint = ({ g, color, finish, bone }: (typeof parts)[number]) => {
    g.deleteAttribute('uv');
    const n = g.attributes.position.count;
    const fill = (size: number, v: ArrayLike<number>) => {
      const a = new Float32Array(n * size);
      for (let i = 0; i < n; i++) for (let k = 0; k < size; k++) a[i * size + k] = v[k];
      return new BufferAttribute(a, size);
    };
    g.setAttribute('color', fill(3, color.toArray()));
    g.setAttribute('finish', fill(3, finish));
    g.setAttribute('skinIndex', new BufferAttribute(new Uint16Array(n * 4).map((_, i) => (i % 4 ? 0 : bones.indexOf(bone))), 4));
    g.setAttribute('skinWeight', fill(4, [1, 0, 0, 0]));
    return g;
  };
  const missile = mergeGeometries(missileParts().map(([g, color, finish]) => paint({ g, color, finish, bone: 'root' })))!;
  missile.deleteAttribute('skinIndex');
  missile.deleteAttribute('skinWeight');

  return {
    geometry: mergeGeometries(parts.map(paint))!,
    canopy, hinges, exhausts, nozzleRadius, missile, hardpoints,
    tips: [tips[0], tips[1]],
    eye: [0, 0.86 * G, eyeZ],
    length: L,
  };
}
