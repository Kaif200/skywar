/**
 * The city of Ansel, laid out by wave function collapse in two passes.
 *
 *  1. Streets. Lot tiles know their position inside a block, so neighbouring
 *     tiles can only agree on rectangles of a sensible size, and road tiles only
 *     join end to end. The result is a street grid with uneven, realistic blocks.
 *  2. Buildings. Each block is filled with pieces (towers, slabs, terraces,
 *     courtyards, plazas) whose edges decide what may stand next to what.
 *
 * The plan is the same on every machine, so the renderer, the collision test and
 * the multiplayer server all agree about where the buildings are.
 */
import { CITY, CITY_SIZE, CITY_WEST } from '../environment/layout.ts';
import { clamp01, lerp, seeded, smoothstep } from '../utils/math.ts';
import { noise2 } from '../utils/noise.ts';
import { collapse, opposite } from './wfc.ts';

export const Style = {
  glass: 0, ribbon: 1, brick: 2, stone: 3, balcony: 4, shed: 5, plant: 6, mast: 7,
} as const;

export interface Box {
  /** Centre of the footprint, world metres. */
  x: number;
  z: number;
  w: number;
  d: number;
  bottom: number;
  top: number;
  style: number;
  seed: number;
}

export type Ground = 'road' | 'built' | 'plaza' | 'park' | 'court' | 'yard';
export interface CityPlan {
  /** Road connections (north 1, east 2, south 4, west 8) or 0 for a lot. */
  roads: Uint8Array;
  ground: Ground[];
  /** Index into `buildings` of whatever stands on each cell, or -1. */
  owner: Int16Array;
  buildings: Box[][];
  blocks: { x: number; y: number; w: number; h: number; zone: Zone }[];
}

export type Zone = 'core' | 'mid' | 'homes' | 'works' | 'park';

const N = CITY.cells;
const S = CITY.cell;
const NORTH = CITY.z - CITY_SIZE / 2;
export const cellX = (cx: number) => CITY_WEST + (cx + 0.5) * S;
export const cellZ = (cy: number) => NORTH + (cy + 0.5) * S;

/** 0 at the edge of town, 1 in the middle of the two business districts. */
export function density(x: number, z: number) {
  const main = Math.exp(-(((x - CITY_WEST - 560) / 430) ** 2) - ((z - CITY.z - 40) / 400) ** 2);
  const second = 0.62 * Math.exp(-(((x - CITY_WEST - 1330) / 230) ** 2) - ((z - CITY.z + 470) / 230) ** 2);
  return clamp01(Math.max(main, second) + noise2(x / 260, z / 260) * 0.1);
}

// ── Pass 1: streets ──────────────────────────────────────────────────────────

const MIN_BLOCK = 3;
const MAX_BLOCK = 6;
/** Where a cell sits along one axis of its block, and whether it is the last one. */
const AXIS: { at: number; last: boolean }[] = [];
for (let at = 0; at < MAX_BLOCK; at++) {
  if (at < MAX_BLOCK - 1) AXIS.push({ at, last: false });
  if (at >= MIN_BLOCK - 1) AXIS.push({ at, last: true });
}
const ROADS = [5, 10, 7, 11, 13, 14, 15, 3, 6, 9, 12];
const LOTS = AXIS.flatMap((x) => AXIS.map((y) => ({ x, y })));
const AVENUE_ROWS = [27, 47, 66];
const AVENUE_COLUMNS = [16, 38, 61];
/** Streets that run straight through the whole city. */
export const AVENUES = { rows: AVENUE_ROWS, columns: AVENUE_COLUMNS };

const joins = (mask: number, dir: number) => (mask >> dir) & 1;
const next = (a: { at: number; last: boolean }, b: { at: number; last: boolean }) => !a.last && b.at === a.at + 1;

/** Tiles 0..10 are roads, the rest are lots. */
function streetsFit(a: number, b: number, dir: number): boolean {
  const roadA = a < ROADS.length;
  const roadB = b < ROADS.length;
  if (roadA && roadB) {
    // Junctions never touch each other, or whole districts would turn into asphalt.
    const straight = ROADS[a] === 5 || ROADS[a] === 10 || ROADS[b] === 5 || ROADS[b] === 10;
    return straight && joins(ROADS[a], dir) === 1 && joins(ROADS[b], opposite(dir)) === 1;
  }
  if (roadA) {
    if (joins(ROADS[a], dir)) return false;
    const lot = LOTS[b - ROADS.length];
    return dir === 0 ? lot.y.last : dir === 1 ? lot.x.at === 0 : dir === 2 ? lot.y.at === 0 : lot.x.last;
  }
  if (roadB) return streetsFit(b, a, opposite(dir));
  const p = LOTS[a - ROADS.length];
  const q = LOTS[b - ROADS.length];
  if (dir === 1) return p.y === q.y && next(p.x, q.x);
  if (dir === 3) return p.y === q.y && next(q.x, p.x);
  if (dir === 2) return p.x === q.x && next(p.y, q.y);
  return p.x === q.x && next(q.y, p.y);
}

