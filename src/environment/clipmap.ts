import { Box3, Frustum, InstancedBufferAttribute, InstancedBufferGeometry, BufferAttribute, DynamicDrawUsage, Matrix4, type PerspectiveCamera, WebGLCoordinateSystem } from 'three';
import { FAR, NEAR, world } from './world.ts';

/**
 * Geometry clipmap: nested square grids centred on the camera, each with cells
 * twice the size of the one inside it. The finest cells are 3 m wide and the
 * outermost grid reaches past the horizon, for about the same number of triangles.
 *
 * Every grid is cut into blocks of 32 × 32 cells that all share one small mesh, so
 * the whole landscape is a single instanced draw call and blocks out of sight are
 * skipped on the CPU.
 */
const BLOCK = 32;
/** Extra rows on two sides, which cover the seam when a grid is half a step off its parent. */
const LIP = 2;
/** Edge of the finest cells: a quarter of the spacing of the height samples. */
export const FINEST = NEAR.size / NEAR.res / 4;
export const LEVELS = 9;
/** Beyond this distance the ground bends away with the curve of the Earth. */
export const FLAT_RANGE = 12000;

/** Highest and lowest ground in any square, from a pyramid of ever larger cells. */
class Relief {
  private max: Float32Array[] = [];
  private min: Float32Array[] = [];
  private cell = FAR.size / FAR.res;

  constructor() {
    const w = world();
    const n = FAR.res;
    const max = new Float32Array(w.far);
    const min = new Float32Array(w.far);
    const step = Math.round(this.cell / (NEAR.size / NEAR.res));
    const inner = NEAR.res / step;
    const first = (n - inner) / 2;
    for (let j = 0; j < NEAR.res; j++)
      for (let i = 0; i < NEAR.res; i++) {
        const k = (first + Math.floor(j / step)) * n + first + Math.floor(i / step);
        const h = w.near[j * NEAR.res + i];
        if (h > max[k]) max[k] = h;
        if (h < min[k]) min[k] = h;
      }
    this.max.push(max);
    this.min.push(min);
    for (let m = n / 2; m >= 1; m /= 2) {
      const [a, b] = [this.max.at(-1)!, this.min.at(-1)!];
      const [p, q] = [new Float32Array(m * m), new Float32Array(m * m)];
      for (let j = 0; j < m; j++)
        for (let i = 0; i < m; i++) {
          const k = j * 2 * (m * 2) + i * 2;
          p[j * m + i] = Math.max(a[k], a[k + 1], a[k + m * 2], a[k + m * 2 + 1]);
          q[j * m + i] = Math.min(b[k], b[k + 1], b[k + m * 2], b[k + m * 2 + 1]);
        }
      this.max.push(p);
      this.min.push(q);
    }
  }

  /** Fills `box` with the height range over its footprint. */
  span(box: Box3) {
    const width = box.max.x - box.min.x;
    let level = 0;
    while (this.cell * 2 ** level < width && level < this.max.length - 1) level++;
    const n = FAR.res >> level;
    const cell = this.cell * 2 ** level;
    const at = (v: number) => Math.min(n - 1, Math.max(0, Math.floor((v + FAR.size / 2) / cell)));
    let hi = -Infinity;
    let lo = Infinity;
    // One cell of margin, because the surface is a smoothed version of the samples.
    const pad = this.cell;
    for (let j = at(box.min.z - pad); j <= at(box.max.z + pad); j++)
      for (let i = at(box.min.x - pad); i <= at(box.max.x + pad); i++) {
        hi = Math.max(hi, this.max[level][j * n + i]);
        lo = Math.min(lo, this.min[level][j * n + i]);
      }
    box.min.y = lo;
    box.max.y = hi;
  }
}

let relief: Relief | null = null;

export class Clipmap {
  readonly geometry = new InstancedBufferGeometry();
  private blocks: number;
  private data: Float32Array;
  private attribute: InstancedBufferAttribute;
  private frustum = new Frustum();
  private matrix = new Matrix4();
  private box = new Box3();
  private start: number;

