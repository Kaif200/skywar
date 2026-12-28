import { useFrame } from '@react-three/fiber';
import { useEffect, useLayoutEffect, useMemo, useRef } from 'react';
import {
  BufferGeometry, CanvasTexture, Color, Float32BufferAttribute, type Group, type InstancedMesh, type MeshBasicMaterial, MeshStandardMaterial, Object3D, SRGBColorSpace, type Texture,
} from 'three';
import { JetRig } from '../aircraft/jetRig.ts';
import { AIRCRAFT, LIVERIES } from '../aircraft/specs.ts';
import { restingMotion } from '../aircraft/surfaces.ts';
import { LAYER, mirrorUniforms } from '../render/reflections.ts';
import { extendMaterial } from '../render/worldShading.ts';
import { daylight } from './daylight.ts';
import { AIRBASE, CARRIER } from './layout.ts';

function stripTexture(w: number, h: number, draw: (c: CanvasRenderingContext2D) => void) {
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const c = canvas.getContext('2d')!;
  draw(c);
  const t = new CanvasTexture(canvas);
  t.colorSpace = SRGBColorSpace;
  t.anisotropy = 16;
  return t;
}
const speckle = (c: CanvasRenderingContext2D, w: number, h: number) => {
  for (let i = 0; i < 5000; i++) {
    c.fillStyle = `rgba(${Math.random() < 0.5 ? '0,0,0' : '255,255,255'},0.05)`;
    c.fillRect(Math.random() * w, Math.random() * h, 2, 9);
  }
};

function runwayTexture() {
  return stripTexture(256, 4096, (c) => {
    c.fillStyle = '#3a3d40';
    c.fillRect(0, 0, 256, 4096);
    speckle(c, 256, 4096);
    c.fillStyle = '#d9dad4';
    c.fillRect(10, 0, 5, 4096);
    c.fillRect(241, 0, 5, 4096);
    for (let y = 420; y < 3700; y += 110) c.fillRect(125, y, 6, 62);
    for (const flip of [false, true]) {
      c.save();
      if (flip) {
        c.translate(256, 4096);
        c.rotate(Math.PI);
      }
      // The texture bottom is the south threshold, where take-offs begin.
      for (let i = 0; i < 8; i++) c.fillRect(28 + i * 26, 3980, 14, 90);
      c.font = '700 110px "Barlow Condensed", sans-serif';
      c.textAlign = 'center';
      c.save();
      c.translate(128, 3930);
      c.scale(0.85, 1.3);
      c.fillText(flip ? '18' : '36', 0, 0);
      c.restore();
      c.fillRect(48, 3500, 34, 90);
      c.fillRect(174, 3500, 34, 90);
      // Rubber from past landings.
      c.fillStyle = 'rgba(10,10,12,0.28)';
      c.fillRect(88, 3250, 24, 520);
      c.fillRect(144, 3250, 24, 520);
      c.fillStyle = '#d9dad4';
      c.restore();
    }
  });
}

function deckTexture() {
  return stripTexture(256, 1408, (c) => {
    c.fillStyle = '#3c4146';
    c.fillRect(0, 0, 256, 1408);
    speckle(c, 256, 1408);
    c.fillStyle = '#d8c25a';
    c.fillRect(12, 0, 4, 1408);
    c.fillRect(240, 0, 4, 1408);
    c.fillStyle = '#dcdcd6';
    for (let y = 30; y < 1380; y += 64) c.fillRect(125, y, 6, 36);
    c.fillStyle = '#15171a';
    for (let i = 0; i < 4; i++) c.fillRect(16, 1000 + i * 48, 224, 4);
    c.fillStyle = '#dcdcd6';
    c.font = '700 120px "Barlow Condensed", sans-serif';
    c.textAlign = 'center';
    c.fillText('07', 128, 160);
  });
}

