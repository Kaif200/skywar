import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { clamp01, lerp, smoothstep } from '../../src/utils/math.ts';
import { writePng } from './png.ts';

const started = performance.now();
export const log = (text: string) => console.log(`${((performance.now() - started) / 1000).toFixed(1).padStart(6)} s  ${text}`);

/** Erodibility, and with it the relief that uplift can hold up. Metres of drainage per year. */
export const K = 8e-7;

export const seaFloor = (mask: number) => -1 - 139 * smoothstep(0.5, 0.02, mask);

/** Fills an n×n grid by calling `f` with the world position of each sample. */
export function grid(n: number, size: number, f: (x: number, z: number, i: number) => number) {
  const out = new Float32Array(n * n);
  const cell = size / n;
  for (let j = 0, i = 0; j < n; j++)
    for (let k = 0; k < n; k++, i++) out[i] = f((k + 0.5) * cell - size / 2, (j + 0.5) * cell - size / 2, i);
  return out;
}

export const peak = (a: Float32Array) => a.reduce((m, v) => Math.max(m, v), -Infinity);

const out = join(import.meta.dirname, '..', '..', 'public', 'terrain');

export function save(name: string, data: Uint8Array) {
  mkdirSync(out, { recursive: true });
  const packed = gzipSync(data, { level: 9 });
  writeFileSync(join(out, name), packed);
  log(`${name}: ${(packed.length / 1e6).toFixed(2)} MB`);
}

export interface Preview {
  heights: Float32Array;
  size: number;
  cell: number;
  /** Interleaved flow, sediment, sky, moisture at half the resolution of the heights. */
  maps?: Uint8Array;
  /** Top-left corner and width of the part to draw, in samples. */
  x0?: number;
  y0?: number;
  width?: number;
}

/** Shaded relief of a square part of a grid, coloured roughly like the game. */
export function relief(dir: string, name: string, { heights: h, size, cell, maps, x0 = 0, y0 = 0, width = size }: Preview) {
  mkdirSync(dir, { recursive: true });
  const rgb = new Uint8ClampedArray(width * width * 3);
  for (let y = 0; y < width; y++)
    for (let x = 0; x < width; x++) {
      const px = Math.min(Math.max(x0 + x, 1), size - 2);
      const py = Math.min(Math.max(y0 + y, 1), size - 2);
      const i = py * size + px;
      const gx = (h[i + 1] - h[i - 1]) / (2 * cell);
      const gy = (h[i + size] - h[i - size]) / (2 * cell);
      const light = Math.max(0, (gx * 0.55 + gy * 0.45 + 0.7) / Math.hypot(gx, gy, 1));
      const slope = Math.hypot(gx, gy);
      const v = h[i];
      let c = [30 + v * 0.12, 70 + v * 0.35, 110 + v * 0.35];
      if (v > 0) {
        const k = maps ? ((py >> 1) * (size >> 1) + (px >> 1)) * 4 : 0;
        const wet = maps ? maps[k + 3] / 255 : 0.7;
        c = [lerp(196, 84, wet), lerp(146, 112, wet), lerp(96, 58, wet)];
        const paint = (to: number[], t: number) => (c = c.map((q, j) => lerp(q, to[j], clamp01(t))));
        paint([118, 108, 100], smoothstep(0.45, 0.8, slope));
        paint([240, 244, 250], smoothstep(1050, 1350, v) * (1 - smoothstep(0.8, 1.3, slope)));
        if (maps) paint([70, 110, 130], smoothstep(0.5, 0.62, maps[k] / 255));
        c = c.map((q) => q * (0.25 + 0.95 * light) * (maps ? 0.35 + (0.65 * maps[k + 2]) / 255 : 1));
      }
      rgb.set(c, (y * width + x) * 3);
    }
  writePng(join(dir, name), width, width, rgb);
}
