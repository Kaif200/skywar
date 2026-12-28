/** The playable landscape: 26 km square at 12.7 m per sample. */
import { encodeBytes, encodeHeights } from '../../src/environment/codec.ts';
import { AIRBASE, CITY, CITY_SIZE, CITY_WEST, MAPS, NEAR } from '../../src/environment/layout.ts';
import { clamp01, lerp, seeded, smoothstep } from '../../src/utils/math.ts';
import { fbm, noise2, ridged } from '../../src/utils/noise.ts';
import { blur, Drainage, droplets, fillPits, fluvial, resample, skyVisibility, thermal } from './erosion.ts';
import { grid, K, log, peak, relief, save, seaFloor } from './shared.ts';

const n = NEAR.res;
const cell = NEAR.size / n;

// ── Shape of the land ────────────────────────────────────────────────────────

const ISLANDS = [
  { x: 9200, z: -8200, r: 1900, h: 620 },
  { x: 10300, z: 5200, r: 1500, h: 300 },
  { x: -9600, z: -7600, r: 1700, h: 520 },
  { x: -8200, z: 9400, r: 2000, h: 400 },
  { x: 3200, z: 10900, r: 1300, h: 240 },
  { x: 500, z: -11200, r: 1200, h: 380 },
];

/** A drowned glacial valley cutting into the mountains. x, z, half-width. */
const FJORD: [number, number, number][] = [
  [-9200, -900, 700], [-7000, -1500, 430], [-5400, -2050, 350], [-4100, -2900, 300], [-2700, -3250, 260], [-1500, -3950, 170],
];

const desertness = (x: number, z: number) =>
  smoothstep(-0.12, 0.22, (x * 0.6 + z * 0.75) / 7000 - 0.12 + fbm(x / 3800, z / 3800, 2) * 0.35);

/** How far north (into the mountains) a point is, 0..1. */
const highland = (x: number, z: number) => smoothstep(200, -2800, z + noise2(x / 2600, 3) * 1200);
const dryness = (x: number, z: number) => desertness(x, z) * (1 - highland(x, z));

function fjordDistance(x: number, z: number) {
  let best = Infinity;
  for (let k = 0; k + 1 < FJORD.length; k++) {
    const [ax, az, aw] = FJORD[k];
    const [bx, bz, bw] = FJORD[k + 1];
    const t = clamp01(((x - ax) * (bx - ax) + (z - az) * (bz - az)) / ((bx - ax) ** 2 + (bz - az) ** 2));
    best = Math.min(best, Math.hypot(x - lerp(ax, bx, t), z - lerp(az, bz, t)) / lerp(aw, bw, t));
  }
  return best;
}

const islandMask = (i: (typeof ISLANDS)[number], x: number, z: number) =>
  1 - smoothstep(0.35, 1.05, Math.hypot(x - i.x, z - i.z) / i.r + fbm(x / 900 + i.x, z / 900, 4) * 0.55);

/** A low pass that leads north from the runway into the head of the fjord. */
const pass = (x: number, z: number) =>
  (1 - smoothstep(250, 1300, Math.abs(x - AIRBASE.x + fbm(z / 1500, x / 1500, 3) * 700))) * smoothstep(-4200, -3000, z) * smoothstep(1800, 600, z);

/** Distance outside the airbase and city sites, in metres. */
const fromBase = (x: number, z: number) =>
  Math.hypot(Math.max(Math.abs(x - AIRBASE.x) - 420, 0), Math.max(Math.abs(z - AIRBASE.z) - AIRBASE.length / 2 - 250, 0));
const fromCity = (x: number, z: number) =>
  Math.hypot(Math.max(Math.abs(x - CITY.x) - CITY_SIZE / 2, 0), Math.max(Math.abs(z - CITY.z) - CITY_SIZE / 2, 0));

