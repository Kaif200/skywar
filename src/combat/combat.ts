import { Quaternion, Vector3 } from 'three';
import type { JetMotion } from '../aircraft/surfaces.ts';
import { obstacleHeight } from '../environment/world.ts';
import { attitudeQuaternion, forwardFrom, type FlightModel } from '../physics/flightModel.ts';
import { spin } from '../physics/rotation.ts';
import { clamp, damp, DEG, rand, wrapAngle } from '../utils/math.ts';

/** `pilot` is another person, online. */
export type EnemyKind = 'drone' | 'fighter' | 'ace' | 'bomber' | 'pilot';

interface EnemyProfile {
  name: string;
  health: number;
  speed: number;
  turnRate: number;
  /** Aim error in radians; lower is deadlier. */
  spread: number;
  missiles: boolean;
  /** Chance to shake off a missile with flares. */
  flares: number;
  armed: boolean;
  score: number;
  radius: number;
}

export const ENEMY_PROFILES: Record<EnemyKind, EnemyProfile> = {
  drone: { name: 'Drone', health: 30, speed: 110, turnRate: 0.16, spread: 1, missiles: false, flares: 0, armed: false, score: 50, radius: 13 },
  fighter: { name: 'Raider', health: 60, speed: 195, turnRate: 0.36, spread: 0.028, missiles: false, flares: 0.35, armed: true, score: 100, radius: 11 },
  ace: { name: 'Ace', health: 120, speed: 225, turnRate: 0.47, spread: 0.017, missiles: true, flares: 0.65, armed: true, score: 250, radius: 11 },
  bomber: { name: 'Bomber', health: 150, speed: 120, turnRate: 0.1, spread: 1, missiles: false, flares: 0, armed: false, score: 200, radius: 20 },
  pilot: { name: 'Pilot', health: 100, speed: 200, turnRate: 0.4, spread: 1, missiles: true, flares: 0, armed: true, score: 100, radius: 13 },
};

export interface Enemy {
  id: number;
  kind: EnemyKind;
  profile: EnemyProfile;
  position: Vector3;
  velocity: Vector3;
  quaternion: Quaternion;
  heading: number;
  pitch: number;
  bank: number;
  speed: number;
  health: number;
  state: 'patrol' | 'attack' | 'evade' | 'dying';
  stateTime: number;
  waypoint: Vector3;
  gunCooldown: number;
  burst: number;
  missileCooldown: number;
  reachedTarget: boolean;
  /** Angular velocity once shot down. */
  tumble: Vector3;
  /** Set for people online: what they fly and what they are doing with it. */
  look?: { aircraft: string; livery: string; pose: Partial<JetMotion> };
  /** Waiting to come back after being shot down. */
  hidden?: boolean;
  /** On our side: never locked, never hurt. */
  friendly?: boolean;
  /** Name shown instead of the type of enemy. */
  label?: string;
}

/** Whoever decides about the others in an online match. Without one, this class does. */
export interface Authority {
  /** Moves everybody else. */
  move(dt: number, combat: Combat): void;
  /** One of our rounds struck somebody. */
  hit(e: Enemy): void;
  launch(e: Enemy): void;
  evade(): void;
  crashed(): void;
}

export interface Bullet {
  position: Vector3;
  velocity: Vector3;
  life: number;
  hostile: boolean;
  /** Only for show. */
  harmless?: boolean;
}

export interface Missile {
  position: Vector3;
  velocity: Vector3;
  life: number;
  hostile: boolean;
  target: Enemy | null;
  /** Fooled by countermeasures, so it flies on without guidance. */
  decoyed: boolean;
  /** The target has already had its one chance to defend. */
  defended?: boolean;
  /** Its number on the server, which decides where it ends. */
  remote?: number;
}

export type CombatEvent =
  | { type: 'gun'; hostile: boolean; position: Vector3 }
  | { type: 'missile'; hostile: boolean; position: Vector3 }
  | { type: 'explosion'; position: Vector3; size: number }
  | { type: 'hit'; position: Vector3 }
  | { type: 'playerHit'; amount: number }
  | { type: 'kill'; enemy: Enemy }
  | { type: 'locked' }
  | { type: 'flare'; position: Vector3; velocity: Vector3 };

const LOCK_RANGE = 4200;
const LOCK_CONE = 17 * DEG;
const LOCK_TIME = 1.6;
const BULLET_SPEED = 1100;
const MISSILE_SPEED = 560;
export const MAX_ENEMIES = 10;

