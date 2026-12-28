import { useFrame, useThree } from '@react-three/fiber';
import { useEffect, useMemo } from 'react';
import { BufferAttribute, BufferGeometry, Mesh, type PerspectiveCamera, ShaderMaterial, Vector4 } from 'three';
import { runtime } from '../game/runtime.ts';
import { useGame } from '../game/store.ts';
import { LAYER, mirrorUniforms } from '../render/reflections.ts';
import { AIR_GLSL } from '../render/worldShading.ts';
import { clamp } from '../utils/math.ts';
import { FLAT_RANGE } from './clipmap.ts';
import { daylight } from './daylight.ts';
import { groundTextures, HEIGHT_GLSL } from './groundTextures.ts';
import { CARRIER } from './layout.ts';
import { seaSlope, TILES, WaveTiles } from './waves.ts';

const REACH = 150000;

/** Rings round the camera, close together nearby and far apart at the horizon. */
function rings(around: number, out: number) {
  const g = new BufferGeometry();
  const p = new Float32Array((around + 1) * (out + 1) * 3);
  const index: number[] = [];
  let k = 0;
  for (let j = 0; j <= out; j++)
    for (let i = 0; i <= around; i++) {
      const a = (i / around) * Math.PI * 2;
      p[k++] = Math.cos(a);
      p[k++] = j / out;
      p[k++] = Math.sin(a);
      if (j === out || i === around) continue;
      const q = j * (around + 1) + i;
      index.push(q, q + 1, q + around + 1, q + 1, q + around + 2, q + around + 1);
    }
  g.setAttribute('position', new BufferAttribute(p, 3));
  g.setIndex(index);
  return g;
}

const WAVES = /* glsl */ `
  uniform sampler2D uSwell, uRipples;
  uniform float uFirst, uGrowth, uAround;
  vec2 swellAt(vec2 p) { return p / ${TILES[0]}.; }
  vec2 ripplesAt(vec2 p) { return mat2(.921, .389, -.389, .921) * p / ${TILES[1]}; }`;

const VERTEX = /* glsl */ `
  ${HEIGHT_GLSL}
  ${WAVES}
  varying vec3 vSpot;
  varying float vHeight;
  void main() {
    float r = uFirst * (exp(position.y * uGrowth) - 1.);
    vec2 p = cameraPosition.xz + position.xz * r;
    // Leave out waves that are shorter than two steps of the mesh.
    float gap = max(r * 6.2831853 / uAround, r * uGrowth * .0045);
    float lod = log2(max(gap * 256. / ${TILES[0]}., .5));
    float h = textureLod(uSwell, swellAt(p), lod).z * smoothstep(7., 4., lod);
    if (lod < 2. && inNear(p)) h *= smoothstep(.5, -7., textureLod(uNear, p / 26000. + .5, 0.).r);
    vHeight = h;
    float beyond = max(0., r - ${FLAT_RANGE}.);
    vec3 spot = vec3(p.x, h - beyond * beyond / 1.272e7, p.y);
    vSpot = vec3(p.x, h, p.y);
    gl_Position = projectionMatrix * vec4(mat3(viewMatrix) * (spot - cameraPosition), 1.);
  }`;

