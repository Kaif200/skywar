/** Everything small in the city: lamps, traffic, and warning lights on tall roofs. */
import { BoxGeometry, BufferAttribute, type BufferGeometry, DoubleSide, InstancedBufferAttribute, InstancedBufferGeometry, MeshStandardMaterial } from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { CITY, CITY_SIZE, CITY_WEST } from '../environment/layout.ts';
import { extendMaterial } from '../render/worldShading.ts';
import { seeded } from '../utils/math.ts';
import { AVENUES, cellX, cellZ, cityPlan, Style } from './cityPlan.ts';

const N = CITY.cells;

export interface Spot {
  x: number;
  y: number;
  z: number;
  size: number;
  seed: number;
}

export function lampSpots(): Spot[] {
  const { roads } = cityPlan();
  const out: Spot[] = [];
  for (let j = 0; j < N; j++)
    for (let i = 0; i < N; i++) {
      if (!roads[j * N + i]) continue;
      // Matches the pools of light in the street shader.
      const s = (i + j) % 2 ? 1 : -1;
      out.push({ x: cellX(i) + 7.7 * s, y: CITY.height, z: cellZ(j) + 7.7 * s, size: s, seed: 0 });
    }
  return out;
}

/** Trees in the parks, courtyards and plazas and along the wider streets. */
export function cityTrees(): Spot[] {
  const { roads, ground } = cityPlan();
  const random = seeded(77);
  const out: Spot[] = [];
  const plant = (x: number, z: number, size: number) => out.push({ x, y: CITY.height, z, size, seed: random() });
  for (let j = 0; j < N; j++)
    for (let i = 0; i < N; i++) {
      const c = j * N + i;
      const n = ground[c] === 'park' ? 5 : ground[c] === 'court' ? 2 : ground[c] === 'plaza' ? 1 : 0;
      for (let k = 0; k < n; k++) plant(cellX(i) + (random() - 0.5) * 19, cellZ(j) + (random() - 0.5) * 19, 5 + random() * 6);
      if (roads[c] === 5 && i % 3) for (const s of [-1, 1]) plant(cellX(i) + 9 * s, cellZ(j) + (random() - 0.5) * 8, 4.5 + random() * 2.5);
      if (roads[c] === 10 && j % 3 === 0) for (const s of [-1, 1]) plant(cellX(i) + (random() - 0.5) * 8, cellZ(j) + 9 * s, 4.5 + random() * 2.5);
    }
  return out;
}

/** Red lights on everything over 100 m. */
export function beacons(): Spot[] {
  return cityPlan()
    .buildings.map((b) => b.reduce((a, c) => (c.top > a.top ? c : a)))
    .filter((b) => b.top > 100 && b.style !== Style.shed)
    .map((b) => ({ x: b.x, y: b.top + 0.6, z: b.z, size: 1, seed: b.seed }));
}

const instanced = (base: BufferGeometry, rows: number[][], name = 'aSpot') => {
  const g = new InstancedBufferGeometry();
  g.index = base.index;
  for (const key of Object.keys(base.attributes)) g.setAttribute(key, base.getAttribute(key));
  g.setAttribute(name, new InstancedBufferAttribute(new Float32Array(rows.flat()), rows[0].length));
  g.instanceCount = rows.length;
  return g;
};

const part = (w: number, h: number, d: number, x: number, y: number, z: number, glow = 0) => {
  const g = new BoxGeometry(w, h, d).translate(x, y, z);
  g.setAttribute('aGlow', new BufferAttribute(new Float32Array(g.getAttribute('position').count).fill(glow), 1));
  return g;
};

export function lampGeometry() {
  const base = mergeGeometries([part(0.2, 8.4, 0.2, 0, 4.2, 0), part(2.2, 0.14, 0.16, -1, 8.35, 0), part(0.9, 0.12, 0.4, -1.9, 8.24, 0, 1)])!;
  return instanced(base, lampSpots().map((l) => [l.x, l.y, l.z, l.size]));
}

