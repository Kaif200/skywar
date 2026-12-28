import { useFrame } from '@react-three/fiber';
import { useEffect, useMemo } from 'react';
import {
  AdditiveBlending, BoxGeometry, DynamicDrawUsage, Group, InstancedBufferAttribute, InstancedBufferGeometry, InstancedMesh, LatheGeometry, Mesh, MeshStandardMaterial,
  Object3D, ShaderMaterial, Vector2, Vector3,
} from 'three';
import { jetModel, type JetPose, JetRig, jetRigs } from '../aircraft/jetRig.ts';
import { AIRCRAFT, HOSTILE_LIVERY, LIVERIES } from '../aircraft/specs.ts';
import { restingMotion } from '../aircraft/surfaces.ts';
import { daylight } from '../environment/daylight.ts';
import { runtime } from '../game/runtime.ts';
import { EFFECT_GLSL, effectUniforms } from '../render/FilmPipeline.ts';
import { LAYER } from '../render/reflections.ts';
import { AIR_GLSL } from '../render/worldShading.ts';
import { clamp, clamp01, rand, smoothstep, wrapAngle } from '../utils/math.ts';
import type { Enemy } from './combat.ts';
import { glowUniform, ParticleSystem, updateGlow } from './particles.ts';
import { Plumes } from './plumes.ts';
import { VortexPair } from './vortices.ts';

const ENEMY_SCALE = { drone: 0.86, fighter: 1.15, ace: 1.2, bomber: 2.3, pilot: 1 };
const MAX_TRACERS = 400;

/** Glowing rounds, stretched along their path and never thinner than a pixel or so. */
class Tracers {
  mesh: Mesh<InstancedBufferGeometry, ShaderMaterial>;
  private from = new InstancedBufferAttribute(new Float32Array(MAX_TRACERS * 3), 3).setUsage(DynamicDrawUsage);
  private to = new InstancedBufferAttribute(new Float32Array(MAX_TRACERS * 4), 4).setUsage(DynamicDrawUsage);

  constructor() {
    const box = new BoxGeometry(2, 1, 0).translate(0, 0.5, 0);
    const g = new InstancedBufferGeometry();
    g.index = box.index;
    g.setAttribute('position', box.getAttribute('position'));
    g.setAttribute('aFrom', this.from);
    g.setAttribute('aTo', this.to);
    const material = new ShaderMaterial({
      // Without premultiplied alpha, three.js would scale the light by the zero alpha written below.
      transparent: true, premultipliedAlpha: true, depthTest: false, depthWrite: false, fog: false, blending: AdditiveBlending, side: 2,
      uniforms: { ...effectUniforms, uGlow: glowUniform },
      vertexShader: /* glsl */ `
        attribute vec3 aFrom; attribute vec4 aTo; varying vec2 vAt; varying float vZ, vHostile;
        void main() {
          vec3 p = mix(aFrom, aTo.xyz, position.y), along = normalize(aTo.xyz - aFrom);
          vec3 side = normalize(cross(along, p) + 1e-5);
          p += side * position.x * max(.13, length(p) * .0011);
          vAt = position.xy; vHostile = aTo.w;
          vec4 v = vec4(mat3(viewMatrix) * p, 1.);
          vZ = -v.z;
          gl_Position = projectionMatrix * v;
        }`,
      fragmentShader: /* glsl */ `
        varying vec2 vAt; varying float vZ, vHostile; uniform float uGlow; ${EFFECT_GLSL}
        void main() {
          if (behind() < vZ) discard;
          float a = exp(-vAt.x * vAt.x * 5.) * smoothstep(0., .8, vAt.y) * smoothstep(1., .96, vAt.y);
          gl_FragColor = vec4(mix(vec3(1., .72, .3), vec3(1., .3, .16), vHostile) * a * uGlow * 1.7, 0.);
        }`,
    });
    this.mesh = new Mesh(g, material);
    this.mesh.frustumCulled = false;
    this.mesh.layers.set(LAYER.effects);
    this.mesh.renderOrder = 8;
  }

