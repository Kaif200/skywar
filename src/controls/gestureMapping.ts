import type { GestureId } from '../gesture-recognition/types.ts';

export type ActionId =
  | 'none'
  | 'engine'
  | 'turnLeft'
  | 'turnRight'
  | 'afterburner'
  | 'airbrake'
  | 'fire'
  | 'climb'
  | 'dive'
  | 'evade'
  | 'landing'
  | 'camera';

export const ACTIONS: Record<ActionId, string> = {
  none: 'Nothing',
  engine: 'Engine start / resume',
  turnLeft: 'Turn left',
  turnRight: 'Turn right',
  afterburner: 'Afterburner',
  airbrake: 'Air brake',
  fire: 'Fire weapon',
  climb: 'Climb',
  dive: 'Descend',
  evade: 'Defensive maneuver',
  landing: 'Landing mode',
  camera: 'Switch camera',
};

export type GestureMapping = Record<GestureId, ActionId>;

export const DEFAULT_MAPPING: GestureMapping = {
  openPalm: 'engine',
  moveLeft: 'turnLeft',
  moveRight: 'turnRight',
  thumbsUp: 'afterburner',
  fist: 'airbrake',
  victory: 'fire',
  indexUp: 'climb',
  indexDown: 'dive',
  threeFingers: 'camera',
  twoOpen: 'evade',
  twoFists: 'landing',
};
