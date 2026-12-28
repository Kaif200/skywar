import { Matrix4, PerspectiveCamera, Plane, type Scene, type Texture, Vector3, Vector4, type WebGLRenderer, type WebGLRenderTarget } from 'three';
import { createTarget } from './gpu.ts';

/** Render layers. Lights are in all of them. */
export const LAYER = {
  /** Drawn in the picture and in reflections. */
  world: 0,
  /** Drawn in the picture only. */
  detail: 1,
  /** Simpler stand-ins, drawn in reflections only. */
  mirror: 2,
  /** Light and smoke, drawn over the finished world. */
  effects: 3,
} as const;

/** Read by every surface that shows reflections. `uMirrorPlane` is height and strength. */
export const mirrorUniforms = {
  uMirror: { value: null as Texture | null },
  uMirrorMatrix: { value: new Matrix4() },
  uMirrorPlane: { value: new Vector4(0, 0, 0, 0) },
};

/** The surface that mirrors the world at the moment, and the camera that looks at it from below. */
export const mirror = {
  height: 0,
  /** 0 for no reflection, for example high above the sea. */
  strength: 0,
  camera: new PerspectiveCamera(),
};
mirror.camera.layers.set(LAYER.world);
mirror.camera.layers.enable(LAYER.mirror);
mirror.camera.matrixAutoUpdate = mirror.camera.matrixWorldAutoUpdate = false;

const UP = new Vector3(0, 1, 0);
const BIAS = new Matrix4().set(0.5, 0, 0, 0.5, 0, 0.5, 0, 0.5, 0, 0, 0.5, 0.5, 0, 0, 0, 1);
const point = new Vector3();
const forward = new Vector3();
const surface = new Plane();

/** Tilts the near plane of a camera so that it cuts exactly along a surface. */
export function clipAlong(camera: PerspectiveCamera, plane: Plane) {
  const p = plane.clone().applyMatrix4(camera.matrixWorldInverse);
  const c = new Vector4(p.normal.x, p.normal.y, p.normal.z, p.constant);
  const e = camera.projectionMatrix.elements;
  const inverse = camera.projectionMatrix.clone().invert();
  const reversed = camera.reversedDepth;
  // The corner of the view furthest behind the new plane must stay inside the depth range.
  const q = new Vector4(Math.sign(c.x), Math.sign(c.y), reversed ? 0 : 1, 1).applyMatrix4(inverse);
  if (reversed) {
    // Depth runs from 1 at the near plane to 0, so near is where w - z reaches zero.
    c.multiplyScalar(-q.z / c.dot(q));
    e[2] = -c.x;
    e[6] = -c.y;
    e[10] = -1 - c.z;
    e[14] = -c.w;
  } else {
    c.multiplyScalar((-2 * q.z) / c.dot(q));
    e[2] = c.x;
    e[6] = c.y;
    e[10] = c.z + 1;
    e[14] = c.w;
  }
  camera.projectionMatrixInverse.copy(camera.projectionMatrix).invert();
}

/** Places the mirrored camera below the surface. Returns false when there is nothing to see. */
export function aimMirror(view: PerspectiveCamera) {
  const { camera: c, height, strength } = mirror;
  const above = view.position.y - height;
  mirrorUniforms.uMirrorPlane.value.set(height, above > 0.3 ? strength : 0, 0, 0);
  if (strength <= 0 || above <= 0.3) return false;
  view.getWorldDirection(forward);
  c.position.set(view.position.x, height - above, view.position.z);
  c.up.set(0, 1, 0).applyQuaternion(view.quaternion).reflect(UP);
  c.lookAt(point.copy(c.position).add(forward.reflect(UP)));
  c.updateMatrix();
  c.matrixWorld.copy(c.matrix);
  c.matrixWorldInverse.copy(c.matrixWorld).invert();
  Object.assign(c, { fov: view.fov, near: view.near, far: view.far, aspect: view.aspect, _reversedDepth: view.reversedDepth });
  c.projectionMatrix.copy(view.projectionMatrix);
  mirrorUniforms.uMirrorMatrix.value.copy(BIAS).multiply(c.projectionMatrix).multiply(c.matrixWorldInverse);
  // Keep a sliver from below the surface, so that waves do not open a gap at the shore.
  clipAlong(c, surface.set(UP, -(height - 0.4)));
  return true;
}

/**
 * Planar reflection: the world drawn once more from a camera mirrored below a
 * flat surface. The sea, wet runways and the carrier deck read the result.
 */
export class PlanarReflection {
  private target: WebGLRenderTarget | null = null;
  private scale: number;

  constructor(scale: number) {
    this.scale = scale;
  }

  resize(width: number, height: number) {
    this.target?.dispose();
    this.target = createTarget(width * this.scale, height * this.scale, { depthBuffer: true });
    mirrorUniforms.uMirror.value = this.target.texture;
  }

  render(renderer: WebGLRenderer, scene: Scene, view: PerspectiveCamera) {
    if (!aimMirror(view) || !this.target) return;
    renderer.setRenderTarget(this.target);
    renderer.clear();
    renderer.render(scene, mirror.camera);
  }

  dispose() {
    this.target?.dispose();
    mirrorUniforms.uMirror.value = null;
  }
}
