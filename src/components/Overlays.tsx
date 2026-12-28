import { MISSIONS } from '../game/scenarios.ts';
import { runtime } from '../game/runtime.ts';
import { useGame, type PauseReason } from '../game/store.ts';
import { session, useOnline } from '../net/session.ts';
import { ScoreTable } from './OnlineScreen.tsx';
import { usePolled } from './useVision.ts';

function HoldRing({ label }: { label: string }) {
  const hold = usePolled(() => runtime.hold, 40);
  return (
    <div className="flex items-center justify-center gap-4">
      <svg viewBox="0 0 60 60" className="h-16 w-16 -rotate-90" aria-hidden>
        <circle cx="30" cy="30" r="26" fill="none" stroke="rgba(255,255,255,.15)" strokeWidth="5" />
        <circle cx="30" cy="30" r="26" fill="none" stroke="#ffbe5c" strokeWidth="5" pathLength={1} strokeDasharray={`${hold} 1`} />
        <text x="30" y="31" textAnchor="middle" dominantBaseline="middle" fontSize="22" transform="rotate(90 30 30)">🖐️</text>
      </svg>
      <p className="max-w-60 text-left text-lg">{label}</p>
    </div>
  );
}

const Shell = ({ children, label }: { children: React.ReactNode; label: string }) => (
  <div className="absolute inset-0 grid place-items-center overflow-y-auto bg-ink/60 p-6">
    <section role="dialog" aria-label={label} className="w-full max-w-lg space-y-6 rounded-xl border border-line bg-panel/95 p-8 text-center">
      {children}
    </section>
  </div>
);

export function PauseOverlay({ reason }: { reason: Exclude<PauseReason, null> }) {
  const { set, tracker, inputMode } = useGame();
  const { scores, you } = useOnline();
  const online = !!runtime.online;
  const camera = reason === 'camera';
  return (
    <Shell label="Paused">
      <div>
        <h2 className="font-display text-5xl font-semibold">{camera ? 'Camera lost' : online ? 'On autopilot' : 'Paused'}</h2>
        {online && !camera && <p className="mt-2 text-mist">The match goes on. Your jet keeps itself out of the mountains, but others can still hit it.</p>}
      </div>
      {online && <ScoreTable rows={scores} you={you} />}
      {camera ? (
        <>
          <p className="text-lg text-mist">
            {tracker.status === 'loading' ? 'Reconnecting…' : tracker.message || 'The camera is off.'} {online ? 'The autopilot is flying.' : 'Your flight is safe.'}
          </p>
          <button className="btn-primary" disabled={tracker.status === 'loading'} onClick={() => void runtime.tracker.start()}>Reconnect camera</button>
        </>
      ) : inputMode === 'hand' ? (
        <HoldRing label={reason === 'hand' ? 'Your hand left the picture. Hold up an open palm to continue.' : 'Hold up an open palm to continue.'} />
      ) : (
        <p className="text-lg text-mist">
          Arrows steer. Shift is afterburner, B brakes, Space fires, F dodges, G lowers the gear, C switches camera, Enter starts the engine.
        </p>
      )}
      <div className="flex flex-wrap justify-center gap-3">
        {!camera && <button className="btn" onClick={() => set({ paused: null })}>Resume</button>}
        {camera && <button className="btn" onClick={() => set({ inputMode: 'keyboard', paused: null })}>Continue with keyboard</button>}
        {!online && <button className="btn" onClick={() => runtime.launch()}>Restart</button>}
        <button className="btn" onClick={() => runtime.toMenu()}>{online ? 'Leave match' : 'End flight'}</button>
      </div>
    </Shell>
  );
}

function OnlineResults() {
  const { result, room, you } = useOnline();
  const { inputMode } = useGame();
  if (!result || !room) return null;
  const host = room.host === you;
  const ready = room.players.find((p) => p.id === you)?.ready;
  const waiting = room.players.filter((p) => p.id !== room.host && p.connected && !p.ready).length;
  return (
    <Shell label="Results">
      <div>
        <h2 className="font-display text-5xl font-semibold">{result.title}</h2>
        <p className="mt-2 text-lg text-mist">{result.detail}</p>
      </div>
      <ScoreTable rows={result.table} you={you} winners={result.winners} />
      {inputMode === 'hand' && !ready && <HoldRing label={host ? 'Hold up an open palm to start again.' : 'Hold up an open palm when you are ready for another.'} />}
      <p className="text-mist">
        {host ? (waiting ? `${waiting} ${waiting === 1 ? 'pilot is' : 'pilots are'} not ready yet.` : 'Everybody is ready.') : ready ? 'Waiting for the host.' : ''}
      </p>
      <div className="flex flex-wrap justify-center gap-3">
        {host ? (
          <>
            <button className="btn-primary" onClick={() => session.start()}>Play again</button>
            <button className="btn" onClick={() => session.toLobby()}>Change the match</button>
          </>
        ) : (
          <button className="btn-primary" disabled={ready} onClick={() => session.ready(true)}>Ready for another</button>
        )}
        <button className="btn" onClick={() => runtime.toMenu()}>Leave room</button>
      </div>
    </Shell>
  );
}

export function ResultsScreen() {
  const { outcome: o, mode, mission, inputMode, set, bestTrial } = useGame();
  if (runtime.online) return <OnlineResults />;
  if (!o) return null;
  const hasNext = o.win && mode === 'campaign' && mission < MISSIONS.length - 1;
  const time = `${Math.floor(o.time / 60)}:${(o.time % 60).toFixed(1).padStart(4, '0')}`;
  const next = () => {
    if (hasNext) set({ mission: mission + 1 });
    runtime.launch();
  };
  return (
    <Shell label="Results">
      <div>
        <p className="text-mist">{o.title}</p>
        <h2 className="mt-1 font-display text-5xl font-semibold">{o.win ? 'Mission complete' : 'Aircraft lost'}</h2>
        <p className="mt-2 text-lg text-mist">{o.detail}</p>
      </div>
      <dl className="flex justify-center gap-10">
        {([['Time', time], ['Kills', o.kills], ['Score', o.score]] as const).map(([k, v]) => (
          <div key={k}>
            <dt className="text-mist">{k}</dt>
            <dd className="font-display text-3xl font-semibold tabular-nums">{v}</dd>
          </div>
        ))}
      </dl>
      {mode === 'trial' && o.win && o.time === bestTrial && <p className="text-amber">New best time</p>}
      {inputMode === 'hand' && <HoldRing label="Hold up an open palm to fly again." />}
      <div className="flex flex-wrap justify-center gap-3">
        <button className="btn-primary" onClick={next}>{hasNext ? 'Next mission' : 'Fly again'}</button>
        <button className="btn" onClick={() => runtime.toMenu()}>Menu</button>
      </div>
    </Shell>
  );
}
