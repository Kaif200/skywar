/**
 * Starts everything needed to play online.
 *
 *   npm run online        game and server on this computer only
 *   npm run online:lan    also reachable from other computers on the same network
 *   npm run test:server   runs the server's tests
 *
 * The first run creates a private Python environment in server/.venv.
 */
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { networkInterfaces } from 'node:os';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const server = `${root}server`;
const windows = process.platform === 'win32';
const python = windows ? `${server}\\.venv\\Scripts\\python.exe` : `${server}/.venv/bin/python`;
const lan = process.argv.includes('--lan');
const port = process.env.SKY_PORT ?? '8000';

const fail = (text) => {
  console.error(`\n${text}\n`);
  process.exit(1);
};

/** Finds Python 3.10 or newer. */
function findPython() {
  const candidates = windows ? [['py', '-3'], ['python'], ['python3'], [`${process.env.LOCALAPPDATA}\\Programs\\Python\\Python312\\python.exe`]] : [['python3'], ['python']];
  for (const [cmd, ...args] of candidates) {
    const r = spawnSync(cmd, [...args, '-c', 'import sys; print(sys.version_info >= (3, 10))'], { encoding: 'utf8' });
    if (r.status === 0 && r.stdout.trim() === 'True') return [cmd, ...args];
  }
  fail('Playing online needs Python 3.10 or newer. Install it from https://www.python.org/downloads/ and try again.');
}

const wanted = readFileSync(`${server}/requirements.txt`, 'utf8');
const stamp = `${server}/.venv/installed.txt`;
if (!existsSync(python)) {
  console.log('Setting up the server. This happens once and takes about a minute.');
  const [cmd, ...args] = findPython();
  if (spawnSync(cmd, [...args, '-m', 'venv', `${server}/.venv`], { stdio: 'inherit' }).status) fail('Could not create server/.venv.');
}
if (!existsSync(stamp) || readFileSync(stamp, 'utf8') !== wanted) {
  const pip = spawnSync(python, ['-m', 'pip', 'install', '--quiet', '--disable-pip-version-check', '-r', `${server}/requirements.txt`], { stdio: 'inherit' });
  if (pip.status) fail('Could not install the server packages. Check the internet connection and try again.');
  writeFileSync(stamp, wanted);
}

if (process.argv.includes('--test')) {
  const r = spawnSync(python, ['-W', 'ignore', '-m', 'unittest', 'discover', '-s', `${server}/tests`], { stdio: 'inherit' });
  process.exit(r.status ?? 1);
}

const children = [];
const start = (cmd, args, options = {}) => {
  const child = spawn(cmd, args, { stdio: 'inherit', cwd: root, ...options });
  children.push(child);
  // If either half stops, the other is of no use.
  child.on('exit', (code) => stop(code ?? 0));
};
let stopping = false;
function stop(code) {
  if (stopping) return;
  stopping = true;
  for (const c of children) c.kill();
  process.exitCode = code;
}
process.on('SIGINT', () => stop(0));
process.on('SIGTERM', () => stop(0));

// The game server only ever listens on this computer. Vite passes `/ws` on to it.
start(python, ['-m', 'uvicorn', 'app:app', '--app-dir', server, '--host', '127.0.0.1', '--port', port, '--log-level', 'warning', '--ws-max-size', '16384']);
spawnSync(process.execPath, [`${root}scripts/setup-assets.mjs`], { stdio: 'inherit', cwd: root });
start(process.execPath, [`${root}node_modules/vite/bin/vite.js`, ...(lan ? ['--host'] : [])], { env: { ...process.env, SKY_PORT: port, SKY_LAN: lan ? '1' : '' } });

if (lan) {
  const addresses = Object.values(networkInterfaces()).flat().filter((a) => a && a.family === 'IPv4' && !a.internal).map((a) => a.address);
  setTimeout(() => {
    console.log('\nFriends on the same network can open one of these:');
    for (const a of addresses) console.log(`  https://${a}:5173/`);
    console.log('Browsers only allow the webcam on secure pages, so this uses a certificate made on this\ncomputer. They will warn about it once. Choose "Advanced", then continue.\n');
  }, 2500);
}
