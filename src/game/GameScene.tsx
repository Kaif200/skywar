import { Canvas, useFrame, useThree } from '@react-three/fiber';
import { useEffect, useMemo, useRef, type RefObject } from 'react';
import { type Group, type Mesh, type MeshBasicMaterial, type PerspectiveCamera, type Vector3 } from 'three';
import { Cockpit } from '../aircraft/Cockpit.tsx';
import { type JetPose, JetRig, jetRigs } from '../aircraft/jetRig.ts';
import { aircraftById, LIVERIES } from '../aircraft/specs.ts';
import { restingMotion } from '../aircraft/surfaces.ts';
import { Effects } from '../combat/Effects.tsx';
import { daylight } from '../environment/daylight.ts';
import { City } from '../city/City.tsx';
import { Atmosphere } from '../environment/Atmosphere.tsx';
import { Ocean } from '../environment/Ocean.tsx';
import { Airbase, Carrier } from '../environment/Structures.tsx';
import { Terrain } from '../environment/Terrain.tsx';
import { Trees } from '../environment/Trees.tsx';
import { obstacleHeight } from '../environment/world.ts';
import { drawHud } from '../hud/hudRenderer.ts';
import type { FlightModel } from '../physics/flightModel.ts';
import { film } from '../render/filmState.ts';
import { FilmStage } from '../render/FilmStage.tsx';
import { DEG } from '../utils/math.ts';
import { CameraDirector, OPENING } from './cameraDirector.ts';
import { runtime } from './runtime.ts';
import type { Simulation } from './simulation.ts';
import { useGame } from './store.ts';

export function GameScene() {
  const hud = useRef<HTMLCanvasElement>(null);
  const quality = useGame((s) => s.settings.quality);
  return (
    <div className="absolute inset-0">
      <Canvas
        key={quality}
        flat
        shadows="percentage"
        dpr={[1, 2]}
        camera={{ fov: 62, near: 0.5, far: 150000 }}
        gl={{ antialias: false, alpha: false, stencil: false, depth: false, reversedDepthBuffer: true, powerPreference: 'high-performance' }}
      >
        {/* The driver is first, so everything below it renders the state it just computed. */}
        <Driver />
        <Atmosphere />
        <Terrain />
        <Ocean />
        <City high={quality === 'high'} />
        <Trees />
        <Airbase />
        <Carrier />
        <Player />
        <Effects />
        <Rings />
        <HudPainter canvas={hud} />
        <FilmStage />
      </Canvas>
      <canvas ref={hud} className="pointer-events-none absolute inset-0 h-full w-full" />
    </div>
  );
}

/** The nearest opponent, which the director likes to have in the background. */
function nearestFoe(sim: Simulation): Vector3 | null {
  const { enemies, target } = sim.combat;
  if (target) return target.position;
  let best: Vector3 | null = null;
  for (const e of enemies)
    if (e.state !== 'dying' && !e.hidden && !e.friendly && (!best || e.position.distanceToSquared(sim.flight.position) < best.distanceToSquared(sim.flight.position))) best = e.position;
  return best;
}

/** Steps the simulation and positions the camera. */
function Driver() {
  const director = useMemo(() => new CameraDirector(), []);
  const wasShot = useRef(false);

  useFrame(({ camera }, dt) => {
    runtime.tick(dt);
    const { sim } = runtime;
    const cam = camera as PerspectiveCamera;
    const menu = sim.options.mode === 'attract';
    director.update(runtime.dt, {
      flight: sim.flight, mode: runtime.camera, scene: menu ? 'menu' : sim.outcome || sim.downed ? 'over' : 'flight',
      elapsed: sim.elapsed, shake: sim.shake, foe: menu ? null : nearestFoe(sim), ground: obstacleHeight,
    });
    cam.position.copy(director.position);
    cam.quaternion.copy(director.quaternion);
    cam.fov = director.fov;
    // The menu column covers the left of the picture, so the jet is framed right of it.
    if (menu && cam.aspect > 1.1) cam.rotateY(Math.atan(Math.tan((cam.fov * DEG) / 2) * cam.aspect * 0.34));
    film.cut ||= director.cut;
    film.bars = useGame.getState().settings.bars ? director.bars : 0;
    film.focus = director.focus;
    film.aperture = director.aperture;

    const shot = import.meta.env.DEV ? (window as { shot?: { eye: number[]; at: number[]; fov?: number } }).shot : undefined;
    if (shot) {
      cam.position.set(shot.eye[0], shot.eye[1], shot.eye[2]);
      cam.up.set(0, 1, 0);
      cam.lookAt(shot.at[0], shot.at[1], shot.at[2]);
      cam.fov = shot.fov ?? 55;
      film.bars = film.aperture = 0;
    }
    if (import.meta.env.DEV) {
      film.cut ||= !!shot !== wasShot.current;
      wasShot.current = !!shot;
      Object.assign(window, { director });
    }
    cam.updateProjectionMatrix();
    cam.updateMatrixWorld();
  }, -1000);
  return null;
}

