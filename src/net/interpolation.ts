import { Quaternion, Vector3 } from 'three';
import { clamp, damp } from '../utils/math.ts';
import type { Sample } from './protocol.ts';

/** Learns how far the server's clock is from ours. Answers that came back fastest are trusted most. */
export class ServerClock {
  private samples: { rtt: number; offset: number }[] = [];
  offset = 0;
  /** Round trip in ms. */
  ping = 0;

  /** `sent` and `received` are our time, `server` is the time in the answer. All in ms. */
  add(sent: number, received: number, server: number) {
    const rtt = received - sent;
    if (!(rtt >= 0) || rtt > 5000) return;
    this.samples = [...this.samples, { rtt, offset: server + rtt / 2 - received }].slice(-10);
    const best = this.samples.reduce((a, b) => (b.rtt < a.rtt ? b : a));
    this.offset = best.offset;
    this.ping = this.ping ? this.ping * 0.8 + rtt * 0.2 : rtt;
  }
  now(local = performance.now()) {
    return local + this.offset;
  }
}

/** Longest time a jet flies on by itself when no news arrives, ms. */
const COAST = 350;

/**
 * The recent path of somebody else's jet. We show it a moment in the past, so
 * that there is nearly always a sample on either side of the moment we draw, and
 * join them with a curve that respects the speed at both ends.
 */
export class Track {
  private samples: Sample[] = [];
  private delay = 140;
  /** How late news has been arriving, ms. */
  private late = 80;
  private a = new Vector3();

  readonly position = new Vector3();
  readonly velocity = new Vector3();
  readonly quaternion = new Quaternion();

  /** `now` is the server time at which the sample arrived. */
  add(s: Sample, now: number) {
    const last = this.samples.at(-1);
    if (last && s.t <= last.t) return;
    // After a respawn or a long silence the old path means nothing.
    if (last && (s.t - last.t > 1500 || s.position.distanceTo(last.position) > 1200)) this.samples = [];
    this.samples.push(s);
    if (this.samples.length > 24) this.samples.shift();
    const late = clamp(now - s.t, 0, 500);
    this.late = late > this.late ? late : this.late * 0.985 + late * 0.015;
  }

  clear() {
    this.samples = [];
  }
  get newest() {
    return this.samples.at(-1) ?? null;
  }

  /** Works out where the jet is at this server time. Returns the sample in force, or null without any news. */
  at(now: number, dt: number): Sample | null {
    const { samples } = this;
    if (!samples.length) return null;
    this.delay = damp(this.delay, clamp(this.late + 60, 90, 450), 1.5, dt);
    const t = now - this.delay;
    let i = samples.length - 1;
    while (i > 0 && samples[i].t > t) i--;
    const from = samples[i];
    const to = samples[i + 1];
    if (to && t >= from.t) {
      const span = (to.t - from.t) / 1000;
      const u = clamp((t - from.t) / 1000 / span, 0, 1);
      const u2 = u * u;
      const u3 = u2 * u;
      this.position.copy(from.position).multiplyScalar(2 * u3 - 3 * u2 + 1)
        .addScaledVector(from.velocity, (u3 - 2 * u2 + u) * span)
        .addScaledVector(to.position, 3 * u2 - 2 * u3)
        .addScaledVector(to.velocity, (u3 - u2) * span);
      this.velocity.lerpVectors(from.velocity, to.velocity, u);
      this.quaternion.slerpQuaternions(from.quaternion, to.quaternion, u);
      return from;
    }
    // Nothing newer: fly on in a straight line for a moment, then wait.
    const ahead = clamp(t - from.t, -200, COAST) / 1000;
    this.position.copy(from.position).add(this.a.copy(from.velocity).multiplyScalar(ahead));
    this.velocity.copy(from.velocity);
    this.quaternion.copy(from.quaternion);
    return from;
  }
}