  update(eye: Vector3) {
    const { bullets } = runtime.sim.combat;
    const n = Math.min(bullets.length, MAX_TRACERS);
    for (let i = 0; i < n; i++) {
      const { position: p, velocity: v, hostile } = bullets[i];
      const x = p.x - eye.x, y = p.y - eye.y, z = p.z - eye.z;
      this.from.setXYZ(i, x - v.x * 0.016, y - v.y * 0.016, z - v.z * 0.016);
      this.to.setXYZW(i, x, y, z, hostile ? 1 : 0);
    }
    this.mesh.geometry.instanceCount = n;
    this.mesh.visible = n > 0;
    this.from.needsUpdate = this.to.needsUpdate = true;
  }

  dispose() {
    this.mesh.geometry.dispose();
    this.mesh.material.dispose();
  }
}

/** The cone of cloud that forms round a jet close to the speed of sound. */
function vapourCone() {
  const points = Array.from({ length: 15 }, (_, i) => {
    const t = i / 14;
    return new Vector2(0.12 + 0.88 * Math.sqrt(t), t);
  });
  const geometry = new LatheGeometry(points, 56).rotateX(Math.PI / 2);
  const material = new ShaderMaterial({
    transparent: true, depthTest: false, depthWrite: false, fog: false, side: 2,
    uniforms: { ...effectUniforms, uAmount: { value: 0 } },
    vertexShader: /* glsl */ `
      varying vec3 vOut, vOffset; varying vec2 vAt; varying float vZ;
      void main() {
        vec4 world = modelMatrix * vec4(position, 1.);
        vOffset = world.xyz - cameraPosition; vOut = mat3(modelMatrix) * normal; vAt = uv;
        vec4 v = viewMatrix * world; vZ = -v.z;
        gl_Position = projectionMatrix * v;
      }`,
    fragmentShader: /* glsl */ `
      varying vec3 vOut, vOffset; varying vec2 vAt; varying float vZ; uniform float uAmount;
      ${AIR_GLSL} ${EFFECT_GLSL}
      void main() {
        vec3 view = normalize(vOffset);
        float facing = abs(dot(normalize(vOut), view));
        float n = textureLod(uCloudMap, vec2(vAt.x * .5, vAt.y * .05 - uTime * .9), 0.).a;
        float a = pow(1. - facing, 1.4) * smoothstep(0., .3, vAt.y) * smoothstep(1., .72, vAt.y) * (.35 + 1.1 * n);
        a = clamp(a * uAmount * .55 * clamp((behind() - vZ) / 1.5, 0., 1.), 0., .6);
        vec3 c = uLight * sunVisibility(cameraPosition + vOffset) * (.2 + .6 * pow(max(0., dot(view, uLightDir)), 6.)) + uAmbient;
        gl_FragColor = vec4(c, a);
      }`,
  });
  const mesh = new Mesh(geometry, material);
  mesh.layers.set(LAYER.effects);
  mesh.renderOrder = 9;
  mesh.frustumCulled = false;
  return mesh;
}

/** Everybody else in the sky. Jets are built when first needed and kept for the next one. */
class Traffic {
  group = new Group();
  private free = new Map<string, JetRig[]>();
  private flying = new Map<Enemy, { rig: JetRig; key: string; pose: JetPose; heading: number }>();

