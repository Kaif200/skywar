import { useFrame, useThree } from '@react-three/fiber';
import { useEffect, useMemo } from 'react';
import { Mesh, MeshStandardMaterial, type PerspectiveCamera, Vector2 } from 'three';
import { useGame } from '../game/store.ts';
import { aimMirror, LAYER, mirror } from '../render/reflections.ts';
import { extendMaterial } from '../render/worldShading.ts';
import { Clipmap, CLIPMAP_PARS, CLIPMAP_VERTEX } from './clipmap.ts';
import { groundMaterials } from './groundMaterials.ts';
import { groundTextures, HEIGHT_GLSL } from './groundTextures.ts';
import { AIRBASE, CITY, CITY_SIZE, FAR, MAPS, NEAR } from './layout.ts';

const FRAGMENT_PARS = /* glsl */ `
  varying vec3 vSpot;
  uniform highp sampler2DArray uPaint, uRelief;
  uniform sampler2D uNearNormal, uFarNormal, uGroundMaps;
  struct Ground { vec3 color; float h; vec3 bump; float rough; float hollow; };

  // One layer seen straight from above, at two sizes so that the repeat does not show.
  Ground lay(vec2 p, float layer, float tile) {
    vec4 a = texture(uPaint, vec3(p / tile, layer)), r = texture(uRelief, vec3(p / tile, layer));
    vec2 q = mat2(.8, .6, -.6, .8) * p / (tile * 9.3);
    vec4 b = texture(uPaint, vec3(q, layer));
    vec2 rb = (texture(uRelief, vec3(q, layer)).xy * 2. - 1.) * mat2(.8, .6, -.6, .8);
    vec2 n = r.xy * 2. - 1. + rb * .8;
    return Ground(a.rgb * a.rgb * (.62 + .76 * b.a), a.a * .7 + b.a * .3, vec3(n.x, 0., n.y), r.z, r.w);
  }
  // Steep ground is textured from the side it faces.
  Ground cliff(vec3 p, vec3 n, float layer, float tile) {
    vec3 w = pow(abs(n), vec3(5.));
    w /= w.x + w.y + w.z;
    Ground g = Ground(vec3(0.), 0., vec3(0.), 0., 0.);
    for (int k = 0; k < 3; k++) {
      if (w[k] < .04) continue;
      vec2 uv = (k == 0 ? p.zy : k == 1 ? p.xz : p.xy) / tile;
      vec4 a = textureGrad(uPaint, vec3(uv, layer), dFdx(uv), dFdy(uv)), r = textureGrad(uRelief, vec3(uv, layer), dFdx(uv), dFdy(uv));
      vec2 far = uv / 7.7;
      vec4 b = textureGrad(uPaint, vec3(far, layer), dFdx(far), dFdy(far)), rb = textureGrad(uRelief, vec3(far, layer), dFdx(far), dFdy(far));
      vec2 t = r.xy * 2. - 1. + (rb.xy * 2. - 1.) * 1.3;
      vec3 bump = k == 0 ? vec3(0., t.y, t.x) : k == 1 ? vec3(t.x, 0., t.y) : vec3(t.x, t.y, 0.);
      g.color += a.rgb * a.rgb * (.5 + b.a) * w[k];
      g.h += (a.a * .6 + b.a * .4) * w[k];
      g.bump += bump * w[k];
      g.rough += r.z * w[k];
      g.hollow += r.w * mix(1., rb.w, .7) * w[k];
    }
    return g;
  }
  // The new layer first fills the hollows of the old one, or covers it from its own high points.
  Ground cover(Ground a, Ground b, float amount) {
    float k = clamp(amount + (b.h - a.h) * 1.7 * amount * (1. - amount) * 2., 0., 1.);
    k = k * k * (3. - 2. * k);
    return Ground(mix(a.color, b.color, k), mix(a.h, b.h, k), mix(a.bump, b.bump, k), mix(a.rough, b.rough, k), mix(a.hollow, b.hollow, k));
  }
  float boxGap(vec2 p, vec2 c, vec2 half2) { vec2 d = abs(p - c) - half2; return length(max(d, 0.)) + min(max(d.x, d.y), 0.); }`;