function layStreets(seed: number) {
  const e = N - 1;
  const result = collapse({
    width: N,
    height: N,
    tiles: ROADS.length + LOTS.length,
    fits: streetsFit,
    random: seeded(seed),
    weight: (t, x, y) => {
      const mask = t < ROADS.length ? ROADS[t] : 0;
      const bend = mask === 3 || mask === 6 || mask === 9 || mask === 12;
      if (x === 0 || y === 0 || x === e || y === e) {
        // A ring road with nothing beyond it.
        const open = (y > 0 ? 1 : 0) | (x < e ? 2 : 0) | (y < e ? 4 : 0) | (x > 0 ? 8 : 0);
        const along = open & ((x === 0 || x === e ? 5 : 0) | (y === 0 || y === e ? 10 : 0));
        return mask && (mask & ~open) === 0 && (mask & along) === along ? 1 : 0;
      }
      if (AVENUE_ROWS.includes(y) && (mask & 10) !== 10) return 0;
      if (AVENUE_COLUMNS.includes(x) && (mask & 5) !== 5) return 0;
      if (bend) return 0;
      if (mask) return mask === 15 ? 1.4 : mask === 5 || mask === 10 ? 1 : 0.5;
      const lot = LOTS[t - ROADS.length];
      // Small blocks in the centre, long ones towards the edge of town.
      const busy = density(cellX(x), cellZ(y));
      return (lot.x.last ? 0.5 + busy : 1) * (lot.y.last ? 0.5 + busy : 1);
    },
  });
  if (!result) throw new Error('The street layout has no solution');
  return result;
}

// ── Pass 2: buildings ────────────────────────────────────────────────────────

type Kind = 'tall' | 'mid' | 'low' | 'court' | 'plaza' | 'park' | 'yard';
interface PieceTile {
  kind: Kind;
  w: number;
  d: number;
  /** Which part of the piece this tile is. */
  i: number;
  j: number;
}
const SHAPES: [Kind, number, number][] = [
  ['tall', 2, 2], ['tall', 2, 1], ['tall', 1, 2],
  ['mid', 2, 2], ['mid', 2, 1], ['mid', 1, 2], ['mid', 3, 1], ['mid', 1, 3], ['mid', 1, 1],
  ['low', 2, 2], ['low', 2, 1], ['low', 1, 2], ['low', 1, 1],
  ['court', 1, 1], ['plaza', 1, 1], ['park', 1, 1], ['yard', 1, 1],
];
const PIECES: PieceTile[] = SHAPES.flatMap(([kind, w, d]) =>
  Array.from({ length: w * d }, (_, k) => ({ kind, w, d, i: k % w, j: Math.floor(k / w) })),
);
const inside = (p: PieceTile, dir: number) =>
  dir === 0 ? p.j > 0 : dir === 1 ? p.i < p.w - 1 : dir === 2 ? p.j < p.d - 1 : p.i > 0;

function piecesFit(a: number, b: number, dir: number) {
  const p = PIECES[a];
  const q = PIECES[b];
  if (inside(p, dir) || inside(q, opposite(dir))) {
    const same = p.kind === q.kind && p.w === q.w && p.d === q.d && inside(p, dir) && inside(q, opposite(dir));
    return same && q.i - p.i === (dir === 1 ? 1 : dir === 3 ? -1 : 0) && q.j - p.j === (dir === 2 ? 1 : dir === 0 ? -1 : 0);
  }
  const pair = (x: Kind, y: Kind) => (p.kind === x && q.kind === y) || (p.kind === y && q.kind === x);
  // Towers keep their distance from each other, and courtyards stay enclosed.
  return !(pair('tall', 'tall') || pair('court', 'plaza') || pair('court', 'park') || pair('plaza', 'plaza') || pair('tall', 'yard'));
}

