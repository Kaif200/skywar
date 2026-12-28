import { LinearFilter, LinearMipmapLinearFilter, RepeatWrapping, type Texture, UnsignedByteType, WebGLArrayRenderTarget, type WebGLRenderer, type WebGLRenderTarget } from 'three';
import { ScreenPass } from '../render/gpu.ts';

/** Layers of the ground texture arrays. */
export const GROUND_LAYERS = { grass: 0, dry: 1, rock: 2, gravel: 3, sand: 4, snow: 5, canopy: 6 } as const;
const COUNT = 7;

const TILING = /* glsl */ `
  varying vec2 vUv;
  uniform float uLayer;
  vec2 hash2(vec2 p, float s) {
    uvec3 q = uvec3(uint(int(p.x)), uint(int(p.y)), uint(int(s * 37.))) * uvec3(1597334673u, 3812015801u, 2798796415u);
    uint n = q.x ^ q.y ^ q.z;
    return vec2(uvec2(n * 1597334673u, n * 3812015801u)) * (1. / 4294967295.);
  }
  float value(vec2 p, float f, float s) {
    p *= f;
    vec2 i = floor(p), u = p - i;
    u = u * u * (3. - 2. * u);
    #define AT(o) hash2(mod(i + o + f, f), s).x
    return mix(mix(AT(vec2(0, 0)), AT(vec2(1, 0)), u.x), mix(AT(vec2(0, 1)), AT(vec2(1, 1)), u.x), u.y);
  }
  float fbm(vec2 p, float f, float s) {
    float v = 0., a = .5;
    for (int k = 0; k < 6; k++) { v += a * value(p, f, s + float(k)); f *= 2.; a *= .5; }
    return v;
  }
  // Nearest and second nearest feature point, and a random number for the nearest.
  vec3 stones(vec2 p, float f, float s) {
    p *= f;
    vec2 i = floor(p), u = p - i;
    float a = 9., b = 9., id = 0.;
    for (int y = -1; y <= 1; y++) for (int x = -1; x <= 1; x++) {
      vec2 o = vec2(x, y), h = hash2(mod(i + o + f, f), s), d = o + h - u;
      float r = dot(d, d);
      if (r < a) { b = a; a = r; id = h.x; } else b = min(b, r);
    }
    return vec3(sqrt(a), sqrt(b), id);
  }`;

const PAINT = /* glsl */ `
  ${TILING}
  void main() {
    vec2 p = vUv;
    float h = 0.;
    vec3 c = vec3(0.);
    float n = fbm(p, 4., 1.), fine = fbm(p, 32., 9.);
    if (uLayer < .5) {
      // Grass: tufts, with darker soil showing between them.
      vec3 t = stones(p + (fbm(p, 16., 3.) - .5) * .03, 40., 2.);
      h = clamp(.75 - t.x * .55 + (fine - .5) * .7, 0., 1.);
      c = mix(vec3(.028, .032, .014), mix(vec3(.052, .078, .02), vec3(.105, .12, .038), t.z * .6 + n * .5), smoothstep(.12, .6, h));
      c = mix(c, vec3(.15, .135, .06), smoothstep(.62, .8, n + (t.z - .5) * .3) * .45);
    } else if (uLayer < 1.5) {
      // Dry grass and bare earth.
      vec3 t = stones(p + (n - .5) * .05, 26., 4.);
      h = clamp(.7 - t.x * .5 + (fine - .5) * .8, 0., 1.);
      c = mix(vec3(.115, .082, .048), mix(vec3(.2, .155, .078), vec3(.27, .22, .125), t.z), smoothstep(.2, .75, h));
      c *= .8 + .45 * n;
    } else if (uLayer < 2.5) {
      // Rock: slabs split by cracks.
      vec2 q = p + (vec2(fbm(p, 6., 5.), fbm(p, 6., 6.)) - .5) * .16;
      vec3 big = stones(q, 5., 7.), small = stones(q + .3, 17., 8.);
      float crack = smoothstep(.0, .1, big.y - big.x), split = smoothstep(.0, .16, small.y - small.x);
      h = clamp((.32 + .4 * big.z + .26 * fbm(q, 8., 11.)) * mix(.45, 1., crack) * mix(.74, 1., split) + (fine - .5) * .28, 0., 1.);
      c = mix(vec3(.1, .098, .092), vec3(.235, .222, .2), h) * (.82 + .34 * big.z) * mix(.62, 1., crack) * mix(.84, 1., split);
      c = mix(c, vec3(.2, .165, .11), smoothstep(.55, .78, fbm(p, 9., 21.)) * .4);
    } else if (uLayer < 3.5) {
      // Gravel and scree: loose stones of two sizes.
      vec3 a = stones(p, 22., 12.), b = stones(p + .37, 54., 13.);
      float sa = smoothstep(.62, .1, a.x) * step(.35, a.z), sb = smoothstep(.6, .15, b.x);
      h = clamp(max(sa * (.6 + .4 * a.z), sb * .5) + fine * .12, 0., 1.);
      c = mix(vec3(.105, .095, .08), mix(vec3(.2, .188, .168), vec3(.31, .29, .26), sa > sb * .5 ? a.z : b.z), smoothstep(.08, .4, h));
    } else if (uLayer < 4.5) {
      // Sand: wind ripples that bend and join.
      float warp = fbm(p, 5., 14.) * 7.;
      float ripple = .5 + .5 * sin((p.y * 26. + warp) * 6.28318);
      h = clamp(ripple * .55 * smoothstep(.25, .6, fbm(p, 4., 15.)) + .25 * n + fine * .22, 0., 1.);
      c = mix(vec3(.3, .222, .138), vec3(.43, .335, .215), h * .7 + fine * .35);
    } else if (uLayer < 5.5) {
      // Snow: soft drifts with a light crust.
      h = clamp(fbm(p, 5., 16.) * .8 + fbm(p, 20., 17.) * .25, 0., 1.);
      c = mix(vec3(.7, .765, .85), vec3(.89, .915, .94), h);
    } else {
      // Tree canopy from above: round crowns with shadow between them.
      vec3 a = stones(p + (n - .5) * .02, 15., 18.), b = stones(p + .41, 27., 19.);
      float crown = max(smoothstep(.72, .0, a.x) * (.7 + .3 * a.z), smoothstep(.7, .0, b.x) * .62 * (.6 + .4 * b.z));
      h = clamp(crown + (fine - .5) * .22, 0., 1.);
      c = mix(vec3(.006, .011, .005), mix(vec3(.022, .047, .014), vec3(.056, .078, .02), a.z), smoothstep(.1, .8, h));
    }
    gl_FragColor = vec4(sqrt(c), h);
  }`;