/** Tarmac and deck plating. Rain leaves puddles on them that mirror the scene (planar reflection). */
function pavement(map: Texture | null, color: string, height: number) {
  const material = new MeshStandardMaterial({ map, color, roughness: 0.92, polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -8 });
  return extendMaterial(material, `pavement${map ? 1 : 0}`, { ...mirrorUniforms, uLevel: { value: height } }, (s) => {
    s.fragmentShader = s.fragmentShader
      .replace('#include <fog_pars_fragment>', '#include <fog_pars_fragment>\nuniform sampler2D uMirror; uniform mat4 uMirrorMatrix; uniform vec4 uMirrorPlane; uniform float uLevel;')
      .replace(
        '#include <roughnessmap_fragment>',
        /* glsl */ `
        vec3 spot = cameraPosition + vAerial;
        float dips = texture2D(uCloudMap, spot.xz / 47.).a * .6 + texture2D(uCloudMap, spot.xz / 11.).a * .4;
        float soaked = smoothstep(.15, .9, uWet), puddle = smoothstep(.62, .5, dips + (1. - soaked) * .3) * smoothstep(.05, .3, soaked);
        float roughnessFactor = mix(mix(roughness, .55, soaked), .04, puddle);
        diffuseColor.rgb *= mix(1., .5, soaked);`,
      )
      .replace(
        '#include <aomap_fragment>',
        /* glsl */ `
        if (abs(uMirrorPlane.x - uLevel) < .5 && uMirrorPlane.y > 0.) {
          vec4 m = uMirrorMatrix * vec4(spot.x, uLevel, spot.z, 1.);
          vec2 uv = m.xy / m.w + (dips - .5) * .012 * (1. - puddle);
          float f = .02 + .98 * pow(1. - max(dot(normal, geometryViewDir), 0.), 5.);
          vec3 seen = texture2D(uMirror, clamp(uv, .002, .998)).rgb;
          // Damp ground smears what it mirrors into long vertical streaks.
          for (int k = 1; k < 4; k++) seen += texture2D(uMirror, clamp(uv + vec2(0., float(k) * .014 * (1. - puddle)), .002, .998)).rgb;
          float share = uMirrorPlane.y * mix(soaked * .55, 1., puddle);
          reflectedLight.indirectSpecular = mix(reflectedLight.indirectSpecular, seen * .25 * f, share);
        }`,
      );
  });
}

function usePavement(make: (() => Texture) | null, color: string, height: number) {
  const parts = useMemo(() => {
    const map = make?.() ?? null;
    return { map, material: pavement(map, color, height) };
  }, [make, color, height]);
  useEffect(
    () => () => {
      parts.map?.dispose();
      parts.material.dispose();
    },
    [parts],
  );
  return parts.material;
}

interface Stand { x: number; z: number; turn: number; jet: number; livery: number }
const STANDS: Stand[] = [
  { x: 205, z: -150, turn: -1.2, jet: 0, livery: 1 },
  { x: 205, z: -110, turn: -1.2, jet: 2, livery: 4 },
  { x: 205, z: -70, turn: -1.2, jet: 1, livery: 0 },
  { x: 205, z: 90, turn: -1.9, jet: 0, livery: 3 },
  { x: 205, z: 130, turn: -1.9, jet: 0, livery: 3 },
];

/** Beside the island, clear of the landing area. */
const DECK_STANDS: Stand[] = [
  { x: 23, z: 62, turn: 0.95, jet: 0, livery: 0 },
  { x: 23, z: 78, turn: 0.95, jet: 0, livery: 4 },
  { x: 23, z: 94, turn: 0.95, jet: 2, livery: 0 },
  { x: 23, z: -48, turn: 0.95, jet: 1, livery: 0 },
];

/** Jets waiting on the apron or the deck. */
function ParkedJets({ stands }: { stands: Stand[] }) {
  const rigs = useMemo(
    () =>
      stands.map((s) => {
        const rig = new JetRig(AIRCRAFT[s.jet], LIVERIES[s.livery]);
        // Long enough for the gear to come all the way down.
        for (let i = 0; i < 30; i++) rig.update(0.1, { ...restingMotion(), speed: 0, throttle: 0, landing: false, onGround: true, missiles: 4 });
        rig.group.position.set(s.x, 2.35, s.z);
        rig.group.rotation.y = s.turn;
        return rig;
      }),
    [stands],
  );
  useEffect(() => () => rigs.forEach((r) => r.dispose()), [rigs]);
  return rigs.map((r, i) => <primitive key={i} object={r.group} />);
}

