/**
 * The ground everything flies over and collides with. The heights come from the
 * erosion generator (`npm run terrain`) and must be loaded before the game starts.
 */
import { cityPlan, cityTop } from '../city/cityPlan.ts';
import { clamp } from '../utils/math.ts';
import { decodeBytes, decodeHeights, gunzip } from './codec.ts';
import { CITY, FAR, MAPS, NEAR, PADS, padCoords } from './layout.ts';

export * from './layout.ts';

export interface World {
  near: Float32Array;
  far: Float32Array;
  /** Interleaved water flow, sediment, sky visibility and moisture. */
  maps: Uint8Array;
}

let loaded: World | null = null;

export function world() {
  if (!loaded) throw new Error('The terrain has not been loaded yet');
  return loaded;
}

/** `read` fetches a file from the terrain folder. */
export async function loadWorld(read: (file: string) => Promise<ArrayBuffer>) {
  if (loaded) return loaded;
  const [near, far, maps] = await Promise.all(['near.bin', 'far.bin', 'maps.bin'].map(async (f) => gunzip(await read(f))));
  const w: World = {
    near: decodeHeights(near, NEAR.res, NEAR.min, NEAR.max),
    far: decodeHeights(far, FAR.res, FAR.min, FAR.max),
    maps: decodeBytes(maps, MAPS.res, 4),
  };
  // Beneath the detailed map the coarse one repeats it, 16 samples to one.
  const step = Math.round(FAR.size / FAR.res / (NEAR.size / NEAR.res));
  const inner = NEAR.res / step;
  const first = (FAR.res - inner) / 2;
  for (let j = 0; j < inner; j++)
    for (let i = 0; i < inner; i++) {
      let sum = 0;
      for (let b = 0; b < step; b++) for (let a = 0; a < step; a++) sum += w.near[(j * step + b) * NEAR.res + i * step + a];
      w.far[(first + j) * FAR.res + first + i] = sum / step ** 2;
    }
  cityPlan();
  loaded = w;
  return w;
}

/** Cubic B-spline through a height grid. The terrain shader samples the same surface. */
function spline(grid: Float32Array, n: number, size: number, x: number, z: number) {
  const fx = clamp(((x + size / 2) / size) * n - 0.5, 0, n - 1.001);
  const fz = clamp(((z + size / 2) / size) * n - 0.5, 0, n - 1.001);
  const i = Math.floor(fx);
  const j = Math.floor(fz);
  const u = fx - i;
  const v = fz - j;
  let sum = 0;
  for (let b = -1; b <= 2; b++) {
    const q = Math.abs(v - b);
    const wz = q < 1 ? (4 - 6 * q * q + 3 * q * q * q) / 6 : (2 - q) ** 3 / 6;
    const row = clamp(j + b, 0, n - 1) * n;
    for (let a = -1; a <= 2; a++) {
      const p = Math.abs(u - a);
      const wx = p < 1 ? (4 - 6 * p * p + 3 * p * p * p) / 6 : (2 - p) ** 3 / 6;
      sum += wx * wz * grid[row + clamp(i + a, 0, n - 1)];
    }
  }
  return sum;
}

/** Bare ground, without buildings. Negative values are the sea floor. */
export function terrainHeight(x: number, z: number) {
  const w = world();
  const edge = Math.max(Math.abs(x), Math.abs(z));
  if (edge < NEAR.size / 2) return spline(w.near, NEAR.res, NEAR.size, x, z);
  return edge < FAR.size / 2 ? spline(w.far, FAR.res, FAR.size, x, z) : NEAR.min;
}

/** The highest thing at a point: sea, ground, or a rooftop. */
export function obstacleHeight(x: number, z: number) {
  return Math.max(terrainHeight(x, z), cityTop(x, z), 0);
}

export interface GroundMaterial {
  flow: number;
  sediment: number;
  sky: number;
  moisture: number;
}

export function materialAt(x: number, z: number): GroundMaterial {
  const { maps } = world();
  const i = clamp(Math.floor((x / MAPS.size + 0.5) * MAPS.res), 0, MAPS.res - 1);
  const j = clamp(Math.floor((z / MAPS.size + 0.5) * MAPS.res), 0, MAPS.res - 1);
  const k = (j * MAPS.res + i) * 4;
  return { flow: maps[k] / 255, sediment: maps[k + 1] / 255, sky: maps[k + 2] / 255, moisture: maps[k + 3] / 255 };
}

export type Surface = 'runway' | 'carrier' | 'land' | 'water' | 'building';
export interface GroundInfo {
  height: number;
  surface: Surface;
}

export function groundAt(x: number, z: number): GroundInfo {
  for (const pad of PADS) {
    const { along, cross } = padCoords(pad, x, z);
    if (Math.abs(along) <= pad.length / 2 && Math.abs(cross) <= pad.width / 2)
      return { height: pad.height, surface: pad.id === 'airbase' ? 'runway' : 'carrier' };
  }
  const top = cityTop(x, z);
  if (top > CITY.height + 0.5) return { height: top, surface: 'building' };
  const h = Math.max(terrainHeight(x, z), top);
  return h <= 0 ? { height: 0, surface: 'water' } : { height: h, surface: 'land' };
}
