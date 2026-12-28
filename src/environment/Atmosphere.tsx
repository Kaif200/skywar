import { useFrame, useThree } from '@react-three/fiber';
import { useEffect, useMemo, useRef } from 'react';
import {
  AdditiveBlending, BackSide, BufferAttribute, BufferGeometry, Color, type DirectionalLight, LineSegments, Mesh, type PerspectiveCamera, ShaderMaterial, SphereGeometry, Vector3,
} from 'three';
import { runtime } from '../game/runtime.ts';
import { useGame } from '../game/store.ts';
import { EFFECT_GLSL, effectUniforms } from '../render/FilmPipeline.ts';
import { LAYER, mirror } from '../render/reflections.ts';
import { AIR_GLSL, CLOUD_BASE } from '../render/worldShading.ts';
import { rand } from '../utils/math.ts';
import { daylight, updateDaylight } from './daylight.ts';

const SKY = /* glsl */ `
  varying vec3 vDir;
  ${AIR_GLSL}
  uniform vec3 uSunDir, uMoonDir, uSunDisc;
  uniform float uMirrored;
  float hash(vec3 p) { p = fract(p * .3183099 + .1); p *= 17.; return fract(p.x * p.y * p.z * (p.x + p.y + p.z)); }
  void main() {
    vec3 d = normalize(vDir);
    vec3 c = skyRadiance(d);
    float up = smoothstep(-.01, .05, d.y);

    // Stars, with a few bright ones and a faint band across the sky.
    if (uNight > .02) {
      vec3 q = d * 210., cell = floor(q);
      float s = hash(cell), size = hash(cell + 3.7);
      float shine = smoothstep(.985, 1., s) * smoothstep(.42, .05, length(fract(q) - .5));
      float twinkle = .7 + .3 * sin(uTime * (3. + 5. * size) + s * 900.);
      vec3 tint = mix(vec3(1., .82, .66), vec3(.7, .82, 1.), size);
      float band = exp(-pow(dot(d, normalize(vec3(.45, .3, -.84))) * 3.6, 2.));
      float dust = textureLod(uCloudMap, d.xz * .8 + d.y * .3, 1.).a * textureLod(uCloudMap, d.zx * 1.7, 1.).a;
      c += (shine * tint * twinkle * (.02 + .16 * pow(size, 9.)) + band * dust * vec3(.0052, .0056, .0074)) * uNight * up;
    }

    // Thin high ice clouds, combed out by the wind.
    float high = 0.;
    if (d.y > .02) {
      vec2 p = (cameraPosition.xz + d.xz / d.y * 8600.) / 52000.;
      high = textureLod(uCloudMap, p + uCloudDrift / 90000., 0.).b * smoothstep(.02, .22, d.y);
      float s = max(dot(d, uLightDir), 0.);
      vec3 lit = uLight * (.045 + .1 * pow(s, 6.) + .3 * pow(s, 60.)) + uAmbient * .5;
      c = mix(c, lit, high * .42);
    }

    // The sun, darker towards its edge, and the moon with its seas.
    float ds = length(d - uSunDir) / .0062;
    if (ds < 1.) c += uSunDisc * (1. - .55 * (1. - sqrt(1. - ds * ds))) * smoothstep(1., .9, ds) * (1. - high * .5);
    vec3 m = d - uMoonDir;
    float dm = length(m) / .0105;
    if (dm < 1. && uMoonDir.y > -.05) {
      vec3 side = normalize(cross(uMoonDir, vec3(0., 1., 0.))), top = cross(side, uMoonDir);
      vec2 st = vec2(dot(m, side), dot(m, top)) / .0105;
      vec3 n = vec3(st, sqrt(max(0., 1. - dot(st, st))));
      float seas = textureLod(uCloudMap, n.xy * .06 + .21, 0.).a, pits = textureLod(uCloudMap, n.xy * .3 + .6, 0.).a;
      float face = (.55 + .45 * n.z) * mix(.45, 1., smoothstep(.34, .62, seas * .75 + pits * .25));
      c = mix(c, vec3(1., .96, .88) * face * 1.5, smoothstep(1., .94, dm) * smoothstep(-.02, .06, uMoonDir.y) * smoothstep(0., .4, uNight));
    }
    c += uFlash * vec3(.3, .36, .5) * (.3 + .7 * up);

    // Reflections are drawn without the marched clouds, so paint simple ones.
    if (uMirrored > .5) c = paintedClouds(c, d);
    gl_FragColor = vec4(c, 1.);
  }`;