  update(dt: number) {
    const { enemies } = runtime.sim.combat;
    for (const [e, f] of this.flying)
      if (!enemies.includes(e)) {
        f.rig.shown = f.rig.group.visible = false;
        jetRigs.delete(f.rig);
        this.free.set(f.key, [...(this.free.get(f.key) ?? []), f.rig]);
        this.flying.delete(e);
      }
    for (const e of enemies) {
      let f = this.flying.get(e);
      if (!f) {
        const spec = e.look ? (AIRCRAFT.find((a) => a.id === e.look!.aircraft) ?? AIRCRAFT[0]) : AIRCRAFT[e.kind === 'bomber' ? 1 : e.kind === 'fighter' ? 2 : e.id % 2 ? 1 : 0];
        const livery = LIVERIES.find((l) => l.id === e.look?.livery) ?? HOSTILE_LIVERY;
        const key = `${spec.id}/${livery.id}`;
        const rig = this.free.get(key)?.pop() ?? new JetRig(spec, livery);
        this.group.add(rig.group);
        jetRigs.add(rig);
        f = { rig, key, pose: { ...restingMotion(), missiles: 2 }, heading: e.heading };
        this.flying.set(e, f);
      }
      const { rig, pose } = f;
      rig.group.visible = rig.shown = !e.hidden;
      rig.group.position.copy(e.position);
      rig.group.quaternion.copy(e.quaternion);
      rig.group.scale.setScalar(ENEMY_SCALE[e.kind]);
      pose.speed = e.speed;
      if (e.look) Object.assign(pose, e.look.pose);
      else {
        const rate = dt > 0 ? wrapAngle(e.heading - f.heading) / dt : 0;
        f.heading = e.heading;
        pose.roll = clamp(rate * 1.6 - e.bank * 0.5, -1, 1);
        pose.gLoad = Math.min(8, 1 / Math.max(0.12, Math.cos(e.bank)));
        pose.pitch = clamp((pose.gLoad - 1) / 5, 0, 1);
        pose.alpha = pose.gLoad * 0.03;
        pose.afterburner = e.state === 'evade' || (e.state === 'attack' && e.speed > e.profile.speed * 1.05);
        pose.throttle = e.state === 'dying' ? 0 : 0.8;
        pose.airbrake = false;
      }
      rig.update(dt, pose);
    }
  }

  dispose() {
    for (const f of this.flying.values()) f.rig.dispose();
    for (const list of this.free.values()) for (const r of list) r.dispose();
  }
}

