import { describe, expect, it } from "vitest";
import { addClips } from "./audio-clips.js";
import { addNotes, addTrack, setSongProperties, updateTrack } from "./commands.js";
import { CommandError, SongDocument } from "./document.js";
import { parseSongFile, serializeSong } from "./file.js";
import { exportMidi, importMidi } from "./midi.js";
import { summaryText } from "./summary.js";
import { USER, emptySong } from "./model.js";
import { addPart, mergeParts, moveParts, splitPart, trackParts, updatePart } from "./parts.js";
import { PPQ } from "./time.js";

// At 120 BPM in 4/4 a bar lasts 2 s: a 10 s file is 5 bars.
const BAR = 4 * PPQ;
const file = (name: string, length: number) => ({ file: `${name}.wav`, name: `${name}.mp3`, length });

function setup() {
  const song = emptySong("Audio");
  song.tempo = 500000;
  const doc = new SongDocument(song, { now: () => 1000 });
  const [voz, piano, lluvia] = doc.transact({ actor: USER, label: "pistas" }, (tx) => [
    addTrack(tx, { name: "Voz", kind: "audio", guide: true }),
    addTrack(tx, { name: "Piano" }),
    addTrack(tx, { name: "Lluvia", kind: "audio" }),
  ]);
  return { doc, voz: voz!, piano: piano!, lluvia: lluvia! };
}
const edit = <T,>(doc: SongDocument, fn: Parameters<SongDocument["transact"]>[1]) => doc.transact({ actor: USER, label: "x" }, fn) as T;
const spans = (doc: SongDocument, track: string) =>
  trackParts(doc.song, track).map((p) => [p.start / BAR, p.end / BAR, p.audio?.file, p.audio?.offset, p.audio?.seconds]);

