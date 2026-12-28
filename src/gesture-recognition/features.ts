import { clamp, smoothstep } from '../utils/math.ts';
import type { HandFeatures, Landmark, RawHand } from './types.ts';

const angleAt = (a: Landmark, b: Landmark, c: Landmark) => {
  const u = [a.x - b.x, a.y - b.y, a.z - b.z];
  const v = [c.x - b.x, c.y - b.y, c.z - b.z];
  const dot = u[0] * v[0] + u[1] * v[1] + u[2] * v[2];
  const mag = Math.hypot(...u) * Math.hypot(...v);
  return mag < 1e-9 ? 180 : (Math.acos(clamp(dot / mag, -1, 1)) * 180) / Math.PI;
};
const dist = (a: Landmark, b: Landmark) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);

// Landmark indices: MCP, PIP, DIP, TIP for index..pinky.
const FINGERS = [
  [5, 6, 7, 8],
  [9, 10, 11, 12],
  [13, 14, 15, 16],
  [17, 18, 19, 20],
] as const;

/**
 * Turns 21 landmarks into pose features. Finger bend uses metric 3D world
 * landmarks so it is independent of hand size and distance; steering uses image
 * landmarks because that is what the player sees.
 */
export function extractFeatures(hand: RawHand, aspect = 4 / 3): HandFeatures {
  const w = hand.worldLandmarks;
  const img = hand.landmarks;

  const palmIds = [0, 5, 9, 13, 17];
  let px = 0;
  let py = 0;
  for (const i of palmIds) {
    px += img[i].x / palmIds.length;
    py += img[i].y / palmIds.length;
  }

  // Knuckle line, mirrored on x. Folding to (-90°, 90°] makes it work for either hand.
  const kx = -(img[17].x - img[5].x) * aspect;
  const ky = img[17].y - img[5].y;
  let roll = Math.atan2(ky, kx);
  if (roll > Math.PI / 2) roll -= Math.PI;
  else if (roll <= -Math.PI / 2) roll += Math.PI;

  const palmLen = dist(w[0], w[9]) || 1e-6;
  const extension = [0, 0, 0, 0, 0] as HandFeatures['extension'];
  const jointAngles = [0, 0, 0, 0, 0] as HandFeatures['jointAngles'];

  FINGERS.forEach(([mcp, pip, dip, tip], i) => {
    const pipAngle = angleAt(w[mcp], w[pip], w[dip]);
    jointAngles[i + 1] = pipAngle;
    const straight = smoothstep(105, 155, pipAngle);
    // A curled fingertip sits closer to the wrist than its own middle joint.
    const reach = smoothstep(0.95, 1.25, dist(w[tip], w[0]) / (dist(w[pip], w[0]) || 1e-6));
    extension[i + 1] = straight * reach;
  });

  // Thumb: straight and held away from the index knuckle.
  jointAngles[0] = angleAt(w[2], w[3], w[4]);
  extension[0] =
    smoothstep(125, 155, jointAngles[0]) * smoothstep(0.4, 0.7, dist(w[4], w[5]) / palmLen);

  const vertical = (from: Landmark, to: Landmark) => {
    const dx = (to.x - from.x) * aspect;
    const dy = to.y - from.y;
    const len = Math.hypot(dx, dy);
    return len < 1e-6 ? 0 : -dy / len;
  };

  return {
    palm: { x: 1 - px, y: py },
    roll,
    size: Math.hypot((img[9].x - img[0].x) * aspect, img[9].y - img[0].y),
    extension,
    jointAngles,
    // The thumb tip must also be the highest point, which a sideways thumb is not.
    thumbUp: smoothstep(0.55, 0.85, vertical(img[2], img[4])) * (img[4].y < img[5].y ? 1 : 0),
    indexVertical: vertical(img[5], img[8]),
    score: hand.score,
  };
}
