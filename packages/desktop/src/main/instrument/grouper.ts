/**
 * The third model over the whole recording (A5b, step 4; dettato's `grouper/core.py`): for every
 * note, which instrument it sounds like and a place in a space where the notes of one instrument
 * sit together. It sees 24 seconds of notes and audio at a time, every 12. What to do with its
 * answers is in tracks.ts.
 */
import { asHalf, clamp, lowerBound, rint } from "./numbers.js";
import { DEPTH, KEYS, type TapStore } from "./taps.js";
import { FRAME, LOWEST, readNotes, type Heard, type Maps } from "./transcriber.js";
import { INSTRUMENTS } from "./instruments.js";
import { RATE } from "./tuning.js";

const WINDOW_SECONDS = 24;
const HOP_SECONDS = 12;
const MAX_NOTES = 768;
/** The audio of a window starts this much before it and ends this much after. */
const BEFORE = 0.5;
const AFTER = 1;
const WINDOW_SAMPLES = (BEFORE + WINDOW_SECONDS + AFTER) * RATE;
/** Frames averaged of the state over the note (1 s at most) and of the attack (200 ms). */
const NOTE_FRAMES = 50;
const ATTACK_FRAMES = 10;
/** A note takes the voice of the transcriber's note of its pitch, if one starts this close. */
const SAME_VOICE = 0.1;
/** Numbers per note besides the states. */
export const SCALARS = 12;
const PLACE = 32;
const STATE = 176;
const KINDS = INSTRUMENTS.length;

export interface GroupInput {
  /** Seconds, seconds, MIDI pitch. */
  onset: number;
  offset: number;
  pitch: number;
}

/** What is known of each note, by onset and pitch. */
export interface NoteFeatures {
  count: number;
  /** `SCALARS` per note: onset, offset, pitch, voice (0 or 1), and eight odds read off the maps. */
  scalars: Float32Array;
  /** Three states per note: at its start, over it, and of its attack. */
  states: Float32Array;
}

/** The notes with what the transcriber's second average says of each. */
export function noteFeatures(notes: readonly GroupInput[], heard: Pick<Heard, "subMaps" | "subHidden" | "subStem">): NoteFeatures {
  const maps: Maps = heard.subMaps;
  const T = maps.frames;
  const own = readNotes(maps);
  const sorted = notes
    .map((n) => {
      let near: { d: number; voice: number } | null = null;
      for (const o of own) {
        if (o.pitch !== n.pitch) continue;
        const d = Math.abs(o.onset - n.onset);
        if (!near || d < near.d) near = { d, voice: o.voice - 1 };
      }
      return { ...n, offset: Math.max(n.offset, n.onset + 0.02), voice: near && near.d <= SAME_VOICE ? near.voice : 0 };
    })
    .sort((a, b) => a.onset - b.onset || a.pitch - b.pitch);
  const scalars = new Float32Array(sorted.length * SCALARS);
  const states = new Float32Array(sorted.length * 3 * DEPTH);
  const sum = new Float64Array(DEPTH);
  sorted.forEach((n, i) => {
    const l = clamp(n.pitch - LOWEST, 0, KEYS - 1);
    const t0 = clamp(rint(n.onset / FRAME), 0, T - 1);
    const te = Math.min(Math.max(Math.ceil(n.offset / FRAME), t0 + 1), T);
    const at = (m: Float32Array, t: number) => m[clamp(t, 0, T - 1) * KEYS + l]!;
    const max3 = (m: Float32Array, t: number) => Math.max(at(m, t - 1), at(m, t), at(m, t + 1));
    const mean = (m: Float32Array) => {
      let s = 0;
      for (let t = t0; t < te; t++) s += at(m, t);
      return s / (te - t0);
    };
    scalars.set(
      [n.onset, n.offset, n.pitch, n.voice, max3(maps.onset, t0), max3(maps.onset2, t0), at(maps.frame, t0), at(maps.frame2, t0), mean(maps.frame), mean(maps.frame2), max3(maps.offset, te - 1), max3(maps.offset2, te - 1)],
      i * SCALARS,
    );
    const put = (k: number, store: TapStore, to: number) => {
      sum.fill(0);
      store.addTo(sum, l, t0, to);
      let top = 0;
      for (let c = 0; c < DEPTH; c++) {
        sum[c] = sum[c]! / (to - t0);
        top = Math.max(top, Math.abs(sum[c]!));
      }
      // In 127 steps of its own largest number, kept at half precision: how the model learned them.
      const scale = Math.max(top, 1e-6) / 127;
      const kept = asHalf(scale);
      for (let c = 0; c < DEPTH; c++) states[(i * 3 + k) * DEPTH + c] = asHalf(clamp(rint(sum[c]! / scale), -127, 127) * kept);
    };
    put(0, heard.subHidden, t0 + 1);
    put(1, heard.subHidden, Math.min(te, t0 + NOTE_FRAMES));
    put(2, heard.subStem, Math.min(te, t0 + ATTACK_FRAMES));
  });
  return { count: sorted.length, scalars, states };
}