export function Airbase() {
  const strip = usePavement(runwayTexture, '#ffffff', AIRBASE.height);
  const apron = usePavement(null, '#5f6365', AIRBASE.height);
  const y = AIRBASE.height;
  return (
    <group position={[AIRBASE.x, y, AIRBASE.z]}>
      <mesh rotation-x={-Math.PI / 2} position-y={0.2} receiveShadow material={strip} layers={LAYER.detail}>
        <planeGeometry args={[AIRBASE.width, AIRBASE.length]} />
      </mesh>
      {/* Apron and taxiways */}
      {[
        [230, 0, 150, 760], [120, 330, 130, 30], [120, -330, 130, 30], [110, 900, 26, 1160], [70, 1130, 80, 26],
      ].map(([x, z, w, d], i) => (
        <mesh key={i} rotation-x={-Math.PI / 2} position={[x, 0.16, z]} receiveShadow material={apron} layers={LAYER.detail}>
          <planeGeometry args={[w, d]} />
        </mesh>
      ))}
      <ParkedJets stands={STANDS} />
      {/* Hangars */}
      {[-300, -190, -80, 80, 190, 300].map((z) => (
        <group key={z} position={[345, 0, z]} rotation-y={Math.PI / 2}>
          <mesh rotation-x={Math.PI / 2}>
            <cylinderGeometry args={[34, 34, 80, 32, 1, false, Math.PI / 2, Math.PI]} />
            <meshStandardMaterial color="#7c857f" roughness={0.5} metalness={0.45} side={2} />
          </mesh>
          <mesh position={[0, 11, -40.6]}>
            <boxGeometry args={[50, 22, 0.6]} />
            <meshStandardMaterial color="#474e50" roughness={0.8} />
          </mesh>
          <Lamp position={[0, 25, -41.4]} size={[9, 0.7, 0.4]} color="#ffc98a" />
        </group>
      ))}
      {/* Control tower */}
      <group position={[300, 0, 470]}>
        <mesh position-y={22}>
          <cylinderGeometry args={[6, 8, 44, 16]} />
          <meshStandardMaterial color="#c8c4b8" roughness={0.9} />
        </mesh>
        <mesh position-y={48}>
          <cylinderGeometry args={[13, 10, 9, 16]} />
          <meshStandardMaterial color="#1d2a31" metalness={0.7} roughness={0.08} />
        </mesh>
        <mesh position-y={54}>
          <cylinderGeometry args={[13.5, 13.5, 2, 16]} />
          <meshStandardMaterial color="#b8432f" />
        </mesh>
        <Lamp position={[0, 56.5, 0]} size={[1.2, 1.2, 1.2]} color="#ff3a22" />
      </group>
      {/* Fuel tanks */}
      {[0, 1, 2].map((i) => (
        <mesh key={i} position={[270 + i * 38, 7, -470]}>
          <cylinderGeometry args={[15, 15, 14, 32]} />
          <meshStandardMaterial color="#d9d6cb" roughness={0.6} />
        </mesh>
      ))}
      <EdgeLights length={AIRBASE.length} width={AIRBASE.width} spacing={60} />
    </group>
  );
}

/** Lights are given as they should look on screen, so they follow the exposure of the camera. */
const shine = () => (0.9 + daylight.night * 2.4) / daylight.exposure;

function Lamp({ position, size, color }: { position: [number, number, number]; size: [number, number, number]; color: string }) {
  const ref = useRef<MeshBasicMaterial>(null);
  useFrame(() => void ref.current?.color.set(color).multiplyScalar(shine() * (0.25 + 0.75 * daylight.night)));
  return (
    <mesh position={position}>
      <boxGeometry args={size} />
      <meshBasicMaterial ref={ref} />
    </mesh>
  );
}

