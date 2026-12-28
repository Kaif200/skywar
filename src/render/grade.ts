/**
 * Colour grading. A look is a recipe for turning scene light into print colours,
 * baked into a 3D table that the final pass reads once per pixel.
 *
 * The base is an AgX-style film response: very bright colours drift towards white
 * the way they do on film, instead of clipping to pure hues. The look then adds
 * white balance, contrast, split toning, bleach bypass and the lifted black of a print.
 */
import type { Weather } from '../game/scenarios.ts';
import { clamp01, lerp, smoothstep } from '../utils/math.ts';

type RGB = [number, number, number];

export interface Look {
  name: string;
  /** Stops added before anything else. */
  exposure: number;
  /** Warm is positive, and green is positive. */
  temperature: number;
  tint: number;
  contrast: number;
  saturation: number;
  /** Colour pushed into the dark and bright halves of the picture. */
  shadows: RGB;
  highlights: RGB;
  /** 0..1 of silver left in the print: harsh contrast, washed-out colour. */
  bleach: number;
  /** Display brightness of pure black, from the clear film base. */
  base: number;
  /** Weights for black and white, or null for colour. */
  mono: RGB | null;
  grain: number;
  halation: number;
}

const look = (name: string, l: Partial<Look>): Look => ({
  name, exposure: 0, temperature: 0, tint: 0, contrast: 1.16, saturation: 1.12, shadows: [0, 0, 0], highlights: [0, 0, 0],
  bleach: 0, base: 0.004, mono: null, grain: 0.5, halation: 0.5, ...l,
});

export const LOOKS = {
  natural: look('Natural', { grain: 0.3, halation: 0.3 }),
  blockbuster: look('Blockbuster', { contrast: 1.36, saturation: 1.18, shadows: [-0.026, 0.006, 0.03], highlights: [0.016, 0.004, -0.014] }),
  golden: look('Golden age', { temperature: 0.13, contrast: 1.12, saturation: 1.2, shadows: [0.014, 0, 0.012], highlights: [0.03, 0.012, -0.03], base: 0.016, grain: 0.6, halation: 0.9 }),
  bleach: look('Bleach bypass', { contrast: 1.22, saturation: 0.82, bleach: 0.62, shadows: [-0.008, 0.002, 0.012], grain: 1, halation: 0.4 }),
  silver: look('Silver', { contrast: 1.34, mono: [0.42, 0.44, 0.14], shadows: [-0.004, 0, 0.008], highlights: [0.008, 0.003, -0.006], base: 0.012, grain: 1.2, halation: 0.6 }),
  moonlight: look('Moonlight', { temperature: -0.16, contrast: 1.18, saturation: 0.86, shadows: [-0.02, 0.002, 0.036], highlights: [0.016, 0.004, -0.008], grain: 1, halation: 1 }),
  storm: look('Storm', { temperature: -0.07, tint: 0.02, contrast: 1.24, saturation: 0.78, bleach: 0.22, shadows: [-0.016, 0.006, 0.02], grain: 0.8 }),
} satisfies Record<string, Look>;

export type LookId = keyof typeof LOOKS;
export type GradeSetting = 'directed' | Exclude<LookId, 'moonlight' | 'storm'>;

export const GRADES: { id: GradeSetting; name: string; blurb: string }[] = [
  { id: 'directed', name: 'Directed', blurb: 'Changes with the light and the weather of each flight.' },
  { id: 'natural', name: 'Natural', blurb: 'Clean colour, as the eye sees it.' },
  { id: 'blockbuster', name: 'Blockbuster', blurb: 'Teal shadows against warm skin and sunlight.' },
  { id: 'golden', name: 'Golden age', blurb: 'Warm, soft and a little faded.' },
  { id: 'bleach', name: 'Bleach bypass', blurb: 'Hard contrast with the colour washed out.' },
  { id: 'silver', name: 'Silver', blurb: 'Black and white through an orange filter.' },
];

/** The look a director would choose for the conditions. */
export function directedLook(hour: number, weather: Weather): LookId {
  if (weather === 'storm') return 'storm';
  if (hour < 5.4 || hour > 18.6) return 'moonlight';
  if (hour < 7.6 || hour > 16.4) return 'golden';
  return 'blockbuster';
}

/** The table spans these stops either side of middle grey. */
export const STOPS_BELOW = 8;
export const STOPS_ABOVE = 6.5;
const GREY = 0.18;

