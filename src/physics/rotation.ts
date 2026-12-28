import { Euler, Quaternion, Vector3 } from 'three';

/**
 * Rotation helpers. Attitudes are unit quaternions, and everything between two
 * attitudes is a rotation vector: an axis scaled by an angle. Working this way
 * keeps rolls, loops and vertical climbs smooth, where heading, pitch and bank
 * angles would jump or lock up.
 */

const EULER = new Euler();
const STEP = new Quaternion();

/** Attitude to orientation. Local axes: -Z forward, +Y up, +X right. */
export const attitudeQuaternion = (heading: number, pitch: number, bank: number, out = new Quaternion()) =>
  out.setFromEuler(EULER.set(pitch, -heading, -bank, 'YXZ'));

export const forwardFrom = (heading: number, pitch: number, out = new Vector3()) =>
  out.set(Math.sin(heading) * Math.cos(pitch), Math.sin(pitch), -Math.cos(heading) * Math.cos(pitch));

/** Reads heading, pitch and bank back out of an orientation. */
export function readAttitude(q: Quaternion) {
  EULER.setFromQuaternion(q, 'YXZ');
  return { heading: -EULER.y, pitch: EULER.x, bank: -EULER.z };
}

/** Logarithm map: the shortest turn a unit quaternion describes, as axis × angle. */
export function toRotationVector(q: Quaternion, out: Vector3) {
  const sign = q.w < 0 ? -1 : 1;
  const len = Math.hypot(q.x, q.y, q.z);
  const k = sign * (len < 1e-8 ? 2 : (2 * Math.atan2(len, q.w * sign)) / len);
  return out.set(q.x * k, q.y * k, q.z * k);
}

/** Exponential map: the unit quaternion for a turn given as axis × angle. */
export function fromRotationVector(v: Vector3, out: Quaternion) {
  const angle = v.length();
  const k = angle < 1e-8 ? 0.5 : Math.sin(angle / 2) / angle;
  return out.set(v.x * k, v.y * k, v.z * k, Math.cos(angle / 2));
}

const TURN = new Vector3();

/** Turns `q` by an angular velocity (rad/s, in its own frame) for `dt` seconds. */
export function spin(q: Quaternion, omega: Vector3, dt: number) {
  return q.multiply(fromRotationVector(TURN.copy(omega).multiplyScalar(dt), STEP)).normalize();
}
