import { SongDocument, USER, addClips, reverseClips, addTrack, emptySong, setSongProperties } from "@fourhands/core";
import { describe, expect, it } from "vitest";
import { fitsWanted, formatGain, formatSeconds, isFittedFile, tempoForSong, tempoInName, typedNumber } from "./clip-fit.js";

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

  it("takes a number on its own for the tempo when the file lasts whole bars at it (Fran's sample packs, 23/12/2026)", () => {
    expect(tempoInName("DS_SRD2_145_drum_loop_cleanbreaks_variation.wav", 6.620703)).toBe(145);
    expect(tempoInName("AB_DL5_Toby_Schay_60_Synth_Chords_Desire_F#m.wav", 32)).toBe(60);
    expect(tempoInName("D_OLIVER_vocal_fx_swirl_melody_main_dry_100_E.wav", 9.6)).toBe(100);
    expect(tempoInName("Toma 106.wav", 30)).toBeNull();
    expect(tempoInName("Vox 104.wav", 58.13)).toBeNull();
    expect(tempoInName("Kick 120.wav", 0.5)).toBeNull();
  });

  it("counts a heard beat as the song does, never what the user or the name says (Fran's voices, 23/12/2026)", () => {
    const heard = (bpm: number, song: number) => tempoForSong({ bpm, from: "heard", loop: false }, song).bpm;
    expect([heard(75, 150), heard(75, 140), heard(75, 120)]).toEqual([150, 150, 150]);
    expect([heard(75, 75), heard(75, 90), heard(150, 72)]).toEqual([75, 75, 75]);
    // Slowing a song down is not counting its audio in another way.
    expect([heard(106, 90), heard(106, 72), heard(106, 190)]).toEqual([106, 106, 212]);
    for (const from of ["user", "name"] as const) expect(tempoForSong({ bpm: 75, from, loop: false }, 150).bpm).toBe(75);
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

  it("one that plays backwards has a copy of its own, at any tempo (FX5)", () => {
    const song = emptySong("x");
    song.tempo = 500_000;
    const doc = new SongDocument(song, { now: () => 0 });
    const [plain, loop] = doc.transact({ actor: USER, label: "x" }, (tx) => {
      const id = addTrack(tx, { name: "Loop", kind: "audio" });
      const ids = addClips(tx, id, 0, [{ file: "aaaa.wav", name: "a.wav", length: 8 }, { file: "bbbb.wav", name: "b.wav", length: 8, bpm: 60, follow: true }]);
      reverseClips(tx, ids);
      return ids;
    }) as [string, string];
    expect(fitsWanted(doc.song)).toEqual([
      { name: "aaaa-t10000000r.wav", file: "aaaa.wav", map: [[0, 0], [8, 8]], semitones: 0, reverse: true },
      { name: "bbbb-t5000000r.wav", file: "bbbb.wav", map: [[0, 0], [8, 4]], semitones: 0, reverse: true },
    ]);
    expect(fitsWanted(doc.song).every((w) => isFittedFile(w.name))).toBe(true);
    doc.transact({ actor: USER, label: "x" }, (tx) => reverseClips(tx, [plain, loop]));
    expect(fitsWanted(doc.song).map((w) => w.name)).toEqual(["bbbb-t5000000.wav"]);
  });
});

describe("a clip's volume and fades as text (A2)", () => {
  it("are written with their sign and the language's comma, and read as people type them", () => {
    expect([4.5, -3, 0, 0.04].map((x) => formatGain(x, "es"))).toEqual(["+4,5", "−3", "0", "0"]);
    expect([4, 0.25, 0, 12.346].map((x) => formatSeconds(x, "en"))).toEqual(["4.0", "0.25", "0", "12.35"]);
    expect(["+4,5", "−3 dB", "2 s", "", "1.5"].map(typedNumber)).toEqual([4.5, -3, 2, 0, 1.5]);
    expect(["alto", "1,2,3", "-"].map(typedNumber)).toEqual([null, null, null]);
  });
});
