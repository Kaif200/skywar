/**
 * Afterburner flames with shock diamonds.
 *
 * The exhaust leaves the nozzle at a pressure different from the air around it,
 * so it swells and pinches in a chain of shock cells. Where the shocks cross, the
 * gas is squeezed and lights up again as a bright diamond. The spacing follows
 * the textbook result for a jet of Mach number M: 1.306 D sqrt(M² - 1).
 *
 * Each plume is a volume that the shader marches through, so it looks right from
 * every side, including straight up the nozzle.
 */
import { AdditiveBlending, BackSide, CylinderGeometry, DynamicDrawUsage, InstancedBufferAttribute, InstancedBufferGeometry, Mesh, ShaderMaterial, Vector3 } from 'three';
import { jetRigs } from '../aircraft/jetRig.ts';
import { EFFECT_GLSL, effectUniforms } from '../render/FilmPipeline.ts';
import { LAYER } from '../render/reflections.ts';
import { AIR_GLSL } from '../render/worldShading.ts';
import { glowUniform } from './particles.ts';

const MAX = 24;
/** Length of the marched volume in nozzle diameters, and its half width. */
const LONG = 13;
const WIDE = 1.15;

/** Distance between shock diamonds in nozzle diameters, for a fully expanded jet of this Mach number. */
export const cellSpacing = (mach: number) => 1.306 * Math.sqrt(Math.max(0, mach * mach - 1));
/** Jet Mach number for engine power, where 0.45 is full dry thrust and 1 is full afterburner. */
export const jetMach = (power: number) => 1.12 + 0.5 * Math.max(0, Math.min(1, (power - 0.35) / 0.65));

export class Plumes {
  readonly mesh: Mesh<InstancedBufferGeometry, ShaderMaterial>;
  private from = new InstancedBufferAttribute(new Float32Array(MAX * 4), 4).setUsage(DynamicDrawUsage);
  private axis = new InstancedBufferAttribute(new Float32Array(MAX * 4), 4).setUsage(DynamicDrawUsage);
  private v = new Vector3();
  private d = new Vector3();

