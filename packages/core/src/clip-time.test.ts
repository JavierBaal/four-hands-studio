import { describe, expect, it } from "vitest";
import { addClips, setClipTempo } from "./audio-clips.js";
import { clipSecondAt, clipSoundingSecond, clipTickAt, clipWarp } from "./clip-time.js";
import { addTrack, setSongProperties, setTempoChanges } from "./commands.js";
import { SongDocument } from "./document.js";
import { parseSongFile, serializeSong } from "./file.js";
import { USER, ai, emptySong } from "./model.js";
import { mergeParts, moveParts, splitPart, trackParts, updatePart } from "./parts.js";
import { secondsAt } from "./tempo.js";
import { PPQ } from "./time.js";
import { heardTracks } from "./voice-notes.js";

const BAR = 4 * PPQ;
/** 8 bars at 120 BPM: 16 s. */
const LOOP = { file: "loop.wav", name: "loop.wav", length: 16, bpm: 120, bpmFrom: "heard" as const };

function setup(bpm = 120) {
  const song = emptySong("Audio");
  song.tempo = Math.round(60_000_000 / bpm);
  const doc = new SongDocument(song, { now: () => 1000 });
  const track = doc.transact({ actor: USER, label: "pista" }, (tx) => addTrack(tx, { name: "Loop", kind: "audio" }));
  return { doc, track };
}
const edit = <T,>(doc: SongDocument, fn: Parameters<SongDocument["transact"]>[1]) => doc.transact({ actor: USER, label: "x" }, fn) as T;
const clips = (doc: SongDocument, track: string) => trackParts(doc.song, track);

