import { ACTIONS, DEFAULT_MAPPING, type ActionId } from '../controls/gestureMapping.ts';
import { DEFAULT_SETTINGS, useGame, type Settings } from '../game/store.ts';
import { GESTURES } from '../gesture-recognition/types.ts';
import { GRADES } from '../render/grade.ts';

type NumberKey = { [K in keyof Settings]: Settings[K] extends number ? K : never }[keyof Settings];
type FlagKey = { [K in keyof Settings]: Settings[K] extends boolean ? K : never }[keyof Settings];

const SLIDERS: { key: NumberKey; label: string; hint: string; min: number; max: number }[] = [
  { key: 'sensitivity', label: 'Sensitivity', hint: 'How far you move for a full turn', min: 0.6, max: 2 },
  { key: 'deadZone', label: 'Dead zone', hint: 'Area around neutral that is ignored', min: 0.02, max: 0.35 },
  { key: 'smoothing', label: 'Smoothing', hint: 'Higher is steadier, lower is quicker', min: 0, max: 1 },
  { key: 'expo', label: 'Fine control', hint: 'Softens small movements', min: 0, max: 0.9 },
  { key: 'confidence', label: 'Gesture certainty', hint: 'Raise it if gestures trigger by accident', min: 0.4, max: 0.85 },
  { key: 'volume', label: 'Volume', hint: '', min: 0, max: 1 },
];
const FLAGS: { key: FlagKey; label: string }[] = [
  { key: 'wristRoll', label: 'Tilting your wrist also banks the jet' },
  { key: 'distanceThrottle', label: 'Hand distance sets the throttle' },
  { key: 'invertPitch', label: 'Invert pitch' },
  { key: 'showVision', label: 'Show the hand tracking panel in flight' },
  { key: 'music', label: 'Music' },
  { key: 'voice', label: 'Radio voice' },
];

const FILM: { key: FlagKey; label: string }[] = [
  { key: 'bars', label: 'Wide frame during cinema shots' },
  { key: 'motionBlur', label: 'Motion blur' },
  { key: 'grain', label: 'Film grain' },
];

export function SettingsScreen() {
  const { settings, mapping, home, set, setSettings } = useGame();
  return (
    <div className="absolute inset-0 overflow-y-auto bg-ink/90">
      <div className="mx-auto max-w-5xl space-y-8 px-6 py-10">
        <header className="flex flex-wrap items-center justify-between gap-4">
          <h2 className="font-display text-5xl font-semibold">Settings</h2>
          <div className="flex gap-3">
            <button className="btn" onClick={() => set({ settings: DEFAULT_SETTINGS, mapping: DEFAULT_MAPPING })}>Restore defaults</button>
            <button className="btn-primary" onClick={() => set({ screen: home })}>Done</button>
          </div>
        </header>

        <div className="grid gap-x-14 gap-y-10 md:grid-cols-2">
          <section>
            <h3 className="mb-3 font-display text-2xl font-semibold">Gestures</h3>
            <ul className="divide-y divide-line">
              {GESTURES.map((g) => (
                <li key={g.id} className="flex items-center gap-3 py-2">
                  <span className="w-7 text-center text-xl">{g.icon}</span>
                  <label htmlFor={`map-${g.id}`} className="flex-1 leading-tight">
                    {g.name}
                    <span className="block text-sm text-mist">{g.hint}</span>
                  </label>
                  <select
                    id={`map-${g.id}`}
                    className="w-44 rounded-md border border-line bg-panel px-2 py-1.5"
                    value={mapping[g.id]}
                    onChange={(e) => set({ mapping: { ...mapping, [g.id]: e.target.value as ActionId } })}
                  >
                    {Object.entries(ACTIONS).map(([id, label]) => (
                      <option key={id} value={id}>{label}</option>
                    ))}
                  </select>
                </li>
              ))}
            </ul>
            <p className="mt-3 text-sm text-mist">An open palm always starts the engine, pauses and resumes, whatever you assign to it.</p>
          </section>

          <section className="space-y-5">
            <h3 className="font-display text-2xl font-semibold">Controls and sound</h3>
            {SLIDERS.map((s) => (
              <label key={s.key} className="block">
                <span className="flex justify-between">
                  {s.label}
                  <span className="tabular-nums text-mist">{settings[s.key].toFixed(2)}</span>
                </span>
                <input type="range" className="w-full" min={s.min} max={s.max} step={0.01} value={settings[s.key]} onChange={(e) => setSettings({ [s.key]: Number(e.target.value) })} />
                {s.hint && <span className="block text-sm text-mist">{s.hint}</span>}
              </label>
            ))}
            <div className="space-y-2">
              {FLAGS.map((f) => (
                <label key={f.key} className="flex cursor-pointer items-center gap-3">
                  <input type="checkbox" className="h-4 w-4 accent-amber" checked={settings[f.key]} onChange={(e) => setSettings({ [f.key]: e.target.checked })} />
                  {f.label}
                </label>
              ))}
            </div>
            <h3 className="pt-3 font-display text-2xl font-semibold">Picture</h3>
            <div className="grid grid-cols-2 gap-1.5" role="group" aria-label="Colour">
              {GRADES.map((g) => (
                <button key={g.id} className="choice" aria-pressed={settings.grade === g.id} onClick={() => setSettings({ grade: g.id })}>
                  <span className="block font-display text-lg font-semibold leading-tight">{g.name}</span>
                  <span className="block text-sm leading-snug text-mist">{g.blurb}</span>
                </button>
              ))}
            </div>
            <div className="space-y-2">
              {FILM.map((f) => (
                <label key={f.key} className="flex cursor-pointer items-center gap-3">
                  <input type="checkbox" className="h-4 w-4 accent-amber" checked={settings[f.key]} onChange={(e) => setSettings({ [f.key]: e.target.checked })} />
                  {f.label}
                </label>
              ))}
            </div>
            <label className="flex items-center justify-between">
              Graphics
              <select className="field" value={settings.quality} onChange={(e) => setSettings({ quality: e.target.value as Settings['quality'] })}>
                <option value="high">High</option>
                <option value="low">Low, for older laptops</option>
              </select>
            </label>
          </section>
        </div>
      </div>
    </div>
  );
}
