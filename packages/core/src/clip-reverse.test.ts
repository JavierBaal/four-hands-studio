import { describe, expect, it } from "vitest";
import { addClips, fitsBefore, reverseClips, reversedBefore, setClipFit, setClipShape } from "./audio-clips.js";
import { clipSource, clipWarp, warpStretches } from "./clip-time.js";
import { addTrack, setTempoChanges } from "./commands.js";
import { SongDocument } from "./document.js";
import { parseSongFile, serializeSong } from "./file.js";
import { USER, emptySong } from "./model.js";
import { mergeParts, moveParts, splitPart, trackParts, updatePart } from "./parts.js";
import { PPQ } from "./time.js";
import { heardTracks } from "./voice-notes.js";

// At 120 BPM in 4/4 a bar lasts 2 s: the 10 s take is 5 bars.
const BAR = 4 * PPQ;
function setup(at = 6 * BAR) {
  const song = emptySong("Al revés");
  song.tempo = 500000;
  const doc = new SongDocument(song, { now: () => 1000 });
  const run = <T,>(fn: Parameters<SongDocument["transact"]>[1]) => doc.transact({ actor: USER, label: "x" }, fn) as T;
  const track = run<string>((tx) => addTrack(tx, { name: "Plato", kind: "audio" }));
  const [clip] = run<string[]>((tx) => addClips(tx, track, at, [{ file: "a.wav", name: "plato.wav", length: 10 }]));
  const part = (id = clip!) => doc.song.parts![id]!;
  return { doc, run, track, clip: clip!, part, audio: (id = clip!) => part(id).audio! };
}
const spans = (doc: SongDocument, track: string) => trackParts(doc.song, track).map((p) => [p.start / BAR, p.end / BAR, p.audio!.reverse === true, p.audio!.offset, p.audio!.seconds]);

