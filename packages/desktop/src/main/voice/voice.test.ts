import { describe, expect, it } from "vitest";
import { resample } from "./resample.js";
import { slice } from "./slicer.js";
import { VOICE_RATE, voiceNotes } from "./voice-notes.js";
import { readWavMono } from "./wav.js";

/** A WAV in memory: `channels` interleaved, 16 or 24-bit integers or 32-bit floats. */
function wav(channels: number[][], rate: number, bits: 16 | 24 | 32, float = false): Uint8Array {
  const frames = channels[0]!.length;
  const bytes = bits / 8;
  const size = frames * channels.length * bytes;
  const buf = new ArrayBuffer(44 + size);
  const v = new DataView(buf);
  const text = (at: number, s: string) => [...s].forEach((c, i) => v.setUint8(at + i, c.charCodeAt(0)));
  text(0, "RIFF");
  v.setUint32(4, 36 + size, true);
  text(8, "WAVE");
  text(12, "fmt ");
  v.setUint32(16, 16, true);
  v.setUint16(20, float ? 3 : 1, true);
  v.setUint16(22, channels.length, true);
  v.setUint32(24, rate, true);
  v.setUint32(28, rate * channels.length * bytes, true);
  v.setUint16(32, channels.length * bytes, true);
  v.setUint16(34, bits, true);
  text(36, "data");
  v.setUint32(40, size, true);
  let at = 44;
  for (let f = 0; f < frames; f++)
    for (const ch of channels) {
      const x = ch[f]!;
      if (float) v.setFloat32(at, x, true);
      else if (bits === 16) v.setInt16(at, Math.round(x * 32767), true);
      else if (bits === 24) {
        const n = Math.round(x * 8388607) & 0xffffff;
        v.setUint8(at, n & 0xff);
        v.setUint8(at + 1, (n >> 8) & 0xff);
        v.setUint8(at + 2, (n >> 16) & 0xff);
      } else v.setInt32(at, Math.round(x * 2147483647), true);
      at += bytes;
    }
  return new Uint8Array(buf);
}

describe("the notes of a voice: reading the audio (A5a)", () => {
  it("reads 16, 24 and 32-bit WAVs, mixes the channels to one and takes only the clip's stretch", () => {
    const left = Array.from({ length: 1000 }, (_, i) => (i % 100) / 200);
    const right = left.map((x) => -x / 2);
    for (const [bits, float] of [[16, false], [24, false], [32, false], [32, true]] as const) {
      const m = readWavMono(wav([left, right], 1000, bits, float), 0.25, 0.5);
      expect(m.rate).toBe(1000);
      expect(m.samples.length).toBe(500);
      for (let i = 0; i < 500; i += 37) expect(m.samples[i]).toBeCloseTo((left[250 + i]! + right[250 + i]!) / 2, bits === 16 ? 4 : 6);
    }
    expect(() => readWavMono(new Uint8Array(40))).toThrow(/Not a WAV/);
  });

  it("resamples without moving the pitch: a 440 Hz sine stays a 440 Hz sine", () => {
    for (const from of [48000, 22050, 32000]) {
      const x = Float32Array.from({ length: from }, (_, i) => Math.sin((2 * Math.PI * 440 * i) / from));
      const y = resample(x, from, VOICE_RATE);
      expect(y.length).toBe(VOICE_RATE);
      let worst = 0;
      // Away from the edges, where the kernel runs out of samples.
      for (let n = 2000; n < y.length - 2000; n++) worst = Math.max(worst, Math.abs(y[n]! - Math.sin((2 * Math.PI * 440 * n) / VOICE_RATE)));
      expect(worst).toBeLessThan(2e-3);
    }
  });

  it("cuts at the silences where the model's own program cuts (reference from SOME's slicer2.py)", () => {
    // Five tones with silences between them, 20 s at 44.1 kHz; the reference cuts come from
    // running SOME's Slicer(sr=44100, max_sil_kept=1000) on the same signal in float32.
    const sr = 44100;
    const x = new Float32Array(20 * sr);
    for (let i = 0; i < x.length; i++) x[i] = 0.001 * Math.sin(i * 1234.5);
    for (const [a, b] of [[0.5, 3.2], [3.6, 7.9], [8.0, 8.2], [9.5, 14.0], [15.5, 19.0]] as const)
      for (let i = Math.trunc(a * sr); i < Math.trunc(b * sr); i++) x[i] = Math.fround(x[i]! + 0.3 * Math.sin((2 * Math.PI * 220 * i) / sr));
    expect(slice(x, sr).map((s) => [Number(s.offset.toFixed(6)), s.samples.length])).toEqual([
      [0, 364266],
      [9.4, 226674],
      [15.1, 216090],
    ]);
    // Shorter than five seconds: one piece.
    expect(slice(x.subarray(0, 4 * sr), sr)).toHaveLength(1);
  });

  it("lays the model's notes end to end, leaves the rests out and never runs into the next piece", async () => {
    // Two tones 9 s apart: two pieces, at 0 and at about 6 s.
    const sr = VOICE_RATE;
    const x = new Float32Array(12 * sr);
    for (const [a, b] of [[0.2, 5.5], [7, 11.5]] as const) for (let i = a * sr; i < b * sr; i++) x[i] = 0.3 * Math.sin((2 * Math.PI * 220 * i) / sr);
    const pieces = slice(x, sr);
    expect(pieces.length).toBe(2);
    const second = pieces[1]!.offset;
    let call = 0;
    const seen: number[] = [];
    const notes = await voiceNotes(
      { rate: sr, samples: x },
      async () => {
        call++;
        // The first piece claims more than it has: its last note stops where the next piece starts.
        return call === 1 ? { midi: [57.2, 0, 59.6], rest: [false, true, false], dur: [1, 0.5, 60] } : { midi: [62.4], rest: [0], dur: [2] };
      },
      (d) => seen.push(d),
    );
    expect(notes).toEqual([
      { pitch: 57, start: 0, end: 1 },
      { pitch: 60, start: 1.5, end: second },
      { pitch: 62, start: second, end: second + 2 },
    ]);
    expect(seen.at(-1)).toBe(1);
  });
});