  /** `cells` per side of each grid, a multiple of 128. `start` leaves out the finest levels. */
  constructor(cells: number, start = 0) {
    relief ??= new Relief();
    this.blocks = cells / BLOCK;
    this.start = start;
    const n = BLOCK + LIP + 1;
    const corner = new Float32Array(n * n * 3);
    for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) corner.set([i - LIP, 0, j - LIP], (j * n + i) * 3);
    const index: number[] = [];
    for (let j = 0; j < n - 1; j++)
      for (let i = 0; i < n - 1; i++) {
        const a = j * n + i;
        // Alternate the diagonal, which keeps ridges from looking like saw teeth.
        if ((i + j) % 2) index.push(a, a + n, a + 1, a + 1, a + n, a + n + 1);
        else index.push(a, a + n, a + n + 1, a, a + n + 1, a + 1);
      }
    this.geometry.setAttribute('position', new BufferAttribute(corner, 3));
    this.geometry.setIndex(index);
    this.data = new Float32Array(LEVELS * this.blocks ** 2 * 4);
    this.attribute = new InstancedBufferAttribute(this.data, 4).setUsage(DynamicDrawUsage);
    this.geometry.setAttribute('block', this.attribute);
    this.geometry.instanceCount = 0;
  }

  /** Half the width of a level, metres. */
  reach(level: number) {
    return (this.blocks * BLOCK * FINEST * 2 ** level) / 2;
  }

  /** Chooses the blocks a camera can see. `sea` keeps ground that is entirely under water. */
  update(camera: PerspectiveCamera, x: number, z: number, sea = false) {
    this.matrix.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    this.frustum.setFromProjectionMatrix(this.matrix, WebGLCoordinateSystem, camera.reversedDepth);
    const { blocks, data, box } = this;
    const quarter = blocks / 4;
    let count = 0;
    for (let level = this.start; level < LEVELS; level++) {
      const cell = FINEST * 2 ** level;
      const snap = cell * 2;
      const ox = Math.floor(x / snap) * snap - (blocks / 2) * BLOCK * cell;
      const oz = Math.floor(z / snap) * snap - (blocks / 2) * BLOCK * cell;
      for (let bz = 0; bz < blocks; bz++)
        for (let bx = 0; bx < blocks; bx++) {
          if (level > this.start && bx >= quarter && bx < blocks - quarter && bz >= quarter && bz < blocks - quarter) continue;
          const wx = ox + bx * BLOCK * cell;
          const wz = oz + bz * BLOCK * cell;
          const [lx, lz] = [bx === 0 ? LIP : 0, bz === 0 ? LIP : 0];
          box.min.set(wx - lx * cell, 0, wz - lz * cell);
          box.max.set(wx + BLOCK * cell, 0, wz + BLOCK * cell);
          relief!.span(box);
          if (!sea && box.max.y < -3) continue;
          const far = Math.max(Math.abs(wx - x), Math.abs(wz - z)) + BLOCK * cell;
          box.min.y -= Math.max(0, far * 1.42 - FLAT_RANGE) ** 2 / 1.272e7 + 5;
          box.max.y += 5;
          if (!this.frustum.intersectsBox(box)) continue;
          // The sign of the cell size says whether a side needs its lip.
          data.set([wx, wz, lx ? -cell : cell, lz ? -1 : 1], count++ * 4);
        }
    }
    this.geometry.instanceCount = count;
    this.attribute.clearUpdateRanges();
    this.attribute.addUpdateRange(0, count * 4);
    this.attribute.needsUpdate = true;
  }

  dispose() {
    this.geometry.dispose();
  }
}

/**
 * Vertex position on the clipmap. Towards the edge of each level the odd vertices
 * slide onto their even neighbours, until it matches the coarser level outside.
 * Needs HEIGHT_GLSL, and defines `spot` (world position) and `cellSize`.
 */
export const CLIPMAP_PARS = /* glsl */ `
  attribute vec4 block;
  uniform vec2 uClipCentre;
  uniform float uClipCells;`;
export const CLIPMAP_VERTEX = /* glsl */ `
  float cellSize = abs(block.z);
  vec2 g = max(position.xz, vec2(block.z < 0. ? -${LIP}. : 0., block.w < 0. ? -${LIP}. : 0.));
  vec2 flat2 = block.xy + g * cellSize;
  vec2 fromEye = abs(flat2 - uClipCentre);
  float morph = smoothstep(.68, .92, max(fromEye.x, fromEye.y) / (cellSize * uClipCells * .5));
  flat2 -= fract(g * .5) * 2. * cellSize * morph;
  float lod = max(0., log2(cellSize / ${FINEST}) - 2.);
  float ground = groundHeight(flat2, lod);
  if (morph > 0. && log2(cellSize / ${FINEST}) > 1.5) ground = mix(ground, groundHeight(flat2, lod + 1.), morph);
  vec3 spot = vec3(flat2.x, ground, flat2.y);
  float beyond = max(0., distance(flat2, uClipCentre) - ${FLAT_RANGE}.);
  spot.y -= beyond * beyond / 1.272e7;`;