const mul = (m: number[], [r, g, b]: RGB): RGB => [m[0] * r + m[1] * g + m[2] * b, m[3] * r + m[4] * g + m[5] * b, m[6] * r + m[7] * g + m[8] * b];
// Mixing the channels a little before the curve is what desaturates highlights gracefully.
const INSET = [0.842479, 0.0784336, 0.0792237, 0.0423282, 0.8784686, 0.0791661, 0.0423757, 0.0784336, 0.879143];
const OUTSET = [1.196879, -0.0980209, -0.0990297, -0.0528969, 1.151903, -0.0989612, -0.0529716, -0.0980435, 1.1510737];

const encode = (v: number) => (v <= 0.0031308 ? v * 12.92 : 1.055 * v ** (1 / 2.4) - 0.055);
const luma = ([r, g, b]: RGB) => 0.2126 * r + 0.7152 * g + 0.0722 * b;

/** Film response from log exposure (0..1 over 16.5 stops) to display value. */
function response(x: number) {
  const x2 = x * x;
  const x4 = x2 * x2;
  return clamp01(15.5 * x4 * x2 - 40.14 * x4 * x + 31.96 * x4 - 6.868 * x2 * x + 0.4298 * x2 + 0.1191 * x - 0.00232);
}
const MIDDLE = response(10 / 16.5);

/** Scene light (after exposure) to display colour, 0..1. */
export function develop(scene: RGB, l: Look): RGB {
  const gain = 2 ** l.exposure;
  let c: RGB = [
    Math.max(0, scene[0]) * gain * (1 + l.temperature),
    Math.max(0, scene[1]) * gain * (1 + l.tint),
    Math.max(0, scene[2]) * gain * (1 - l.temperature),
  ];
  if (l.mono) {
    const v = c[0] * l.mono[0] + c[1] * l.mono[1] + c[2] * l.mono[2];
    c = [v, v, v];
  }
  c = mul(INSET, c).map((v) => response(clamp01((Math.log2(Math.max(v, 1e-9)) + 12.47393) / 16.5))) as RGB;
  // Contrast turns around middle grey and flattens towards both ends.
  c = c.map((v) => (v < MIDDLE ? MIDDLE * (v / MIDDLE) ** l.contrast : 1 - (1 - MIDDLE) * ((1 - v) / (1 - MIDDLE)) ** l.contrast)) as RGB;

  let y = luma(c);
  c = c.map((v) => y + (v - y) * l.saturation) as RGB;
  if (l.bleach) {
    // The silver image laid over the colour one.
    const s = smoothstep(0, 1, y);
    c = c.map((v) => lerp(v, s < 0.5 ? 2 * v * s : 1 - 2 * (1 - v) * (1 - s), l.bleach)) as RGB;
    c = c.map((v) => lerp(v, luma(c), l.bleach * 0.45)) as RGB;
  }
  y = clamp01(luma(c));
  const dark = (1 - y) ** 2 * Math.min(1, y * 9);
  const light = y * y * (3 - 2 * y) * (1 - y ** 6);
  c = c.map((v, i) => v + l.shadows[i] * dark * 1.6 + l.highlights[i] * light * 1.6) as RGB;
  c = mul(OUTSET, c).map((v) => clamp01(Math.max(0, v) ** 2.2)) as RGB;
  return c.map((v) => clamp01(l.base + encode(v) * (1 - l.base))) as RGB;
}

export const toStops = (v: number) => clamp01((Math.log2(Math.max(v, 1e-9) / GREY) + STOPS_BELOW) / (STOPS_BELOW + STOPS_ABOVE));
const fromStops = (t: number) => GREY * 2 ** (t * (STOPS_BELOW + STOPS_ABOVE) - STOPS_BELOW);

/** RGBA table with red along x, green along y and blue along z. */
export function bakeLook(l: Look, size: number) {
  const out = new Float32Array(size ** 3 * 4);
  // The first step is true black, so that nothing glows in the dark.
  const at = Array.from({ length: size }, (_, i) => (i === 0 ? 0 : fromStops(i / (size - 1))));
  let k = 0;
  for (let b = 0; b < size; b++)
    for (let g = 0; g < size; g++)
      for (let r = 0; r < size; r++) {
        const c = develop([at[r], at[g], at[b]], l);
        out[k++] = c[0];
        out[k++] = c[1];
        out[k++] = c[2];
        out[k++] = 1;
      }
  return out;
}
