/**
 * Landscape evolution, run offline by `npm run terrain`.
 *
 * Two hydraulic models work at two scales:
 *  1. `fluvial` carves whole drainage basins. Rock is uplifted while rivers cut
 *     down in proportion to the water they carry (stream-power law, solved
 *     implicitly as in Braun & Willett 2013). This is what makes ridges branch
 *     and valleys join the way real ones do.
 *  2. `droplets` follows millions of individual raindrops that pick up and drop
 *     sediment, which adds gullies, ravines and alluvial fans.
 */

const DX = [1, 1, 0, -1, -1, -1, 0, 1];
const DY = [0, 1, 1, 1, 0, -1, -1, -1];
const DIST = DX.map((x, i) => Math.hypot(x, DY[i]));

/** Steepest-descent drainage: who flows into whom, in downstream-to-upstream order. */
export class Drainage {
  receiver: Int32Array;
  distance: Float32Array;
  order: Int32Array;
  area: Float32Array;
  private first: Int32Array;
  private next: Int32Array;
  n: number;
  cell: number;

  constructor(n: number, cell: number) {
    this.n = n;
    this.cell = cell;
    const size = n * n;
    this.receiver = new Int32Array(size);
    this.distance = new Float32Array(size);
    this.order = new Int32Array(size);
    this.area = new Float32Array(size);
    this.first = new Int32Array(size);
    this.next = new Int32Array(size);
  }

  update(h: Float32Array) {
    const { n, cell, receiver, distance, order, area, first, next } = this;
    first.fill(-1);
    for (let y = 0; y < n; y++)
      for (let x = 0; x < n; x++) {
        const i = y * n + x;
        let best = 0;
        let to = i;
        let dist = 1;
        for (let k = 0; k < 8; k++) {
          const nx = x + DX[k];
          const ny = y + DY[k];
          if (nx < 0 || ny < 0 || nx >= n || ny >= n) continue;
          const j = ny * n + nx;
          const slope = (h[i] - h[j]) / DIST[k];
          if (slope > best) {
            best = slope;
            to = j;
            dist = DIST[k];
          }
        }
        receiver[i] = to;
        distance[i] = dist * cell;
      }
    let tail = 0;
    for (let i = 0; i < receiver.length; i++) {
      const r = receiver[i];
      if (r === i) order[tail++] = i;
      else {
        next[i] = first[r];
        first[r] = i;
      }
    }
    for (let head = 0; head < tail; head++) for (let d = first[order[head]]; d !== -1; d = next[d]) order[tail++] = d;
    area.fill(cell * cell);
    for (let k = order.length - 1; k >= 0; k--) {
      const i = order[k];
      if (receiver[i] !== i) area[receiver[i]] += area[i];
    }
  }
}

/** Raises every pit until it drains (a priority flood from the sea inwards), so rivers reach the coast. */
export function fillPits(h: Float32Array, n: number) {
  const out = Float32Array.from(h);
  const closed = new Uint8Array(h.length);
  const heap = new Int32Array(h.length + 1);
  let size = 0;
  const push = (i: number) => {
    closed[i] = 1;
    let k = ++size;
    while (k > 1 && out[heap[k >> 1]] > out[i]) {
      heap[k] = heap[k >> 1];
      k >>= 1;
    }
    heap[k] = i;
  };
  const pop = () => {
    const top = heap[1];
    const last = heap[size--];
    let k = 1;
    for (;;) {
      let c = k * 2;
      if (c > size) break;
      if (c < size && out[heap[c + 1]] < out[heap[c]]) c++;
      if (out[heap[c]] >= out[last]) break;
      heap[k] = heap[c];
      k = c;
    }
    heap[k] = last;
    return top;
  };
  for (let i = 0; i < h.length; i++) {
    const x = i % n;
    if (h[i] <= 0 || x === 0 || x === n - 1 || i < n || i >= h.length - n) push(i);
  }
  while (size > 0) {
    const i = pop();
    const x = i % n;
    const y = (i - x) / n;
    for (let k = 0; k < 8; k++) {
      const nx = x + DX[k];
      const ny = y + DY[k];
      if (nx < 0 || ny < 0 || nx >= n || ny >= n) continue;
      const j = ny * n + nx;
      if (closed[j]) continue;
      out[j] = Math.max(out[j], out[i] + 1e-3 * DIST[k]);
      push(j);
    }
  }
  return out;
}

