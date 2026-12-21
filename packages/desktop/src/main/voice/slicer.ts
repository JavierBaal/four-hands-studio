/**
 * The voice is read in pieces cut at its silences, as the model's own program does (SOME,
 * `utils/slicer2.py`, MIT): the same cuts give the same notes. A port of its `Slicer` with the
 * settings SOME's `infer.py` uses (threshold −40 dB, pieces of at least 5 s, silences of at least
 * 300 ms, frames of 20 ms, at most 1 s of silence kept).
 */

export interface Slice {
  /** Where the piece starts in the audio, in seconds. */
  offset: number;
  samples: Float32Array;
}

export interface SlicerOptions {
  threshold?: number;
  minLength?: number;
  minInterval?: number;
  hopSize?: number;
  maxSilKept?: number;
}

/** RMS of frames `frame` long every `hop` samples, centred and padded with zeros (librosa's `rms`). */
export function rms(y: Float32Array, frame: number, hop: number): Float64Array {
  const pad = Math.floor(frame / 2);
  const padded = y.length + 2 * pad;
  const count = Math.floor((padded - frame) / hop) + 1;
  const out = new Float64Array(Math.max(0, count));
  for (let f = 0; f < count; f++) {
    let sum = 0;
    const start = f * hop - pad;
    for (let j = 0; j < frame; j++) {
      const i = start + j;
      if (i >= 0 && i < y.length) sum += y[i]! * y[i]!;
    }
    out[f] = Math.sqrt(sum / frame);
  }
  return out;
}

function argmin(a: Float64Array, from: number, to: number): number {
  // numpy's slicing: `to` past the end stops at the end, and an empty range is not expected here.
  const end = Math.min(a.length, to);
  let best = from;
  for (let i = from + 1; i < end; i++) if (a[i]! < a[best]!) best = i;
  return best - from;
}

export function slice(waveform: Float32Array, sr: number, opts: SlicerOptions = {}): Slice[] {
  const thresholdDb = opts.threshold ?? -40;
  const minLengthMs = opts.minLength ?? 5000;
  const minIntervalMs = opts.minInterval ?? 300;
  const hopMs = opts.hopSize ?? 20;
  const maxSilMs = opts.maxSilKept ?? 1000;
  const minIntervalSamples = (sr * minIntervalMs) / 1000;
  const threshold = 10 ** (thresholdDb / 20);
  const hop = Math.round((sr * hopMs) / 1000);
  const win = Math.min(Math.round(minIntervalSamples), 4 * hop);
  const minLength = Math.round((sr * minLengthMs) / 1000 / hop);
  const minInterval = Math.round(minIntervalSamples / hop);
  const maxSilKept = Math.round((sr * maxSilMs) / 1000 / hop);

  const whole = [{ offset: 0, samples: waveform }];
  if (Math.floor((waveform.length + hop - 1) / hop) <= minLength) return whole;
  const r = rms(waveform, win, hop);
  const tags: Array<[number, number]> = [];
  let silenceStart: number | null = null;
  let clipStart = 0;
  for (let i = 0; i < r.length; i++) {
    if (r[i]! < threshold) {
      if (silenceStart === null) silenceStart = i;
      continue;
    }
    if (silenceStart === null) continue;
    const leading = silenceStart === 0 && i > maxSilKept;
    const middle = i - silenceStart >= minInterval && i - clipStart >= minLength;
    if (!leading && !middle) {
      silenceStart = null;
      continue;
    }
    if (i - silenceStart <= maxSilKept) {
      const pos = argmin(r, silenceStart, i + 1) + silenceStart;
      tags.push(silenceStart === 0 ? [0, pos] : [pos, pos]);
      clipStart = pos;
    } else if (i - silenceStart <= maxSilKept * 2) {
      const pos = argmin(r, i - maxSilKept, silenceStart + maxSilKept + 1) + i - maxSilKept;
      const posL = argmin(r, silenceStart, silenceStart + maxSilKept + 1) + silenceStart;
      const posR = argmin(r, i - maxSilKept, i + 1) + i - maxSilKept;
      if (silenceStart === 0) {
        tags.push([0, posR]);
        clipStart = posR;
      } else {
        tags.push([Math.min(posL, pos), Math.max(posR, pos)]);
        clipStart = Math.max(posR, pos);
      }
    } else {
      const posL = argmin(r, silenceStart, silenceStart + maxSilKept + 1) + silenceStart;
      const posR = argmin(r, i - maxSilKept, i + 1) + i - maxSilKept;
      tags.push(silenceStart === 0 ? [0, posR] : [posL, posR]);
      clipStart = posR;
    }
    silenceStart = null;
  }
  const total = r.length;
  if (silenceStart !== null && total - silenceStart >= minInterval) {
    const silenceEnd = Math.min(total, silenceStart + maxSilKept);
    const pos = argmin(r, silenceStart, silenceEnd + 1) + silenceStart;
    tags.push([pos, total + 1]);
  }
  if (!tags.length) return whole;
  const piece = (begin: number, end: number): Slice => ({
    offset: (begin * hop) / sr,
    samples: waveform.subarray(begin * hop, Math.min(waveform.length, end * hop)),
  });
  const out: Slice[] = [];
  if (tags[0]![0] > 0) out.push(piece(0, tags[0]![0]));
  for (let i = 0; i < tags.length - 1; i++) out.push(piece(tags[i]![1], tags[i + 1]![0]));
  if (tags.at(-1)![1] < total) out.push(piece(tags.at(-1)![1], total));
  return out;
}
