import { neutralInput, type ControlInput } from '../controls/controlMapper.ts';
import { obstacleHeight } from '../environment/world.ts';
import { clamp, DEG, wrapAngle } from '../utils/math.ts';
import type { FlightModel } from './flightModel.ts';

/** Turns a wanted heading change and climb angle into stick movements. */
function steer(f: FlightModel, turn: number, climb: number, clearance: number): ControlInput {
  const i = neutralInput();
  // Look along the path and start climbing before the ground gets there.
  for (const t of [1, 2.5, 4.5, 7]) {
    const x = f.position.x + f.velocity.x * t;
    const z = f.position.z + f.velocity.z * t;
    const room = f.position.y + f.velocity.y * t - obstacleHeight(x, z);
    if (room < clearance) climb = Math.max(climb, clamp((clearance - room) / clearance, 0.12, 0.85));
  }
  if (f.mode === 'arcade') {
    i.roll = clamp(turn * 1.7, -0.95, 0.95);
    i.pitch = clamp(climb / (52 * DEG), -0.7, 1);
  } else {
    const bank = clamp(turn * 1.5, -1.05, 1.05);
    i.roll = clamp((bank - f.bank) * 1.6, -1, 1);
    i.pitch = clamp((climb - f.pitch) * 2.2 + Math.abs(f.bank) * 0.45, -0.6, 1);
  }
  return i;
}

/** Flies towards a point without hitting anything on the way. */
export function flyTo(f: FlightModel, goal: { x: number; y: number; z: number }, clearance = 120): ControlInput {
  const dx = goal.x - f.position.x;
  const dz = goal.z - f.position.z;
  const flat = Math.hypot(dx, dz);
  const turn = wrapAngle(Math.atan2(dx, -dz) - f.heading);
  // A goal inside the turning circle can only be reached by flying away from it first.
  const inside = Math.abs(turn) > 0.9 && flat < 1100;
  return steer(f, inside ? 0 : turn, clamp(Math.atan2(goal.y - f.position.y, flat), -0.45, 0.6), clearance);
}

/** Keeps the jet safe while nobody is steering: a gentle turn at a comfortable height. */
export const holdPattern = (f: FlightModel): ControlInput => steer(f, 0.16, clamp((900 - f.position.y) / 2500, -0.15, 0.3), 260);
