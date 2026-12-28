/**
 * The camera crew. In flight a sprung camera follows the jet, or you sit in the
 * cockpit. In cinema mode a director cuts between moving shots that circle, chase
 * and wait for the jet, the way an aerial unit would film it. The same crew films
 * the menu, the opening of each flight and its end.
 *
 * Knows nothing about React or the renderer: feed it the jet, read back the view.
 */
import { Matrix4, Quaternion, Vector3 } from 'three';
import { attitudeQuaternion, type FlightModel } from '../physics/flightModel.ts';
import { clamp, clamp01, damp, DEG, lerp, smoothstep } from '../utils/math.ts';

export type CameraMode = 'chase' | 'cockpit' | 'cinema';
export const CAMERA_MODES: CameraMode[] = ['chase', 'cockpit', 'cinema'];

/** Length of the opening shot, seconds. */
export const OPENING = 3.6;

export interface Direction {
  flight: FlightModel;
  mode: CameraMode;
  /** `menu` films the title screen, `over` the end of a flight. */
  scene: 'menu' | 'flight' | 'over';
  /** Seconds since the flight began. */
  elapsed: number;
  shake: number;
  /** Somebody worth keeping in the picture behind the jet. */
  foe: Vector3 | null;
  /** Height of the highest thing at a point. */
  ground: (x: number, z: number) => number;
}

export type ShotName = 'orbit' | 'wing' | 'nose' | 'tail' | 'flyby' | 'long' | 'pursuit' | 'farewell';

interface Shot {
  name: ShotName;
  age: number;
  length: number;
  /** Which side of the jet, and a random number the shot may use as it likes. */
  side: number;
  seed: number;
  /** A place in the world, for shots that stand still. */
  spot: Vector3;
}

const UP = new Vector3(0, 1, 0);
const LOOK = new Matrix4();

export class CameraDirector {
  readonly position = new Vector3();
  readonly quaternion = new Quaternion();
  fov = 62;
  /** True on the frame where the picture jumps. */
  cut = true;
  /** 0..1 of the wide cinema frame. */
  bars = 0;
  focus = 100;
  aperture = 0;
  shot: Shot | null = null;

  private random: () => number;
  private recent: ShotName[] = [];
  private subject: FlightModel | null = null;
  private last = '';
  private blocked = 0;
  private time = 0;

  private want = new Quaternion();
  /** Lagging copies of the jet's attitude: one for the chase camera, one for cameras mounted near it. */
  private trail = new Quaternion();
  private mount = new Quaternion();
  private offset = new Vector3();
  private drift = new Vector3();
  private distance = 24;
  private kick = 0;
  private head = new Vector3();

  private a = new Vector3();
  private b = new Vector3();
  private up = new Vector3();
  private q = new Quaternion();

  constructor(random: () => number = Math.random) {
    this.random = random;
  }

  update(dt: number, d: Direction) {
    const { flight: f } = d;
    this.time += dt;
    this.cut = false;
    const fresh = this.subject !== f;
    const state = `${d.scene}/${d.scene === 'flight' ? d.mode : ''}`;
    const changed = state !== this.last;
    this.last = state;
    if (fresh) {
      this.subject = f;
      this.trail.copy(f.quaternion);
      this.mount.copy(f.quaternion);
      this.distance = f.spec.shape.length * 1.35;
      this.drift.set(0, 0, 0);
      this.offset.set(0, f.spec.shape.length * 0.3, this.distance).applyQuaternion(this.trail);
      this.recent = [];
    }
    if (fresh || changed) {
      this.shot = null;
      this.cut = true;
    }
    this.mount.slerp(f.quaternion, 1 - Math.exp(-7 * dt));
    // Everybody keeps working while out of the picture, so switching back never swings.
    this.follow(dt, d);

    let bars = 0;
    this.aperture = 0;
    const opening = d.scene === 'flight' && d.mode === 'chase' && d.elapsed < OPENING;
    if (d.scene === 'flight' && d.mode === 'chase') {
      this.chase(d);
      if (opening) {
        this.open(d);
        bars = 1 - smoothstep(OPENING - 1.1, OPENING - 0.1, d.elapsed);
      }
    } else if (d.scene === 'flight' && d.mode === 'cockpit' && !f.crash) this.sit(dt, d);
    else {
      this.film(dt, d);
      bars = d.scene === 'menu' ? 0 : 1;
    }
    // The opening starts on the wide frame rather than sliding into it.
    this.bars = fresh ? bars : damp(this.bars, bars, opening ? 30 : 4, dt);
  }

