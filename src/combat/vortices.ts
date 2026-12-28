/**
 * Wingtip vortices. A wing that carries weight leaves two tubes of spinning air
 * behind its tips. In a hard turn their cores get cold enough for water to
 * condense, which draws them in white.
 *
 *  - Strength (circulation) is lift divided by air density, speed and span.
 *  - The pair pushes itself down through the air, and its cores widen with time.
 *  - After a while the tubes start to wave and bend towards each other, with a
 *    wavelength of about 8.6 times their distance (the Crow instability).
 */
import { AddEquation, BufferAttribute, BufferGeometry, CustomBlending, DoubleSide, DynamicDrawUsage, Mesh, OneFactor, OneMinusSrcAlphaFactor, ShaderMaterial, Vector3 } from 'three';
import type { JetRig } from '../aircraft/jetRig.ts';
import { EFFECT_GLSL, effectUniforms } from '../render/FilmPipeline.ts';
import { LAYER } from '../render/reflections.ts';
import { AIR_GLSL } from '../render/worldShading.ts';
import { clamp01, smoothstep } from '../utils/math.ts';

const POINTS = 150;
const STEP = 0.02;
export const LIFE = 2.6;
/** The vortices settle this share of the span apart. */
const PAIR = Math.PI / 4;
const G = 9.81;
const SEA_AIR = 1.225;

export const airDensity = (height: number) => SEA_AIR * Math.exp(-Math.max(0, height) / 8500);

/** Circulation in m²/s for an aircraft of a wing loading (kg/m²), from the lift each metre of span carries. */
export function circulation(gLoad: number, speed: number, height: number, span: number, area: number, wingLoading = 380) {
  const lift = Math.abs(gLoad) * wingLoading * area * G;
  return lift / (airDensity(height) * Math.max(speed, 40) * PAIR * span);
}
/** How fast the pair sinks, m/s. */
export const sinkRate = (gamma: number, span: number) => gamma / (2 * Math.PI * PAIR * span);
/** How visible the condensed core is, 0..1. Pressure in the core drops with the square of the spin. */
export const condensation = (gamma: number, humidity: number) => smoothstep(95, 330, gamma * (0.75 + 0.5 * humidity));

interface Sample {
  tips: [Vector3, Vector3];
  /** From the left tip to the right one, and away from the lift. */
  side: Vector3;
  down: Vector3;
  age: number;
  gamma: number;
  dense: number;
  /** Distance flown, which keeps the pattern fixed in the air. */
  along: number;
}

export class VortexPair {
  readonly mesh: Mesh<BufferGeometry, ShaderMaterial>;
  private samples: Sample[] = [];
  private clock = 0;
  private along = 0;
  private position = new Float32Array(POINTS * 4 * 3);
  private info = new Float32Array(POINTS * 4 * 4);
  private last = new Vector3();
  private a = new Vector3();
  private b = new Vector3();
  private dir = new Vector3();
  private out = new Vector3();

  constructor() {
    const g = new BufferGeometry();
    g.setAttribute('position', new BufferAttribute(this.position, 3).setUsage(DynamicDrawUsage));
    g.setAttribute('info', new BufferAttribute(this.info, 4).setUsage(DynamicDrawUsage));
    const index: number[] = [];
    for (let s = 0; s < 2; s++)
      for (let i = 0; i < POINTS - 1; i++) {
        const k = (s * POINTS + i) * 2;
        index.push(k, k + 1, k + 2, k + 1, k + 3, k + 2);
      }
    g.setIndex(index);
    const material = new ShaderMaterial({
      transparent: true, depthTest: false, depthWrite: false, fog: false, side: DoubleSide,
      blending: CustomBlending, blendEquation: AddEquation, blendSrc: OneFactor, blendDst: OneMinusSrcAlphaFactor,
      uniforms: { ...effectUniforms },
      vertexShader: /* glsl */ `
        attribute vec4 info; varying vec4 vInfo; varying vec3 vLit, vThrough, vAir; varying float vZ;
        ${AIR_GLSL}
        void main() {
          // Positions come relative to the camera.
          vInfo = info;
          float away = max(length(position), .1), ahead = max(0., dot(position / away, uLightDir));
          vLit = uLight * sunVisibility(position + cameraPosition) * (.24 + .9 * pow(ahead, 6.)) + uAmbient * 1.1;
          vThrough = airTransmittance(position);
          vAir = airLight(position / away) * (1. - vThrough);
          vec4 v = vec4(mat3(viewMatrix) * position, 1.);
          vZ = -v.z;
          gl_Position = projectionMatrix * v;
        }`,
      fragmentShader: /* glsl */ `
        varying vec4 vInfo; varying vec3 vLit, vThrough, vAir; varying float vZ;
        uniform sampler2D uCloudMap;
        ${EFFECT_GLSL}
        void main() {
          float v = vInfo.x, dense = vInfo.y, along = vInfo.z, age = vInfo.w;
          float ragged = texture2D(uCloudMap, vec2(along / 90., v * .04 + age * .03)).a - .5;
          // A hollow core with two strands wound round it like a rope.
          float core = exp(-v * v * 9.) * (1. - .35 * exp(-v * v * 70.));
          float turn = along * .9 - age * 26.;
          float strands = 0.;
          for (int k = 0; k < 2; k++) {
            float a = turn + float(k) * 3.14159;
            float d = v - sin(a) * .5 * (1. + ragged * .5);
            strands += exp(-d * d * 42.) * (.65 + .35 * cos(a));
          }
          float tail = smoothstep(1., .25, age);
          float body = (core * .85 + strands * .6 * (.4 + age)) * dense * tail * clamp(.9 + ragged * (.6 + age * 3.4), 0., 1.4);
          body = clamp(body, 0., 1.) * smoothstep(1., .82, abs(v)) * clamp((behind() - vZ) / .8, 0., 1.);
          if (body < .003) discard;
          vec3 c = .82 * vLit * vThrough + vAir;
          gl_FragColor = vec4(c * body, body);
        }`,
    });
    this.mesh = new Mesh(g, material);
    this.mesh.frustumCulled = false;
    this.mesh.layers.set(LAYER.effects);
    this.mesh.renderOrder = 7;
  }

