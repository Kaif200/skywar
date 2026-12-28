/**
 * An online match as the simulation sees it. Our own jet flies exactly as it does
 * alone; everybody else is moved along the path they report, and the server says
 * who was hit, who went down and who comes back.
 */
import { Quaternion, Vector3 } from 'three';
import { type Authority, type Combat, type Enemy, ENEMY_PROFILES } from '../combat/combat.ts';
import type { Scenario } from '../game/scenarios.ts';
import type { Simulation } from '../game/simulation.ts';
import { rand } from '../utils/math.ts';
import { type ServerClock, Track } from './interpolation.ts';
import { type Begin, type CraftInfo, decodeState, encodeState, FLAG, type MatchMessage, ONLINE_MODES, REPORT_EVERY, type Result, type ToServer } from './protocol.ts';

interface Other {
  info: CraftInfo;
  enemy: Enemy;
  track: Track;
  gun: number;
}
export interface Row {
  id: number;
  name: string;
  team: number;
  kills: number;
  deaths: number;
  assists: number;
}

const BULLET_SPEED = 1100;
const ZERO = new Vector3();

export class OnlineMatch implements Authority {
  readonly you: number;
  readonly begin: Begin;
  sim: Simulation | null = null;
  /** Latest news for the corner of the screen. */
  feed: { text: string; at: number; mine: boolean }[] = [];
  scores = new Map<number, Row>();
  teams: [number, number] = [0, 0];
  wave = 0;
  waves = 0;
  lives = 0;
  onChange: () => void = () => {};

  private others = new Map<number, Other>();
  private names = new Map<number, string>();
  private send: (m: ToServer) => void;
  private clock: ServerClock;
  private claims = new Map<number, number>();
  private since = { report: 0, claim: 0 };
  private safeUntil = 0;
  private back: { by: string; at: number } | null = null;
  private time = 0;

  constructor(begin: Begin, you: number, clock: ServerClock, send: (m: ToServer) => void) {
    this.begin = begin;
    this.you = you;
    this.clock = clock;
    this.send = send;
    for (const c of begin.roster) this.meet(c);
  }

  get mode() {
    return this.begin.setup.mode;
  }
  private name(id: number) {
    return id === this.you ? 'You' : (this.names.get(id) ?? 'Somebody');
  }

  scenario(): Scenario {
    const { setup, spawn, goal } = this.begin;
    const mode = ONLINE_MODES.find((m) => m.id === setup.mode)!;
    const text = { dogfight: `First to ${goal}`, teams: `First team to ${goal}`, coop: 'Defend the island', fly: 'Formation flight' }[setup.mode];
    return {
      title: mode.name, hour: setup.hour, hoursPerSecond: setup.mode === 'fly' ? 1 / 60 : 1 / 300, weather: setup.weather, success: '',
      start: { x: spawn.x, z: spawn.z, height: 0, heading: spawn.heading },
      stages: [{ text, done: () => false, progress: () => this.progress() }],
    };
  }

  private progress() {
    const mine = this.scores.get(this.you)?.kills ?? 0;
    const left = this.begin.limit ? Math.max(0, this.begin.limit - this.begin.elapsed - (this.sim?.elapsed ?? 0)) : 0;
    const clock = this.begin.limit ? `    ${Math.floor(left / 60)}:${String(Math.floor(left % 60)).padStart(2, '0')} left` : '';
    if (this.mode === 'dogfight') {
      const best = [...this.scores.values()].filter((r) => r.id !== this.you).sort((a, b) => b.kills - a.kills)[0];
      return `You ${mine}${best ? `, ${best.name} ${best.kills}` : ''}${clock}`;
    }
    if (this.mode === 'teams') return `Amber ${this.teams[0]}, Mint ${this.teams[1]}${clock}`;
    if (this.mode === 'coop') return `${this.wave ? `Wave ${this.wave} of ${this.waves}` : 'They are on their way'}, ${Math.max(0, this.lives)} ${this.lives === 1 ? 'life' : 'lives'} left`;
    return `${this.begin.roster.length} in the air`;
  }

  /** Called when the simulation for this match has been built. */
  attach(sim: Simulation) {
    this.sim = sim;
    const { combat } = sim;
    combat.authority = this;
    combat.enemies = [...this.others.values()].map((o) => o.enemy);
    this.place(this.begin.spawn);
    // Came back after losing the connection, but there are no lives left.
    if (this.begin.roster.find((c) => c.id === this.you)?.alive === false) {
      this.back = { by: '', at: Infinity };
      sim.downed = true;
      sim.flight.crash = 'Out of lives';
    }
  }

