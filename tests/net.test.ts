/** Online play, as far as it can be checked without a server. The rules are tested in `server/tests`. */
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { Quaternion, Vector3 } from 'three';
import './world.ts';
import { AIRCRAFT } from '../src/aircraft/specs.ts';
import { cellSpacing, jetMach } from '../src/combat/plumes.ts';
import { circulation, condensation, sinkRate } from '../src/combat/vortices.ts';
import { neutralInput } from '../src/controls/controlMapper.ts';
import { obstacleHeight } from '../src/environment/world.ts';
import { Simulation } from '../src/game/simulation.ts';
import { ServerClock, Track } from '../src/net/interpolation.ts';
import { OnlineMatch } from '../src/net/match.ts';
import { type Begin, type CraftInfo, decodeState, encodeState, FLAG, type Sample, type ToServer } from '../src/net/protocol.ts';
import { FlightModel } from '../src/physics/flightModel.ts';
import { seeded } from '../src/utils/math.ts';
import { SERVER_DATA, serverData } from '../scripts/server-data.ts';

const DT = 1 / 60;

test('the server knows the current aircraft and terrain', async () => {
  assert.ok((await readFile(SERVER_DATA, 'utf8')).replace(/\r/g, '') === (await serverData()), 'run "npm run server:data"');
});

test('a jet survives the trip through a message', () => {
  const f = new FlightModel(AIRCRAFT[1], 'simulation');
  f.spawnAirborne(-11000, 2500, -2000, 1);
  for (let t = 0; t < 2; t += DT) f.step(DT, { ...neutralInput(), roll: 0.6, pitch: 0.4, afterburner: true });
  const { id, sample } = decodeState([7, ...encodeState(1234.4, f, true)]);
  assert.deepEqual([id, sample.t], [7, 1234]);
  assert.ok(sample.position.distanceTo(f.position) < 0.02);
  assert.ok(sample.velocity.distanceTo(f.velocity) < 0.1);
  assert.ok(sample.quaternion.angleTo(f.quaternion) < 0.001);
  assert.equal(sample.flags & FLAG.firing, FLAG.firing);
  assert.deepEqual([sample.motion.afterburner, sample.motion.onGround], [true, false]);
});

test('the clocks agree in spite of a jumpy connection', () => {
  const random = seeded(3);
  const c = new ServerClock();
  const truth = 50_000;
  for (let t = 0; t < 10_000; t += 1000) {
    const there = 20 + random() ** 4 * 300;
    const back = 20 + random() ** 4 * 300;
    c.add(t, t + there + back, t + there + truth);
  }
  assert.ok(Math.abs(c.offset - truth) < 25, `${c.offset - truth} ms off`);
});

test('other jets move smoothly over a connection with jitter and lost messages', () => {
  const random = seeded(5);
  const track = new Track();
  // A turn at 220 m/s and about 6 g.
  const at = (ms: number): Sample => {
    const a = (ms / 1000) * 0.27;
    const r = 220 / 0.27;
    return {
      t: ms, flags: 0, motion: {}, quaternion: new Quaternion().setFromAxisAngle(new Vector3(0, 1, 0), -a),
      position: new Vector3(-Math.cos(a) * r, 1000, -Math.sin(a) * r), velocity: new Vector3(Math.sin(a) * 220, 0, -Math.cos(a) * 220),
    };
  };
  const post: { at: number; s: Sample }[] = [];
  for (let ms = 0; ms < 20_000; ms += 50) if (random() > 0.05) post.push({ at: ms + 30 + random() * 60, s: at(ms) });
  post.sort((a, b) => a.at - b.at);
  const before = new Vector3();
  let worst = 0;
  let lag = 0;
  for (let ms = 0; ms < 20_000; ms += 1000 * DT) {
    while (post.length && post[0].at <= ms) track.add(post[0].s, post.shift()!.at);
    if (!track.at(ms, DT)) continue;
    if (ms > 3000) {
      worst = Math.max(worst, Math.abs(track.position.distanceTo(before) / DT - 220));
      lag = Math.max(lag, track.position.distanceTo(at(ms).position) / 220);
    }
    before.copy(track.position);
  }
  assert.ok(worst < 40, `speed on screen is off by up to ${worst.toFixed(0)} m/s`);
  assert.ok(lag < 0.3, `shown ${lag.toFixed(2)} s late`);
});

