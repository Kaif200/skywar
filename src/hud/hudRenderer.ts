import { type PerspectiveCamera, Vector3 } from 'three';
import { PADS, terrainHeight } from '../environment/world.ts';
import type { Simulation } from '../game/simulation.ts';
import { clamp, clamp01, DEG, wrapAngle } from '../utils/math.ts';

const INK = '#d6f5ea';
const DIM = 'rgba(214,245,234,0.82)';
const FAINT = 'rgba(214,245,234,0.22)';
const AMBER = '#ffbe5c';
const RED = '#ff6a55';
const FRIEND = '#7fe0c3';
const PANEL = 'rgba(8,16,22,0.42)';
const KNOTS = 1.944;
const FEET = 3.281;

const p = new Vector3();

export interface HudOptions {
  cockpit: boolean;
  /** Leaves out the instruments, for shots that are only there to be looked at. */
  cinema: boolean;
  /** Visibility of the opening title. */
  title: number;
  /** 0..1 of the black bars drawn over the picture, which text has to avoid. */
  bars: number;
  hold: number;
  message: string | null;
  /** Who shot down whom, online. */
  news: { text: string; mine: boolean }[];
}

/** Draws the whole flight HUD onto a 2D canvas laid over the scene. */
export function drawHud(ctx: CanvasRenderingContext2D, w: number, h: number, sim: Simulation, camera: PerspectiveCamera, opts: HudOptions) {
  const { flight: f, combat: c } = sim;
  const u = clamp(Math.min(w / 1280, h / 720), 0.62, 1.35);
  const cx = w / 2;
  const cy = h / 2;
  const blink = sim.elapsed % 0.4 < 0.24;

  const font = (size: number, weight = 500) => (ctx.font = `${weight} ${Math.round(size * u)}px "Barlow Condensed", sans-serif`);
  const text = (s: string, x: number, y: number, color = INK, align: CanvasTextAlign = 'left') => {
    ctx.textAlign = align;
    ctx.fillStyle = color;
    ctx.fillText(s, x, y);
  };
  const line = (x1: number, y1: number, x2: number, y2: number) => {
    ctx.beginPath();
    ctx.moveTo(x1, y1);
    ctx.lineTo(x2, y2);
    ctx.stroke();
  };
  /** World point to screen, or null when behind the camera. */
  const project = (v: Vector3) => {
    p.copy(v).project(camera);
    return p.z > 1 ? null : { x: (p.x * 0.5 + 0.5) * w, y: (-p.y * 0.5 + 0.5) * h };
  };

  ctx.clearRect(0, 0, w, h);
  ctx.textBaseline = 'middle';
  ctx.lineWidth = 1.5 * u;
  ctx.shadowColor = 'rgba(0,0,0,0.55)';
  ctx.shadowBlur = 4 * u;

  const m = 22 * u;
  const hp = c.health / c.maxHealth;
  const ring = sim.rings[sim.ringIndex];
  /** Height of one black bar. */
  const bar239 = opts.bars * Math.max(0, (h - w / 2.39) / 2);

  const instruments = () => {
  // --- Heading tape ---
  const tapeW = 300 * u;
  const heading = ((f.heading / DEG) % 360 + 360) % 360;
  ctx.save();
  ctx.beginPath();
  ctx.rect(cx - tapeW / 2, 0, tapeW, 62 * u);
  ctx.clip();
  ctx.strokeStyle = DIM;
  for (let d = Math.floor((heading - 45) / 5) * 5; d <= heading + 45; d += 5) {
    const x = cx + ((d - heading) / 80) * tapeW;
    const major = d % 15 === 0;
    line(x, 44 * u, x, (major ? 53 : 49) * u);
    if (major) {
      const n = ((d % 360) + 360) % 360;
      font(n % 90 === 0 ? 18 : 14, n % 90 === 0 ? 600 : 500);
      text({ 0: 'N', 90: 'E', 180: 'S', 270: 'W' }[n] ?? String(n).padStart(3, '0'), x, 32 * u, n % 90 === 0 ? INK : DIM, 'center');
    }
  }
  ctx.restore();
  ctx.fillStyle = AMBER;
  ctx.beginPath();
  ctx.moveTo(cx, 56 * u);
  ctx.lineTo(cx - 6 * u, 65 * u);
  ctx.lineTo(cx + 6 * u, 65 * u);
  ctx.fill();

  // --- Speed and altitude readouts ---
  const sx = Math.min(330 * u, w * 0.34);
  const readout = (x: number, align: 'left' | 'right', label: string, value: string, sub: string, warn: boolean) => {
    ctx.fillStyle = PANEL;
    ctx.fillRect(align === 'left' ? x - 12 * u : x - 146 * u, cy - 50 * u, 158 * u, 88 * u);
    font(14);
    text(label, x, cy - 34 * u, DIM, align);
    font(40, 600);
    text(value, x, cy - 6 * u, warn ? RED : INK, align);
    font(15);
    text(sub, x, cy + 22 * u, DIM, align);
  };
  readout(cx - sx, 'right', 'Speed, kt', String(Math.round(f.speed * KNOTS)), `Mach ${(f.speed / 340).toFixed(2)}   ${f.gLoad.toFixed(1)} g`, f.stalled || (!f.onGround && f.speed < f.stallSpeed * 1.15));
  const agl = Math.max(0, f.heightAboveGround);
  readout(cx + sx, 'left', 'Altitude, ft', Math.round(f.altitude * FEET).toLocaleString('en-US'), `${Math.round(agl * FEET).toLocaleString('en-US')} above ground`, !f.onGround && !f.landingMode && agl < 60);

  // --- Pitch ladder (cockpit) and flight path marker ---
  if (opts.cockpit) {
    ctx.save();
    ctx.translate(cx, cy);
    ctx.rotate(-f.bank);
    const pxPerRad = h / (camera.fov * DEG);
    font(14);
    for (let d = -60; d <= 60; d += 10) {
      const y = (f.pitch - d * DEG) * pxPerRad;
      if (Math.abs(y) > 190 * u) continue;
      const half = (d === 0 ? 170 : 70) * u;
      ctx.strokeStyle = d === 0 ? INK : DIM;
      ctx.setLineDash(d < 0 ? [8 * u, 6 * u] : []);
      line(-half, y, -28 * u, y);
      line(28 * u, y, half, y);
      if (d) text(String(d), half + 8 * u, y, DIM);
    }
    ctx.restore();
    ctx.setLineDash([]);
  }
  if (f.speed > 30) {
    const nose = project(p.set(0, 0, -900).applyQuaternion(f.quaternion).add(f.position).clone());
    if (nose) {
      ctx.strokeStyle = INK;
      ctx.beginPath();
      ctx.arc(nose.x, nose.y, 5 * u, 0, Math.PI * 2);
      ctx.stroke();
      line(nose.x - 18 * u, nose.y, nose.x - 5 * u, nose.y);
      line(nose.x + 5 * u, nose.y, nose.x + 18 * u, nose.y);
      line(nose.x, nose.y - 5 * u, nose.x, nose.y - 13 * u);
    }
  }

  // --- Targets ---
  for (const e of c.enemies) {
    if (e.state === 'dying' || e.hidden) continue;
    const s = project(e.position);
    const isTarget = e === c.target;
    const locked = isTarget && c.lock >= 1;
    const dist = e.position.distanceTo(f.position);
    const onScreen = s && s.x > 0 && s.x < w && s.y > 0 && s.y < h;
    if (onScreen) {
      const r = clamp(9000 / dist, 11, 46) * u;
      ctx.strokeStyle = locked ? RED : isTarget ? AMBER : e.friendly ? FRIEND : DIM;
      if (e.label && !isTarget) {
        font(14, 600);
        text(e.label, s.x, s.y + r + 12 * u, e.friendly ? FRIEND : DIM, 'center');
      }
      // Friends get a name and a small mark instead of a box.
      if (e.friendly) {
        line(s.x - 6 * u, s.y - r, s.x, s.y - r + 6 * u);
        line(s.x, s.y - r + 6 * u, s.x + 6 * u, s.y - r);
        continue;
      }
      ctx.lineWidth = (isTarget ? 2 : 1.3) * u;
      // Corner brackets close in as the lock builds.
      const k = isTarget && !locked ? r * (1.7 - 0.7 * c.lock) : r;
      const q = k * 0.45;
      for (const [ax, ay] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) {
        ctx.beginPath();
        ctx.moveTo(s.x + ax * k, s.y + ay * (k - q));
        ctx.lineTo(s.x + ax * k, s.y + ay * k);
        ctx.lineTo(s.x + ax * (k - q), s.y + ay * k);
        ctx.stroke();
      }
      if (locked) {
        ctx.save();
        ctx.translate(s.x, s.y);
        ctx.rotate(Math.PI / 4);
        ctx.strokeRect(-r * 0.6, -r * 0.6, r * 1.2, r * 1.2);
        ctx.restore();
      }
      if (isTarget) {
        font(15, 600);
        text(`${e.label ?? e.profile.name}  ${(dist / 1000).toFixed(1)} km`, s.x, s.y + k + 14 * u, locked ? RED : AMBER, 'center');
        const bw = 44 * u;
        ctx.fillStyle = FAINT;
        ctx.fillRect(s.x - bw / 2, s.y + k + 24 * u, bw, 3 * u);
        ctx.fillStyle = locked ? RED : AMBER;
        ctx.fillRect(s.x - bw / 2, s.y + k + 24 * u, bw * clamp01(e.health / e.profile.health), 3 * u);
      }
    } else if (isTarget) pointer(e.position, AMBER, `${(dist / 1000).toFixed(1)} km`);
  }

  /** Arrow around the centre pointing at something off screen. */
  function pointer(target: Vector3, color: string, label: string) {
    const rel = target.clone().sub(camera.position).applyQuaternion(camera.quaternion.clone().invert());
    const a = Math.atan2(rel.y, rel.x);
    const r = 185 * u;
    const x = cx + Math.cos(a) * r;
    const y = cy - Math.sin(a) * r;
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(-a);
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.moveTo(13 * u, 0);
    ctx.lineTo(-6 * u, -8 * u);
    ctx.lineTo(-6 * u, 8 * u);
    ctx.fill();
    ctx.restore();
    font(14, 600);
    text(label, cx + Math.cos(a) * (r - 32 * u), cy - Math.sin(a) * (r - 32 * u), color, 'center');
  }

  // --- Gates, landing strips ---
  if (ring) {
    const s = project(ring.position);
    const d = `Gate ${sim.ringIndex + 1}  ${(ring.position.distanceTo(f.position) / 1000).toFixed(1)} km`;
    if (s && s.x > 0 && s.x < w && s.y > 0 && s.y < h) {
      font(15, 600);
      text(d, s.x, s.y - clamp(110000 / ring.position.distanceTo(f.position), 16, 200) * u, AMBER, 'center');
    } else pointer(ring.position, AMBER, d);
  }
  if (!f.onGround && (f.landingMode || sim.stage?.text.startsWith('Land'))) {
    const pads = [...PADS].sort((a, b) => Math.hypot(a.x - f.position.x, a.z - f.position.z) - Math.hypot(b.x - f.position.x, b.z - f.position.z));
    const wanted = sim.stage?.text.startsWith('Land') ? PADS.find((x) => sim.stage!.text.includes(x.name)) : null;
    const pad = wanted ?? pads[0];
    const at = new Vector3(pad.x, pad.height, pad.z);
    const label = `${pad.name}  ${(at.distanceTo(f.position) / 1000).toFixed(1)} km`;
    const s = project(at);
    if (s && s.x > 0 && s.x < w && s.y > 0 && s.y < h) {
      ctx.strokeStyle = AMBER;
      line(s.x, s.y - 6 * u, s.x, s.y - 30 * u);
      font(15, 600);
      text(label, s.x, s.y - 40 * u, AMBER, 'center');
    } else pointer(at, AMBER, label);
  }

  // In the cockpit the displays show engines, attitude and radar. The rest sits below the readouts.
  if (opts.cockpit && camera.aspect > 0.9) {
    const row = (side: -1 | 1, i: number, label: string, color: string) => text(label, cx + side * sx, cy + (58 + i * 22) * u, color, side < 0 ? 'right' : 'left');
    font(16, 600);
    row(-1, 0, `Hull ${Math.round(hp * 100)}%`, hp < 0.3 ? RED : hp < 0.6 ? AMBER : INK);
    row(-1, 1, c.evadeCooldown > 0 ? `Flares in ${Math.ceil(c.evadeCooldown)} s` : 'Flares ready', DIM);
    row(1, 0, `Missiles ${c.ammo}`, c.ammo ? INK : AMBER);
    row(1, 1, c.overheated ? 'Cannon hot' : 'Cannon ready', c.overheated ? RED : DIM);
  } else {
  // --- Aircraft status, bottom left ---
  ctx.fillStyle = PANEL;
  ctx.fillRect(m - 10 * u, h - m - 116 * u, 334 * u, 120 * u);
  const bar = (row: number, label: string, value: number, color: string, tag = '') => {
    const y = h - m - (4 - row) * 27 * u + 10 * u;
    font(15);
    text(label, m, y, DIM);
    const x = m + 72 * u;
    const bw = 150 * u;
    ctx.fillStyle = PANEL;
    ctx.fillRect(x, y - 4 * u, bw, 8 * u);
    ctx.fillStyle = color;
    ctx.fillRect(x, y - 4 * u, bw * clamp01(value), 8 * u);
    font(15, 600);
    text(tag || `${Math.round(value * 100)}%`, x + bw + 9 * u, y, color);
  };
  bar(1, 'Hull', hp, hp < 0.3 ? RED : hp < 0.6 ? AMBER : INK);
  bar(2, 'Fuel', f.fuel, f.fuel < 0.15 ? RED : INK);
  bar(3, 'Throttle', f.throttle, f.afterburner ? AMBER : INK, f.afterburner ? 'Afterburner' : !f.engineOn ? 'Engine off' : f.airbrake ? 'Air brake' : '');
  font(15);
  const flags = [f.gearDown ? 'Gear down' : 'Gear up', c.evadeCooldown > 0 ? `Flares in ${Math.ceil(c.evadeCooldown)} s` : 'Flares ready'];
  text(flags.join('    '), m, h - m - 4 * 27 * u + 6 * u, f.gearDown ? AMBER : DIM);

  // --- Artificial horizon and weapons, bottom centre ---
  const ar = 40 * u;
  const ay = h - m - ar;
  ctx.save();
  ctx.beginPath();
  ctx.arc(cx, ay, ar, 0, Math.PI * 2);
  ctx.fillStyle = '#3d7299';
  ctx.fill();
  ctx.clip();
  ctx.shadowBlur = 0;
  ctx.translate(cx, ay);
  ctx.rotate(-f.bank);
  const shift = clamp((f.pitch / (45 * DEG)) * ar, -ar * 1.2, ar * 1.2);
  ctx.fillStyle = '#6b4f35';
  ctx.fillRect(-ar * 2, shift, ar * 4, ar * 4);
  ctx.strokeStyle = '#f2f2ea';
  line(-ar * 2, shift, ar * 2, shift);
  ctx.strokeStyle = 'rgba(255,255,255,0.5)';
  for (const d of [-20, 20]) line(-ar * 0.25, shift + (d / 45) * ar, ar * 0.25, shift + (d / 45) * ar);
  ctx.restore();
  ctx.strokeStyle = DIM;
  ctx.beginPath();
  ctx.arc(cx, ay, ar, 0, Math.PI * 2);
  ctx.stroke();
  ctx.strokeStyle = AMBER;
  ctx.lineWidth = 2.5 * u;
  line(cx - ar * 0.6, ay, cx - ar * 0.2, ay);
  line(cx + ar * 0.2, ay, cx + ar * 0.6, ay);
  ctx.lineWidth = 1.5 * u;

  const wx = cx + ar + 24 * u;
  ctx.fillStyle = PANEL;
  ctx.fillRect(wx - 10 * u, ay - 30 * u, 152 * u, 56 * u);
  font(15);
  text('Missiles', wx, ay - 14 * u, DIM);
  for (let i = 0; i < c.maxAmmo; i++) {
    ctx.fillStyle = i < c.ammo ? (c.missileCooldown > 0 ? DIM : INK) : FAINT;
    ctx.fillRect(wx + (58 + i * 9) * u, ay - 20 * u, 4 * u, 12 * u);
  }
  text('Cannon', wx, ay + 10 * u, DIM);
  ctx.fillStyle = PANEL;
  ctx.fillRect(wx + 58 * u, ay + 6 * u, 72 * u, 7 * u);
  ctx.fillStyle = c.overheated ? RED : c.gunHeat > 0.7 ? AMBER : INK;
  ctx.fillRect(wx + 58 * u, ay + 6 * u, 72 * u * clamp01(c.overheated ? c.gunHeat : 1 - c.gunHeat), 7 * u);

  // --- Radar, bottom right ---
  const rr = 74 * u;
  const rx = w - m - rr;
  const ry = h - m - rr;
  const RANGE = 7000;
  ctx.fillStyle = 'rgba(8,16,22,0.55)';
  ctx.beginPath();
  ctx.arc(rx, ry, rr, 0, Math.PI * 2);
  ctx.fill();
  ctx.strokeStyle = FAINT;
  for (const k of [0.5, 1]) {
    ctx.beginPath();
    ctx.arc(rx, ry, rr * k, 0, Math.PI * 2);
    ctx.stroke();
  }
  line(rx, ry, rx - rr * 0.5, ry - rr * 0.866);
  line(rx, ry, rx + rr * 0.5, ry - rr * 0.866);
  const sweep = (sim.elapsed * 2.4) % (Math.PI * 2);
  ctx.strokeStyle = DIM;
  line(rx, ry, rx + Math.sin(sweep) * rr, ry - Math.cos(sweep) * rr);
  const blip = (x: number, z: number, draw: (bx: number, by: number, edge: boolean) => void) => {
    const dx = x - f.position.x;
    const dz = z - f.position.z;
    const a = wrapAngle(Math.atan2(dx, -dz) - f.heading);
    const raw = Math.hypot(dx, dz) / RANGE;
    const d = Math.min(raw, 1) * rr * 0.94;
    draw(rx + Math.sin(a) * d, ry - Math.cos(a) * d, raw > 1);
  };
  for (const pad of PADS)
    blip(pad.x, pad.z, (x, y, edge) => {
      ctx.fillStyle = edge ? FAINT : DIM;
      ctx.fillRect(x - 3 * u, y - 3 * u, 6 * u, 6 * u);
    });
  if (ring) blip(ring.position.x, ring.position.z, (x, y) => { ctx.strokeStyle = AMBER; ctx.beginPath(); ctx.arc(x, y, 5 * u, 0, 7); ctx.stroke(); });
  for (const e of c.enemies)
    if (e.state !== 'dying' && !e.hidden)
      blip(e.position.x, e.position.z, (x, y) => {
        ctx.fillStyle = e.friendly ? FRIEND : e === c.target ? AMBER : RED;
        ctx.beginPath();
        ctx.arc(x, y, (e === c.target ? 4.5 : 3.5) * u, 0, 7);
        ctx.fill();
      });
  for (const mi of c.missiles)
    if (mi.hostile && blink) blip(mi.position.x, mi.position.z, (x, y) => { ctx.fillStyle = '#fff'; ctx.fillRect(x - 2 * u, y - 2 * u, 4 * u, 4 * u); });
  ctx.fillStyle = INK;
  ctx.beginPath();
  ctx.moveTo(rx, ry - 6 * u);
  ctx.lineTo(rx - 4 * u, ry + 5 * u);
  ctx.lineTo(rx + 4 * u, ry + 5 * u);
  ctx.fill();

  }

  // --- Objective, top left ---
  if (sim.stage && !sim.outcome) {
    font(15);
    const total = sim.scenario.stages.length;
    text(total > 1 ? `${sim.scenario.title}, step ${sim.stageIndex + 1} of ${total}` : sim.scenario.title, m, 28 * u, DIM);
    font(21, 600);
    const words = sim.stage.text.split(' ');
    const maxW = Math.max(180, cx - tapeW / 2 - m * 2);
    let row = '';
    let y = 52 * u;
    for (const word of words) {
      if (ctx.measureText(`${row} ${word}`).width > maxW && row) {
        text(row, m, y);
        row = word;
        y += 24 * u;
      } else row = row ? `${row} ${word}` : word;
    }
    text(row, m, y);
    const progress = sim.stage.progress?.(sim);
    y += 28 * u;
    if (progress) {
      font(21, 600);
      text(progress, m, y, AMBER);
      y += 24 * u;
    }
    font(15);
    const mins = Math.floor(sim.elapsed / 60);
    const clock = `${mins}:${(sim.elapsed % 60).toFixed(1).padStart(4, '0')}`;
    if (sim.options.mode !== 'online') text(`Time ${clock}${c.kills ? `    Score ${c.score}` : ''}`, m, y, DIM);
    opts.news.forEach((n, i) => text(n.text, m, y + (i + 0.4) * 21 * u, n.mine ? AMBER : INK));
  }

  };
  if (!opts.cinema) instruments();

  // --- Radio line, or a subtitle in cinema shots ---
  if (opts.message) {
    font(opts.cinema ? 21 : 18);
    const tw = ctx.measureText(opts.message).width;
    if (opts.cinema) text(opts.message, cx, h - Math.max(bar239, 40 * u) - 26 * u, '#f3efe2', 'center');
    else {
      ctx.fillStyle = PANEL;
      ctx.fillRect(cx - tw / 2 - 14 * u, 82 * u, tw + 28 * u, 30 * u);
      text(opts.message, cx, 98 * u, INK, 'center');
    }
  }
  if (opts.title > 0) {
    ctx.save();
    ctx.globalAlpha = opts.title;
    const y = bar239 + 74 * u;
    font(52, 600);
    text(sim.scenario.title, m + 22 * u, y, '#f7f3e8');
    font(19);
    const clock = `${String(Math.floor(sim.hour)).padStart(2, '0')}:${String(Math.floor((sim.hour % 1) * 60)).padStart(2, '0')}`;
    text(`${f.spec.name}, ${clock}`, m + 24 * u, y + 38 * u, '#f7f3e8');
    ctx.restore();
  }

  // --- Warnings, most urgent first ---
  const ahead = f.position.y + f.velocity.y * 3.2 - Math.max(0, terrainHeight(f.position.x + f.velocity.x * 3.2, f.position.z + f.velocity.z * 3.2));
  const warnings: [boolean, string, string][] = [
    [c.incoming, 'Missile! Open both hands', RED],
    [f.stalled && !f.onGround, 'Stall: thumbs up, lower the nose', RED],
    [!f.onGround && !f.landingMode && ahead < 25, 'Pull up', RED],
    [sim.outOfBounds, 'Leaving the area. Turning back', AMBER],
    [f.fuel <= 0, 'Out of fuel', RED],
    [f.approachAssist, 'Approach assist is flying you in', INK],
    [c.overheated, 'Cannon overheated', AMBER],
  ];
  const active = sim.outcome || sim.downed ? undefined : warnings.find(([on]) => on);
  if (sim.status && !sim.outcome && !active) {
    font(24, 600);
    text(sim.status, cx, sim.downed ? h - Math.max(bar239, 40 * u) - 60 * u : cy + 118 * u, INK, 'center');
  }
  if (active && (blink || active[2] !== RED)) {
    font(27, 600);
    text(active[1], cx, cy + 118 * u, active[2], 'center');
  }
  if (sim.outcome) {
    font(44, 600);
    text(sim.options.mode === 'online' ? sim.outcome.title : sim.outcome.win ? 'Complete' : 'Aircraft lost', cx, cy - 20 * u, sim.outcome.win || sim.options.mode === 'online' ? INK : RED, 'center');
    font(21);
    text(sim.outcome.detail, cx, cy + 20 * u, INK, 'center');
  }
  if (opts.hold > 0.05) {
    ctx.strokeStyle = AMBER;
    ctx.lineWidth = 5 * u;
    ctx.beginPath();
    ctx.arc(cx, cy, 44 * u, -Math.PI / 2, -Math.PI / 2 + opts.hold * Math.PI * 2);
    ctx.stroke();
    font(18, 600);
    text('Hold to pause', cx, cy + 66 * u, AMBER, 'center');
  }

  // --- Speed streaks and damage vignette ---
  ctx.shadowBlur = 0;
  const rush = clamp01((f.speed - 230) / 170);
  if (rush > 0.02 && !f.crash) {
    ctx.lineWidth = 1.2 * u;
    for (let i = 0; i < 34; i++) {
      const a = i * 2.399 + Math.floor(sim.elapsed * 14 + i * 0.37) * 1.7;
      const t = (sim.elapsed * 1.9 + i * 0.618) % 1;
      const r0 = Math.hypot(w, h) * (0.3 + 0.24 * t);
      ctx.strokeStyle = `rgba(255,255,255,${0.17 * rush * t})`;
      line(cx + Math.cos(a) * r0, cy + Math.sin(a) * r0, cx + Math.cos(a) * r0 * (1.05 + 0.16 * rush), cy + Math.sin(a) * r0 * (1.05 + 0.16 * rush));
    }
  }
  const hurt = Math.max(clamp01(0.35 - hp) * 1.2, c.incoming ? 0.16 : 0);
  if (hurt > 0.01) {
    const g = ctx.createRadialGradient(cx, cy, h * 0.42, cx, cy, Math.hypot(cx, cy));
    g.addColorStop(0, 'rgba(200,30,15,0)');
    g.addColorStop(1, `rgba(200,30,15,${hurt})`);
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, w, h);
  }
}
