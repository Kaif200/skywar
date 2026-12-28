import { Vector3 } from 'three';
import type { EnemyKind } from '../combat/combat.ts';
import { AIRBASE } from '../environment/world.ts';
import type { Simulation } from './simulation.ts';

export type GameMode = 'training' | 'free' | 'combat' | 'campaign' | 'survival' | 'trial' | 'attract' | 'online';
/** Modes one can choose from the menu. */
export type SoloMode = Exclude<GameMode, 'attract' | 'online'>;
export type Weather = 'clear' | 'cloudy' | 'storm';

export interface Stage {
  text: string;
  radio?: string;
  enter?: (s: Simulation) => void;
  done: (s: Simulation) => boolean;
  progress?: (s: Simulation) => string;
  failed?: (s: Simulation) => string | null;
}

export interface Scenario {
  title: string;
  start: 'runway' | { x: number; z: number; height: number; heading: number };
  hour: number;
  hoursPerSecond: number;
  weather: Weather;
  stages: Stage[];
  success: string;
}

export const MODES: { id: SoloMode; name: string; blurb: string }[] = [
  { id: 'training', name: 'Training', blurb: 'Learn each gesture in the air, one at a time.' },
  { id: 'free', name: 'Free flight', blurb: 'Take off from Port Ansel and go anywhere.' },
  { id: 'combat', name: 'AI combat', blurb: 'Two waves of raiders, then their ace.' },
  { id: 'campaign', name: 'Campaign', blurb: 'Five missions around the island.' },
  { id: 'survival', name: 'Survival', blurb: 'Endless waves. See how long you last.' },
  { id: 'trial', name: 'Time trial', blurb: 'Fourteen gates down the fjord and round the city.' },
];

const destroyAll = (text: string, kinds: EnemyKind[], radio?: string, distance?: number): Stage => ({
  text,
  radio,
  enter: (s) => s.spawnWave(kinds, distance),
  done: (s) => s.combat.alive === 0,
  progress: (s) => `${kinds.length - s.combat.alive} / ${kinds.length}`,
});

const takeOff: Stage = {
  text: 'Open palm to start the engine, thumbs up to accelerate, then raise your hand to lift off',
  radio: 'Port Ansel tower. You are cleared for takeoff.',
  done: (s) => !s.flight.onGround && s.flight.heightAboveGround > 90,
};

const landAt = (pad: 'airbase' | 'carrier', name: string): Stage => ({
  text: `Land on ${name}. Hold up two fists for landing mode`,
  radio: `Skies are clear. Come home to ${name}.`,
  done: (s) => s.flight.parkedOn === pad,
});

const over = { x: -2600, z: 5200, height: 700, heading: 0 };

const held = (key: string, seconds: number, test: (s: Simulation) => boolean): Pick<Stage, 'enter' | 'done' | 'progress'> => ({
  enter: (s) => (s.counters[key] = 0),
  done: (s) => {
    // Stages are polled every step, so time is measured against the sim clock.
    const last = s.counters[`${key}:t`] ?? s.elapsed;
    s.counters[`${key}:t`] = s.elapsed;
    if (test(s)) s.counters[key] += Math.min(s.elapsed - last, 0.1);
    return s.counters[key] >= seconds;
  },
  progress: (s) => `${Math.min(100, Math.round((s.counters[key] / seconds) * 100))}%`,
});

const TRAINING: Stage[] = [
  { text: 'Move your hand right to bank right', radio: 'Welcome aboard. Start with a gentle turn to the right.', ...held('r', 1.5, (s) => s.lastInput.roll > 0.3) },
  { text: 'Move your hand left to bank left', radio: 'Good. Now the other way.', ...held('l', 1.5, (s) => s.lastInput.roll < -0.3) },
  { text: 'Raise your hand, or point your index finger up, to climb', radio: 'Bring the nose up.', ...held('u', 1.5, (s) => s.lastInput.pitch > 0.3) },
  { text: 'Lower your hand, or point down, to descend', radio: 'And ease it back down.', ...held('d', 1.2, (s) => s.lastInput.pitch < -0.25) },
  { text: 'Thumbs up for afterburner', radio: 'Give it some thrust.', ...held('a', 1.5, (s) => s.flight.afterburner) },
  { text: 'Close your fist for air brakes', radio: 'Too fast. Brakes.', ...held('b', 1.2, (s) => s.flight.airbrake) },
  {
    text: 'Open both hands for a defensive roll',
    radio: 'If a missile is behind you, show both palms.',
    done: (s) => s.flight.evading,
  },
  {
    ...destroyAll('Point at the drone until the box closes, then hold the victory sign to fire', ['drone', 'drone'], 'Target drones ahead. Weapons free.', 2200),
  },
  { text: 'Hold up two fists for landing mode', radio: 'Last one. Two fists lowers the gear.', done: (s) => s.flight.landingMode },
];