/** Cars on the avenues: avenue axis and position, lane, start, speed. */
export function carGeometry(count: number) {
  // Glow 1 is a headlight, 2 a tail light. The car drives towards -z.
  const base = mergeGeometries([
    part(1.8, 0.75, 4.4, 0, 0.72, 0), part(1.6, 0.6, 2.2, 0, 1.38, 0.2, 0.5),
    part(0.45, 0.2, 0.1, -0.62, 0.8, -2.22, 1), part(0.45, 0.2, 0.1, 0.62, 0.8, -2.22, 1),
    part(0.45, 0.18, 0.1, -0.62, 0.86, 2.22, 2), part(0.45, 0.18, 0.1, 0.62, 0.86, 2.22, 2),
  ])!;
  const random = seeded(4);
  const rows = Array.from({ length: count }, () => {
    const vertical = random() < 0.5 ? 1 : 0;
    const list = vertical ? AVENUES.columns : AVENUES.rows;
    const index = list[Math.floor(random() * list.length)];
    const lane = (random() < 0.5 ? -1 : 1) * (random() < 0.5 ? 1.8 : 4.9);
    return [vertical, vertical ? cellX(index) : cellZ(index), lane, random()];
  });
  return instanced(base, rows, 'aRoute');
}

const LIT = '\nvarying float vGlow; varying float vTone;';

export function lampMaterial() {
  return extendMaterial(new MeshStandardMaterial({ color: '#2b3034', roughness: 0.6, metalness: 0.4, side: DoubleSide }), 'lamps', {}, (s) => {
    s.vertexShader = s.vertexShader
      .replace('#include <common>', `#include <common>\nattribute vec4 aSpot; attribute float aGlow;${LIT}`)
      .replace('#include <begin_vertex>', 'vGlow = aGlow; vTone = 0.;\nvec3 transformed = vec3(position.x * aSpot.w, position.y, position.z) + aSpot.xyz;');
    s.fragmentShader = s.fragmentShader
      .replace('#include <common>', `#include <common>${LIT}`)
      .replace('#include <emissivemap_fragment>', 'totalEmissiveRadiance += vGlow * vec3(1., .62, .3) * uNight * 9.;');
  });
}

export function carMaterial() {
  return extendMaterial(new MeshStandardMaterial({ roughness: 0.3, metalness: 0.3 }), 'cars', {}, (s) => {
    s.vertexShader = s.vertexShader
      .replace('#include <common>', `#include <common>\nattribute vec4 aRoute; attribute float aGlow; uniform float uTime;${LIT}`)
      .replace(
        '#include <beginnormal_vertex>',
        /* glsl */ `
        float way = sign(aRoute.z) * (aRoute.x > .5 ? 1. : -1.);
        vec3 objectNormal = way > 0. ? normal : vec3(-normal.x, normal.y, -normal.z);
        if (aRoute.x < .5) objectNormal = vec3(objectNormal.z, objectNormal.y, -objectNormal.x);`,
      )
      .replace(
        '#include <begin_vertex>',
        /* glsl */ `
        vGlow = aGlow; vTone = fract(aRoute.w * 37.);
        vec3 local = way > 0. ? position : vec3(-position.x, position.y, -position.z);
        // Drive on the right. All cars on a lane share a speed, so none runs into another.
        float speed = 9. + 3. * abs(aRoute.z) / 4.9;
        float s = (fract(aRoute.w - way * uTime * speed / ${CITY_SIZE}.) - .5) * ${CITY_SIZE - 30}.;
        vec3 transformed = aRoute.x > .5
          ? vec3(aRoute.y + aRoute.z + local.x, ${CITY.height}. + local.y, ${CITY.z}. + s + local.z)
          : vec3(${CITY_WEST + CITY_SIZE / 2}. + s + local.z, ${CITY.height}. + local.y, aRoute.y + aRoute.z - local.x);`,
      );
    s.fragmentShader = s.fragmentShader
      .replace('#include <common>', `#include <common>${LIT}`)
      .replace(
        '#include <map_fragment>',
        `vec3 coat = vTone < .3 ? vec3(.62) : vTone < .5 ? vec3(.03) : vTone < .65 ? vec3(.2, .21, .23) : vTone < .78 ? vec3(.35, .03, .025) : vTone < .9 ? vec3(.03, .07, .2) : vec3(.6, .36, .04);
         diffuseColor.rgb = vGlow > .2 && vGlow < .7 ? vec3(.015) : coat;`,
      )
      .replace('#include <emissivemap_fragment>', 'if (vGlow > .8) totalEmissiveRadiance += (vGlow > 1.5 ? vec3(1., .04, .02) * (.4 + uNight * 3.) : vec3(1., .93, .8) * (.3 + uNight * 9.));');
  });
}