/** White edge lights, green at the near threshold and red at the far one. */
function EdgeLights({ length, width, spacing }: { length: number; width: number; spacing: number }) {
  const ref = useRef<InstancedMesh>(null);
  const spots = useMemo(() => {
    const out: [number, number, string][] = [];
    for (let z = -length / 2; z <= length / 2; z += spacing) for (const s of [-1, 1]) out.push([(s * width) / 2 + s, z, '#ffd290']);
    for (let x = -width / 2; x <= width / 2; x += 8) out.push([x, length / 2 + 2, '#2bff78'], [x, -length / 2 - 2, '#ff2a18']);
    return out;
  }, [length, width, spacing]);
  useLayoutEffect(() => {
    const o = new Object3D();
    const color = new Color();
    spots.forEach(([x, z, c], i) => {
      o.position.set(x, 0.5, z);
      o.updateMatrix();
      ref.current!.setMatrixAt(i, o.matrix);
      ref.current!.setColorAt(i, color.set(c));
    });
    ref.current!.instanceMatrix.needsUpdate = true;
  }, [spots]);
  useFrame(() => void (ref.current!.material as MeshBasicMaterial).color.setScalar(shine()));
  return (
    <instancedMesh ref={ref} args={[undefined, undefined, spots.length]} frustumCulled={false}>
      <sphereGeometry args={[0.45, 8, 6]} />
      <meshBasicMaterial />
    </instancedMesh>
  );
}

/** Steel hull: narrow at the waterline, a sharp raked bow, and sides that lean out to carry the deck. */
function hullGeometry(length: number, width: number, top: number) {
  const LEVELS = [-9, 0, 5, 10, top - 5, top - 2.4];
  const STATIONS = 60;
  const at: number[] = [];
  const index: number[] = [];
  for (const side of [-1, 1])
    for (let i = 0; i <= STATIONS; i++)
      for (let k = 0; k < LEVELS.length; k++) {
        const up = (LEVELS[k] + 9) / (top + 6.6);
        // The bow leans forward, so the waterline is shorter than the deck.
        const bow = -length / 2 + 26 * (1 - up) ** 1.4 + 1;
        const stern = length / 2 - 7 * (1 - up) - 1;
        const t = i / STATIONS;
        const z = bow + (stern - bow) * t;
        const taper = Math.min(1, (t / (0.34 - 0.16 * up)) ** (0.8 - 0.35 * up));
        const lean = [0.62, 0.68, 0.72, 0.78, 0.92, 0.985][k];
        at.push(side * (width / 2) * lean * Math.max(taper, k > 3 ? 0.5 + 0.5 * up : 0.015), LEVELS[k], z);
      }
  const n = LEVELS.length;
  const half = (STATIONS + 1) * n;
  for (let s = 0; s < 2; s++)
    for (let i = 0; i < STATIONS; i++)
      for (let k = 0; k < n - 1; k++) {
        const a = s * half + i * n + k;
        const quad = [a, a + n, a + 1, a + 1, a + n, a + n + 1];
        index.push(...(s ? quad.reverse() : quad));
      }
  // Close the bow and the stern between the two sides.
  for (const [i, flip] of [[0, false], [STATIONS, true]] as const)
    for (let k = 0; k < n - 1; k++) {
      const a = i * n + k;
      const b = a + half;
      const quad = [a, a + 1, b, b, a + 1, b + 1];
      index.push(...(flip ? quad.reverse() : quad));
    }
  const g = new BufferGeometry();
  g.setAttribute('position', new Float32BufferAttribute(at, 3));
  g.setIndex(index);
  const flat = g.toNonIndexed();
  g.dispose();
  flat.computeVertexNormals();
  return flat;
}

type Block = [x: number, y: number, z: number, w: number, h: number, d: number];
/** The island: steps up towards the bridge, which looks forward over the deck. */
const ISLAND: Block[] = [
  [0, -3, 0, 13, 6, 76], [0, 5, 2, 10, 10, 50], [0.4, 13, -2, 9, 7, 38], [0.4, 19.6, -7, 8.4, 2.2, 24], [0.4, 24.4, -8, 9.4, 1.2, 22], [0.6, 20, 12, 5, 9, 9],
  [0, 10.2, 2, 11.4, 0.4, 52], [0, 16.8, -2, 10.8, 0.4, 41],
];
const DETAIL: Block[] = [
  [0.4, 35, -4, 0.9, 21, 0.9], [0.4, 38, -4, 9, 0.4, 0.5], [0.4, 33, -4, 6, 0.4, 0.5], [0.6, 26.5, 12, 3.6, 4, 6], [-2.6, 27, -14, 2.4, 3, 2.4], [2.6, 28, 3, 0.4, 7, 0.4], [-2.8, 28, 1, 0.3, 6, 0.3],
];

