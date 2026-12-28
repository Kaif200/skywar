import type { Landmark, RawHand } from '../src/gesture-recognition/types.ts';

export const ASPECT = 4 / 3;

type Finger = 'up' | 'down' | 'curl';
export interface Shape {
  thumb: 'out' | 'up' | 'curl';
  fingers: [Finger, Finger, Finger, Finger];
}

/** Synthetic right hand, palm to camera, in player (mirrored) space with metric units. */
export function makeHand(shape: Shape, cx = 0.5, cy = 0.55, jitter = 0, scale = 2.6): RawHand {
  const pts: [number, number, number][] = Array.from({ length: 21 }, () => [0, 0, 0]);
  const mcps: [number, number][] = [[-0.03, -0.085], [-0.01, -0.09], [0.012, -0.085], [0.032, -0.075]];
  shape.fingers.forEach((s, i) => {
    const [x, y] = mcps[i];
    const b = 5 + i * 4;
    pts[b] = [x, y, 0];
    if (s === 'curl') {
      pts[b + 1] = [x, y - 0.012, -0.036];
      pts[b + 2] = [x, y + 0.016, -0.045];
      pts[b + 3] = [x, y + 0.03, -0.025];
    } else {
      const d = s === 'up' ? -1 : 1;
      pts[b + 1] = [x, y + d * 0.04, d > 0 ? -0.03 : 0];
      pts[b + 2] = [x, y + d * 0.066, d > 0 ? -0.05 : 0];
      pts[b + 3] = [x, y + d * 0.088, d > 0 ? -0.067 : 0];
    }
  });
  pts[1] = [-0.025, -0.02, 0];
  const thumb: Record<Shape['thumb'], [number, number, number][]> = {
    out: [[-0.05, -0.04, 0], [-0.078, -0.055, 0], [-0.1, -0.068, 0]],
    up: [[-0.045, -0.055, 0], [-0.047, -0.095, 0], [-0.048, -0.135, 0]],
    curl: [[-0.038, -0.045, -0.015], [-0.025, -0.07, -0.04], [0, -0.066, -0.05]],
  };
  [pts[2], pts[3], pts[4]] = thumb[shape.thumb];

  const n = () => (Math.random() - 0.5) * jitter;
  const worldLandmarks: Landmark[] = pts.map(([x, y, z]) => ({ x: -x + n(), y: y + n(), z: z + n() }));
  const landmarks = pts.map(([x, y, z]) => ({
    x: 1 - (cx + (x * scale) / ASPECT) + n(),
    y: cy + (y + 0.055) * scale + n(),
    z,
  }));
  return { landmarks, worldLandmarks, score: 0.97 };
}

export const OPEN: Shape = { thumb: 'out', fingers: ['up', 'up', 'up', 'up'] };
export const FIST: Shape = { thumb: 'curl', fingers: ['curl', 'curl', 'curl', 'curl'] };
export const SHAPES = {
  openPalm: OPEN,
  fist: FIST,
  thumbsUp: { thumb: 'up', fingers: ['curl', 'curl', 'curl', 'curl'] },
  victory: { thumb: 'curl', fingers: ['up', 'up', 'curl', 'curl'] },
  indexUp: { thumb: 'curl', fingers: ['up', 'curl', 'curl', 'curl'] },
  threeFingers: { thumb: 'curl', fingers: ['up', 'up', 'up', 'curl'] },
} satisfies Record<string, Shape>;
