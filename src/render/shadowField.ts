import { DataTexture, FloatType, LinearFilter, RedFormat, RGFormat, type Texture, Vector2, type Vector3, type WebGLRenderer, type WebGLRenderTarget } from 'three';
import { cityPlan } from '../city/cityPlan.ts';
import { CITY, CITY_SIZE } from '../environment/layout.ts';
import { groundTextures, HEIGHT_GLSL } from '../environment/groundTextures.ts';
import { createTarget, ScreenPass } from './gpu.ts';
import { CITY_FIELD_SIZE, FIELD_SIZE, worldUniforms } from './worldShading.ts';

/**
 * Shadows of a landscape without a shadow map. For every spot on the ground it
 * finds the height at which sunlight begins, so any point in the air above can be
 * tested with one lookup. That lights the ground, the jets and the beams of light
 * between mountain ridges alike.
 *
 * Each pass looks twice as far towards the sun as the one before, so a dozen
 * passes cover the whole map.
 */
class ShadowField {
  private targets: WebGLRenderTarget[];
  private pass: ScreenPass;
  private last = new Vector2(9, 9);
  private size: number;
  private res: number;
  private top: number;

  constructor(first: string, uniforms: Record<string, { value: unknown }>, size: number, res: number, top: number) {
    this.size = size;
    this.res = res;
    this.top = top;
    this.targets = [0, 1].map(() => createTarget(res, res, { type: FloatType, format: RGFormat }));
    this.pass = new ScreenPass(
      `varying vec2 vUv;
       uniform sampler2D uPrevious; uniform vec2 uToSun; uniform float uReach, uRise, uFirst;
       ${first}
       void main() {
         vec2 q = vUv + uToSun * uReach / ${size.toFixed(1)};
         if (uFirst > .5) { gl_FragColor = vec4(base(q) - uReach * uRise, uReach, 0., 1.); return; }
         vec2 here = texture2D(uPrevious, vUv).rg, there = texture2D(uPrevious, q).rg;
         there += vec2(-uRise, 1.) * uReach;
         bool off = max(abs(q.x - .5), abs(q.y - .5)) > .5;
         gl_FragColor = vec4(off || here.r > there.r ? here : there, 0., 1.);
       }`,
      { uPrevious: { value: null }, uToSun: { value: new Vector2() }, uReach: { value: 0 }, uRise: { value: 0 }, uFirst: { value: 0 }, ...uniforms },
    );
  }

  /** Returns the finished texture. Cheap when the sun has not moved. */
  update(renderer: WebGLRenderer, sun: Vector3): Texture {
    const flat = Math.hypot(sun.x, sun.z) || 1e-4;
    const rise = Math.max(0.012, sun.y / flat);
    const angle = Math.atan2(sun.z, sun.x);
    const u = this.pass.uniforms;
    if (Math.abs(rise - this.last.x) < 0.0025 * (1 + rise * rise) && Math.abs(angle - this.last.y) < 0.0025) return this.targets[0].texture;
    this.last.set(rise, angle);
    (u.uToSun.value as Vector2).set(sun.x / flat, sun.z / flat);
    u.uRise.value = rise;
    const texel = this.size / this.res;
    // No shadow is longer than the highest thing's.
    const passes = Math.min(Math.ceil(Math.log2(this.top / rise / texel + 1)) + 1, Math.ceil(Math.log2(this.res)));
    let [to, from] = passes % 2 ? [1, 0] : [0, 1];
    u.uFirst.value = 1;
    // Not read in the first pass, but a target may not stay bound while it is drawn into.
    u.uPrevious.value = this.targets[from].texture;
    u.uReach.value = texel * 1.5;
    this.pass.render(renderer, this.targets[to]);
    u.uFirst.value = 0;
    for (let k = 0; k < passes; k++) {
      [to, from] = [from, to];
      u.uPrevious.value = this.targets[from].texture;
      u.uReach.value = texel * 2 ** k;
      this.pass.render(renderer, this.targets[to]);
    }
    return this.targets[0].texture;
  }

  dispose() {
    for (const t of this.targets) t.dispose();
    this.pass.dispose();
  }
}

/** Rooftop heights of the whole city, seen from above. Far below ground outside it, where the other field takes over. */
function cityHeights(res: number) {
  const data = new Float32Array(res * res).fill(-500);
  const at = (v: number, centre: number) => Math.min(res, Math.max(0, Math.round(((v - centre) / CITY_FIELD_SIZE + 0.5) * res)));
  const raise = (x: number, z: number, w: number, d: number, top: number) => {
    const [x0, x1, z0, z1] = [at(x - w / 2, CITY.x), at(x + w / 2, CITY.x), at(z - d / 2, CITY.z), at(z + d / 2, CITY.z)];
    for (let j = z0; j < z1; j++) for (let i = x0; i < x1; i++) data[j * res + i] = Math.max(data[j * res + i], top);
  };
  raise(CITY.x, CITY.z, CITY_SIZE, CITY_SIZE, CITY.height);
  for (const building of cityPlan().buildings) for (const b of building) raise(b.x, b.z, b.w, b.d, b.top);
  const t = new DataTexture(data, res, res, RedFormat, FloatType);
  t.magFilter = t.minFilter = LinearFilter;
  t.needsUpdate = true;
  return t;
}

export class WorldShadows {
  private land: ShadowField;
  private city: ShadowField;
  private roofs: DataTexture;

  constructor(renderer: WebGLRenderer, high: boolean) {
    const { uNear, uFar } = groundTextures(renderer).uniforms;
    this.land = new ShadowField(
      `${HEIGHT_GLSL} float base(vec2 uv) { return max(0., groundHeight((uv - .5) * ${FIELD_SIZE}., ${high ? 1 : 2}.)); }`,
      { uNear, uFar }, FIELD_SIZE, high ? 2048 : 1024, 3300,
    );
    const res = high ? 2048 : 1024;
    this.roofs = cityHeights(res);
    this.city = new ShadowField('uniform sampler2D uRoofs; float base(vec2 uv) { return texture2D(uRoofs, uv).r; }', { uRoofs: { value: this.roofs } }, CITY_FIELD_SIZE, res, 320);
  }

  update(renderer: WebGLRenderer, light: Vector3) {
    worldUniforms.uShadowField.value = this.land.update(renderer, light);
    worldUniforms.uCityField.value = this.city.update(renderer, light);
  }

  dispose() {
    this.land.dispose();
    this.city.dispose();
    this.roofs.dispose();
  }
}
