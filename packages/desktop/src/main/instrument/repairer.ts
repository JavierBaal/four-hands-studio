/**
 * The second model (A5b, step 3; dettato's `evidence/repair.py` and the reading of its answers in
 * `evidence/model.py`): with what the transcriber saw around each note, it drops the notes that
 * are not there, corrects starts and ends, and adds the ones that were missed.
 */
import { EVIDENCE } from "./evidence.js";
import { argmax, clamp, lowerBound, rint, round4 } from "./numbers.js";
import type { TranscribedNote } from "./transcriber.js";

/** Seconds of notes the model sees together. */
const WINDOW_SECONDS = 8;
/** A window with more notes than this is left as it was. */
const MAX_NOTES = 4096;
const KEEP_TH = 0.4;
const INSERT_TH = 0.6;
/** Two notes of a pitch this close are the same note. */
const SAME_NOTE = 0.03;

/** The answers are odds over small steps of time, spread around the note. */
const STARTS = { count: 201, step: 0.005, from: -0.5, reach: 10 };
const LENGTHS = { count: 161, step: 0.05, from: -4, reach: 3 };
const SLOTS = 2;
const NEW_PITCHES = 49;
const NEW_STARTS = { count: 401, step: 0.01, from: -1, reach: 5 };
const NEW_LENGTHS = 128;
const SLOT_NUMBERS = 1 + NEW_PITCHES + NEW_STARTS.count + NEW_LENGTHS;

const LENGTH_CENTRES = Float32Array.from({ length: NEW_LENGTHS }, (_, i) => {
  const edge = (k: number) => Math.exp(Math.log(0.01) + (k * (Math.log(16) - Math.log(0.01))) / NEW_LENGTHS);
  return Math.sqrt(edge(i) * edge(i + 1));
});

export interface RepairInput {
  pitch: BigInt64Array;
  velocity: BigInt64Array;
  onset: Float32Array;
  duration: Float32Array;
  evidence: Float32Array;
}
export interface RepairOutput {
  keep: Float32Array;
  start: Float32Array;
  length: Float32Array;
  insert: Float32Array;
}
export type RepairerModel = (window: RepairInput) => Promise<RepairOutput>;

export interface RepairedNote {
  onset: number;
  offset: number;
  pitch: number;
  /** Added by the repairer. */
  inserted: boolean;
  score: number;
}

const sigmoid = (x: number) => 1 / (1 + Math.exp(-x));

/** `count` numbers as odds that add up to one. */
function softmax(x: Float32Array, from: number, count: number): Float32Array {
  let top = -Infinity;
  for (let i = 0; i < count; i++) top = Math.max(top, x[from + i]!);
  const out = new Float32Array(count);
  let sum = 0;
  for (let i = 0; i < count; i++) sum += out[i] = Math.exp(x[from + i]! - top);
  for (let i = 0; i < count; i++) out[i] = out[i]! / sum;
  return out;
}

/** The step whose neighbourhood, `reach` steps to each side, holds the most odds. */
function densest(x: Float32Array, from: number, { count, reach }: { count: number; reach: number }): number {
  const p = softmax(x, from, count);
  let best = 0;
  let top = -1;
  for (let i = 0; i < count; i++) {
    // In single precision and in order, as the model's own code adds them.
    let s = 0;
    for (let k = Math.max(0, i - reach); k <= Math.min(count - 1, i + reach); k++) s = Math.fround(s + p[k]!);
    if (s > top) {
      top = s;
      best = i;
    }
  }
  return best;
}

/** The length whose neighbourhood (a fifth of it, at least 50 ms) holds the most odds. */
function likeliestLength(x: Float32Array, from: number): number {
  const p = softmax(x, from, NEW_LENGTHS);
  const near = Array.from(LENGTH_CENTRES, (c) => {
    const tol = Math.max(0.2 * c, 0.05);
    return LENGTH_CENTRES.reduce((s, d, j) => (Math.abs(d - c) <= tol ? s + p[j]! : s), 0);
  });
  return LENGTH_CENTRES[argmax(near)]!;
}

interface Row extends RepairedNote {
  inserted: boolean;
}

/**
 * A kept note is never taken away. An added one goes when a kept note of its pitch starts beside
 * it, and between two added ones side by side the likelier stays.
 */