export interface GrouperInput {
  /** Notes in the window, filled up to a multiple of 64. */
  size: number;
  audio: Float32Array;
  notes: Float32Array;
  mask: Uint8Array;
  states: Float32Array;
}
/** Per note: odds of each instrument before they are made to add up, its place and its state. */
export interface GrouperOutput {
  kinds: Float32Array;
  place: Float32Array;
  state: Float32Array;
}
export type GrouperModel = (window: GrouperInput) => Promise<GrouperOutput>;

/** Rows of `width` numbers. */
export interface Table {
  width: number;
  data: Float64Array;
}

/** A window's own answers: where it starts and, for each of its notes, its place and its odds. */
export interface WindowAnswer {
  start: number;
  notes: number[];
  place: Table;
  kinds: Table;
}

export interface Answers {
  kinds: Table;
  place: Table;
  state: Table;
  windows: WindowAnswer[];
}

/** How central a moment is in a window: 1 in the middle, never under 0.05. */
export const centrality = (onset: number, start: number): number => clamp(1 - Math.abs((onset - start) / WINDOW_SECONDS - 0.5) * 2, 0.05, 1);

/** Windows that hold every note; one with too many is followed by another from its middle. */
export function noteWindows(onsets: ArrayLike<number>): Array<{ start: number; from: number; to: number }> {
  const out: Array<{ start: number; from: number; to: number }> = [];
  const n = onsets.length;
  if (n === 0) return out;
  const end = onsets[n - 1]!;
  for (let t0 = 0; t0 <= end; ) {
    const a = lowerBound(onsets, t0);
    const b = lowerBound(onsets, t0 + WINDOW_SECONDS);
    const to = Math.min(b, a + MAX_NOTES);
    if (to > a) out.push({ start: t0, from: a, to });
    if (b >= n && a + MAX_NOTES >= b) break;
    t0 = b - a > MAX_NOTES ? Math.max(t0 + HOP_SECONDS / 4, onsets[a + MAX_NOTES / 2]!) : t0 + HOP_SECONDS;
  }
  return out;
}

