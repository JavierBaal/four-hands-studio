import { describe, expect, it } from "vitest";
import { addClips, setClipShape } from "./audio-clips.js";
import { clipShape, fadeLevel } from "./clip-time.js";
import { addNotes, addTrack, setSongProperties } from "./commands.js";
import { SongDocument } from "./document.js";
import { parseSongFile, serializeSong } from "./file.js";
import { USER, emptySong } from "./model.js";
import { duplicateParts, mergeParts, moveParts, partNotes, repeatParts, repeatShifts, splitPart, trackParts, updatePart } from "./parts.js";
import { PPQ } from "./time.js";

// At 120 BPM in 4/4 a bar lasts 2 s: the 10 s take is 5 bars.
const BAR = 4 * PPQ;
function setup() {
  const song = emptySong("Fundidos");
  song.tempo = 500000;
  const doc = new SongDocument(song, { now: () => 1000 });
  const run = <T,>(fn: Parameters<SongDocument["transact"]>[1]) => doc.transact({ actor: USER, label: "x" }, fn) as T;
  const [voz, loop, piano] = run<string[]>((tx) => [addTrack(tx, { name: "Voz", kind: "audio" }), addTrack(tx, { name: "Loop", kind: "audio" }), addTrack(tx, { name: "Piano" })]);
  const [clip] = run<string[]>((tx) => addClips(tx, voz!, 0, [{ file: "a.wav", name: "toma.wav", length: 10 }]));
  const audio = (id = clip!) => doc.song.parts![id]!.audio!;
  const shape = (id = clip!) => clipShape(doc.song, doc.song.parts![id]!);
  return { doc, run, voz: voz!, loop: loop!, piano: piano!, clip: clip!, audio, shape };
}

describe("a clip's volume and fades (ESTUDIO_PISTAS_AUDIO.md, 15, A2)", () => {
  it("are the clip's own, in one undo step; 0 takes them away", () => {
    const { doc, run, clip, audio } = setup();
    const before = structuredClone(audio());
    run((tx) => setClipShape(tx, [clip], { gain: 4.54, fadeIn: 2, fadeOut: 3.0004 }));
    expect(audio()).toMatchObject({ gain: 4.5, fadeIn: 2, fadeOut: 3 });
    expect(parseSongFile(serializeSong({ song: doc.song, history: [], proposals: [] })).song.parts![clip]!.audio).toEqual(audio());
    run((tx) => setClipShape(tx, [clip], { gain: 0, fadeIn: 0, fadeOut: 0 }));
    expect(audio()).toEqual(before);
    doc.undo(USER);
    expect(audio().gain).toBe(4.5);
    doc.undo(USER);
    expect(audio()).toEqual(before);
  });

  it("the volume goes from -24 to +12 dB, and the two fades never overlap", () => {
    const { run, clip } = setup();
    expect(() => run((tx) => setClipShape(tx, [clip], { gain: 13 }))).toThrow(/-24 to 12/);
    expect(() => run((tx) => setClipShape(tx, [clip], { gain: -25 }))).toThrow(/-24 to 12/);
    expect(() => run((tx) => setClipShape(tx, [clip], { fadeIn: -1 }))).toThrow(/fade/);
    run((tx) => setClipShape(tx, [clip], { fadeIn: 6, fadeOut: 4 }));
    expect(() => run((tx) => setClipShape(tx, [clip], { fadeIn: 7 }))).toThrow(/lasts 10\.00 s/);
  });

  it("trimming keeps them: fades that no longer fit shrink together, and come back when the clip grows", () => {
    const { run, clip, audio, shape } = setup();
    run((tx) => setClipShape(tx, [clip], { gain: -3, fadeIn: 2, fadeOut: 6 }));
    run((tx) => updatePart(tx, clip, { end: 2 * BAR }));
    expect(audio()).toMatchObject({ gain: -3, fadeIn: 2, fadeOut: 6 });
    expect(shape()).toEqual({ gain: -3, fadeIn: 1, fadeOut: 3, seconds: 4 });
    run((tx) => updatePart(tx, clip, { end: 5 * BAR }));
    expect(shape()).toEqual({ gain: -3, fadeIn: 2, fadeOut: 6, seconds: 10 });
  });

  it("the curve goes from silence to the clip's volume and back", () => {
    const s = { gain: 0, fadeIn: 2, fadeOut: 4, seconds: 10 };
    expect([0, 1, 2, 5, 6, 8, 10].map((t) => Math.round(fadeLevel(s, t) * 1000) / 1000)).toEqual([0, 0.707, 1, 1, 1, 0.707, 0]);
    expect(fadeLevel({ gain: 0, fadeIn: 0, fadeOut: 0, seconds: 10 }, 0)).toBe(1);
  });

  it("a split leaves the way in on the first half, the way out on the second and the volume on both; joining puts them together", () => {
    const { run, clip, audio } = setup();
    run((tx) => setClipShape(tx, [clip], { gain: 2, fadeIn: 1, fadeOut: 3 }));
    const whole = structuredClone(audio());
    const right = run<string>((tx) => splitPart(tx, clip, 2 * BAR));
    expect([audio().gain, audio().fadeIn, audio().fadeOut]).toEqual([2, 1, undefined]);
    expect([audio(right).gain, audio(right).fadeIn, audio(right).fadeOut]).toEqual([2, undefined, 3]);
    run((tx) => mergeParts(tx, [clip, right]));
    expect(audio()).toEqual(whole);
    const again = run<string>((tx) => splitPart(tx, clip, 2 * BAR));
    run((tx) => setClipShape(tx, [again], { gain: 5 }));
    expect(() => run((tx) => mergeParts(tx, [clip, again]))).toThrow(/different volumes/);
  });

  it("something dropped in the middle of a clip leaves its halves the same way", () => {
    const { doc, run, voz, clip, audio } = setup();
    run((tx) => setClipShape(tx, [clip], { gain: 2, fadeIn: 1, fadeOut: 3 }));
    run((tx) => addClips(tx, voz, BAR, [{ file: "b.wav", name: "b.wav", length: 2 }]));
    const [first, , last] = trackParts(doc.song, voz).map((p) => p.id);
    expect([audio(first!).fadeIn, audio(first!).fadeOut, audio(last!).fadeIn, audio(last!).fadeOut]).toEqual([1, undefined, undefined, 3]);
  });

  it("a copy takes them with it", () => {
    const { run, clip, audio } = setup();
    run((tx) => setClipShape(tx, [clip], { gain: 2, fadeIn: 1 }));
    const [copy] = run<string[]>((tx) => moveParts(tx, [clip], { ticks: 5 * BAR, copy: true }));
    expect(audio(copy)).toEqual(audio());
  });
});

