import { useState } from 'react';
import { runtime } from '../game/runtime.ts';
import { gestureInfo } from '../gesture-recognition/types.ts';
import { useHandCanvas, usePolled } from './useVision.ts';

const FINGERS = ['Thumb', 'Index', 'Middle', 'Ring', 'Pinky'];

/** Live computer vision readout shown during flight. */
export function VisionPanel() {
  const canvas = useHandCanvas();
  const [details, setDetails] = useState(false);
  const v = usePolled(() => {
    const g = runtime.engine.state;
    return { g, stats: { ...runtime.tracker.stats }, command: runtime.input.command };
  });
  const { g, stats } = v;
  const info = g.primary ? gestureInfo(g.primary) : null;
  const pct = Math.round(g.confidence * 100);
  const main = g.hands[0]?.features;

  const rows: [string, string][] = [
    ['Palm', g.position ? `${g.position.x.toFixed(2)}, ${g.position.y.toFixed(2)}` : 'No hand'],
    ['Moving', g.position ? g.direction : 'No hand'],
    ['Detection', `${Math.round(stats.fps)} fps`],
    ['Latency', `${stats.latencyMs.toFixed(0)} ms (${stats.delegate})`],
  ];

  return (
    <aside className="absolute right-3 top-3 w-52 overflow-hidden rounded-lg border border-line bg-ink/75 text-sm lg:w-60" aria-label="Hand tracking">
      <canvas ref={canvas} width={320} height={240} className="block w-full bg-black/40" />
      <div className="px-3 pb-2.5 pt-2">
        <div className="flex items-baseline justify-between gap-2">
          <span className="truncate font-display text-lg font-semibold">
            {info ? `${info.icon} ${info.name}` : g.handCount ? 'No gesture' : 'No hand'}
          </span>
          <span className="tabular-nums text-mist">{info ? `${pct}%` : ''}</span>
        </div>
        <div className="mt-1 h-1 rounded-full bg-white/10">
          <div className="h-full rounded-full bg-mint" style={{ width: `${info ? pct : 0}%` }} />
        </div>
        <p className="mt-1.5 truncate text-amber">{v.command}</p>
        <dl className="mt-1.5 grid grid-cols-[auto_1fr] gap-x-3 text-mist">
          {rows.map(([k, val]) => (
            <div key={k} className="contents">
              <dt>{k}</dt>
              <dd className="text-right tabular-nums text-paper">{val}</dd>
            </div>
          ))}
        </dl>
        {details && (
          <dl className="mt-2 grid grid-cols-[auto_1fr] gap-x-3 border-t border-line pt-2 text-mist">
            {FINGERS.map((f, i) => (
              <div key={f} className="contents">
                <dt>{f}</dt>
                <dd className="text-right tabular-nums text-paper">
                  {main ? `${Math.round(main.jointAngles[i])}°  ${Math.round(main.extension[i] * 100)}%` : ''}
                </dd>
              </div>
            ))}
            <dt>Steer, pitch</dt>
            <dd className="text-right tabular-nums text-paper">{`${g.axes.steer.toFixed(2)}, ${g.axes.pitch.toFixed(2)}`}</dd>
            <dt>Wrist roll</dt>
            <dd className="text-right tabular-nums text-paper">{g.axes.roll.toFixed(2)}</dd>
          </dl>
        )}
        <button className="mt-1.5 cursor-pointer text-mist underline-offset-4 hover:text-paper hover:underline" onClick={() => setDetails(!details)}>
          {details ? 'Hide joint angles' : 'Show joint angles'}
        </button>
      </div>
    </aside>
  );
}
