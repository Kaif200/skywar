import type { GestureState } from '../gesture-recognition/gestureEngine.ts';
import type { GestureId } from '../gesture-recognition/types.ts';
import { clamp, damp } from '../utils/math.ts';
import type { ActionId, GestureMapping } from './gestureMapping.ts';

export interface ControlInput {
  pitch: number;
  roll: number;
  yaw: number;
  /** Absolute throttle from hand distance, or null when it is not in use. */
  throttle: number | null;
  afterburner: boolean;
  airbrake: boolean;
  fire: boolean;
  /** Edge-triggered: true for exactly one update. */
  engine: boolean;
  evade: boolean;
  landing: boolean;
  camera: boolean;
  /** Human-readable summary for the vision panel. */
  command: string;
}

export const neutralInput = (): ControlInput => ({
  pitch: 0,
  roll: 0,
  yaw: 0,
  throttle: null,
  afterburner: false,
  airbrake: false,
  fire: false,
  engine: false,
  evade: false,
  landing: false,
  camera: false,
  command: 'Neutral',
});

export interface MapperOptions {
  mapping: GestureMapping;
  distanceThrottle: boolean;
  wristRoll: boolean;
}

/** Converts stable gestures and analog axes into aircraft commands. */
export class ControlMapper {
  private smooth = { pitch: 0, roll: 0, yaw: 0 };
  private heldActions = new Set<ActionId>();

  update(g: GestureState, opts: MapperOptions, keys: ReadonlySet<string>, dt: number): ControlInput {
    const out = neutralInput();
    const now = new Set<ActionId>();
    const add = (id: GestureId | null) => id && now.add(opts.mapping[id]);

    if (g.twoHand) add(g.twoHand);
    else add(g.pose);
    add(g.movement);

    let pitch = g.axes.pitch;
    let roll = g.axes.steer + (opts.wristRoll ? g.axes.roll * 0.6 : 0);
    let yaw = 0;

    // While both hands are up the pair is a command, not a steering input.
    if (g.twoHand) pitch = roll = 0;
    if (now.has('climb')) pitch = Math.max(pitch, 0.7);
    if (now.has('dive')) pitch = Math.min(pitch, -0.6);
    if (now.has('turnLeft')) yaw -= 0.5;
    if (now.has('turnRight')) yaw += 0.5;

    // Optional keyboard fallback for players without a camera.
    const k = (code: string) => (keys.has(code) ? 1 : 0);
    pitch += k('ArrowDown') - k('ArrowUp');
    roll += k('ArrowRight') - k('ArrowLeft');
    yaw += k('KeyE') - k('KeyQ');
    if (keys.has('ShiftLeft')) now.add('afterburner');
    if (keys.has('KeyB')) now.add('airbrake');
    if (keys.has('Space')) now.add('fire');
    if (keys.has('Enter')) now.add('engine');
    if (keys.has('KeyF')) now.add('evade');
    if (keys.has('KeyG')) now.add('landing');
    if (keys.has('KeyC')) now.add('camera');

    const s = this.smooth;
    s.pitch = damp(s.pitch, clamp(pitch, -1, 1), 9, dt);
    s.roll = damp(s.roll, clamp(roll, -1, 1), 9, dt);
    s.yaw = damp(s.yaw, clamp(yaw, -1, 1), 6, dt);
    out.pitch = s.pitch;
    out.roll = s.roll;
    out.yaw = s.yaw;

    const pressed = (a: ActionId) => now.has(a) && !this.heldActions.has(a);
    out.throttle = opts.distanceThrottle && g.handCount > 0 ? g.axes.distance : null;
    out.afterburner = now.has('afterburner');
    out.airbrake = now.has('airbrake');
    out.fire = now.has('fire');
    out.engine = pressed('engine');
    out.evade = pressed('evade');
    out.landing = pressed('landing');
    out.camera = pressed('camera');
    this.heldActions = now;

    const words: string[] = [];
    if (out.fire) words.push('Fire');
    if (out.afterburner) words.push('Afterburner');
    if (out.airbrake) words.push('Air brake');
    if (now.has('evade')) words.push('Defensive maneuver');
    if (now.has('landing')) words.push('Landing mode');
    if (now.has('camera')) words.push('Switch camera');
    if (Math.abs(out.roll) > 0.08) words.push(out.roll < 0 ? 'Bank left' : 'Bank right');
    if (Math.abs(out.pitch) > 0.08) words.push(out.pitch > 0 ? 'Climb' : 'Descend');
    out.command = words.join(' + ') || 'Hold course';
    return out;
  }

  reset() {
    this.smooth = { pitch: 0, roll: 0, yaw: 0 };
    this.heldActions.clear();
  }
}
