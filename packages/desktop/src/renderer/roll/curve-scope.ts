/**
 * The sound behind the curve in the window of «Curves» (FX4; docs/design.md, "The Curves window").
 *
 * While the window is open the engine tells what goes through the effect in moments of 64 samples:
 * how loud it came in, how loud it left, and where each curve was. Here they become a picture as
 * wide as the curve, drawn over again on each pass. They come in handfuls, some thirty times a
 * second, so they wait in a queue and leave it at their own pace: the line runs instead of jumping.
 */
import { CURVE_MODULES, type CurveModule } from "@fourhands/core";

/**
 * [in, out, left, right, sides, then where each of CURVE_MODULES is]: levels 0 to 1 and places 0 to 1
 * (-1: that curve is not running).
 */
export type CurveSlice = readonly number[];
const LEVELS = 5;
export interface CurveSlices {
  /** How long each one lasts. */
  seconds: number;
  slices: CurveSlice[];
}

/** What waits before the picture starts to move, and the most it can lag behind, in seconds. */
const LEAD = 0.05;
const LATE = 0.2;

export class CurveScope {
  readonly came: Float32Array;
  /** What left, over the middle and under it: the same, but for the pan (right and left). */
  readonly over: Float32Array;
  readonly under: Float32Array;
  /** Where the curve is now, 0 to 1; -1 when it is not running. */
  place = -1;
  private bin = -1;
  private queue: CurveSlice[] = [];
  private seconds = 64 / 44100;
  private owed = 0;
  private running = false;

  constructor(readonly bins: number) {
    this.came = new Float32Array(bins);
    this.over = new Float32Array(bins);
    this.under = new Float32Array(bins);
  }

  /** Another curve or another length: the picture starts again. */
  clear(): void {
    this.came.fill(0);
    this.over.fill(0);
    this.under.fill(0);
    this.place = -1;
    this.bin = -1;
  }

  take(news: CurveSlices): void {
    this.seconds = news.seconds > 0 ? news.seconds : this.seconds;
    this.queue.push(...news.slices);
  }

  /** `dt` seconds later. True while there is something to draw. */
  advance(dt: number, module: CurveModule): boolean {
    if (!this.running && this.queue.length * this.seconds < LEAD) return this.queue.length > 0;
    this.running = true;
    this.owed += dt / this.seconds;
    let n = Math.floor(this.owed);
    this.owed -= n;
    n = Math.max(n, this.queue.length - Math.ceil(LATE / this.seconds));
    for (const s of this.queue.splice(0, n)) this.draw(s, module);
    if (this.queue.length === 0) {
      this.running = false;
      this.owed = 0;
    }
    return this.running;
  }

  /** The song stopped: the picture stays, the line goes. */
  rest(): void {
    this.place = -1;
    this.bin = -1;
    this.queue = [];
    this.running = false;
  }

  private draw(s: CurveSlice, module: CurveModule): void {
    // An engine from before these curves sends fewer: nothing rather than a wrong place.
    const x = s.length === LEVELS + CURVE_MODULES.length ? s[LEVELS + CURVE_MODULES.indexOf(module)]! : -1;
    if (!(x >= 0)) {
      this.place = -1;
      this.bin = -1;
      return;
    }
    this.place = x;
    // Moving the pan, each side by itself; moving the width, only what is at the sides.
    const over = module === "pan" ? s[3]! : module === "width" ? s[4]! : s[1]!;
    const under = module === "pan" ? s[2]! : over;
    const bin = Math.min(this.bins - 1, Math.floor(x * this.bins));
    if (bin === this.bin) {
      this.came[bin] = Math.max(this.came[bin]!, s[0]!);
      this.over[bin] = Math.max(this.over[bin]!, over);
      this.under[bin] = Math.max(this.under[bin]!, under);
      return;
    }
    // A short curve crosses several columns at once: the ones on the way are its too.
    const step = this.bin < 0 ? 1 : (bin - this.bin + this.bins) % this.bins;
    for (let i = step < this.bins / 4 ? step - 1 : 0; i >= 0; i--) {
      const b = (bin - i + this.bins) % this.bins;
      this.came[b] = s[0]!;
      this.over[b] = over;
      this.under[b] = under;
    }
    this.bin = bin;
  }
}
