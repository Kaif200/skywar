import { clamp } from '../utils/math.ts';

/** Exponential smoothing with a time constant, so it behaves the same at any FPS. */
export class ExpSmoother {
  value: number | null = null;
  tau: number;
  constructor(tau: number) {
    this.tau = tau;
  }
  update(x: number, dt: number) {
    if (this.value === null) this.value = x;
    else this.value += (x - this.value) * (1 - Math.exp(-dt / Math.max(this.tau, 1e-4)));
    return this.value;
  }
  reset() {
    this.value = null;
  }
}

/**
 * One Euro low-pass filter (Casiez et al. 2012): heavy smoothing when the hand
 * is still (kills jitter), light smoothing when it moves fast (kills lag).
 */
export class OneEuroFilter {
  private x: number | null = null;
  private dx = 0;
  minCutoff: number;
  beta: number;
  dCutoff: number;

  constructor(minCutoff = 1.4, beta = 1.2, dCutoff = 1) {
    this.minCutoff = minCutoff;
    this.beta = beta;
    this.dCutoff = dCutoff;
  }

  update(x: number, dt: number) {
    if (this.x === null || dt <= 0) {
      this.x = this.x ?? x;
      return this.x;
    }
    const alpha = (cutoff: number) => 1 / (1 + 1 / (2 * Math.PI * cutoff * dt));
    this.dx += ((x - this.x) / dt - this.dx) * alpha(this.dCutoff);
    this.x += (x - this.x) * alpha(this.minCutoff + this.beta * Math.abs(this.dx));
    return this.x;
  }

  get velocity() {
    return this.dx;
  }

  reset() {
    this.x = null;
    this.dx = 0;
  }
}

/** Removes the centre zone and rescales so output still starts at 0 and reaches ±1. */
export const applyDeadZone = (v: number, zone: number) => {
  const m = Math.abs(v);
  return m <= zone ? 0 : (Math.sign(v) * (Math.min(m, 1) - zone)) / (1 - zone);
};

/** Blend of linear and cubic response: precise near centre, full authority at the edge. */
export const applyExpo = (v: number, expo: number) => {
  const c = clamp(v, -1, 1);
  return c * (1 - expo) + c * c * c * expo;
};