const LIKELY: Record<Zone, Partial<Record<Kind, number>>> = {
  core: { tall: 7, mid: 3, low: 0.5, court: 1.2, plaza: 0.7 },
  mid: { tall: 0.25, mid: 6, low: 1.4, court: 3, plaza: 0.35, park: 0.2 },
  homes: { mid: 0.9, low: 6, court: 2.4, park: 0.7 },
  works: { low: 6, mid: 0.4, yard: 2.2 },
  park: { park: 1 },
};

function fillBlock(w: number, h: number, zone: Zone, random: () => number) {
  for (;;) {
    const r = collapse({
      width: w,
      height: h,
      tiles: PIECES.length,
      fits: piecesFit,
      random,
      weight: (t, x, y) => {
        const p = PIECES[t];
        // The whole piece has to fit inside the block.
        if (x - p.i < 0 || y - p.j < 0 || x - p.i + p.w > w || y - p.j + p.d > h) return 0;
        const edge = x === 0 || y === 0 || x === w - 1 || y === h - 1;
        if (p.kind === 'court' && edge) return 0;
        if (p.kind === 'plaza' && !edge) return 0;
        const big = zone === 'works' && p.w * p.d > 2 ? 3 : 1;
        return ((LIKELY[zone][p.kind] ?? 0) * big) / (p.w * p.d) ** 0.4;
      },
    });
    if (r) return r;
  }
}

// ── Massing ──────────────────────────────────────────────────────────────────

/** Turns a footprint into stacked boxes: podium, shaft, setbacks, crown, roof kit. */
function raise(kind: Kind, zone: Zone, x: number, z: number, w: number, d: number, busy: number, random: () => number): Box[] {
  const boxes: Box[] = [];
  const ground = CITY.height;
  const seed = random();
  const add = (cx: number, cz: number, bw: number, bd: number, from: number, to: number, style: number) =>
    boxes.push({ x: cx, z: cz, w: bw, d: bd, bottom: ground + from, top: ground + to, style, seed: (seed + boxes.length * 0.137) % 1 });
  const pick = (...styles: number[]) => styles[Math.floor(random() * styles.length)];
  /** Lift housings, coolers and tanks. */
  const roofKit = (cx: number, cz: number, bw: number, bd: number, at: number) => {
    const n = bw * bd > 500 ? 3 : bw * bd > 160 ? 2 : 1;
    for (let k = 0; k < n; k++) {
      const kw = lerp(2.5, 0.32 * bw, random());
      const kd = lerp(2.5, 0.32 * bd, random());
      add(cx + (random() - 0.5) * (bw - kw - 2), cz + (random() - 0.5) * (bd - kd - 2), kw, kd, at, at + lerp(1.6, 4.6, random()), Style.plant);
    }
  };

  if (kind === 'tall') {
    const height = lerp(62, 118, random()) + busy ** 1.6 * lerp(20, 190, random() ** 1.3);
    const podium = lerp(9, 22, random());
    const style = pick(Style.glass, Style.glass, Style.glass, Style.ribbon, Style.stone);
    add(x, z, w, d, 0, podium, pick(Style.stone, Style.ribbon, style));
    let bw = w - lerp(4, 9, random());
    let bd = d - lerp(4, 9, random());
    const tiers = style === Style.stone ? 3 : random() < 0.55 ? 1 : 2;
    let from = podium;
    for (let k = 0; k < tiers; k++) {
      const to = k === tiers - 1 ? height : lerp(podium, height, (k + 1) / tiers + (random() - 0.4) * 0.16);
      add(x, z, bw, bd, from, to, style);
      from = to;
      if (k < tiers - 1) {
        bw *= lerp(0.7, 0.88, random());
        bd *= lerp(0.7, 0.88, random());
      }
    }
    if (random() < 0.45) {
      add(x, z, bw * 0.55, bd * 0.55, height, height + lerp(6, 14, random()), style === Style.stone ? Style.stone : Style.plant);
      if (height > 130) add(x, z, 1.1, 1.1, height + 6, height + lerp(26, 52, random()), Style.mast);
    } else roofKit(x, z, bw, bd, height);
    return boxes;
  }

  if (kind === 'mid') {
    const height = lerp(15, 30, random()) + busy * lerp(4, 42, random());
    const style = zone === 'homes' ? pick(Style.balcony, Style.brick) : pick(Style.brick, Style.brick, Style.stone, Style.ribbon, Style.balcony, Style.glass);
    add(x, z, w, d, 0, height, style);
    if (random() < 0.35 && w > 14 && d > 14) add(x, z, w - 7, d - 7, height, height + 3.6 * Math.ceil(random() * 2), style);
    else roofKit(x, z, w, d, height);
    return boxes;
  }

  const height = zone === 'works' ? lerp(7, 14, random()) : lerp(5.5, 11.5, random());
  add(x, z, w, d, 0, height, zone === 'works' ? Style.shed : pick(Style.brick, Style.brick, Style.balcony, Style.stone));
  if (random() < 0.6) roofKit(x, z, w, d, height);
  return boxes;
}

