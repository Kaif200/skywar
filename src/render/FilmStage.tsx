import { useFrame, useThree } from '@react-three/fiber';
import { useEffect, useMemo } from 'react';
import type { PerspectiveCamera } from 'three';
import { daylight } from '../environment/daylight.ts';
import { AIRBASE, CARRIER, padCoords } from '../environment/layout.ts';
import { runtime } from '../game/runtime.ts';
import { useGame } from '../game/store.ts';
import { smoothstep } from '../utils/math.ts';
import { FilmPipeline } from './FilmPipeline.ts';
import { mirror } from './reflections.ts';

/** Picks the flat surface that is worth mirroring in: the deck or wet runway up close, otherwise the sea. */
function chooseMirror(camera: PerspectiveCamera) {
  const { x, y, z } = camera.position;
  for (const pad of [CARRIER, AIRBASE]) {
    const above = y - pad.height;
    const c = padCoords(pad, x, z);
    const away = Math.max(Math.abs(c.along) - pad.length / 2, Math.abs(c.cross) - pad.width / 2);
    if (above < 0.5 || above > 70 || away > 60 || daylight.wetness < 0.1) continue;
    mirror.height = pad.height;
    mirror.strength = smoothstep(70, 40, above) * smoothstep(60, 20, away) * smoothstep(0.1, 0.3, daylight.wetness);
    return;
  }
  mirror.height = 0;
  mirror.strength = 1 - smoothstep(1900, 2700, y);
}

/** Runs after everything else in the scene has moved, and draws the frame. */
export function FilmStage() {
  const { gl, scene, camera, advance } = useThree();
  const settings = useGame((s) => s.settings);
  const high = settings.quality === 'high';
  const pipeline = useMemo(() => {
    const { grade, grain, motionBlur } = useGame.getState().settings;
    return new FilmPipeline(gl, scene, { high, grade, grain, motionBlur });
  }, [gl, scene, high]);
  useEffect(() => () => pipeline.dispose(), [pipeline]);
  useEffect(() => {
    if (import.meta.env.DEV) Object.assign(window, { pipeline, stage: { scene, camera, advance } });
  }, [pipeline, scene, camera, advance]);
  useEffect(() => pipeline.configure({ high, grade: settings.grade, grain: settings.grain, motionBlur: settings.motionBlur }), [pipeline, high, settings]);

  useFrame(({ camera }) => chooseMirror(camera as PerspectiveCamera), -900);
  useFrame(({ camera }, dt) => {
    pipeline.resize(gl.domElement.width, gl.domElement.height);
    pipeline.render(scene, camera as PerspectiveCamera, Math.min(dt, 0.1), { hour: runtime.sim.hour, weather: runtime.sim.weather });
  }, 1);
  return null;
}
