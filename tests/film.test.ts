/** The picture: camera work, colour grading and the physics behind the effects. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Vector3 } from 'three';
import './world.ts';
import { AIRCRAFT } from '../src/aircraft/specs.ts';
import { obstacleHeight } from '../src/environment/world.ts';
import { CameraDirector, type CameraMode, type Direction, OPENING } from '../src/game/cameraDirector.ts';
import { neutralInput } from '../src/controls/controlMapper.ts';
import { flyTo, holdPattern } from '../src/physics/autopilot.ts';
import { FlightModel } from '../src/physics/flightModel.ts';
import { develop, directedLook, LOOKS, toStops } from '../src/render/grade.ts';
import { DEG, seeded } from '../src/utils/math.ts';

const DT = 1 / 60;
const airborne = (y = 1500) => {
  const f = new FlightModel(AIRCRAFT[0], 'arcade');
  f.spawnAirborne(-11000, y, -2000, 0);
  return f;
};
const direction = (flight: FlightModel, extra: Partial<Direction> = {}): Direction => ({
  flight, mode: 'chase', scene: 'flight', elapsed: 99, shake: 0, foe: null, ground: obstacleHeight, ...extra,
});
/** Angle between where the camera looks and the jet. */
const offCentre = (d: CameraDirector, f: FlightModel) =>
  new Vector3(0, 0, -1).applyQuaternion(d.quaternion).angleTo(f.position.clone().sub(d.position));

test('chase camera: keeps the jet in the picture, moves smoothly and survives slow frames', () => {
  for (const dt of [1 / 120, 1 / 60, 1 / 20]) {
    const f = airborne();
    const c = new CameraDirector(seeded(1));
    const before = new Vector3();
    const jet = new Vector3();
    for (let t = 0; t < 20; t += dt) {
      before.copy(c.position).sub(jet.copy(f.position));
      f.step(dt, { ...neutralInput(), roll: Math.floor(t / 2) % 2 ? 1 : -1, afterburner: t > 10 });
      c.update(dt, direction(f));
      assert.equal(c.cut, t === 0);
      assert.ok(offCentre(c, f) < 24 * DEG, `${(offCentre(c, f) / DEG).toFixed(1)} degrees off at ${t.toFixed(2)} s`);
      if (t > 0) assert.ok(c.position.clone().sub(f.position).distanceTo(before) / dt < 60);
    }
  }
});

test('opening shot: starts in front of the jet and ends on the chase view without a jump', () => {
  const f = airborne();
  const c = new CameraDirector(seeded(2));
  const ahead = () => c.position.clone().sub(f.position).applyQuaternion(f.quaternion.clone().invert()).z < 0;
  const last = new Vector3();
  for (let t = 0; t < OPENING + 1; t += DT) {
    f.step(DT, neutralInput());
    c.update(DT, direction(f, { elapsed: t }));
    if (t === 0) {
      assert.ok(ahead());
      assert.equal(c.bars, 1);
    } else {
      assert.ok(!c.cut);
      assert.ok(last.distanceTo(c.position.clone().sub(f.position)) < 1.2);
    }
    last.copy(c.position).sub(f.position);
  }
  assert.ok(!ahead());
  assert.ok(c.bars < 0.05);
});

test('cinema: cuts between different shots that all show the jet from above the ground', () => {
  const f = airborne(400);
  f.spawnAirborne(-2600, 900, 3000, 0);
  const c = new CameraDirector(seeded(3));
  const shots: string[] = [];
  const foe = new Vector3();
  let lost = 0;
  let frames = 0;
  for (let t = 0; t < 240; t += DT) {
    f.step(DT, holdPattern(f));
    foe.copy(f.position).add(new Vector3(800, 100, -900));
    c.update(DT, direction(f, { mode: 'cinema', foe: t > 120 ? foe : null }));
    if (c.cut) shots.push(c.shot!.name);
    assert.ok(c.position.y >= obstacleHeight(c.position.x, c.position.z) + 1);
    assert.ok(Number.isFinite(c.quaternion.lengthSq()) && c.fov > 4 && c.fov < 80);
    frames++;
    if (offCentre(c, f) > (c.fov / 2) * DEG * 1.4) lost++;
  }
  assert.ok(new Set(shots).size >= 6, `only ${[...new Set(shots)]}`);
  assert.ok(shots.every((s, i) => s !== shots[i - 1]));
  assert.ok(lost / frames < 0.02, `jet out of the picture for ${lost} of ${frames} frames`);
  assert.equal(c.bars > 0.99, true);
});

test('camera modes and the end of a flight each begin with a cut', () => {
  const f = airborne();
  const c = new CameraDirector(seeded(4));
  c.update(DT, direction(f));
  for (const mode of ['cockpit', 'cinema', 'chase'] as CameraMode[]) {
    c.update(DT, direction(f, { mode }));
    assert.ok(c.cut, mode);
    c.update(DT, direction(f, { mode }));
    assert.ok(!c.cut, mode);
  }
  f.crash = 'test';
  c.update(DT, direction(f, { scene: 'over' }));
  assert.equal(c.shot?.name, 'farewell');
});

test('autopilot: reaches a point behind a mountain and circles safely when left alone', () => {
  for (const mode of ['arcade', 'simulation'] as const) {
    const f = new FlightModel(AIRCRAFT[0], mode);
    f.spawnAirborne(-2600, 700, 4000, 0);
    const goal = new Vector3(1500, 1400, -6500);
    let near = Infinity;
    for (let t = 0; t < 120 && near > 250; t += DT) {
      f.step(DT, flyTo(f, goal));
      near = Math.min(near, f.position.distanceTo(goal));
    }
    assert.ok(near <= 250 && !f.crash, `${mode} ${near} ${f.crash}`);
    for (let t = 0; t < 180; t += DT) f.step(DT, holdPattern(f));
    assert.equal(f.crash, null, mode);
  }
});

test('grading: more light is never darker, bright colours fade to white, and the look follows the day', () => {
  for (const [id, l] of Object.entries(LOOKS)) {
    let last = -1;
    for (let stop = -8; stop <= 6; stop += 0.25) {
      const v = 0.18 * 2 ** stop;
      const [r, g, b] = develop([v, v, v], l);
      const y = 0.2126 * r + 0.7152 * g + 0.0722 * b;
      assert.ok(y >= last - 1e-3, `${id} at ${stop}`);
      assert.ok(Math.min(r, g, b) >= 0 && Math.max(r, g, b) <= 1);
      last = y;
    }
    const spread = (c: number[]) => Math.max(...c) - Math.min(...c);
    if (!l.mono) assert.ok(spread(develop([60, 4, 1], l)) < spread(develop([0.5, 0.033, 0.0083], l)), id);
  }
  const mono = develop([0.4, 0.1, 0.05], { ...LOOKS.silver, shadows: [0, 0, 0], highlights: [0, 0, 0] });
  assert.ok(Math.max(...mono) - Math.min(...mono) < 0.02);
  assert.equal(directedLook(12, 'clear'), 'blockbuster');
  assert.equal(directedLook(17.4, 'clear'), 'golden');
  assert.equal(directedLook(23, 'clear'), 'moonlight');
  assert.equal(directedLook(12, 'storm'), 'storm');
  assert.ok(Math.abs(toStops(0.18) - 8 / 14.5) < 1e-9);
});
