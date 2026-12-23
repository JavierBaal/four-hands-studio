import { SongDocument, USER, addClips, addTrack, emptySong, setSongProperties } from "@fourhands/core";
import { describe, expect, it } from "vitest";
import { fitsWanted, isFittedFile, tempoInName } from "./clip-fit.js";

describe("clips at the song's tempo (A4a)", () => {
  it("reads the tempo in a file's name, and nothing that is not one", () => {
    expect(tempoInName("Drum Loop 90BPM Am.wav")).toBe(90);
    expect(tempoInName("bass_127,5 bpm.wav")).toBe(127.5);
    expect(tempoInName("BPM-120_kick.wav")).toBe(120);
    expect(tempoInName("Vox04.wav")).toBeNull();
    expect(tempoInName("Toma 106.wav")).toBeNull();
    expect(tempoInName("1990bpm.wav")).toBeNull();
    expect(tempoInName("999 bpm.wav")).toBeNull();
  });

  it("asks for one copy per file and tempo, whatever the number of clips", () => {
    const song = emptySong("x");
    song.tempo = 500_000;
    const doc = new SongDocument(song, { now: () => 0 });
    const loop = { file: "aaaa.wav", name: "a.wav", length: 8, bpm: 120, follow: true };
    doc.transact({ actor: USER, label: "x" }, (tx) => {
      const id = addTrack(tx, { name: "Loop", kind: "audio" });
      addClips(tx, id, 0, [loop, loop, { ...loop, file: "bbbb.wav" }, { file: "cccc.wav", name: "c.wav", length: 8 }]);
    });
    expect(fitsWanted(doc.song)).toEqual([]); // already at its tempo
    doc.transact({ actor: USER, label: "x" }, (tx) => setSongProperties(tx, { tempo: 600_000 }));
    const wanted = fitsWanted(doc.song);
    expect(wanted.map((w) => [w.name, w.file])).toEqual([
      ["aaaa-t12000000.wav", "aaaa.wav"],
      ["bbbb-t12000000.wav", "bbbb.wav"],
    ]);
    expect(wanted.every((w) => isFittedFile(w.name) && !isFittedFile(w.file))).toBe(true);
  });
});
