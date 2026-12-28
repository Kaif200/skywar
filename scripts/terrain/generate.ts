/**
 * Builds the landscape once, offline, and writes it to public/terrain.
 * Run with `npm run terrain`. Add `--preview <folder>` to also write pictures.
 *
 * The detailed map and the distant ranges do not depend on each other, so they
 * run side by side. Add `--only near` or `--only far` to rebuild just one.
 */
import { spawn } from 'node:child_process';
import { join } from 'node:path';
import { parseArgs } from 'node:util';

const { values } = parseArgs({ options: { only: { type: 'string' }, preview: { type: 'string' } } });
const parts = values.only ? [values.only] : ['near', 'far'];
const codes = await Promise.all(
  parts.map((part) => {
    const file = join(import.meta.dirname, `${part}.ts`);
    const child = spawn(process.execPath, values.preview ? [file, values.preview] : [file], { stdio: 'inherit' });
    return new Promise<number>((done) => child.on('exit', (code) => done(code ?? 1)));
  }),
);
process.exit(Math.max(...codes));
