/**
 * How much each of the twelve notes sounds in an audio file (A4b, ESTUDIO_PISTAS_AUDIO.md, 14.5),
 * without any model: the steady partials of each moment, the harmonics taken off the notes that
 * bring them. shared/clip-key.ts says which key that is like.
 */
import type { HeardNotes } from "../../shared/clip-key.js";
import { fft } from "./fft.js";

const FFT = 4096;
const HOP = FFT / 2;
/** Below, the partials of a bass cannot be told apart; above there are few fundamentals. */
const LOWEST = 65;
const HIGHEST = 1500;
/** A partial this far under the loudest of its moment is left out. */
const QUIET = 0.05;
/** How loud a note's harmonics are taken to be, against it. */
const HARMONIC = 0.6;

/** About 11 kHz, after a low pass: only the notes matter, and it is far less work. */
function slower(samples: Float32Array, rate: number): { samples: Float32Array; rate: number } {
  const by = Math.max(1, Math.floor(rate / 11000));
  if (by === 1) return { samples, rate };
  const reach = by * 4;
  const kernel = Float64Array.from({ length: 2 * reach + 1 }, (_, i) => {
    const x = ((i - reach) / by) * 0.9;
    const sinc = x === 0 ? 1 : Math.sin(Math.PI * x) / (Math.PI * x);
    return sinc * (0.5 + 0.5 * Math.cos((Math.PI * (i - reach)) / (reach + 1)));
  });
  const gain = kernel.reduce((a, b) => a + b, 0);
  const out = new Float32Array(Math.floor(samples.length / by));
  for (let n = 0; n < out.length; n++) {
    let sum = 0;
    const at = n * by - reach;
    for (let k = 0; k < kernel.length; k++) sum += (samples[at + k] ?? 0) * kernel[k]!;
    out[n] = sum / gain;
  }
  return { samples: out, rate: rate / by };
}

/** The twelve notes of some audio, tuned to itself (a recording may be some cents off A440). */
export function notesIn(input: Float32Array, inputRate: number): HeardNotes | null {
  const { samples, rate } = slower(input, inputRate);
  if (samples.length < FFT) return null;
  const window = Float64Array.from({ length: FFT }, (_, i) => 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / FFT));
  const re = new Float64Array(FFT);
  const im = new Float64Array(FFT);
  const mag = new Float64Array(FFT / 2);
  const from = Math.max(5, Math.floor((LOWEST * FFT) / rate));
  const to = Math.min(FFT / 2 - 6, Math.ceil((HIGHEST * FFT) / rate));
  const moments: Array<Array<{ note: number; level: number }>> = [];
  let steady = 0;
  let all = 0;
  for (let at = 0; at + FFT <= samples.length; at += HOP) {
    for (let i = 0; i < FFT; i++) {
      re[i] = samples[at + i]! * window[i]!;
      im[i] = 0;
    }
    fft(re, im);
    let top = 0;
    for (let i = from - 5; i <= to + 5; i++) {
      mag[i] = Math.hypot(re[i]!, im[i]!);
      if (i >= from && i <= to) top = Math.max(top, mag[i]!);
    }
    if (top < 1e-3) continue;
    const peaks: Array<{ note: number; level: number }> = [];
    for (let i = from; i <= to; i++) {
      const m = mag[i]!;
      all += m * m;
      if (m < top * QUIET || m < mag[i - 1]! || m <= mag[i + 1]!) continue;
      // Between two bins: the parabola through the three loudest, in decibels.
      const a = Math.log(mag[i - 1]! + 1e-12);
      const b = Math.log(m);
      const c = Math.log(mag[i + 1]! + 1e-12);
      const hz = ((i + (0.5 * (a - c)) / (a - 2 * b + c)) * rate) / FFT;
      peaks.push({ note: 69 + 12 * Math.log2(hz / 440), level: m / top });
      // A note is a narrow peak; noise is not. How much of the sound is narrow says if it has notes.
      if (mag[i - 4]! + mag[i + 4]! < m * 0.25) for (let k = -2; k <= 2; k++) steady += mag[i + k]! ** 2;
    }
    moments.push(peaks);
  }
  // How far from A440 it is as a whole.
  let x = 0;
  let y = 0;
  for (const p of moments.flat()) {
    x += Math.sqrt(p.level) * Math.cos(2 * Math.PI * p.note);
    y += Math.sqrt(p.level) * Math.sin(2 * Math.PI * p.note);
  }
  const off = Math.atan2(y, x) / (2 * Math.PI);
  const chroma = new Array<number>(12).fill(0);
  // A note brings its harmonics with it, a fifth and a third among them that nobody plays. So in
  // each moment the notes are taken from the lowest up, each with what its harmonics would sound.
  for (const peaks of moments) {
    const left = peaks.map((p) => p.level);
    peaks.forEach((p, i) => {
      if (left[i]! <= 0) return;
      const note = p.note - off;
      const pitch = Math.round(note);
      chroma[((pitch % 12) + 12) % 12]! += Math.sqrt(left[i]!) * (1 - 2 * Math.abs(note - pitch));
      for (let k = i + 1; k < peaks.length; k++) {
        const times = 2 ** ((peaks[k]!.note - p.note) / 12);
        const h = Math.round(times);
        if (h > 1 && h <= 10 && Math.abs(12 * Math.log2(times / h)) < 0.4) left[k]! -= left[i]! * HARMONIC;
      }
    });
  }
  const sum = chroma.reduce((a, b) => a + b, 0);
  return sum > 0 ? { chroma: chroma.map((v) => Math.round((v / sum) * 1e5) / 1e5), tonal: Math.round(Math.min(1, steady / all) * 1e3) / 1e3 } : null;
}
