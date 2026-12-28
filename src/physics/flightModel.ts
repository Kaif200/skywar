import { Quaternion, Vector3 } from 'three';
import type { AircraftSpec } from '../aircraft/specs.ts';
import type { ControlInput } from '../controls/controlMapper.ts';
import { groundAt, PADS, padCoords } from '../environment/world.ts';
import { clamp, clamp01, damp, DEG, wrapAngle } from '../utils/math.ts';
import { attitudeQuaternion, forwardFrom, readAttitude, spin, toRotationVector } from './rotation.ts';

export { attitudeQuaternion, forwardFrom } from './rotation.ts';

export type FlightMode = 'arcade' | 'simulation';

const G = 9.81;
const GEAR_HEIGHT = 2.3;
const EVADE_TIME = 1.5;
const CRUISE_THROTTLE = 0.65;
const CEILING = 7500;
/** Rotation is integrated in slices no longer than this. */
const SLICE = 1 / 120;

/**
 * Two flight models behind one interface. Both hold the attitude as a quaternion
 * and turn it with an angular velocity in the jet's own frame.
 *
 * Arcade: the stick commands an attitude. A centred hand always returns to
 * level flight, turns are coordinated and gravity only affects speed.
 *
 * Simulation: the stick commands body rates. Lift depends on angle of attack,
 * so the jet must be flown through turns, bleeds energy and departs when stalled.
 */
export class FlightModel {
  position = new Vector3();
  velocity = new Vector3();
  /** Where the airframe points, including any evasive roll. */
  quaternion = new Quaternion();
  /** Angular velocity in the jet's frame, rad/s: +x pitches up, -y yaws right, -z rolls right. */
  omega = new Vector3();
  /** How hard the control surfaces are being asked to work, -1..1. */
  demand = { roll: 0, pitch: 0, yaw: 0 };
  heading = 0;
  pitch = 0;
  bank = 0;
  throttle = 0;
  afterburner = false;
  airbrake = false;
  engineOn = false;
  gearDown = false;
  landingMode = false;
  onGround = false;
  stalled = false;
  fuel = 1;
  gLoad = 1;
  alpha = 0;
  evadeTimer = 0;
  private evadeSide = 1;
  approachAssist = false;
  crash: string | null = null;
  /** Pad id when the aircraft is stopped on a strip. */
  parkedOn: string | null = null;
  spec: AircraftSpec;
  mode: FlightMode;

  /** Attitude under pilot control, without the evasive roll on top. */
  private base = new Quaternion();
  /** Heading the arcade autopilot is steering to. */
  private course = 0;
  private goal = new Quaternion();
  private command = new Vector3();
  private fwd = new Vector3();
  private tmp = new Vector3();
  private up = new Vector3();
  private right = new Vector3();
  private dq = new Quaternion();

  constructor(spec: AircraftSpec, mode: FlightMode) {
    this.spec = spec;
    this.mode = mode;
  }

  get speed() {
    return this.velocity.length();
  }
  get altitude() {
    return this.position.y;
  }
  get heightAboveGround() {
    return this.position.y - groundAt(this.position.x, this.position.z).height;
  }
  get evading() {
    return this.evadeTimer > 0;
  }
  get stallSpeed() {
    return this.spec.stallSpeed * (this.landingMode ? 0.8 : 1);
  }

  spawnAirborne(x: number, y: number, z: number, heading: number, speed = 190) {
    this.position.set(x, y, z);
    this.setAttitude(heading, 0, 0);
    forwardFrom(heading, 0, this.velocity).multiplyScalar(speed);
    this.engineOn = true;
    this.throttle = CRUISE_THROTTLE;
    this.onGround = this.gearDown = this.landingMode = false;
  }

  spawnOnPad(x: number, z: number, heading: number) {
    this.position.set(x, groundAt(x, z).height + GEAR_HEIGHT, z);
    this.setAttitude(heading, 0, 0);
    this.velocity.set(0, 0, 0);
    this.engineOn = false;
    this.throttle = 0;
    this.onGround = this.gearDown = true;
  }