describe("«Repeat…» (A2)", () => {
  it("puts the copies one after another, in one undo step", () => {
    const { doc, run, loop } = setup();
    const [id] = run<string[]>((tx) => addClips(tx, loop, 2 * BAR, [{ file: "l.wav", name: "l.wav", length: 4 }]));
    const ids = run<string[]>((tx) => repeatParts(tx, [id!], 3));
    expect(ids).toHaveLength(3);
    expect(trackParts(doc.song, loop).map((p) => [p.start / BAR, p.end / BAR])).toEqual([[2, 4], [4, 6], [6, 8], [8, 10]]);
    doc.undo(USER);
    expect(trackParts(doc.song, loop)).toHaveLength(1);
    expect(() => run((tx) => repeatParts(tx, [id!], 0))).toThrow(/1 to 99/);
    expect(() => run((tx) => repeatParts(tx, [id!], 100))).toThrow(/1 to 99/);
  });

  it("is what duplicating again and again gives, also over a tempo change", () => {
    const make = (repeat: boolean) => {
      const { doc, run, loop } = setup();
      const [id] = run<string[]>((tx) => addClips(tx, loop, 0, [{ file: "l.wav", name: "l.wav", length: 4 }]));
      run((tx) => setSongProperties(tx, { tempo: 500000 }));
      run((tx) => tx.set(["tempoChanges"], [{ tick: 3 * BAR, tempo: 750000 }]));
      if (repeat) run((tx) => repeatParts(tx, [id!], 4));
      else for (let k = 0, last = [id!]; k < 4; k++) last = run<string[]>((tx) => duplicateParts(tx, last));
      return trackParts(doc.song, loop).map((p) => [p.start, p.end]);
    };
    expect(make(true)).toEqual(make(false));
    // Slower from bar 4: the copies there last fewer ticks, and still touch.
    const spans = make(true);
    expect(spans[4]![1]! - spans[4]![0]!).toBeLessThan(spans[0]![1]! - spans[0]![0]!);
    spans.slice(1).forEach((s, i) => expect(s[0]).toBe(spans[i]![1]));
  });

  it("repeats MIDI parts with their notes, and several at once keeping how they sit", () => {
    const { doc, run, piano, clip } = setup();
    run((tx) => addNotes(tx, piano, [{ pitch: 60, start: PPQ, duration: PPQ, velocity: 80 }]));
    const midi = trackParts(doc.song, piano)[0]!;
    expect(repeatShifts(doc.song, [clip, midi.id], 2)).toEqual([5 * BAR, 10 * BAR]);
    run((tx) => repeatParts(tx, [clip, midi.id], 2));
    const parts = trackParts(doc.song, piano);
    expect(parts.map((p) => p.start / BAR)).toEqual([0, 5, 10]);
    expect(parts.map((p) => partNotes(doc.song, p).map((n) => n.start - p.start))).toEqual([[PPQ], [PPQ], [PPQ]]);
  });
});