function withoutRepeats(rows: Row[]): Row[] {
  const kept = new Map<number, number[]>();
  for (const r of rows) if (!r.inserted) kept.set(r.pitch, [...(kept.get(r.pitch) ?? []), r.onset]);
  const added = rows.filter((r) => r.inserted && !kept.get(r.pitch)?.some((t) => Math.abs(t - r.onset) < SAME_NOTE)).sort((a, b) => a.pitch - b.pitch || a.onset - b.onset);
  const out = new Set(added);
  for (let i = 0; i + 1 < added.length; i++) {
    const a = added[i]!;
    const b = added[i + 1]!;
    if (a.pitch !== b.pitch || b.onset - a.onset >= SAME_NOTE || !out.has(a)) continue;
    out.delete(a.score >= b.score ? b : a);
  }
  return rows.filter((r) => !r.inserted || out.has(r));
}

/** The transcriber's notes, repaired. `rows` is their evidence (evidence.ts), in the same order. */
export async function repair(notes: readonly TranscribedNote[], rows: Float32Array, model: RepairerModel): Promise<RepairedNote[]> {
  // As the model learned them: times to a tenth of a millisecond, how sure the start was as a velocity.
  const input = notes
    .map((n, i) => {
      const on = Math.fround(round4(n.onset));
      return { on, off: Math.fround(Math.max(round4(n.offset), round4(n.onset) + 1e-3)), pitch: n.pitch, velocity: clamp(rint(1 + (126 * (n.conf - 0.25)) / 0.75), 1, 127), row: i };
    })
    .sort((a, b) => a.on - b.on || a.pitch - b.pitch);
  const onsets = input.map((n) => n.on);
  const end = input.reduce((m, n) => Math.max(m, n.off), 0);
  const out: Row[] = [];
  const asItWas = (n: (typeof input)[number]) => void out.push({ onset: n.on, offset: n.off, pitch: n.pitch, inserted: false, score: 1 });
  // A note already sounding when the recording starts is read a hair before it: no window has it.
  input.slice(0, lowerBound(onsets, 0)).forEach(asItWas);
  for (let t0 = 0; input.length > 0 && t0 < end + WINDOW_SECONDS; t0 += WINDOW_SECONDS) {
    const lo = lowerBound(onsets, t0);
    const hi = lowerBound(onsets, t0 + WINDOW_SECONDS);
    if (hi <= lo) continue;
    const window = input.slice(lo, hi);
    if (window.length > MAX_NOTES) {
      window.forEach(asItWas);
      continue;
    }
    const m = window.length;
    const ev = new Float32Array(m * EVIDENCE);
    window.forEach((n, i) => ev.set(rows.subarray(n.row * EVIDENCE, (n.row + 1) * EVIDENCE), i * EVIDENCE));
    const onset = Float32Array.from(window, (n) => n.on - t0);
    const duration = Float32Array.from(window, (n) => Math.max(n.off - n.on, 0));
    const o = await model({ pitch: BigInt64Array.from(window, (n) => BigInt(n.pitch)), velocity: BigInt64Array.from(window, (n) => BigInt(n.velocity)), onset, duration, evidence: ev });
    window.forEach((n, i) => {
      const keep = sigmoid(o.keep[i]!);
      const on = Math.fround(onset[i]! + densest(o.start, i * STARTS.count, STARTS) * STARTS.step + STARTS.from);
      // A note whose corrected start leaves the window is dropped.
      if (keep >= KEEP_TH && on >= 0 && on < WINDOW_SECONDS) {
        const length = Math.max(duration[i]!, 1e-4) * Math.exp(densest(o.length, i * LENGTHS.count, LENGTHS) * LENGTHS.step + LENGTHS.from);
        out.push({ onset: on + t0, offset: Math.fround(on + length) + t0, pitch: n.pitch, inserted: false, score: keep });
      }
      for (let s = 0; s < SLOTS; s++) {
        const at = (i * SLOTS + s) * SLOT_NUMBERS;
        const score = sigmoid(o.insert[at]!);
        if (score < INSERT_TH) continue;
        const pitch = clamp(n.pitch + argmax(o.insert, at + 1, at + 1 + NEW_PITCHES) - (NEW_PITCHES - 1) / 2, 0, 127);
        const start = Math.fround(onset[i]! + densest(o.insert, at + 1 + NEW_PITCHES, NEW_STARTS) * NEW_STARTS.step + NEW_STARTS.from);
        if (start < 0 || start >= WINDOW_SECONDS) continue;
        const length = likeliestLength(o.insert, at + 1 + NEW_PITCHES + NEW_STARTS.count);
        out.push({ onset: start + t0, offset: Math.fround(start + length) + t0, pitch, inserted: true, score });
      }
    });
  }
  return withoutRepeats(out).map((r) => ({ ...r, onset: round4(r.onset), offset: round4(Math.max(r.offset, r.onset + 0.01)) }));
}
