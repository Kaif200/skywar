import { useFrame, useThree } from '@react-three/fiber';
import { useEffect, useMemo } from 'react';
import {
  BufferAttribute, type BufferGeometry, ConeGeometry, CylinderGeometry, DoubleSide, DynamicDrawUsage, IcosahedronGeometry, InstancedBufferAttribute, InstancedBufferGeometry,
  Mesh, MeshStandardMaterial, type PerspectiveCamera, Vector3,
} from 'three';
import { mergeGeometries, mergeVertices } from 'three/addons/utils/BufferGeometryUtils.js';
import { cityTrees } from '../city/cityProps.ts';
import { useGame } from '../game/store.ts';
import { LAYER } from '../render/reflections.ts';
import { extendMaterial } from '../render/worldShading.ts';
import { noise2 } from '../utils/noise.ts';
import { groundMaterials } from './groundMaterials.ts';
import { groundTextures, HEIGHT_GLSL } from './groundTextures.ts';
import { AIRBASE, CITY, CITY_SIZE, MAPS, NEAR } from './layout.ts';
import { terrainHeight } from './world.ts';

/** `leaf` is 1 for leaves and 0 for wood, and tells the shader how deep inside the crown a vertex sits. */
function tag(g: BufferGeometry, leaf: (x: number, y: number, z: number) => number) {
  const p = g.getAttribute('position');
  const out = new Float32Array(p.count);
  for (let i = 0; i < p.count; i++) out[i] = leaf(p.getX(i), p.getY(i), p.getZ(i));
  g.setAttribute('leaf', new BufferAttribute(out, 1));
  g.deleteAttribute('uv');
  return g;
}

/** A spruce one metre tall. */
function spruce() {
  const parts: BufferGeometry[] = [tag(new CylinderGeometry(0.012, 0.024, 0.3, 5, 1, true).translate(0, 0.12, 0), () => 0)];
  [[0.17, 0.42, 0.34], [0.135, 0.36, 0.57], [0.09, 0.32, 0.82]].forEach(([r, h, y], k) => {
    const g = new ConeGeometry(r, h, 8, 1, true).rotateY(k * 0.7).translate(0, y, 0);
    const n = g.getAttribute('normal');
    // Round the shading off, so that the crown looks soft and not faceted.
    for (let i = 0; i < n.count; i++) n.setY(i, n.getY(i) + 0.35);
    parts.push(tag(g, (x, _y, z) => 0.35 + 0.65 * Math.min(1, Math.hypot(x, z) / r)));
  });
  return mergeGeometries(parts.map((g) => g.toNonIndexed()))!;
}

/** A broad-leaved tree one metre tall, for parks and streets. */
function broadleaf() {
  const parts: BufferGeometry[] = [tag(new CylinderGeometry(0.018, 0.03, 0.42, 5, 1, true).translate(0, 0.2, 0).toNonIndexed(), () => 0)];
  for (const [x, y, z, r] of [[0, 0.68, 0, 0.3], [0.15, 0.55, 0.08, 0.2], [-0.14, 0.58, -0.09, 0.21]]) {
    let g: BufferGeometry = new IcosahedronGeometry(r, 2);
    g.deleteAttribute('uv');
    g.deleteAttribute('normal');
    g = mergeVertices(g);
    const p = g.getAttribute('position');
    for (let i = 0; i < p.count; i++) {
      const k = 1 + 0.32 * noise2(p.getX(i) * 14 + x * 40, p.getZ(i) * 14 + p.getY(i) * 9);
      p.setXYZ(i, p.getX(i) * k, p.getY(i) * k * 0.86, p.getZ(i) * k);
    }
    g.computeVertexNormals();
    parts.push(tag(g.translate(x, y, z), (_x, py) => 0.45 + 0.55 * Math.min(1, Math.max(0, (py - 0.35) / 0.5))).toNonIndexed());
  }
  return mergeGeometries(parts)!;
}

const LEAVES = /* glsl */ `
  varying float vLeaf, vHue;
  varying vec3 vOut;`;
/** Leaves let part of the light through, so a tree in front of the sun glows at its edges. */
const TRANSLUCENT = /* glsl */ `
  {
    vec3 sun = uLight * sunVisibility(cameraPosition + vAerial + vec3(0., 2., 0.));
    float away = max(0., -dot(normalize(vOut), uLightDir)), into = pow(max(0., dot(normalize(vAerial), uLightDir)), 4.);
    float thin = smoothstep(.3, 1., vLeaf) * step(.01, vLeaf);
    totalEmissiveRadiance += sun * thin * (away * .10 + into * .2) * mix(vec3(.16, .30, .03), vec3(.34, .30, .04), vHue);
  }`;