  private place(s: MatchSpawn) {
    const sim = this.sim!;
    sim.respawn(s.x, s.y, s.z, s.heading);
    sim.combat.health = s.health;
    sim.combat.maxHealth = s.max;
    sim.combat.ammo = s.ammo;
    this.back = null;
    this.safeUntil = this.time + s.safe;
  }

  private meet(info: CraftInfo) {
    this.names.set(info.id, info.name);
    if (info.id === this.you) return;
    const old = this.others.get(info.id);
    const profile = { ...ENEMY_PROFILES[info.kind], health: info.max };
    const enemy: Enemy = old?.enemy ?? {
      id: info.id, kind: info.kind, profile, position: new Vector3(0, -9999, 0), velocity: new Vector3(), quaternion: new Quaternion(),
      heading: 0, pitch: 0, bank: 0, speed: 0, health: info.health, state: 'attack', stateTime: 0, waypoint: ZERO,
      gunCooldown: 0, burst: 0, missileCooldown: 0, reachedTarget: false, tumble: ZERO,
    };
    enemy.profile = profile;
    enemy.health = info.health;
    enemy.label = info.name;
    enemy.friendly = this.mode === 'fly' || (info.team > 0 && info.team === this.begin.team);
    // Nobody is shown before we know where they are.
    enemy.hidden = true;
    enemy.look = { aircraft: info.aircraft, livery: info.livery, pose: {} };
    const other: Other = { info, enemy, track: old?.track ?? new Track(), gun: 0 };
    this.others.set(info.id, other);
    const list = this.sim?.combat.enemies;
    if (list && !list.includes(enemy)) list.push(enemy);
  }

  // --- Authority: what the simulation leaves to us ---

  move(dt: number, combat: Combat) {
    this.time += dt;
    const now = this.clock.now();
    for (const o of this.others.values()) {
      const { enemy: e, track } = o;
      const s = o.info.alive ? track.at(now, dt) : null;
      e.hidden = !s;
      if (!s) continue;
      e.position.copy(track.position);
      e.velocity.copy(track.velocity);
      e.quaternion.copy(track.quaternion);
      e.speed = track.velocity.length();
      e.look!.pose = s.motion;
      o.gun -= dt;
      if (s.flags & FLAG.firing && o.gun <= 0) {
        // Their tracers are for show. Whether they hit comes from the server.
        o.gun = 0.07;
        const ahead = new Vector3(rand(-0.004, 0.004), rand(-0.004, 0.004), -1).applyQuaternion(e.quaternion);
        const position = e.position.clone().addScaledVector(ahead, 9);
        combat.bullets.push({ position, velocity: ahead.multiplyScalar(BULLET_SPEED).add(e.velocity), life: 1.3, hostile: true, harmless: true });
        combat.emit({ type: 'gun', hostile: true, position });
      }
    }
    if (this.sim) this.sim.status = this.status();
  }

  hit(e: Enemy) {
    this.claims.set(e.id, (this.claims.get(e.id) ?? 0) + 1);
  }
  launch(e: Enemy) {
    this.send({ t: 'launch', id: e.id });
  }
  evade() {
    this.send({ t: 'evade' });
  }
  crashed() {
    this.send({ t: 'crash' });
    this.back ??= { by: 'You crashed. ', at: this.time + 5 };
  }

  private status() {
    if (this.back) {
      const wait = Math.ceil(this.back.at - this.time);
      return `${this.back.by}${Number.isFinite(wait) ? (wait > 0 ? `Back in ${wait}` : 'Ready') : 'No lives left. The others fly on'}`;
    }
    return this.time < this.safeUntil ? 'Protected for a moment' : null;
  }

  /** Reports our jet to the others. Called after every step. */
  report(dt: number) {
    const sim = this.sim;
    if (!sim) return;
    this.since.report += dt;
    this.since.claim += dt;
    if (this.since.report >= REPORT_EVERY) {
      this.since.report %= REPORT_EVERY;
      if (!sim.flight.crash) this.send({ t: 's', s: encodeState(this.clock.now(), sim.flight, sim.combat.sinceShot < 0.2) });
    }
    if (this.since.claim >= 0.1) {
      this.since.claim = 0;
      for (const [id, n] of this.claims) this.send({ t: 'hit', id, n: Math.min(n, 12) });
      this.claims.clear();
    }
  }

  // --- News from the server ---

  private say(text: string, mine = false) {
    this.feed = [...this.feed, { text, at: this.time, mine }].slice(-5);
  }

