import { Vector3 } from 'three';
import type { AircraftSpec } from '../aircraft/specs.ts';
import { Combat, type CombatEvent, type EnemyKind } from '../combat/combat.ts';
import { neutralInput, type ControlInput } from '../controls/controlMapper.ts';
import { AIRBASE, obstacleHeight, PLAY_RADIUS } from '../environment/world.ts';
import { holdPattern } from '../physics/autopilot.ts';
import { FlightModel, forwardFrom, type FlightMode } from '../physics/flightModel.ts';
import { clamp, rand, wrapAngle } from '../utils/math.ts';
import { buildScenario, COURSE, type GameMode, type Scenario, type Weather } from './scenarios.ts';

export interface Ring {
  position: Vector3;
  heading: number;
  radius: number;
}

export interface Outcome {
  win: boolean;
  title: string;
  detail: string;
  score: number;
  kills: number;
  time: number;
}

export type SimEvent = CombatEvent | { type: 'radio'; text: string } | { type: 'ring' } | { type: 'crash'; position: Vector3 } | { type: 'touchdown' };

export interface SimOptions {
  spec: AircraftSpec;
  flightMode: FlightMode;
  mode: GameMode;
  mission: number;
  /** Given for online matches, which are not in the list of scenarios. */
  scenario?: Scenario;
}

/** Sets points above the ground so that a jet can fly from each to the next. */
function layCourse(points: [number, number, number][]) {
  // Each gate clears the terrain halfway to its neighbours, not just below itself.
  const v = points.map(([x, z, h], i) => {
    let top = 0;
    for (const n of [points[i - 1], points[i + 1]])
      for (let t = 0; t <= 0.5; t += 0.05) {
        const [nx, nz] = n ?? points[i];
        top = Math.max(top, obstacleHeight(x + (nx - x) * t, z + (nz - z) * t));
      }
    return new Vector3(x, top + h * 0.7, z);
  });
  // Raise low gates next to high ones so no leg is steeper than the jet can fly.
  const link = (a: Vector3, b: Vector3) => {
    const drop = Math.hypot(a.x - b.x, a.z - b.z) * 0.4;
    if (a.y < b.y - drop) a.y = b.y - drop;
  };
  for (let i = 1; i < v.length; i++) link(v[i], v[i - 1]);
  for (let i = v.length - 2; i >= 0; i--) link(v[i], v[i + 1]);
  return v;
}

/** The whole game state, advanced by `step`. Knows nothing about rendering or input devices. */
export class Simulation {
  flight: FlightModel;
  combat: Combat;
  scenario: Scenario;
  options: SimOptions;
  hour: number;
  weather: Weather;
  elapsed = 0;
  stageIndex = 0;
  stageTime = 0;
  rings: Ring[] = [];
  ringIndex = 0;
  /** Points the title screen's autopilot flies round. */
  route: Vector3[] = [];
  routeIndex = 0;
  outcome: Outcome | null = null;
  /** Seconds since the outcome was decided. */
  overTime = 0;
  outOfBounds = false;
  shake = 0;
  /** Online: our jet is lost and a new one is on its way. */
  downed = false;
  /** Online: a short line about our own state. */
  status: string | null = null;
  lastInput: ControlInput = neutralInput();
  /** Free-form counters for scenario stages. */
  counters: Record<string, number> = {};
  onEvent: (e: SimEvent) => void = () => {};

  constructor(options: SimOptions) {
    this.options = options;
    this.flight = new FlightModel(options.spec, options.flightMode);
    this.combat = new Combat(options.spec.armor, options.spec.missiles);
    this.combat.emit = (e) => {
      if (e.type === 'playerHit') this.shake = Math.min(1, this.shake + 0.35);
      if (e.type === 'explosion') {
        const d = e.position.distanceTo(this.flight.position);
        this.shake = Math.min(1, this.shake + clamp(1 - d / 500, 0, 0.8));
      }
      this.onEvent(e);
    };
    this.scenario = options.scenario ?? buildScenario(options.mode === 'online' ? 'free' : options.mode, options.mission);
    this.hour = this.scenario.hour;
    this.weather = this.scenario.weather;
    if (this.scenario.start === 'runway') {
      this.flight.spawnOnPad(AIRBASE.x, AIRBASE.z + AIRBASE.length / 2 - 120, AIRBASE.heading);
    } else {
      const { x, z, heading, height } = this.scenario.start;
      this.flight.spawnAirborne(x, obstacleHeight(x, z) + height, z, heading);
    }
    if (options.mode === 'attract') this.route = layCourse(COURSE);
  }

  /** Called once the listeners are attached. */
  begin() {
    this.enterStage();
  }

  get stage() {
    return this.scenario.stages[this.stageIndex] ?? null;
  }

  radio(text: string) {
    this.onEvent({ type: 'radio', text });
  }

  private enterStage() {
    this.stageTime = 0;
    const stage = this.stage;
    if (!stage) return;
    if (stage.radio) this.radio(stage.radio);
    stage.enter?.(this);
  }

