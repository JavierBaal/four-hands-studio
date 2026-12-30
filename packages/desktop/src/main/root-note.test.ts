import { describe, expect, it } from "vitest";
import { heardNote, rootNote } from "./root-note.js";

const RATE = 44100;
const make = (seconds: number, f: (t: number) => number) => Float32Array.from({ length: seconds * RATE }, (_, i) => f(i / RATE));
const hz = (note: number) => 440 * 2 ** ((note - 69) / 12);
/** A voice-like tone: its harmonics are louder than its fundamental. */
const voice = (note: number, bend = 0) => make(1.5, (t) => [1, 2, 3, 4, 5].reduce((s, k) => s + (0.1 * k * Math.sin(2 * Math.PI * k * (hz(note) * t + (bend * Math.sin(2 * Math.PI * 5 * t)) / 10))) / 3, 0));

describe("the note a sound is", () => {
  it("is heard from the lowest to the highest, whatever its harmonics", () => {
    for (const note of [28, 40, 52, 60, 64, 76, 83]) expect(heardNote(voice(note), RATE), String(note)).toBe(note);
    expect(heardNote(voice(57, 0.4), RATE)).toBe(57);
  });

  it("is not made up for noise, hits or silence", () => {
    let seed = 1;
    const random = () => ((seed = (seed * 16807) % 2147483647) / 2147483647) * 2 - 1;
    expect(heardNote(make(1, random), RATE)).toBeNull();
    expect(heardNote(make(1, (t) => random() * Math.exp(-(t % 0.25) * 60)), RATE)).toBeNull();
    expect(heardNote(new Float32Array(RATE), RATE)).toBeNull();
    expect(heardNote(new Float32Array(100), RATE)).toBeNull();
  });

  it("takes the name's word for which note, and what is heard for how high", () => {
    expect(rootNote("Bajo_E.wav", voice(41), RATE)).toEqual({ note: 40, from: "name" });
    expect(rootNote("Bajo_E.wav", new Float32Array(RATE), RATE)).toEqual({ note: 64, from: "name" });
    expect(rootNote("Madre.wav", voice(52), RATE)).toEqual({ note: 52, from: "heard" });
  });
});
