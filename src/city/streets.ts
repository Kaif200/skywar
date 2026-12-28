/** The ground of the city: one slab whose surface is painted from the street plan. */
import { DataTexture, MeshStandardMaterial, NearestFilter, RGBAFormat, UnsignedByteType } from 'three';
import { CITY, CITY_SIZE, CITY_WEST } from '../environment/layout.ts';
import { extendMaterial } from '../render/worldShading.ts';
import { cityPlan, type Ground } from './cityPlan.ts';
import { HASH_GLSL } from './facade.ts';

const CODES: Record<Ground, number> = { road: 0, built: 1, plaza: 2, park: 3, court: 4, yard: 5 };

/** One texel per cell: road connections, kind of ground. */
function planTexture() {
  const { roads, ground } = cityPlan();
  const data = new Uint8Array(CITY.cells ** 2 * 4);
  ground.forEach((g, i) => data.set([roads[i], CODES[g], 0, 255], i * 4));
  const t = new DataTexture(data, CITY.cells, CITY.cells, RGBAFormat, UnsignedByteType);
  t.minFilter = t.magFilter = NearestFilter;
  t.needsUpdate = true;
  return t;
}

const PARS = /* glsl */ `
  varying vec3 vSpot, vFace;
  uniform sampler2D uPlan;
  ${HASH_GLSL}
  float line(float x, float half1, float w) { return clamp((half1 - abs(x)) / w + .5, 0., 1.) * min(1., half1 * 2. / w); }
  ivec4 cellAt(vec2 c) {
    if (min(c.x, c.y) < 0. || max(c.x, c.y) > ${CITY.cells - 1}.) return ivec4(0, 1, 0, 0);
    return ivec4(texelFetch(uPlan, ivec2(c), 0) * 255. + .5);
  }`;