export const MISSIONS: (Omit<Scenario, 'hoursPerSecond'> & { brief: string })[] = [
  {
    title: 'First light',
    brief: 'Take off at dawn, clear three stray drones and bring the jet home.',
    start: 'runway', hour: 6.6, weather: 'clear',
    stages: [takeOff, destroyAll('Destroy the drones', ['drone', 'drone', 'drone'], 'Three drones ahead of you.'), landAt('airbase', 'Port Ansel')],
    success: 'All drones down and the jet in one piece.',
  },
  {
    title: 'Red mesa',
    brief: 'Raiders are hiding over the southern desert. Flush them out.',
    start: { x: -500, z: 1500, height: 900, heading: 2.1 }, hour: 16.8, weather: 'clear',
    stages: [
      destroyAll('Destroy the patrol', ['fighter', 'fighter'], 'Two raiders over the mesas.', 4200),
      destroyAll('Destroy the reinforcements', ['fighter', 'fighter', 'fighter'], 'Three more inbound.', 4000),
    ],
    success: 'The desert is quiet again.',
  },
  {
    title: 'Inbound',
    brief: 'Bombers are heading for Port Ansel. None may get through.',
    start: { x: -2400, z: -500, height: 1100, heading: 0.9 }, hour: 11, weather: 'cloudy',
    stages: [
      {
        text: 'Stop the bombers before they reach Port Ansel',
        radio: 'Bombers inbound from the north east. Protect the base.',
        enter: (s) => {
          const base = new Vector3(AIRBASE.x, 900, AIRBASE.z);
          [[5600, -5200], [6100, -4500], [6600, -5400]].forEach(([x, z]) =>
            s.combat.spawn('bomber', new Vector3(x, 1500, z), -2.3, base),
          );
          s.combat.spawn('fighter', new Vector3(5000, 1700, -4400), -2.3);
          s.combat.spawn('fighter', new Vector3(5500, 1700, -5900), -2.3);
        },
        done: (s) => !s.combat.enemies.some((e) => e.kind === 'bomber' && e.state !== 'dying'),
        failed: (s) => (s.combat.enemies.some((e) => e.reachedTarget) ? 'A bomber reached Port Ansel' : null),
        progress: (s) => `${3 - s.combat.enemies.filter((e) => e.kind === 'bomber' && e.state !== 'dying').length} / 3`,
      },
    ],
    success: 'Port Ansel never heard a thing.',
  },
  {
    title: 'Whiteout',
    brief: 'An ace is using a mountain storm for cover. Go in after them.',
    start: { x: 0, z: -800, height: 1300, heading: 0 }, hour: 14, weather: 'storm',
    stages: [
      destroyAll('Destroy the escorts', ['fighter', 'fighter', 'fighter'], 'Visibility is poor. Trust your radar.', 3600),
      destroyAll('Destroy the ace', ['ace'], 'That one carries missiles. Keep a defensive roll ready.', 3600),
    ],
    success: 'The ace is down and the storm is passing.',
  },
  {
    title: 'Meridian',
    brief: 'Defend the carrier at dusk, then land on it.',
    start: { x: -7600, z: 3400, height: 900, heading: -1.1 }, hour: 18.7, weather: 'cloudy',
    stages: [
      destroyAll('Defend the carrier', ['fighter', 'fighter', 'fighter', 'fighter'], 'Meridian here. Four hostiles closing.', 4000),
      destroyAll('Destroy both aces', ['ace', 'ace'], 'Two aces, right behind them.', 4000),
      landAt('carrier', 'CV Meridian'),
    ],
    success: 'Trapped on the first wire. Campaign complete.',
  },
];

