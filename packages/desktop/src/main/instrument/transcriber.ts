/**
 * The first model over a whole recording (A5b, step 2; dettato's `transcriber/core.py` and
 * `decode.py`): it hears 8 seconds at a time, every 2 seconds, the windows are averaged, and the
 * notes are read off the averaged maps. The same pass keeps what the two later models read.
 */
import { clamp, lowerBound } from "./numbers.js";
import { KEYS, TapAverage } from "./taps.js";
import { RATE } from "./tuning.js";

/** Seconds per frame of the maps. */
export const FRAME = 0.02;
/** MIDI pitch of the lowest key. */
export const LOWEST = 21;
export const WINDOW = 8 * RATE;
const WINDOW_FRAMES = 400;
const STEP = WINDOW / 4;
/** The last model reads an average of its own, over every other window. */
const SUB_STEP = WINDOW / 2;

/** The six maps: a note's start, its sounding and its end, for the two voices a key can hold. */
export const MAPS = ["onset", "frame", "offset", "onset2", "frame2", "offset2"] as const;
export type MapName = (typeof MAPS)[number];
/** Frames × keys, row by row. */
export type Maps = Record<MapName, Float32Array> & { frames: number };

/** What the network gives for one window: the six maps before their sigmoid, and its two states. */
export interface WindowOutput {
  maps: Record<MapName, Float32Array>;
  hidden: Float32Array;
  stem: Float32Array;
}
export type TranscriberModel = (window: Float32Array) => Promise<WindowOutput>;

export interface Heard {
  /** Averages over every window: the transcriber's notes and the repairer. */
  maps: Maps;
  hidden: TapAverage;
  /** Averages over every other window: the grouper. */
  subMaps: Maps;
  subHidden: TapAverage;
  subStem: TapAverage;
  close(): void;
}

class MapAverage {
  readonly sums: Record<MapName, Float32Array>;
  readonly weight: Float32Array;
  constructor(private readonly frames: number) {
    this.sums = Object.fromEntries(MAPS.map((m) => [m, new Float32Array(frames * KEYS)])) as Record<MapName, Float32Array>;
    this.weight = new Float32Array(frames);
  }
  add(o: WindowOutput, a: number, b: number, skip: number, w: Float32Array): void {
    for (const m of MAPS) {
      const from = o.maps[m];
      const to = this.sums[m];
      for (let t = a; t < b; t++) {
        const wt = w[t - a + skip]!;
        const i = (t - a + skip) * KEYS;
        for (let l = 0; l < KEYS; l++) to[t * KEYS + l] = to[t * KEYS + l]! + wt / (1 + Math.exp(-from[i + l]!));
      }
    }
    for (let t = a; t < b; t++) this.weight[t] = this.weight[t]! + w[t - a + skip]!;
  }
  finish(): Maps {
    for (const m of MAPS) {
      const s = this.sums[m];
      for (let t = 0; t < this.frames; t++) {
        const ws = Math.max(this.weight[t]!, 1e-6);
        for (let l = 0; l < KEYS; l++) s[t * KEYS + l] = s[t * KEYS + l]! / ws;
      }
    }
    return { ...this.sums, frames: this.frames };
  }
}

/** Above this many seconds the states go to a temporary file: they would take over a gigabyte of memory. */
const MEMORY_SECONDS = 120;

/** The whole recording through the network, once. `progress` goes from 0 to 1. */
export async function hear(y: Float32Array, model: TranscriberModel, progress: (done: number) => void = () => {}, inFile = y.length > MEMORY_SECONDS * RATE): Promise<Heard> {
  const frames = Math.ceil(y.length / RATE / FRAME);
  const pad = WINDOW / 2;
  const padFrames = Math.round(pad / RATE / FRAME);
  const weights = Float32Array.from({ length: WINDOW_FRAMES }, (_, i) => 0.5 - 0.5 * Math.cos((2 * Math.PI * (i + 1)) / (WINDOW_FRAMES + 1)));
  const all = new MapAverage(frames);
  const sub = new MapAverage(frames);
  const taps: TapAverage[] = [];
  const close = () => taps.forEach((t) => t.close());
  try {
    for (let i = 0; i < 3; i++) taps.push(new TapAverage(frames, WINDOW_FRAMES, inFile));
    const [hidden, subHidden, subStem] = taps as [TapAverage, TapAverage, TapAverage];
    const count = Math.ceil((y.length + pad) / STEP);
    for (let i = 0; i < count; i++) {
      const s0 = i * STEP;
      const window = new Float32Array(WINDOW);
      const from = s0 - pad;
      window.set(y.subarray(clamp(from, 0, y.length), clamp(from + WINDOW, 0, y.length)), Math.max(0, -from));
      const g0 = Math.round(s0 / RATE / FRAME) - padFrames;
      const a = Math.max(0, g0);
      const b = Math.min(frames, g0 + WINDOW_FRAMES);
      if (b > a) {
        const o = await model(window);
        hidden.add(o.hidden, a, b, a - g0, weights, all.weight);
        if (s0 % SUB_STEP === 0) {
          subHidden.add(o.hidden, a, b, a - g0, weights, sub.weight);
          subStem.add(o.stem, a, b, a - g0, weights, sub.weight);
          sub.add(o, a, b, a - g0, weights);
        }
        // The weights last: the states' finished frames are divided by what they had until now.
        all.add(o, a, b, a - g0, weights);
      }
      progress((i + 1) / count);
    }
    hidden.finish(all.weight);
    subHidden.finish(sub.weight);
    subStem.finish(sub.weight);
    return { maps: all.finish(), hidden, subMaps: sub.finish(), subHidden, subStem, close };
  } catch (e) {
    close();
    throw e;
  }
}