function leafMaterial(name: string, uniforms: Record<string, { value: unknown }>, pars: string, place: string, dark: string, light: string) {
  const material = new MeshStandardMaterial({ roughness: 0.85, side: DoubleSide });
  return extendMaterial(material, name, uniforms, (s) => {
    s.vertexShader = s.vertexShader
      .replace('#include <common>', `#include <common>\nattribute float leaf;\n${LEAVES}\n${pars}`)
      .replace('#include <beginnormal_vertex>', `${place}\nvec3 objectNormal = vec3(turn * normal.xz, normal.y).xzy;`)
      .replace('#include <begin_vertex>', 'vec3 transformed = spot; vLeaf = leaf; vHue = hue; vOut = objectNormal;');
    s.fragmentShader = s.fragmentShader
      .replace('#include <common>', `#include <common>\n${LEAVES}`)
      .replace('#include <map_fragment>', `diffuseColor.rgb = vLeaf < .01 ? vec3(.09, .06, .04) : mix(${dark}, ${light}, vHue) * (.35 + .8 * vLeaf);`)
      .replace('#include <emissivemap_fragment>', TRANSLUCENT)
      .replace('#include <aomap_fragment>', 'reflectedLight.indirectDiffuse *= .35 + .65 * vLeaf;\nreflectedLight.indirectSpecular *= .3;');
  });
}

const CELL = 11.5;
/** Trees are culled in square patches of this many cells. */
const PATCH = 20;

/** Forest round the camera. The graphics card decides where trees stand, by the same rule that paints the ground green. */
class Forest {
  mesh: Mesh<InstancedBufferGeometry, MeshStandardMaterial>;
  private cells: InstancedBufferAttribute;
  private patches: number;
  private reach: number;
  private v = new Vector3();

  constructor(uniforms: Record<string, { value: unknown }>, patches: number) {
    this.patches = patches;
    this.reach = (patches * PATCH * CELL) / 2;
    const base = spruce();
    const g = new InstancedBufferGeometry();
    for (const k of ['position', 'normal', 'leaf']) g.setAttribute(k, base.getAttribute(k));
    this.cells = new InstancedBufferAttribute(new Float32Array(patches ** 2 * PATCH ** 2 * 2), 2);
    this.cells.setUsage(DynamicDrawUsage);
    g.setAttribute('aCell', this.cells);
    const place = /* glsl */ `
      vec2 r = vec2(tree(aCell), tree(aCell + 71.3));
      vec2 at = (aCell + .5 + (r - .5) * .9) * ${CELL};
      float away = distance(at, cameraPosition.xz) / ${this.reach.toFixed(1)};
      float hue = tree(aCell + 13.7), a = r.x * 6.283;
      mat2 turn = mat2(cos(a), -sin(a), sin(a), cos(a));
      vec3 spot = vec3(0., -9999., 0.);
      if (away < 1. && max(abs(at.x), abs(at.y)) < ${NEAR.size / 2 - 60}.) {
        float ground = groundHeight(at, 0.);
        if (ground > 6.) {
          // The same recipe as the forest layer of the terrain shader.
          float n1 = textureLod(uPaint, vec3(at / 640., 5.), 0.).a - .5, n2 = textureLod(uPaint, vec3(at / 2900. + .3, 5.), 0.).a - .5;
          vec4 shape = textureLod(uNearNormal, at / ${NEAR.size}. + .5, 0.);
          float slope = 1. - normalize(shape.xyz).y, moist = textureLod(uGroundMaps, at / ${MAPS.size}. + .5, 0.).a + n2 * .22;
          float base = min(boxGap(at, vec2(${AIRBASE.x + 150}., ${AIRBASE.z}.), vec2(520., 1500.)), boxGap(at, vec2(${CITY.x}., ${CITY.z}.), vec2(${CITY_SIZE / 2 + 40}.)));
          float forest = smoothstep(.43, .56, moist + n1 * .55) * smoothstep(.24, .15, slope) * smoothstep(860., 560., ground + n1 * 260.) * smoothstep(7., 16., ground) * smoothstep(0., 120., base + n1 * 90.);
          float grown = smoothstep(r.y * .8 + .1, r.y * .8 + .3, forest) * smoothstep(1., .8, away);
          float tall = mix(8., 17., hue * hue) * grown;
          float sway = sin(uTime * 1.4 + at.x * .05) * .012 * position.y * position.y;
          if (grown > .02) spot = vec3(at.x, ground - .4, at.y) + vec3(turn * position.xz * tall * 1.25 + sway * tall, position.y * tall).xzy;
        }
      }`;
    const material = leafMaterial(
      'forest', uniforms,
      `${HEIGHT_GLSL} attribute vec2 aCell; uniform highp sampler2DArray uPaint; uniform sampler2D uNearNormal, uGroundMaps; uniform float uTime;
       float tree(vec2 p) { vec3 q = fract(vec3(p.xyx) * .1031); q += dot(q, q.yzx + 33.33); return fract((q.x + q.y) * q.z); }
       float boxGap(vec2 p, vec2 c, vec2 half2) { vec2 d = abs(p - c) - half2; return length(max(d, 0.)) + min(max(d.x, d.y), 0.); }`,
      place, 'vec3(.018, .038, .016)', 'vec3(.045, .07, .02)',
    );
    this.mesh = new Mesh(g, material);
    this.mesh.frustumCulled = false;
    this.mesh.layers.set(LAYER.detail);
  }

