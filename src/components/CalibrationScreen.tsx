import { useEffect, useRef, useState } from 'react';
import { audio } from '../audio/audioEngine.ts';
import { buildCalibration, DEFAULT_CALIBRATION, type HandPosition } from '../controls/calibration.ts';
import { runtime } from '../game/runtime.ts';
import { useGame } from '../game/store.ts';
import { GESTURES, gestureInfo, type GestureId } from '../gesture-recognition/types.ts';
import { useHandCanvas, usePolled } from './useVision.ts';

type Step = 'camera' | 'neutral' | 'right' | 'left' | 'up' | 'down' | 'gestures';
const ORDER: Step[] = ['camera', 'neutral', 'right', 'left', 'up', 'down', 'gestures'];
const HOLD_MS = 900;
const MIN_REACH = 0.09;

const COPY: Record<Step, { title: string; text: string }> = {
  camera: { title: 'Turn on your camera', text: 'Sit about an arm’s length away with your hand in good light. Video stays on this computer.' },
  neutral: { title: 'Hold your open palm where it feels comfortable', text: 'This becomes level flight. Rest your elbow if you can.' },
  right: { title: 'Move your hand right and hold it', text: 'Go as far as is comfortable. This becomes a full right turn.' },
  left: { title: 'Move your hand left and hold it', text: 'Same distance on the other side.' },
  up: { title: 'Raise your hand and hold it', text: 'This becomes a full climb.' },
  down: { title: 'Lower your hand and hold it', text: 'Keep your whole hand in the picture.' },
  gestures: { title: 'Try the gestures', text: 'Each one ticks off when it is recognised. You can start whenever you like.' },
};

const reach = (step: Step, p: HandPosition, n: HandPosition) =>
  step === 'right' ? p.x - n.x : step === 'left' ? n.x - p.x : step === 'up' ? n.y - p.y : step === 'down' ? p.y - n.y : Infinity;

