import { AIRCRAFT, aircraftById, LIVERIES } from '../aircraft/specs.ts';
import { useGame } from '../game/store.ts';

/** Choice of jet, paint and flight model, shared by the menu and the online lobby. */
export function AircraftPicker() {
  const { aircraft, livery, flightMode, set } = useGame();
  const spec = aircraftById(aircraft);
  const stats: [string, number][] = [
    ['Speed', spec.afterburnerSpeed / 430],
    ['Thrust', spec.accel / 31],
    ['Turning', spec.turnRate / 0.64],
    ['Armor', spec.armor / 115],
  ];
  return (
    <section aria-label="Aircraft" className="space-y-3">
      <div className="grid grid-cols-3 gap-1.5">
        {AIRCRAFT.map((a) => (
          <button key={a.id} className="choice" aria-pressed={aircraft === a.id} onClick={() => set({ aircraft: a.id })}>
            <span className="block font-display text-lg font-semibold leading-tight">{a.name}</span>
            <span className="block text-sm text-mist">{a.role}</span>
          </button>
        ))}
      </div>
      <div className="flex flex-wrap items-center gap-x-8 gap-y-3 px-3">
        <dl className="grid grid-cols-[auto_8rem] items-center gap-x-3 gap-y-1 text-sm text-mist">
          {stats.map(([k, val]) => (
            <div key={k} className="contents">
              <dt>{k}</dt>
              <dd className="h-1.5 rounded-full bg-white/12">
                <div className="h-full rounded-full bg-mint" style={{ width: `${val * 100}%` }} />
              </dd>
            </div>
          ))}
        </dl>
        <div className="space-y-2">
          <p className="max-w-48 text-sm text-mist">{spec.blurb}</p>
          <div className="flex gap-2" role="group" aria-label="Paint">
            {LIVERIES.map((l) => (
              <button
                key={l.id}
                aria-label={l.name}
                aria-pressed={livery === l.id}
                title={l.name}
                onClick={() => set({ livery: l.id })}
                className="h-7 w-7 cursor-pointer rounded-full border-2 border-white/25 aria-pressed:border-amber"
                style={{ background: `linear-gradient(135deg, ${l.base} 62%, ${l.accent} 62%)` }}
              />
            ))}
          </div>
        </div>
      </div>
      <div className="flex flex-wrap gap-1.5" role="group" aria-label="Flight model">
        <button className="choice" aria-pressed={flightMode === 'arcade'} onClick={() => set({ flightMode: 'arcade' })}>
          Arcade <span className="text-sm text-mist">levels itself</span>
        </button>
        <button className="choice" aria-pressed={flightMode === 'simulation'} onClick={() => set({ flightMode: 'simulation' })}>
          Simulation <span className="text-sm text-mist">loops, stalls, energy</span>
        </button>
      </div>
    </section>
  );
}
