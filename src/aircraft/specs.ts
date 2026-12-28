export interface AircraftSpec {
  id: string;
  name: string;
  role: string;
  blurb: string;
  /** m/s in dry thrust / with afterburner */
  maxSpeed: number;
  afterburnerSpeed: number;
  /** Full dry thrust acceleration, m/s² */
  accel: number;
  stallSpeed: number;
  /** rad/s */
  rollRate: number;
  pitchRate: number;
  turnRate: number;
  armor: number;
  missiles: number;
  shape: {
    length: number;
    span: number;
    sweep: number;
    tipChord: number;
    rootChord: number;
    twinEngine: boolean;
    twinTail: boolean;
    canards: boolean;
    /** Variable-sweep wings that fold back at speed. */
    swing?: boolean;
    girth: number;
  };
}

/** Fictional aircraft. None of these is a model of a real type. */
export const AIRCRAFT: AircraftSpec[] = [
  {
    id: 'kestrel',
    name: 'Kestrel K-7',
    role: 'Multirole',
    blurb: 'Even-tempered and forgiving. Fly this one first.',
    maxSpeed: 250,
    afterburnerSpeed: 350,
    accel: 24,
    stallSpeed: 66,
    rollRate: 2.6,
    pitchRate: 1.0,
    turnRate: 0.5,
    armor: 100,
    missiles: 6,
    shape: { length: 15, span: 10.5, sweep: 3.2, tipChord: 1.6, rootChord: 5.4, twinEngine: true, twinTail: true, canards: false, girth: 1 },
  },
  {
    id: 'halberd',
    name: 'Halberd H-12',
    role: 'Interceptor',
    blurb: 'Outruns everything and turns like a freight train.',
    maxSpeed: 300,
    afterburnerSpeed: 430,
    accel: 31,
    stallSpeed: 78,
    rollRate: 2.1,
    pitchRate: 0.8,
    turnRate: 0.4,
    armor: 115,
    missiles: 8,
    shape: { length: 18, span: 14.6, sweep: 2.5, tipChord: 1.3, rootChord: 3.9, twinEngine: true, twinTail: true, canards: false, swing: true, girth: 1.12 },
  },
  {
    id: 'wasp',
    name: 'Wasp W-3',
    role: 'Dogfighter',
    blurb: 'Light, twitchy and brilliant in a turn. Thin skin.',
    maxSpeed: 225,
    afterburnerSpeed: 310,
    accel: 22,
    stallSpeed: 58,
    rollRate: 3.4,
    pitchRate: 1.3,
    turnRate: 0.64,
    armor: 80,
    missiles: 4,
    shape: { length: 12.5, span: 8.8, sweep: 4.4, tipChord: 0.7, rootChord: 5.6, twinEngine: false, twinTail: false, canards: true, girth: 0.9 },
  },
];

export const aircraftById = (id: string) => AIRCRAFT.find((a) => a.id === id) ?? AIRCRAFT[0];

export interface Livery {
  id: string;
  name: string;
  base: string;
  accent: string;
}

export const LIVERIES: Livery[] = [
  { id: 'slate', name: 'Slate', base: '#8494a3', accent: '#e8a33d' },
  { id: 'ivory', name: 'Ivory', base: '#d9d6cb', accent: '#b8432f' },
  { id: 'night', name: 'Night', base: '#3a4350', accent: '#7fe0c3' },
  { id: 'dune', name: 'Dune', base: '#b89a6a', accent: '#5b4630' },
  { id: 'fjord', name: 'Fjord', base: '#4f7896', accent: '#f0f0ea' },
];

export const HOSTILE_LIVERY: Livery = { id: 'hostile', name: 'Hostile', base: '#5c3f3c', accent: '#e2493b' };