  private setAttitude(heading: number, pitch: number, bank: number) {
    this.heading = this.course = wrapAngle(heading);
    this.pitch = pitch;
    this.bank = bank;
    attitudeQuaternion(heading, pitch, bank, this.base);
    this.quaternion.copy(this.base);
    this.omega.set(0, 0, 0);
  }

  /** Eases the angular velocity towards the command and turns the jet by it. */
  private rotate(dt: number, response: number, limits: { roll: number; pitch: number }) {
    const { omega, command, demand } = this;
    const push = (want: number, now: number, limit: number) => clamp((want - now) / limit + (want / limit) * 0.35, -1, 1);
    demand.pitch = damp(demand.pitch, push(command.x, omega.x, limits.pitch), 14, dt);
    demand.yaw = damp(demand.yaw, -push(command.y, omega.y, 0.5), 14, dt);
    demand.roll = damp(demand.roll, -push(command.z, omega.z, limits.roll), 14, dt);
    omega.lerp(command, 1 - Math.exp(-response * dt));
    spin(this.base, omega, dt);
    const a = readAttitude(this.base);
    this.heading = wrapAngle(a.heading);
    this.pitch = a.pitch;
    this.bank = a.bank;
  }

  startEvade() {
    if (this.onGround || this.evadeTimer > 0) return;
    this.evadeTimer = EVADE_TIME;
    this.evadeSide = this.bank < 0 ? -1 : 1;
  }

  toggleLanding() {
    if (this.onGround) return;
    this.landingMode = !this.landingMode;
    this.gearDown = this.landingMode;
  }

  step(dt: number, input: ControlInput) {
    if (this.crash || dt <= 0) return;
    this.updateEngine(dt, input);
    this.evadeTimer = Math.max(0, this.evadeTimer - dt);
    this.approachAssist = false;

    if (this.onGround) this.stepGround(dt, input);
    else {
      const n = Math.max(1, Math.ceil(dt / SLICE));
      for (let i = 0; i < n; i++) {
        if (this.mode === 'arcade') this.stepArcade(dt / n, input);
        else this.stepSimulation(dt / n, input);
      }
    }
    this.position.addScaledVector(this.velocity, dt);
    this.resolveGround();
  }

  private updateEngine(dt: number, input: ControlInput) {
    const running = this.engineOn && this.fuel > 0;
    this.airbrake = input.airbrake;
    this.afterburner = running && input.afterburner;

    if (!running) this.throttle = damp(this.throttle, 0, 2, dt);
    else if (input.afterburner) this.throttle = Math.min(1, this.throttle + dt * 0.9);
    else if (input.airbrake) this.throttle = Math.max(this.onGround ? 0 : 0.25, this.throttle - dt * 0.9);
    else if (this.landingMode && !this.onGround) {
      const target = this.stallSpeed * 1.55;
      this.throttle = damp(this.throttle, clamp(0.25 + (target - this.speed) * 0.05, 0, 1), 3, dt);
    } else if (input.throttle !== null) this.throttle = damp(this.throttle, input.throttle, 3, dt);
    else if (this.mode === 'arcade' && !this.onGround) this.throttle = damp(this.throttle, CRUISE_THROTTLE, 0.5, dt);

    this.fuel = Math.max(0, this.fuel - dt * this.throttle * (this.afterburner ? 0.0024 : 0.0007));
  }

  /** Forward acceleration from thrust and parasitic drag at a given airspeed. */
  private axialAccel(v: number) {
    const { accel, maxSpeed, afterburnerSpeed } = this.spec;
    const kd = accel / (maxSpeed * maxSpeed);
    const thin = 1 - clamp01((this.position.y - CEILING * 0.75) / (CEILING * 0.5));
    const thrust = (this.afterburner ? kd * afterburnerSpeed * afterburnerSpeed : accel * this.throttle) * thin;
    const drag = kd * v * v * (1 + (this.airbrake ? 1.4 : 0) + (this.gearDown ? 0.5 : 0));
    return thrust - drag - (this.airbrake ? 9 : 0);
  }