/** Over the pass, down the fjord, past the carrier and round the city. x, z, height. */
export const COURSE: [number, number, number][] = [
  [-2600, 2600, 300], [-2600, 900, 260], [-2600, -700, 230], [-2700, -2100, 210], [-3400, -3050, 180],
  [-4900, -2400, 170], [-6500, -1650, 170], [-8200, -1150, 190], [-9300, 100, 230], [-9000, 1900, 230],
  [-7700, 3300, 240], [-6950, 4700, 260], [-5200, 5650, 270], [-3300, 5300, 260],
];

const survivalWave = (n: number): EnemyKind[] =>
  Array.from({ length: Math.min(1 + n, 7) }, (_, i) => (n >= 3 && i < Math.floor(n / 3) ? 'ace' : n === 1 ? 'drone' : 'fighter'));

export function buildScenario(mode: Exclude<GameMode, 'online'>, mission: number): Scenario {
  const day = { hour: 9.5, hoursPerSecond: 1 / 90, weather: 'clear' as Weather };
  switch (mode) {
    case 'attract':
      return { ...day, title: '', hour: 17.35, hoursPerSecond: 0, start: { x: -2600, z: 4000, height: 420, heading: 0 }, stages: [], success: '' };
    case 'training':
      return { ...day, title: 'Training', start: over, stages: TRAINING, success: 'You know every gesture. Time to fly for real.' };
    case 'free':
      return {
        ...day, title: 'Free flight', hoursPerSecond: 1 / 45, weather: 'cloudy', start: 'runway', success: '',
        stages: [takeOff, { text: 'Fly anywhere. Hold up two fists near a runway to land', radio: 'The sky is yours.', done: () => false }],
      };
    case 'combat':
      return {
        ...day, title: 'AI combat', hour: 15.5, start: over,
        stages: [
          destroyAll('Destroy the first wave', ['fighter', 'fighter'], 'Two raiders on the nose.'),
          destroyAll('Destroy the second wave', ['fighter', 'fighter', 'fighter'], 'Second wave inbound.'),
          destroyAll('Destroy the ace', ['ace'], 'Their ace is here. Watch for missiles.'),
        ],
        success: 'The sky is clear.',
      };
    case 'survival':
      return {
        ...day, title: 'Survival', hour: 13, hoursPerSecond: 1 / 40, start: over, success: '',
        stages: [
          {
            text: 'Survive',
            radio: 'They just keep coming. Good luck.',
            enter: (s) => {
              s.counters.wave = 1;
              s.spawnWave(survivalWave(1));
            },
            done: (s) => {
              if (s.combat.alive === 0) {
                s.counters.gap ??= s.elapsed + 4;
                if (s.elapsed > s.counters.gap) {
                  delete s.counters.gap;
                  const n = s.count('wave');
                  s.combat.health = Math.min(s.combat.maxHealth, s.combat.health + 25);
                  s.combat.ammo = s.combat.maxAmmo;
                  s.flight.fuel = Math.min(1, s.flight.fuel + 0.2);
                  s.radio(`Wave ${n}.`);
                  s.spawnWave(survivalWave(n), 3600);
                }
              }
              return false;
            },
            progress: (s) => `Wave ${s.counters.wave ?? 1}`,
          },
        ],
      };
    case 'trial':
      return {
        ...day, title: 'Time trial', hour: 8.2, start: { x: -2600, z: 4600, height: 420, heading: 0 },
        stages: [
          {
            text: 'Fly through the gates',
            radio: 'Clock starts now.',
            enter: (s) => s.setCourse(COURSE),
            done: (s) => s.ringIndex >= COURSE.length,
            progress: (s) => `${s.ringIndex} / ${COURSE.length}`,
          },
        ],
        success: 'Course complete.',
      };
    case 'campaign':
      return { ...MISSIONS[mission], hoursPerSecond: 1 / 240 };
  }
}
