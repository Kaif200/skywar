import { aircraftById } from '../aircraft/specs.ts';
import { audio } from '../audio/audioEngine.ts';
import { HandTracker } from '../computer-vision/handTracker.ts';
import { ControlMapper, neutralInput, type ControlInput } from '../controls/controlMapper.ts';
import { GestureEngine } from '../gesture-recognition/gestureEngine.ts';
import { flyTo, holdPattern } from '../physics/autopilot.ts';
import { CAMERA_MODES, type CameraMode } from './cameraDirector.ts';
import type { Scenario } from './scenarios.ts';
import { Simulation, type SimEvent } from './simulation.ts';
import { useGame } from './store.ts';

const HAND_LOST_MS = 1300;
const HOLD_SECONDS = 1.1;
/** The end of a flight plays in slow motion. */
const SLOW_MOTION = 0.4;
/** Palm this much larger than neutral counts as a "stop" push towards the camera. */
const PUSH_RATIO = 1.6;

/** What the runtime needs from an online match. Set by `src/net/session.ts`. */
export interface OnlineLink {
  scenario(): Scenario;
  attach(sim: Simulation): void;
  /** Tells the others where we are. */
  report(dt: number): void;
  news(): { text: string; mine: boolean }[];
  again(): void;
  leave(): void;
}

/**
 * Glue between camera, gestures, simulation and React. Per-frame data lives
 * here in plain objects so React only re-renders when a screen changes.
 */
class Runtime {
  engine = new GestureEngine(useGame.getState().calibration, useGame.getState().settings);
  tracker = new HandTracker();
  mapper = new ControlMapper();
  sim: Simulation;
  input: ControlInput = neutralInput();
  /** Seconds the simulation moved on in this frame. 0 while paused, so effects stop too. */
  dt = 0;
  camera: CameraMode = 'chase';
  /** 0..1 progress of the hold-open-palm gesture used for pause, resume and replay. */
  hold = 0;
  message: { text: string; until: number } | null = null;
  listeners = new Set<(e: SimEvent) => void>();
  keys = new Set<string>();
  online: OnlineLink | null = null;
  private holdArmed = true;

