import { clamp, clamp01, damp, DEG, lerp, smoothstep } from '../utils/math.ts';
import type { AircraftSpec } from './specs.ts';

/** What the moving parts of a jet respond to. */
export interface JetMotion {
  /** Control demand from the flight model, -1..1. Right, up and right are positive. */
  roll: number;
  pitch: number;
  yaw: number;
  alpha: number;
  speed: number;
  gLoad: number;
  throttle: number;
  afterburner: boolean;
  airbrake: boolean;
  /** Gear down and flaps out. */
  landing: boolean;
  onGround: boolean;
}

export const restingMotion = (): JetMotion => ({
  roll: 0, pitch: 0, yaw: 0, alpha: 0, speed: 200, gLoad: 1, throttle: 0.6, afterburner: false, airbrake: false, landing: false, onGround: false,
});

/** Moves towards a target as fast as the actuator allows, easing in at the end. */
const drive = (now: number, want: number, rate: number, dt: number) => now + clamp((want - now) * Math.min(1, 16 * dt), -rate * dt, rate * dt);

/**
 * Positions of every moving part, driven by actuators with realistic top speeds.
 * Angles are radians. Trailing edges down, tails nose-up and panels open are positive.
 */
export class ControlSurfaces {
  aileronL = 0;
  aileronR = 0;
  flap = 0;
  slat = 0;
  stabL = 0;
  stabR = 0;
  rudder = 0;
  canard = 0;
  airbrake = 0;
  /** 0 spread, 1 swept back. */
  sweep = 0;
  /** 0 closed down for dry thrust, 1 wide open for afterburner. */
  nozzle = 0;
  /** 0 up, 1 down and locked. */
  gear = 0;
  /** Wing bending, radians, positive tips up. */
  flex = 0;

  step(dt: number, m: JetMotion, spec: AircraftSpec) {
    // Big deflections are for low speed. Fast air does the same work with less.
    const reach = lerp(1, 0.34, smoothstep(110, 330, m.speed));
    const roll = m.roll * 24 * DEG * reach;
    const pitch = m.pitch * 20 * DEG * reach;
    const droop = (m.landing ? 12 : 0) * DEG;
    this.aileronL = drive(this.aileronL, droop + roll, 110 * DEG, dt);
    this.aileronR = drive(this.aileronR, droop - roll, 110 * DEG, dt);
    this.flap = drive(this.flap, m.landing ? 34 * DEG : smoothstep(0.12, 0.3, m.alpha) * 12 * DEG, 24 * DEG, dt);
    this.slat = drive(this.slat, m.landing ? 22 * DEG : smoothstep(0.05, 0.26, m.alpha) * 25 * DEG, 40 * DEG, dt);
    // The tails help the roll by moving against each other.
    this.stabL = drive(this.stabL, -pitch + roll * 0.32, 75 * DEG, dt);
    this.stabR = drive(this.stabR, -pitch - roll * 0.32, 75 * DEG, dt);
    this.canard = drive(this.canard, pitch * 0.9 - clamp(m.alpha, -0.2, 0.35) * 0.5, 80 * DEG, dt);
    this.rudder = drive(this.rudder, clamp(m.yaw + m.roll * 0.22, -1, 1) * 26 * DEG * reach, 90 * DEG, dt);
    this.airbrake = drive(this.airbrake, m.airbrake ? 58 * DEG : 0, 75 * DEG, dt);
    this.sweep = drive(this.sweep, spec.shape.swing && !m.landing && !m.onGround ? smoothstep(170, 330, m.speed) : 0, 0.32, dt);
    this.nozzle = damp(this.nozzle, m.afterburner ? 1 : clamp01(0.42 - m.throttle * 0.5), 3.2, dt);
    this.gear = drive(this.gear, m.landing || m.onGround ? 1 : 0, 0.55, dt);
    this.flex = damp(this.flex, clamp(m.gLoad - 1, -3, 9) * 0.42 * DEG, 9, dt);
  }
}