function build(seed = 5): CityPlan {
  const tiles = layStreets(seed);
  const random = seeded(seed * 7919 + 13);
  const roads = new Uint8Array(N * N);
  const ground: Ground[] = new Array(N * N).fill('road');
  const owner = new Int16Array(N * N).fill(-1);
  const buildings: Box[][] = [];
  const blocks: CityPlan['blocks'] = [];

  for (let c = 0; c < N * N; c++) if (tiles[c] < ROADS.length) roads[c] = ROADS[tiles[c]];

  for (let y = 0; y < N; y++)
    for (let x = 0; x < N; x++) {
      const t = tiles[y * N + x] - ROADS.length;
      if (t < 0 || LOTS[t].x.at !== 0 || LOTS[t].y.at !== 0) continue;
      let w = 1;
      let h = 1;
      while (!roads[y * N + x + w]) w++;
      while (!roads[(y + h) * N + x]) h++;

      const wx = cellX(x + (w - 1) / 2);
      const wz = cellZ(y + (h - 1) / 2);
      const busy = density(wx, wz);
      const works = smoothstep(0.62, 0.8, (wz - NORTH) / CITY_SIZE - ((wx - CITY_WEST) / CITY_SIZE) * 0.35 + noise2(wx / 300, wz / 300) * 0.15);
      const zone: Zone =
        random() < (busy > 0.35 ? 0.035 : 0.075) ? 'park' : busy > 0.46 ? 'core' : random() < works ? 'works' : busy > 0.14 + random() * 0.12 ? 'mid' : 'homes';
      blocks.push({ x, y, w, h, zone });

      const fill = fillBlock(w, h, zone, random);
      for (let j = 0; j < h; j++)
        for (let i = 0; i < w; i++) {
          const p = PIECES[fill[j * w + i]];
          const c = (y + j) * N + x + i;
          if (p.kind === 'court' || p.kind === 'plaza' || p.kind === 'park' || p.kind === 'yard') {
            ground[c] = p.kind;
            continue;
          }
          ground[c] = 'built';
          if (p.i > 0 || p.j > 0) continue;
          for (let b = 0; b < p.d; b++) for (let a = 0; a < p.w; a++) owner[c + b * N + a] = buildings.length;
          // Terraces share walls. Towers and houses stand a little apart.
          const gap = p.kind === 'tall' ? 1.6 : zone === 'homes' && p.kind === 'low' ? lerp(1, 3.4, random()) : 0.02;
          const front = p.kind === 'low' && zone === 'homes' ? 3 : 0.6;
          const west = x + i === x ? front : gap;
          const east = i + p.w === w ? front : gap;
          const north = j === 0 ? front : gap;
          const south = j + p.d === h ? front : gap;
          const fw = p.w * S - west - east;
          const fd = p.d * S - north - south;
          const fx = cellX(x + i) - S / 2 + west + fw / 2;
          const fz = cellZ(y + j) - S / 2 + north + fd / 2;
          buildings.push(raise(p.kind, zone, fx, fz, fw, fd, density(fx, fz), random));
        }
    }
  return { roads, ground, owner, buildings, blocks };
}

let plan: CityPlan | null = null;
export const cityPlan = () => (plan ??= build());

export const cellIndex = (x: number, z: number) => {
  const cx = Math.floor((x - CITY_WEST) / S);
  const cy = Math.floor((z - NORTH) / S);
  return cx < 0 || cy < 0 || cx >= N || cy >= N ? -1 : cy * N + cx;
};

/** Height of whatever stands at a point: a rooftop, the street, or -Infinity outside the city. */
export function cityTop(x: number, z: number) {
  const c = cellIndex(x, z);
  if (c < 0) return -Infinity;
  const { owner, buildings } = cityPlan();
  let top = CITY.height;
  if (owner[c] >= 0)
    for (const b of buildings[owner[c]])
      if (b.top > top && Math.abs(x - b.x) <= b.w / 2 && Math.abs(z - b.z) <= b.d / 2) top = b.top;
  return top;
}
