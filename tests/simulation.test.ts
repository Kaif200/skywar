import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Quaternion, Vector3 } from 'three';
import './world.ts';
import { AIRCRAFT } from '../src/aircraft/specs.ts';
import { neutralInput, type ControlInput } from '../src/controls/controlMapper.ts';
import { cityPlan } from '../src/city/cityPlan.ts';
import { AIRBASE, CARRIER, groundAt, obstacleHeight, terrainHeight } from '../src/environment/world.ts';
import { FlightModel, type FlightMode } from '../src/physics/flightModel.ts';
import { MISSIONS, type GameMode } from '../src/game/scenarios.ts';
import { Simulation } from '../src/game/simulation.ts';

const DT = 1 / 60;
const input = (p: Partial<ControlInput> = {}): ControlInput => ({ ...neutralInput(), ...p });
const fly = (f: FlightModel, seconds: number, i: ControlInput | (() => ControlInput)) => {
  for (let t = 0; t < seconds; t += DT) f.step(DT, typeof i === 'function' ? i() : i);
};
const airborne = (mode: FlightMode, spec = AIRCRAFT[0], speed = 200) => {
  const f = new FlightModel(spec, mode);
  f.spawnAirborne(-11000, 2500, -2000, 0, speed);
  return f;
};

test('world: strips are flat, carrier is at sea, mountains exist', () => {
  assert.equal(groundAt(AIRBASE.x, AIRBASE.z).surface, 'runway');
  for (let z = -1200; z <= 1200; z += 100)
    assert.ok(Math.abs(terrainHeight(AIRBASE.x, AIRBASE.z + z) - AIRBASE.height) < 0.01);
  for (const [dx, dz] of [[0, 0], [600, 600], [-600, 600], [600, -600]])
    assert.ok(terrainHeight(CARRIER.x + dx, CARRIER.z + dz) < -5);
  let peak = 0;
  for (let x = -6000; x < 6000; x += 100) for (let z = -7000; z < 0; z += 100) peak = Math.max(peak, terrainHeight(x, z));
  assert.ok(peak > 900 && peak < 2600, `peak ${peak}`);
});

for (const mode of ['arcade', 'simulation'] as const)
  for (const spec of AIRCRAFT) {
    test(`${mode} ${spec.id}: hands-off flight stays level and finite`, () => {
      const f = airborne(mode, spec);
      fly(f, 25, input());
      assert.ok(!f.crash && !f.stalled);
      assert.ok(Math.abs(f.altitude - 2500) < 450, `altitude ${f.altitude}`);
      assert.ok(Math.abs(f.bank) < 0.05);
    });
    test(`${mode} ${spec.id}: bank right turns right, pitch climbs`, () => {
      const f = airborne(mode, spec);
      if (mode === 'arcade') fly(f, 4, input({ roll: 0.7 }));
      else {
        fly(f, 0.5, input({ roll: 1 }));
        fly(f, 4, input({ pitch: 0.4 }));
      }
      assert.ok(f.heading > 0.2, `heading ${f.heading}`);
      const g = airborne(mode, spec);
      fly(g, 2, input({ pitch: 0.4 }));
      assert.ok(g.velocity.y > 20, `vy ${g.velocity.y}`);
    });
    test(`${mode} ${spec.id}: afterburner beats dry thrust, brakes slow down`, () => {
      const top = (i: ControlInput) => {
        const f = airborne(mode, spec);
        fly(f, 30, i);
        return f.speed;
      };
      const ab = top(input({ afterburner: true }));
      const slow = top(input({ airbrake: true }));
      assert.ok(ab > spec.maxSpeed && ab < spec.afterburnerSpeed * 1.25, `ab ${ab}`);
      assert.ok(slow < 160, `brake ${slow}`);
    });
  }

