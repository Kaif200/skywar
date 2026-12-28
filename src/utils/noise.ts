/** Seeded 2D gradient noise in roughly -1..1. */
const perm = new Uint8Array(512);
{
  let seed = 20260;
  const next = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 4294967296;
  };
  const p = Array.from({ length: 256 }, (_, i) => i);
  for (let i = 255; i > 0; i--) {
    const j = Math.floor(next() * (i + 1));
    [p[i], p[j]] = [p[j], p[i]];
  }
  for (let i = 0; i < 512; i++) perm[i] = p[i & 255];
}

const grad = (hash: number, x: number, y: number) => {
  const a = (hash & 15) * (Math.PI / 8);
  return Math.cos(a) * x + Math.sin(a) * y;
};
const fade = (t: number) => t * t * t * (t * (t * 6 - 15) + 10);

export function noise2(x: number, y: number) {
  const xi = Math.floor(x);
  const yi = Math.floor(y);
  const xf = x - xi;
  const yf = y - yi;
  const X = xi & 255;
  const Y = yi & 255;
  const u = fade(xf);
  const v = fade(yf);
  const h = (i: number, j: number) => perm[perm[X + i] + Y + j];
  const a = grad(h(0, 0), xf, yf) * (1 - u) + grad(h(1, 0), xf - 1, yf) * u;
  const b = grad(h(0, 1), xf, yf - 1) * (1 - u) + grad(h(1, 1), xf - 1, yf - 1) * u;
  return (a * (1 - v) + b * v) * 1.5;
}

export function fbm(x: number, y: number, octaves: number) {
  let sum = 0;
  let amp = 0.5;
  for (let i = 0; i < octaves; i++) {
    sum += noise2(x, y) * amp;
    x = x * 2.03 + 17.1;
    y = y * 2.03 - 9.7;
    amp *= 0.5;
  }
  return sum;
}

/** Sharp-crested noise for mountain ridges, 0..1. */
export function ridged(x: number, y: number, octaves: number) {
  let sum = 0;
  let amp = 0.55;
  let weight = 1;
  for (let i = 0; i < octaves; i++) {
    const n = 1 - Math.abs(noise2(x, y));
    const s = n * n * weight;
    sum += s * amp;
    weight = Math.min(1, s * 1.6);
    x = x * 2.07 + 5.3;
    y = y * 2.07 + 31.9;
    amp *= 0.5;
  }
  return sum;
}