  // --- Chase camera ---

  /** A camera on a spring: it swings wide in turns, drops back under power and closes in under braking. */
  private follow(dt: number, d: Direction) {
    const { flight: f } = d;
    const { length } = f.spec.shape;
    // Arcade frames the horizon; simulation follows the full roll, so loops stay readable.
    if (f.mode === 'arcade') attitudeQuaternion(f.heading, f.pitch * 0.85, f.bank * 0.35, this.want);
    else this.want.copy(f.quaternion);
    this.trail.slerp(this.want, 1 - Math.exp(-(f.mode === 'arcade' ? 6 : 4.5) * dt));
    this.distance = damp(this.distance, length * 1.35 + (f.afterburner ? 7 : f.airbrake ? -4 : 0), 2.2, dt);
    this.kick = damp(this.kick, f.afterburner ? 1 : 0, f.afterburner ? 5 : 1.5, dt);

    const target = this.a.set(0, length * 0.3, this.distance).applyQuaternion(this.trail);
    // Critically damped, and stepped exactly so that slow frames cannot make it explode.
    const w = 9;
    const e = Math.exp(-w * dt);
    const x = this.b.copy(this.offset).sub(target);
    const c = this.up.copy(this.drift).addScaledVector(x, w).multiplyScalar(dt);
    this.drift.addScaledVector(c, -w).multiplyScalar(e);
    this.offset.copy(x.add(c).multiplyScalar(e)).add(target);
  }

  private chase(d: Direction) {
    const { flight: f } = d;
    const { length } = f.spec.shape;
    this.position.copy(f.position).add(this.offset);
    const s = d.shake * d.shake;
    this.position.add(this.a.set(this.wobble(1) * 1.4 * s, this.wobble(2) * 1.4 * s, 0).applyQuaternion(this.trail));
    this.keepAbove(d, 2);
    // Look a little into the turn, where the pilot wants to see.
    const lead = clamp(-f.omega.y * 0.16, -0.09, 0.09);
    this.quaternion.copy(this.trail).multiply(this.q.setFromAxisAngle(UP, -lead)).multiply(this.q.setFromAxisAngle(this.a.set(1, 0, 0), -0.06));
    this.fov = 58 + clamp01((f.speed - 150) / 230) * 20 + this.kick * 3;
    this.focus = length * 1.5;
  }

  /** The first seconds of a flight: from the nose round to the tail, landing on the chase view. */
  private open(d: Direction) {
    const { flight: f } = d;
    const { length } = f.spec.shape;
    const t = clamp01(d.elapsed / OPENING);
    const go = t * t * (3 - 2 * t);
    const angle = lerp(2.55, 0, go);
    const radius = lerp(length * 0.95, this.distance, go);
    const height = lerp(f.onGround ? 0.4 : -length * 0.05, length * 0.3, go);
    const eye = this.a.set(Math.sin(angle) * radius, height, Math.cos(angle) * radius).applyQuaternion(this.trail).add(f.position);
    const into = smoothstep(0.62, 1, t);
    this.position.copy(eye.lerp(this.position, into));
    this.keepAbove(d, 1.2);
    this.q.copy(this.quaternion);
    this.aim(this.b.set(0, length * 0.02, 0).applyQuaternion(this.trail).add(f.position), UP);
    this.quaternion.slerp(this.q, into);
    this.fov = lerp(38, this.fov, go);
    this.focus = this.position.distanceTo(f.position);
    this.aperture = 0.9 * (1 - smoothstep(0.3, 0.8, t));
  }

  // --- Cockpit ---

  private sit(dt: number, d: Direction) {
    const { flight: f } = d;
    const g = f.spec.shape;
    // The pilot's head is heavy: it sinks under g and leans into the turn.
    const load = clamp(f.gLoad - 1, -2, 7);
    this.head.lerp(this.a.set(clamp(-f.omega.y * 0.1, -0.05, 0.05), -load * 0.012, (this.kick - 0.3) * 0.03), 1 - Math.exp(-6 * dt));
    const s = d.shake * d.shake;
    this.position.set(this.head.x, 0.95 * g.girth + this.head.y, -g.length * 0.265 + this.head.z).applyQuaternion(f.quaternion).add(f.position);
    this.quaternion.copy(f.quaternion)
      .multiply(this.q.setFromAxisAngle(this.a.set(1, 0, 0), this.wobble(1) * 0.02 * s))
      .multiply(this.q.setFromAxisAngle(this.a.set(0, 0, 1), this.wobble(2) * 0.02 * s));
    this.fov = 72 + clamp01((f.speed - 180) / 220) * 10;
  }