test('rotation: rolls stay smooth and never lock up, even in the vertical', () => {
  const previous = new Quaternion();
  for (const mode of ['arcade', 'simulation'] as const) {
    const f = airborne(mode);
    let fastest = 0;
    previous.copy(f.quaternion);
    for (let t = 0; t < 30; t += DT) {
      // Alternate hard rolls with a sustained pull, which takes the simulation through loops.
      f.step(DT, input({ roll: Math.floor(t / 3) % 2 ? -1 : 1, pitch: t > 12 ? 1 : 0.2 }));
      f.position.y = 3000;
      fastest = Math.max(fastest, previous.angleTo(f.quaternion) / DT);
      assert.ok(Math.abs(f.quaternion.length() - 1) < 1e-6);
      previous.copy(f.quaternion);
    }
    const { rollRate, pitchRate, turnRate } = f.spec;
    const most = Math.hypot(rollRate, pitchRate + turnRate, turnRate + 1);
    assert.ok(fastest < most, `${mode} turned at ${fastest} rad/s, limit ${most}`);
  }
});

test('the city is solid', () => {
  const tower = cityPlan().buildings.flat().reduce((a, b) => (b.w > 10 && b.top > a.top ? b : a));
  const f = new FlightModel(AIRCRAFT[0], 'arcade');
  f.spawnAirborne(tower.x - 1500, tower.top - 20, tower.z, Math.PI / 2, 220);
  fly(f, 12, input());
  assert.equal(f.crash, 'You hit a building');
});

test('flying too slowly stalls and loses height', () => {
  for (const mode of ['arcade', 'simulation'] as const) {
    const f = airborne(mode, AIRCRAFT[0], 45);
    f.engineOn = false;
    fly(f, 1, input({ pitch: 1 }));
    assert.ok(f.stalled, mode);
    fly(f, 5, input());
    assert.ok(f.altitude < 2500, mode);
  }
});

for (const mode of ['arcade', 'simulation'] as const)
  test(`${mode}: take off from the runway`, () => {
    const f = new FlightModel(AIRCRAFT[0], mode);
    f.spawnOnPad(AIRBASE.x, AIRBASE.z + 1080, 0);
    fly(f, 2, input({ afterburner: true }));
    assert.equal(f.speed, 0, 'engine is off');
    f.engineOn = true;
    fly(f, 14, () => input({ afterburner: true, pitch: f.speed > 80 && f.pitch < 0.2 ? 0.35 : 0 }));
    assert.equal(f.crash, null);
    assert.ok(!f.onGround && f.heightAboveGround > 60, `agl ${f.heightAboveGround}`);
    assert.equal(f.gearDown, false);
  });

for (const pad of [AIRBASE, CARRIER])
  test(`arcade: landing mode brings the jet down on ${pad.name}`, () => {
    const f = new FlightModel(AIRCRAFT[0], 'arcade');
    const d = pad.length / 2 + 4500;
    const [s, c] = [Math.sin(pad.heading), Math.cos(pad.heading)];
    // Start off the centreline to exercise the approach assist.
    f.spawnAirborne(pad.x - s * d + c * 300, 420, pad.z + c * d + s * 300, pad.heading, 150);
    f.toggleLanding();
    fly(f, 90, input());
    assert.equal(f.crash, null);
    assert.equal(f.parkedOn, pad.id);
  });

test('hitting terrain or water is a crash', () => {
  const f = airborne('arcade');
  fly(f, 40, input({ pitch: -1 }));
  assert.equal(f.crash, 'You hit the water');
});

const sim = (mode: GameMode, mission = 0) => {
  const s = new Simulation({ spec: AIRCRAFT[0], flightMode: 'arcade', mode, mission });
  s.begin();
  return s;
};

test('missiles lock and destroy a target', () => {
  const s = sim('free');
  s.flight.spawnAirborne(-11000, 1500, -2000, 0);
  s.combat.spawn('drone', new Vector3(-11000, 1500, -4000), 0);
  for (let t = 0; t < 14 && s.combat.kills === 0; t += DT) s.step(DT, input({ fire: s.combat.lock >= 1 }));
  assert.equal(s.combat.kills, 1);
  assert.ok(s.combat.score > 0);
});

test('cannon damages a close target and overheats when held', () => {
  const s = sim('free');
  s.flight.spawnAirborne(-11000, 1500, -2000, 0);
  s.combat.ammo = 0;
  s.combat.spawn('bomber', new Vector3(-11000, 1500, -2600), 0);
  for (let t = 0; t < 4; t += DT) s.step(DT, input({ fire: true }));
  assert.ok(s.combat.kills === 1 || s.combat.enemies[0].health < 150);
  assert.ok(s.combat.overheated || s.combat.gunHeat > 0.3);
});

