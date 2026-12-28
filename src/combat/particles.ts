/** Fire, smoke and sparks. Moved on the CPU, lit and softened on the graphics card. */
import {
  AddEquation, BufferAttribute, BufferGeometry, CustomBlending, DynamicDrawUsage, OneFactor, OneMinusSrcAlphaFactor, Points, ShaderMaterial, Vector3,
} from 'three';
import { daylight } from '../environment/daylight.ts';
import { EFFECT_GLSL, effectUniforms } from '../render/FilmPipeline.ts';
import { LAYER } from '../render/reflections.ts';
import { AIR_GLSL } from '../render/worldShading.ts';
import { lerp, rand } from '../utils/math.ts';

const MAX = 5000;

/** Shared brightness of burning things, so that they look hot by day and do not blind the camera at night. */
export const glowUniform = { value: 6 };
export const updateGlow = () => void (glowUniform.value = 2.6 / daylight.exposure ** 0.75);

export interface ParticleOptions {
  position: Vector3;
  velocity?: Vector3;
  /** Random extra speed in any direction, m/s. */
  spread?: number;
  life: number;
  /** Metres across at birth and at the end. */
  size: [number, number];
  alpha: number;
  /** Heat at birth and at the end: 0 smoke, 1 white hot. Burning particles give light, cold ones reflect it. */
  heat?: [number, number];
  /** Reflectance of the smoke. */
  smoke?: number;
  gravity?: number;
  drag?: number;
}

const unit = new Vector3();

export class ParticleSystem {
  readonly points: Points<BufferGeometry, ShaderMaterial>;
  private items = Array.from({ length: MAX }, () => ({
    p: new Vector3(), v: new Vector3(), age: 0, life: 0, s0: 1, s1: 1, h0: 0, h1: 0, alpha: 0, smoke: 0.5, gravity: 0, drag: 0, seed: Math.random(),
  }));
  private next = 0;
  private position = new Float32Array(MAX * 3);
  private info = new Float32Array(MAX * 4);
  private look = new Float32Array(MAX * 2);

  constructor() {
    const geometry = new BufferGeometry();
    geometry.setAttribute('position', new BufferAttribute(this.position, 3).setUsage(DynamicDrawUsage));
    geometry.setAttribute('info', new BufferAttribute(this.info, 4).setUsage(DynamicDrawUsage));
    geometry.setAttribute('look', new BufferAttribute(this.look, 2).setUsage(DynamicDrawUsage));
    const material = new ShaderMaterial({
      transparent: true, depthTest: false, depthWrite: false, fog: false,
      // Colour is already multiplied by coverage, so fire can add light and smoke can hide it in one pass.
      blending: CustomBlending, blendEquation: AddEquation, blendSrc: OneFactor, blendDst: OneMinusSrcAlphaFactor,
      uniforms: { ...effectUniforms, uScale: { value: 500 }, uGlow: glowUniform },
      vertexShader: /* glsl */ `
        attribute vec4 info; attribute vec2 look;
        uniform float uScale;
        varying vec4 vInfo; varying vec3 vLit, vThrough, vAir; varying float vZ, vSmoke;
        ${AIR_GLSL}
        void main() {
          vec3 offset = position - cameraPosition;
          vec4 v = vec4(mat3(viewMatrix) * offset, 1.);
          vInfo = info; vZ = -v.z; vSmoke = look.x;
          float away = length(offset), ahead = max(0., dot(offset / away, uLightDir));
          vLit = uLight * sunVisibility(position) * (.17 + .5 * pow(ahead, 5.)) + uAmbient * 1.05 + uFlash;
          vThrough = airTransmittance(offset);
          vAir = airLight(offset / away) * (1. - vThrough);
          gl_PointSize = clamp(info.x * uScale / max(vZ, .1), 1., 900.);
          // Fade what would otherwise fill the whole screen.
          vInfo.y *= smoothstep(1.5, 12., vZ);
          gl_Position = projectionMatrix * v;
        }`,
      fragmentShader: /* glsl */ `
        varying vec4 vInfo; varying vec3 vLit, vThrough, vAir; varying float vZ, vSmoke;
        uniform sampler2D uCloudMap; uniform float uGlow;
        ${EFFECT_GLSL}
        void main() {
          vec2 q = gl_PointCoord * 2. - 1.;
          float r = length(q), seed = vInfo.w, a = seed * 6.283;
          if (r > 1.) discard;
          vec2 t = mat2(cos(a), -sin(a), sin(a), cos(a)) * q * .045 + seed * 7.;
          float n = texture2D(uCloudMap, t).r * .6 + texture2D(uCloudMap, t * 2.7).a * .4;
          float body = smoothstep(1., .12, r + (n - .45) * .85) * vInfo.y;
          body *= clamp((behind() - vZ) / (vInfo.x * .35), 0., 1.);
          if (body < .003) discard;
          // Hot gas glows by its temperature; the cooler rim is redder.
          float heat = clamp(vInfo.z * (1.15 - r * .55 + (n - .5) * .7), 0., 1.);
          vec3 fire = vec3(1., .34, .07) * smoothstep(.06, .45, heat) + vec3(0., .42, .16) * smoothstep(.4, .75, heat) + vec3(.0, .2, .6) * smoothstep(.72, 1., heat);
          // Smoke is brightest on the side that faces the light.
          vec3 grey = vSmoke * vLit * (.65 + .5 * (1. - n) - q.y * .22);
          float cold = smoothstep(.4, .1, heat);
          vec3 c = grey * cold * vThrough + vAir * cold + fire * heat * uGlow * vThrough;
          gl_FragColor = vec4(c * body, body * mix(.12, 1., cold));
        }`,
    });
    this.points = new Points(geometry, material);
    this.points.frustumCulled = false;
    this.points.layers.set(LAYER.effects);
    this.points.renderOrder = 6;
  }