const FRAGMENT = /* glsl */ `
  varying vec3 vSpot;
  varying float vHeight;
  ${HEIGHT_GLSL}
  ${WAVES}
  ${AIR_GLSL}
  uniform sampler2D uMirror;
  uniform mat4 uMirrorMatrix;
  uniform vec4 uMirrorPlane, uShip;
  uniform float uSlope;

  float foamNoise(vec2 p) {
    float a = textureLod(uCloudMap, p / 340., 0.).a, b = texture2D(uCloudMap, p / 61. + a * .08).r, c = texture2D(uCloudMap, p.yx / 23. + .3).g;
    return a * .3 + b * .4 + c * .3;
  }

  void main() {
    vec3 offset = vSpot - cameraPosition;
    float away = length(offset);
    vec3 view = -offset / away;
    vec2 p = vSpot.xz;

    // ── Shape of the surface ──
    vec4 a = texture2D(uSwell, swellAt(p)), b = texture2D(uRipples, ripplesAt(p));
    b.xy = b.xy * mat2(.921, .389, -.389, .921);
    float gusts = .7 + .6 * smoothstep(.3, .7, textureLod(uCloudMap, (p - uTime * vec2(9., 3.)) / 3100., 2.).a);
    vec2 slope = a.xy * mix(gusts, 1., .4) + b.xy * gusts;
    float depth = inNear(p) ? -groundHeight(p, 0.) : -groundHeight(p, 4.);
    float calm = smoothstep(.2, 6., depth);
    slope *= mix(.35, 1., calm);
    // Waves too small or too far away to see one by one only blur what the sea reflects.
    float hidden = uSlope * .34 * gusts + max(0., a.w - dot(a.xy, a.xy)) + max(0., b.w - dot(b.xy, b.xy)) * gusts * gusts;
    hidden *= mix(.3, 1., calm);

    vec3 n = normalize(vec3(-slope.x, 1., -slope.y));
    float facing = max(dot(n, view), 0.);
    if (dot(n, view) < .04) { n = normalize(n + view * (.04 - dot(n, view))); facing = max(dot(n, view), .02); }
    float sigma = sqrt(hidden);
    float fresnel = .02 + .98 * pow(1. - facing, 5. * exp(-2.69 * sigma)) / (1. + 22.7 * pow(sigma, 1.5));

    // ── What it reflects ──
    vec3 r = reflect(-view, n);
    // Near the horizon only the sides of waves that lean towards us are seen, and those reflect higher sky.
    r.y = abs(r.y) + sigma * .55 * (1. - facing);
    r = normalize(r);
    vec3 sky = paintedClouds(skyRadiance(r), r);
    float shown = uMirrorPlane.x == 0. ? uMirrorPlane.y : 0.;
    if (shown > 0.) {
      vec4 m = uMirrorMatrix * vec4(p.x, 0., p.y, 1.);
      vec2 uv = m.xy / m.w;
      float squash = clamp(cameraPosition.y / away, 0., 1.);
      uv += slope * vec2(.10, .34) * smoothstep(0., 60., away) * mix(1., .35, squash);
      uv = clamp(uv, .002, .998);
      // Rough water smears its reflections up and down.
      float smear = sigma * .16;
      vec3 seen = texture2D(uMirror, uv).rgb * .4 + (texture2D(uMirror, clamp(uv + vec2(0., smear), .002, .998)).rgb + texture2D(uMirror, clamp(uv - vec2(0., smear * .6), .002, .998)).rgb) * .3;
      sky = mix(sky, seen, shown * smoothstep(1.5, .4, sigma * 4.));
    }

    // ── What comes up from below ──
    float sun = sunVisibility(vec3(p.x, 3., p.y));
    vec3 light = uLight * sun, down = light * max(uLightDir.y, 0.) + uAmbient * 2.8;
    vec3 absorb = vec3(.36, .062, .045);
    vec3 body = vec3(.0025, .0135, .0185) * down;
    // Sunlight that enters the back of a wave leaves through its thin crest, coloured by the water on the way.
    float into = pow(max(0., dot(-view, normalize(vec3(uLightDir.x, 0., uLightDir.z) + 1e-5))), 3.);
    float crest = max(0., vHeight + .25) * calm;
    float thin = max(0., dot(slope, -uLightDir.xz));
    body += light * vec3(.006, .06, .05) * (into * crest * .75 + thin * .5 + crest * .05) * (1. - .7 * uLightDir.y);
    // The bottom shows through where it is shallow.
    float path = max(depth, 0.) * (1. + 1. / max(.35, view.y + .25));
    vec3 clear = exp(-path * absorb * 1.5);
    vec3 sand = vec3(.34, .29, .2) * down * .3183 * (.85 + .3 * foamNoise(p * 2.));
    vec3 shoal = vec3(.012, .062, .06) * down * (1. - exp(-max(depth, 0.) * .5)) * exp(-max(depth, 0.) * .055);
    vec3 below = mix(body, body * .3 + shoal, exp(-max(depth, 0.) * .05)) * (1. - clear) + sand * clear;

    vec3 color = mix(below, sky, fresnel);

    // ── Glitter ──
    vec3 h = normalize(view + uLightDir);
    float spread = hidden + .0004, k = dot(h, n), t = (1. - k * k) / (k * k);
    float glint = exp(-t / spread) / (3.14159 * spread * k * k * k * k);
    color += light * glint * (.02 + .98 * pow(1. - max(dot(h, view), 0.), 5.)) / (4. * max(facing, .12)) * step(0., uLightDir.y);

    // ── Foam ──
    float lace = foamNoise(p + slope * 5.);
    float wash = sin(depth * 2.6 + uTime * .8 + textureLod(uCloudMap, p / 900., 0.).a * 14.) * .5 + .5;
    float foam = smoothstep(2.4, .1, depth) * smoothstep(.28, .62, lace + wash * .28);
    float breaking = smoothstep(.9, 2.2, vHeight / (.35 + uSlope * 9.) + a.x * 2.) * smoothstep(.035, .075, uSlope);
    foam = max(foam, breaking * smoothstep(.42, .6, lace) * .9);
    // The ship's wake: churned water behind it and two arms that spread to the sides.
    vec2 q = p - uShip.xy;
    float along = dot(q, uShip.zw), across = abs(q.x * uShip.w - q.y * uShip.z), behind = along - ${CARRIER.length / 2 - 12}.;
    if (behind > -${CARRIER.length}. && behind < 2600.) {
      float back = max(behind, 0.), fade = smoothstep(2600., 300., back);
      float trail = smoothstep(1., .35, across / (19. + back * .045)) * step(0., behind) * (.35 + .65 * exp(-back / 420.));
      float bow = behind + ${CARRIER.length - 10}., arm = across - 21. - bow * .19;
      float arms = exp(-arm * arm / (18. + bow * .3)) * smoothstep(0., 40., bow) * exp(-bow / 700.);
      foam = max(foam, clamp((trail + arms * .8) * fade * 1.5 * smoothstep(.2, .62, lace + trail * .2), 0., .95));
    }
    foam *= mix(1., .5, smoothstep(1500., 9000., away));
    color = mix(color, vec3(.72) * down * .3183, clamp(foam, 0., 1.));

    color = throughAir(color, offset);
    // Meet the beach without a hard line.
    float edge = depth + vHeight * .4 + (lace - .5) * .5;
    gl_FragColor = vec4(color, smoothstep(-.35, .25, edge));
  }`;

