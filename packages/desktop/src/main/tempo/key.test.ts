import { describe, expect, it } from "vitest";
import { heardKey } from "../../shared/clip-key.js";
import { notesIn } from "./key.js";

const RATE = 44100;

/** Chords of notes with six harmonics each, one after another, a second each. */
function play(chords: number[][], cents = 0): Float32Array {
  const out = new Float32Array(chords.length * RATE);
  chords.forEach((chord, c) => {
    for (const note of chord) {
      const hz = 440 * 2 ** ((note - 69 + cents / 100) / 12);
      for (let h = 1; h <= 6; h++) for (let i = 0; i < RATE; i++) out[c * RATE + i]! += (0.08 / h) * Math.sin((2 * Math.PI * hz * h * i) / RATE) * Math.exp(-i / RATE);
    }
  });
  return out;
}
const up = (chords: number[][], by: number) => chords.map((c) => c.map((n) => n + by));
// B minor: Bm, G, D, A, with their basses.
const BM = [[47, 59, 62, 66], [43, 59, 62, 67], [50, 57, 62, 66], [45, 57, 61, 64]];

describe("the notes heard in a file (A4b)", () => {
  it("hears the key of some chords wherever they are, also out of tune", () => {
    expect(heardKey(notesIn(play(BM), RATE))!.fifths).toBe(2);
    expect(heardKey(notesIn(play(up(BM, -2)), RATE))!.fifths).toBe(0);
    expect(heardKey(notesIn(play(up(BM, 3), 35), RATE))!.fifths).toBe(-1);
  });

  it("finds no notes in noise or in silence", () => {
    let seed = 5;
    const noise = Float32Array.from({ length: 4 * RATE }, () => (seed = (seed * 16807) % 2147483647) / 1073741823.5 - 1);
    expect(heardKey(notesIn(noise, RATE))).toBeNull();
    expect(notesIn(new Float32Array(RATE), RATE)).toBeNull();
    expect(notesIn(new Float32Array(10), RATE)).toBeNull();
  });
});
