import {
  BufferAttribute, BufferGeometry, ClampToEdgeWrapping, HalfFloatType, type IUniform, LinearFilter, Mesh, OrthographicCamera, RGBAFormat,
  type RenderTargetOptions, ShaderMaterial, type WebGLRenderer, WebGLRenderTarget,
} from 'three';

const TRIANGLE = new BufferGeometry();
TRIANGLE.setAttribute('position', new BufferAttribute(new Float32Array([-1, -1, 0, 3, -1, 0, -1, 3, 0]), 3));
const CAMERA = new OrthographicCamera(-1, 1, 1, -1, 0, 1);

/** An HDR texture that shaders can draw into. */
export const createTarget = (width: number, height: number, options: RenderTargetOptions = {}) =>
  new WebGLRenderTarget(Math.max(1, Math.round(width)), Math.max(1, Math.round(height)), {
    type: HalfFloatType, format: RGBAFormat, minFilter: LinearFilter, magFilter: LinearFilter,
    wrapS: ClampToEdgeWrapping, wrapT: ClampToEdgeWrapping, depthBuffer: false, generateMipmaps: false, ...options,
  });

/** A fragment shader run over a whole target. `vUv` is 0..1 across it. */
export class ScreenPass {
  material: ShaderMaterial;
  private mesh: Mesh;

  constructor(fragmentShader: string, uniforms: Record<string, IUniform>, options: Partial<ShaderMaterial> = {}) {
    this.material = new ShaderMaterial({
      uniforms,
      vertexShader: 'varying vec2 vUv; void main(){ vUv = position.xy * .5 + .5; gl_Position = vec4(position.xy, 0., 1.); }',
      fragmentShader,
      depthTest: false,
      depthWrite: false,
      toneMapped: false,
      fog: false,
      ...options,
    });
    this.mesh = new Mesh(TRIANGLE, this.material);
    this.mesh.frustumCulled = false;
  }

  get uniforms() {
    return this.material.uniforms;
  }

  render(renderer: WebGLRenderer, target: WebGLRenderTarget | null, layer = 0) {
    const auto = renderer.autoClear;
    renderer.autoClear = false;
    renderer.setRenderTarget(target, layer);
    renderer.render(this.mesh, CAMERA);
    renderer.autoClear = auto;
  }

  dispose() {
    this.material.dispose();
  }
}