const segmentDistance = (a: Vector3, b: Vector3, p: Vector3) => {
  const abx = b.x - a.x, aby = b.y - a.y, abz = b.z - a.z;
  const len2 = abx * abx + aby * aby + abz * abz || 1e-6;
  const t = clamp(((p.x - a.x) * abx + (p.y - a.y) * aby + (p.z - a.z) * abz) / len2, 0, 1);
  return Math.hypot(a.x + abx * t - p.x, a.y + aby * t - p.y, a.z + abz * t - p.z);
};

/** Fictional air combat: AI pilots, cannon, homing missiles and countermeasures. */
export class Combat {
  enemies: Enemy[] = [];
  bullets: Bullet[] = [];
  missiles: Missile[] = [];
  health = 100;
  maxHealth = 100;
  score = 0;
  kills = 0;
  ammo = 6;
  maxAmmo = 6;
  target: Enemy | null = null;
  /** 0..1; 1 means locked. */
  lock = 0;
  gunHeat = 0;
  overheated = false;
  evadeCooldown = 0;
  missileCooldown = 0;
  incoming = false;
  /** Seconds since our cannon last fired. */
  sinceShot = 99;
  authority: Authority | null = null;
  emit: (e: CombatEvent) => void = () => {};

  private nextId = 1;
  private gunTimer = 0;
  private reload = 0;
  private fwd = new Vector3();
  private tmp = new Vector3();
  private prev = new Vector3();

  constructor(health: number, missiles: number) {
    this.health = this.maxHealth = health;
    this.ammo = this.maxAmmo = missiles;
  }

  spawn(kind: EnemyKind, position: Vector3, heading: number, waypoint?: Vector3): Enemy | null {
    if (this.enemies.length >= MAX_ENEMIES) return null;
    const profile = ENEMY_PROFILES[kind];
    const p = position.clone();
    p.y = Math.max(p.y, obstacleHeight(p.x, p.z) + 350);
    const enemy: Enemy = {
      id: this.nextId++, kind, profile, position: p,
      velocity: forwardFrom(heading, 0).multiplyScalar(profile.speed),
      quaternion: attitudeQuaternion(heading, 0, 0),
      heading, pitch: 0, bank: 0, speed: profile.speed, health: profile.health,
      state: 'patrol', stateTime: 0,
      waypoint: waypoint?.clone() ?? this.randomWaypoint(p),
      gunCooldown: rand(1, 3), burst: 6, missileCooldown: rand(6, 12), reachedTarget: false, tumble: new Vector3(rand(-0.9, 0.2), rand(-0.5, 0.5), rand(2.4, 4.4) * (Math.random() < 0.5 ? -1 : 1)),
    };
    this.enemies.push(enemy);
    return enemy;
  }

  get alive() {
    return this.enemies.filter((e) => e.state !== 'dying' && !e.friendly && !e.hidden).length;
  }

  private randomWaypoint(from: Vector3) {
    const p = new Vector3(from.x + rand(-3500, 3500), 0, from.z + rand(-3500, 3500));
    p.clampLength(0, 9500);
    p.y = obstacleHeight(p.x, p.z) + rand(500, 1400);
    return p;
  }

  step(dt: number, player: FlightModel, firing: boolean) {
    this.fwd.set(0, 0, -1).applyQuaternion(player.quaternion);
    this.evadeCooldown = Math.max(0, this.evadeCooldown - dt);
    this.missileCooldown = Math.max(0, this.missileCooldown - dt);
    this.sinceShot += dt;
    if (!this.authority && this.ammo < this.maxAmmo && (this.reload += dt) > 11) {
      this.ammo++;
      this.reload = 0;
    }
    this.updateLock(dt, player);
    this.updateWeapons(dt, player, firing);
    this.authority?.move(dt, this);
    for (const e of this.enemies) if (!this.authority || e.state === 'dying') this.updateEnemy(e, dt, player);
    this.enemies = this.enemies.filter((e) => !(e.state === 'dying' && this.finishDying(e)));
    this.updateBullets(dt, player);
    this.updateMissiles(dt, player);
  }

  /** Roll away and drop flares. Returns false while recharging. */
  evade(player: FlightModel) {
    if (this.evadeCooldown > 0 || player.onGround) return false;
    this.evadeCooldown = 7;
    player.startEvade();
    for (const m of this.missiles)
      if (m.hostile && !m.remote && m.position.distanceTo(player.position) < 2600) m.decoyed = true;
    this.flares(player.position, player.velocity);
    this.authority?.evade();
    return true;
  }

  /** Throws out a handful of burning flares. */
  flares(from: Vector3, moving: Vector3) {
    for (let i = 0; i < 10; i++)
      this.emit({
        type: 'flare',
        position: from.clone(),
        velocity: moving.clone().multiplyScalar(0.55).add(new Vector3(rand(-45, 45), rand(-50, -5), rand(-45, 45))),
      });
  }

