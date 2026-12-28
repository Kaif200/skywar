import { BackSide, Color, Mesh, PMREMGenerator, Scene, ShaderMaterial, SphereGeometry, Vector3, type WebGLRenderer, type WebGLRenderTarget } from 'three';
import { daylight } from '../environment/daylight.ts';
import { SKY_LOOKUP } from './atmosphere.ts';
import { worldUniforms } from './worldShading.ts';

/**
 * Image-based light. The sky is rendered into a small cube with ground below it
 * and blurred for every roughness, so that metal reflects the actual sky and
 * shaded sides pick up its colour. It is redone only when the light has changed.
 */
export class EnvironmentLight {
  private pmrem: PMREMGenerator;
  private scene = new Scene();
  private target: WebGLRenderTarget | null = null;
  private material: ShaderMaterial;
  private last = { dir: new Vector3(0, 0, 0), light: 0, overcast: -1, cover: -1, flash: 0 };

  constructor(renderer: WebGLRenderer) {
    this.pmrem = new PMREMGenerator(renderer);
    this.material = new ShaderMaterial({
      side: BackSide, depthWrite: false, depthTest: false, toneMapped: false, fog: false,
      uniforms: { uSkyView: worldUniforms.uSkyView, uGround: { value: new Color() }, uCloud: { value: new Color() }, uCover: { value: 0 } },
      vertexShader: 'varying vec3 vDir; void main(){ vDir = position; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.); }',
      fragmentShader: /* glsl */ `
        varying vec3 vDir;
        uniform vec3 uGround, uCloud; uniform float uCover;
        ${SKY_LOOKUP}
        void main() {
          vec3 d = normalize(vDir);
          vec3 c = skyRadiance(vec3(d.x, max(d.y, .004), d.z));
          c = mix(c, uCloud, uCover * smoothstep(.02, .3, d.y));
          gl_FragColor = vec4(mix(uGround, c, smoothstep(-.09, .01, d.y)), 1.);
        }`,
    });
    this.scene.add(new Mesh(new SphereGeometry(10, 48, 32), this.material));
  }

  update(scene: Scene) {
    const d = daylight;
    const last = this.last;
    const light = d.light.g + d.ambient.g;
    if (
      this.target && last.dir.dot(d.sunDir) > 0.99997 && Math.abs(last.light - light) < 0.03 * light &&
      Math.abs(last.overcast - d.overcast) < 0.02 && Math.abs(last.cover - d.cover) < 0.02 && Math.abs(last.flash - d.flash) < 0.25
    )
      return;
    Object.assign(last, { light, overcast: d.overcast, cover: d.cover, flash: d.flash });
    last.dir.copy(d.sunDir);
    const u = this.material.uniforms;
    const down = Math.max(0, d.lightDir.y) / Math.PI;
    (u.uGround.value as Color).setRGB(
      0.085 * (d.light.r * down + d.ambient.r), 0.1 * (d.light.g * down + d.ambient.g), 0.095 * (d.light.b * down + d.ambient.b),
    );
    (u.uCloud.value as Color).copy(d.light).multiplyScalar(0.07 + 0.09 * Math.max(0, d.lightDir.y)).add(d.ambient).addScalar(d.flash * 0.8);
    u.uCover.value = d.cover * 0.55 * (1 - d.overcast);
    const next = this.pmrem.fromScene(this.scene, 0, 0.1, 100, { size: 128 });
    scene.environment = next.texture;
    this.target?.dispose();
    this.target = next;
  }

  dispose() {
    this.target?.dispose();
    this.pmrem.dispose();
    this.material.dispose();
  }
}