/** Slope, roughness and crevice shading, worked out from the heights painted above. */
const RELIEF = /* glsl */ `
  varying vec2 vUv;
  uniform float uLayer, uSize;
  uniform highp sampler2DArray uPaint;
  float at(vec2 o) { return texture(uPaint, vec3(vUv + o / uSize, uLayer)).a; }
  void main() {
    float depth = uLayer < .5 ? 1.5 : uLayer < 1.5 ? 1.7 : uLayer < 2.5 ? 5.5 : uLayer < 3.5 ? 3.4 : uLayer < 4.5 ? 2. : uLayer < 5.5 ? 2.2 : 5.;
    float s = uSize / 512.;
    vec2 g = vec2(at(vec2(-s, 0.)) - at(vec2(s, 0.)), at(vec2(0., -s)) - at(vec2(0., s))) * depth;
    float h = at(vec2(0.)), wide = 0.;
    for (int k = 0; k < 8; k++) { float a = float(k) * .785398; wide += at(vec2(cos(a), sin(a)) * 7. * s); }
    float hollow = clamp(1. - (wide / 8. - h) * 1.6, .25, 1.);
    float rough = uLayer < .5 ? .92 : uLayer < 1.5 ? .95 : uLayer < 2.5 ? .8 : uLayer < 3.5 ? .88 : uLayer < 4.5 ? .93 : uLayer < 5.5 ? .62 : .88;
    vec3 n = normalize(vec3(g, 1.));
    gl_FragColor = vec4(n.xy * .5 + .5, rough, hollow);
  }`;

export interface GroundMaterials {
  /** Square root of the colour, and height for blending. */
  paint: Texture;
  /** Normal, roughness and occlusion. */
  relief: Texture;
}

let made: GroundMaterials | null = null;

/** Paints the ground textures on the graphics card, so none have to be downloaded. */
export function groundMaterials(renderer: WebGLRenderer, size: number): GroundMaterials {
  if (made) return made;
  const target = () => {
    const t = new WebGLArrayRenderTarget(size, size, COUNT, { depthBuffer: false, type: UnsignedByteType });
    Object.assign(t.texture, { wrapS: RepeatWrapping, wrapT: RepeatWrapping, minFilter: LinearMipmapLinearFilter, magFilter: LinearFilter, generateMipmaps: true, anisotropy: 8 });
    return t;
  };
  const paint = target();
  const relief = target();
  const a = new ScreenPass(PAINT, { uLayer: { value: 0 } });
  const b = new ScreenPass(RELIEF, { uLayer: { value: 0 }, uSize: { value: size }, uPaint: { value: paint.texture } });
  for (const [pass, to] of [[a, paint], [b, relief]] as const)
    for (let k = 0; k < COUNT; k++) {
      to.texture.generateMipmaps = k === COUNT - 1;
      pass.uniforms.uLayer.value = k;
      pass.render(renderer, to as unknown as WebGLRenderTarget, k);
    }
  a.dispose();
  b.dispose();
  made = { paint: paint.texture, relief: relief.texture };
  return made;
}
