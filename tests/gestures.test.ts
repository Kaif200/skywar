import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DEFAULT_CALIBRATION } from '../src/controls/calibration.ts';
import { ControlMapper } from '../src/controls/controlMapper.ts';
import { applyDeadZone, OneEuroFilter } from '../src/controls/filters.ts';
import { DEFAULT_MAPPING } from '../src/controls/gestureMapping.ts';
import { GestureEngine } from '../src/gesture-recognition/gestureEngine.ts';
import type { RawHand } from '../src/gesture-recognition/types.ts';
import { ASPECT, FIST, makeHand, OPEN, SHAPES } from './hands.ts';
const SETTINGS = { deadZone: 0.12, expo: 0.3, sensitivity: 1, invertPitch: false, confidence: 0.6, smoothing: 0.5 };

const run = (engine: GestureEngine, hands: () => RawHand[], ms: number, from = 1000) => {
  let t = from;
  for (; t < from + ms; t += 33) engine.process(hands(), t, ASPECT);
  return t;
};
const engine = () => new GestureEngine(DEFAULT_CALIBRATION, { ...SETTINGS });

for (const [name, shape] of Object.entries(SHAPES))
  test(`recognises ${name} with landmark noise`, () => {
    const e = engine();
    run(e, () => [makeHand(shape, 0.5, 0.55, 0.003)], 600);
    assert.equal(e.state.pose, name);
    assert.ok(e.state.confidence > 0.6, `confidence ${e.state.confidence}`);
  });

test('recognises an open palm with a relaxed thumb', () => {
  const e = engine();
  run(e, () => [makeHand({ thumb: 'curl', fingers: ['up', 'up', 'up', 'up'] })], 600);
  assert.equal(e.state.pose, 'openPalm');
});

test('recognises index down', () => {
  const e = engine();
  run(e, () => [makeHand({ thumb: 'curl', fingers: ['down', 'curl', 'curl', 'curl'] })], 600);
  assert.equal(e.state.pose, 'indexDown');
});

test('two-hand gestures take priority and release steering', () => {
  const mapper = new ControlMapper();
  for (const [shape, id] of [[OPEN, 'twoOpen'], [FIST, 'twoFists']] as const) {
    const e = engine();
    run(e, () => [makeHand(shape, 0.25), makeHand(shape, 0.75)], 800);
    assert.equal(e.state.twoHand, id);
    assert.equal(e.state.primary, id);
    const input = mapper.update(e.state, { mapping: { ...DEFAULT_MAPPING, moveLeft: 'none', moveRight: 'none' }, distanceThrottle: false, wristRoll: true }, new Set(), 0.016);
    assert.equal(input.roll, 0);
  }
});

test('a one-frame flicker does not trigger a gesture', () => {
  const e = engine();
  const t = run(e, () => [makeHand(OPEN)], 600);
  e.process([makeHand(SHAPES.victory)], t, ASPECT);
  assert.equal(e.state.pose, 'openPalm');
  run(e, () => [makeHand(OPEN)], 100, t + 33);
  assert.equal(e.state.pose, 'openPalm');
});

test('palm position steers in the direction the player moves', () => {
  const e = engine();
  run(e, () => [makeHand(OPEN, 0.7, 0.55)], 900);
  assert.ok(e.state.axes.steer > 0.5);
  assert.equal(e.state.movement, 'moveRight');
  e.reset();
  run(e, () => [makeHand(OPEN, 0.3, 0.38)], 900);
  assert.ok(e.state.axes.steer < -0.5);
  assert.ok(e.state.axes.pitch > 0.4, 'raising the hand pitches up');
});

test('dead zone holds the neutral hand still', () => {
  const e = engine();
  run(e, () => [makeHand(OPEN, 0.51, 0.55, 0.004)], 900);
  assert.equal(e.state.axes.steer, 0);
  assert.equal(applyDeadZone(1, 0.2), 1);
  assert.equal(applyDeadZone(-0.1, 0.2), 0);
});

test('engine action is edge-triggered, fire is held', () => {
  const e = engine();
  const m = new ControlMapper();
  const opts = { mapping: DEFAULT_MAPPING, distanceThrottle: false, wristRoll: false };
  run(e, () => [makeHand(OPEN)], 600);
  assert.equal(m.update(e.state, opts, new Set(), 0.016).engine, true);
  assert.equal(m.update(e.state, opts, new Set(), 0.016).engine, false);
  run(e, () => [makeHand(SHAPES.victory)], 600, 3000);
  assert.equal(m.update(e.state, opts, new Set(), 0.016).fire, true);
  assert.equal(m.update(e.state, opts, new Set(), 0.016).fire, true);
});

test('losing the hand centres the controls after a grace period', () => {
  const e = engine();
  const t = run(e, () => [makeHand(OPEN, 0.75)], 900);
  e.process([], t + 50, ASPECT);
  assert.ok(e.state.axes.steer > 0.5, 'short dropout keeps the last command');
  e.process([], t + 500, ASPECT);
  assert.equal(e.state.axes.steer, 0);
  assert.equal(e.state.pose, null);
});

test('one euro filter removes jitter but follows fast motion', () => {
  const f = new OneEuroFilter();
  let lo = Infinity;
  let hi = -Infinity;
  for (let i = 0; i < 200; i++) {
    const v = f.update(0.5 + (i % 2 ? 0.01 : -0.01), 1 / 30);
    if (i > 50) [lo, hi] = [Math.min(lo, v), Math.max(hi, v)];
  }
  assert.ok(hi - lo < 0.008, `ripple ${hi - lo}`);
  for (let i = 0; i < 10; i++) f.update(0.9, 1 / 30);
  assert.ok(f.update(0.9, 1 / 30) > 0.84);
});
