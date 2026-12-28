/**
 * Gesture-to-flight integration: landmarks go in where MediaPipe would deliver
 * them, and the real runtime flies the aircraft. No keyboard or mouse involved.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import './world.ts';
import type { RawHand } from '../src/gesture-recognition/types.ts';
import { ASPECT, FIST, makeHand, OPEN, SHAPES } from './hands.ts';

// The few browser globals the runtime touches at start-up.
let clock = 1000;
performance.now = () => clock;
const listeners = { addEventListener() {}, removeEventListener() {} };
Object.assign(globalThis, {
  window: { ...listeners, localStorage: { getItem: () => null, setItem() {}, removeItem() {} } },
  document: { createElement: () => ({ ...listeners }), visibilityState: 'visible' },
});

const { runtime } = await import('../src/game/runtime.ts');
const { useGame } = await import('../src/game/store.ts');
const { DEFAULT_CALIBRATION } = await import('../src/controls/calibration.ts');

const state = () => useGame.getState();
const flight = () => runtime.sim.flight;

/** Camera at 30 fps, game at 60 fps. */
function play(seconds: number, hands: () => RawHand[]) {
  for (let i = 0; i < seconds * 60; i++) {
    clock += 1000 / 60;
    if (i % 2 === 0) runtime.tracker.onHands(hands(), clock, ASPECT);
    runtime.tick(1 / 60);
  }
}
const start = (mode: 'free' | 'combat') => {
  state().set({ mode, inputMode: 'hand', calibration: DEFAULT_CALIBRATION, calibrated: true });
  runtime.tracker.onStatus('running', '');
  runtime.engine.reset();
  runtime.launch();
};
const NOISE = 0.002;

test('a whole take-off using one hand', () => {
  start('free');
  play(1, () => [makeHand(FIST, 0.5, 0.55, NOISE)]);
  assert.equal(flight().engineOn, false);
  play(1, () => [makeHand(OPEN, 0.5, 0.55, NOISE)]);
  assert.equal(flight().engineOn, true, 'open palm starts the engine');
  play(6, () => [makeHand(SHAPES.thumbsUp, 0.5, 0.55, NOISE)]);
  assert.ok(flight().afterburner && flight().speed > 60, `rolling at ${flight().speed}`);
  play(6, () => [makeHand(SHAPES.thumbsUp, 0.5, 0.42, NOISE)]);
  assert.ok(!flight().onGround && !flight().crash, 'raising the hand lifts off');
  play(3, () => [makeHand(OPEN, 0.5, 0.55, NOISE)]);
  assert.ok(Math.abs(flight().bank) < 0.05, 'neutral hand levels the wings');
  play(2, () => [makeHand(OPEN, 0.7, 0.52, NOISE)]);
  assert.ok(flight().bank > 0.5, 'hand right banks right');
  play(3, () => [makeHand(OPEN, 0.3, 0.52, NOISE)]);
  assert.ok(flight().bank < -0.5, 'hand left banks left');
  assert.equal(flight().crash, null);
});

test('removing the hand pauses, holding an open palm resumes', () => {
  start('combat');
  play(1, () => [makeHand(OPEN, 0.5, 0.52, NOISE)]);
  play(0.8, () => []);
  assert.equal(state().paused, null, 'a short dropout does not pause');
  play(1, () => []);
  assert.equal(state().paused, 'hand');
  const y = flight().position.clone();
  play(1, () => []);
  assert.ok(y.equals(flight().position), 'the world is frozen');
  play(0.5, () => [makeHand(OPEN)]);
  assert.equal(state().paused, 'hand', 'a glimpse of a palm is not enough');
  play(1.5, () => [makeHand(OPEN)]);
  assert.equal(state().paused, null);
});

test('pushing an open palm at the camera pauses until it is shown again', () => {
  start('combat');
  play(1, () => [makeHand(OPEN)]);
  play(2, () => [makeHand(OPEN, 0.5, 0.55, 0, 5)]);
  assert.equal(state().paused, 'user');
  play(2, () => [makeHand(OPEN, 0.5, 0.55, 0, 5)]);
  assert.equal(state().paused, 'user', 'the same push must not immediately resume');
  play(0.6, () => []);
  play(2, () => [makeHand(OPEN)]);
  assert.equal(state().paused, null);
});

test('a lost camera pauses safely and recovers', () => {
  start('combat');
  play(1, () => [makeHand(OPEN)]);
  runtime.tracker.onHands([], clock, ASPECT);
  runtime.tracker.onStatus('lost', 'Camera disconnected');
  assert.equal(state().paused, 'camera');
  play(5, () => []);
  assert.equal(flight().crash, null);
  runtime.tracker.onStatus('running', '');
  play(2, () => [makeHand(OPEN)]);
  assert.equal(state().paused, null);
});

test('fire, brakes, defensive roll, landing gear and camera by gesture', () => {
  start('combat');
  play(1, () => [makeHand(OPEN, 0.5, 0.5)]);
  runtime.sim.combat.ammo = 0;
  let shots = 0;
  runtime.listeners.add((e) => e.type === 'gun' && !e.hostile && shots++);
  play(0.08, () => [makeHand(SHAPES.victory, 0.5, 0.5)]);
  assert.equal(shots, 0, 'a flash of the sign does not fire');
  play(1, () => [makeHand(SHAPES.victory, 0.5, 0.5)]);
  assert.ok(shots > 5);
  play(1.5, () => [makeHand(FIST, 0.5, 0.5)]);
  assert.ok(flight().airbrake);
  play(0.6, () => [makeHand(OPEN, 0.3), makeHand(OPEN, 0.7)]);
  assert.ok(flight().evading);
  play(1.5, () => [makeHand(OPEN, 0.5, 0.5)]);
  play(0.8, () => [makeHand(FIST, 0.3), makeHand(FIST, 0.7)]);
  assert.ok(flight().landingMode && flight().gearDown);
  const before = runtime.camera;
  play(0.6, () => [makeHand(SHAPES.threeFingers, 0.5, 0.5)]);
  assert.notEqual(runtime.camera, before);
});