  // --- Cinema ---

  private film(dt: number, d: Direction) {
    const { flight: f } = d;
    if (d.scene === 'over' && this.shot?.name !== 'farewell') this.start('farewell', d, 1e9);
    const s = this.shot;
    if (!s || s.age > s.length || this.blocked > 0.35 || this.gone(s, d)) this.start(this.choose(d), d);
    const shot = this.shot!;
    shot.age += dt;
    this.place(shot, d);
    this.keepAbove(d, 2.2);
    this.focus = this.position.distanceTo(f.position);
    this.blocked = this.sees(d) ? 0 : this.blocked + dt;
  }

  private gone(s: Shot, d: Direction) {
    if (s.name !== 'flyby') return false;
    const away = this.a.copy(d.flight.position).sub(s.spot);
    return away.length() > 520 && away.dot(d.flight.velocity) > 0;
  }

  /** Draws the next shot from what suits the moment, never the same one twice in a row. */
  private choose(d: Direction): ShotName {
    const { flight: f } = d;
    const height = f.position.y - d.ground(f.position.x, f.position.z);
    const near = d.foe ? d.foe.distanceTo(f.position) : Infinity;
    const odds: Record<ShotName, number> = {
      orbit: 3, wing: 2, nose: 2, tail: f.afterburner ? 3 : 1.5, long: height > 60 ? 1.6 : 0,
      // Low and fast is when standing still pays off.
      flyby: d.scene === 'menu' || f.speed < 40 ? 0 : height < 500 ? 4 : 2,
      pursuit: near < 2600 && near > 60 ? 6 : 0, farewell: 0,
    };
    if (f.crash) return 'farewell';
    if (f.speed < 30) for (const k of ['wing', 'pursuit', 'long'] as const) odds[k] = 0;
    for (const r of this.recent) odds[r] = 0;
    const names = Object.keys(odds) as ShotName[];
    let pick = this.random() * names.reduce((sum, k) => sum + odds[k], 0);
    for (const k of names) if ((pick -= odds[k]) < 0) return k;
    return 'orbit';
  }

  private start(name: ShotName, d: Direction, length = (d.scene === 'menu' ? 10 : 5) + this.random() * 4) {
    const { flight: f } = d;
    this.recent = [name, ...this.recent].slice(0, 2);
    this.blocked = 0;
    this.cut = true;
    const shot: Shot = { name, age: 0, length, side: this.random() < 0.5 ? -1 : 1, seed: this.random(), spot: new Vector3() };
    if (name === 'flyby') {
      // Wait beside the path the jet will take, slightly to one side of it.
      const { x, z } = f.velocity;
      const flat = Math.hypot(x, z) || 1;
      shot.spot.copy(f.position).addScaledVector(f.velocity, 1.5 + shot.seed * 0.5);
      shot.spot.x += (-z / flat) * shot.side * (13 + shot.seed * 16);
      shot.spot.z += (x / flat) * shot.side * (13 + shot.seed * 16);
      shot.spot.y += lerp(-9, 5, this.random());
      shot.spot.y = Math.max(shot.spot.y, d.ground(shot.spot.x, shot.spot.z) + 3);
    } else if (name === 'farewell') shot.spot.copy(this.position);
    this.shot = shot;
  }