describe("audio tracks and their clips (ESTUDIO_PISTAS_AUDIO.md, A1)", () => {
  it("adds files one after another, each whole, named after the file", () => {
    const { doc, voz } = setup();
    edit(doc, (tx) => addClips(tx, voz, 8 * BAR, [file("toma3", 10), file("puente", 4)]));
    expect(spans(doc, voz)).toEqual([
      [8, 13, "toma3.wav", 0, 10],
      [13, 15, "puente.wav", 0, 4],
    ]);
    expect(trackParts(doc.song, voz).map((p) => p.name)).toEqual(["toma3", "puente"]);
    expect(doc.undo(USER)).toBe(true);
    expect(trackParts(doc.song, voz)).toEqual([]);
  });

  it("an audio track takes no notes, no empty parts and no instrument; a MIDI track takes no clips", () => {
    const { doc, voz, piano } = setup();
    expect(() => edit(doc, (tx) => addNotes(tx, voz, [{ pitch: 60, start: 0, duration: PPQ, velocity: 80 }]))).toThrow(/audio track/);
    expect(() => edit(doc, (tx) => addPart(tx, { trackId: voz, start: 0, end: BAR }))).toThrow(/audio track/);
    expect(() => edit(doc, (tx) => updateTrack(tx, voz, { output: "plugin", plugin: { id: "x", name: "x" } }))).toThrow(/clips/);
    expect(() => edit(doc, (tx) => addClips(tx, piano, 0, [file("a", 2)]))).toThrow(/not an audio track/);
    expect(() => edit(doc, (tx) => addTrack(tx, { name: "x", kind: "audio", notes: [{ pitch: 60, start: 0, duration: PPQ, velocity: 80 }] }))).toThrow(CommandError);
    expect(() => edit(doc, (tx) => updateTrack(tx, piano, { guide: true }))).toThrow(/audio track/);
  });

  it("a clip keeps its bar and its seconds when the tempo changes: its end follows the tempo", () => {
    const { doc, voz } = setup();
    edit(doc, (tx) => addClips(tx, voz, 2 * BAR, [file("toma3", 10)]));
    edit(doc, (tx) => setSongProperties(tx, { tempo: 1000000 }));
    // At 60 BPM a bar is 4 s: 10 s is 2.5 bars, from the same bar 3.
    expect(spans(doc, voz)).toEqual([[2, 4.5, "toma3.wav", 0, 10]]);
  });

  it("a clip that would reach the next part ends there, covered, and comes back when the tempo does", () => {
    const { doc, voz } = setup();
    edit(doc, (tx) => addClips(tx, voz, 0, [file("a", 4), file("b", 4)]));
    edit(doc, (tx) => setSongProperties(tx, { tempo: 1000000 }));
    // b still starts at bar 3; a, now 1 bar long at 60 BPM, would reach bar 2... it fits.
    expect(spans(doc, voz)).toEqual([
      [0, 1, "a.wav", 0, 4],
      [2, 3, "b.wav", 0, 4],
    ]);
    edit(doc, (tx) => setSongProperties(tx, { tempo: 250000 }));
    // At 240 BPM a bar is 1 s: a lasts 4 bars but b starts at bar 3, so a is covered from there.
    expect(spans(doc, voz)).toEqual([
      [0, 2, "a.wav", 0, 4],
      [2, 6, "b.wav", 0, 4],
    ]);
    edit(doc, (tx) => setSongProperties(tx, { tempo: 500000 }));
    expect(spans(doc, voz)).toEqual([
      [0, 2, "a.wav", 0, 4],
      [2, 4, "b.wav", 0, 4],
    ]);
  });

  it("the edges trim without losing audio: the left one moves into the file, the right one shortens it, neither goes past it", () => {
    const { doc, voz } = setup();
    const [id] = edit<string[]>(doc, (tx) => addClips(tx, voz, 4 * BAR, [file("toma3", 10)]));
    edit(doc, (tx) => updatePart(tx, id!, { start: 5 * BAR, end: 8 * BAR }));
    // 1 bar in from the left (2 s into the file), 1 bar off the right: 6 s from second 2.
    expect(spans(doc, voz)).toEqual([[5, 8, "toma3.wav", 2, 6]]);
    // Back out on both sides: the audio comes back.
    edit(doc, (tx) => updatePart(tx, id!, { start: 4 * BAR, end: 9 * BAR }));
    expect(spans(doc, voz)).toEqual([[4, 9, "toma3.wav", 0, 10]]);
    expect(() => edit(doc, (tx) => updatePart(tx, id!, { start: 3 * BAR }))).toThrow(/start of its audio/);
    expect(() => edit(doc, (tx) => updatePart(tx, id!, { end: 10 * BAR }))).toThrow(/end of its audio/);
  });

  it("splitting shares the file: the right half goes on where the left stops, and joining gives it back", () => {
    const { doc, voz } = setup();
    const [id] = edit<string[]>(doc, (tx) => addClips(tx, voz, 0, [file("toma3", 10)]));
    const right = edit<string>(doc, (tx) => splitPart(tx, id!, 2 * BAR));
    expect(spans(doc, voz)).toEqual([
      [0, 2, "toma3.wav", 0, 4],
      [2, 5, "toma3.wav", 4, 6],
    ]);
    edit(doc, (tx) => mergeParts(tx, [id!, right]));
    expect(spans(doc, voz)).toEqual([[0, 5, "toma3.wav", 0, 10]]);
  });

  it("only clips that follow on in the same file join", () => {
    const { doc, voz } = setup();
    const ids = edit<string[]>(doc, (tx) => addClips(tx, voz, 0, [file("a", 4), file("b", 4)]));
    expect(() => edit(doc, (tx) => mergeParts(tx, ids))).toThrow(/follow on/);
  });

  it("clips move and copy to audio tracks with their audio, and never to a MIDI track (nor notes to an audio track)", () => {
    const { doc, voz, piano, lluvia } = setup();
    edit(doc, (tx) => addNotes(tx, piano, [{ pitch: 60, start: 0, duration: PPQ, velocity: 80 }]));
    const [clip] = edit<string[]>(doc, (tx) => addClips(tx, voz, 0, [file("toma3", 4)]));
    const midi = trackParts(doc.song, piano)[0]!;
    // Voz, Piano, Lluvia: two tracks down is Lluvia.
    expect(() => edit(doc, (tx) => moveParts(tx, [clip!], { tracks: 1 }))).toThrow(/MIDI track/);
    expect(() => edit(doc, (tx) => moveParts(tx, [midi.id], { tracks: 1 }))).toThrow(/audio track/);
    const [copy] = edit<string[]>(doc, (tx) => moveParts(tx, [clip!], { tracks: 2, ticks: BAR, copy: true }));
    expect(doc.song.parts![copy!]).toMatchObject({ trackId: lluvia, start: BAR, end: 3 * BAR, audio: { file: "toma3.wav", offset: 0, seconds: 4 } });
    expect(spans(doc, voz)).toEqual([[0, 2, "toma3.wav", 0, 4]]);
  });

  it("a clip dropped in the middle of another cuts it, and the tail goes on from the right place in its file", () => {
    const { doc, voz, lluvia } = setup();
    edit(doc, (tx) => addClips(tx, lluvia, 0, [file("lluvia", 20)]));
    const [short] = edit<string[]>(doc, (tx) => addClips(tx, voz, 3 * BAR, [file("golpe", 2)]));
    edit(doc, (tx) => moveParts(tx, [short!], { tracks: 2 }));
    expect(spans(doc, lluvia)).toEqual([
      [0, 3, "lluvia.wav", 0, 6],
      [3, 4, "golpe.wav", 0, 2],
      [4, 10, "lluvia.wav", 8, 12],
    ]);
  });

  it("saves and opens with its audio tracks and clips; a clip on a MIDI track or past its file is damage", () => {
    const { doc, voz, piano } = setup();
    edit(doc, (tx) => addClips(tx, voz, 0, [file("toma3", 10)]));
    const saved = serializeSong({ song: doc.song, history: [], proposals: [] });
    const opened = parseSongFile(saved).song;
    expect(opened.parts).toEqual(doc.song.parts);
    expect(opened.tracks[voz]).toMatchObject({ kind: "audio", guide: true });
    const bad = JSON.parse(saved);
    const id = Object.keys(bad.song.parts)[0]!;
    bad.song.parts[id].trackId = piano;
    expect(() => parseSongFile(JSON.stringify(bad))).toThrow(/does not match its track/);
    const past = JSON.parse(saved);
    past.song.parts[id].audio.seconds = 12;
    expect(() => parseSongFile(JSON.stringify(past))).toThrow(/past its audio/);
  });

  it("the summary says which clips sound in each stretch, and a .mid leaves audio tracks out", () => {
    const { doc, voz, piano } = setup();
    edit(doc, (tx) => {
      addClips(tx, voz, BAR, [file("toma3", 4)]);
      addNotes(tx, piano, [{ pitch: 60, start: 0, duration: PPQ, velocity: 80 }]);
    });
    const text = summaryText(doc.song);
    expect(text).toContain(`Voz (${voz}): audio «toma3» 2.1–4.1`);
    expect(text).toContain("Lluvia (");
    const back = importMidi(exportMidi(doc.song)).song;
    expect(Object.values(back.tracks).map((t) => t.name)).toEqual(["Piano"]);
  });
});