export interface FluvialOptions {
  steps: number;
  /** Years per step. */
  dt: number;
  /** Erodibility. */
  k: number;
  /** Metres per year, per cell. */
  uplift: Float32Array;
  /** Steepest stable slope (rise over run), per cell. */
  talus: Float32Array;
  /** Multiplies erodibility per cell. Hard rock and dry country are well below 1. */
  softness: Float32Array;
  /** Cells at or below this height are sea and stay put. */
  seaLevel: number;
}

export function fluvial(h: Float32Array, n: number, cell: number, o: FluvialOptions) {
  const d = new Drainage(n, cell);
  for (let step = 0; step < o.steps; step++) {
    d.update(h);
    for (let k = 0; k < d.order.length; k++) {
      const i = d.order[k];
      if (h[i] <= o.seaLevel && o.uplift[i] <= 0) continue;
      const r = d.receiver[i];
      const raised = h[i] + o.uplift[i] * o.dt;
      if (r === i) {
        h[i] = raised;
        continue;
      }
      const f = (o.k * o.softness[i] * o.dt * Math.sqrt(d.area[i])) / d.distance[i];
      h[i] = Math.min((raised + f * h[r]) / (1 + f), h[r] + o.talus[i] * d.distance[i]);
    }
  }
}

export interface DropletOptions {
  count: number;
  radius: number;
  inertia: number;
  capacity: number;
  minSlope: number;
  erode: number;
  deposit: number;
  evaporate: number;
  gravity: number;
  lifetime: number;
  /** 0..1 per cell: how easily the ground washes away. */
  softness: Float32Array;
  random: () => number;
}

/**
 * Rolls raindrops down the terrain. Heights are in cell units, so gradients are
 * true slopes at any resolution. Returns how much sediment settled where.
 */
export function droplets(h: Float32Array, n: number, o: DropletOptions) {
  const settled = new Float32Array(h.length);
  const brush: [number, number][] = [];
  let total = 0;
  for (let y = -o.radius; y <= o.radius; y++)
    for (let x = -o.radius; x <= o.radius; x++) {
      const w = Math.max(0, o.radius - Math.hypot(x, y));
      if (w > 0) {
        brush.push([y * n + x, w]);
        total += w;
      }
    }
  const offsets = Int32Array.from(brush, (b) => b[0]);
  const weights = Float32Array.from(brush, (b) => b[1] / total);
  const margin = o.radius + 2;

  for (let drop = 0; drop < o.count; drop++) {
    let x = margin + o.random() * (n - 2 * margin);
    let y = margin + o.random() * (n - 2 * margin);
    let dx = 0;
    let dy = 0;
    let speed = 1;
    let water = 1;
    let sediment = 0;

    for (let life = 0; life < o.lifetime; life++) {
      const ix = x | 0;
      const iy = y | 0;
      const u = x - ix;
      const v = y - iy;
      const i = iy * n + ix;
      const a = h[i];
      const b = h[i + 1];
      const c = h[i + n];
      const d = h[i + n + 1];
      const gx = (b - a) * (1 - v) + (d - c) * v;
      const gy = (c - a) * (1 - u) + (d - b) * u;
      const height = a * (1 - u) * (1 - v) + b * u * (1 - v) + c * (1 - u) * v + d * u * v;

      dx = dx * o.inertia - gx * (1 - o.inertia);
      dy = dy * o.inertia - gy * (1 - o.inertia);
      const len = Math.sqrt(dx * dx + dy * dy);
      if (len < 1e-7) break;
      dx /= len;
      dy /= len;
      x += dx;
      y += dy;
      if (x < margin || y < margin || x >= n - margin || y >= n - margin) break;

      const jx = x | 0;
      const jy = y | 0;
      const p = x - jx;
      const q = y - jy;
      const j = jy * n + jx;
      const lower = h[j] * (1 - p) * (1 - q) + h[j + 1] * p * (1 - q) + h[j + n] * (1 - p) * q + h[j + n + 1] * p * q;
      const drop1 = lower - height;
      const capacity = Math.max(-drop1, o.minSlope) * speed * water * o.capacity;

      if (sediment > capacity || drop1 > 0) {
        const amount = drop1 > 0 ? Math.min(drop1, sediment) : (sediment - capacity) * o.deposit;
        sediment -= amount;
        h[i] += amount * (1 - u) * (1 - v);
        h[i + 1] += amount * u * (1 - v);
        h[i + n] += amount * (1 - u) * v;
        h[i + n + 1] += amount * u * v;
        settled[i] += amount;
      } else {
        const amount = Math.min((capacity - sediment) * o.erode * o.softness[i], -drop1);
        for (let k = 0; k < offsets.length; k++) h[i + offsets[k]] -= amount * weights[k];
        sediment += amount;
      }
      speed = Math.sqrt(Math.max(0, speed * speed - drop1 * o.gravity));
      water *= 1 - o.evaporate;
    }
  }
  return settled;
}