  constructor() {
    const tube = new CylinderGeometry(WIDE * 1.09, WIDE * 1.09, LONG, 12).translate(0, LONG / 2, 0);
    const g = new InstancedBufferGeometry();
    g.index = tube.index;
    g.setAttribute('position', tube.getAttribute('position'));
    g.setAttribute('aFrom', this.from);
    g.setAttribute('aAxis', this.axis);
    const material = new ShaderMaterial({
      transparent: true, premultipliedAlpha: true, depthTest: false, depthWrite: false, fog: false, blending: AdditiveBlending, side: BackSide,
      uniforms: { ...effectUniforms, uGlow: glowUniform },
      vertexShader: /* glsl */ `
        attribute vec4 aFrom, aAxis;
        varying vec3 vSpot, vEye, vRight, vUp, vAxis; varying float vD, vPower, vZ, vSeed;
        void main() {
          vAxis = aAxis.xyz;
          vRight = normalize(abs(vAxis.y) < .9 ? cross(vAxis, vec3(0., 1., 0.)) : cross(vAxis, vec3(1., 0., 0.)));
          vUp = cross(vRight, vAxis);
          vD = aFrom.w; vPower = aAxis.w; vSeed = float(gl_InstanceID) * 1.7;
          vec3 offset = aFrom.xyz + (vRight * position.x + vUp * position.z + vAxis * position.y) * vD;
          // Work in nozzle diameters, with x along the flame.
          vec3 e = -aFrom.xyz / vD;
          vEye = vec3(dot(e, vAxis), dot(e, vRight), dot(e, vUp));
          vSpot = vec3(position.y, position.x, position.z);
          vec4 v = vec4(mat3(viewMatrix) * offset, 1.);
          vZ = -v.z;
          gl_Position = projectionMatrix * v;
        }`,
      fragmentShader: /* glsl */ `
        varying vec3 vSpot, vEye, vRight, vUp, vAxis; varying float vD, vPower, vZ, vSeed;
        uniform float uGlow;
        ${AIR_GLSL}
        ${EFFECT_GLSL}
        void main() {
          vec3 ray = vSpot - vEye;
          float far = length(ray);
          ray /= far;
          // Enter where the line of sight first meets the tube.
          float a = dot(ray.yz, ray.yz), b = dot(vEye.yz, ray.yz), c = dot(vEye.yz, vEye.yz) - ${(WIDE * WIDE).toFixed(3)};
          float root = b * b - a * c, near = 0.;
          if (c > 0.) {
            if (root <= 0.) discard;
            near = max(0., (-b - sqrt(root)) / a);
          }
          if (abs(ray.x) > 1e-4) near = max(near, min(-vEye.x / ray.x, (${LONG}. - vEye.x) / ray.x));
          far = min(far, far * behind() / vZ);
          if (far <= near) discard;

          float burn = smoothstep(.42, 1., vPower);
          float mach = 1.12 + .5 * clamp((vPower - .35) / .65, 0., 1.);
          float cellLength = 1.306 * sqrt(mach * mach - 1.);
          float flicker = 1. + .07 * sin(uTime * 83. + vSeed) + .05 * sin(uTime * 131.);
          const int N = 26;
          float ds = (far - near) / float(N);
          float start = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(.06711056, .00583715))) + uTime * 37.);
          vec3 sum = vec3(0.);
          for (int i = 0; i < N; i++) {
            vec3 p = vEye + ray * (near + (float(i) + start) * ds);
            float x = p.x, r = length(p.yz);
            if (x < 0.) continue;
            float cell = x / cellLength, n = floor(cell), f = cell - n;
            // Turbulence eats into the edge of the jet and mixes it away downstream.
            float swirl = textureLod(uCloudMap, vec2(x * .035 - uTime * 2.6, atan(p.y, p.z) * .16 + vSeed), 0.).a - .5;
            float edge = .5 * (1. + .09 * cos(6.2832 * f)) + x * .018 + swirl * (.05 + x * .022);
            float core = max(0., 1. - x / 9.);
            float inside = smoothstep(edge * 1.15, edge * .55, r);
            float sheath = inside * smoothstep(edge * .2, edge * .85, r);
            // Oblique shocks draw cones that meet on the axis; a Mach disc sits where they cross.
            float cone = max(0., 1. - abs(f - .5) * 2.3) * edge * .74;
            float diamond = smoothstep(cone, cone * .2, r) * step(.02, cone);
            float disc = exp(-pow((f - .5) * 9., 2.)) * smoothstep(edge * .42, edge * .08, r);
            float fade = exp(-n * .34) * smoothstep(0., .25, x) * core;
            vec3 flame = vec3(1., .34, .08) * (sheath * .8 + inside * .12) * core * core + vec3(.3, .28, 1.) * inside * .3 * exp(-x * .6);
            vec3 shock = vec3(1., .62, .3) * diamond * .8 + vec3(1., .86, .7) * disc * 3.2;
            sum += flame * exp(-x * .16) + shock * fade;
          }
          vec3 color = sum * ds * burn * flicker * uGlow * 2.;
          vec3 offset = vD * (vAxis * ray.x + vRight * ray.y + vUp * ray.z) * near;
          gl_FragColor = vec4(color * airTransmittance(offset), 0.);
        }`,
    });
    this.mesh = new Mesh(g, material);
    this.mesh.frustumCulled = false;
    this.mesh.layers.set(LAYER.effects);
    this.mesh.renderOrder = 5;
  }

  update(eye: Vector3) {
    let n = 0;
    for (const rig of jetRigs) {
      if (rig.power < 0.44 || !rig.shown || n >= MAX) continue;
      const { group, model } = rig;
      if (group.position.distanceTo(eye) > 6000) continue;
      this.d.set(0, 0, 1).applyQuaternion(group.quaternion);
      for (const e of model.exhausts) {
        if (n >= MAX) break;
        // Relative to the camera, which keeps small shapes exact far from the origin.
        this.v.set(e[0], e[1], e[2]).multiplyScalar(group.scale.x).applyQuaternion(group.quaternion).add(group.position).sub(eye);
        this.from.setXYZW(n, this.v.x, this.v.y, this.v.z, model.nozzleRadius * 1.75 * group.scale.x);
        this.axis.setXYZW(n++, this.d.x, this.d.y, this.d.z, rig.power);
      }
    }
    this.mesh.geometry.instanceCount = n;
    this.mesh.visible = n > 0;
    this.from.needsUpdate = this.axis.needsUpdate = true;
  }

  dispose() {
    this.mesh.geometry.dispose();
    this.mesh.material.dispose();
  }
}
