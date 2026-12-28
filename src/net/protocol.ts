/** Messages between the game and `server/app.py`. The rules live in `server/match`. */
import { Quaternion, Vector3 } from 'three';
import type { JetMotion } from '../aircraft/surfaces.ts';
import type { EnemyKind } from '../combat/combat.ts';
import type { Weather } from '../game/scenarios.ts';
import type { FlightModel } from '../physics/flightModel.ts';

export const VERSION = 1;
/** Seconds between two reports of where our jet is. */
export const REPORT_EVERY = 0.05;

export type OnlineMode = 'dogfight' | 'teams' | 'coop' | 'fly';
export const ONLINE_MODES: { id: OnlineMode; name: string; blurb: string }[] = [
  { id: 'dogfight', name: 'Dogfight', blurb: 'Everyone for themselves. First to 10.' },
  { id: 'teams', name: 'Teams', blurb: 'Amber against Mint. First to 15.' },
  { id: 'coop', name: 'Defend the island', blurb: 'Together against five waves of raiders.' },
  { id: 'fly', name: 'Fly together', blurb: 'No weapons, no score. Just formation.' },
];
export const TEAMS = [{ name: 'None', color: '#d6f5ea' }, { name: 'Amber', color: '#ffbe5c' }, { name: 'Mint', color: '#7fe0c3' }];

export interface Setup {
  mode: OnlineMode;
  weather: Weather;
  hour: number;
  bots: number;
}
export interface Member {
  id: number;
  name: string;
  aircraft: string;
  livery: string;
  team: number;
  ready: boolean;
  connected: boolean;
}
export interface RoomInfo {
  code: string;
  host: number;
  phase: 'lobby' | 'match' | 'results';
  setup: Setup;
  players: Member[];
}
export interface CraftInfo {
  id: number;
  name: string;
  kind: EnemyKind;
  aircraft: string;
  livery: string;
  team: number;
  health: number;
  max: number;
  alive: boolean;
}
export interface Spawn {
  id: number;
  x: number;
  y: number;
  z: number;
  heading: number;
  health: number;
  max: number;
  ammo: number;
  /** Seconds during which nothing can hurt this jet. */
  safe: number;
}
export interface Result {
  title: string;
  detail: string;
  winners: number[];
  teams: [number, number];
  table: { id: number; name: string; team: number; kills: number; deaths: number; assists: number; bot: boolean }[];
}
type Triple = [number, number, number];

export interface Begin {
  t: 'begin';
  setup: Setup;
  elapsed: number;
  roster: CraftInfo[];
  team: number;
  goal: number;
  /** Seconds the match may last, or 0. */
  limit: number;
  spawn: Spawn;
}

export type FromServer =
  | { t: 'joined'; you: number; token: string; room: RoomInfo }
  | { t: 'refused'; reason: 'version' | 'busy' | 'missing' | 'full' | 'broken'; text: string }
  | { t: 'room'; room: RoomInfo }
  | { t: 'pong'; c: number; s: number }
  | { t: 'invalid' }
  | { t: 'over'; result: Result }
  | MatchMessage;

export type MatchMessage =
  | Begin
  | { t: 'w'; now: number; c: number[][] }
  | { t: 'score'; table: [number, number, number, number][]; teams: [number, number]; wave: number; waves: number; lives: number }
  | { t: 'arrive'; craft: CraftInfo }
  | { t: 'gone'; id: number; forever?: boolean }
  | { t: 'hurt'; id: number; health: number; by: number; how: 'cannon' | 'missile' }
  | { t: 'heal'; id: number; health: number }
  | { t: 'down'; id: number; by: number; how: 'cannon' | 'missile' | 'crash'; back: number }
  | ({ t: 'spawn' } & Spawn)
  | { t: 'missile'; id: number; by: number; target: number; pos: Triple; vel: Triple }
  | { t: 'decoy'; id: number }
  | { t: 'boom'; id: number; hit: number; pos: Triple }
  | { t: 'flares'; id: number }
  | { t: 'ammo'; ammo: number }
  | { t: 'notice'; text: string };

export type ToServer =
  | { t: 'join'; v: number; code: string | null; token?: string; name: string; aircraft: string; livery: string }
  | { t: 'profile'; name: string; aircraft: string; livery: string }
  | { t: 'ready'; on: boolean }
  | ({ t: 'setup' } & Setup)
  | { t: 'start' }
  | { t: 'lobby' }
  | { t: 'leave' }
  | { t: 'ping'; c: number }
  | { t: 's'; s: number[] }
  | { t: 'hit'; id: number; n: number }
  | { t: 'launch'; id: number }
  | { t: 'evade' }
  | { t: 'crash' };

/** Bits of the flags number. The same ones are in `server/match/craft.py`. */
export const FLAG = { afterburner: 1, airbrake: 2, landing: 4, onGround: 8, evading: 16, firing: 32 };

/** Where a jet was at one moment. */
export interface Sample {
  /** Server time, ms. */
  t: number;
  position: Vector3;
  quaternion: Quaternion;
  velocity: Vector3;
  flags: number;
  motion: Partial<JetMotion>;
}

const fix = (v: number, digits: number) => {
  const k = 10 ** digits;
  return Math.round((Number.isFinite(v) ? v : 0) * k) / k;
};

export function encodeState(t: number, f: FlightModel, firing: boolean): number[] {
  const { position: p, quaternion: q, velocity: v, demand } = f;
  const flags =
    (f.afterburner ? FLAG.afterburner : 0) | (f.airbrake ? FLAG.airbrake : 0) | (f.gearDown ? FLAG.landing : 0) |
    (f.onGround ? FLAG.onGround : 0) | (f.evading ? FLAG.evading : 0) | (firing ? FLAG.firing : 0);
  return [
    fix(t, 0), fix(p.x, 2), fix(p.y, 2), fix(p.z, 2), fix(q.x, 4), fix(q.y, 4), fix(q.z, 4), fix(q.w, 4),
    fix(v.x, 1), fix(v.y, 1), fix(v.z, 1), flags,
    fix(f.throttle, 2), fix(demand.roll, 2), fix(demand.pitch, 2), fix(demand.yaw, 2), fix(f.alpha, 2), fix(f.gLoad, 1),
  ];
}

/** Reads one jet out of a snapshot: its id followed by the numbers written above. */
export function decodeState(s: number[]): { id: number; sample: Sample } {
  const [id, t, px, py, pz, qx, qy, qz, qw, vx, vy, vz, flags, throttle, roll, pitch, yaw, alpha, gLoad] = s;
  return {
    id,
    sample: {
      t, flags,
      position: new Vector3(px, py, pz), quaternion: new Quaternion(qx, qy, qz, qw).normalize(), velocity: new Vector3(vx, vy, vz),
      motion: {
        throttle, roll, pitch, yaw, alpha, gLoad,
        afterburner: !!(flags & FLAG.afterburner), airbrake: !!(flags & FLAG.airbrake), landing: !!(flags & FLAG.landing), onGround: !!(flags & FLAG.onGround),
      },
    },
  };
}
