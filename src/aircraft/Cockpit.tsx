import { useFrame } from '@react-three/fiber';
import { useEffect, useLayoutEffect, useMemo, useRef } from 'react';
import { CanvasTexture, DoubleSide, ExtrudeGeometry, type InstancedMesh, LatheGeometry, type MeshBasicMaterial, Object3D, Shape, SRGBColorSpace, Vector2 } from 'three';
import { daylight } from '../environment/daylight.ts';
import { PADS } from '../environment/layout.ts';
import { runtime } from '../game/runtime.ts';
import { DEG } from '../utils/math.ts';

/** Everything is about twice its real size and twice as far away, so that it clears the near plane. */
const SCREENS = [-0.86, 0, 0.86];
const SCREEN = { y: -1.13, z: -2.02, w: 0.62, h: 0.46, tilt: -0.38 };
const PIXELS = 256;
/** Metres from the middle of the radar to its rim. */
const RANGE = 7000;

const INK = '#9ff5d2';
const DIM = '#3f8f78';
const AMBER = '#ffbe5c';

/** The three displays side by side: engines, attitude, and the map with what the radar sees. */
function drawScreens(c: CanvasRenderingContext2D) {
  const { sim } = runtime;
  const f = sim.flight;
  const P = PIXELS;
  c.fillStyle = '#04110e';
  c.fillRect(0, 0, P * 3, P);
  c.lineWidth = 2.5;
  c.textAlign = 'center';
  c.textBaseline = 'middle';
  c.font = '600 22px "Barlow Condensed", sans-serif';

  // Engines: two dials for thrust, a bar for fuel.
  const thrust = f.engineOn ? f.throttle * (f.afterburner ? 1 : 0.86) : 0;
  for (const x of [72, 184]) {
    c.strokeStyle = DIM;
    c.beginPath();
    c.arc(x, 92, 44, 0.75 * Math.PI, 2.25 * Math.PI);
    c.stroke();
    c.strokeStyle = f.afterburner ? AMBER : INK;
    c.lineWidth = 8;
    c.beginPath();
    c.arc(x, 92, 44, 0.75 * Math.PI, (0.75 + 1.5 * thrust) * Math.PI);
    c.stroke();
    c.lineWidth = 2.5;
    c.fillStyle = INK;
    c.fillText(String(Math.round(thrust * 100)), x, 94);
  }
  c.fillStyle = DIM;
  c.fillText('Fuel', 40, 188);
  c.strokeRect(74, 178, 152, 20);
  c.fillStyle = f.fuel < 0.2 ? AMBER : INK;
  c.fillRect(76, 180, 148 * f.fuel, 16);
  c.fillStyle = f.gearDown ? INK : DIM;
  c.fillText(f.gearDown ? 'Gear down' : 'Gear up', 128, 226);

  // Attitude.
  c.save();
  c.beginPath();
  c.rect(P + 10, 10, P - 20, P - 20);
  c.clip();
  c.translate(P * 1.5, P / 2);
  c.rotate(-f.bank);
  const y = (f.pitch / DEG) * 3.2;
  c.fillStyle = '#1d5f86';
  c.fillRect(-300, y - 700, 600, 700);
  c.fillStyle = '#6b4c2c';
  c.fillRect(-300, y, 600, 700);
  c.strokeStyle = c.fillStyle = '#eef3f2';
  c.beginPath();
  for (let d = -40; d <= 40; d += 10) {
    const half = d === 0 ? 300 : 34;
    c.moveTo(-half, y - d * 3.2);
    c.lineTo(half, y - d * 3.2);
  }
  c.stroke();
  c.restore();
  c.strokeStyle = AMBER;
  c.lineWidth = 5;
  c.beginPath();
  c.moveTo(P * 1.5 - 62, P / 2);
  c.lineTo(P * 1.5 - 22, P / 2);
  c.lineTo(P * 1.5, P / 2 + 14);
  c.lineTo(P * 1.5 + 22, P / 2);
  c.lineTo(P * 1.5 + 62, P / 2);
  c.stroke();

  // Radar, nose up.
  const cx = P * 2.5;
  const cy = P * 0.62;
  c.strokeStyle = DIM;
  c.lineWidth = 2.5;
  for (const r of [45, 90]) {
    c.beginPath();
    c.arc(cx, cy, r, 0, Math.PI * 2);
    c.stroke();
  }
  c.beginPath();
  c.moveTo(cx - 62, cy - 107);
  c.lineTo(cx, cy);
  c.lineTo(cx + 62, cy - 107);
  c.stroke();
  const sin = Math.sin(f.heading);
  const cos = Math.cos(f.heading);
  const blip = (at: { x: number; z: number }, color: string, size: number) => {
    const dx = (at.x - f.position.x) / RANGE;
    const dz = (at.z - f.position.z) / RANGE;
    const x = dx * cos + dz * sin;
    const v = -dx * sin + dz * cos;
    // Anything further away waits at the rim.
    const k = Math.min(1, 1 / Math.max(1e-3, Math.hypot(x, v))) * 100;
    c.fillStyle = color;
    c.fillRect(cx + x * k - size / 2, cy + v * k - size / 2, size, size);
  };
  for (const pad of PADS) blip(pad, DIM, 8);
  if (sim.rings[sim.ringIndex]) blip(sim.rings[sim.ringIndex].position, AMBER, 9);
  for (const e of sim.combat.enemies)
    if (!e.hidden && e.state !== 'dying') blip(e.position, e === sim.combat.target ? AMBER : e.friendly ? INK : '#ff7a66', 11);
  for (const m of sim.combat.missiles) if (m.hostile && sim.elapsed % 0.4 < 0.24) blip(m.position, '#ffffff', 7);
  c.fillStyle = INK;
  c.beginPath();
  c.moveTo(cx, cy - 11);
  c.lineTo(cx + 8, cy + 9);
  c.lineTo(cx - 8, cy + 9);
  c.fill();
  c.fillText(String(Math.round(((f.heading / DEG) % 360 + 360) % 360)).padStart(3, '0'), cx, 24);
}