  update(camera: PerspectiveCamera) {
    const { x, y, z } = camera.position;
    const above = y - Math.max(0, terrainHeight(x, z));
    this.mesh.visible = above < this.reach * 0.75;
    if (!this.mesh.visible) return;
    const forward = camera.getWorldDirection(this.v);
    const size = PATCH * CELL;
    const px = Math.floor(x / size);
    const pz = Math.floor(z / size);
    // A cone round the view that is wide enough for its corners.
    const half = Math.atan(Math.tan((camera.fov * Math.PI) / 360) * Math.hypot(1, camera.aspect));
    const cone = Math.cos(Math.min(Math.PI, half + 0.08));
    const out = this.cells.array as Float32Array;
    let n = 0;
    const r = this.patches / 2;
    for (let j = -r; j < r; j++)
      for (let i = -r; i < r; i++) {
        const cx = (px + i + 0.5) * size - x;
        const cz = (pz + j + 0.5) * size - z;
        const d = Math.hypot(cx, above, cz);
        if (Math.hypot(cx, cz) > this.reach + size * 0.7) continue;
        // Move the test point back by the patch's own radius.
        const reach = size * 0.75;
        if (d > reach * 1.5 && cx * forward.x - above * forward.y + cz * forward.z + reach < cone * (d - reach)) continue;
        for (let b = 0; b < PATCH; b++)
          for (let a = 0; a < PATCH; a++) {
            out[n++] = (px + i) * PATCH + a;
            out[n++] = (pz + j) * PATCH + b;
          }
      }
    this.mesh.geometry.instanceCount = n / 2;
    this.cells.clearUpdateRanges();
    this.cells.addUpdateRange(0, n);
    this.cells.needsUpdate = true;
  }
}

function cityTreeMesh() {
  const spots = cityTrees();
  const base = broadleaf();
  const g = new InstancedBufferGeometry();
  for (const k of ['position', 'normal', 'leaf']) g.setAttribute(k, base.getAttribute(k));
  g.setAttribute('aTree', new InstancedBufferAttribute(new Float32Array(spots.flatMap((t) => [t.x, t.z, t.size, t.seed])), 4));
  g.instanceCount = spots.length;
  const material = leafMaterial(
    'cityTrees', {}, 'attribute vec4 aTree;',
    `float hue = aTree.w, a = aTree.w * 6.283; mat2 turn = mat2(cos(a), -sin(a), sin(a), cos(a));
     vec3 spot = vec3(aTree.x, ${CITY.height}., aTree.y) + vec3(turn * position.xz, position.y).xzy * aTree.z * 1.15;`,
    'vec3(.028, .056, .014)', 'vec3(.085, .11, .024)',
  );
  const mesh = new Mesh(g, material);
  mesh.frustumCulled = false;
  mesh.layers.set(LAYER.detail);
  return mesh;
}

export function Trees() {
  const gl = useThree((s) => s.gl);
  const high = useGame((s) => s.settings.quality === 'high');
  const parts = useMemo(() => {
    const paint = groundMaterials(gl, high ? 1024 : 512);
    const { uNear, uFar, uNearNormal, uGroundMaps } = groundTextures(gl).uniforms;
    return { forest: new Forest({ uNear, uFar, uNearNormal, uGroundMaps, uPaint: { value: paint.paint } }, high ? 10 : 6), city: cityTreeMesh() };
  }, [gl, high]);
  useEffect(
    () => () => {
      for (const m of [parts.forest.mesh, parts.city]) {
        m.geometry.dispose();
        m.material.dispose();
      }
    },
    [parts],
  );
  useFrame(({ camera }) => {
    parts.forest.update(camera as PerspectiveCamera);
    parts.city.visible = Math.hypot(camera.position.x - CITY.x, camera.position.y, camera.position.z - CITY.z) < 3600;
  });
  return (
    <>
      <primitive object={parts.forest.mesh} />
      <primitive object={parts.city} />
    </>
  );
}