  emit(o: ParticleOptions) {
    const i = this.items[this.next];
    this.next = (this.next + 1) % MAX;
    i.p.copy(o.position);
    if (o.velocity) i.v.copy(o.velocity);
    else i.v.set(0, 0, 0);
    if (o.spread) i.v.addScaledVector(unit.randomDirection(), o.spread * Math.sqrt(Math.random()));
    i.age = 0;
    i.life = o.life * rand(0.75, 1.25);
    [i.s0, i.s1] = o.size;
    [i.h0, i.h1] = o.heat ?? [0, 0];
    i.alpha = o.alpha;
    i.smoke = o.smoke ?? 0.6;
    i.gravity = o.gravity ?? 0;
    i.drag = o.drag ?? 0;
  }

  /** `pixels` is the size on screen of one metre at a distance of one metre. */
  update(dt: number, pixels: number) {
    let n = 0;
    for (const i of this.items) {
      if (i.age >= i.life) continue;
      i.age += dt;
      if (i.age >= i.life) continue;
      const t = i.age / i.life;
      i.v.multiplyScalar(Math.exp(-i.drag * dt));
      i.v.y -= i.gravity * dt;
      i.p.addScaledVector(i.v, dt);
      i.p.toArray(this.position, n * 3);
      this.info[n * 4] = lerp(i.s0, i.s1, Math.sqrt(t));
      this.info[n * 4 + 1] = i.alpha * (1 - t) * Math.min(1, t * 12 + 0.3);
      this.info[n * 4 + 2] = lerp(i.h0, i.h1, Math.min(1, t * 1.8));
      this.info[n * 4 + 3] = i.seed;
      this.look[n * 2] = i.smoke;
      n++;
    }
    const g = this.points.geometry;
    g.setDrawRange(0, n);
    for (const [name, width] of [['position', 3], ['info', 4], ['look', 2]] as const) {
      const a = g.getAttribute(name) as BufferAttribute;
      a.clearUpdateRanges();
      a.addUpdateRange(0, n * width);
      a.needsUpdate = true;
    }
    this.points.material.uniforms.uScale.value = pixels;
  }

  clear() {
    for (const i of this.items) i.life = 0;
  }

  dispose() {
    this.points.geometry.dispose();
    this.points.material.dispose();
  }
}