  /** ILS-style help: line up with the nearest strip when roughly on approach. */
  private approach(): { heading: number; height: number } | null {
    if (!this.landingMode) return null;
    for (const pad of PADS) {
      for (const flip of [0, Math.PI]) {
        const heading = wrapAngle(pad.heading + flip);
        if (Math.abs(wrapAngle(this.heading - heading)) > 65 * DEG) continue;
        const c = padCoords(pad, this.position.x, this.position.z);
        const sign = flip ? -1 : 1;
        const toThreshold = -c.along * sign - pad.length / 2;
        const cross = c.cross * sign;
        if (toThreshold > 9000 || toThreshold < -pad.length * 0.6 || Math.abs(cross) > 1200 + toThreshold * 0.4) continue;
        const aim = pad.id === 'carrier' ? 40 : 200;
        return {
          heading: heading - Math.atan2(cross, Math.max(toThreshold * 0.45, 260)),
          height: pad.height + GEAR_HEIGHT + Math.max(0, toThreshold + aim) * Math.tan(4.5 * DEG),
        };
      }
    }
    return null;
  }

  private stepArcade(dt: number, input: ControlInput) {
    const { rollRate, pitchRate, turnRate } = this.spec;
    let v = this.speed;
    const authority = clamp(v / (this.stallSpeed * 1.4), 0.25, 1);
    this.stalled = v < this.stallSpeed;

    let bankTarget = input.roll * 76 * DEG;
    let pitchTarget = input.pitch * (this.landingMode ? 22 : 52) * DEG;

    const guide = Math.abs(input.roll) < 0.35 && Math.abs(input.pitch) < 0.45 ? this.approach() : null;
    if (guide) {
      this.approachAssist = true;
      bankTarget += clamp(wrapAngle(guide.heading - this.heading) * 1.8, -0.6, 0.6);
      pitchTarget += clamp((guide.height - this.position.y) * 0.006 - 4.5 * DEG, -10 * DEG, 8 * DEG);
    }
    const ground = groundAt(this.position.x, this.position.z);
    const agl = this.position.y - ground.height - GEAR_HEIGHT;
    // Flare: arrest the sink rate just above a strip.
    if (this.landingMode && agl < 22 && (ground.surface === 'runway' || ground.surface === 'carrier'))
      pitchTarget = Math.max(pitchTarget, -(0.6 + agl * 0.16) / Math.max(v, 1));
    if (this.stalled) pitchTarget = Math.min(pitchTarget, -22 * DEG);
    if (this.position.y > CEILING) pitchTarget = Math.min(pitchTarget, -3 * DEG);

    const turn = (Math.sin(this.bank) * turnRate + input.yaw * 0.16) * authority;
    this.course = wrapAngle(this.course + turn * dt);
    // The rotation still missing between here and the commanded attitude, as one
    // turn about one axis in the jet's own frame.
    const toBody = this.dq.copy(this.base).invert();
    attitudeQuaternion(this.course, pitchTarget, bankTarget, this.goal);
    this.tmp.set(0, -turn, 0).applyQuaternion(toBody);
    toRotationVector(this.goal.premultiply(toBody), this.command);
    this.command.set(
      clamp(this.command.x * 3, -pitchRate, pitchRate) * authority + this.tmp.x,
      clamp(this.command.y * 2.6, -0.7, 0.7) * authority + this.tmp.y,
      clamp(this.command.z * 4.5, -rollRate, rollRate) * authority + this.tmp.z,
    );
    this.rotate(dt, 9, { roll: rollRate, pitch: pitchRate });

    v += (this.axialAccel(v) - G * 0.75 * Math.sin(this.pitch) - Math.abs(turn) * v * 0.045) * dt;
    v = Math.max(v, 20);

    forwardFrom(this.heading, this.pitch, this.fwd);
    // Velocity trails the nose slightly, which reads as weight.
    this.tmp.copy(this.velocity).normalize().lerp(this.fwd, 1 - Math.exp(-5 * dt)).normalize();
    this.velocity.copy(this.tmp).multiplyScalar(v);

    this.quaternion.copy(this.base);
    if (this.evading) {
      // A full roll about the nose, sliding sideways out of the line of fire.
      const t = 1 - this.evadeTimer / EVADE_TIME;
      this.quaternion.multiply(this.dq.setFromAxisAngle(this.tmp.set(0, 0, -1), 2 * Math.PI * t * t * (3 - 2 * t) * this.evadeSide));
      this.right.set(Math.cos(this.heading), 0, Math.sin(this.heading));
      this.position.addScaledVector(this.right, Math.sin(Math.PI * t) * 85 * dt * this.evadeSide);
    }
    this.gLoad = damp(this.gLoad, clamp((this.omega.x * v) / G + Math.cos(this.bank) * Math.cos(this.pitch), -3, 9.5), 5, dt);
    this.alpha = this.pitch - Math.asin(clamp(this.velocity.y / v, -1, 1));
  }

