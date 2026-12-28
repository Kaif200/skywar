import { toAxes, type Axes, type AxisSettings, type Calibration, type HandPosition } from '../controls/calibration.ts';
import { OneEuroFilter } from '../controls/filters.ts';
import { classifyPose } from './classifier.ts';
import { extractFeatures } from './features.ts';
import { GestureStabilizer } from './stabilizer.ts';
import type { GestureId, HandFeatures, PoseId, PoseResult, RawHand } from './types.ts';

export interface EngineSettings extends AxisSettings {
  confidence: number;
  smoothing: number;
}

export interface GestureState {
  handCount: number;
  /** Seconds-resolution timestamp (ms) of the last frame that contained a hand. */
  lastHandAt: number;
  hands: { raw: RawHand; features: HandFeatures; pose: PoseResult }[];
  /** Filtered position of the steering hand. */
  position: HandPosition | null;
  axes: Axes;
  direction: string;
  pose: PoseId | null;
  movement: 'moveLeft' | 'moveRight' | null;
  twoHand: 'twoOpen' | 'twoFists' | null;
  /** The gesture that should be shown to the player. */
  primary: GestureId | null;
  confidence: number;
  /** How long the primary pose/two-hand gesture has been held, ms. */
  heldMs: number;
}

const ZERO_AXES: Axes = { steer: 0, pitch: 0, roll: 0, distance: 0.5 };

const emptyState = (): GestureState => ({
  handCount: 0,
  lastHandAt: -Infinity,
  hands: [],
  position: null,
  axes: ZERO_AXES,
  direction: 'still',
  pose: null,
  movement: null,
  twoHand: null,
  primary: null,
  confidence: 0,
  heldMs: 0,
});

/** Full pipeline from raw landmarks to stable gestures and analog axes. */
export class GestureEngine {
  state: GestureState = emptyState();
  calibration: Calibration;
  settings: EngineSettings;

  private filters = {
    x: new OneEuroFilter(),
    y: new OneEuroFilter(),
    roll: new OneEuroFilter(1, 0.4),
    size: new OneEuroFilter(0.8, 0.6),
  };
  private pose = new GestureStabilizer<PoseId>({ enter: 0.6, exit: 0.42, holdMs: 110, releaseMs: 160 });
  private two = new GestureStabilizer<'twoOpen' | 'twoFists'>({ enter: 0.55, exit: 0.4, holdMs: 220, releaseMs: 200 });
  private lastTime = 0;
  private steeringPalm: { x: number; y: number } | null = null;

  constructor(calibration: Calibration, settings: EngineSettings) {
    this.calibration = calibration;
    this.settings = settings;
  }

  process(raw: RawHand[], now: number, aspect: number): GestureState {
    const dt = this.lastTime ? Math.min((now - this.lastTime) / 1000, 0.25) : 1 / 30;
    this.lastTime = now;

    const hands = raw.map((r) => {
      const features = extractFeatures(r, aspect);
      return { raw: r, features, pose: classifyPose(features) };
    });

    if (!hands.length) {
      const lastHandAt = this.state.lastHandAt;
      // Ride out single-frame dropouts instead of snapping the stick to centre.
      if (now - lastHandAt < 250) {
        this.state = { ...this.state, handCount: 0, hands: [] };
        return this.state;
      }
      this.reset();
      this.state.lastHandAt = lastHandAt;
      return this.state;
    }

    // Keep steering with the hand that was steering before, so a second hand
    // entering the frame does not yank the aircraft.
    const ref = this.steeringPalm ?? this.calibration.neutral;
    const d = (h: (typeof hands)[number]) => Math.hypot(h.features.palm.x - ref.x, h.features.palm.y - ref.y);
    hands.sort((a, b) => d(a) - d(b));
    const main = hands[0];
    this.steeringPalm = main.features.palm;

    const f = this.filters;
    const minCutoff = 3.2 - this.settings.smoothing * 2.8;
    f.x.minCutoff = f.y.minCutoff = minCutoff;
    const position: HandPosition = {
      x: f.x.update(main.features.palm.x, dt),
      y: f.y.update(main.features.palm.y, dt),
      roll: f.roll.update(main.features.roll, dt),
      size: f.size.update(main.features.size, dt),
    };

    const threshold = this.settings.confidence;
    this.pose.options.enter = threshold;
    this.pose.options.exit = threshold * 0.7;
    this.two.options.enter = threshold * 0.92;
    this.two.options.exit = threshold * 0.65;

    const pairScore = (id: PoseId) =>
      hands.length < 2 ? 0 : Math.min(hands[0].pose.scores[id], hands[1].pose.scores[id]);
    const twoScores = { twoOpen: pairScore('openPalm'), twoFists: pairScore('fist') };
    const twoBest = twoScores.twoOpen >= twoScores.twoFists ? 'twoOpen' : 'twoFists';
    const twoHand = this.two.update(twoBest, (id) => twoScores[id], now);
    const pose = this.pose.update(main.pose.pose, (id) => main.pose.scores[id], now);

    const axes = toAxes(position, this.calibration, this.settings);
    const prev = this.state.movement;
    const limit = (id: 'moveLeft' | 'moveRight') => (prev === id ? 0.2 : 0.32);
    const movement =
      axes.steer <= -limit('moveLeft') ? 'moveLeft' : axes.steer >= limit('moveRight') ? 'moveRight' : null;

    const vx = f.x.velocity;
    const vy = f.y.velocity;
    const parts = [Math.abs(vy) > 0.12 ? (vy < 0 ? 'up' : 'down') : '', Math.abs(vx) > 0.12 ? (vx < 0 ? 'left' : 'right') : ''];

    // A bare steering movement is only the headline gesture when no action pose is held.
    const actionPose = pose && pose !== 'openPalm' ? pose : null;
    const primary: GestureId | null = twoHand ?? actionPose ?? movement ?? pose;
    this.state = {
      handCount: hands.length,
      lastHandAt: now,
      hands,
      position,
      axes,
      direction: parts.filter(Boolean).join('-') || 'still',
      pose,
      movement,
      twoHand,
      primary,
      confidence: twoHand
        ? this.two.confidence
        : primary === movement && movement
          ? Math.min(1, 0.5 + Math.abs(axes.steer) / 2) * main.features.score
          : this.pose.confidence,
      heldMs: twoHand ? now - this.two.activeSince : pose ? now - this.pose.activeSince : 0,
    };
    return this.state;
  }

  reset() {
    Object.values(this.filters).forEach((x) => x.reset());
    this.pose.reset();
    this.two.reset();
    this.steeringPalm = null;
    this.state = emptyState();
  }
}