/** 0 = deep sea, 0.5 = shoreline, 1 = inland. */
function landMask(x: number, z: number) {
  let m = 1 - smoothstep(0.78, 1.06, Math.hypot(x, z * 1.08) / 7400 + fbm(x / 3000 + 4, z / 3000 - 7, 6) * 0.42);
  for (const i of ISLANDS) if (Math.hypot(x - i.x, z - i.z) < i.r * 1.6) m = Math.max(m, islandMask(i, x, z));
  const fjord = fjordDistance(x, z);
  if (fjord < 3) m = Math.min(m, smoothstep(0.55, 1.45, fjord + fbm(x / 700, z / 700, 4) * 0.5));
  if (x > CITY_WEST) m = Math.max(m, 1 - smoothstep(150, 1000, fromCity(x, z)));
  else if (Math.abs(z - CITY.z) < CITY_SIZE / 2 + 150) m = Math.min(m, 0.1);
  return m;
}

// ── Large scale: uplift against rivers ───────────────────────────────────────

function carve(res: number, from: Float32Array | null, steps: number, dt: number) {
  const size = NEAR.size;
  const dry = grid(res, size, dryness);
  const uplift = new Float32Array(res * res);
  const softness = new Float32Array(res * res);
  const talus = new Float32Array(res * res);

  const h = grid(res, size, (x, z, i) => {
    const m = landMask(x, z);
    if (m <= 0.5) return seaFloor(m);
    const inland = smoothstep(0.5, 0.95, m);
    const site = Math.max(1 - smoothstep(0, 900, fromBase(x, z)), 1 - smoothstep(0, 500, fromCity(x, z)));

    // Relief is the height the land settles at per unit of river steepness.
    let relief = lerp(5 + 26 * clamp01(fbm(x / 2400, z / 2400, 3) + 0.4), 0, dry[i]);
    relief = lerp(relief, 760 * (0.5 + 0.95 * clamp01(0.5 + fbm(x / 3400 + 9, z / 3400 - 2, 3) * 1.4)) * (1 - 0.82 * pass(x, z)), highland(x, z));
    for (const s of ISLANDS)
      if (Math.hypot(x - s.x, z - s.z) < s.r * 1.6) relief = Math.max(relief, islandMask(s, x, z) * s.h * 0.36);
    uplift[i] = K * relief * lerp(0.35, 1, inland) * (1 - site) ** 2;
    softness[i] = lerp(1, 0.007, dry[i] ** 0.6) * (0.65 + 0.7 * clamp01(0.5 + fbm(x / 800 + 31, z / 800, 3))) * smoothstep(0, 0.4, 1 - site);
    talus[i] = lerp(0.6, 1.4, clamp01(0.5 + fbm(x / 1100 - 8, z / 1100 + 21, 4) * 0.9));
    if (from) return Math.max(from[i], 0.6);

    // Dry country starts as two stacked tablelands that streams then cut apart.
    const table = fbm(x / 2300 + 40, z / 2300 + 12, 5);
    const mesa = 150 * smoothstep(-0.02, 0.03, table) + 140 * smoothstep(0.13, 0.17, table);
    const green = 6 + 40 * inland + noise2(x / 300, z / 300) * 6;
    const desert = 14 + 42 * inland + mesa * smoothstep(0.55, 0.8, m) + noise2(x / 260, z / 260) * 5;
    return lerp(lerp(green, desert, dry[i]), fromBase(x, z) < fromCity(x, z) ? AIRBASE.height : CITY.height, site);
  });

  for (let done = 0; done < steps; done += 8) {
    // Tablelands have hard caps over crumbling slopes, so cliffs form at set heights.
    for (let i = 0; i < h.length; i++) if (dry[i] > 0.3 && h[i] < 420) talus[i] = h[i] % 95 > 48 ? 2.4 : 0.5;
    fluvial(h, res, size / res, { steps: Math.min(8, steps - done), dt, k: K, uplift, talus, softness, seaLevel: 0 });
  }
  return h;
}

log('Carving river basins');
let h = carve(512, null, 220, 2e5);
log('Refining them at 25 m');
h = carve(1024, resample(h, 512, 1024, (x, y) => [noise2(x / 14, y / 14) * 0.9, noise2(x / 14 + 50, y / 14) * 0.9]), 56, 7e4);

// ── Small scale: rain ────────────────────────────────────────────────────────