/** Every note through the model, averaged over the windows that hold it. */
export async function ask(y: Float32Array, f: NoteFeatures, model: GrouperModel, progress: (done: number) => void = () => {}): Promise<Answers> {
  const n = f.count;
  const onsets = Float32Array.from({ length: n }, (_, i) => f.scalars[i * SCALARS]!);
  const kinds: Table = { width: KINDS, data: new Float64Array(n * KINDS) };
  const place: Table = { width: PLACE, data: new Float64Array(n * PLACE) };
  const state: Table = { width: STATE, data: new Float64Array(n * STATE) };
  const weights = new Float64Array(n);
  const best = new Float64Array(n).fill(-1);
  const windows: WindowAnswer[] = [];
  const jobs = noteWindows(onsets);
  for (const [j, job] of jobs.entries()) {
    const notes = Array.from({ length: job.to - job.from }, (_, i) => job.from + i);
    // Fewer than four notes are repeated up to four: the model never saw fewer.
    const seen = notes.length >= 4 ? notes : Array.from({ length: 4 }, (_, i) => notes[i % notes.length]!);
    const size = Math.min(MAX_NOTES, Math.ceil(Math.max(8, seen.length) / 64) * 64);
    const input: GrouperInput = { size, audio: new Float32Array(WINDOW_SAMPLES), notes: new Float32Array(size * SCALARS), mask: new Uint8Array(size), states: new Float32Array(size * 3 * DEPTH) };
    const first = Math.round((job.start - BEFORE) * RATE);
    for (let i = 0; i < WINDOW_SAMPLES; i++) {
      const x = y[first + i];
      // As 16-bit audio, which is what the model learned from.
      if (x !== undefined) input.audio[i] = clamp(rint(x * 32768), -32768, 32767) / 32768;
    }
    for (let i = 0; i < size; i++) {
      const id = seen[i];
      if (id === undefined) {
        input.notes[i * SCALARS + 2] = 60;
        continue;
      }
      input.mask[i] = 1;
      input.notes.set(f.scalars.subarray(id * SCALARS, (id + 1) * SCALARS), i * SCALARS);
      input.notes[i * SCALARS] = input.notes[i * SCALARS]! - job.start;
      input.notes[i * SCALARS + 1] = Math.min(input.notes[i * SCALARS + 1]! - job.start, WINDOW_SECONDS + AFTER);
      input.states.set(f.states.subarray(id * 3 * DEPTH, (id + 1) * 3 * DEPTH), i * 3 * DEPTH);
    }
    const o = await model(input);
    const answer: WindowAnswer = { start: job.start, notes, place: { width: PLACE, data: new Float64Array(notes.length * PLACE) }, kinds: { width: KINDS, data: new Float64Array(notes.length * KINDS) } };
    notes.forEach((id, i) => {
      const w = centrality(onsets[id]!, job.start);
      weights[id] = weights[id]! + w;
      let top = -Infinity;
      let sum = 0;
      for (let k = 0; k < KINDS; k++) top = Math.max(top, o.kinds[i * KINDS + k]!);
      for (let k = 0; k < KINDS; k++) sum += Math.exp(o.kinds[i * KINDS + k]! - top);
      for (let k = 0; k < KINDS; k++) {
        const p = Math.exp(o.kinds[i * KINDS + k]! - top) / sum;
        kinds.data[id * KINDS + k] = kinds.data[id * KINDS + k]! + p * w;
        answer.kinds.data[i * KINDS + k] = p;
      }
      for (let k = 0; k < PLACE; k++) {
        const e = o.place[i * PLACE + k]!;
        place.data[id * PLACE + k] = place.data[id * PLACE + k]! + e * w;
        answer.place.data[i * PLACE + k] = e;
      }
      if (w > best[id]!) {
        best[id] = w;
        for (let k = 0; k < STATE; k++) state.data[id * STATE + k] = o.state[i * STATE + k]!;
      }
    });
    windows.push(answer);
    progress((j + 1) / jobs.length);
  }
  for (let i = 0; i < n; i++) {
    for (let k = 0; k < KINDS; k++) kinds.data[i * KINDS + k] = kinds.data[i * KINDS + k]! / weights[i]!;
    let len = 0;
    for (let k = 0; k < PLACE; k++) len += place.data[i * PLACE + k]! ** 2;
    len = Math.max(Math.sqrt(len), 1e-9);
    for (let k = 0; k < PLACE; k++) place.data[i * PLACE + k] = place.data[i * PLACE + k]! / len;
  }
  return { kinds, place, state, windows };
}