function Blocks({ blocks, color, rough }: { blocks: Block[]; color: string; rough: number }) {
  return blocks.map(([x, y, z, w, h, d], i) => (
    <mesh key={i} position={[x, y, z]} castShadow receiveShadow>
      <boxGeometry args={[w, h, d]} />
      <meshStandardMaterial color={color} roughness={rough} metalness={0.15} />
    </mesh>
  ));
}

/** Curved search antenna that never stops turning. */
function SearchRadar({ position }: { position: [number, number, number] }) {
  const ref = useRef<Group>(null);
  useFrame(({ clock }) => void (ref.current!.rotation.y = clock.elapsedTime * 1.1));
  return (
    <group ref={ref} position={position}>
      <mesh rotation-y={-0.9} position-z={3.4}>
        <cylinderGeometry args={[4.6, 4.6, 2.6, 20, 1, true, 0, 1.8]} />
        <meshStandardMaterial color="#9aa3a8" roughness={0.6} metalness={0.4} side={2} />
      </mesh>
    </group>
  );
}

export function Carrier() {
  const deck = usePavement(deckTexture, '#ffffff', CARRIER.height);
  const { length: L, width: W, height: H } = CARRIER;
  const hull = useMemo(() => hullGeometry(L, W, H), [L, W, H]);
  useEffect(() => () => hull.dispose(), [hull]);
  return (
    <group position={[CARRIER.x, 0, CARRIER.z]} rotation-y={-CARRIER.heading}>
      <mesh geometry={hull} castShadow receiveShadow>
        <meshStandardMaterial color="#6b757d" roughness={0.62} metalness={0.25} side={2} />
      </mesh>
      <mesh position-y={H - 1.2} castShadow>
        <boxGeometry args={[W, 2.4, L]} />
        <meshStandardMaterial color="#4b5359" roughness={0.8} />
      </mesh>
      {/* Walkways along the edges, and doors to the hangar where the lifts come up */}
      {[-1, 1].map((s) => (
        <mesh key={s} position={[s * (W / 2 + 1), H - 2, 8]}>
          <boxGeometry args={[2, 0.5, L - 60]} />
          <meshStandardMaterial color="#3d454b" roughness={0.9} />
        </mesh>
      ))}
      {[[-1, 40], [1, 84], [1, -62]].map(([s, z]) => (
        <group key={z} position={[s * (W / 2 - 3.6), H - 7.4, z]}>
          <mesh>
            <boxGeometry args={[4, 7, 24]} />
            <meshStandardMaterial color="#12171a" roughness={0.9} />
          </mesh>
          <Lamp position={[s * 2.1, 2.4, 0]} size={[0.2, 0.4, 20]} color="#ffb866" />
        </group>
      ))}
      <mesh rotation-x={-Math.PI / 2} position-y={H + 0.02} receiveShadow material={deck} layers={LAYER.detail}>
        <planeGeometry args={[W, L]} />
      </mesh>
      <group position-y={H}>
        <ParkedJets stands={DECK_STANDS} />
      </group>
      {/* Island, kept outboard of the landing area */}
      <group position={[W / 2 + 6, H, 10]}>
        <Blocks blocks={ISLAND} color="#7b858c" rough={0.62} />
        <Blocks blocks={DETAIL} color="#59636a" rough={0.7} />
        <mesh position={[0.4, 22.2, -8]}>
          <boxGeometry args={[9, 3.2, 21.4]} />
          <meshStandardMaterial color="#10181c" metalness={0.6} roughness={0.08} />
        </mesh>
        <Lamp position={[-4.2, 21.3, -8]} size={[0.1, 0.5, 20]} color="#ffb866" />
        {[-12, -4, 4, 12, 20].map((z) => <Lamp key={z} position={[-5.1, 6.5, z]} size={[0.1, 0.8, 0.8]} color="#ffc98a" />)}
        <SearchRadar position={[0.4, 30.4, 3]} />
        <mesh position={[0.4, 42, -4]}>
          <sphereGeometry args={[1.5, 20, 14]} />
          <meshStandardMaterial color="#c9ced0" roughness={0.5} />
        </mesh>
        <Lamp position={[0.4, 46, -4]} size={[0.8, 0.8, 0.8]} color="#ff3a22" />
      </group>
      <group position-y={H}>
        <EdgeLights length={L} width={W} spacing={20} />
      </group>
    </group>
  );
}