log('Adding rock detail');
h = resample(h, 1024, n, (x, y) => [
  noise2(x / 9, y / 9) * 0.55 + noise2(x / 31, y / 31) * 0.8,
  noise2(x / 9 + 70, y / 9) * 0.55 + noise2(x / 31 + 70, y / 31) * 0.8,
]);
{
  const smooth = blur(h, n, 3);
  const last = h.length - 1;
  h = grid(n, NEAR.size, (x, z, i) => {
    const base = h[i];
    if (base <= 0) return base;
    const slope = Math.hypot(smooth[Math.min(i + 1, last)] - smooth[Math.max(i - 1, 0)], smooth[Math.min(i + n, last)] - smooth[Math.max(i - n, 0)]) / (2 * cell);
    const dry = dryness(x, z);
    const rough = (ridged(x / 210, z / 210, 5) - 0.55) * (3 + 46 * Math.min(slope, 1.1)) * (1 - dry * 0.5);
    let dunes = 0;
    const flat = 1 - smoothstep(0.04, 0.16, slope);
    if (dry > 0.05 && flat > 0) {
      // Wind-blown dunes lie across the prevailing wind, steeper on the lee side.
      const across = (x * 0.83 + z * 0.55 + fbm(x / 900, z / 900, 3) * 520) / 330;
      const phase = across - Math.floor(across);
      const crest = phase < 0.7 ? smoothstep(0, 0.7, phase) : 1 - smoothstep(0.7, 1, phase);
      dunes = crest * 17 * clamp01(0.35 + noise2(x / 700 + 5, z / 700) * 1.1) * dry * flat * smoothstep(6, 30, base);
    }
    // Rolling lowland between the big rivers.
    const lowland = (1 - highland(x, z)) * (1 - dry * 0.7) * smoothstep(5, 40, base) * smoothstep(100, 1500, Math.min(fromBase(x, z), fromCity(x, z)));
    const rolling = (fbm(x / 760, z / 760, 4) + 0.24) * 62 * lowland;
    return Math.max(base + rough + dunes + rolling, Math.min(base, 0.8));
  });
}

log('Raining 3.2 million droplets');
const softness = grid(n, NEAR.size, (x, z, i) =>
  h[i] <= 0 ? 0 : (0.45 + 0.55 * clamp01(0.5 + fbm(x / 420, z / 420, 3))) * lerp(1, 0.45, dryness(x, z)) * smoothstep(0, 400, Math.min(fromBase(x, z), fromCity(x, z))),
);
const units = Float32Array.from(h, (v) => v / cell);
const settled = droplets(units, n, {
  count: 3_200_000, radius: 3, inertia: 0.06, capacity: 5, minSlope: 0.008, erode: 0.32, deposit: 0.26,
  evaporate: 0.014, gravity: 5, lifetime: 72, softness, random: seeded(7),
});
for (let i = 0; i < h.length; i++) h[i] = units[i] * cell;
log('Settling loose rock');
const scree = thermal(h, n, cell, grid(n, NEAR.size, (x, z) => lerp(0.95, 1.9, clamp01(0.5 + fbm(x / 520, z / 520, 3)))), 22);

log('Levelling the airbase and the city');
h = grid(n, NEAR.size, (x, z, i) => {
  let v = h[i];
  if (v < 0.5 && landMask(x, z) > 0.5) v = 0.5;
  v = lerp(v, AIRBASE.height, 1 - smoothstep(0, 900, fromBase(x, z) + fbm(x / 500, z / 500, 3) * 260));
  // Keep the approach from the south below the glide path all the way to the coast.
  if (z > AIRBASE.z) {
    const ceiling = AIRBASE.height - smoothstep(4300, 6200, z) * 26 + Math.max(0, Math.abs(x - AIRBASE.x) - 620) * 0.2;
    if (v > ceiling) v = ceiling + (v - ceiling) * smoothstep(620, 1700, Math.abs(x - AIRBASE.x));
  }
  if (x > CITY_WEST - cell) v = lerp(v, CITY.height - 1, 1 - smoothstep(20, 620, fromCity(x, z)));
  else if (Math.abs(z - CITY.z) < CITY_SIZE / 2 + 120) v = Math.min(v, -11 - (CITY_WEST - x) * 0.03);
  return Math.max(v, -140);
});