/** The sea, from the beach to the horizon. */
export function Ocean() {
  const gl = useThree((s) => s.gl);
  const high = useGame((s) => s.settings.quality === 'high');
  const parts = useMemo(() => {
    const waves = new WaveTiles(high ? 256 : 128);
    const around = high ? 320 : 200;
    const ground = groundTextures(gl).uniforms;
    const material = new ShaderMaterial({
      vertexShader: VERTEX, fragmentShader: FRAGMENT, fog: false, transparent: true,
      uniforms: {
        ...mirrorUniforms,
        uNear: ground.uNear, uFar: ground.uFar,
        uSwell: { value: waves.targets[0].texture }, uRipples: { value: waves.targets[1].texture },
        uFirst: { value: 1 }, uGrowth: { value: 1 }, uAround: { value: around }, uSlope: { value: 0.03 },
        // Where the carrier is, and the way its wake points.
        uShip: { value: new Vector4(CARRIER.x, CARRIER.z, -Math.sin(CARRIER.heading), Math.cos(CARRIER.heading)) },
      },
    });
    const mesh = new Mesh(rings(around, high ? 220 : 140), material);
    mesh.frustumCulled = false;
    mesh.layers.set(LAYER.detail);
    return { waves, material, mesh };
  }, [gl, high]);
  useEffect(
    () => () => {
      parts.waves.dispose();
      parts.material.dispose();
      parts.mesh.geometry.dispose();
    },
    [parts],
  );

  useFrame(({ camera }) => {
    parts.waves.update(gl, runtime.dt, daylight.wind);
    const u = parts.material.uniforms;
    u.uSlope.value = seaSlope(daylight.wind);
    // From higher up the first rings can be wider.
    const first = clamp((camera as PerspectiveCamera).position.y * 0.22, 5, 900);
    u.uFirst.value = first;
    u.uGrowth.value = Math.log(REACH / first + 1);
  });
  return <primitive object={parts.mesh} />;
}
