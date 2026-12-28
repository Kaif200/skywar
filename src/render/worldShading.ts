/**
 * Haze and shadow for the whole world, patched into three.js so that every
 * material gets the same air and the same sun:
 *
 *  - Fog becomes aerial perspective. Light crossing the air loses colour by
 *    Rayleigh and Mie extinction and picks up the colour of the sky behind it.
 *  - The sun is hidden by mountains (a height field of where shadow begins), by
 *    the city (a finer one) and by clouds. The shadow map covers only the jets.
 */
import { Color, DataTexture, FogExp2, type IUniform, Material, ShaderChunk, type Texture, Vector2, Vector3, type WebGLProgramParametersWithUniforms } from 'three';
import { daylight } from '../environment/daylight.ts';
import { CITY } from '../environment/layout.ts';
import { SKY_LOOKUP } from './atmosphere.ts';

/** Width of the area in which mountains cast shadows, and of the finer one round the city. */
export const FIELD_SIZE = 52000;
export const CITY_FIELD_SIZE = 2900;
/** Clouds live between these heights. Their map repeats every CLOUD_SPAN metres. */
export const CLOUD_BASE = 1500;
export const CLOUD_TOP = 3100;
export const CLOUD_SPAN = 24000;

const blank = new DataTexture(new Uint8Array(4), 1, 1);
blank.needsUpdate = true;

/** One set of uniforms, shared by reference between all programs. */
export const worldUniforms = {
  uSkyView: { value: blank as Texture },
  /** Extinction per metre at sea level. */
  uAirR: { value: new Vector3(5.802e-6, 13.558e-6, 33.1e-6) },
  uAirM: { value: 4.44e-6 },
  uShadowField: { value: blank as Texture },
  uCityField: { value: blank as Texture },
  uCloudMap: { value: blank as Texture },
  uCloudDrift: { value: new Vector2() },
  uCloudCover: { value: 0.4 },
  uLightDir: { value: daylight.lightDir },
  uLight: { value: daylight.light },
  uAmbient: { value: daylight.ambient },
  uFlash: { value: 0 },
  uNight: { value: 0 },
  uWet: { value: 0 },
  uTime: { value: 0 },
} satisfies Record<string, IUniform>;

