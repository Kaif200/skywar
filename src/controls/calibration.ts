import { clamp } from '../utils/math.ts';
import { applyDeadZone, applyExpo } from './filters.ts';

export interface HandPosition {
  x: number;
  y: number;
  roll: number;
  size: number;
}

export interface Calibration {
  neutral: HandPosition;
  /** Distance from neutral to full deflection in each direction. */
  range: { left: number; right: number; up: number; down: number };
}

export const DEFAULT_CALIBRATION: Calibration = {
  neutral: { x: 0.5, y: 0.55, roll: 0, size: 0.25 },
  range: { left: 0.24, right: 0.24, up: 0.22, down: 0.2 },
};

const MIN_RANGE = 0.08;

export function buildCalibration(
  neutral: HandPosition,
  extremes: { left: HandPosition; right: HandPosition; up: HandPosition; down: HandPosition },
): Calibration {
  const r = (d: number) => clamp(d, MIN_RANGE, 0.5);
  return {
    neutral,
    range: {
      left: r(neutral.x - extremes.left.x),
      right: r(extremes.right.x - neutral.x),
      up: r(neutral.y - extremes.up.y),
      down: r(extremes.down.y - neutral.y),
    },
  };
}

export interface AxisSettings {
  deadZone: number;
  expo: number;
  sensitivity: number;
  invertPitch: boolean;
}

export interface Axes {
  /** -1 left .. 1 right */
  steer: number;
  /** -1 nose down .. 1 nose up */
  pitch: number;
  /** -1 .. 1 from wrist rotation */
  roll: number;
  /** 0 far .. 1 near */
  distance: number;
}

const FULL_ROLL = (40 * Math.PI) / 180;

export function toAxes(p: HandPosition, c: Calibration, s: AxisSettings): Axes {
  const dx = p.x - c.neutral.x;
  const dy = c.neutral.y - p.y;
  const shape = (v: number, zone = s.deadZone) => applyExpo(applyDeadZone(clamp(v * s.sensitivity, -1, 1), zone), s.expo);
  return {
    steer: shape(dx / (dx < 0 ? c.range.left : c.range.right)),
    pitch: shape(dy / (dy < 0 ? c.range.down : c.range.up)) * (s.invertPitch ? -1 : 1),
    // Wrists rest at a slight angle that drifts, so roll needs a wider dead zone.
    roll: shape((p.roll - c.neutral.roll) / FULL_ROLL, Math.max(s.deadZone * 2, 0.28)),
    distance: clamp((p.size / c.neutral.size - 0.65) / 0.8, 0, 1),
  };
}
