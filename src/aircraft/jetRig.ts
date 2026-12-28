import { Bone, Group, Matrix4, Mesh, type MeshStandardMaterial, Quaternion, Skeleton, SkinnedMesh, Sphere, Vector3 } from 'three';
import { damp, DEG, lerp } from '../utils/math.ts';
import { buildJet, type JetModel } from './jetGeometry.ts';
import { createCanopyMaterial, createJetMaterial, type JetUniforms } from './jetMaterial.ts';
import type { AircraftSpec, Livery } from './specs.ts';
import { ControlSurfaces, type JetMotion } from './surfaces.ts';

/** Everything a jet's appearance depends on, read each frame. */
export interface JetPose extends JetMotion {
  missiles: number;
}

const FULL_SWEEP = 40 * DEG;
const Y = new Vector3(0, 1, 0);
const Z = new Vector3(0, 0, 1);

const models = new Map<string, JetModel>();
export function jetModel(spec: AircraftSpec, livery: Livery) {
  const key = `${spec.id}/${livery.id}`;
  let model = models.get(key);
  if (!model) models.set(key, (model = buildJet(spec, livery)));
  return model;
}

/** Jets currently in the scene, for the exhaust and vapour effects. */
export const jetRigs = new Set<JetRig>();

/**
 * One jet in the scene. The airframe is a single skinned mesh whose bones are the
 * hinges of its moving parts, so wings, tails, flaps, petals and gear all turn with
 * quaternions and the whole jet still takes one draw call.
 */
export class JetRig {
  readonly group = new Group();
  readonly model: JetModel;
  readonly spec: AircraftSpec;
  readonly surfaces = new ControlSurfaces();
  /** Wingtip positions in the jet's frame, following sweep and bending. */
  readonly tips = [new Vector3(), new Vector3()];
  /** 0 idle .. 0.45 full dry thrust .. 1 afterburner. */
  power = 0;
  /** Set to false while the jet is out of the picture, so that its flame and wake stop as well. */
  shown = true;
  /** What it was doing when it was last updated. */
  pose: JetPose | null = null;
  private bones = new Map<string, Bone>();
  private root: Bone;
  private uniforms: JetUniforms;
  private materials: MeshStandardMaterial[];
  private skeleton: Skeleton;
  private clock = Math.random() * 10;
  private turn = new Quaternion();

  constructor(spec: AircraftSpec, livery: Livery) {
    this.spec = spec;
    this.model = jetModel(spec, livery);
    const { hinges, geometry, canopy, exhausts, nozzleRadius } = this.model;

    const inverses: Matrix4[] = [];
    for (const [name, { parent, pivot }] of hinges) {
      const bone = new Bone();
      bone.name = name;
      bone.position.copy(pivot);
      if (parent) {
        bone.position.sub(hinges.get(parent)!.pivot);
        this.bones.get(parent)!.add(bone);
      }
      this.bones.set(name, bone);
      inverses.push(new Matrix4().makeTranslation(-pivot.x, -pivot.y, -pivot.z));
    }
    this.root = this.bones.get('root')!;

    const { material, uniforms } = createJetMaterial(spec, livery, Math.abs(exhausts[0][0]), nozzleRadius);
    const glass = createCanopyMaterial();
    this.uniforms = uniforms;
    this.materials = [material, glass];
    const body = new SkinnedMesh(geometry, material);
    // The bones live outside the scene in the jet's own frame, which keeps them precise far from the origin.
    body.bindMode = 'detached';
    this.skeleton = new Skeleton([...this.bones.values()], inverses);
    body.bind(this.skeleton, new Matrix4());
    body.boundingSphere = new Sphere(new Vector3(), spec.shape.length * 0.75);
    body.castShadow = body.receiveShadow = true;
    const dome = new Mesh(canopy, glass);
    dome.renderOrder = 2;
    this.group.add(body, dome);
    this.root.updateMatrixWorld(true);
  }

  update(dt: number, pose: JetPose) {
    const { surfaces: s, uniforms: u } = this;
    this.pose = pose;
    s.step(dt, pose, this.spec);
    this.power = damp(this.power, pose.afterburner ? 1 : pose.throttle * 0.45, 6, dt);
    this.clock += dt;

    for (const [side, wing] of [[-1, 'wingL'], [1, 'wingR']] as const) {
      const bone = this.bones.get(wing)!;
      bone.quaternion.setFromAxisAngle(Y, -side * s.sweep * FULL_SWEEP).multiply(this.turn.setFromAxisAngle(Z, side * s.flex));
    }
    this.hinge('slatL', s.slat);
    this.hinge('slatR', -s.slat);
    this.hinge('flapL', -s.flap);
    this.hinge('flapR', s.flap);
    this.hinge('aileronL', -s.aileronL);
    this.hinge('aileronR', s.aileronR);
    this.hinge('stabL', -s.stabL);
    this.hinge('stabR', s.stabR);
    this.hinge('canardL', -s.canard);
    this.hinge('canardR', s.canard);
    this.hinge('rudderL', s.rudder);
    this.hinge('rudderR', s.rudder);
    this.hinge('airbrake', -s.airbrake);
    const petals = lerp(0.2, -0.1, s.nozzle);
    for (const name of this.bones.keys()) if (name.startsWith('petal')) this.hinge(name, petals);
    for (const name of ['gearN', 'gearL', 'gearR']) {
      this.hinge(name, (1 - s.gear) * 95 * DEG);
      this.bones.get(name)!.scale.setScalar(s.gear > 0.03 ? 1 : 1e-4);
    }
    for (let i = 0; i < 4; i++) this.bones.get(`store${i}`)?.scale.setScalar(i < pose.missiles ? 1 : 1e-4);
    this.root.updateMatrixWorld(true);
    this.tips.forEach((tip, i) => tip.copy(this.model.tips[i]).applyMatrix4(this.bones.get(i ? 'wingR' : 'wingL')!.matrixWorld));

    u.uPower.value = this.power * (1 + Math.sin(this.clock * 61) * 0.03);
    const beat = this.clock % 1.35;
    u.uStrobe.value = beat < 0.06 || (beat > 0.16 && beat < 0.22) ? 60 : 0.4;
  }

  private hinge(name: string, angle: number) {
    this.bones.get(name)?.quaternion.setFromAxisAngle(this.model.hinges.get(name)!.axis, angle);
  }

  dispose() {
    jetRigs.delete(this);
    this.group.removeFromParent();
    this.skeleton.dispose();
    for (const m of this.materials) m.dispose();
  }
}