  clear() {
    this.samples.length = 0;
  }

  update(dt: number, rig: JetRig, eye: Vector3, humidity: number) {
    const { group, spec, pose } = rig;
    const { span, rootChord, tipChord } = spec.shape;
    const s = this.samples;
    // A jump means a new flight, not a very fast jet.
    if (this.last.distanceTo(group.position) > 120) s.length = 0;
    this.along += this.last.distanceTo(group.position);
    this.last.copy(group.position);

    const lifting = pose && rig.shown && !pose.onGround;
    const gamma = lifting ? circulation(pose.gLoad, pose.speed, group.position.y, span, (span * (rootChord + tipChord)) / 2) : 0;
    const tip = (i: number, out: Vector3) => out.copy(rig.tips[i]).multiplyScalar(group.scale.x).applyQuaternion(group.quaternion).add(group.position);
    const fresh = (): Sample => ({
      tips: [tip(0, new Vector3()), tip(1, new Vector3())],
      side: new Vector3(1, 0, 0).applyQuaternion(group.quaternion),
      down: new Vector3(0, -1, 0).applyQuaternion(group.quaternion),
      age: 0, gamma, dense: condensation(gamma, humidity), along: this.along,
    });

    if (dt > 0) {
      for (const p of s) {
        p.age += dt;
        const drop = sinkRate(p.gamma, span) * dt;
        for (const t of p.tips) t.addScaledVector(p.down, drop);
      }
      while (s.length && s[s.length - 1].age > LIFE) s.pop();
    }
    this.clock += dt;
    // The newest sample rides on the wingtip and is left behind once it is old enough.
    if (this.clock >= STEP || !s.length) {
      this.clock = 0;
      s.unshift(fresh());
      if (s.length > POINTS) s.pop();
    } else Object.assign(s[0], fresh());

    this.mesh.visible = s.some((p) => p.dense > 0.01) && group.position.distanceTo(eye) < 5000;
    if (!this.mesh.visible) return;
    const wavelength = 8.6 * PAIR * span;
    const at = (p: Sample, k: number, out: Vector3) => {
      const t = p.age / LIFE;
      const sway = 0.012 * span * (Math.exp(t * 3.6) - 1) * Math.sin((p.along * 2 * Math.PI) / wavelength);
      // They wave in planes tilted 45 degrees, mirrored to one another.
      return out.copy(p.tips[k]).addScaledVector(p.side, (k ? -1 : 1) * sway).addScaledVector(p.down, sway);
    };
    for (let k = 0; k < 2; k++)
      for (let i = 0; i < POINTS; i++) {
        const p = s[Math.min(i, s.length - 1)];
        const v = (k * POINTS + i) * 2;
        at(p, k, this.a);
        at(s[Math.min(i + 1, s.length - 1)], k, this.b);
        this.dir.copy(this.b).sub(at(s[Math.max(0, Math.min(i, s.length - 1) - 1)], k, this.out));
        this.a.sub(eye);
        this.out.crossVectors(this.dir, this.a);
        if (this.out.lengthSq() < 1e-8) this.out.set(0, 1, 0);
        // Laminar cores grow with the square root of time.
        const t = p.age / LIFE;
        this.out.normalize().multiplyScalar(0.09 + 0.3 * Math.sqrt(p.age) * (0.6 + 0.4 * clamp01(p.gamma / 300)));
        const dense = i >= s.length ? 0 : p.dense * Math.min(1, i * 0.5 + 0.35);
        for (const [n, w] of [[v, 1], [v + 1, -1]]) {
          this.position.set([this.a.x + this.out.x * w, this.a.y + this.out.y * w, this.a.z + this.out.z * w], n * 3);
          this.info.set([w, dense, p.along, t], n * 4);
        }
      }
    this.mesh.geometry.getAttribute('position').needsUpdate = true;
    this.mesh.geometry.getAttribute('info').needsUpdate = true;
  }

  dispose() {
    this.mesh.geometry.dispose();
    this.mesh.material.dispose();
  }
}