  /** Leaves a tumbling wreck where somebody was shot down online. */
  wreck(e: Enemy) {
    this.enemies.push({
      ...e, id: -e.id, state: 'dying', stateTime: 0, hidden: false, label: undefined,
      position: e.position.clone(), velocity: e.velocity.clone(), quaternion: e.quaternion.clone(),
      tumble: new Vector3(rand(-0.9, 0.2), rand(-0.5, 0.5), rand(2.4, 4.4) * (Math.random() < 0.5 ? -1 : 1)),
    });
    this.emit({ type: 'explosion', position: e.position.clone(), size: 1 });
  }

  damagePlayer(amount: number) {
    this.health = Math.max(0, this.health - amount);
    this.emit({ type: 'playerHit', amount });
  }

  private updateLock(dt: number, player: FlightModel) {
    const angleTo = (e: Enemy) => this.tmp.copy(e.position).sub(player.position).angleTo(this.fwd);
    const inRange = (e: Enemy) => e.state !== 'dying' && !e.friendly && !e.hidden && e.position.distanceTo(player.position) < LOCK_RANGE;

    let best: Enemy | null = null;
    let bestScore = Infinity;
    for (const e of this.enemies) {
      if (!inRange(e)) continue;
      // Prefer the current target so the box does not flicker between neighbours.
      const score = angleTo(e) + e.position.distanceTo(player.position) / 20000 - (e === this.target ? 0.12 : 0);
      if (score < bestScore) {
        bestScore = score;
        best = e;
      }
    }
    if (best !== this.target) {
      this.target = best;
      this.lock = 0;
    }
    if (!this.target) return;
    const was = this.lock;
    this.lock = angleTo(this.target) < LOCK_CONE ? Math.min(1, this.lock + dt / LOCK_TIME) : Math.max(0, this.lock - dt * 1.6);
    if (was < 1 && this.lock >= 1) this.emit({ type: 'locked' });
  }

  private updateWeapons(dt: number, player: FlightModel, firing: boolean) {
    this.gunTimer -= dt;
    this.gunHeat = Math.max(0, this.gunHeat - dt * 0.28);
    if (this.overheated && this.gunHeat < 0.35) this.overheated = false;
    if (!firing || player.onGround) return;

    const t = this.target;
    const distance = t ? t.position.distanceTo(player.position) : Infinity;
    if (t && this.lock >= 1 && this.ammo > 0 && this.missileCooldown <= 0 && distance > 450) {
      this.missileCooldown = 4;
      this.gunTimer = 0.5;
      if (this.authority) {
        this.authority.launch(t);
        return;
      }
      this.ammo--;
      const position = player.position.clone().add(new Vector3(this.ammo % 2 ? 3 : -3, -1, 0).applyQuaternion(player.quaternion));
      this.missiles.push({
        position, life: 9, hostile: false, target: t, decoyed: false,
        velocity: this.fwd.clone().multiplyScalar(player.speed + 90),
      });
      this.emit({ type: 'missile', hostile: false, position });
      return;
    }
    if (this.gunTimer > 0 || this.overheated) return;

    this.gunTimer = 0.055;
    this.sinceShot = 0;
    this.gunHeat += 0.034;
    if (this.gunHeat >= 1) this.overheated = true;
    const dir = this.fwd.clone();
    if (t && distance < 1600) {
      // Gentle aim assist towards the lead point; hands are less precise than a stick.
      const lead = this.leadPoint(player.position, player.velocity, t.position, t.velocity);
      const want = lead.sub(player.position).normalize();
      if (want.angleTo(dir) < 7 * DEG) dir.copy(want);
    }
    dir.x += rand(-0.003, 0.003);
    dir.y += rand(-0.003, 0.003);
    const position = player.position.clone().addScaledVector(this.fwd, 9);
    this.bullets.push({ position, velocity: dir.multiplyScalar(BULLET_SPEED).add(player.velocity), life: 1.7, hostile: false });
    this.emit({ type: 'gun', hostile: false, position });
  }

  private leadPoint(from: Vector3, fromVel: Vector3, target: Vector3, targetVel: Vector3) {
    const t = from.distanceTo(target) / BULLET_SPEED;
    return target.clone().addScaledVector(targetVel, t).addScaledVector(fromVel, -t);
  }

