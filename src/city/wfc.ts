/**
 * Wave function collapse on a square grid.
 *
 * Every cell starts as a superposition of all tiles. The solver repeatedly picks
 * the most constrained cell, collapses it to one tile, and removes tiles that no
 * longer fit from the cells around it. When a cell runs out of options it reopens
 * a window around the conflict and tries again there, so large grids still finish.
 */

/** North, east, south, west. */
export const DX = [0, 1, 0, -1];
export const DY = [-1, 0, 1, 0];
export const opposite = (dir: number) => (dir + 2) % 4;

export interface WfcOptions {
  width: number;
  height: number;
  tiles: number;
  /** Whether tile `b` may be the neighbour of tile `a` in direction `dir`. */
  fits: (a: number, b: number, dir: number) => boolean;
  /** Relative likelihood of a tile at a cell. Zero forbids it. */
  weight: (tile: number, x: number, y: number) => number;
  random: () => number;
  /** Give up after this many conflicts. */
  maxRepairs?: number;
}

/** Returns the tile index of each cell, or null if no arrangement was found. */
export function collapse(o: WfcOptions): Int16Array | null {
  const { width, height, tiles, random } = o;
  const cells = width * height;
  const words = Math.ceil(tiles / 32);

  const compat = new Uint32Array(4 * tiles * words);
  for (let dir = 0; dir < 4; dir++)
    for (let a = 0; a < tiles; a++)
      for (let b = 0; b < tiles; b++) if (o.fits(a, b, dir)) compat[(dir * tiles + a) * words + (b >> 5)] |= 1 << (b & 31);

  const weights = new Float32Array(cells * tiles);
  const start = new Uint32Array(cells * words);
  for (let c = 0; c < cells; c++)
    for (let t = 0; t < tiles; t++) {
      const w = o.weight(t, c % width, Math.floor(c / width));
      weights[c * tiles + t] = w;
      if (w > 0) start[c * words + (t >> 5)] |= 1 << (t & 31);
    }

  const domain = Uint32Array.from(start);
  const result = new Int16Array(cells).fill(-1);
  const entropy = new Float32Array(cells);
  const stack = new Int32Array(cells);
  const queued = new Uint8Array(cells);
  const union = new Uint32Array(words);
  let top = 0;

  const has = (c: number, t: number) => (domain[c * words + (t >> 5)] >>> (t & 31)) & 1;
  const measure = (c: number) => {
    let sum = 0;
    let log = 0;
    let count = 0;
    for (let t = 0; t < tiles; t++)
      if (has(c, t)) {
        const w = weights[c * tiles + t];
        sum += w;
        log += w * Math.log(w);
        count++;
      }
    // A little noise breaks ties so growth does not follow the scan order.
    entropy[c] = count === 1 ? 0 : Math.log(sum) - log / sum + random() * 1e-3;
  };
  const push = (c: number) => {
    if (queued[c]) return;
    queued[c] = 1;
    stack[top++] = c;
  };

  /** Removes tiles that no longer fit. Returns the cell that ran out, or -1. */
  const propagate = () => {
    while (top > 0) {
      const c = stack[--top];
      queued[c] = 0;
      const x = c % width;
      const y = (c - x) / width;
      for (let dir = 0; dir < 4; dir++) {
        const nx = x + DX[dir];
        const ny = y + DY[dir];
        if (nx < 0 || ny < 0 || nx >= width || ny >= height) continue;
        const n = ny * width + nx;
        union.fill(0);
        for (let w = 0; w < words; w++) {
          let bits = domain[c * words + w];
          while (bits) {
            const t = (w << 5) + (31 - Math.clz32(bits & -bits));
            bits &= bits - 1;
            const row = (dir * tiles + t) * words;
            for (let k = 0; k < words; k++) union[k] |= compat[row + k];
          }
        }
        let changed = false;
        let left = 0;
        for (let k = 0; k < words; k++) {
          const before = domain[n * words + k];
          const after = (before & union[k]) >>> 0;
          if (after !== before) {
            domain[n * words + k] = after;
            changed = true;
          }
          left |= after;
        }
        if (!left) {
          while (top > 0) queued[stack[--top]] = 0;
          return n;
        }
        if (changed) {
          if (result[n] < 0) measure(n);
          push(n);
        }
      }
    }
    return -1;
  };

  /** Reopens a window around a conflict and works out afresh what still fits. */
  const reopen = (c: number, radius: number) => {
    const cx = c % width;
    const cy = Math.floor(c / width);
    for (let y = Math.max(0, cy - radius); y <= Math.min(height - 1, cy + radius); y++)
      for (let x = Math.max(0, cx - radius); x <= Math.min(width - 1, cx + radius); x++) result[y * width + x] = -1;
    for (let i = 0; i < cells; i++) if (result[i] >= 0) push(i);
    for (let i = 0; i < cells; i++)
      if (result[i] < 0) {
        for (let k = 0; k < words; k++) domain[i * words + k] = start[i * words + k];
        measure(i);
        push(i);
      }
    return propagate();
  };

  for (let c = 0; c < cells; c++) {
    measure(c);
    push(c);
  }
  let conflict = propagate();
  if (conflict >= 0) return null;

  let radius = 2;
  let sinceConflict = 0;
  let repairs = o.maxRepairs ?? 4000;
  for (;;) {
    let best = -1;
    let least = Infinity;
    for (let c = 0; c < cells; c++)
      if (result[c] < 0 && entropy[c] < least) {
        least = entropy[c];
        best = c;
      }
    if (best < 0) return result;

    let total = 0;
    for (let t = 0; t < tiles; t++) if (has(best, t)) total += weights[best * tiles + t];
    let pick = random() * total;
    let tile = -1;
    for (let t = 0; t < tiles; t++)
      if (has(best, t)) {
        tile = t;
        pick -= weights[best * tiles + t];
        if (pick <= 0) break;
      }
    result[best] = tile;
    for (let k = 0; k < words; k++) domain[best * words + k] = 0;
    domain[best * words + (tile >> 5)] = (1 << (tile & 31)) >>> 0;
    push(best);
    conflict = propagate();

    if (conflict < 0) {
      if (++sinceConflict > 40) radius = 2;
      continue;
    }
    sinceConflict = 0;
    while (conflict >= 0) {
      if (repairs-- <= 0) return null;
      conflict = reopen(conflict, radius);
      radius = Math.min(radius + 1, Math.max(width, height));
    }
  }
}
