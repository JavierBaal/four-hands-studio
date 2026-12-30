import { describe, expect, it } from "vitest";
import { type HeardNotes, fileKey, heardKey, keyInName, keyOf } from "./clip-key.js";

/** Notes of a scale, the tonic, the fifth and the third the most. */
function notes(tonic: number, mode: "major" | "minor", tonal = 0.5): HeardNotes {
  const steps = mode === "major" ? [[0, 5], [2, 2], [4, 3.5], [5, 2], [7, 4], [9, 2], [11, 1.5]] : [[0, 5], [2, 2], [3, 3.5], [5, 2.5], [7, 4], [8, 1.5], [10, 2]];
  const chroma = new Array<number>(12).fill(0);
  for (const [step, much] of steps) chroma[(tonic + step!) % 12] = much! / 20;
  return { chroma, tonal };
}
const said = (name: string) => {
  const k = keyInName(name);
  return k && [k.tonic, k.mode];
};

describe("the key of an audio file (A4b)", () => {
  it("reads it in the names of Fran's samples, and does not take an initial for a key", () => {
    expect(said("AB_DL5_Toby_Schay_60_Synth_Chords_Desire_F#m.wav")).toEqual([6, "minor"]);
    expect(said("D_OLIVER_vocal_fx_swirl_melody_main_dry_100_E.wav")).toEqual([4, null]);
    expect(said("DS_SRD2_145_drum_loop_cleanbreaks_variation.wav")).toBeNull();
  });

  it.each([
    ["Drum Loop 90BPM Am.wav", 9, "minor"],
    ["Pad Bb minor.wav", 10, "minor"],
    ["Keys_Ebmaj_120.wav", 3, "major"],
    ["bass C#min 128.wav", 1, "minor"],
    ["Strings G major (2).wav", 7, "major"],
    ["lead f#m.wav", 6, "minor"],
    ["Loop A 90bpm.wav", 9, null],
    ["Piano Gb.wav", 6, null],
    ["Bajo La menor.wav", 9, "minor"],
    ["Voz en Si bemol mayor.wav", 10, "major"],
  ] as const)("reads %s", (name, tonic, mode) => {
    expect(said(name)).toEqual([tonic, mode]);
  });

  it.each(["Toma 3.wav", "A Whiter Shade.wav", "Voz guía - toma 3.mp3", "E.wav", "Take A final.wav", "Solo de guitarra.wav", "AB_01.wav", "Mix D2.wav", "La voz.wav"])("finds none in %s", (name) => {
    expect(keyInName(name)).toBeNull();
  });

  it("hears every key by its notes, up to its relative, and says nothing of drums or of a doubt", () => {
    for (let tonic = 0; tonic < 12; tonic++) for (const mode of ["major", "minor"] as const) expect(heardKey(notes(tonic, mode))!.fifths).toBe(keyOf(tonic, mode).fifths);
    expect(heardKey(notes(0, "major", 0.01))).toBeNull();
    expect(heardKey({ chroma: new Array<number>(12).fill(1 / 12), tonal: 0.5 })).toBeNull();
    expect(heardKey(null)).toBeNull();
  });

  it("the user's comes first, then the name's, then what is heard; a bare tonic takes its mode from the notes", () => {
    const e = "main_dry_100_E.wav";
    expect(fileKey(e, notes(4, "minor"))).toEqual({ key: { fifths: 1, mode: "minor" }, from: "name" });
    expect(fileKey(e, notes(4, "major"))).toEqual({ key: { fifths: 4, mode: "major" }, from: "name" });
    expect(fileKey(e, null)).toEqual({ key: { fifths: 4, mode: "major" }, from: "name" });
    expect(fileKey("Pad.wav", notes(2, "major"))).toEqual({ key: { fifths: 2, mode: "major" }, from: "heard" });
    expect(fileKey(e, notes(4, "minor"), { fifths: 0, mode: "minor" })).toEqual({ key: { fifths: 0, mode: "minor" }, from: "user" });
    expect(fileKey("Pad.wav", null)).toBeNull();
  });
});

it("reads the mode however it is written (names of Fran's packs, 30/12/2026)", () => {
  expect(keyInName("VSH2_Loop_03_128_G#_Minor.wav")).toEqual({ tonic: 8, mode: "minor" });
  expect(keyInName("Phrase_Minor_120_E_Minor_Pentatonic_loop.wav")).toEqual({ tonic: 4, mode: "minor" });
  expect(keyInName("Loop_92_C_Major_Pentatonic.wav")).toEqual({ tonic: 0, mode: "major" });
  expect(keyInName("break_loop_124_g_minor.wav")).toEqual({ tonic: 7, mode: "minor" });
  expect(keyInName("ESM_126_lost_signal_em.wav")).toEqual({ tonic: 4, mode: "minor" });
  expect(keyInName("Here I am.wav")).toBeNull();
});
