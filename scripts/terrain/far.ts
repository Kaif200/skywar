/** Mountain ranges out to the horizon: 208 km square at 203 m per sample. */
import { encodeHeights } from '../../src/environment/codec.ts';
import { FAR } from '../../src/environment/layout.ts';
import { clamp01, lerp, seeded, smoothstep } from '../../src/utils/math.ts';
import { fbm, noise2 } from '../../src/utils/noise.ts';
import { droplets, fluvial, resample } from './erosion.ts';
import { grid, K, log, peak, relief, save, seaFloor } from './shared.ts';

/**
 * A mainland to the north and east, open sea to the south and west. The middle is
 * left as sea: the detailed map covers it.
 */
function landMask(x: number, z: number) {
  const r = Math.hypot(x, z);
  const bearing = (x * 0.55 - z * 0.84) / (r + 1);
  const coast = bearing * 1.05 + fbm(x / 34000 + 2.3, z / 34000 - 4.1, 6) * 1.15 - 0.12;
  const isles = smoothstep(0.3, 0.55, fbm(x / 15000 - 6, z / 15000 + 8, 5)) * 0.62;
  return Math.max(smoothstep(-0.32, 0.32, coast), isles) * smoothstep(17500, 29000, r + fbm(x / 9000 - 3, z / 9000 + 7, 5) * 13000);
}

function carve(res: number, from: Float32Array | null, steps: number, dt: number) {
  const uplift = new Float32Array(res * res);
  const softness = new Float32Array(res * res);
  const talus = new Float32Array(res * res);
  const h = grid(res, FAR.size, (x, z, i) => {
    const m = landMask(x, z);
    if (m <= 0.5) return seaFloor(m);
    const inland = smoothstep(0.5, 1, m);
    // Ranges follow folded belts, with forested lowland between them.
    const fold = 1 - Math.abs(fbm(x / 30000 + 11, z / 30000 + 5, 4)) * 3.4;
    const belt = smoothstep(-0.2, 0.9, fold) * smoothstep(19000, 34000, Math.hypot(x, z));
    uplift[i] = K * (14 + 300 * belt) * lerp(0.25, 1, inland);
    softness[i] = 0.7 + 0.6 * clamp01(0.5 + fbm(x / 9000, z / 9000, 3));
    talus[i] = lerp(0.42, 0.85, clamp01(0.5 + fbm(x / 7000, z / 7000 + 8, 3)));
    return from ? Math.max(from[i], 1) : 8 + 90 * inland + noise2(x / 1500, z / 1500) * 8;
  });
  fluvial(h, res, FAR.size / res, { steps, dt, k: K, uplift, talus, softness, seaLevel: 0 });
  return h;
}

log('Raising the distant ranges');
let h = carve(512, null, 160, 2.5e5);
h = carve(1024, resample(h, 512, 1024, (x, y) => [noise2(x / 12, y / 12) * 0.8, noise2(x / 12 + 50, y / 12) * 0.8]), 60, 1e5);

const cell = FAR.size / FAR.res;
const units = Float32Array.from(h, (v) => v / cell);
droplets(units, FAR.res, {
  count: 700_000, radius: 2, inertia: 0.05, capacity: 3, minSlope: 0.006, erode: 0.25, deposit: 0.25,
  evaporate: 0.02, gravity: 5, lifetime: 40, softness: Float32Array.from(h, (v) => (v <= 0 ? 0 : 0.8)), random: seeded(21),
});
h = Float32Array.from(units, (v, i) => (h[i] > 0 ? Math.max(v * cell, 0.5) : h[i]));

log(`Highest distant peak ${peak(h).toFixed(0)} m`);
if (peak(h) > FAR.max) throw new Error('A peak is above the storable range. Raise FAR.max in layout.ts.');
save('far.bin', encodeHeights(h, FAR.res, FAR.min, FAR.max));
if (process.argv[2]) relief(process.argv[2], 'far.png', { heights: h, size: FAR.res, cell });
