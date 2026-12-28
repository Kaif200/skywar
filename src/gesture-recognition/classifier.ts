import { smoothstep } from '../utils/math.ts';
import type { HandFeatures, PoseId, PoseResult } from './types.ts';

/** Geometric mean: one clearly wrong finger sinks the whole pose. */
const all = (...terms: number[]) =>
  Math.pow(
    terms.reduce((p, t) => p * t, 1),
    1 / terms.length,
  );

export function classifyPose(f: HandFeatures): PoseResult {
  const [thumb, index, middle, ring, pinky] = f.extension;
  const no = (v: number) => 1 - v;
  const pointsUp = smoothstep(0.2, 0.7, f.indexVertical);
  const pointsDown = smoothstep(0.2, 0.7, -f.indexVertical);

  const scores: Record<PoseId, number> = {
    // Most people rest the thumb against the palm, so it only adds certainty here.
    openPalm: all(Math.max(thumb, 0.55), index, middle, ring, pinky),
    thumbsUp: all(thumb, f.thumbUp, no(index), no(middle), no(ring), no(pinky)),
    fist: all(no(thumb * f.thumbUp), no(index), no(middle), no(ring), no(pinky)),
    victory: all(index, middle, no(ring), no(pinky), pointsUp),
    indexUp: all(index, no(middle), no(ring), no(pinky), pointsUp),
    indexDown: all(index, no(middle), no(ring), no(pinky), pointsDown),
    threeFingers: all(index, middle, ring, no(pinky), pointsUp),
  };

  let pose: PoseId | null = null;
  let confidence = 0;
  for (const id of Object.keys(scores) as PoseId[]) {
    scores[id] *= f.score;
    if (scores[id] > confidence) {
      confidence = scores[id];
      pose = id;
    }
  }
  return { pose, confidence, scores };
}
