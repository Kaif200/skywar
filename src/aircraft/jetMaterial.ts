import { Color, MeshStandardMaterial, Vector3, Vector4 } from 'three';
import { glowUniform } from '../combat/particles.ts';
import { extendMaterial } from '../render/worldShading.ts';
import type { AircraftSpec, Livery } from './specs.ts';

/** Values one jet's paint reacts to, updated by its rig. */
export interface JetUniforms {
  uPower: { value: number };
  uStrobe: { value: number };
  uNav: { value: number };
}

const VERTEX_PARS = /* glsl */ `
  attribute vec3 finish;
  varying vec3 vBind, vBindNormal, vFinish;`;

const FRAGMENT_PARS = /* glsl */ `
  varying vec3 vBind, vBindNormal, vFinish;
  uniform vec4 uNozzle;   // sideways offset, start and end of the nozzle, radius
  uniform vec3 uMark;     // sideways offset, z and radius of the wing insignia
  uniform vec3 uAccent;
  uniform float uPower, uStrobe, uNav, uGlow;
  float hash1(vec2 p) { p = fract(p * vec2(123.34, 456.21)); p += dot(p, p + 45.32); return fract(p.x * p.y); }
  float grain(vec2 p) {
    vec2 i = floor(p), f = fract(p);
    f = f * f * (3. - 2. * f);
    return mix(mix(hash1(i), hash1(i + vec2(1, 0)), f.x), mix(hash1(i + vec2(0, 1)), hash1(i + vec2(1, 1)), f.x), f.y);
  }
  // Which uneven cell x falls in, and how far it is from the nearest boundary.
  vec2 uneven(float x, float seed) {
    float i = floor(x + .5), b = i + .5 * (hash1(vec2(i, seed)) - .5);
    return vec2(x < b ? i - 1. : i, abs(x - b));
  }`;

/** Panel seams, rivets, oil streaks and countershading, worked out in the jet's rest pose. */
const SURFACE = /* glsl */ `
  float isPaint = step(vFinish.z, .5), isMetal = step(abs(vFinish.z - 1.), .5), isLight = step(2.5, vFinish.z);
  float rough = vFinish.y, metal = vFinish.x;
  float panelTone = .5;
  {
    vec3 bn = normalize(vBindNormal);
    vec2 q = abs(bn.y) > abs(bn.x) ? vBind.xz : vBind.yz + 40.;
    float pixel = max(length(fwidth(vBind)), 1e-4);
    vec2 row = uneven(q.y / 1.25, 1.);
    vec2 col = uneven(q.x / .82 + hash1(vec2(row.x, 7.)) * 5., row.x);
    float seam = min(row.y * 1.25, col.y * .82);
    // A seam thinner than a pixel fades instead of flickering.
    float line = (1. - smoothstep(.005, .005 + pixel, seam)) * clamp(.013 / pixel, 0., 1.);
    float rivets = 0.;
    if (pixel < .012) {
      vec2 r = vec2(abs(seam - .034), (abs(fract((row.y * 1.25 < col.y * .82 ? q.x : q.y) / .075) - .5)) * .075);
      rivets = (1. - smoothstep(.004, .004 + pixel, length(r))) * smoothstep(.012, .004, pixel);
    }
    panelTone = hash1(vec2(row.x * 1.7, col.x * 3.1));
    float grime = grain(vec2(q.x * 7., q.y * .55)) * .55 + grain(vec2(q.x * 23., q.y * 1.9)) * .45;
    float stain = grain(vBind.xz * .9 + vBind.y) * .6 + grain(vBind.xz * 3.7) * .4;
    if (isPaint > .5) {
      // Lighter underneath, like most military jets.
      diffuseColor.rgb = mix(diffuseColor.rgb, mix(diffuseColor.rgb, vec3(dot(diffuseColor.rgb, vec3(.333))) * 1.25 + .06, .55), smoothstep(.2, -.55, bn.y));
      // Insignia on the upper left and lower right wing.
      float m = length(vec2(abs(vBind.x) - uMark.x, vBind.z - uMark.y)) / uMark.z;
      float shown = smoothstep(.72, .86, vBind.x < 0. ? bn.y : -bn.y);
      float aa = pixel / uMark.z;
      vec3 badge = mix(uAccent, vec3(.86), smoothstep(.36 - aa, .36 + aa, m));
      badge = mix(badge, vec3(.035, .05, .075), smoothstep(.68 - aa, .68 + aa, m));
      diffuseColor.rgb = mix(diffuseColor.rgb, badge, shown * (1. - smoothstep(1. - aa, 1. + aa, m)) * .92);
      diffuseColor.rgb *= .93 + .12 * panelTone;
      diffuseColor.rgb *= mix(1., .7, smoothstep(.5, .92, grime) * .6) * mix(1., .84, smoothstep(.45, .85, stain));
      rough = clamp(rough + (stain - .5) * .26 + (panelTone - .5) * .1, .2, .9);
    }
    float cuts = step(vFinish.z, 1.5);
    diffuseColor.rgb *= 1. - cuts * (.62 * line + .3 * rivets);
    rough = mix(rough, .8, line * cuts);
    if (isMetal > .5) {
      // Heat blues and browns the metal towards the back of the nozzle.
      float back = smoothstep(uNozzle.y - .3, uNozzle.z, vBind.z);
      diffuseColor.rgb *= mix(vec3(1.), mix(vec3(1.02, .8, .58), vec3(.55, .62, .85), grain(vBind.xy * 5.) * .6 + back * .4), back);
      rough = clamp(rough + (grime - .5) * .3, .15, .8);
    }
  }`;