  step(dt: number, input: ControlInput) {
    this.elapsed += dt;
    this.stageTime += dt;
    this.hour = (this.hour + dt * this.scenario.hoursPerSecond) % 24;
    this.shake = Math.max(0, this.shake - dt * 1.3);
    const f = this.flight;

    if (this.outcome) {
      this.overTime += dt;
      if (!f.crash) input = f.onGround ? { ...neutralInput(), airbrake: true } : holdPattern(f);
    }

    const radius = Math.hypot(f.position.x, f.position.z);
    this.outOfBounds = radius > PLAY_RADIUS;
    if (this.outOfBounds && !f.onGround) {
      const home = Math.atan2(-f.position.x, f.position.z);
      const bank = clamp(wrapAngle(home - f.heading) * 1.5, -1.1, 1.1);
      input = {
        ...input,
        roll: f.mode === 'arcade' ? bank : clamp((bank - f.bank) * 1.5, -1, 1),
        pitch: f.mode === 'arcade' ? 0.05 : clamp(-f.pitch * 2 + Math.abs(f.bank) * 0.4, -1, 1),
      };
    }

    if (input.engine && !f.engineOn) f.engineOn = true;
    if (input.landing) f.toggleLanding();
    if (input.evade) this.combat.evade(f);
    if (input.camera) this.count('camera');

    this.lastInput = input;
    const wasGround = f.onGround;
    if (!f.crash) {
      f.step(dt, input);
      if (!wasGround && f.onGround) this.onEvent({ type: 'touchdown' });
      if (f.parkedOn) {
        f.fuel = Math.min(1, f.fuel + dt * 0.08);
        this.combat.health = Math.min(this.combat.maxHealth, this.combat.health + dt * 8);
      }
      if (f.stalled) this.shake = Math.max(this.shake, 0.18);
      if (f.afterburner) this.shake = Math.max(this.shake, 0.07);
    }
    this.combat.step(dt, f, input.fire && !this.outcome);
    this.updateRings();

    if (this.outcome) return;
    if (this.combat.authority) {
      if (f.crash && !this.downed) {
        this.lose(f.crash);
        this.combat.authority.crashed();
      }
      return;
    }
    if (!f.crash && this.combat.health <= 0) f.crash = 'You were shot down';
    if (f.crash) {
      this.shake = 1;
      this.onEvent({ type: 'crash', position: f.position.clone() });
      this.finish(false, f.crash);
      return;
    }

    const stage = this.stage;
    if (!stage) return;
    const failed = stage.failed?.(this);
    if (failed) this.finish(false, failed);
    else if (stage.done(this)) {
      this.stageIndex++;
      if (this.stage) this.enterStage();
      else this.finish(true, this.scenario.success);
    }
  }

  private updateRings() {
    const ring = this.rings[this.ringIndex];
    if (!ring) return;
    if (this.flight.position.distanceTo(ring.position) < ring.radius) {
      this.ringIndex++;
      this.onEvent({ type: 'ring' });
    }
  }

  // --- Online matches ---

  /** Our jet is gone, but the match goes on. */
  lose(why: string) {
    this.downed = true;
    this.flight.crash = why;
    this.shake = 1;
    this.onEvent({ type: 'crash', position: this.flight.position.clone() });
  }

  /** Back in the air with a new jet. */
  respawn(x: number, y: number, z: number, heading: number) {
    this.flight = new FlightModel(this.options.spec, this.options.flightMode);
    this.flight.spawnAirborne(x, y, z, heading);
    this.downed = false;
    this.shake = 0;
    const { combat } = this;
    combat.gunHeat = combat.missileCooldown = combat.evadeCooldown = combat.lock = 0;
    combat.overheated = false;
  }

  conclude({ win, title, detail }: { win: boolean; title: string; detail: string }) {
    if (!this.outcome) this.finish(win, detail, title);
  }

  private finish(win: boolean, detail: string, title = this.scenario.title) {
    this.outcome = {
      win,
      title,
      detail,
      score: this.combat.score,
      kills: this.combat.kills,
      time: this.elapsed,
    };
  }

  // --- helpers used by scenarios ---

  count(key: string, by = 1) {
    this.counters[key] = (this.counters[key] ?? 0) + by;
    return this.counters[key];
  }

  /** Spawn a loose formation ahead of the player. */
  spawnWave(kinds: EnemyKind[], distance = 3200) {
    const f = this.flight;
    const heading = f.heading + rand(-0.5, 0.5);
    const centre = f.position.clone().addScaledVector(forwardFrom(heading, 0), distance);
    if (Math.hypot(centre.x, centre.z) > PLAY_RADIUS - 1500) centre.multiplyScalar(0.5).setY(f.position.y);
    kinds.forEach((kind, i) => {
      const p = centre.clone().add(new Vector3((i - (kinds.length - 1) / 2) * 260, rand(50, 250), rand(-200, 200)));
      this.combat.spawn(kind, p, heading + (kind === 'drone' ? rand(-1, 1) : Math.PI));
    });
  }

  setCourse(points: [number, number, number][], radius = 95) {
    const v = layCourse(points);
    this.rings = v.map((position, i) => {
      const a = v[Math.max(0, i - 1)];
      const b = v[Math.min(v.length - 1, i + 1)];
      return { position, radius, heading: Math.atan2(b.x - a.x, -(b.z - a.z)) };
    });
    this.ringIndex = 0;
  }
}