function useParts() {
  const parts = useMemo(() => {
    // Padded shield over the instruments, highest in the middle.
    const s = new Shape();
    s.moveTo(-1.62, -0.3);
    s.lineTo(-1.56, -0.06);
    s.bezierCurveTo(-1.2, 0.02, -0.75, 0.02, -0.55, 0.1);
    s.bezierCurveTo(-0.3, 0.17, 0.3, 0.17, 0.55, 0.1);
    s.bezierCurveTo(0.75, 0.02, 1.2, 0.02, 1.56, -0.06);
    s.lineTo(1.62, -0.3);
    s.bezierCurveTo(1, -0.1, 0.6, -0.04, 0, -0.04);
    s.bezierCurveTo(-0.6, -0.04, -1, -0.1, -1.62, -0.3);
    const shield = new ExtrudeGeometry(s, { depth: 0.62, bevelEnabled: true, bevelThickness: 0.045, bevelSize: 0.03, bevelSegments: 4, curveSegments: 16 });
    // The nose, a slender ogive seen from behind.
    const nose = new LatheGeometry(Array.from({ length: 28 }, (_, i) => new Vector2(0.78 * Math.sqrt(1 - (i / 27) ** 1.7), (i / 27) * 5.4)), 40);
    const canvas = document.createElement('canvas');
    canvas.width = PIXELS * 3;
    canvas.height = PIXELS;
    const map = new CanvasTexture(canvas);
    map.colorSpace = SRGBColorSpace;
    map.anisotropy = 8;
    return { shield, nose, canvas, map };
  }, []);
  useEffect(
    () => () => {
      parts.shield.dispose();
      parts.nose.dispose();
      parts.map.dispose();
    },
    [parts],
  );
  return parts;
}

/** The buttons round every display. */
function Buttons() {
  const ref = useRef<InstancedMesh>(null);
  const spots = useMemo(() => {
    const out: [number, number][] = [];
    for (const x of SCREENS)
      for (let k = -2; k <= 2; k++) {
        out.push([x - SCREEN.w / 2 - 0.045, k * 0.085], [x + SCREEN.w / 2 + 0.045, k * 0.085]);
        out.push([x + k * 0.11, SCREEN.h / 2 + 0.042]);
      }
    return out;
  }, []);
  useLayoutEffect(() => {
    const o = new Object3D();
    spots.forEach(([x, y], i) => {
      o.position.set(x, y, 0.03);
      o.updateMatrix();
      ref.current!.setMatrixAt(i, o.matrix);
    });
    ref.current!.instanceMatrix.needsUpdate = true;
  }, [spots]);
  return (
    <instancedMesh ref={ref} args={[undefined, undefined, spots.length]} frustumCulled={false}>
      <boxGeometry args={[0.05, 0.035, 0.03]} />
      <meshStandardMaterial color="#6d757a" roughness={0.55} />
    </instancedMesh>
  );
}

