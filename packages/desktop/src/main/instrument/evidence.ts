/**
 * What the repairer reads for each transcribed note (A5b, step 3; dettato's
 * `evidence/features.py`): 769 numbers. 33 come from the maps around the note, in its own voice,
 * in the key's other voice and in the keys a semitone, an octave and two overtones away; the rest
 * are the transcriber's state at the note's start and its mean over the note.
 */
import { asHalf, clamp, rint } from "./numbers.js";
import { DEPTH, KEYS, type TapStore } from "./taps.js";
import { FRAME, LOWEST, type Maps, type TranscribedNote } from "./transcriber.js";

const MAP_NUMBERS = 33;
export const EVIDENCE = MAP_NUMBERS + 2 * DEPTH;
/** The states are read in steps of 1/32, as the repairer learned them. */
const STEPS = 32;
const NEIGHBOURS = [-1, 1, -12, 12, 19, 24];

/** Writes `x` standardised and in steps at `out[at…]`, and gives the logarithm of its spread. */
function standardise(x: Float64Array, out: Float32Array, at: number): number {
  let mean = 0;
  for (const v of x) mean += v;
  mean /= DEPTH;
  let spread = 0;
  for (const v of x) spread += (v - mean) ** 2;
  spread = Math.sqrt(spread / DEPTH) + 1e-6;
  for (let c = 0; c < DEPTH; c++) out[at + c] = rint(clamp((x[c]! - mean) / spread, -3.96, 3.96) * STEPS) / STEPS;
  return Math.log(spread);
}

/** One row of `EVIDENCE` numbers per note, in the notes' order. */
export function evidence(maps: Maps, hidden: TapStore, notes: readonly TranscribedNote[]): Float32Array {
  const T = maps.frames;
  const out = new Float32Array(notes.length * EVIDENCE);
  const state = new Float64Array(DEPTH);
  notes.forEach((n, i) => {
    const l = n.pitch - LOWEST;
    const a = clamp(rint(n.onset / FRAME), 0, T - 1);
    const b = clamp(rint(n.offset / FRAME), a + 1, T);
    const span = Math.max(b - a, 1);
    const [on, fr, off, on2, fr2] = n.voice === 1 ? [maps.onset, maps.frame, maps.offset, maps.onset2, maps.frame2] : [maps.onset2, maps.frame2, maps.offset2, maps.onset, maps.frame];
    const at = (m: Float32Array, t: number, key = l) => m[clamp(t, 0, T - 1) * KEYS + key]!;
    const f: number[] = [];
    for (let d = -2; d <= 2; d++) f.push(at(on, a + d));
    for (let j = 0; j < 8; j++) f.push(at(fr, a + Math.floor((j * span) / 8)));
    for (const k of [1, 3, 6, 12]) f.push(at(fr, b - 1 + k));
    let before = 0;
    for (let k = 1; k <= 5; k++) if (a - k >= 0) before = Math.max(before, at(fr, a - k));
    f.push(before);
    let top = 0;
    let where = 0;
    for (let t = a + 1, j = 1; t < Math.min(b + 12, T); t++, j++) {
      const v = off[t * KEYS + l]!;
      if (j === 1 || v > top) {
        top = v;
        where = Math.min(j / span, 2);
      }
    }
    f.push(top, where, at(off, b - 1));
    f.push(Math.max(at(on2, a - 1), at(on2, a), at(on2, a + 1)));
    f.push(at(fr2, a));
    let mean = 0;
    for (let j = 0; j < 4; j++) mean += at(fr2, a + Math.floor((j * span) / 4)) / 4;
    f.push(mean);
    f.push(n.voice === 2 ? 1 : 0);
    for (const d of NEIGHBOURS) {
      const k = l + d;
      f.push(k < 0 || k >= KEYS ? 0 : Math.max(at(maps.onset, a - 1, k), at(maps.onset, a, k), at(maps.onset, a + 1, k)));
    }
    const row = i * EVIDENCE;
    state.fill(0);
    hidden.addTo(state, l, a, a + 1);
    f.push(standardise(state, out, row + MAP_NUMBERS));
    state.fill(0);
    hidden.addTo(state, l, a, b);
    for (let c = 0; c < DEPTH; c++) state[c] = state[c]! / span;
    f.push(standardise(state, out, row + MAP_NUMBERS + DEPTH));
    f.forEach((v, j) => (out[row + j] = asHalf(v)));
  });
  return out;
}
