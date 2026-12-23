/**
 * The tempo of an audio file (A4a, ESTUDIO_PISTAS_AUDIO.md, 14.2), without any model: where its
 * sound changes (the hits, the starts of notes), and which steady beat explains those moments best
 * over the whole file. It says nothing when no beat does (a lone voice, a pad, a rubato piano).
 *
 * Measured on Fran's stems in ESTUDIO_PISTAS_AUDIO.md, 14.4.
 */

export interface HeardTempo {
  /** Beats per minute, to about a hundredth in a whole song. */
  bpm: number;
  /** How far the best beat stands out from the ones that mean nothing (over 1: worth saying). */
  sure: number;
}

/** A file's tempo as it is kept beside it. */
export interface HeardInFile {
  bpm: number;
  /** A whole number of bars: it was made to be repeated at any tempo. */
  loop: boolean;
}

const FFT = 1024;
/** Between two values of the envelope. The beat is a period over the whole file, far finer than this. */
const STEP_SECONDS = 0.008;
/** What a beat can be. Outside it, half or double is what a person would say. */
const SLOWEST = 60;
const FASTEST = 180;

const turns = new Map<number, { cos: Float64Array; sin: Float64Array }>();

/** In-place radix-2 FFT of `n` complex values. */
function fft(re: Float64Array, im: Float64Array): void {
  const n = re.length;
  let turn = turns.get(n);
  if (!turn) {
    const cos = Float64Array.from({ length: n / 2 }, (_, k) => Math.cos((-2 * Math.PI * k) / n));
    const sin = Float64Array.from({ length: n / 2 }, (_, k) => Math.sin((-2 * Math.PI * k) / n));
    turns.set(n, (turn = { cos, sin }));
  }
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
    const every = n / len;
    for (let k = 0; k < half; k++) {
      const c = turn.cos[k * every]!;
      const s = turn.sin[k * every]!;
      for (let i = k; i < n; i += len) {
        const j = i + half;
        const x = re[j]! * c - im[j]! * s;
        const y = re[j]! * s + im[j]! * c;
        re[j] = re[i]! - x;
        im[j] = im[i]! - y;
        re[i]! += x;
        im[i]! += y;
      }
    }
  }
}

export interface Envelope {
  /** Values per second. */
  rate: number;
  values: Float64Array;
}

/** How much louder each moment is than the one before, over 24 bands of the ear: the hits. */
export function hitEnvelope(samples: Float32Array, rate: number): Envelope {
  // Half the rate is enough to hear hits, and twice as fast.
  const every = rate >= 40000 ? 2 : 1;
  const r = rate / every;
  const hop = Math.max(1, Math.round(r * STEP_SECONDS));
  const n = Math.floor(samples.length / every);
  const at = (i: number) => (i < 0 || i >= n ? 0 : every === 1 ? samples[i]! : (samples[2 * i]! + samples[2 * i + 1]!) / 2);
  const window = Float64Array.from({ length: FFT }, (_, i) => 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / FFT));
  // Bands evenly spaced on the mel scale, from 40 Hz to 10 kHz.
  const mel = (hz: number) => 2595 * Math.log10(1 + hz / 700);
  const hz = (m: number) => 700 * (10 ** (m / 2595) - 1);
  const top = Math.min(10000, r / 2);
  const BANDS = 24;
  const edges = Array.from({ length: BANDS + 1 }, (_, i) => Math.round((hz(mel(40) + ((mel(top) - mel(40)) * i) / BANDS) * FFT) / r));
  const frames = Math.floor(n / hop) + 1;
  const out = new Float64Array(frames);
  let before: Float64Array = new Float64Array(BANDS);
  const re = new Float64Array(FFT);
  const im = new Float64Array(FFT);
  // Two frames per FFT: one in the real part, the next in the imaginary one.
  const bands = (index: number): [Float64Array, Float64Array] => {
    for (let i = 0; i < FFT; i++) {
      re[i] = at(index * hop - FFT / 2 + i) * window[i]!;
      im[i] = at((index + 1) * hop - FFT / 2 + i) * window[i]!;
    }
    fft(re, im);
    const a = new Float64Array(BANDS);
    const b = new Float64Array(BANDS);
    for (let k = 0; k < BANDS; k++) {
      let x = 0;
      let y = 0;
      const lo = edges[k]!;
      const hi = Math.max(lo + 1, edges[k + 1]!);
      for (let i = Math.max(1, lo); i < hi && i < FFT / 2; i++) {
        const j = FFT - i;
        const ar = (re[i]! + re[j]!) / 2;
        const ai = (im[i]! - im[j]!) / 2;
        const br = (im[i]! + im[j]!) / 2;
        const bi = (re[j]! - re[i]!) / 2;
        x += ar * ar + ai * ai;
        y += br * br + bi * bi;
      }
      // Loudness as the ear takes it, with a floor so silence does not count as a change.
      a[k] = Math.log(1 + 1000 * (4 / FFT) * Math.sqrt(x / (hi - lo)));
      b[k] = Math.log(1 + 1000 * (4 / FFT) * Math.sqrt(y / (hi - lo)));
    }
    return [a, b];
  };
  for (let f = 0; f < frames; f += 2) {
    for (const [g, now] of bands(f).entries()) {
      if (f + g >= frames) break;
      let sum = 0;
      if (f + g > 0) for (let k = 0; k < BANDS; k++) sum += Math.max(0, now[k]! - before[k]!);
      out[f + g] = sum;
      before = now;
    }
  }
  // Against the second around it, so a loud chorus does not outweigh the verse.
  const rateOut = r / hop;
  const reach = Math.round(rateOut * 0.5);
  const sums = new Float64Array(frames + 1);
  for (let i = 0; i < frames; i++) sums[i + 1] = sums[i]! + out[i]!;
  const values = new Float64Array(frames);
  for (let i = 0; i < frames; i++) {
    const lo = Math.max(0, i - reach);
    const hi = Math.min(frames, i + reach + 1);
    values[i] = Math.max(0, out[i]! - (sums[hi]! - sums[lo]!) / (hi - lo));
  }
  return { rate: rateOut, values };
}

