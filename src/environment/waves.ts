/**
 * The sea surface as two repeating tiles, redrawn every frame on the graphics
 * card. Each is a sum of travelling waves whose length and direction repeat
 * exactly over the tile, moving at the speed real deep-water waves have.
 */
import { LinearMipmapLinearFilter, RepeatWrapping, Vector4, type WebGLRenderer, type WebGLRenderTarget } from 'three';
import { createTarget, ScreenPass } from '../render/gpu.ts';
import { seeded } from '../utils/math.ts';

/** Metres across. The odd ratio keeps the two from repeating together. */
export const TILES = [271, 23.7];
const COUNT = 40;
const GRAVITY = 9.81;
/** The way the wind blows, matching the drift of the clouds. */
const DOWNWIND = Math.atan2(0.3, 1);

interface Wave {
  kx: number;
  kz: number;
  /** Radians per second. */
  speed: number;
  phase: number;
  weight: number;
}

function pickWaves(tile: number, longest: number, shortest: number, seed: number) {
  const random = seeded(seed);
  const waves: Wave[] = [];
  const used = new Set<string>();
  while (waves.length < COUNT) {
    const n = longest * (shortest / longest) ** ((waves.length + random() * 0.6) / COUNT);
    // Most waves run with the wind; a few cross it.
    const a = DOWNWIND + (random() + random() + random() - 1.5) * 1.25;
    const x = Math.round(Math.cos(a) * n);
    const z = Math.round(Math.sin(a) * n);
    if ((!x && !z) || used.has(`${x},${z}`)) {
      longest += 0.13;
      continue;
    }
    used.add(`${x},${z}`);
    const kx = (x * 2 * Math.PI) / tile;
    const kz = (z * 2 * Math.PI) / tile;
    const k = Math.hypot(kx, kz);
    waves.push({ kx: x, kz: z, speed: Math.sqrt(GRAVITY * k), phase: random() * Math.PI * 2, weight: Math.min(1, Math.hypot(x, z) / 6) / k });
  }
  return waves;
}

/** Mean square slope of the sea for a wind speed, as measured from sun glitter by Cox and Munk. */
export const seaSlope = (wind: number) => 0.003 + 0.00512 * wind;

export class WaveTiles {
  readonly targets: WebGLRenderTarget[];
  private passes: ScreenPass[];
  private waves: Wave[][];
  private time = 0;

  constructor(size: number) {
    this.waves = [pickWaves(TILES[0], 2, 26, 11), pickWaves(TILES[1], 2, 34, 29)];
    this.targets = TILES.map(() =>
      createTarget(size, size, { wrapS: RepeatWrapping, wrapT: RepeatWrapping, generateMipmaps: true, minFilter: LinearMipmapLinearFilter, anisotropy: 8 }),
    );
    this.passes = TILES.map(
      (tile) =>
        new ScreenPass(
          /* glsl */ `
          varying vec2 vUv;
          uniform vec4 uWaves[${COUNT}];
          void main() {
            vec3 s = vec3(0.);
            for (int i = 0; i < ${COUNT}; i++) {
              vec4 w = uWaves[i];
              float a = 6.2831853 * dot(vUv, w.xy) - w.z;
              // Peaked crests and long flat troughs.
              float e = exp(sin(a) * .9 - .9);
              s.z += w.w * (e - .47);
              s.xy += w.w * e * .9 * cos(a) * w.xy * ${(6.2831853 / tile).toFixed(7)};
            }
            // The mean square of the slope survives in the smaller sizes and tells how rough the averaged-out part was.
            gl_FragColor = vec4(s, dot(s.xy, s.xy));
          }`,
          { uWaves: { value: Array.from({ length: COUNT }, () => new Vector4()) } },
        ),
    );
  }

  update(renderer: WebGLRenderer, dt: number, wind: number) {
    this.time += dt;
    // Long swell grows faster with the wind than ripples do.
    const total = seaSlope(wind);
    const share = [total * 0.36, total * 0.3];
    this.waves.forEach((waves, t) => {
      // Each wave gets the same slope, so its height follows its length.
      const amplitude = Math.sqrt(share[t] / (COUNT * 0.11));
      const list = this.passes[t].uniforms.uWaves.value as Vector4[];
      waves.forEach((w, i) => list[i].set(w.kx, w.kz, (w.speed * this.time + w.phase) % (Math.PI * 2), amplitude * w.weight));
      this.passes[t].render(renderer, this.targets[t]);
    });
  }

  dispose() {
    for (const t of this.targets) t.dispose();
    for (const p of this.passes) p.dispose();
  }
}
