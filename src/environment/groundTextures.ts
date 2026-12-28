import {
  ClampToEdgeWrapping, DataTexture, FloatType, HalfFloatType, LinearFilter, LinearMipmapLinearFilter, RedFormat, RGBAFormat, UnsignedByteType, type WebGLRenderer,
} from 'three';
import { createTarget, ScreenPass } from '../render/gpu.ts';
import { FAR, MAPS, NEAR, world } from './world.ts';

/** Heights as a 32-bit texture with every smaller size averaged from the one above. */
function heightTexture(data: Float32Array, res: number) {
  const mipmaps = [{ data, width: res, height: res }];
  for (let n = res; n > 1; n >>= 1) {
    const from = mipmaps[mipmaps.length - 1].data;
    const m = n >> 1;
    const to = new Float32Array(m * m);
    for (let j = 0; j < m; j++)
      for (let i = 0; i < m; i++) {
        const a = j * 2 * n + i * 2;
        to[j * m + i] = (from[a] + from[a + 1] + from[a + n] + from[a + n + 1]) / 4;
      }
    mipmaps.push({ data: to, width: m, height: m });
  }
  const t = new DataTexture(data, res, res, RedFormat, FloatType);
  t.mipmaps = mipmaps as unknown as typeof t.mipmaps;
  t.minFilter = LinearMipmapLinearFilter;
  t.magFilter = LinearFilter;
  t.wrapS = t.wrapT = ClampToEdgeWrapping;
  t.needsUpdate = true;
  return t;
}

/** Ground height by world position, on exactly the surface `terrainHeight` uses for collisions. */
export const HEIGHT_GLSL = /* glsl */ `
  uniform highp sampler2D uNear, uFar;
  // Cubic B-spline from four bilinear reads.
  float spline(highp sampler2D map, vec2 uv, float size, float lod) {
    vec2 st = uv * size - .5, i = floor(st), f = st - i;
    vec2 f2 = f * f, f3 = f2 * f;
    vec2 w0 = (1. - f) * (1. - f) * (1. - f) / 6., w1 = (4. - 6. * f2 + 3. * f3) / 6., w3 = f3 / 6., w2 = 1. - w0 - w1 - w3;
    vec2 g0 = w0 + w1, g1 = w2 + w3;
    vec2 a = (i - .5 + w1 / g0) / size, b = (i + 1.5 + w3 / g1) / size;
    return g0.y * (g0.x * textureLod(map, a, lod).r + g1.x * textureLod(map, vec2(b.x, a.y), lod).r)
         + g1.y * (g0.x * textureLod(map, vec2(a.x, b.y), lod).r + g1.x * textureLod(map, b, lod).r);
  }
  bool inNear(vec2 p) { return max(abs(p.x), abs(p.y)) < ${NEAR.size / 2}.; }
  /** lod 0 reads every sample, each step above it averages twice as many. */
  float groundHeight(vec2 p, float lod) {
    lod = max(0., floor(lod + .01));
    if (inNear(p)) return spline(uNear, p / ${NEAR.size}. + .5, ${NEAR.res}. / exp2(lod), lod);
    lod = max(0., lod - 4.);
    return spline(uFar, p / ${FAR.size}. + .5, ${FAR.res}. / exp2(lod), lod);
  }`;

export interface GroundTextures {
  uniforms: {
    uNear: { value: DataTexture };
    uFar: { value: DataTexture };
    uNearNormal: { value: unknown };
    uFarNormal: { value: unknown };
    uGroundMaps: { value: DataTexture };
  };
}

let made: GroundTextures | null = null;

/** Uploads the terrain once and derives its normals on the graphics card. */
export function groundTextures(renderer: WebGLRenderer): GroundTextures {
  if (made) return made;
  const w = world();
  const near = heightTexture(w.near, NEAR.res);
  const far = heightTexture(w.far, FAR.res);
  const maps = new DataTexture(w.maps, MAPS.res, MAPS.res, RGBAFormat, UnsignedByteType);
  maps.generateMipmaps = true;
  maps.minFilter = LinearMipmapLinearFilter;
  maps.magFilter = LinearFilter;
  maps.anisotropy = 4;
  maps.needsUpdate = true;

  const pass = new ScreenPass(
    `varying vec2 vUv; uniform float uSize, uStep; ${HEIGHT_GLSL}
     void main() {
       vec2 p = (vUv - .5) * uSize, e = vec2(uStep, 0.);
       float lod = uSize > ${NEAR.size}. ? 4. : 0.;
       // Stay on one side of the seam between the two maps.
       vec2 m = clamp(p, -${NEAR.size / 2}. + uStep * 1.01, ${NEAR.size / 2}. - uStep * 1.01);
       if (uSize <= ${NEAR.size}.) p = m;
       float x = groundHeight(p + e.xy, lod) - groundHeight(p - e.xy, lod), z = groundHeight(p + e.yx, lod) - groundHeight(p - e.yx, lod);
       float around = groundHeight(p + e.xy * 4., lod) + groundHeight(p - e.xy * 4., lod) + groundHeight(p + e.yx * 4., lod) + groundHeight(p - e.yx * 4., lod);
       vec3 n = normalize(vec3(-x, 2. * uStep, -z));
       // Alpha keeps the curvature: positive in hollows, negative on ridges.
       gl_FragColor = vec4(n, (around * .25 - groundHeight(p, lod)) / uStep);
     }`,
    { uNear: { value: near }, uFar: { value: far }, uSize: { value: 0 }, uStep: { value: 0 } },
  );
  const normals = (size: number, res: number, step: number) => {
    const target = createTarget(res, res, { type: HalfFloatType, generateMipmaps: true, minFilter: LinearMipmapLinearFilter, anisotropy: 8 });
    pass.uniforms.uSize.value = size;
    pass.uniforms.uStep.value = step;
    pass.render(renderer, target);
    return target.texture;
  };
  made = {
    uniforms: {
      uNear: { value: near },
      uFar: { value: far },
      uNearNormal: { value: normals(NEAR.size, NEAR.res, NEAR.size / NEAR.res / 2) },
      uFarNormal: { value: normals(FAR.size, FAR.res, FAR.size / FAR.res / 2) },
      uGroundMaps: { value: maps },
    },
  };
  pass.dispose();
  return made;
}
