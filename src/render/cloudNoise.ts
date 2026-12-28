import { LinearFilter, LinearMipmapLinearFilter, RepeatWrapping, type Texture, UnsignedByteType, WebGL3DRenderTarget, type WebGLRenderer, type WebGLRenderTarget } from 'three';
import { createTarget, ScreenPass } from './gpu.ts';

const NOISE = /* glsl */ `
  varying vec2 vUv;
  vec3 hash3(vec3 p) {
    uvec3 q = uvec3(ivec3(p)) * uvec3(1597334673u, 3812015801u, 2798796415u);
    q = (q.x ^ q.y ^ q.z) * uvec3(1597334673u, 3812015801u, 2798796415u);
    return vec3(q) * (1. / 4294967295.);
  }
  // Both kinds repeat every "freq" cells, so the results tile.
  float cells(vec3 x, float freq) {
    x *= freq;
    vec3 i = floor(x), f = x - i;
    float m = 4.;
    for (int a = -1; a <= 1; a++) for (int b = -1; b <= 1; b++) for (int c = -1; c <= 1; c++) {
      vec3 o = vec3(a, b, c), d = o + hash3(mod(i + o + freq, freq)) - f;
      m = min(m, dot(d, d));
    }
    return 1. - min(1., sqrt(m));
  }
  float gradients(vec3 x, float freq) {
    x *= freq;
    vec3 i = floor(x), f = x - i, u = f * f * f * (f * (f * 6. - 15.) + 10.);
    float v[8];
    for (int k = 0; k < 8; k++) {
      vec3 o = vec3(k & 1, (k >> 1) & 1, (k >> 2) & 1);
      v[k] = dot(hash3(mod(i + o + freq, freq)) * 2. - 1., f - o);
    }
    return mix(mix(mix(v[0], v[1], u.x), mix(v[2], v[3], u.x), u.y), mix(mix(v[4], v[5], u.x), mix(v[6], v[7], u.x), u.y), u.z);
  }
  float billows(vec3 p, float f) { return cells(p, f) * .625 + cells(p, f * 2.) * .25 + cells(p, f * 4.) * .125; }
  float drift(vec3 p, float f) {
    float s = 0., a = .5;
    for (int k = 0; k < 5; k++) { s += a * gradients(p, f); f *= 2.; a *= .5; }
    return s * 1.1 + .5;
  }
  float remap(float v, float a, float b) { return clamp((v - a) / (b - a), 0., 1.); }`;

export interface CloudNoise {
  shape: Texture;
  map: Texture;
  dispose: () => void;
}

/** Tiling noise for clouds: a volume of billows, and a map of where the clouds stand. */
export function createCloudNoise(renderer: WebGLRenderer, size: number): CloudNoise {
  const shape = new WebGL3DRenderTarget(size, size, size, { depthBuffer: false, type: UnsignedByteType });
  Object.assign(shape.texture, { wrapS: RepeatWrapping, wrapT: RepeatWrapping, wrapR: RepeatWrapping, minFilter: LinearMipmapLinearFilter, magFilter: LinearFilter, generateMipmaps: false });
  const slice = new ScreenPass(
    `${NOISE}
     uniform float uSlice;
     void main() {
       vec3 p = vec3(vUv, uSlice);
       float wisps = drift(p, 4.), puffs = billows(p, 4.);
       // Smooth noise pushed up into round cauliflower shapes.
       float body = remap(wisps * .75 + .3, 1. - puffs, 1.);
       gl_FragColor = vec4(mix(puffs, body, .55), billows(p, 9.), billows(p, 18.), 1.);
     }`,
    { uSlice: { value: 0 } },
  );
  for (let k = 0; k < size; k++) {
    // Smaller sizes are only needed once every slice is there.
    shape.texture.generateMipmaps = k === size - 1;
    slice.uniforms.uSlice.value = (k + 0.5) / size;
    slice.render(renderer, shape as unknown as WebGLRenderTarget, k);
  }
  slice.dispose();

  const map = createTarget(1024, 1024, { type: UnsignedByteType, wrapS: RepeatWrapping, wrapT: RepeatWrapping, generateMipmaps: true, minFilter: LinearMipmapLinearFilter });
  const plan = new ScreenPass(
    `${NOISE}
     void main() {
       vec3 p = vec3(vUv, .37);
       float weather = drift(p, 3.), groups = billows(p + vec3(0., 0., .2), 7.);
       float amount = remap(weather * .62 + groups * .5, .22, .92);
       float tall = remap(drift(p + vec3(0., 0., .5), 5.) + groups * .3, .4, .95);
       // High thin streaks, combed out by the wind.
       float ice = drift(vec3(vUv.x, vUv.y + gradients(p, 4.) * .06, .7), 6.) * .6 + drift(vec3(vUv.x, vUv.y * 1., .1) * vec3(1., 1., 1.), 24.) * .4;
       gl_FragColor = vec4(amount, tall, remap(ice, .46, .72), drift(p, 32.));
     }`,
    {},
  );
  plan.render(renderer, map);
  plan.dispose();
  return {
    shape: shape.texture,
    map: map.texture,
    dispose: () => {
      shape.dispose();
      map.dispose();
    },
  };
}