/** Decides what grows or lies where, then blends the layers. */
const SPLAT = /* glsl */ `
  vec3 p = vSpot;
  bool close = max(abs(p.x), abs(p.z)) < ${NEAR.size / 2 - 8}.;
  vec4 shape = close ? texture2D(uNearNormal, p.xz / ${NEAR.size}. + .5) : texture2D(uFarNormal, p.xz / ${FAR.size}. + .5);
  vec3 N = normalize(shape.xyz);
  // Water flow, sediment, open sky and moisture, all by-products of the erosion.
  vec4 trace = close ? texture2D(uGroundMaps, p.xz / ${MAPS.size}. + .5) : vec4(0., .25, 1., .52);
  float n1 = texture(uPaint, vec3(p.xz / 640., 5.)).a - .5, n2 = texture(uPaint, vec3(p.xz / 2900. + .3, 5.)).a - .5;
  float n3 = texture(uPaint, vec3(p.xz / 118., 2.)).a - .5;
  float slope = 1. - N.y + n3 * .05 + n1 * .03;
  float moist = trace.a + n2 * .22;
  float arid = smoothstep(.36, .2, moist);
  float rocky = smoothstep(.14, .25, slope - shape.w * .05);
  float base = min(boxGap(p.xz, vec2(${AIRBASE.x + 150}., ${AIRBASE.z}.), vec2(520., 1500.)), boxGap(p.xz, vec2(${CITY.x}., ${CITY.z}.), vec2(${CITY_SIZE / 2 + 40}.)));

  Ground g = lay(p.xz, 0., 9.);
  g.color *= mix(vec3(1.), vec3(1.24, 1.1, .8), clamp(.5 + n2 * 1.6 - trace.a * .5, 0., 1.));
  float dry = clamp(max(arid, smoothstep(.52, .34, moist + n1 * .2)) + smoothstep(560., 980., p.y + n1 * 260.) * .8, 0., 1.);
  if (dry > .01) g = cover(g, lay(p.xz, 1., 11.), dry);
  float sandy = max(arid * smoothstep(.17, .06, slope) * smoothstep(.1, .45, trace.g + n1 * .5 + .25), smoothstep(6.5, 2., p.y + n1 * 5.) * smoothstep(.2, .1, slope));
  if (sandy > .01) g = cover(g, lay(p.xz, 4., 14.), sandy);
  float forest = smoothstep(.43, .56, moist + n1 * .55 + n3 * .12) * smoothstep(.24, .15, slope) * smoothstep(860., 560., p.y + n1 * 260.) * smoothstep(7., 16., p.y) * smoothstep(0., 120., base + n1 * 90.);
  if (forest > .01) g = cover(g, lay(p.xz, 6., 74.), forest);
  // Stream beds, and the loose stone that gathers below cliffs.
  float loose = max(smoothstep(.5, .78, trace.r + n3 * .2) * smoothstep(.3, .12, slope), smoothstep(.09, .16, slope) * smoothstep(.35, .7, trace.g + n1 * .4) * (1. - forest));
  if (loose > .01) g = cover(g, lay(p.xz, 3., 12.), loose * .9);
  if (rocky > .01) {
    Ground r = cliff(p, N, 2., 31.);
    // Sandstone in the desert shows its beds as coloured bands.
    float bed = p.y + n1 * 26. + n3 * 7.;
    float band = texture(uPaint, vec3(.37, bed / 210., 5.)).a * .65 + texture(uPaint, vec3(.71, bed / 47., 5.)).a * .35;
    vec3 stone = mix(vec3(1.42, .78, .46), vec3(1.62, 1.2, .84), smoothstep(.38, .62, band)) * (.84 + .36 * smoothstep(.44, .56, texture(uPaint, vec3(.53, bed / 118., 5.)).a));
    r.color *= mix(vec3(1.02, 1., .96) * (.86 + .42 * smoothstep(.3, .7, band)), stone, arid);
    g = cover(g, r, rocky);
  }
  // Snow lies thickest on shaded northern slopes and slides off cliffs.
  float snow = smoothstep(-70., 150., p.y - (1130. + n2 * 460. + n3 * 120. + N.z * 300. - trace.g * 90.)) * smoothstep(.5, .3, slope);
  if (snow > .01) g = cover(g, lay(p.xz, 5., 23.), snow);

  // Wet ground is darker and shinier.
  float damp = max(uWet * .75, smoothstep(2.4, .4, p.y) * .9) * (1. - snow);
  diffuseColor.rgb = g.color * mix(1., .55, damp);
  float rough = mix(g.rough, .32, damp * .7);
  float hollow = g.hollow * mix(1., trace.b * trace.b, .85) * clamp(1. - shape.w * .16, .45, 1.12);
  float strength = smoothstep(9000., 300., length(vAerial)) * .9 + .1;
  vec3 bumped = normalize(N + g.bump * strength * mix(.85, .45, snow));`;