  constructor() {
    this.sim = this.createSim(true);
    this.tracker.onHands = (hands, now, aspect) => this.engine.process(hands, now, aspect);
    this.tracker.onStatus = (status, message) => {
      const s = useGame.getState();
      s.set({ tracker: { status, message } });
      if (status === 'lost' && s.screen === 'playing' && s.inputMode === 'hand') s.set({ paused: 'camera' });
    };
    useGame.subscribe((s, prev) => {
      this.engine.calibration = s.calibration;
      this.engine.settings = s.settings;
      audio.setVolume(s.settings.volume);
      const wantsGame = s.screen === 'playing' || s.screen === 'results';
      const hadGame = prev.screen === 'playing' || prev.screen === 'results';
      if (s.runId !== prev.runId || (hadGame && !wantsGame) || (!wantsGame && s.aircraft !== prev.aircraft))
        this.sim = this.createSim(!wantsGame);
    });

    window.addEventListener('keydown', (e) => {
      const s = useGame.getState();
      if (s.screen !== 'playing') return;
      if (e.code === 'Escape' && !e.repeat) s.set({ paused: s.paused ? null : 'user' });
      if (['Space', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(e.code)) e.preventDefault();
      this.keys.add(e.code);
    });
    window.addEventListener('keyup', (e) => this.keys.delete(e.code));
    window.addEventListener('blur', () => this.keys.clear());
  }

  private createSim(attract: boolean) {
    const s = useGame.getState();
    const online = attract ? null : this.online;
    const sim = new Simulation({
      spec: aircraftById(s.aircraft),
      flightMode: attract ? 'arcade' : s.flightMode,
      mode: attract ? 'attract' : online ? 'online' : s.mode,
      mission: s.mission,
      scenario: online?.scenario(),
    });
    sim.onEvent = (e) => {
      if (e.type === 'radio') this.message = { text: e.text, until: performance.now() + 5500 };
      if (e.type !== 'radio' || useGame.getState().settings.voice) audio.handleEvent(e, sim.flight.position);
      this.listeners.forEach((l) => l(e));
    };
    this.message = null;
    this.mapper.reset();
    this.hold = 0;
    this.holdArmed = false;
    this.camera = 'chase';
    online?.attach(sim);
    if (!attract) sim.begin();
    return sim;
  }

  launch() {
    const s = useGame.getState();
    this.keys.clear();
    audio.start();
    s.set({ screen: 'playing', paused: null, outcome: null, runId: s.runId + 1 });
  }

  toMenu() {
    this.online?.leave();
    useGame.getState().set({ screen: 'menu', paused: null, outcome: null });
  }

  get isPaused() {
    const s = useGame.getState();
    return s.screen === 'playing' && s.paused !== null;
  }

  toggleCamera() {
    this.camera = CAMERA_MODES[(CAMERA_MODES.indexOf(this.camera) + 1) % CAMERA_MODES.length];
  }

  /** Counts up while an open palm is held; must be released before it counts again. */
  private updateHold(active: boolean, dt: number) {
    if (!active) {
      this.hold = Math.max(0, this.hold - dt * 3);
      this.holdArmed = true;
      return false;
    }
    if (!this.holdArmed) return false;
    this.hold += dt / HOLD_SECONDS;
    if (this.hold < 1) return false;
    this.hold = 0;
    this.holdArmed = false;
    return true;
  }

  /** Advance one rendered frame. */
  tick(rawDt: number) {
    const dt = Math.min(rawDt, 0.05);
    this.dt = dt;
    const s = useGame.getState();
    const g = this.engine.state;
    const now = performance.now();
    const sim = this.sim;

    if (s.screen !== 'playing' && s.screen !== 'results') {
      const f = sim.flight;
      const next = sim.route[sim.routeIndex % sim.route.length];
      if (Math.hypot(next.x - f.position.x, next.z - f.position.z) < 420) sim.routeIndex++;
      const input = flyTo(f, next);
      sim.step(dt, { ...input, afterburner: input.pitch > 0.25 || sim.elapsed % 34 > 26 });
      audio.update(sim, false, false, s.settings.music, 0.12, dt);
      return;
    }

    const handMode = s.inputMode === 'hand';
    const open = g.pose === 'openPalm' && g.handCount > 0 && !g.twoHand;

    if (s.screen === 'results') {
      sim.step(dt, neutralInput());
      if (handMode && this.updateHold(open, dt)) {
        if (this.online) this.online.again();
        else this.launch();
      }
      audio.update(sim, false, true, s.settings.music, 1, dt);
      return;
    }

    if (s.paused) {
      if (s.paused === 'camera' && s.tracker.status === 'running') s.set({ paused: 'hand' });
      if (handMode && this.updateHold(open, dt)) s.set({ paused: null });
      if (this.online) {
        // The others fly on, so nothing can stop. The autopilot keeps our jet out of trouble.
        this.input = { ...neutralInput(), command: 'Autopilot' };
        this.advance(dt, sim.flight.onGround ? neutralInput() : holdPattern(sim.flight));
        return;
      }
      this.dt = 0;
      audio.update(sim, true, true, s.settings.music, 1, dt);
      return;
    }

    if (handMode && !sim.outcome) {
      if (s.tracker.status !== 'running') {
        s.set({ paused: 'camera' });
        return;
      }
      // Taking your hand away is the same as letting go of the stick: pause.
      if (sim.elapsed > 0.5 && now - g.lastHandAt > HAND_LOST_MS) {
        s.set({ paused: 'hand' });
        return;
      }
      const push = open && !s.settings.distanceThrottle && !!g.position && g.position.size > s.calibration.neutral.size * PUSH_RATIO;
      if (this.updateHold(push, dt)) {
        s.set({ paused: 'user' });
        return;
      }
    }

    const opts = { mapping: s.mapping, distanceThrottle: s.settings.distanceThrottle, wristRoll: s.settings.wristRoll };
    this.input = this.mapper.update(g, opts, this.keys, dt);
    // An open palm always starts the engine, even if it has been remapped.
    if (open && !sim.flight.engineOn) this.input.engine = true;
    if (this.input.camera) this.toggleCamera();
    this.advance(dt, this.input);
  }

  /** One step of a flight, and what follows from it. */
  private advance(dt: number, input: ControlInput) {
    const s = useGame.getState();
    const { sim } = this;
    this.dt = sim.outcome ? dt * SLOW_MOTION : dt;
    sim.step(this.dt, input);
    this.online?.report(dt);
    audio.update(sim, false, true, s.settings.music, 1, dt);

    if (sim.outcome && sim.overTime > 1.7) {
      if (this.online) {
        s.set({ screen: 'results', paused: null, outcome: sim.outcome });
        this.holdArmed = false;
        return;
      }
      const o = sim.outcome;
      const wave = sim.counters.wave ?? 0;
      s.set({
        screen: 'results',
        outcome: o,
        unlocked: o.win && s.mode === 'campaign' ? Math.max(s.unlocked, Math.min(s.mission + 2, 5)) : s.unlocked,
        bestTrial: o.win && s.mode === 'trial' ? Math.min(s.bestTrial ?? Infinity, o.time) : s.bestTrial,
        bestSurvival: s.mode === 'survival' ? Math.max(s.bestSurvival, wave) : s.bestSurvival,
      });
      this.holdArmed = false;
    }
  }
}

export const runtime = new Runtime();
if (import.meta.env?.DEV) Object.assign(window, { runtime, useGame });