export function Effects() {
  const parts = useMemo(() => {
    const missile = jetModel(AIRCRAFT[0], LIVERIES[0]).missile;
    const missiles = new InstancedMesh(missile, new MeshStandardMaterial({ vertexColors: missile.hasAttribute('color'), roughness: 0.4, metalness: 0.2 }), 32);
    missiles.frustumCulled = false;
    missiles.count = 0;
    return {
      particles: new ParticleSystem(), plumes: new Plumes(), tracers: new Tracers(), traffic: new Traffic(), cone: vapourCone(), missiles,
      vortices: new Map<JetRig, VortexPair>(), wakes: new Group(),
      flares: [] as { p: Vector3; v: Vector3; life: number }[],
      sim: null as unknown, clock: 0,
    };
  }, []);
  const o = useMemo(() => new Object3D(), []);
  const v = useMemo(() => new Vector3(), []);
  const w = useMemo(() => new Vector3(), []);

  useEffect(
    () => () => {
      for (const p of [parts.particles, parts.plumes, parts.tracers, parts.traffic, ...parts.vortices.values()]) p.dispose();
      parts.cone.geometry.dispose();
      parts.cone.material.dispose();
      parts.missiles.dispose();
      parts.missiles.material.dispose();
    },
    [parts],
  );

  useEffect(() => {
    const { particles, flares } = parts;
    const explode = (position: Vector3, size: number) => {
      particles.emit({ position, life: 0.16, size: [30 * size, 100 * size], alpha: 1, heat: [1, 1] });
      for (let i = 0; i < 38 * size; i++)
        particles.emit({ position, spread: 62 * size, life: 0.9, size: [8 * size, 26 * size], alpha: 0.95, heat: [1, 0.05], smoke: 0.1, drag: 2.2, gravity: -5 });
      for (let i = 0; i < 30 * size; i++)
        particles.emit({ position, spread: 36 * size, life: 3.4, size: [11 * size, 52 * size], alpha: 0.6, heat: [0.4, 0], smoke: 0.12, drag: 1.4, gravity: -3 });
      for (let i = 0; i < 30 * size; i++) particles.emit({ position, spread: 170 * size, life: 1.7, size: [1.5, 0.5], alpha: 1, heat: [1, 0.5], gravity: 30, drag: 0.4 });
    };
    const onEvent: Parameters<typeof runtime.listeners.add>[0] = (e) => {
      if (e.type === 'explosion') explode(e.position, e.size);
      else if (e.type === 'crash') explode(e.position, 1.9);
      else if (e.type === 'gun') particles.emit({ position: e.position, life: 0.05, size: [2.4, 3.6], alpha: 0.7, heat: [0.9, 0.7] });
      else if (e.type === 'hit') for (let i = 0; i < 6; i++) particles.emit({ position: e.position, spread: 45, life: 0.32, size: [1.6, 0.5], alpha: 1, heat: [1, 0.6] });
      else if (e.type === 'flare') flares.push({ p: e.position, v: e.velocity, life: 2.4 });
    };
    runtime.listeners.add(onEvent);
    return () => void runtime.listeners.delete(onEvent);
  }, [parts]);

  useFrame(({ camera }) => {
    const { particles, flares, missiles, cone } = parts;
    const { sim, dt } = runtime;
    if (parts.sim !== sim) {
      parts.sim = sim;
      particles.clear();
      flares.length = 0;
      for (const p of parts.vortices.values()) p.clear();
    }
    const { combat, flight } = sim;
    const eye = camera.position;
    updateGlow();
    parts.traffic.update(dt);
    parts.tracers.update(eye);
    parts.plumes.update(eye);

    // Humid air near the ground and under clouds shows vortices sooner.
    const humidity = clamp01(0.45 + daylight.cover * 0.5 - flight.position.y / 9000);
    for (const [rig, pair] of parts.vortices)
      if (!jetRigs.has(rig)) {
        parts.wakes.remove(pair.mesh);
        pair.dispose();
        parts.vortices.delete(rig);
      }
    for (const rig of jetRigs) {
      let pair = parts.vortices.get(rig);
      if (!pair) {
        pair = new VortexPair();
        parts.vortices.set(rig, pair);
        parts.wakes.add(pair.mesh);
      }
      pair.update(dt, rig, eye, humidity);
    }

    missiles.count = Math.min(combat.missiles.length, 32);
    for (let i = 0; i < missiles.count; i++) {
      const it = combat.missiles[i];
      o.position.copy(it.position);
      // Built nose towards -z, and lookAt turns +z towards the target.
      o.lookAt(v.copy(it.position).sub(it.velocity));
      o.scale.setScalar(1.25);
      o.updateMatrix();
      missiles.setMatrixAt(i, o.matrix);
    }
    missiles.instanceMatrix.needsUpdate = true;

    // Near the speed of sound the air over the wings expands and its water condenses.
    const mach = flight.speed / 340;
    const nearSound = Math.exp(-(((mach - 0.985) / 0.022) ** 2)) * (flight.onGround || flight.crash ? 0 : 1) * smoothstep(0.2, 0.5, humidity);
    cone.visible = nearSound > 0.03 && runtime.camera !== 'cockpit';
    cone.material.uniforms.uAmount.value = nearSound;
    const { length, span } = flight.spec.shape;
    cone.position.set(0, 0.2, -length * 0.06).applyQuaternion(flight.quaternion).add(flight.position);
    cone.quaternion.copy(flight.quaternion);
    cone.scale.set(span * 0.46, span * 0.46, length * 0.3);

    parts.clock += dt;
    if (parts.clock > 0.016) {
      const step = parts.clock;
      parts.clock = 0;
      for (const it of combat.missiles) {
        particles.emit({ position: it.position, velocity: it.velocity, life: 0.05, size: [3.4, 2], alpha: 1, heat: [1, 0.8] });
        for (let k = 0; k < 3; k++)
          particles.emit({ position: v.copy(it.position).addScaledVector(it.velocity, (-step * k) / 3), spread: 1.6, life: 2.4, size: [1.8, 9], alpha: 0.55, heat: [0.25, 0], smoke: 0.75 });
      }
      for (const e of combat.enemies) {
        if (e.hidden) continue;
        const hurt = 1 - e.health / e.profile.health;
        if (e.state === 'dying') {
          particles.emit({ position: e.position, velocity: v.copy(e.velocity).multiplyScalar(0.5), spread: 8, life: 0.45, size: [8, 14], alpha: 0.9, heat: [1, 0.3], smoke: 0.1 });
          for (let k = 0; k < 2; k++) particles.emit({ position: v.copy(e.position).addScaledVector(e.velocity, (-step * k) / 2), spread: 5, life: 3.4, size: [7, 36], alpha: 0.7, heat: [0.35, 0], smoke: 0.09 });
        } else if (hurt > 0.4) particles.emit({ position: e.position, spread: 3, life: 1.9, size: [3, 14], alpha: 0.45 * hurt, smoke: 0.16 });
      }
      for (const f of flares) {
        f.life -= step;
        f.v.y -= 16 * step;
        f.v.multiplyScalar(Math.exp(-0.7 * step));
        f.p.addScaledVector(f.v, step);
        particles.emit({ position: f.p, velocity: f.v, life: 0.09, size: [6, 4], alpha: Math.min(1, f.life), heat: [1, 1] });
        particles.emit({ position: f.p, life: 1.5, size: [1.6, 9], alpha: 0.42, heat: [0.3, 0], smoke: 0.7 });
      }
      for (let i = flares.length - 1; i >= 0; i--) if (flares[i].life <= 0) flares.splice(i, 1);

      if (!flight.crash) {
        const damage = 1 - combat.health / combat.maxHealth;
        const outside = runtime.camera !== 'cockpit';
        if (damage > 0.55 && outside)
          particles.emit({ position: v.set(0, 0.4, 5).applyQuaternion(flight.quaternion).add(flight.position), spread: 3, life: 1.6, size: [2, 13], alpha: 0.6 * damage, smoke: 0.12 });
        // In the hardest turns a sheet of cloud flashes above the wings.
        const pull = smoothstep(5.2, 8.5, flight.gLoad) * humidity;
        if (pull > 0.02 && outside && !flight.onGround)
          for (const side of [-1, 1])
            particles.emit({
              position: v.set(side * span * rand(0.13, 0.32), 0.55, rand(0, 2.4)).applyQuaternion(flight.quaternion).add(flight.position),
              velocity: w.copy(flight.velocity).multiplyScalar(0.93), life: 0.13, size: [2.4, 4.2], alpha: 0.5 * pull, smoke: 0.9,
            });
        // Tyres on touchdown and heavy braking.
        if (flight.onGround && flight.speed > 30 && flight.airbrake)
          particles.emit({ position: v.set(rand(-1.5, 1.5), -1.6, 2).applyQuaternion(flight.quaternion).add(flight.position), spread: 2, life: 1.3, size: [1, 7], alpha: 0.2, smoke: 0.7 });
      }
    }
    // Points are sized in pixels of the picture being drawn, so convert from metres through the lens.
    particles.update(dt, camera.projectionMatrix.elements[5] / 2 / (effectUniforms.uPixel.value.y || 1 / 800));
  });

  return (
    <>
      <primitive object={parts.traffic.group} />
      <primitive object={parts.missiles} />
      <primitive object={parts.plumes.mesh} />
      <primitive object={parts.particles.points} />
      <primitive object={parts.wakes} />
      <primitive object={parts.tracers.mesh} />
      <primitive object={parts.cone} />
    </>
  );
}