export function CalibrationScreen() {
  const set = useGame((s) => s.set);
  const home = useGame((s) => s.home);
  const tracker = useGame((s) => s.tracker);
  const canvas = useHandCanvas();
  const [step, setStep] = useState<Step>('camera');
  const [progress, setProgress] = useState(0);
  const [seen, setSeen] = useState<ReadonlySet<GestureId>>(new Set());
  const samples = useRef<Partial<Record<Step, HandPosition>>>({});
  const g = usePolled(() => runtime.engine.state, 60);

  const running = tracker.status === 'running';
  const start = () => {
    audio.start();
    void runtime.tracker.start();
  };

  useEffect(() => {
    if (running && step === 'camera') setStep('neutral');
    if (!running && step !== 'camera') setStep('camera');
  }, [running, step]);

  // Capture a position once the hand has stayed still in the right area.
  useEffect(() => {
    if (step === 'camera' || step === 'gestures') return;
    let stillMs = 0;
    let last = performance.now();
    const sum: HandPosition = { x: 0, y: 0, roll: 0, size: 0 };
    let n = 0;
    const id = setInterval(() => {
      const now = performance.now();
      const dt = now - last;
      last = now;
      const s = runtime.engine.state;
      const neutral = samples.current.neutral;
      const ready =
        s.position && s.handCount > 0 && s.direction === 'still' &&
        (step === 'neutral' ? s.pose === 'openPalm' : reach(step, s.position, neutral!) > MIN_REACH);
      if (!ready) {
        stillMs = Math.max(0, stillMs - dt * 2);
        if (stillMs === 0) {
          sum.x = sum.y = sum.roll = sum.size = n = 0;
        }
      } else {
        stillMs += dt;
        n++;
        for (const k of ['x', 'y', 'roll', 'size'] as const) sum[k] += s.position![k];
      }
      setProgress(Math.min(1, stillMs / HOLD_MS));
      if (stillMs < HOLD_MS || !n) return;

      clearInterval(id);
      samples.current[step] = { x: sum.x / n, y: sum.y / n, roll: sum.roll / n, size: sum.size / n };
      setProgress(0);
      if (step === 'down') {
        const { neutral, left, right, up, down } = samples.current as Record<Step, HandPosition>;
        set({ calibration: buildCalibration(neutral, { left, right, up, down }) });
      } else if (step === 'neutral') {
        // Centre the overlay on the new neutral straight away.
        set({ calibration: { ...DEFAULT_CALIBRATION, neutral: samples.current.neutral! } });
      }
      setStep(ORDER[ORDER.indexOf(step) + 1]);
    }, 30);
    return () => clearInterval(id);
  }, [step, set]);

  useEffect(() => {
    if (step !== 'gestures') return;
    const found = [g.primary, g.pose, g.movement].filter((x): x is GestureId => !!x && !seen.has(x));
    if (found.length) setSeen(new Set([...seen, ...found]));
  }, [g, step, seen]);

  const restart = () => {
    samples.current = {};
    setSeen(new Set());
    setProgress(0);
    setStep(running ? 'neutral' : 'camera');
  };
  const finish = () => {
    set({ calibrated: true });
    if (home === 'online') set({ screen: 'online' });
    else runtime.launch();
  };

  const { title, text } = COPY[step];
  const failed = tracker.status === 'denied' || tracker.status === 'error' || tracker.status === 'lost';
  const primary = g.primary ? gestureInfo(g.primary) : null;

  return (
    <div className="absolute inset-0 overflow-y-auto bg-ink/85">
      <div className="mx-auto grid min-h-full max-w-6xl content-center items-center gap-8 px-6 py-8 lg:grid-cols-[1.25fr_1fr]">
        <div className="relative overflow-hidden rounded-xl border border-line bg-black">
          <canvas ref={canvas} width={800} height={600} className="block aspect-4/3 w-full" />
          {!running && (
            <div className="absolute inset-0 grid place-items-center p-8 text-center text-mist">
              {tracker.status === 'loading' ? `${tracker.message}…` : failed ? tracker.message : 'Camera is off'}
            </div>
          )}
          {running && (
            <div className="absolute inset-x-0 bottom-0 flex items-center justify-between bg-linear-to-t from-black/75 px-4 pb-3 pt-10">
              <span className="font-display text-xl font-semibold">
                {primary ? `${primary.icon} ${primary.name}` : g.handCount ? 'Hand found' : 'Show your hand to the camera'}
              </span>
              <span className="tabular-nums text-mist">{primary ? `${Math.round(g.confidence * 100)}% sure` : ''}</span>
            </div>
          )}
        </div>

        <div className="space-y-5">
          <div className="flex gap-1.5" aria-hidden>
            {ORDER.map((o, i) => (
              <span key={o} className={`h-1 flex-1 rounded-full ${i <= ORDER.indexOf(step) ? 'bg-amber' : 'bg-white/15'}`} />
            ))}
          </div>
          <div aria-live="polite">
            <h2 className="font-display text-4xl font-semibold leading-tight text-balance">{title}</h2>
            <p className="mt-2 text-lg text-mist">{text}</p>
          </div>

          {step === 'camera' && (
            <button className="btn-primary" onClick={start} disabled={tracker.status === 'loading'}>
              {failed ? 'Try again' : tracker.status === 'loading' ? 'Starting' : 'Turn on camera'}
            </button>
          )}

          {step !== 'camera' && step !== 'gestures' && (
            <div className="h-2.5 overflow-hidden rounded-full bg-white/12" role="progressbar" aria-valuenow={Math.round(progress * 100)} aria-label="Hold still">
              <div className="h-full bg-amber" style={{ width: `${progress * 100}%` }} />
            </div>
          )}

          {step === 'gestures' && (
            <>
              <ul className="grid gap-x-6 gap-y-1 sm:grid-cols-2">
                {GESTURES.map((x) => (
                  <li key={x.id} title={x.hint} className={`flex items-center gap-2 py-1 ${seen.has(x.id) ? 'text-mint' : g.primary === x.id ? 'text-paper' : 'text-mist'}`}>
                    <span className="w-6 text-center">{x.icon}</span>
                    <span className="flex-1">{x.name}</span>
                    <span aria-label={seen.has(x.id) ? 'Recognised' : 'Not tried yet'}>{seen.has(x.id) ? '✓' : ''}</span>
                  </li>
                ))}
              </ul>
              <button className="btn-primary" onClick={finish}>{home === 'online' ? 'Back to the room' : 'Start flying'}</button>
            </>
          )}

          <div className="flex flex-wrap gap-3 pt-2">
            <button className="btn" onClick={() => set({ screen: home })}>{home === 'online' ? 'Back' : 'Back to menu'}</button>
            {running && step !== 'neutral' && <button className="btn" onClick={restart}>Start over</button>}
            {running && step !== 'gestures' && (
              <button className="btn" onClick={() => { set({ calibration: DEFAULT_CALIBRATION }); setStep('gestures'); }}>
                Use standard calibration
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
