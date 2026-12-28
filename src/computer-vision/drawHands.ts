import type { Calibration } from '../controls/calibration.ts';
import type { GestureState } from '../gesture-recognition/gestureEngine.ts';

const BONES: [number, number][] = [
  [0, 1], [1, 2], [2, 3], [3, 4],
  [0, 5], [5, 6], [6, 7], [7, 8],
  [5, 9], [9, 10], [10, 11], [11, 12],
  [9, 13], [13, 14], [14, 15], [15, 16],
  [13, 17], [17, 18], [18, 19], [19, 20],
  [0, 17],
];

/** Draws the mirrored webcam frame, the landmarks and the steering overlay. */
export function drawHands(
  canvas: HTMLCanvasElement,
  video: HTMLVideoElement,
  state: GestureState,
  calibration: Calibration,
  deadZone: number,
) {
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  const { width: w, height: h } = canvas;
  ctx.clearRect(0, 0, w, h);
  if (video.readyState >= 2) {
    ctx.save();
    ctx.scale(-1, 1);
    ctx.globalAlpha = 0.75;
    ctx.drawImage(video, -w, 0, w, h);
    ctx.restore();
  }

  const { neutral, range } = calibration;
  const nx = neutral.x * w;
  const ny = neutral.y * h;
  ctx.lineWidth = 1;
  ctx.strokeStyle = 'rgba(255,255,255,0.35)';
  ctx.strokeRect(nx - range.left * w, ny - range.up * h, (range.left + range.right) * w, (range.up + range.down) * h);
  ctx.strokeStyle = 'rgba(255,190,92,0.9)';
  ctx.beginPath();
  ctx.ellipse(nx, ny, Math.max(deadZone * range.right * w, 3), Math.max(deadZone * range.up * h, 3), 0, 0, Math.PI * 2);
  ctx.stroke();

  state.hands.forEach((hand, i) => {
    const pt = (n: number): [number, number] => [(1 - hand.raw.landmarks[n].x) * w, hand.raw.landmarks[n].y * h];
    ctx.strokeStyle = i === 0 ? '#7fe0c3' : '#9fb4c7';
    ctx.lineWidth = Math.max(1.5, w / 200);
    ctx.beginPath();
    for (const [a, b] of BONES) {
      ctx.moveTo(...pt(a));
      ctx.lineTo(...pt(b));
    }
    ctx.stroke();
    ctx.fillStyle = '#ffffff';
    for (let n = 0; n < 21; n++) {
      ctx.beginPath();
      ctx.arc(...pt(n), Math.max(1.6, w / 180), 0, Math.PI * 2);
      ctx.fill();
    }
  });

  if (state.position) {
    const x = state.position.x * w;
    const y = state.position.y * h;
    ctx.strokeStyle = '#ffbe5c';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(nx, ny);
    ctx.lineTo(x, y);
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(x, y, w / 45, 0, Math.PI * 2);
    ctx.stroke();
  }
}