  private stepSimulation(dt: number, input: ControlInput) {
    const { rollRate, pitchRate, stallSpeed } = this.spec;
    const v = Math.max(this.speed, 1);
    this.fwd.set(0, 0, -1).applyQuaternion(this.base);
    this.up.set(0, 1, 0).applyQuaternion(this.base);
    this.right.set(1, 0, 0).applyQuaternion(this.base);

    const vf = this.velocity.dot(this.fwd);
    const alpha = Math.atan2(-this.velocity.dot(this.up), vf);
    const beta = Math.atan2(this.velocity.dot(this.right), vf);
    this.alpha = alpha;

    // Lift coefficient peaks at the critical angle, then collapses.
    const crit = 19 * DEG;
    const clMax = this.landingMode ? 2.4 : 1.6;
    const flaps = this.landingMode ? 0.35 : 0;
    let cl = clamp((alpha / crit) * 1.6 + flaps, -1.1, clMax);
    if (alpha > crit) cl = Math.max(0.45, clMax - (alpha - crit) * 5);
    this.stalled = alpha > crit * 1.05 || v < this.stallSpeed * 0.9;

    const kl = G / (1.6 * stallSpeed * stallSpeed);
    const lift = clamp(kl * v * v * cl, -4 * G, 9 * G);
    const induced = 0.055 * kl * v * v * cl * cl;
    this.gLoad = damp(this.gLoad, lift / G, 8, dt);

    // Body rates, limited to about 8 g and weakened at low airspeed.
    const authority = clamp(v / (stallSpeed * 1.5), 0.12, 1);
    const maxPitch = Math.min(pitchRate, (8 * G) / v);
    let pitchCmd = input.pitch * maxPitch * authority;
    if (alpha > crit * 0.9 && pitchCmd > 0) pitchCmd *= 0.35;
    if (this.stalled) pitchCmd -= 0.35;
    const evasive = this.evading ? ((2 * Math.PI) / EVADE_TIME) * this.evadeSide : 0;
    this.command.set(pitchCmd, -(input.yaw * 0.12 * authority + beta * 1.8), -(input.roll * rollRate * 0.75 * authority + evasive));
    this.rotate(dt, 7, { roll: rollRate, pitch: maxPitch });
    this.quaternion.copy(this.base);

    this.tmp.copy(this.velocity).divideScalar(v);
    this.velocity.addScaledVector(this.fwd, (this.axialAccel(v) + (this.spec.accel * v * v) / this.spec.maxSpeed ** 2) * dt);
    this.velocity.addScaledVector(this.tmp, -((this.spec.accel * v * v) / this.spec.maxSpeed ** 2 + induced) * dt);
    // Lift acts perpendicular to the airflow, not to the fuselage.
    this.up.addScaledVector(this.tmp, -this.up.dot(this.tmp)).normalize();
    this.velocity.addScaledVector(this.up, lift * dt);
    this.velocity.addScaledVector(this.right, -clamp(beta * kl * v * v * 1.8, -3 * G, 3 * G) * dt);
    this.velocity.y -= G * dt;
  }