/** What the pilot sees of their own jet. */
export function Cockpit({ eye, girth, paint }: { eye: [number, number, number]; girth: number; paint: string }) {
  const { shield, nose, canvas, map } = useParts();
  const glow = useRef<MeshBasicMaterial>(null);
  const glass = useRef<MeshBasicMaterial>(null);
  const wait = useRef(0);
  useFrame((_, dt) => {
    if (runtime.camera !== 'cockpit') return;
    glow.current?.color.setScalar((0.55 + 0.35 * daylight.night) / daylight.exposure);
    glass.current?.color.set('#9ff0d4').multiplyScalar((0.8 - 0.55 * daylight.night) / daylight.exposure);
    // Displays refresh about 15 times a second, which is plenty for a needle.
    wait.current -= dt;
    if (wait.current > 0) return;
    wait.current = 1 / 15;
    drawScreens(canvas.getContext('2d')!);
    map.needsUpdate = true;
  });
  return (
    <group position={[eye[0], 0.95 * girth, eye[2]]}>
      {/* Canopy bow with its mirrors, and the rails it closes on */}
      <mesh position={[0, -0.78, -1.75]} castShadow>
        <torusGeometry args={[1.72, 0.036, 12, 72, Math.PI]} />
        <meshStandardMaterial color="#2a3035" roughness={0.45} metalness={0.4} />
      </mesh>
      {[-0.52, 0, 0.52].map((a) => (
        <group key={a} position={[Math.sin(a) * 1.6, -0.78 + Math.cos(a) * 1.6, -1.72]} rotation={[0.28, 0, -a]}>
          <mesh>
            <boxGeometry args={[0.36, 0.11, 0.05]} />
            <meshStandardMaterial color="#15191c" roughness={0.6} />
          </mesh>
          <mesh position-z={0.027}>
            <planeGeometry args={[0.33, 0.085]} />
            <meshStandardMaterial color="#e8eef0" roughness={0.04} metalness={1} />
          </mesh>
        </group>
      ))}
      {[-1, 1].map((s) => (
        <group key={s}>
          <mesh position={[s * 1.7, -0.86, -0.6]} rotation-x={Math.PI / 2} castShadow receiveShadow>
            <capsuleGeometry args={[0.1, 3.4, 6, 14]} />
            <meshStandardMaterial color="#2f373c" roughness={0.6} metalness={0.25} />
          </mesh>
          <mesh position={[s * 1.5, -1.28, -0.9]} rotation-z={s * 0.35} receiveShadow>
            <boxGeometry args={[0.5, 0.12, 2.6]} />
            <meshStandardMaterial color="#1c2124" roughness={0.85} />
          </mesh>
        </group>
      ))}
      <mesh geometry={shield} position={[0, -0.86, -2.66]} castShadow receiveShadow>
        <meshStandardMaterial color="#1d2224" roughness={0.88} />
      </mesh>
      {/* Instrument panel */}
      <group position={[0, SCREEN.y, SCREEN.z]} rotation-x={SCREEN.tilt}>
        <mesh position={[0, -0.16, -0.06]} receiveShadow>
          <boxGeometry args={[3, 1.05, 0.08]} />
          <meshStandardMaterial color="#343c40" roughness={0.7} />
        </mesh>
        {SCREENS.map((x) => (
          <mesh key={x} position={[x, 0.01, -0.005]}>
            <boxGeometry args={[SCREEN.w + 0.17, SCREEN.h + 0.15, 0.05]} />
            <meshStandardMaterial color="#14181a" roughness={0.5} />
          </mesh>
        ))}
        <Buttons />
        <Displays map={map} material={glow} />
      </group>
      {/* Head-up display: two posts and the glass between them */}
      <group position={[0, -0.72, -2.5]} rotation-x={-0.3}>
        {[-1, 1].map((s) => (
          <mesh key={s} position={[s * 0.5, 0.18, 0]} castShadow>
            <boxGeometry args={[0.022, 0.42, 0.07]} />
            <meshStandardMaterial color="#1a1f22" roughness={0.5} metalness={0.4} />
          </mesh>
        ))}
        <mesh position-y={0.4}>
          <planeGeometry args={[1, 0.82]} />
          <meshBasicMaterial ref={glass} transparent opacity={0.035} side={DoubleSide} depthWrite={false} />
        </mesh>
      </group>
      <mesh geometry={nose} position={[0, -1.72, -2.9]} rotation-x={-Math.PI / 2 - 0.05} receiveShadow>
        <meshStandardMaterial color={paint} metalness={0.25} roughness={0.5} />
      </mesh>
    </group>
  );
}

/** One texture shared by the three displays, a third each. */
function Displays({ map, material }: { map: CanvasTexture; material: React.RefObject<MeshBasicMaterial | null> }) {
  const mesh = useRef<InstancedMesh>(null);
  useLayoutEffect(() => {
    const o = new Object3D();
    SCREENS.forEach((x, i) => {
      o.position.set(x, 0.01, 0.024);
      o.updateMatrix();
      mesh.current!.setMatrixAt(i, o.matrix);
    });
    mesh.current!.instanceMatrix.needsUpdate = true;
  }, []);
  return (
    <instancedMesh ref={mesh} args={[undefined, undefined, 3]} frustumCulled={false}>
      <planeGeometry args={[SCREEN.w, SCREEN.h]} />
      <meshBasicMaterial
        ref={material}
        map={map}
        onBeforeCompile={(s) => {
          s.vertexShader = s.vertexShader.replace('#include <uv_vertex>', '#include <uv_vertex>\nvMapUv.x = (vMapUv.x + float(gl_InstanceID)) / 3.;');
        }}
      />
    </instancedMesh>
  );
}
