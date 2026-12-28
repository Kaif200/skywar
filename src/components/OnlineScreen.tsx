import { useEffect, useState } from 'react';
import { AIRCRAFT, LIVERIES } from '../aircraft/specs.ts';
import { audio } from '../audio/audioEngine.ts';
import { runtime } from '../game/runtime.ts';
import type { Weather } from '../game/scenarios.ts';
import { useGame } from '../game/store.ts';
import { type Member, ONLINE_MODES, type RoomInfo, TEAMS } from '../net/protocol.ts';
import { session, useOnline } from '../net/session.ts';
import { AircraftPicker } from './AircraftPicker.tsx';

const HOURS: [number, string][] = [[6.5, 'Dawn'], [9.5, 'Morning'], [12.5, 'Noon'], [16.6, 'Golden hour'], [17.9, 'Dusk'], [22, 'Night']];
const WEATHERS: [Weather, string][] = [['clear', 'Clear'], ['cloudy', 'Cloudy'], ['storm', 'Storm']];

/** The code from an invitation link, if the page was opened with one. */
export const invitation = () => new URLSearchParams(location.search).get('room')?.toUpperCase().replace(/[^A-Z]/g, '').slice(0, 4) ?? '';

export function OnlineScreen() {
  const room = useOnline((s) => s.room);
  return (
    <div className="absolute inset-0 overflow-y-auto bg-linear-to-r from-ink/94 via-ink/75 to-transparent to-85%">
      <div className="flex min-h-full max-w-2xl flex-col justify-center gap-6 px-6 py-8 sm:px-12">{room ? <Lobby room={room} /> : <Entrance />}</div>
    </div>
  );
}

function Entrance() {
  const { pilot, set } = useGame();
  const { status, problem } = useOnline();
  const [code, setCode] = useState(invitation);
  const invited = invitation().length === 4;
  const busy = status === 'connecting' || status === 'reconnecting';
  const named = pilot.trim().length > 0;
  return (
    <>
      <header>
        <h2 className="font-display text-6xl font-bold leading-none tracking-tight">Fly with friends</h2>
        <p className="mt-3 max-w-md text-lg text-mist">Up to eight pilots in one sky. Open a room and send the code around, or enter one you were given.</p>
      </header>
      {problem && <p role="alert" className="max-w-md rounded-md border border-alarm/50 bg-alarm/10 px-4 py-3 text-paper">{problem}</p>}
      <label className="block max-w-xs">
        Your name
        <input className="field mt-1 w-full" value={pilot} maxLength={16} autoComplete="nickname" placeholder="Shown above your jet" onChange={(e) => set({ pilot: e.target.value })} />
      </label>
      <div className="flex flex-wrap items-end gap-x-10 gap-y-5">
        <button className={invited ? 'btn' : 'btn-primary'} disabled={!named || busy} onClick={() => session.enter(null)}>{busy ? 'Connecting' : 'Open a room'}</button>
        <form
          className="flex items-end gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            session.enter(code);
          }}
        >
          <label className="block">
            Room code
            <input
              className="field mt-1 block w-32 text-center font-display text-xl font-semibold uppercase tracking-[0.3em]" value={code} maxLength={4} autoComplete="off" spellCheck={false}
              onChange={(e) => setCode(e.target.value.toUpperCase().replace(/[^A-Z]/g, ''))}
            />
          </label>
          <button className={invited ? 'btn-primary' : 'btn'} type="submit" disabled={!named || busy || code.length < 4}>Join</button>
        </form>
      </div>
      {!named && <p className="text-sm text-mist">Enter a name first.</p>}
      <div><button className="btn" onClick={() => set({ screen: 'menu', home: 'menu' })}>Back to menu</button></div>
      <p className="max-w-md text-sm text-mist">Only your name and the position of your jet are sent. Your video stays on this computer.</p>
    </>
  );
}

function PilotRow({ p, room, you }: { p: Member; room: RoomInfo; you: number }) {
  const livery = LIVERIES.find((l) => l.id === p.livery) ?? LIVERIES[0];
  const state = !p.connected ? 'Reconnecting' : p.id === room.host ? 'Host' : p.ready ? 'Ready' : 'Getting ready';
  return (
    <li className="flex items-center gap-3 py-1.5">
      <span className="h-5 w-5 shrink-0 rounded-full border border-white/25" style={{ background: `linear-gradient(135deg, ${livery.base} 62%, ${livery.accent} 62%)` }} aria-hidden />
      <span className="min-w-0 flex-1 truncate font-semibold">{p.name}{p.id === you && <span className="font-normal text-mist"> (you)</span>}</span>
      <span className="text-sm text-mist">{AIRCRAFT.find((a) => a.id === p.aircraft)?.name}</span>
      <span className={`w-24 text-right text-sm ${p.ready ? 'text-mint' : 'text-mist'}`}>{state}</span>
    </li>
  );
}