describe("clips that follow the song's tempo (ESTUDIO_PISTAS_AUDIO.md, 14.2, A4a)", () => {
  it("a clip that follows keeps its bars when the tempo changes; one that does not keeps its seconds", () => {
    const { doc, track } = setup();
    edit(doc, (tx) => addClips(tx, track, 2 * BAR, [LOOP]));
    const [clip] = clips(doc, track);
    edit(doc, (tx) => setSongProperties(tx, { tempo: 1_000_000 }));
    expect(clips(doc, track)[0]!.end).toBe(6 * BAR);
    edit(doc, (tx) => setClipTempo(tx, [clip!.id], { follow: true }));
    expect([clips(doc, track)[0]!.start / BAR, clips(doc, track)[0]!.end / BAR]).toEqual([2, 10]);
    edit(doc, (tx) => setSongProperties(tx, { tempo: 400_000 }));
    expect(clips(doc, track)[0]!.end).toBe(10 * BAR);
    // What it plays of its file has not changed, and one undo takes each step back.
    expect(clips(doc, track)[0]!.audio).toMatchObject({ offset: 0, seconds: 16, length: 16, follow: true, bpm: 120, bpmFrom: "heard" });
    doc.undo(USER);
    doc.undo(USER);
    expect(clips(doc, track)[0]!.audio!.follow).toBeUndefined();
    expect(clips(doc, track)[0]!.end).toBe(6 * BAR);
  });

  it("needs its own tempo to follow, and says who set it", () => {
    const { doc, track } = setup();
    const [id] = edit<string[]>(doc, (tx) => addClips(tx, track, 0, [{ file: "a.wav", name: "a.wav", length: 10 }]));
    expect(() => edit(doc, (tx) => setClipTempo(tx, [id!], { follow: true }))).toThrow(/its own tempo/);
    expect(() => edit(doc, (tx) => setClipTempo(tx, [id!], { bpm: 5 }))).toThrow(/Invalid tempo/);
    expect(() => edit(doc, (tx) => addClips(tx, track, 0, [{ file: "a.wav", name: "a.wav", length: 10, follow: true }]))).toThrow(/its own tempo/);
    edit(doc, (tx) => setClipTempo(tx, [id!], { bpm: 100.12345 }));
    expect(clips(doc, track)[0]!.audio).toMatchObject({ bpm: 100.123, bpmFrom: "user" });
    doc.transact({ actor: ai("Claude"), label: "x" }, (tx) => setClipTempo(tx, [id!], { bpm: 98 }));
    expect(clips(doc, track)[0]!.audio).toMatchObject({ bpm: 98, bpmFrom: "ai" });
  });

  it("is trimmed, split, joined and moved in the seconds of its file, whatever the song's tempo", () => {
    const { doc, track } = setup(60);
    const [id] = edit<string[]>(doc, (tx) => addClips(tx, track, 0, [{ ...LOOP, follow: true }]));
    edit(doc, (tx) => updatePart(tx, id!, { start: BAR, end: 7 * BAR }));
    expect(clips(doc, track)[0]!.audio).toMatchObject({ offset: 2, seconds: 12 });
    expect(() => edit(doc, (tx) => updatePart(tx, id!, { end: 9 * BAR }))).toThrow(/end of its audio/);
    const right = edit<string>(doc, (tx) => splitPart(tx, id!, 3 * BAR));
    expect(clips(doc, track).map((p) => [p.start / BAR, p.end / BAR, p.audio!.offset, p.audio!.seconds])).toEqual([
      [1, 3, 2, 4],
      [3, 7, 6, 8],
    ]);
    // Halves at different tempos are no longer one stretch.
    edit(doc, (tx) => setClipTempo(tx, [right], { bpm: 118 }));
    expect(() => edit(doc, (tx) => mergeParts(tx, [id!, right]))).toThrow(/same audio/);
    doc.undo(USER);
    edit(doc, (tx) => mergeParts(tx, [id!, right]));
    expect(clips(doc, track).map((p) => [p.start / BAR, p.end / BAR, p.audio!.seconds])).toEqual([[1, 7, 12]]);
    edit(doc, (tx) => moveParts(tx, [id!], { ticks: BAR }));
    expect(clips(doc, track).map((p) => [p.start / BAR, p.end / BAR])).toEqual([[2, 8]]);
  });

  it("asks for a stretch only when the song is at another tempo, and trimming and moving need no other", () => {
    const { doc, track } = setup(120);
    const [id] = edit<string[]>(doc, (tx) => addClips(tx, track, 0, [{ ...LOOP, follow: true }]));
    const clip = () => doc.song.parts![id!]!;
    expect(clipWarp(doc.song, clip())).toBeNull();
    edit(doc, (tx) => setSongProperties(tx, { tempo: 800_000 }));
    const whole = clipWarp(doc.song, clip())!;
    expect(whole.map).toEqual([[0, 0], [16, expect.closeTo(25.6, 9)]]);
    edit(doc, (tx) => updatePart(tx, id!, { start: 1234, end: 5 * BAR }));
    edit(doc, (tx) => moveParts(tx, [id!], { ticks: 777 }));
    expect(clipWarp(doc.song, clip())!.key).toBe(whole.key);
    edit(doc, (tx) => setClipTempo(tx, [id!], { follow: false }));
    expect(clipWarp(doc.song, clip())).toBeNull();
  });

  it("follows a ramp beat by beat: each half beat of the file has its place", () => {
    const { doc, track } = setup(75);
    edit(doc, (tx) => setTempoChanges(tx, [{ tick: 4 * BAR, tempo: 800_000, ramp: true }, { tick: 6 * BAR, tempo: 500_000 }]));
    const [id] = edit<string[]>(doc, (tx) => addClips(tx, track, 0, [{ ...LOOP, follow: true }]));
    const clip = doc.song.parts![id!]!;
    const warp = clipWarp(doc.song, clip)!;
    expect(clip.end).toBe(8 * BAR);
    expect(warp.map.length).toBe(65); // 32 beats
    for (const [a, b] of warp.map) expect(b).toBeCloseTo(secondsAt(doc.song, clipTickAt(doc.song, clip as never, a)), 9);
    // What sounds at a bar is that bar of the file, in the stretched file's seconds.
    expect(clipSoundingSecond(doc.song, clip, 5 * BAR, warp)).toBeCloseTo(secondsAt(doc.song, 5 * BAR), 9);
    // Here where it starts matters.
    edit(doc, (tx) => moveParts(tx, [id!], { ticks: BAR }));
    expect(clipWarp(doc.song, doc.song.parts![id!]!)!.key).not.toBe(warp.key);
  });

  it("the start of the stretched file may fall before the song", () => {
    const { doc, track } = setup(60);
    const [id] = edit<string[]>(doc, (tx) => addClips(tx, track, 0, [{ ...LOOP, follow: true }]));
    edit(doc, (tx) => updatePart(tx, id!, { start: 2 * BAR }));
    edit(doc, (tx) => moveParts(tx, [id!], { ticks: -2 * BAR }));
    const clip = doc.song.parts![id!]!;
    expect(clip.audio!.offset).toBe(4);
    expect(clipSoundingSecond(doc.song, clip, 0)).toBeCloseTo(8, 6);
    expect(clipSecondAt(doc.song, { start: clip.start, audio: clip.audio! }, BAR)).toBeCloseTo(6, 6);
  });

  it("the notes heard in a clip that follows go on its beats", () => {
    const { doc, track } = setup(90);
    const [id] = edit<string[]>(doc, (tx) => addClips(tx, track, BAR, [{ ...LOOP, follow: true }]));
    // Two beats into the file (1 s at 120), one beat long.
    const [made] = heardTracks(doc.song, id!, [{ name: "Voz", program: 52, notes: [{ pitch: 60, start: 1, end: 1.5 }] }]);
    expect(made!.spec.notes).toEqual([expect.objectContaining({ start: BAR + 2 * PPQ, duration: PPQ })]);
  });

  it("survives saving, and a song from before opens as it was", () => {
    const { doc, track } = setup(90);
    edit(doc, (tx) => addClips(tx, track, 0, [{ ...LOOP, follow: true }, { file: "b.wav", name: "b.wav", length: 3 }]));
    const back = parseSongFile(serializeSong({ song: doc.song, history: [], proposals: [] })).song;
    expect(back.parts).toEqual(doc.song.parts);
    const bad = serializeSong({ song: doc.song, history: [], proposals: [] }).replace(/"bpm":\s*120,/, "");
    expect(() => parseSongFile(bad)).toThrow(/without having one/);
  });
});