/** Functions for anything that wants to sit in the same air. Needs no varyings. */
export const AIR_GLSL = /* glsl */ `
  uniform vec3 uAirR, uLightDir, uLight, uAmbient;
  uniform float uAirM, uCloudCover, uNight, uWet, uTime, uFlash;
  uniform vec2 uCloudDrift;
  uniform sampler2D uShadowField, uCityField, uCloudMap;
  ${SKY_LOOKUP}
  // Mean density between two heights of air that thins out exponentially.
  float meanAir(float a, float b, float scale) {
    float x = (b - a) / scale, e = exp(-a / scale);
    return abs(x) < .002 ? e : e * (1. - exp(-x)) / x;
  }
  vec3 airTransmittance(vec3 offset) {
    // The mirrored camera of a reflection is as far below the water as the real one is above.
    float a = abs(cameraPosition.y), b = abs(cameraPosition.y + offset.y);
    return exp(-length(offset) * (uAirR * meanAir(a, b, 8000.) + uAirM * meanAir(a, b, 1200.)));
  }
  /** Colour of an endless depth of air in a direction. */
  vec3 airLight(vec3 dir) {
    return skyRadiance(normalize(vec3(dir.x, clamp(abs(dir.y) * .35, .012, .3), dir.z)));
  }
  vec3 throughAir(vec3 color, vec3 offset) {
    vec3 t = airTransmittance(offset);
    return color * t + airLight(normalize(offset)) * (1. - t);
  }

  float cloudAmount(vec2 p, float lod) {
    float m = textureLod(uCloudMap, (p + uCloudDrift) / ${CLOUD_SPAN}., lod).r;
    return smoothstep(1. - uCloudCover, 1.28 - uCloudCover, m);
  }
  /** Flat stand-ins for the clouds, where the marched ones are not available. */
  vec3 paintedClouds(vec3 color, vec3 d) {
    if (d.y < .015) return color;
    vec2 p = cameraPosition.xz + d.xz / d.y * max(300., ${CLOUD_BASE + 300}. - abs(cameraPosition.y));
    float k = cloudAmount(p, 0.) * smoothstep(.015, .14, d.y), edge = cloudAmount(p + uLightDir.xz * 420., 1.);
    return mix(color, uLight * mix(.26, .07, edge) + uAmbient * .9, k * .85);
  }
  float shadeFrom(sampler2D field, vec2 uv, float y, float soft) {
    vec2 s = texture2D(field, uv).rg;
    float w = soft + s.g * .0046;
    return smoothstep(-w, w * .5, y - s.r);
  }
  /** 1 where the sun or moon reaches a point past mountains and buildings. */
  float groundLight(vec3 p) {
    vec2 uv = p.xz / ${FIELD_SIZE}. + .5, e = abs(uv - .5);
    float lit = max(e.x, e.y) < .498 ? shadeFrom(uShadowField, uv, p.y, 5.) : 1.;
    vec2 c = (p.xz - vec2(${CITY.x}., ${CITY.z}.)) / ${CITY_FIELD_SIZE}. + .5, k = abs(c - .5);
    if (max(k.x, k.y) < .498) lit = min(lit, shadeFrom(uCityField, c, p.y, .7));
    return lit;
  }
  float cloudLight(vec3 p) {
    float up = ${CLOUD_BASE + 350}. - p.y;
    if (up < 0.) return 1.;
    vec2 q = p.xz + uLightDir.xz * up / max(uLightDir.y, .16);
    return 1. - .84 * cloudAmount(q, 1.5);
  }
  float sunVisibility(vec3 p) { return groundLight(p) * cloudLight(p); }`;

export const AERIAL_VERTEX = 'vAerial = mvPosition.xyz * mat3(viewMatrix);';

export function attachWorld(shader: { uniforms: Record<string, IUniform> }) {
  Object.assign(shader.uniforms, worldUniforms);
}

/** Changes a built-in material's shaders. Materials with the same key share a program. */
export function extendMaterial<T extends Material>(
  material: T, key: string, uniforms: Record<string, IUniform>, patch: (shader: WebGLProgramParametersWithUniforms) => void,
) {
  material.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, worldUniforms, uniforms);
    patch(shader);
  };
  material.customProgramCacheKey = () => key;
  return material;
}

/** Any fog at all switches on the USE_FOG code paths, which now mean "air". */
export const airSwitch = new FogExp2(new Color(0, 0, 0), 0);

let installed = false;
export function installWorldShading() {
  if (installed) return;
  installed = true;
  ShaderChunk.fog_pars_vertex = '#ifdef USE_FOG\n varying vec3 vAerial;\n#endif';
  ShaderChunk.fog_vertex = `#ifdef USE_FOG\n ${AERIAL_VERTEX}\n#endif`;
  ShaderChunk.fog_pars_fragment = `#ifdef USE_FOG\n varying vec3 vAerial;\n ${AIR_GLSL}\n#endif`;
  ShaderChunk.fog_fragment = '#ifdef USE_FOG\n gl_FragColor.rgb = throughAir(gl_FragColor.rgb, vAerial);\n#endif';
  const at = 'getDirectionalLightInfo( directionalLight, directLight );';
  if (!ShaderChunk.lights_fragment_begin.includes(at)) throw new Error('three.js changed its light loop');
  ShaderChunk.lights_fragment_begin = ShaderChunk.lights_fragment_begin.replace(
    at,
    // Start just off the surface, so that walls do not shade themselves.
    `${at}
    #ifdef USE_FOG
      directLight.color *= sunVisibility( cameraPosition + vAerial + geometryNormal * mat3( viewMatrix ) * 2.4 );
    #endif`,
  );
  Material.prototype.onBeforeCompile = attachWorld;
}