const SHADE = /* glsl */ `
  {
    // Light that enters snow and leaves and comes out again further on, softer and tinted.
    vec3 sun = uLight * sunVisibility(p + bumped * 2.);
    float nl = dot(bumped, uLightDir), wrap = max(0., (nl + .55) / 1.55) - max(0., nl);
    totalEmissiveRadiance += snow * sun * wrap * vec3(.1, .155, .2);
    float into = pow(max(0., dot(normalize(vAerial), uLightDir)), 3.);
    totalEmissiveRadiance += forest * (1. - rocky) * sun * (wrap * .5 + into * .7) * vec3(.02, .034, .006);
  }`;

function createMaterial(uniforms: Record<string, { value: unknown }>, name: string) {
  const material = new MeshStandardMaterial({ metalness: 0, roughness: 1 });
  return extendMaterial(material, name, uniforms, (s) => {
    s.vertexShader = s.vertexShader
      .replace('#include <common>', `#include <common>\n${HEIGHT_GLSL}\n${CLIPMAP_PARS}\nvarying vec3 vSpot;`)
      .replace('#include <beginnormal_vertex>', 'vec3 objectNormal = vec3(0., 1., 0.);')
      .replace('#include <begin_vertex>', `${CLIPMAP_VERTEX}\nvec3 transformed = spot;\nvSpot = vec3(spot.x, ground, spot.z);`);
    s.fragmentShader = s.fragmentShader
      .replace('#include <common>', `#include <common>\n${FRAGMENT_PARS}`)
      .replace('#include <map_fragment>', `if (vSpot.y < -2.5) discard;\n${SPLAT}`)
      .replace('#include <roughnessmap_fragment>', 'float roughnessFactor = rough;')
      .replace('#include <normal_fragment_begin>', 'float faceDirection = 1.;\nvec3 normal = normalize((viewMatrix * vec4(bumped, 0.)).xyz);\nvec3 nonPerturbedNormal = normal;')
      .replace('#include <normal_fragment_maps>', '')
      .replace('#include <emissivemap_fragment>', SHADE)
      .replace('#include <aomap_fragment>', 'reflectedLight.indirectDiffuse *= hollow;\nreflectedLight.indirectSpecular *= hollow * hollow;');
  });
}

/** Eroded mountains to the horizon, as a geometry clipmap with splatted textures. */
export function Terrain() {
  const gl = useThree((s) => s.gl);
  const high = useGame((s) => s.settings.quality === 'high');
  const parts = useMemo(() => {
    const paint = groundMaterials(gl, high ? 1024 : 512);
    const shared = { ...groundTextures(gl).uniforms, uPaint: { value: paint.paint }, uRelief: { value: paint.relief } };
    const make = (cells: number, start: number, layer: number) => {
      const map = new Clipmap(cells, start);
      const centre = { value: new Vector2() };
      const material = createMaterial({ ...shared, uClipCentre: centre, uClipCells: { value: cells } }, 'terrain');
      const mesh = new Mesh(map.geometry, material);
      mesh.frustumCulled = false;
      mesh.receiveShadow = true;
      mesh.layers.set(layer);
      return { map, mesh, material, centre };
    };
    // Reflections get by with a much coarser landscape.
    return { main: make(high ? 256 : 128, 0, LAYER.detail), mirror: high ? make(128, 2, LAYER.mirror) : null };
  }, [gl, high]);

  useEffect(
    () => () => {
      for (const p of [parts.main, parts.mirror]) {
        p?.map.dispose();
        p?.material.dispose();
      }
    },
    [parts],
  );

  useFrame(({ camera }) => {
    const c = camera as PerspectiveCamera;
    const { x, z } = c.position;
    parts.main.centre.value.set(x, z);
    parts.main.map.update(c, x, z);
    if (!parts.mirror) return;
    parts.mirror.mesh.visible = aimMirror(c);
    parts.mirror.centre.value.set(x, z);
    if (parts.mirror.mesh.visible) parts.mirror.map.update(mirror.camera, x, z);
  });

  return (
    <>
      <primitive object={parts.main.mesh} />
      {parts.mirror && <primitive object={parts.mirror.mesh} />}
    </>
  );
}