describe("audio clips backwards (FX5, «Invertir»)", () => {
  it("turns round what the clip plays, with its fades, and twice is as it was", () => {
    const { doc, run, clip, audio, part } = setup();
    run((tx) => updatePart(tx, clip, { start: 7 * BAR, end: 10 * BAR }));
    run((tx) => setClipShape(tx, [clip], { gain: -3, fadeOut: 1.5 }));
    const before = structuredClone(part());
    expect(clipSource(audio())).toEqual({ offset: 2, seconds: 6 });
    run((tx) => reverseClips(tx, [clip]));
    expect(audio()).toMatchObject({ reverse: true, offset: 2, seconds: 6, gain: -3, fadeIn: 1.5 });
    expect(audio().fadeOut).toBeUndefined();
    // The same stretch of the file, in the same place.
    expect(clipSource(audio())).toEqual({ offset: 2, seconds: 6 });
    expect([part().start, part().end]).toEqual([before.start, before.end]);
    expect(parseSongFile(serializeSong({ song: doc.song, history: [], proposals: [] })).song.parts![clip]).toEqual(part());
    run((tx) => reverseClips(tx, [clip]));
    expect(part()).toEqual(before);
    // To a state: one that is already so stays.
    run((tx) => reverseClips(tx, [clip], false));
    expect(part()).toEqual(before);
  });

  it("trims from the end of its file at its start, and is cut and joined like any other", () => {
    const { doc, run, track, clip, audio } = setup();
    run((tx) => reverseClips(tx, [clip]));
    run((tx) => updatePart(tx, clip, { start: 7 * BAR }));
    // A bar less at its start is two seconds less at the end of the file.
    expect(clipSource(audio())).toEqual({ offset: 0, seconds: 8 });
    const right = run<string>((tx) => splitPart(tx, clip, 9 * BAR));
    expect([clipSource(audio()), clipSource(audio(right))]).toEqual([{ offset: 4, seconds: 4 }, { offset: 0, seconds: 4 }]);
    run((tx) => mergeParts(tx, [clip, right]));
    expect(spans(doc, track)).toEqual([[7, 11, true, 2, 8]]);
    const again = run<string>((tx) => splitPart(tx, clip, 9 * BAR));
    run((tx) => reverseClips(tx, [again]));
    expect(() => run((tx) => mergeParts(tx, [clip, again]))).toThrow(/same audio/);
  });

  it("does not turn round what the next part covers", () => {
    const { run, track, clip, audio, part } = setup();
    run<string[]>((tx) => addClips(tx, track, 8 * BAR, [{ file: "b.wav", name: "b.wav", length: 4 }]));
    expect([part().end / BAR, audio().seconds]).toEqual([8, 4]);
    run((tx) => reverseClips(tx, [clip]));
    expect([part().end / BAR, clipSource(audio())]).toEqual([8, { offset: 0, seconds: 4 }]);
  });

  it("puts a copy before it that ends where it starts, whole if it fits", () => {
    const { doc, run, track, clip } = setup();
    run((tx) => setClipShape(tx, [clip], { fadeOut: 2 }));
    const [copy] = run<string[]>((tx) => reversedBefore(tx, [clip]));
    expect(spans(doc, track)).toEqual([[1, 6, true, 0, 10], [6, 11, false, 0, 10]]);
    expect(doc.song.parts![copy!]).toMatchObject({ name: "plato", audio: { fadeIn: 2 } });
    doc.undo(USER);
    expect(spans(doc, track)).toEqual([[6, 11, false, 0, 10]]);
  });

  it("loses its beginning where it does not fit, never its hit nor another part", () => {
    const near = setup(2 * BAR);
    near.run((tx) => reversedBefore(tx, [near.clip]));
    // Four seconds of room: the last four of the copy, the first four of the file.
    expect(spans(near.doc, near.track)).toEqual([[0, 2, true, 6, 4], [2, 7, false, 0, 10]]);
    expect(clipSource(trackParts(near.doc.song, near.track)[0]!.audio!)).toEqual({ offset: 0, seconds: 4 });
    // Now there is no room left; and at the song's start there is none either.
    expect(fitsBefore(near.doc.song, near.part())).toBe(false);
    expect(() => near.run((tx) => reversedBefore(tx, [near.clip]))).toThrow(/no room before/);
    const first = setup(0);
    expect(() => first.run((tx) => reversedBefore(tx, [first.clip]))).toThrow(/no room before/);
  });

  it("lands on the hit whatever the tempo does, and following it", () => {
    for (const follow of [false, true]) {
      const { doc, run, track, clip, part } = setup(8 * BAR);
      run((tx) => setTempoChanges(tx, [{ tick: 5 * BAR, tempo: 400000 }]));
      if (follow) run((tx) => setClipFit(tx, [clip], { bpm: 100, follow: true }));
      run((tx) => reversedBefore(tx, [clip]));
      const [copy, own] = trackParts(doc.song, track);
      expect([copy!.end, copy!.audio!.reverse, own!.id]).toEqual([part().start, true, clip]);
      expect(clipSource(copy!.audio!).offset).toBeCloseTo(0, 5);
      expect(copy!.audio!.seconds).toBeCloseTo(10, 3);
      run((tx) => moveParts(tx, [copy!.id, clip], { ticks: BAR }));
      const [moved, after] = trackParts(doc.song, track);
      expect(Math.abs(moved!.end - after!.start)).toBeLessThanOrEqual(1);
    }
  });

  it("plays a copy of its own, named apart from the ones that go forwards", () => {
    const { doc, run, clip, part } = setup();
    expect(clipWarp(doc.song, part())).toBeNull();
    run((tx) => reverseClips(tx, [clip]));
    const back = clipWarp(doc.song, part())!;
    expect(back).toEqual({ key: "t10000000r", map: [[0, 0], [10, 10]], semitones: 0, reverse: true });
    expect(warpStretches(back)).toBe(false);
    run((tx) => setClipFit(tx, [clip], { bpm: 60, follow: true, semitones: -2 }));
    const both = clipWarp(doc.song, part())!;
    expect(both).toMatchObject({ key: "t5000000d2r", semitones: -2, reverse: true });
    expect(warpStretches(both)).toBe(true);
  });

  it("puts the notes heard in its file where they sound", () => {
    const { doc, run, clip } = setup(0);
    run((tx) => updatePart(tx, clip, { end: 4 * BAR }));
    run((tx) => reverseClips(tx, [clip]));
    // Of the file's first 8 s: a note at 1–2 s is heard at 6–7 s; one past them, never.
    const [made] = heardTracks(doc.song, clip, [{ name: "x", program: 0, notes: [{ pitch: 60, start: 1, end: 2 }, { pitch: 62, start: 9, end: 9.5 }] }]);
    expect(made!.spec.notes!.map((n) => [n.pitch, n.start / BAR, n.duration / BAR])).toEqual([[60, 3, 0.5]]);
  });
});