/** Loose rock slides until no slope is steeper than its talus angle. */
export function thermal(h: Float32Array, n: number, cell: number, talus: Float32Array, steps: number, rate = 0.25) {
  const moved = new Float32Array(h.length);
  for (let s = 0; s < steps; s++) {
    for (let y = 1; y < n - 1; y++)
      for (let x = 1; x < n - 1; x++) {
        const i = y * n + x;
        let worst = 0;
        let to = i;
        for (let k = 0; k < 8; k++) {
          const j = i + DY[k] * n + DX[k];
          const over = h[i] - h[j] - talus[i] * DIST[k] * cell;
          if (over > worst) {
            worst = over;
            to = j;
          }
        }
        if (to !== i) {
          h[i] -= worst * rate;
          h[to] += worst * rate;
          moved[to] += worst * rate;
        }
      }
  }
  return moved;
}

/** Smooth (Catmull-Rom) resampling between grids that cover the same square. */
export function resample(src: Float32Array, from: number, to: number, warp?: (x: number, y: number) => [number, number]) {
  const out = new Float32Array(to * to);
  const at = (x: number, y: number) => src[Math.min(Math.max(y, 0), from - 1) * from + Math.min(Math.max(x, 0), from - 1)];
  const cubic = (a: number, b: number, c: number, d: number, t: number) =>
    b + 0.5 * t * (c - a + t * (2 * a - 5 * b + 4 * c - d + t * (3 * (b - c) + d - a)));
  for (let y = 0; y < to; y++)
    for (let x = 0; x < to; x++) {
      let fx = ((x + 0.5) * from) / to - 0.5;
      let fy = ((y + 0.5) * from) / to - 0.5;
      if (warp) {
        const [wx, wy] = warp(x, y);
        fx += wx;
        fy += wy;
      }
      const ix = Math.floor(fx);
      const iy = Math.floor(fy);
      const u = fx - ix;
      const v = fy - iy;
      const row = (k: number) => cubic(at(ix - 1, iy + k), at(ix, iy + k), at(ix + 1, iy + k), at(ix + 2, iy + k), u);
      out[y * to + x] = cubic(row(-1), row(0), row(1), row(2), v);
    }
  return out;
}

export function blur(src: Float32Array, n: number, radius: number) {
  const tmp = new Float32Array(src.length);
  const out = new Float32Array(src.length);
  const pass = (a: Float32Array, b: Float32Array, step: number, stride: number) => {
    for (let l = 0; l < n; l++) {
      let sum = 0;
      const base = l * stride;
      const get = (k: number) => a[base + Math.min(Math.max(k, 0), n - 1) * step];
      for (let k = -radius; k <= radius; k++) sum += get(k);
      for (let k = 0; k < n; k++) {
        b[base + k * step] = sum / (2 * radius + 1);
        sum += get(k + radius + 1) - get(k - radius);
      }
    }
  };
  pass(src, tmp, 1, n);
  pass(tmp, out, n, 1);
  return out;
}

/** Fraction of the sky each point can see, from horizon angles in 16 directions. */
export function skyVisibility(h: Float32Array, n: number, cell: number) {
  const out = new Float32Array(n * n);
  const DIRS = 16;
  for (let y = 0; y < n; y++)
    for (let x = 0; x < n; x++) {
      const base = h[y * n + x];
      let sum = 0;
      for (let k = 0; k < DIRS; k++) {
        const a = (k / DIRS) * Math.PI * 2;
        const cx = Math.cos(a);
        const cy = Math.sin(a);
        let horizon = 0;
        for (let r = 1.5; r < 64; r *= 1.55) {
          const sx = Math.round(x + cx * r);
          const sy = Math.round(y + cy * r);
          if (sx < 0 || sy < 0 || sx >= n || sy >= n) break;
          horizon = Math.max(horizon, (Math.max(h[sy * n + sx], 0) - base) / (r * cell));
        }
        // sin² of the horizon angle, the cosine-weighted share of blocked sky.
        sum += (horizon * horizon) / (1 + horizon * horizon);
      }
      out[y * n + x] = 1 - sum / DIRS;
    }
  return out;
}