/** Reads what the moving parts need from a flying jet. */
function poseOf(f: FlightModel, missiles: number, out: JetPose) {
  out.roll = f.demand.roll;
  out.pitch = f.demand.pitch;
  out.yaw = f.demand.yaw;
  out.alpha = f.alpha;
  out.speed = f.speed;
  out.gLoad = f.gLoad;
  out.throttle = f.throttle;
  out.afterburner = f.afterburner;
  out.airbrake = f.airbrake;
  out.landing = f.gearDown;
  out.onGround = f.onGround;
  out.missiles = missiles;
  return out;
}

function Player() {
  const aircraft = useGame((s) => s.aircraft);
  const liveryId = useGame((s) => s.livery);
  const spec = aircraftById(aircraft);
  const livery = LIVERIES.find((l) => l.id === liveryId) ?? LIVERIES[0];
  const rig = useMemo(() => new JetRig(spec, livery), [spec, livery]);
  const interior = useRef<Group>(null);
  const pose = useRef<JetPose>({ ...restingMotion(), missiles: 4 });
  useEffect(() => {
    jetRigs.add(rig);
    return () => rig.dispose();
  }, [rig]);

  useFrame(() => {
    const { sim, camera } = runtime;
    const f = sim.flight;
    const inside = camera === 'cockpit' && sim.options.mode !== 'attract';
    for (const g of [rig.group, interior.current!]) {
      g.position.copy(f.position);
      g.quaternion.copy(f.quaternion);
    }
    rig.group.visible = !f.crash && !inside;
    rig.shown = !f.crash && !inside;
    interior.current!.visible = !f.crash && inside;
    rig.update(runtime.dt, poseOf(f, Math.min(4, sim.combat.ammo), pose.current));

    film.jet.shown = !f.crash;
    film.jet.matrix.compose(f.position, f.quaternion, rig.group.scale);
    film.jet.size.set(spec.shape.span * 0.56, spec.shape.length * 0.22, spec.shape.length * 0.56);
    film.heat = rig.power;
    film.plumes.forEach((plume, i) => {
      const e = rig.model.exhausts[i] ?? rig.model.exhausts[0];
      plume.from.set(...e).applyQuaternion(f.quaternion).add(f.position);
      plume.to.set(e[0], e[1], e[2] + 10 + rig.power * 12).applyQuaternion(f.quaternion).add(f.position);
    });
  });

  return (
    <>
      <primitive object={rig.group} />
      <group ref={interior} visible={false}>
        <Cockpit eye={rig.model.eye} girth={spec.shape.girth} paint={livery.base} />
      </group>
    </>
  );
}

const MAX_RINGS = 14;

function Rings() {
  const refs = useRef<(Mesh | null)[]>([]);
  useFrame(({ clock }) => {
    const { rings, ringIndex } = runtime.sim;
    refs.current.forEach((m, i) => {
      if (!m) return;
      const r = rings[i];
      m.visible = !!r && i >= ringIndex && i < ringIndex + 4;
      if (!m.visible) return;
      m.position.copy(r.position);
      m.rotation.y = -r.heading;
      const next = i === ringIndex;
      m.scale.setScalar(next ? 1 + Math.sin(clock.elapsedTime * 5) * 0.025 : 1);
      const mat = m.material as MeshBasicMaterial;
      // Drawn as light, so it has to follow the camera's exposure to stay equally bright.
      mat.color.set(next ? '#ff9d2e' : '#a8ead4').multiplyScalar((next ? 1.5 : 0.5) / daylight.exposure);
      mat.opacity = next ? 0.95 : 0.4;
    });
  });
  return Array.from({ length: MAX_RINGS }, (_, i) => (
    <mesh key={i} ref={(m) => void (refs.current[i] = m)} visible={false}>
      <torusGeometry args={[92, 3.2, 8, 48]} />
      <meshBasicMaterial transparent depthWrite={false} fog={false} />
    </mesh>
  ));
}

function HudPainter({ canvas }: { canvas: RefObject<HTMLCanvasElement | null> }) {
  const size = useThree((s) => s.size);
  const dpr = Math.min(window.devicePixelRatio, 2);
  useEffect(() => {
    if (!canvas.current) return;
    canvas.current.width = size.width * dpr;
    canvas.current.height = size.height * dpr;
  }, [size, dpr, canvas]);
  useFrame(({ camera }) => {
    const ctx = canvas.current?.getContext('2d');
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    if (useGame.getState().screen !== 'playing') return ctx.clearRect(0, 0, size.width, size.height);
    const { sim, message, hold } = runtime;
    drawHud(ctx, size.width, size.height, sim, camera as PerspectiveCamera, {
      cockpit: runtime.camera === 'cockpit',
      cinema: runtime.camera === 'cinema' || !!sim.outcome || sim.downed || (runtime.camera === 'chase' && sim.elapsed < OPENING - 0.7),
      title: runtime.camera === 'chase' && !sim.outcome ? Math.min(1, sim.elapsed * 2, (OPENING - 0.6 - sim.elapsed) * 2) : 0,
      bars: film.bars,
      hold: runtime.isPaused ? 0 : hold,
      message: message && performance.now() < message.until ? message.text : null,
      news: runtime.online?.news() ?? [],
    });
  });
  return null;
}