/** Sky dome, sun, moon and rain. Also moves the clock that all lighting follows. */
export function Atmosphere() {
  const high = useGame((s) => s.settings.quality === 'high');
  const sun = useRef<DirectionalLight>(null);
  const last = useRef<unknown>(null);
  const reversed = useThree((s) => s.gl.capabilities.reversedDepthBuffer);

  const dome = useMemo(() => {
    const material = new ShaderMaterial({
      side: BackSide, depthWrite: false, fog: false,
      uniforms: { uSunDir: { value: daylight.sunDir }, uMoonDir: { value: daylight.moonDir }, uSunDisc: { value: new Color() }, uMirrored: { value: 0 } },
      vertexShader: /* glsl */ `
        varying vec3 vDir;
        void main() {
          vDir = position;
          gl_Position = projectionMatrix * vec4(mat3(viewMatrix) * position, 1.);
          // Sit exactly on the far plane, behind everything else.
          gl_Position.z = ${reversed ? '0.' : 'gl_Position.w * .999999'};
        }`,
      fragmentShader: SKY,
    });
    const mesh = new Mesh(new SphereGeometry(100, 48, 32), material);
    mesh.frustumCulled = false;
    mesh.renderOrder = 100;
    mesh.onBeforeRender = (_r, _s, camera) => {
      material.uniforms.uMirrored.value = camera === mirror.camera ? 1 : 0;
      material.uniformsNeedUpdate = true;
    };
    return { mesh, material };
  }, [reversed]);
  useEffect(
    () => () => {
      dome.material.dispose();
      dome.mesh.geometry.dispose();
    },
    [dome],
  );
  useEffect(() => sun.current?.layers.enableAll(), [high]);

  useFrame(({ camera }, dt) => {
    const { sim } = runtime;
    updateDaylight(sim.hour, sim.weather, camera.position.y, dt, last.current !== sim);
    last.current = sim;
    const d = daylight;
    (dome.material.uniforms.uSunDisc.value as Color).copy(d.sunDir === d.lightDir || d.night < 0.5 ? d.light : new Color(0, 0, 0)).multiplyScalar(140 * (1 - d.overcast));
    const light = sun.current;
    if (!light) return;
    const p = sim.flight.position;
    light.position.copy(p).addScaledVector(d.lightDir, 120);
    light.target.position.copy(p);
    light.target.updateMatrixWorld();
    light.color.copy(d.light);
  });

  return (
    <>
      <primitive object={dome.mesh} />
      {/* This shadow map only has to cover the player's jet and the ground just under it. */}
      <directionalLight
        key={String(high)}
        ref={sun}
        intensity={1}
        castShadow
        shadow-mapSize={high ? [2048, 2048] : [1024, 1024]}
        shadow-camera-left={-17} shadow-camera-right={17} shadow-camera-top={17} shadow-camera-bottom={-17}
        shadow-camera-near={10} shadow-camera-far={420} shadow-bias={-0.0004} shadow-normalBias={0.03} shadow-radius={2}
      />
      <Rain />
    </>
  );
}

const DROPS = 1400;

/** Streaks along the airflow, in a box that wraps around the camera. */
function Rain() {
  const parts = useMemo(() => {
    const geometry = new BufferGeometry();
    const seed = new Float32Array(DROPS * 6);
    const end = new Float32Array(DROPS * 2);
    for (let i = 0; i < DROPS; i++) {
      const p = [rand(0, 1), rand(0, 1), rand(0, 1)];
      seed.set([...p, ...p], i * 6);
      end.set([0, 1], i * 2);
    }
    geometry.setAttribute('position', new BufferAttribute(seed, 3));
    geometry.setAttribute('end', new BufferAttribute(end, 1));
    const material = new ShaderMaterial({
      transparent: true, depthTest: false, depthWrite: false, blending: AdditiveBlending, fog: false,
      uniforms: { ...effectUniforms, uFlow: { value: new Vector3() }, uShift: { value: new Vector3() }, uBright: { value: 0 } },
      vertexShader: /* glsl */ `
        attribute float end; uniform vec3 uFlow, uShift; varying float vEnd, vZ;
        void main() {
          vec3 box = vec3(56., 36., 56.);
          vec3 p = (fract(position + uShift / box - cameraPosition / box) - .5) * box;
          p += uFlow * end * .012;
          vec4 v = vec4(mat3(viewMatrix) * p, 1.);
          vEnd = end; vZ = -v.z;
          gl_Position = projectionMatrix * v;
        }`,
      fragmentShader: /* glsl */ `
        varying float vEnd, vZ; ${EFFECT_GLSL} uniform float uBright;
        void main() {
          if (behind() < vZ) discard;
          gl_FragColor = vec4(vec3(.8, .92, 1.) * uBright * (1. - vEnd) * smoothstep(1.5, 5., vZ) * smoothstep(28., 14., vZ), 1.);
        }`,
    });
    const mesh = new LineSegments(geometry, material);
    mesh.frustumCulled = false;
    mesh.layers.set(LAYER.effects);
    return { mesh, material, geometry };
  }, []);
  useEffect(
    () => () => {
      parts.geometry.dispose();
      parts.material.dispose();
    },
    [parts],
  );
  const flow = useMemo(() => new Vector3(), []);
  const camera = useThree((s) => s.camera) as PerspectiveCamera;

  useFrame((_, dt) => {
    const wet = daylight.wetness * daylight.overcast;
    parts.mesh.visible = wet > 0.3 && camera.position.y < CLOUD_BASE + 500;
    if (!parts.mesh.visible) return;
    const u = parts.material.uniforms;
    flow.set(daylight.wind, -26, daylight.wind * 0.3);
    (u.uShift.value as Vector3).addScaledVector(flow, runtime.isPaused ? 0 : Math.min(dt, 0.05));
    // Streaks lie along the drops' path as seen from the moving jet.
    (u.uFlow.value as Vector3).copy(runtime.sim.flight.velocity).negate().add(flow);
    u.uBright.value = (daylight.ambient.g * 0.55 + daylight.flash * 0.4) * wet;
  });
  return <primitive object={parts.mesh} />;
}
