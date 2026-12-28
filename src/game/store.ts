import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import type { TrackerStatus } from '../computer-vision/handTracker.ts';
import { DEFAULT_CALIBRATION, type Calibration } from '../controls/calibration.ts';
import { DEFAULT_MAPPING, type GestureMapping } from '../controls/gestureMapping.ts';
import type { EngineSettings } from '../gesture-recognition/gestureEngine.ts';
import type { FlightMode } from '../physics/flightModel.ts';
import type { GradeSetting } from '../render/grade.ts';
import type { SoloMode } from './scenarios.ts';
import type { Outcome } from './simulation.ts';

export type Screen = 'menu' | 'online' | 'calibration' | 'settings' | 'playing' | 'results';
export type PauseReason = 'hand' | 'camera' | 'user' | null;
export type InputMode = 'hand' | 'keyboard';

export interface Settings extends EngineSettings {
  distanceThrottle: boolean;
  wristRoll: boolean;
  volume: number;
  music: boolean;
  voice: boolean;
  quality: 'low' | 'high';
  /** Colour grade of the picture. */
  grade: GradeSetting;
  grain: boolean;
  motionBlur: boolean;
  /** A wide 2.39:1 frame during cinema shots. */
  bars: boolean;
  showVision: boolean;
}

export interface GameStore {
  screen: Screen;
  paused: PauseReason;
  inputMode: InputMode;
  mode: SoloMode;
  mission: number;
  aircraft: string;
  livery: string;
  /** Name shown to other players online. */
  pilot: string;
  /** Where calibration and settings lead back to. */
  home: 'menu' | 'online';
  flightMode: FlightMode;
  settings: Settings;
  mapping: GestureMapping;
  calibration: Calibration;
  calibrated: boolean;
  /** Number of campaign missions unlocked. */
  unlocked: number;
  bestTrial: number | null;
  bestSurvival: number;
  outcome: Outcome | null;
  tracker: { status: TrackerStatus; message: string };
  /** Increments to restart the simulation. */
  runId: number;
  set: (patch: Partial<GameStore>) => void;
  setSettings: (patch: Partial<Settings>) => void;
}

export const DEFAULT_SETTINGS: Settings = {
  deadZone: 0.12,
  expo: 0.35,
  sensitivity: 1.1,
  invertPitch: false,
  confidence: 0.6,
  smoothing: 0.5,
  distanceThrottle: false,
  wristRoll: true,
  volume: 0.6,
  music: true,
  voice: true,
  quality: 'high',
  grade: 'directed',
  grain: true,
  motionBlur: true,
  bars: true,
  showVision: true,
};

export const useGame = create<GameStore>()(
  persist(
    (set) => ({
      screen: 'menu',
      paused: null,
      inputMode: 'hand',
      mode: 'training',
      mission: 0,
      aircraft: 'kestrel',
      livery: 'slate',
      pilot: '',
      home: 'menu',
      flightMode: 'arcade',
      settings: DEFAULT_SETTINGS,
      mapping: DEFAULT_MAPPING,
      calibration: DEFAULT_CALIBRATION,
      calibrated: false,
      unlocked: 1,
      bestTrial: null,
      bestSurvival: 0,
      outcome: null,
      tracker: { status: 'idle', message: '' },
      runId: 0,
      set: (patch) => set(patch),
      setSettings: (patch) => set((s) => ({ settings: { ...s.settings, ...patch } })),
    }),
    {
      name: 'sky-warriors-ai',
      partialize: ({ aircraft, livery, pilot, flightMode, settings, mapping, calibration, calibrated, unlocked, bestTrial, bestSurvival, mode }) =>
        ({ aircraft, livery, pilot, flightMode, settings, mapping, calibration, calibrated, unlocked, bestTrial, bestSurvival, mode }),
      // Settings added in later versions fall back to their defaults.
      merge: (saved, current) => {
        const s = (saved ?? {}) as Partial<GameStore>;
        return {
          ...current,
          ...s,
          settings: { ...DEFAULT_SETTINGS, ...s.settings },
          mapping: { ...DEFAULT_MAPPING, ...s.mapping },
        };
      },
    },
  ),
);