function Lobby({ room }: { room: RoomInfo }) {
  const { you, status, ping } = useOnline();
  const { inputMode, calibrated, tracker, set } = useGame();
  const [copied, setCopied] = useState(false);
  const host = room.host === you;
  const me = room.players.find((p) => p.id === you);
  const { setup } = room;
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(location.hostname);
  const link = `${location.origin}${location.pathname}?room=${room.code}`;

  useEffect(() => {
    if (!copied) return;
    const id = setTimeout(() => setCopied(false), 2500);
    return () => clearTimeout(id);
  }, [copied]);

  const useHand = async () => {
    audio.start();
    set({ inputMode: 'hand', home: 'online' });
    if (!calibrated) return set({ screen: 'calibration' });
    await runtime.tracker.start();
    if (runtime.tracker.status !== 'running') set({ screen: 'calibration' });
  };
  const handOn = inputMode === 'hand' && tracker.status === 'running';

  return (
    <>
      <header className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <p className="text-mist">Room code</p>
          <h2 className="font-display text-7xl font-bold leading-none tracking-[0.12em]">{room.code}</h2>
        </div>
        <button className="btn" onClick={() => void navigator.clipboard.writeText(link).then(() => setCopied(true), () => window.prompt('Copy this link', link))}>
          {copied ? 'Link copied' : 'Copy invitation link'}
        </button>
      </header>
      {local && <p className="-mt-3 text-sm text-mist">This link only works on this computer. To invite others on your network, start the game with <code className="text-paper">npm run online:lan</code>.</p>}
      {status === 'reconnecting' && <p role="status" className="text-amber">The connection dropped. Trying again…</p>}

      <section aria-label="Pilots">
        <h3 className="flex items-baseline justify-between font-display text-2xl font-semibold">Pilots <span className="font-sans text-sm font-normal text-mist">{ping} ms to the server</span></h3>
        <ul className="mt-1 divide-y divide-line">{room.players.map((p) => <PilotRow key={p.id} p={p} room={room} you={you} />)}</ul>
      </section>

      <section aria-label="Match" className="space-y-3">
        <div className="grid grid-cols-2 gap-1.5">
          {ONLINE_MODES.map((m) => (
            <button key={m.id} className="choice" aria-pressed={setup.mode === m.id} disabled={!host && setup.mode !== m.id} onClick={() => host && session.setup({ mode: m.id })}>
              <span className="block font-display text-xl font-semibold leading-tight">{m.name}</span>
              <span className="block text-sm leading-snug text-mist">{m.blurb}</span>
            </button>
          ))}
        </div>
        <div className="flex flex-wrap gap-x-6 gap-y-3 px-3">
          <label>
            Light{' '}
            <select className="field ml-1" disabled={!host} value={setup.hour} onChange={(e) => session.setup({ hour: Number(e.target.value) })}>
              {HOURS.map(([h, name]) => <option key={h} value={h}>{name}</option>)}
            </select>
          </label>
          <label>
            Weather{' '}
            <select className="field ml-1" disabled={!host} value={setup.weather} onChange={(e) => session.setup({ weather: e.target.value as Weather })}>
              {WEATHERS.map(([w, name]) => <option key={w} value={w}>{name}</option>)}
            </select>
          </label>
          {(setup.mode === 'dogfight' || setup.mode === 'teams') && (
            <label>
              Computer pilots{' '}
              <select className="field ml-1" disabled={!host} value={setup.bots} onChange={(e) => session.setup({ bots: Number(e.target.value) })}>
                {[0, 1, 2, 3, 4, 5, 6].map((n) => <option key={n}>{n}</option>)}
              </select>
            </label>
          )}
        </div>
      </section>

      <AircraftPicker />

      <div className="flex flex-wrap gap-1.5" role="group" aria-label="Controls">
        <button className="choice" aria-pressed={handOn} onClick={() => void useHand()} disabled={tracker.status === 'loading'}>
          Fly with your hand <span className="text-sm text-mist">{handOn ? 'camera on' : tracker.status === 'loading' ? 'starting' : 'turns on the camera'}</span>
        </button>
        <button className="choice" aria-pressed={!handOn} onClick={() => set({ inputMode: 'keyboard' })}>Keyboard</button>
      </div>

      <footer className="sticky bottom-0 -mx-3 -mb-8 flex flex-wrap items-center gap-3 rounded-t-md bg-ink/92 px-3 py-4">
        {host ? (
          <button className="btn-primary" onClick={() => { audio.start(); session.start(); }}>Start</button>
        ) : (
          <button className="btn-primary" onClick={() => { audio.start(); session.ready(!me?.ready); }}>{me?.ready ? 'Not ready after all' : 'Ready'}</button>
        )}
        <button className="btn" onClick={() => set({ screen: 'settings', home: 'online' })}>Settings</button>
        <button className="btn" onClick={() => session.leave()}>Leave room</button>
        {!host && <p className="text-sm text-mist">The host starts the match.</p>}
      </footer>
    </>
  );
}

/** Who did what, in the pause menu and after the match. */
export function ScoreTable({ rows, you, winners = [] }: { rows: { id: number; name: string; team: number; kills: number; deaths: number; assists: number }[]; you: number; winners?: number[] }) {
  if (!rows.length) return null;
  const sorted = [...rows].sort((a, b) => b.kills - a.kills || a.deaths - b.deaths);
  return (
    <table className="w-full text-left tabular-nums">
      <thead className="text-sm text-mist">
        <tr><th className="font-normal">Pilot</th><th className="w-20 text-right font-normal">Shot down</th><th className="w-16 text-right font-normal">Helped</th><th className="w-16 text-right font-normal">Lost</th></tr>
      </thead>
      <tbody>
        {sorted.map((r) => (
          <tr key={r.id} className={`border-t border-line ${r.id === you ? 'font-semibold text-amber' : ''}`}>
            <td className="max-w-0 truncate py-1.5">
              {r.team > 0 && <span className="mr-2 inline-block h-2.5 w-2.5 rounded-full" style={{ background: TEAMS[r.team].color }} role="img" aria-label={`${TEAMS[r.team].name} team`} />}
              {r.id === you ? useGame.getState().pilot || 'You' : r.name}
              {winners.includes(r.id) && <span className="ml-2 text-sm font-normal text-mist">winner</span>}
            </td>
            <td className="text-right">{r.kills}</td><td className="text-right">{r.assists}</td><td className="text-right">{r.deaths}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}
