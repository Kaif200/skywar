import { readFile } from 'node:fs/promises';
import { loadWorld } from '../src/environment/world.ts';

/** Import this first in any test that flies: it loads the generated terrain from disk. */
await loadWorld(async (file) => {
  const b = await readFile(new URL(`../public/terrain/${file}`, import.meta.url));
  return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer;
});