// ── What the ground is made of ───────────────────────────────────────────────

const half = (src: Float32Array) => {
  const m = n / 2;
  const out = new Float32Array(m * m);
  for (let y = 0; y < m; y++)
    for (let x = 0; x < m; x++) {
      const i = y * 2 * n + x * 2;
      out[y * m + x] = (src[i] + src[i + 1] + src[i + n] + src[i + n + 1]) / 4;
    }
  return out;
};

log('Mapping rivers, sediment and shade');
const mn = MAPS.res;
const mapCell = MAPS.size / mn;
const mid = half(h);
const rivers = new Drainage(mn, mapCell);
// A little unevenness stops water on level ground from running in ruler-straight lines.
rivers.update(fillPits(grid(mn, MAPS.size, (x, z, i) => (mid[i] > 0 ? Math.max(mid[i] + fbm(x / 160, z / 160, 4) * 2.4, 0.1) : mid[i])), mn));
const stream = Float32Array.from(rivers.area, (a) => Math.log2(a / mapCell ** 2) / 16);
const flow = grid(mn, MAPS.size, (x, z, i) => {
  // Rivers wander once the valley floor opens out, and the big ones are wide.
  const cx = Math.min(Math.max(i % mn, 2), mn - 3);
  const cy = Math.min(Math.max(Math.floor(i / mn), 2), mn - 3);
  const at = cy * mn + cx;
  const slope = Math.hypot(mid[at + 2] - mid[at - 2], mid[at + 2 * mn] - mid[at - 2 * mn]) / (4 * mapCell);
  const wander = 5.5 * (1 - smoothstep(0.04, 0.3, slope));
  const sx = Math.round(cx + noise2(x / 420, z / 420) * wander + noise2(x / 130, z / 130 + 9) * wander * 0.35);
  const sy = Math.round(cy + noise2(x / 420 + 60, z / 420) * wander + noise2(x / 130 + 31, z / 130) * wander * 0.35);
  let best = 0;
  for (let dy = -1; dy <= 1; dy++)
    for (let dx = -1; dx <= 1; dx++) {
      const v = stream[Math.min(Math.max(sy + dy, 0), mn - 1) * mn + Math.min(Math.max(sx + dx, 0), mn - 1)];
      best = Math.max(best, dx === 0 && dy === 0 ? v : v > 0.72 ? v * 0.95 : 0);
    }
  return best * smoothstep(0, 250, Math.min(fromBase(x, z), fromCity(x, z)));
});
const sediment = blur(half(Float32Array.from(settled, (v, i) => v * cell + scree[i])), mn, 1);
const sky = skyVisibility(mid, mn, mapCell);
const maps = new Uint8Array(mn * mn * 4);
grid(mn, MAPS.size, (x, z, i) => {
  const wet = (1 - desertness(x, z)) * (0.62 + fbm(x / 1500 + 3, z / 1500, 4) * 0.9) + clamp01(flow[i] - 0.35) * 0.6;
  maps[i * 4] = clamp01(flow[i]) * 255;
  maps[i * 4 + 1] = (1 - Math.exp(-sediment[i] / 6)) * 255;
  maps[i * 4 + 2] = clamp01(sky[i]) * 255;
  maps[i * 4 + 3] = clamp01(wet) * 255;
  return 0;
});

log(`Highest peak ${peak(h).toFixed(0)} m`);
if (peak(h) > NEAR.max) throw new Error('A peak is above the storable range. Raise NEAR.max in layout.ts.');
save('near.bin', encodeHeights(h, n, NEAR.min, NEAR.max));
save('maps.bin', encodeBytes(maps, mn, 4));

const dir = process.argv[2];
if (dir) {
  const full = { heights: h, size: n, cell, maps };
  relief(dir, 'near.png', { heights: mid, size: mn, cell: mapCell });
  relief(dir, 'mountains.png', { ...full, x0: 420, y0: 330, width: 900 });
  relief(dir, 'desert.png', { ...full, x0: 1000, y0: 950, width: 900 });
  relief(dir, 'base-and-city.png', { ...full, x0: 380, y0: 950, width: 700 });
}
