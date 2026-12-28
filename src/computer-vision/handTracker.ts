import { FilesetResolver, HandLandmarker } from '@mediapipe/tasks-vision';
import type { RawHand } from '../gesture-recognition/types.ts';

const LOCAL_MODEL = `${import.meta.env.BASE_URL}models/hand_landmarker.task`;
const REMOTE_MODEL =
  'https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task';

export type TrackerStatus = 'idle' | 'loading' | 'running' | 'lost' | 'denied' | 'error';

export interface TrackerStats {
  fps: number;
  latencyMs: number;
  delegate: 'GPU' | 'CPU';
}

const describeCameraError = (err: unknown): { status: TrackerStatus; message: string } => {
  const name = err instanceof DOMException ? err.name : '';
  if (name === 'NotAllowedError')
    return { status: 'denied', message: 'Camera access is blocked. Allow it in the address bar, then try again.' };
  if (name === 'NotFoundError' || name === 'OverconstrainedError')
    return { status: 'error', message: 'No camera found. Plug one in, then try again.' };
  if (name === 'NotReadableError')
    return { status: 'error', message: 'Another app is using the camera. Close it, then try again.' };
  return { status: 'error', message: `Hand tracking could not start: ${err instanceof Error ? err.message : err}` };
};

/**
 * Owns the webcam stream and the MediaPipe landmarker. Frames are processed on
 * this device and never leave the browser.
 */
export class HandTracker {
  readonly video = document.createElement('video');
  status: TrackerStatus = 'idle';
  message = '';
  stats: TrackerStats = { fps: 0, latencyMs: 0, delegate: 'GPU' };
  onHands: (hands: RawHand[], now: number, aspect: number) => void = () => {};
  onStatus: (status: TrackerStatus, message: string) => void = () => {};

  private landmarker: HandLandmarker | null = null;
  private stream: MediaStream | null = null;
  private raf = 0;
  private lastVideoTime = -1;
  private lastFrameAt = 0;
  private starting: Promise<void> | null = null;

  constructor() {
    this.video.playsInline = true;
    this.video.muted = true;
    // Plugging the camera back in recovers without a click.
    navigator.mediaDevices?.addEventListener('devicechange', () => {
      if (this.status === 'lost') void this.start();
    });
  }

  start(): Promise<void> {
    if (this.status === 'running') return Promise.resolve();
    this.starting ??= this.doStart().finally(() => (this.starting = null));
    return this.starting;
  }

  private setStatus(status: TrackerStatus, message = '') {
    this.status = status;
    this.message = message;
    this.onStatus(status, message);
  }

  private async doStart() {
    this.setStatus('loading', 'Starting camera');
    try {
      if (!navigator.mediaDevices) throw new Error('camera access needs https or localhost');
      this.releaseStream();
      this.stream = await navigator.mediaDevices.getUserMedia({
        video: { width: { ideal: 640 }, height: { ideal: 480 }, frameRate: { ideal: 60, min: 15 }, facingMode: 'user' },
        audio: false,
      });
      const track = this.stream.getVideoTracks()[0];
      track.addEventListener('ended', () => this.lose());
      this.video.srcObject = this.stream;
      await this.video.play();

      if (!this.landmarker) {
        this.setStatus('loading', 'Loading hand model');
        this.landmarker = await this.createLandmarker();
      }
      this.lastFrameAt = performance.now();
      this.setStatus('running');
      cancelAnimationFrame(this.raf);
      this.raf = requestAnimationFrame(this.loop);
    } catch (err) {
      console.error('[tracker]', err);
      this.releaseStream();
      const { status, message } = describeCameraError(err);
      this.setStatus(status, message);
    }
  }

  private async createLandmarker() {
    const fileset = await FilesetResolver.forVisionTasks(`${import.meta.env.BASE_URL}mediapipe/wasm`);
    const head = await fetch(LOCAL_MODEL, { method: 'HEAD' }).catch(() => null);
    // Dev servers answer unknown paths with index.html, so check the type too.
    const isLocal = head?.ok && !head.headers.get('content-type')?.includes('text/html');
    const create = (delegate: 'GPU' | 'CPU') =>
      HandLandmarker.createFromOptions(fileset, {
        baseOptions: { modelAssetPath: isLocal ? LOCAL_MODEL : REMOTE_MODEL, delegate },
        runningMode: 'VIDEO',
        numHands: 2,
        minHandDetectionConfidence: 0.55,
        minHandPresenceConfidence: 0.55,
        minTrackingConfidence: 0.5,
      });
    try {
      this.stats.delegate = 'GPU';
      return await create('GPU');
    } catch (err) {
      console.warn('[tracker] GPU delegate unavailable, using CPU', err);
      this.stats.delegate = 'CPU';
      return create('CPU');
    }
  }

  private loop = () => {
    if (this.status !== 'running' || !this.landmarker) return;
    this.raf = requestAnimationFrame(this.loop);
    const now = performance.now();
    const v = this.video;

    if (v.readyState < 2 || v.currentTime === this.lastVideoTime) {
      // Some drivers stall silently instead of ending the track. Background tabs
      // are throttled, so only count time while visible.
      if (document.visibilityState === 'visible' && now - this.lastFrameAt > 3000) this.lose();
      return;
    }
    const gap = now - this.lastFrameAt;
    this.lastVideoTime = v.currentTime;
    this.lastFrameAt = now;

    const result = this.landmarker.detectForVideo(v, now);
    const latency = performance.now() - now;
    if (gap > 0 && gap < 1000) this.stats.fps += (1000 / gap - this.stats.fps) * 0.1;
    this.stats.latencyMs += (latency - this.stats.latencyMs) * 0.15;

    const hands = result.landmarks.map((landmarks, i) => ({
      landmarks,
      worldLandmarks: result.worldLandmarks[i],
      score: result.handedness[i]?.[0]?.score ?? 0,
    }));
    this.onHands(hands, now, v.videoWidth / v.videoHeight || 4 / 3);
  };

  private lose() {
    if (this.status !== 'running') return;
    this.releaseStream();
    this.onHands([], performance.now(), 4 / 3);
    this.setStatus('lost', 'Camera disconnected. Reconnect it to keep flying.');
  }

  private releaseStream() {
    cancelAnimationFrame(this.raf);
    this.stream?.getTracks().forEach((t) => t.stop());
    this.stream = null;
    this.video.srcObject = null;
  }

  stop() {
    this.releaseStream();
    this.setStatus('idle');
  }
}