/** A note the transcriber heard, in seconds of the audio it was given. */
export interface TranscribedNote {
  onset: number;
  offset: number;
  pitch: number;
  /** How sure it was of the start, from 0 to 1. */
  conf: number;
  /** Which of the key's two voices. */
  voice: 1 | 2;
}

const FRAME_TH = 0.4;
const OFFSET_TH = 0.3;
/** Frames the sound stays low before the note counts as over. */
const LOW_FRAMES = 2;
/** Starts this close to a surer one on the same key are the same start. */
const SAME_START = 3;
const MIN_SECONDS = 0.02;
const OFFSET_FROM = 2;

/** The frames where a map peaks on a key, at or above `th` (of a plateau, the first). */
function peaks(p: Float32Array, frames: number, l: number, th: number): number[] {
  const out: number[] = [];
  for (let t = 0; t < frames; t++) {
    const v = p[t * KEYS + l]!;
    if (v < th) continue;
    if (t > 0 && !(v > p[(t - 1) * KEYS + l]!)) continue;
    if (t + 1 < frames && !(v >= p[(t + 1) * KEYS + l]!)) continue;
    out.push(t);
  }
  return out;
}

/** Where between frames a peak really is, from its neighbours: at most half a frame away. */
function refine(p: Float32Array, frames: number, t: number, l: number): number {
  const c = p[t * KEYS + l]!;
  const a = t > 0 ? p[(t - 1) * KEYS + l]! : c;
  const b = t + 1 < frames ? p[(t + 1) * KEYS + l]! : c;
  const den = 2 * (c - Math.min(a, b));
  return den <= 1e-6 ? 0 : clamp((b - a) / den, -0.5, 0.5);
}

/** The notes of the maps, both voices, by onset, end and pitch. */
export function readNotes(maps: Maps): TranscribedNote[] {
  const T = maps.frames;
  const notes: TranscribedNote[] = [];
  for (const [voice, on, fr, off, th] of [
    [1, maps.onset, maps.frame, maps.offset, 0.25],
    [2, maps.onset2, maps.frame2, maps.offset2, 0.3],
  ] as const) {
    for (let l = 0; l < KEYS; l++) {
      let starts = peaks(on, T, l, th);
      if (starts.length === 0) continue;
      if (starts.length > 1) {
        const dropped = new Set<number>();
        for (const s of [...starts].sort((x, z) => on[z * KEYS + l]! - on[x * KEYS + l]!)) {
          if (dropped.has(s)) continue;
          for (const o of starts) if (o !== s && Math.abs(o - s) <= SAME_START) dropped.add(o);
        }
        starts = starts.filter((s) => !dropped.has(s));
      }
      const ends = peaks(off, T, l, OFFSET_TH);
      const lows: number[] = [];
      for (let t = 0; t < T; t++) {
        let low = true;
        for (let k = 0; k < LOW_FRAMES && low; k++) if (t + k < T && !(fr[(t + k) * KEYS + l]! < FRAME_TH)) low = false;
        if (low) lows.push(t);
      }
      starts.forEach((t0, i) => {
        const u0 = t0 + refine(on, T, t0, l);
        const next = starts[i + 1] ?? T;
        const quiet = lows[lowerBound(lows, t0 + 1)] ?? T;
        const end = ends[lowerBound(ends, t0 + OFFSET_FROM)] ?? T;
        let u1: number;
        if (end < T && end <= Math.min(quiet, next)) u1 = end + refine(off, T, end, l);
        else if (quiet <= next) u1 = quiet - 0.5;
        else u1 = next + (next < T ? refine(on, T, next, l) : 0);
        const onset = u0 * FRAME;
        notes.push({ onset, offset: Math.max(u1 * FRAME, onset + MIN_SECONDS), pitch: LOWEST + l, conf: on[clamp(Math.round(u0), 0, T - 1) * KEYS + l]!, voice });
      });
    }
  }
  return notes.sort((x, z) => x.onset - z.onset || x.offset - z.offset || x.pitch - z.pitch);
}
