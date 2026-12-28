export interface StabilizerOptions {
  /** Confidence needed to switch to a new gesture. */
  enter: number;
  /** Lower confidence at which the active gesture is dropped (hysteresis). */
  exit: number;
  /** A new gesture must persist this long before it becomes active (debounce). */
  holdMs: number;
  /** The active gesture survives dropouts shorter than this. */
  releaseMs: number;
}

/** Debounce + hysteresis for a stream of (label, confidence) samples. */
export class GestureStabilizer<T extends string> {
  active: T | null = null;
  confidence = 0;
  activeSince = 0;
  options: StabilizerOptions;
  private candidate: T | null = null;
  private candidateSince = 0;
  private lastSeen = 0;

  constructor(options: StabilizerOptions) {
    this.options = options;
  }

  update(label: T | null, scoreOf: (label: T) => number, now: number): T | null {
    const { enter, exit, holdMs, releaseMs } = this.options;

    if (this.active) {
      const s = scoreOf(this.active);
      if (s >= exit) {
        this.lastSeen = now;
        this.confidence = s;
      } else if (now - this.lastSeen > releaseMs) {
        this.active = null;
        this.confidence = 0;
      }
    }

    if (label && label !== this.active && scoreOf(label) >= enter) {
      if (this.candidate !== label) {
        this.candidate = label;
        this.candidateSince = now;
      }
      if (now - this.candidateSince >= holdMs) {
        this.active = label;
        this.activeSince = now;
        this.lastSeen = now;
        this.confidence = scoreOf(label);
        this.candidate = null;
      }
    } else {
      this.candidate = null;
    }
    return this.active;
  }

  reset() {
    this.active = null;
    this.candidate = null;
    this.confidence = 0;
  }
}