  private updateEnemy(e: Enemy, dt: number, player: FlightModel) {
    e.stateTime += dt;
    if (e.state === 'dying') {
      // Out of control: the airframe tumbles freely while it falls.
      e.velocity.y -= 14 * dt;
      e.position.addScaledVector(e.velocity, dt);
      spin(e.quaternion, e.tumble, dt);
      return;
    }

    const toPlayer = player.position.clone().sub(e.position);
    const distance = toPlayer.length();
    const nose = forwardFrom(e.heading, e.pitch);
    const offNose = nose.angleTo(toPlayer);
    const setState = (s: Enemy['state']) => {
      if (e.state !== s) {
        e.state = s;
        e.stateTime = 0;
      }
    };

    if (e.profile.armed && !player.onGround) {
      const chased = distance < 1300 && offNose > 125 * DEG && this.fwd.angleTo(toPlayer.clone().negate()) < 25 * DEG;
      if (e.state === 'evade') {
        if (e.stateTime > 3.5) setState('attack');
      } else if (chased && e.stateTime > 4) {
        setState('evade');
        // Break hard to one side and change height.
        const side = e.heading + (Math.random() < 0.5 ? -1 : 1) * rand(1.4, 2.4);
        e.waypoint.copy(e.position).addScaledVector(forwardFrom(side, rand(-0.25, 0.4)), 3000);
      } else if (distance < 6500) setState('attack');
      else setState('patrol');
    } else setState('patrol');

    let goal = e.waypoint;
    let speed = e.profile.speed;
    if (e.state === 'attack') {
      // After a head-on pass, extend before turning back in to avoid ramming.
      goal = distance < 260
        ? e.position.clone().addScaledVector(nose, 1500).add(new Vector3(0, 300, 0))
        : this.leadPoint(e.position, e.velocity, player.position, player.velocity);
      speed *= distance > 2500 ? 1.25 : distance < 700 ? 0.85 : 1;
    } else if (e.state === 'patrol') {
      if (e.position.distanceTo(e.waypoint) < 500) {
        if (e.kind === 'bomber') e.reachedTarget = true;
        else e.waypoint = this.randomWaypoint(e.position);
      }
      // Without weapons, keep to a leisurely course; fighters close in from afar.
      if (e.profile.armed && !player.onGround) goal = player.position;
    } else speed *= 1.15;

    const d = goal.clone().sub(e.position);
    let wantPitch = Math.atan2(d.y, Math.hypot(d.x, d.z));
    const wantHeading = Math.atan2(d.x, -d.z);
    for (const t of [1.5, 4]) {
      const ahead = obstacleHeight(e.position.x + e.velocity.x * t, e.position.z + e.velocity.z * t);
      const clearance = e.position.y + e.velocity.y * t - ahead;
      if (clearance < 180) wantPitch = Math.max(wantPitch, clamp((180 - clearance) / 220, 0.1, 0.9));
    }
    const turn = clamp(wrapAngle(wantHeading - e.heading) * 1.4, -1, 1) * e.profile.turnRate;
    e.heading = wrapAngle(e.heading + turn * dt);
    e.pitch += clamp((clamp(wantPitch, -0.6, 0.9) - e.pitch) * 1.6, -0.6, 0.6) * dt;
    e.bank = damp(e.bank, (turn / e.profile.turnRate) * 72 * DEG, 2.5, dt);
    e.speed = damp(e.speed, speed, 0.7, dt);
    attitudeQuaternion(e.heading, e.pitch, e.bank, e.quaternion);
    forwardFrom(e.heading, e.pitch, e.velocity).multiplyScalar(e.speed);
    e.position.addScaledVector(e.velocity, dt);

    if (e.position.y < obstacleHeight(e.position.x, e.position.z) + 6) this.hurt(e, 999, false);
    if (e.state !== 'attack') return;

    e.gunCooldown -= dt;
    e.missileCooldown -= dt;
    if (offNose < 7 * DEG && distance < 1000 && e.gunCooldown <= 0) {
      // Six-round bursts separated by a pause the player can use.
      e.burst--;
      e.gunCooldown = e.burst > 0 ? 0.09 : rand(1.3, 2.4);
      if (e.burst <= 0) e.burst = 6;
      const aim = this.leadPoint(e.position, e.velocity, player.position, player.velocity).sub(e.position).normalize();
      const s = e.profile.spread;
      aim.add(new Vector3(rand(-s, s), rand(-s, s), rand(-s, s))).normalize();
      const position = e.position.clone().addScaledVector(nose, 9);
      this.bullets.push({ position, velocity: aim.multiplyScalar(BULLET_SPEED).add(e.velocity), life: 1.2, hostile: true });
      this.emit({ type: 'gun', hostile: true, position });
    }
    if (e.profile.missiles && offNose < 16 * DEG && distance > 900 && distance < 3200 && e.missileCooldown <= 0) {
      e.missileCooldown = rand(12, 18);
      const position = e.position.clone();
      this.missiles.push({ position, velocity: nose.multiplyScalar(e.speed + 60), life: 8, hostile: true, target: null, decoyed: false });
      this.emit({ type: 'missile', hostile: true, position });
    }
  }