const GROUND = /* glsl */ `
  float rough = .93, metal = 0.;
  vec3 paint, glow = vec3(0.);
  if (vFace.y < .5) {
    // Quay wall: blocks of stone, dark and green where the tide reaches.
    vec2 q = vec2(vSpot.x + vSpot.z, vSpot.y) / vec2(2.6, 1.3);
    q.x += .5 * mod(floor(q.y), 2.);
    vec2 j = fract(q);
    float joint = max(step(.95, j.x), step(.92, j.y));
    paint = vec3(.34, .32, .28) * (.75 + .4 * hash1(vec3(floor(q), 2.))) * (1. - joint * .5);
    paint = mix(paint, vec3(.05, .065, .035), smoothstep(3., .6, vSpot.y));
    rough = mix(.9, .35, smoothstep(2.6, .5, vSpot.y));
  } else {
    vec2 at = (vSpot.xz - vec2(${CITY_WEST}., ${CITY.z - CITY_SIZE / 2}.)) / ${CITY.cell}., cell = floor(at);
    vec2 p = (at - cell - .5) * ${CITY.cell}.;
    float w = max(length(fwidth(vSpot.xz)), .01);
    float near = smoothstep(.5, .12, w);
    ivec4 plan = cellAt(cell);
    float n = texture2D(uCloudMap, vSpot.xz / 83.).a, m = texture2D(uCloudMap, vSpot.xz / 17.).r;
    // Paving slabs.
    vec2 s = fract(vSpot.xz / 1.2);
    float gaps = max(step(.96, s.x), step(.96, s.y)) * near;
    vec3 paving = vec3(.36, .345, .32) * (.78 + .4 * n) * (1. - gaps * .35);
    paint = paving;
    if (plan.y == 0) {
      int k = plan.x;
      // Distance into the carriageway, 7 m either side of the middle, along each arm of the crossing.
      bool up = (k & 1) != 0, right = (k & 2) != 0, down = (k & 4) != 0, left = (k & 8) != 0;
      float road = 7. - max(abs(p.x), abs(p.y));
      if (up && p.y < 0. || down && p.y > 0.) road = max(road, 7. - abs(p.x));
      if (right && p.x > 0. || left && p.x < 0.) road = max(road, 7. - abs(p.y));
      float tar = clamp(road / w + .5, 0., 1.);
      vec3 asphalt = vec3(.062, .064, .068) * (.72 + .5 * n + .22 * m);
      // Worn wheel tracks and patches.
      bool ns = up || down, ew = left || right;
      float across = ns && !ew ? p.x : !ns && ew ? p.y : 99., along = ns && !ew ? vSpot.z : vSpot.x;
      asphalt *= 1. + .25 * (exp(-pow(abs(abs(across) - 2.6) - .8, 2.) * 6.));
      asphalt = mix(asphalt, asphalt * .6, step(.72, hash1(vec3(floor(vSpot.xz / vec2(3., 7.)), 5.))) * .5 * near);
      float marks = 0.;
      if (across < 50.) {
        marks = line(across, .09, w) * step(fract(along / 9.), .45) + line(abs(across) - 6.4, .07, w) * .8;
        marks += line(abs(across) - 3.4, .06, w) * step(fract(along / 6.), .3) * .8;
      } else {
        // Zebra crossings on every arm of a junction.
        vec2 a = abs(p);
        bool vertical = a.y > a.x;
        float out1 = vertical ? a.y : a.x, side = vertical ? p.x : p.y;
        bool arm = vertical ? (p.y < 0. ? up : down) : (p.x > 0. ? right : left);
        if (arm) marks = line(out1 - 9.3, 1.1, w) * mix(.5, step(.5, fract(side / 1.1)), near) * step(abs(side), 6.3);
      }
      marks *= .65 + .35 * m;
      asphalt = mix(asphalt, vec3(.62), clamp(marks, 0., 1.) * .85);
      float kerb = line(road, .16, w);
      paint = mix(mix(paving, asphalt, tar), vec3(.45, .44, .42), kerb * .8);
      rough = mix(.92, .84, tar);
      rough = mix(rough, .16, uWet * tar * smoothstep(.35, .65, n + uWet * .35));
      paint *= mix(1., .55, uWet);
    } else if (plan.y == 2) {
      vec2 tile = floor(vSpot.xz / 2.75);
      paint = mix(vec3(.46, .4, .32), vec3(.3, .28, .27), mod(tile.x + tile.y, 2.) * near * .7 + .3 * n) * (1. - gaps * .3);
    } else if (plan.y == 3 || plan.y == 4) {
      float path = line(p.x + sin(vSpot.z * .13) * 2., 1.4, w) + line(p.y + sin(vSpot.x * .11) * 2., 1.4, w);
      vec3 grass = mix(vec3(.052, .095, .022), vec3(.115, .135, .04), n) * (.75 + .5 * m);
      paint = mix(grass, vec3(.4, .33, .23) * (.8 + .4 * m), clamp(path, 0., 1.) * (plan.y == 3 ? 1. : .4));
      rough = .95;
    } else if (plan.y == 5) {
      paint = mix(vec3(.13, .125, .12), vec3(.24, .2, .16), smoothstep(.4, .7, n)) * (.8 + .4 * m);
    }

    // Pools of light under the street lamps, at the corners of road cells.
    if (uNight > .02) {
      float pool = 0.;
      for (int y = -1; y <= 1; y++) for (int x = -1; x <= 1; x++) {
        vec2 c = cell + vec2(x, y);
        if (cellAt(c).y != 0) continue;
        vec2 side = mod(c.x + c.y, 2.) < .5 ? vec2(-7.2) : vec2(7.2);
        vec2 e = p - vec2(x, y) * ${CITY.cell}. - side * .72;
        pool += 1. / pow(1. + dot(e, e) / 46., 2.);
      }
      glow = paint * vec3(1., .6, .28) * pool * uNight * .75;
    }
  }
  diffuseColor.rgb = paint;`;

export function streetMaterial() {
  const uPlan = { value: planTexture() };
  const material = new MeshStandardMaterial({ roughness: 1, metalness: 0 });
  material.addEventListener('dispose', () => uPlan.value.dispose());
  return extendMaterial(material, 'streets', { uPlan }, (s) => {
    s.vertexShader = s.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vSpot, vFace;')
      .replace('#include <begin_vertex>', 'vec3 transformed = position; vSpot = (modelMatrix * vec4(position, 1.)).xyz; vFace = normal;');
    s.fragmentShader = s.fragmentShader
      .replace('#include <fog_pars_fragment>', `#include <fog_pars_fragment>\n${PARS}`)
      .replace('#include <map_fragment>', GROUND)
      .replace('#include <roughnessmap_fragment>', 'float roughnessFactor = rough;')
      .replace('#include <emissivemap_fragment>', 'totalEmissiveRadiance += glow;')
      .replace('#include <aomap_fragment>', 'reflectedLight.indirectDiffuse *= .62;\nreflectedLight.indirectSpecular *= .75;');
  });
}