const GLOW = /* glsl */ `
  {
    vec3 bn = normalize(vBindNormal);
    vec2 r = vec2(abs(vBind.x) - uNozzle.x, vBind.y);
    float reach = length(r) / uNozzle.w;
    float inner = isMetal * max(step(reach, .905), smoothstep(-.1, -.6, dot(r / max(length(r), 1e-3), bn.xy * vec2(sign(vBind.x + 1e-4), 1.)))) * smoothstep(uNozzle.y - .7, uNozzle.y, vBind.z);
    vec3 heat = mix(vec3(1., .13, .02), vec3(1., .52, .2), uPower);
    totalEmissiveRadiance += inner * heat * (uPower * uPower * uPower * 1.5 * uGlow + .1 * uPower);
    // The burning plume lights up the tail around it.
    vec3 flame = vec3(uNozzle.x * sign(vBind.x + 1e-4), 0., uNozzle.z + 1.6) - vBind;
    float away = dot(flame, flame);
    totalEmissiveRadiance += diffuseColor.rgb * vec3(1., .42, .16) * smoothstep(.45, 1., uPower) * 2.4 * uGlow * max(0., dot(bn, flame) / sqrt(away) * .8 + .2) / (1. + away) * (1. - isMetal);
    // Red, green and white position lights. The white ones on the fins flash.
    float white = step(.9, min(diffuseColor.r, min(diffuseColor.g, diffuseColor.b)));
    totalEmissiveRadiance += isLight * diffuseColor.rgb * mix(uNav, uStrobe, white);
  }`;

export function createJetMaterial(spec: AircraftSpec, livery: Livery, nozzleX: number, nozzleRadius: number) {
  const { length: L, span, sweep, rootChord } = spec.shape;
  const uniforms = {
    uPower: { value: 0 },
    uStrobe: { value: 0 },
    uNav: { value: 6 },
    uGlow: glowUniform,
    uAccent: { value: new Color(livery.accent) },
    uNozzle: { value: new Vector4(nozzleX, L * 0.41, L * 0.475, nozzleRadius) },
    uMark: { value: new Vector3(span * 0.31, L * -0.06 + sweep * 0.55 + rootChord * 0.32, Math.min(0.62, span * 0.055)) },
  };
  const material = new MeshStandardMaterial({ vertexColors: true, metalness: 1, roughness: 1 });
  extendMaterial(material, 'jet', uniforms, (s) => {
    s.vertexShader = s.vertexShader
      .replace('#include <common>', `#include <common>\n${VERTEX_PARS}`)
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvBind = position; vBindNormal = normal; vFinish = finish;');
    s.fragmentShader = s.fragmentShader
      .replace('#include <common>', `#include <common>\n${FRAGMENT_PARS}`)
      .replace('#include <color_fragment>', `#include <color_fragment>\n${SURFACE}`)
      .replace('#include <roughnessmap_fragment>', 'float roughnessFactor = mix(rough, rough * .55, uWet);')
      .replace('#include <metalnessmap_fragment>', 'float metalnessFactor = metal;')
      // Panels are never perfectly flush, so each one catches the sky a little differently.
      .replace('#include <normal_fragment_maps>', '#include <normal_fragment_maps>\nnormal = normalize(normal + (vec3(panelTone, fract(panelTone * 7.3), fract(panelTone * 13.7)) - .5) * .022 * step(vFinish.z, 1.5));')
      .replace('#include <emissivemap_fragment>', GLOW);
  });
  return { material, uniforms: uniforms as JetUniforms };
}

/** Tinted glass that turns into a mirror at glancing angles. */
export function createCanopyMaterial() {
  const material = new MeshStandardMaterial({ color: '#14191c', metalness: 0, roughness: 0.05, transparent: true, opacity: 0.42, envMapIntensity: 1.5 });
  extendMaterial(material, 'canopy', {}, (s) => {
    s.fragmentShader = s.fragmentShader.replace(
      '#include <opaque_fragment>',
      `float facing = saturate(dot(normal, normalize(vViewPosition)));
       diffuseColor.a = mix(diffuseColor.a, .97, pow(1. - facing, 4.));
       #include <opaque_fragment>
       gl_FragColor.rgb = gl_FragColor.rgb / max(diffuseColor.a, .2) * mix(diffuseColor.a, 1., .55);`,
    );
  });
  return material;
}