  private finishDying(e: Enemy) {
    const ground = obstacleHeight(e.position.x, e.position.z);
    if (e.stateTime < 2.2 && e.position.y > ground + 5) return false;
    this.emit({ type: 'explosion', position: e.position.clone(), size: 1.5 });
    return true;
  }

  private hurt(e: Enemy, amount: number, byPlayer: boolean) {
    if (e.state === 'dying') return;
    e.health -= amount;
    if (e.health > 0) return;
    e.state = 'dying';
    e.stateTime = 0;
    this.emit({ type: 'explosion', position: e.position.clone(), size: 1 });
    this.kills++;
    if (byPlayer) this.score += e.profile.score;
    this.emit({ type: 'kill', enemy: e });
  }

  private updateBullets(dt: number, player: FlightModel) {
    this.bullets = this.bullets.filter((b) => {
      this.prev.copy(b.position);
      b.position.addScaledVector(b.velocity, dt);
      b.life -= dt;
      if (b.life <= 0) return false;
      if (b.harmless) return b.position.y > obstacleHeight(b.position.x, b.position.z);
      if (b.hostile) {
        if (segmentDistance(this.prev, b.position, player.position) < 8) {
          if (!player.evading) this.damagePlayer(2.5);
          return false;
        }
      } else {
        for (const e of this.enemies)
          if (e.state !== 'dying' && !e.friendly && !e.hidden && segmentDistance(this.prev, b.position, e.position) < e.profile.radius) {
            this.emit({ type: 'hit', position: b.position.clone().lerp(this.prev, 0.5) });
            if (this.authority) this.authority.hit(e);
            else this.hurt(e, 7, true);
            return false;
          }
      }
      return b.position.y > obstacleHeight(b.position.x, b.position.z);
    });
  }

  private updateMissiles(dt: number, player: FlightModel) {
    this.incoming = false;
    this.missiles = this.missiles.filter((m) => {
      this.prev.copy(m.position);
      m.life -= dt;
      const targetPos = m.decoyed ? null : m.hostile ? player.position : m.target && m.target.state !== 'dying' ? m.target.position : null;
      const speed = Math.min(m.velocity.length() + 260 * dt, m.hostile ? MISSILE_SPEED * 0.8 : MISSILE_SPEED);
      const dir = m.velocity.clone().normalize();
      if (targetPos) {
        const vel = m.hostile ? player.velocity : m.target!.velocity;
        const t = m.position.distanceTo(targetPos) / speed;
        const want = targetPos.clone().addScaledVector(vel, Math.min(t, 2)).sub(m.position).normalize();
        const angle = dir.angleTo(want);
        if (angle > 1e-4) dir.lerp(want, Math.min(1, ((m.remote ? 1.15 : m.hostile ? 0.75 : 1.9) * dt) / angle)).normalize();
        if (m.hostile) this.incoming = true;
      }
      if (m.remote) {
        m.velocity.copy(dir).multiplyScalar(speed);
        m.position.addScaledVector(m.velocity, dt);
        return m.life > 0;
      }
      const prey = m.hostile ? null : m.target;
      if (prey && !m.decoyed && !m.defended && m.position.distanceTo(prey.position) < 650) {
        m.defended = true;
        if (Math.random() < prey.profile.flares) {
          m.decoyed = true;
          for (let i = 0; i < 6; i++)
            this.emit({ type: 'flare', position: prey.position.clone(), velocity: prey.velocity.clone().multiplyScalar(0.5).add(new Vector3(rand(-40, 40), rand(-45, 0), rand(-40, 40))) });
        }
      }
      m.velocity.copy(dir).multiplyScalar(speed);
      m.position.addScaledVector(m.velocity, dt);

      const fuse = m.hostile ? 14 : 22;
      if (targetPos && segmentDistance(this.prev, m.position, targetPos) < fuse) {
        this.emit({ type: 'explosion', position: m.position.clone(), size: 0.8 });
        if (m.hostile) this.damagePlayer(player.evading ? 6 : 28);
        else this.hurt(m.target!, 90, true);
        return false;
      }
      if (m.life <= 0 || m.position.y < obstacleHeight(m.position.x, m.position.z)) {
        this.emit({ type: 'explosion', position: m.position.clone(), size: 0.5 });
        return false;
      }
      return true;
    });
  }
}