  /** Our jet is lost. */
  private fall(by: string, seconds: number) {
    const sim = this.sim!;
    this.back = { by: by ? `Shot down by ${by}. ` : 'You crashed. ', at: seconds ? this.time + seconds : Infinity };
    if (!sim.flight.crash) sim.lose(by ? 'You were shot down' : 'You went down');
  }

  receive(m: MatchMessage) {
    const { sim } = this;
    if (!sim) return;
    const { combat } = sim;
    const other = 'id' in m ? this.others.get(m.id) : undefined;
    const me = 'id' in m && m.id === this.you;
    switch (m.t) {
      case 'w': {
        const now = this.clock.now();
        for (const c of m.c) {
          const o = this.others.get(c[0]);
          if (o) o.track.add(decodeState(c).sample, now);
        }
        break;
      }
      case 'arrive':
        if (m.craft.id === this.you) break;
        if (!this.names.has(m.craft.id) && m.craft.kind === 'pilot') this.say(`${m.craft.name} joined`);
        this.others.get(m.craft.id)?.track.clear();
        this.meet(m.craft);
        this.begin.roster = [...this.begin.roster.filter((c) => c.id !== m.craft.id), m.craft];
        break;
      case 'gone':
        if (!other) break;
        other.info.alive = false;
        if (m.forever) {
          this.say(`${other.info.name} left`);
          this.others.delete(m.id);
          this.scores.delete(m.id);
          this.begin.roster = this.begin.roster.filter((c) => c.id !== m.id);
          combat.enemies = combat.enemies.filter((e) => e !== other.enemy);
          this.onChange();
        }
        break;
      case 'hurt':
        if (me) {
          combat.damagePlayer(Math.max(0, combat.health - m.health));
          combat.health = m.health;
        } else if (other) {
          other.enemy.health = m.health;
          if (m.by !== this.you && !other.enemy.hidden) combat.emit({ type: 'hit', position: other.enemy.position.clone() });
        }
        break;
      case 'heal':
        if (me) combat.health = m.health;
        else if (other) other.enemy.health = m.health;
        break;
      case 'down': {
        const by = m.by ? this.name(m.by) : '';
        const who = this.name(m.id);
        this.say(by ? `${by} shot down ${who === 'You' ? 'you' : who}` : `${who} crashed`, me || m.by === this.you);
        if (m.by === this.you) {
          combat.kills++;
          combat.score += 100;
        }
        if (me) this.fall(by, m.back);
        else if (other) {
          other.info.alive = false;
          if (!other.enemy.hidden) combat.wreck(other.enemy);
          other.track.clear();
        }
        break;
      }
      case 'spawn':
        if (me) this.place(m);
        else if (other) {
          other.info.alive = true;
          other.enemy.health = m.health;
          other.track.clear();
        }
        break;
      case 'missile': {
        const target = m.target === this.you ? null : (this.others.get(m.target)?.enemy ?? null);
        const position = new Vector3(...m.pos);
        combat.missiles.push({
          position, velocity: new Vector3(...m.vel), life: 10, hostile: m.target === this.you, target, decoyed: !target && m.target !== this.you, remote: m.id,
        });
        combat.emit({ type: 'missile', hostile: m.by !== this.you, position });
        break;
      }
      case 'decoy':
        for (const x of combat.missiles) if (x.remote === m.id) x.decoyed = true;
        break;
      case 'boom': {
        combat.missiles = combat.missiles.filter((x) => x.remote !== m.id);
        // Shown where the target is on our screen, which is a little behind the server.
        const at = m.hit === this.you ? sim.flight.position.clone() : this.others.get(m.hit)?.enemy.position.clone();
        combat.emit({ type: 'explosion', position: at ?? new Vector3(...m.pos), size: m.hit ? 0.8 : 0.5 });
        break;
      }
      case 'flares':
        if (other && !other.enemy.hidden) combat.flares(other.enemy.position, other.enemy.velocity);
        break;
      case 'ammo':
        combat.ammo = m.ammo;
        break;
      case 'notice':
        sim.radio(m.text);
        break;
      case 'score': {
        this.scores = new Map(
          m.table.map(([id, kills, deaths, assists]) => {
            const c = this.begin.roster.find((r) => r.id === id);
            return [id, { id, name: this.name(id), team: c?.team ?? 0, kills, deaths, assists }];
          }),
        );
        this.teams = m.teams;
        this.wave = m.wave;
        this.waves = m.waves;
        this.lives = m.lives;
        this.onChange();
        break;
      }
    }
  }

  /** The match has ended. The last seconds play out before the results are shown. */
  finish(r: Result) {
    this.sim?.conclude({ win: r.winners.includes(this.you), title: r.title, detail: r.detail });
  }
}

type MatchSpawn = Begin['spawn'];
