import { useState } from 'react';
import { audio } from '../audio/audioEngine.ts';
import { runtime } from '../game/runtime.ts';
import { MISSIONS, MODES } from '../game/scenarios.ts';
import { useGame } from '../game/store.ts';
import { AircraftPicker } from './AircraftPicker.tsx';

const seconds = (t: number) => `${Math.floor(t / 60)}:${(t % 60).toFixed(1).padStart(4, '0')}`;

export function MainMenu() {
  const s = useGame();
  const [starting, setStarting] = useState(false);

  const fly = async () => {
    audio.start();
    s.set({ inputMode: 'hand' });
    if (!s.calibrated) return s.set({ screen: 'calibration' });
    setStarting(true);
    await runtime.tracker.start();
    if (runtime.tracker.status === 'running') runtime.launch();
    else s.set({ screen: 'calibration' });
  };

  return (
    <div className="absolute inset-0 overflow-y-auto bg-linear-to-r from-ink/92 via-ink/65 to-transparent to-75%">
      <div className="flex min-h-full max-w-xl flex-col justify-center gap-6 px-6 py-8 sm:px-12">
        <header>
          <h1 className="font-display text-6xl font-bold leading-none tracking-tight sm:text-7xl">Sky Warriors AI</h1>
          <p className="mt-3 max-w-md text-lg text-mist">Your webcam is the cockpit. Steer a fighter jet with one hand in the air.</p>
        </header>

        <section aria-label="Game mode" className="grid grid-cols-2 gap-1.5 sm:grid-cols-3">
          {MODES.map((m) => (
            <button key={m.id} className="choice" aria-pressed={s.mode === m.id} onClick={() => s.set({ mode: m.id })}>
              <span className="block font-display text-xl font-semibold leading-tight">{m.name}</span>
              <span className="block text-sm leading-snug text-mist">
                {m.id === 'trial' && s.bestTrial
                  ? `Best ${seconds(s.bestTrial)}`
                  : m.id === 'survival' && s.bestSurvival
                    ? `Best: wave ${s.bestSurvival}`
                    : m.blurb}
              </span>
            </button>
          ))}
        </section>

        {s.mode === 'campaign' && (
          <section aria-label="Mission" className="space-y-1">
            <div className="flex flex-wrap gap-1.5">
              {MISSIONS.map((m, i) => (
                <button key={m.title} className="choice" aria-pressed={s.mission === i} disabled={i >= s.unlocked} onClick={() => s.set({ mission: i })}>
                  {i + 1}. {m.title}
                </button>
              ))}
            </div>
            <p className="px-3 text-mist">{MISSIONS[s.mission].brief}</p>
          </section>
        )}

        <AircraftPicker />

        <footer className="flex flex-wrap items-center gap-3">
          <button className="btn-primary" onClick={fly} disabled={starting}>
            {starting ? 'Starting camera' : 'Fly with your hand'}
          </button>
          <button
            className="btn"
            onClick={() => {
              s.set({ inputMode: 'keyboard' });
              runtime.launch();
            }}
          >
            Use keyboard
          </button>
          <button className="btn" onClick={() => s.set({ screen: 'online', home: 'online' })}>Play online</button>
          <button className="btn" onClick={() => s.set({ screen: 'settings' })}>Settings</button>
          {s.calibrated && <button className="btn" onClick={() => s.set({ screen: 'calibration' })}>Recalibrate</button>}
        </footer>
        <p className="text-sm text-mist">Video is processed on this computer and is never uploaded.</p>
      </div>
    </div>
  );
}