/** How strongly the envelope repeats `hz` times a second over its whole length (0 to 1). */
export function pulse(env: Envelope, hz: number): number {
  const w = (2 * Math.PI * hz) / env.rate;
  const c = Math.cos(w);
  const s = Math.sin(w);
  let x = 1;
  let y = 0;
  let a = 0;
  let b = 0;
  let sum = 0;
  for (let i = 0; i < env.values.length; i++) {
    const v = env.values[i]!;
    a += v * x;
    b += v * y;
    sum += v;
    const nx = x * c - y * s;
    y = x * s + y * c;
    x = nx;
  }
  return sum > 0 ? Math.hypot(a, b) / sum : 0;
}

/** The beat and its eighths and sixteenths: music marks some of them, rarely all. */
const LEVELS = [1, 2, 4] as const;
/** A rival this close to the beat, or to a simple fraction of it, is the same beat. */
const SAME = 0.03;
const RELATED = [1 / 3, 1 / 2, 2 / 3, 3 / 4, 1, 4 / 3, 3 / 2, 2, 3];

/**
 * The steady beat of some audio, or null when there is none to hear. Half and double are both true
 * of any beat: the one nearest to a walking pace is said, and the clip's panel has ÷2 and ×2.
 */
export function heardTempo(samples: Float32Array, rate: number): HeardTempo | null {
  if (samples.length < rate * 2) return null;
  const env = hitEnvelope(samples, rate);
  const total = env.values.reduce((a, b) => a + b, 0);
  if (!(total > 0)) return null;
  // Every period at once: the envelope's spectrum, drawn four times finer than its length gives.
  let size = 1;
  while (size < env.values.length * 4) size *= 2;
  const re = new Float64Array(size);
  re.set(env.values);
  const im = new Float64Array(size);
  fft(re, im);
  const spectrum = (hz: number) => {
    const i = Math.round((hz * size) / env.rate);
    return Math.hypot(re[i]!, im[i]!) / total;
  };
  const score = (bpm: number) => LEVELS.reduce((sum, k) => sum + spectrum((bpm * k) / 60), 0);
  // A walking pace weighs a little more, so half and double do not tie.
  const pace = (bpm: number) => Math.exp(-(Math.log2(bpm / 105) ** 2) / 1.2);
  const step = (env.rate * 60) / size / 4;
  let best = { bpm: 0, score: 0, weighed: 0 };
  const all: Array<{ bpm: number; score: number }> = [];
  for (let bpm = SLOWEST; bpm < FASTEST; bpm += step) {
    const s = score(bpm);
    all.push({ bpm, score: s });
    if (s * pace(bpm) > best.weighed) best = { bpm, score: s, weighed: s * pace(bpm) };
  }
  const rival = all.reduce((most, c) => (RELATED.some((r) => Math.abs(c.bpm / (best.bpm * r) - 1) < SAME) ? most : Math.max(most, c.score)), 0);
  // The exact period: up the hill from there, in ever smaller steps.
  const exact = (bpm: number) => LEVELS.reduce((sum, k) => sum + pulse(env, (bpm * k) / 60), 0);
  let at = best.bpm;
  let high = exact(at);
  for (let d = step * 2; d > 0.0005; d /= 2) {
    for (const next of [at - d, at + d]) {
      const s = exact(next);
      if (s > high) [at, high] = [next, s];
    }
  }
  return { bpm: at, sure: best.score / (rival * SURE) };
}

/** Under this much over the best unrelated beat, nothing is said (14.4: voices and pads stay under). */
const SURE = 1.5;

/** Longer than this it is a song or a stem, whose length in bars means nothing. */
const LOOP_SECONDS = 60;

/**
 * What Four Hands hears in a whole file: its tempo made exact when the file is a loop (its length
 * is a whole number of bars), and whole when it all but is, as most recorded music's is. A
 * hundredth of a BPM off is a tenth of a second at the end of a song.
 */
export function heardInFile(samples: Float32Array, rate: number): HeardInFile | null {
  const heard = heardTempo(samples, rate);
  if (!heard || heard.sure < 1) return null;
  const seconds = samples.length / rate;
  const beats = (seconds * heard.bpm) / 60;
  const bars = Math.round(beats / 4);
  if (seconds <= LOOP_SECONDS && bars >= 1 && Math.abs(beats - bars * 4) < Math.max(0.06, beats * 0.002)) return { bpm: Math.round(((bars * 240) / seconds) * 1000) / 1000, loop: true };
  const whole = Math.round(heard.bpm);
  return { bpm: Math.abs(heard.bpm - whole) < Math.min(0.3, 15 / seconds) ? whole : Math.round(heard.bpm * 100) / 100, loop: false };
}