  private stepGround(dt: number, input: ControlInput) {
    const ground = groundAt(this.position.x, this.position.z);
    let v = Math.max(0, this.velocity.x * Math.sin(this.heading) - this.velocity.z * Math.cos(this.heading));
    let a = this.axialAccel(v) * (this.throttle > 0.02 ? 1 : 0) - (v > 0.1 ? 0.6 : 0);
    if (this.airbrake || (this.landingMode && !this.afterburner)) a -= 13;
    // Arrestor wire on the way in, catapult on the way out.
    if (ground.surface === 'carrier') a += this.afterburner ? 26 : v > 3 ? -34 : 0;
    v = clamp(v + a * dt, 0, 400);

    const heading = this.heading + (input.roll * 0.3 + input.yaw * 0.2) * clamp01(v / 12) * (1 - clamp01(v / 160) * 0.7) * dt;
    const rotate = v > this.spec.stallSpeed * 1.08;
    const wantsUp = input.pitch > 0.12 || (this.mode === 'arcade' && v > this.spec.stallSpeed * 1.35);
    this.setAttitude(heading, damp(this.pitch, rotate && wantsUp ? 9 * DEG : 0, 3, dt), damp(this.bank, 0, 6, dt));
    // The surfaces still answer the stick on the ground, as on a real preflight check.
    this.demand.pitch = damp(this.demand.pitch, input.pitch, 8, dt);
    this.demand.roll = damp(this.demand.roll, input.roll, 8, dt);
    this.demand.yaw = damp(this.demand.yaw, input.yaw, 8, dt);
    forwardFrom(this.heading, 0, this.velocity).multiplyScalar(v);
    this.position.y = ground.height + GEAR_HEIGHT;
    this.gLoad = 1;
    this.stalled = false;
    this.parkedOn =
      v < 1 && ground.surface === 'runway' ? 'airbase' : v < 1 && ground.surface === 'carrier' ? 'carrier' : null;

    if (rotate && this.pitch > 6 * DEG) {
      this.onGround = false;
      this.landingMode = false;
      this.velocity.y = v * Math.sin(this.pitch);
      this.position.y += 0.4;
    } else if (ground.surface === 'land' && v > 45) this.crash = 'You ran off the runway';
  }

  private resolveGround() {
    const ground = groundAt(this.position.x, this.position.z);
    const floor = ground.height + (this.gearDown ? GEAR_HEIGHT : 1.4);

    if (this.onGround) {
      // Rolled off the edge of the deck.
      if (this.position.y - floor > 1.5) this.onGround = false;
      return;
    }
    if (this.gearDown && !this.landingMode && this.position.y - ground.height > 45) this.gearDown = false;
    if (this.position.y > floor) return;

    const strip = ground.surface === 'runway' || ground.surface === 'carrier';
    const sink = -this.velocity.y;
    if (strip && this.gearDown && sink < (this.mode === 'arcade' ? 16 : 9) && Math.abs(this.bank) < 24 * DEG && Math.abs(this.pitch) < 25 * DEG) {
      this.onGround = true;
      this.position.y = floor;
      return;
    }
    this.position.y = floor;
    this.crash = !strip
      ? ground.surface === 'water'
        ? 'You hit the water'
        : ground.surface === 'building'
          ? 'You hit a building'
          : 'You hit the ground'
      : !this.gearDown
        ? 'You landed without gear. Use landing mode first'
        : 'You touched down too hard';
  }
}
