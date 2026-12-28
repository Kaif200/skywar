import { useEffect, useRef, useState } from 'react';
import { drawHands } from '../computer-vision/drawHands.ts';
import { runtime } from '../game/runtime.ts';
import { useGame } from '../game/store.ts';

/** Paints the webcam and landmarks onto a canvas every frame. */
export function useHandCanvas() {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    let raf = 0;
    const loop = () => {
      raf = requestAnimationFrame(loop);
      const s = useGame.getState();
      if (ref.current) drawHands(ref.current, runtime.tracker.video, runtime.engine.state, s.calibration, s.settings.deadZone);
    };
    loop();
    return () => cancelAnimationFrame(raf);
  }, []);
  return ref;
}

/** Re-renders the calling component a few times a second with a fresh snapshot. */
export function usePolled<T>(read: () => T, ms = 100): T {
  const [value, setValue] = useState(read);
  const latest = useRef(read);
  latest.current = read;
  useEffect(() => {
    const id = setInterval(() => setValue(() => latest.current()), ms);
    return () => clearInterval(id);
  }, [ms]);
  return value;
}