test('defensive maneuver decoys incoming missiles and has a cooldown', () => {
  const s = sim('free');
  s.flight.spawnAirborne(-11000, 2000, -2000, 0);
  const launch = () =>
    s.combat.missiles.push({ position: s.flight.position.clone().add(new Vector3(0, 0, 900)), velocity: new Vector3(0, 0, -400), life: 8, hostile: true, target: null, decoyed: false });
  launch();
  s.step(DT, input({ evade: true }));
  assert.ok(s.combat.missiles[0].decoyed);
  assert.equal(s.combat.evade(s.flight), false);
  for (let t = 0; t < 8; t += DT) s.step(DT, input());
  assert.equal(s.combat.health, s.combat.maxHealth);
  s.combat.evadeCooldown = 99;
  launch();
  for (let t = 0; t < 8; t += DT) s.step(DT, input());
  assert.ok(s.combat.health < s.combat.maxHealth, 'an undefended hit hurts');
});

/** Simple autopilot that chases the current target or gate. */
function autopilot(s: Simulation): ControlInput {
  const f = s.flight;
  const goal = s.rings[s.ringIndex]?.position ?? s.combat.target?.position;
  const i = input({ fire: s.combat.lock > 0.4 });
  if (goal) {
    const d = goal.clone().sub(f.position);
    const err = Math.atan2(Math.sin(Math.atan2(d.x, -d.z) - f.heading), Math.cos(Math.atan2(d.x, -d.z) - f.heading));
    // Extend away from a goal that is inside the turning circle.
    const inside = Math.abs(err) > 0.9 && Math.hypot(d.x, d.z) < 1100;
    i.roll = inside ? 0 : Math.max(-1, Math.min(1, err * 2));
    i.pitch = Math.max(-1, Math.min(1, Math.atan2(d.y, Math.hypot(d.x, d.z)) / 0.9));
  }
  for (const t of [1, 2.5, 4]) {
    const p = f.position.clone().addScaledVector(f.velocity, t);
    if (p.y - obstacleHeight(p.x, p.z) < 120) i.pitch = 1;
  }
  i.evade = s.combat.incoming;
  return i;
}

test('time trial can be completed', () => {
  const s = sim('trial');
  for (let t = 0; t < 400 && !s.outcome; t += DT) s.step(DT, autopilot(s));
  assert.ok(s.outcome?.win, `${s.outcome?.detail} at gate ${s.ringIndex}`);
});

test('AI combat and every mission run without errors and enemies fight back', () => {
  let hits = 0;
  const runs: [GameMode, number][] = [['combat', 0], ['survival', 0], ['training', 0], ...MISSIONS.map((_, i) => ['campaign', i] as [GameMode, number])];
  for (const [mode, mission] of runs) {
    const s = sim(mode, mission);
    s.onEvent = (e) => e.type === 'playerHit' && hits++;
    for (let t = 0; t < 180 && !s.outcome; t += DT) {
      const i = autopilot(s);
      if (s.flight.onGround) Object.assign(i, { engine: true, afterburner: true, pitch: 0.4 });
      s.step(DT, i);
      assert.ok(Number.isFinite(s.flight.position.lengthSq()) && s.combat.enemies.every((e) => Number.isFinite(e.position.lengthSq())));
    }
    console.log(mode, mission, 'stage', s.stageIndex, 'kills', s.combat.kills, s.outcome?.detail ?? 'still flying', Math.round(s.elapsed) + 's');
  }
  assert.ok(hits > 0);
});

test('out of bounds steers the player home', () => {
  for (const flightMode of ['arcade', 'simulation'] as const) {
    const s = new Simulation({ spec: AIRCRAFT[0], flightMode, mode: 'free', mission: 0 });
    s.flight.spawnAirborne(-13600, 2500, 0, -Math.PI / 2);
    let back = false;
    for (let t = 0; t < 90 && !back; t += DT) {
      s.step(DT, input());
      back = t > 2 && !s.outOfBounds;
    }
    assert.ok(back && !s.flight.crash, `${flightMode} ${s.flight.crash}`);
  }
});
