/**
 * The note a sound is, for the sampler's keyboard (SA2; ESTUDIO_SAMPLER.md, 3.3): its class from the
 * file's name if it says one, its octave (or all of it) from listening. Heard with the McLeod pitch
 * method: how alike the sound is to itself a period later, in many moments; what most of them agree on.
 */
import { keyInPack } from "../shared/pack-names.js";
import type { RootNote } from "../shared/sampler.js";

const RATE = 11025;
const WINDOW = 1024;
const MOMENTS = 48;
/** 32 Hz to 1,100 Hz: under it there is rumble; over it, the lags are too coarse. */
const LONGEST = Math.floor(RATE / 32);
const SHORTEST = Math.floor(RATE / 1100);
const CLEAR = 0.75;

/** One moment's pitch in MIDI notes, with decimals; null if it has none. */
function pitchAt(x: Float32Array, at: number): number | null {
  const like = new Float64Array(LONGEST + 2);
  for (let lag = SHORTEST - 1; lag <= LONGEST + 1; lag++) {
    let both = 0;
    let all = 1e-12;
    for (let i = 0; i < WINDOW; i++) {
      const a = x[at + i]!;
      const b = x[at + i + lag]!;
      both += a * b;
      all += a * a + b * b;
    }
    like[lag] = (2 * both) / all;
  }
  let most = 0;
  const peaks: number[] = [];
  // Only after it first stops being like itself: near zero everything is.
  let lag = SHORTEST;
  while (lag <= LONGEST && like[lag]! > 0 && like[lag]! <= like[lag - 1]!) lag++;
  for (; lag <= LONGEST; lag++)
    if (like[lag]! > like[lag - 1]! && like[lag]! >= like[lag + 1]!) {
      peaks.push(lag);
      most = Math.max(most, like[lag]!);
    }
  if (most < CLEAR) return null;
  const first = peaks.find((p) => like[p]! >= 0.9 * most)!;
  const [a, b, c] = [like[first - 1]!, like[first]!, like[first + 1]!];
  const exact = first + (a - c === 0 ? 0 : (0.5 * (a - c)) / (a - 2 * b + c));
  return 69 + 12 * Math.log2(RATE / exact / 440);
}

/** The note most of a sound is on; null when there is none to speak of (drums, noise, a chord). */
export function heardNote(samples: Float32Array, rate: number): number | null {
  const step = rate / RATE;
  const n = Math.floor(samples.length / step);
  const x = new Float32Array(n);
  // Averaged over each step: enough to keep the highs from folding onto a low note.
  for (let i = 0; i < n; i++) {
    let sum = 0;
    const [from, to] = [Math.floor(i * step), Math.max(Math.floor(i * step) + 1, Math.floor((i + 1) * step))];
    for (let k = from; k < to; k++) sum += samples[k]!;
    x[i] = sum / (to - from);
  }
  const room = n - WINDOW - LONGEST - 2;
  if (room <= 0) return null;
  const places = Array.from({ length: MOMENTS }, (_, i) => Math.floor((room * i) / (MOMENTS - 1)));
  const loud = places.map((p) => Math.sqrt(x.subarray(p, p + WINDOW).reduce((s, v) => s + v * v, 0) / WINDOW));
  const top = Math.max(...loud);
  if (top < 1e-4) return null;
  const heard = places.filter((_, i) => loud[i]! > top * 0.1);
  const notes = heard.map((p) => pitchAt(x, p)).filter((v): v is number => v !== null);
  let best: number | null = null;
  let most = 0;
  for (const v of notes) {
    const near = notes.filter((w) => Math.abs(w - v) < 0.6);
    if (near.length > most) {
      most = near.length;
      best = near.reduce((s, w) => s + w, 0) / near.length;
    }
  }
  return best !== null && most >= Math.max(1, heard.length * 0.35) ? Math.round(best) : null;
}

export function rootNote(name: string, samples: Float32Array, rate: number): RootNote | null {
  const heard = heardNote(samples, rate);
  const said = keyInPack(name);
  // The name says which note and not how high: the nearest to what is heard, or to middle C.
  if (said) {
    const near = heard ?? 60;
    return { note: near + ((((said.tonic - near) % 12) + 18) % 12) - 6, from: "name" };
  }
  return heard === null ? null : { note: heard, from: "heard" };
}
