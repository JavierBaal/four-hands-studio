import { describe, expect, it } from "vitest";
import { heardInFile, heardTempo } from "./tempo.js";

const RATE = 44100;

/** A drum at each time: a burst that dies in 50 ms, over a held chord. */
function hits(seconds: number, times: readonly number[]): Float32Array {
  const out = new Float32Array(Math.round(seconds * RATE));
  for (let i = 0; i < out.length; i++) out[i] = 0.05 * (Math.sin(i * 0.031) + Math.sin(i * 0.0393));
  let seed = 7;
  for (const [k, t] of times.entries()) {
    const at = Math.round(t * RATE);
    for (let i = 0; i < RATE * 0.05 && at + i < out.length; i++) {
      seed = (seed * 16807) % 2147483647;
      out[at + i]! += (k % 2 ? 0.25 : 0.5) * (seed / 1073741823.5 - 1) * Math.exp(-i / 500);
    }
  }
  return out;
}
const every = (step: number, seconds: number) => Array.from({ length: Math.ceil(seconds / step) }, (_, i) => i * step);

describe("the tempo heard in a file (A4a)", () => {
  it.each([72, 90, 106, 128, 173.4])("hears a steady %d BPM, played in eighths", (bpm) => {
    const heard = heardTempo(hits(20, every(30 / bpm, 20)), RATE)!;
    expect(heard.sure).toBeGreaterThan(1);
    // Half and double are the same beat: the panel has ÷2 and ×2.
    const nearest = [bpm / 2, bpm, bpm * 2].map((b) => Math.abs(heard.bpm - b)).sort((a, b) => a - b)[0]!;
    expect(nearest).toBeLessThan(0.1);
  });

  it("a loop of whole bars gets its exact tempo; a stem, the whole number it all but is", () => {
    const beat = 60 / 97.3;
    expect(heardInFile(hits(16 * beat, every(beat / 2, 16 * beat)), RATE)).toEqual({ bpm: 97.3, loop: true });
    expect(heardInFile(hits(41, every(30 / 106, 41)), RATE)).toEqual({ bpm: 106, loop: false });
  });

  it("says nothing of a file without a beat", () => {
    expect(heardInFile(hits(20, []), RATE)).toBeNull();
    // Hits anywhere: a voice that speaks, a rubato piano.
    let t = 0;
    let seed = 3;
    const loose: number[] = [];
    while (t < 40) loose.push((t += 0.15 + ((seed = (seed * 16807) % 2147483647) / 2147483647) * 0.9));
    expect(heardInFile(hits(40, loose), RATE)).toBeNull();
    expect(heardInFile(new Float32Array(RATE * 5), RATE)).toBeNull();
    expect(heardInFile(new Float32Array(100), RATE)).toBeNull();
  });
});
