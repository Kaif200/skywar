export interface Landmark {
  x: number;
  y: number;
  z: number;
}

/** One detected hand as delivered by the tracker. Image coords are 0..1, unmirrored. */
export interface RawHand {
  landmarks: Landmark[];
  worldLandmarks: Landmark[];
  score: number;
}

export type GestureId =
  | 'openPalm'
  | 'moveLeft'
  | 'moveRight'
  | 'thumbsUp'
  | 'fist'
  | 'victory'
  | 'indexUp'
  | 'indexDown'
  | 'threeFingers'
  | 'twoOpen'
  | 'twoFists';

export type PoseId = Exclude<GestureId, 'moveLeft' | 'moveRight' | 'twoOpen' | 'twoFists'>;

export interface GestureInfo {
  id: GestureId;
  name: string;
  icon: string;
  hint: string;
}

export const GESTURES: GestureInfo[] = [
  { id: 'openPalm', name: 'Open palm', icon: '🖐️', hint: 'All five fingers spread, palm to camera' },
  { id: 'moveLeft', name: 'Hand left', icon: '⬅️', hint: 'Move your hand left of neutral' },
  { id: 'moveRight', name: 'Hand right', icon: '➡️', hint: 'Move your hand right of neutral' },
  { id: 'thumbsUp', name: 'Thumbs up', icon: '👍', hint: 'Fingers curled, thumb straight up' },
  { id: 'fist', name: 'Closed fist', icon: '✊', hint: 'All fingers and thumb curled in' },
  { id: 'victory', name: 'Victory sign', icon: '✌️', hint: 'Index and middle fingers up' },
  { id: 'indexUp', name: 'Index up', icon: '☝️', hint: 'Only the index finger, pointing up' },
  { id: 'indexDown', name: 'Index down', icon: '👇', hint: 'Only the index finger, pointing down' },
  { id: 'threeFingers', name: 'Three fingers', icon: '🤟', hint: 'Index, middle and ring fingers up' },
  { id: 'twoOpen', name: 'Two open hands', icon: '🙌', hint: 'Both palms open to the camera' },
  { id: 'twoFists', name: 'Two fists', icon: '👊', hint: 'Both hands closed' },
];

export const gestureInfo = (id: GestureId) => GESTURES.find((g) => g.id === id)!;

export interface HandFeatures {
  /** Mirrored palm centre, 0..1. x grows to the player's right, y grows downwards. */
  palm: { x: number; y: number };
  /** Knuckle-line angle in the mirrored image, radians. Positive = tilted clockwise. */
  roll: number;
  /** Palm length relative to frame height; larger means closer. */
  size: number;
  /** 0 (curled) .. 1 (straight) for thumb, index, middle, ring, pinky. */
  extension: [number, number, number, number, number];
  /** Joint angles in degrees at the middle joint of each finger. 180 = straight. */
  jointAngles: [number, number, number, number, number];
  thumbUp: number;
  indexVertical: number;
  score: number;
}

export interface PoseResult {
  pose: PoseId | null;
  confidence: number;
  scores: Record<PoseId, number>;
}