const info = (id: number, more: Partial<CraftInfo> = {}): CraftInfo => ({
  id, name: `P${id}`, kind: 'pilot' as CraftInfo['kind'], aircraft: 'kestrel', livery: 'slate', team: 0, health: 100, max: 100, alive: true, ...more,
});
function start(mode: Begin['setup']['mode'], roster: CraftInfo[]) {
  const sent: ToServer[] = [];
  const clock = new ServerClock();
  let time = 1000;
  clock.now = () => time;
  const begin: Begin = {
    t: 'begin', setup: { mode, weather: 'clear', hour: 12, bots: 0 }, elapsed: 0, roster, team: 0, goal: 10, limit: 600,
    spawn: { id: 1, x: -11000, y: 2500, z: -2000, heading: 0, health: 100, max: 100, ammo: 4, safe: 5 },
  };
  const match = new OnlineMatch(begin, 1, clock, (m) => sent.push(m));
  const sim = new Simulation({ spec: AIRCRAFT[0], flightMode: 'arcade', mode: 'online', mission: 0, scenario: match.scenario() });
  match.attach(sim);
  sim.begin();
  /** Lets time pass. The second pilot flies 500 m in front of us. */
  const run = (seconds: number, fire = false, company = true) => {
    for (let t = 0; t < seconds; t += DT) {
      time += DT * 1000;
      if (company) {
        const f = new FlightModel(AIRCRAFT[0], 'arcade');
        const p = sim.flight.position;
        f.spawnAirborne(p.x, p.y, p.z - 500, 0);
        match.receive({ t: 'w', now: time, c: [[2, ...encodeState(time, f, false)]] });
      }
      sim.step(DT, { ...neutralInput(), fire });
      match.report(DT);
    }
  };
  return { match, sim, sent, run };
}

test('online: we report where we are and whom we hit, and the server decides the rest', () => {
  const { match, sim, sent, run } = start('dogfight', [info(1), info(2)]);
  run(1);
  const reports = sent.filter((m) => m.t === 's').length;
  assert.ok(reports >= 18 && reports <= 21, `${reports} reports in a second`);
  run(2, true);
  const hits = sent.filter((m) => m.t === 'hit');
  assert.ok(hits.length > 3 && hits.every((h) => h.id === 2 && h.n <= 12));
  assert.equal(sim.combat.enemies[0].health, 100, 'no damage before the server says so');

  match.receive({ t: 'hurt', id: 2, health: 40, by: 1, how: 'cannon' });
  assert.equal(sim.combat.enemies[0].health, 40);
  match.receive({ t: 'down', id: 2, by: 1, how: 'cannon', back: 5 });
  assert.equal(sim.combat.kills, 1);
  assert.equal(match.feed.at(-1)?.text, 'You shot down P2');
  run(0.5, false, false);
  assert.ok(sim.combat.enemies[0].hidden);
  match.receive({ ...match.begin.spawn, t: 'spawn', id: 2 });
  run(1);
  assert.ok(!sim.combat.enemies[0].hidden);
});

test('online: losing the jet is not the end of the match', () => {
  const { match, sim, sent, run } = start('dogfight', [info(1), info(2)]);
  run(1);
  match.receive({ t: 'hurt', id: 1, health: 30, by: 2, how: 'missile' });
  assert.equal(sim.combat.health, 30);
  match.receive({ t: 'down', id: 1, by: 2, how: 'missile', back: 5 });
  run(1);
  assert.ok(sim.downed && !sim.outcome);
  assert.match(sim.status!, /Shot down by P2\. Back in [45]/);
  assert.ok(!sent.some((m) => m.t === 'crash'), 'only our own crashes are reported');
  match.receive({ ...match.begin.spawn, t: 'spawn' });
  run(1);
  assert.deepEqual([sim.downed, sim.flight.crash, sim.combat.health], [false, null, 100]);
  // Into the ground.
  sim.flight.position.y = obstacleHeight(sim.flight.position.x, sim.flight.position.z) - 5;
  run(0.2);
  assert.equal(sent.filter((m) => m.t === 'crash').length, 1);
  match.finish({ title: 'P2 wins', detail: '', winners: [2], teams: [0, 0], table: [] });
  assert.deepEqual([sim.outcome?.title, sim.outcome?.win], ['P2 wins', false]);
});

test('online: friends are not targets, and somebody without lives stays down', () => {
  const { sim, sent, run } = start('fly', [info(1), info(2)]);
  run(2, true);
  assert.ok(sim.combat.enemies[0].friendly);
  assert.deepEqual([sim.combat.target, sent.filter((m) => m.t === 'hit').length], [null, 0]);
  const out = start('coop', [info(1, { alive: false }), info(2)]);
  out.run(1);
  assert.ok(out.sim.downed);
  assert.match(out.sim.status!, /No lives left/);
  assert.ok(!out.sent.some((m) => m.t === 's' || m.t === 'crash'));
});

test('vortices: stronger in hard turns and at low speed, visible only when pulling', () => {
  const level = circulation(1, 220, 500, 11, 38);
  const turn = circulation(7, 220, 500, 11, 38);
  assert.ok(Math.abs(turn / level - 7) < 1e-6);
  assert.ok(circulation(1, 110, 500, 11, 38) > level * 1.9);
  assert.ok(condensation(level, 0.5) < 0.05 && condensation(turn, 0.5) > 0.6);
  assert.ok(sinkRate(level, 11) > 0.3 && sinkRate(level, 11) < 6);
});

test('shock diamonds: further apart in a faster exhaust, none below the speed of sound', () => {
  assert.equal(cellSpacing(0.9), 0);
  assert.ok(Math.abs(cellSpacing(Math.SQRT2) - 1.306) < 1e-9);
  assert.ok(cellSpacing(jetMach(1)) > cellSpacing(jetMach(0.45)));
});
