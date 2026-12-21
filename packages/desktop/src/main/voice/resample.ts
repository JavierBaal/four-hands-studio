/**
 * Resampling for the voice model (A5a): it hears at 44,100 Hz, and a voice may come at another
 * rate. A windowed sinc (Kaiser), band-limited below the lower Nyquist, like the high-quality
 * resampler the model's own code uses: what matters is that the pitch and the onsets stay put.
 */

const ZEROS = 32;
const PHASES = 512;
const BETA = 8.6;
/** The pass band ends a little under the lower Nyquist, so the transition stays out of the alias. */
const ROLLOFF = 0.945;

function bessel0(x: number): number {
  let sum = 1;
  let term = 1;
  for (let k = 1; k < 50; k++) {
    term *= (x / (2 * k)) ** 2;
    sum += term;
    if (term < 1e-12 * sum) break;
  }
  return sum;
}

/** The kernel from 0 to ZEROS zero crossings, PHASES points per crossing. */
const TABLE = (() => {
  const n = ZEROS * PHASES + 2;
  const t = new Float64Array(n);
  const norm = bessel0(BETA);
  for (let i = 0; i < n; i++) {
    const x = i / PHASES;
    const sinc = x === 0 ? 1 : Math.sin(Math.PI * x) / (Math.PI * x);
    const r = x / ZEROS;
    t[i] = r >= 1 ? 0 : (sinc * bessel0(BETA * Math.sqrt(1 - r * r))) / norm;
  }
  return t;
})();

/** `samples` at `from` Hz, at `to` Hz. */
export function resample(samples: Float32Array, from: number, to: number): Float32Array {
  if (from === to) return samples;
  const ratio = to / from;
  const cutoff = Math.min(1, ratio) * ROLLOFF;
  // In input samples: how far the kernel reaches, and how its crossings are spaced.
  const reach = ZEROS / cutoff;
  const step = cutoff * PHASES;
  const out = new Float32Array(Math.floor(samples.length * ratio));
  for (let n = 0; n < out.length; n++) {
    const t = n / ratio;
    const lo = Math.max(0, Math.ceil(t - reach));
    const hi = Math.min(samples.length - 1, Math.floor(t + reach));
    let sum = 0;
    for (let k = lo; k <= hi; k++) {
      const p = Math.abs(t - k) * step;
      const i = p | 0;
      if (i >= TABLE.length - 1) continue;
      const w = TABLE[i]! + (TABLE[i + 1]! - TABLE[i]!) * (p - i);
      sum += samples[k]! * w;
    }
    out[n] = sum * cutoff;
  }
  return out;
}
