// Copies the MediaPipe WASM runtime into /public and downloads the hand model,
// so all inference runs locally and the game works offline after setup.
import { cp, mkdir, stat, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const wasmSrc = join(root, 'node_modules/@mediapipe/tasks-vision/wasm');
const wasmDst = join(root, 'public/mediapipe/wasm');
const modelDst = join(root, 'public/models/hand_landmarker.task');
const MODEL_URL =
  'https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task';

await mkdir(wasmDst, { recursive: true });
await cp(wasmSrc, wasmDst, { recursive: true });

const size = await stat(modelDst).then((s) => s.size, () => 0);
if (size < 1_000_000) {
  await mkdir(dirname(modelDst), { recursive: true });
  try {
    const res = await fetch(MODEL_URL);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    await writeFile(modelDst, Buffer.from(await res.arrayBuffer()));
    console.log('[setup] hand_landmarker.task downloaded');
  } catch (err) {
    console.warn(`[setup] model download failed (${err.message}); the app will load it from the CDN instead`);
  }
}