  private place(s: Shot, d: Direction) {
    const { flight: f } = d;
    const { length: L, span } = f.spec.shape;
    const { a, b, up } = this;
    const t = s.age;
    const target = b.copy(f.position);
    up.copy(UP);
    let roll = 0;
    switch (s.name) {
      case 'orbit': {
        const angle = -f.heading + s.seed * 6.28 + s.side * t * 0.24;
        const r = L * (1.55 + 0.5 * Math.sin(s.seed * 9 + t * 0.21));
        a.set(Math.sin(angle) * r, L * (0.16 + 0.42 * Math.sin(s.seed * 5 + t * 0.3)), Math.cos(angle) * r).add(f.position);
        this.fov = 40;
        this.aperture = 0.35;
        break;
      }
      case 'wing':
        a.set(s.side * span * 0.72, 1 + 0.4 * Math.sin(t * 0.4), L * (0.34 - t * 0.018)).applyQuaternion(this.mount).add(f.position);
        target.set(s.side * span * 0.05, 0.4, -L * 0.42).applyQuaternion(this.mount).add(f.position);
        up.applyQuaternion(this.mount);
        this.fov = 58;
        this.aperture = 0.25;
        break;
      case 'nose':
        a.set(s.side * (2.5 + t * 0.35), 0.6 + t * 0.16, -L * (1.25 + t * 0.03)).applyQuaternion(this.mount).add(f.position);
        up.applyQuaternion(this.mount).lerp(UP, 0.4);
        this.fov = 42;
        this.aperture = 0.7;
        break;
      case 'tail':
        a.set(s.side * (4.5 - t * 0.5), -1.2 + t * 0.22, L * (1.02 + t * 0.04)).applyQuaternion(this.mount).add(f.position);
        target.set(0, 0.2, -L * 0.1).applyQuaternion(this.mount).add(f.position);
        up.applyQuaternion(this.mount).lerp(UP, 0.5);
        this.fov = 50;
        this.aperture = 0.3;
        break;
      case 'flyby': {
        a.copy(s.spot);
        // The operator zooms to hold the jet and is always a touch late.
        const away = a.distanceTo(f.position);
        target.addScaledVector(f.velocity, -0.02);
        this.fov = clamp((2 * Math.atan((L * 0.85) / Math.max(away, 1))) / DEG, 13, 66);
        roll = this.wobble(4) * 0.006;
        break;
      }
      case 'long': {
        const angle = -f.heading + s.side * (1.15 + s.seed * 0.9) + t * 0.02;
        const r = 230 + s.seed * 150;
        a.set(Math.sin(angle) * r, 34 * (s.seed - 0.35), Math.cos(angle) * r).add(f.position);
        this.fov = lerp(8.5, 5.6, clamp01(t / 7));
        this.aperture = 1.6;
        // At this focal length every breath of the operator shows.
        target.x += this.slow(1) * 0.9;
        target.y += this.slow(2) * 0.7;
        break;
      }
      case 'pursuit': {
        const line = up.copy(d.foe ?? f.position).sub(f.position);
        const away = Math.max(line.length(), 1);
        line.divideScalar(away);
        a.copy(f.position).addScaledVector(line, -L * 1.5);
        a.y += L * 0.24;
        a.x += -line.z * s.side * L * 0.42;
        a.z += line.x * s.side * L * 0.42;
        target.addScaledVector(line, Math.min(away, 90));
        up.copy(UP);
        this.fov = 46;
        break;
      }
      case 'farewell': {
        // Let the jet go, or rise slowly from where it fell.
        const angle = s.seed * 6.28 + t * 0.16 * s.side;
        const r = f.crash ? 90 + t * 7 : L * 2.1 + t * 5;
        a.set(Math.sin(angle) * r, f.crash ? 26 + t * 3.5 : L * 0.35 + t * 1.2, Math.cos(angle) * r).add(f.position);
        this.fov = f.crash ? 44 : 40;
        break;
      }
    }
    this.position.copy(a);
    const shake = d.shake * d.shake * (s.name === 'long' ? 0 : 0.5);
    this.position.x += this.wobble(1) * shake;
    this.position.y += this.wobble(2) * shake;
    this.aim(target, up);
    if (roll) this.quaternion.multiply(this.q.setFromAxisAngle(this.a.set(0, 0, 1), roll));
  }

  // --- Helpers ---

  private aim(target: Vector3, up: Vector3) {
    this.quaternion.setFromRotationMatrix(LOOK.lookAt(this.position, target, up));
  }

  private keepAbove(d: Direction, by: number) {
    this.position.y = Math.max(this.position.y, d.ground(this.position.x, this.position.z) + by);
  }

  /** Whether a mountain or a building stands between the camera and the jet. */
  private sees(d: Direction) {
    for (let k = 1; k < 8; k++) {
      this.a.copy(this.position).lerp(d.flight.position, k / 8);
      if (this.a.y < d.ground(this.a.x, this.a.z)) return d.flight.onGround || !!d.flight.crash;
    }
    return true;
  }

  private wobble(k: number) {
    return (Math.sin(this.time * 61 + k * 9) + Math.sin(this.time * 97 + k * 23)) * 0.5;
  }
  private slow(k: number) {
    return (Math.sin(this.time * 1.7 + k * 5) + Math.sin(this.time * 2.9 + k * 11) * 0.6) * 0.6;
  }
}
