/**
 * How far a recording sits from A440 (A5b, step 1; dettato's `grouper/retune.py`). The model
 * learned its instruments at A440, so a recording clearly off it is resampled onto it and every
 * time is mapped back afterwards.
 */
import { resample } from "../voice/resample.js";
import { clamp } from "./numbers.js";

/** The rate the instrument model hears at. */
export const RATE = 16000;
/** Below this the recording is left as it is… */
const MIN_CENTS = 10;
/** …and also when its notes do not agree on where A is. */
const MIN_STRENGTH = 0.12;

const N_FFT = 8192;
const HOP = 1024;
const HARMONICS = 6;
const STEP_CENTS = 5;
const LOW_HZ = 65;
const HIGH_HZ = 1000;
/** Only the peaks above this share of the frame's highest count. */
const PEAK_SHARE = 0.5;

/** In-place FFT of a power-of-two length. */
function fft(re: Float64Array, im: Float64Array): void {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      [re[i], re[j]] = [re[j]!, re[i]!];
      [im[i], im[j]] = [im[j]!, im[i]!];
    }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const half = len >> 1;
    const a = (-2 * Math.PI) / len;
    for (let k = 0; k < half; k++) {
      const wr = Math.cos(a * k);
      const wi = Math.sin(a * k);
      for (let i = k; i < n; i += len) {
        const j = i + half;
        const xr = re[j]! * wr - im[j]! * wi;
        const xi = re[j]! * wi + im[j]! * wr;
        re[j] = re[i]! - xr;
        im[j] = im[i]! - xi;
        re[i] = re[i]! + xr;
        im[i] = im[i]! + xi;
      }
    }
  }
}

export interface Tuning {
  /** How far from A440, in cents, between -50 and 50. */
  cents: number;
  /** How much the notes agree on it, from 0 to 1. */
  strength: number;
  /** Seconds of the recording per second of the audio the model hears: 1 when it is left alone. */
  ratio: number;
}

/**
 * The harmonic salience of every pitch from 65 Hz to 1 kHz, 5 cents apart; in each frame, the
 * peaks above half the highest; and the mean of where those peaks fall between two semitones.
 */
export function tuning(y: Float32Array): Tuning {
  const none = { cents: 0, strength: 0, ratio: 1 };
  if (y.length < N_FFT) return none;
  const first = 1200 * Math.log2(LOW_HZ / 440);
  const count = Math.ceil((1200 * Math.log2(HIGH_HZ / 440) - first) / STEP_CENTS);
  const bins = N_FFT / 2 + 1;
  const win = Float64Array.from({ length: N_FFT }, (_, i) => 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (N_FFT - 1)));
  // Where each pitch's harmonics fall in the spectrum, worked out once.
  const at = new Int32Array(count * HARMONICS).fill(-1);
  const frac = new Float64Array(count * HARMONICS);
  for (let c = 0; c < count; c++) {
    const f0 = 440 * 2 ** ((first + c * STEP_CENTS) / 1200);
    for (let h = 0; h < HARMONICS; h++) {
      const b = ((h + 1) * f0 * N_FFT) / RATE;
      if (b >= bins - 2) continue;
      at[c * HARMONICS + h] = Math.floor(b);
      frac[c * HARMONICS + h] = b - Math.floor(b);
    }
  }
  const gain = Array.from({ length: HARMONICS }, (_, h) => 0.85 ** h);
  const re = new Float64Array(N_FFT);
  const im = new Float64Array(N_FFT);
  const mag = new Float64Array(bins);
  const sal = new Float64Array(count);
  let cos = 0;
  let sin = 0;
  let total = 0;
  const frames = 1 + Math.floor((y.length - N_FFT) / HOP);
  for (let f = 0; f < frames; f++) {
    for (let i = 0; i < N_FFT; i++) re[i] = y[f * HOP + i]! * win[i]!;
    im.fill(0);
    fft(re, im);
    for (let i = 0; i < bins; i++) mag[i] = Math.sqrt(Math.hypot(re[i]!, im[i]!));
    let top = 0;
    for (let c = 0; c < count; c++) {
      let s = 0;
      for (let h = 0; h < HARMONICS; h++) {
        const i = at[c * HARMONICS + h]!;
        if (i < 0) continue;
        const w = frac[c * HARMONICS + h]!;
        s += gain[h]! * ((1 - w) * mag[i]! + w * mag[i + 1]!);
      }
      sal[c] = s;
      if (s > top) top = s;
    }
    if (top <= 0) continue;
    for (let c = 1; c < count - 1; c++) {
      const a = sal[c - 1]!;
      const b = sal[c]!;
      const d = sal[c + 1]!;
      if (!(b > a && b >= d && b > PEAK_SHARE * top)) continue;
      const shift = clamp((0.5 * (a - d)) / (a - 2 * b + d - 1e-12), -1, 1);
      const angle = (2 * Math.PI * (first + c * STEP_CENTS + shift * STEP_CENTS)) / 100;
      cos += b * Math.cos(angle);
      sin += b * Math.sin(angle);
      total += b;
    }
  }
  if (total <= 0) return none;
  const cents = (Math.atan2(sin, cos) * 100) / (2 * Math.PI);
  const strength = Math.hypot(cos, sin) / total;
  const off = Math.abs(cents) >= MIN_CENTS && strength >= MIN_STRENGTH;
  return { cents, strength, ratio: off ? 2 ** (-cents / 1200) : 1 };
}

/** The recording played `ratio` times faster, so that it sits on A440. */
export function retune(y: Float32Array, ratio: number): Float32Array {
  return ratio === 1 ? y : resample(y, RATE, RATE / ratio);
}
