import { describe, expect, it } from "vitest";
import { addClips } from "./audio-clips.js";
import { addTrack, setTempoChanges } from "./commands.js";
import { runCommands } from "./command-data.js";
import { SongDocument } from "./document.js";
import { USER, emptySong } from "./model.js";
import { addPart, trackParts, updatePart } from "./parts.js";
import { PPQ } from "./time.js";
import { VOICE_NOTES_PROGRAM, VOICE_NOTES_VELOCITY, heardTracks, type HeardNote } from "./voice-notes.js";

// At 120 BPM a second is half a bar: 2 beats, 2 × PPQ ticks.
const BAR = 4 * PPQ;
const SEC = 2 * PPQ;

function setup(at = 8 * BAR, length = 10) {
  const song = emptySong("Voz");
  song.tempo = 500000;
  const doc = new SongDocument(song, { now: () => 1000 });
  const [voz, piano] = doc.transact({ actor: USER, label: "pistas" }, (tx) => [addTrack(tx, { name: "Voz", kind: "audio", guide: true }), addTrack(tx, { name: "Piano" })]);
  const [clip] = doc.transact({ actor: USER, label: "voz" }, (tx) => addClips(tx, voz!, at, [{ file: "toma.wav", name: "Toma 3.wav", length }])) as string[];
  return { doc, voz: voz!, piano: piano!, clip: clip! };
}

/** Adds the track as the app does: one command with the new track and its place, one undo step. */
function addVoiceNotes(doc: SongDocument, clip: string, heard: HeardNote[]) {
  const made = heardTracks(doc.song, clip, [{ name: "Toma 3 · notas", program: VOICE_NOTES_PROGRAM, notes: heard }]);
  const [id] = doc.transact({ actor: USER, label: "notas" }, (tx) => runCommands(tx, made.map((m) => ({ type: "addTrack", ...m })))) as string[];
  return id!;
}

const notesOf = (doc: SongDocument, track: string) =>
  Object.values(doc.song.notes)
    .filter((n) => n.trackId === track)
    .sort((a, b) => a.start - b.start)
    .map((n) => [n.pitch, n.start, n.duration]);

describe("the notes of a voice (ESTUDIO_PISTAS_AUDIO.md, A5a)", () => {
  it("places what was heard at the clip's bar, at the song's tempo, in a choir track under the voice", () => {
    const { doc, voz, piano, clip } = setup();
    const id = addVoiceNotes(doc, clip, [
      { pitch: 57, start: 0.5, end: 1.5 },
      { pitch: 59.4, start: 2, end: 2.25 },
    ]);
    expect(notesOf(doc, id)).toEqual([
      [57, 8 * BAR + SEC / 2, SEC],
      [59, 8 * BAR + 2 * SEC, SEC / 4],
    ]);
    expect(doc.song.trackOrder).toEqual([voz, id, piano]);
    expect(doc.song.tracks[id]!.name).toBe("Toma 3 · notas");
    expect(doc.song.tracks[id]!.program).toBe(VOICE_NOTES_PROGRAM);
  });

  it("the notes are the user's, and the track with them is one undo step", () => {
    const { doc, voz, piano, clip } = setup();
    const id = addVoiceNotes(doc, clip, [{ pitch: 60, start: 1, end: 2 }]);
    for (const n of Object.values(doc.song.notes).filter((n) => n.trackId === id)) expect(n.createdBy).toEqual(USER);
    expect(doc.undo(USER)).toBe(true);
    expect(doc.song.tracks[id]).toBeUndefined();
    expect(doc.song.trackOrder).toEqual([voz, piano]);
    expect(Object.values(doc.song.notes)).toEqual([]);
  });

  it("only what the clip plays counts: its trimmed edges cut the notes, and what falls outside is left out", () => {
    const { doc, clip } = setup();
    // The clip now plays seconds 2 to 6 of its file, from bar 9.
    doc.transact({ actor: USER, label: "recortar" }, (tx) => updatePart(tx, clip, { start: 9 * BAR, end: 11 * BAR }));
    const part = doc.song.parts![clip]!;
    expect([part.audio!.offset, part.audio!.seconds]).toEqual([2, 4]);
    const id = addVoiceNotes(doc, clip, [
      { pitch: 50, start: 0.5, end: 1.5 }, // before the clip: out
      { pitch: 52, start: 1.5, end: 3 }, // starts before it: cut at its start
      { pitch: 54, start: 4, end: 5 },
      { pitch: 55, start: 5.5, end: 7 }, // ends after it: cut at its end
      { pitch: 57, start: 6.5, end: 8 }, // after the clip: out
    ]);
    expect(notesOf(doc, id)).toEqual([
      [52, 9 * BAR, SEC],
      [54, 9 * BAR + 2 * SEC, SEC],
      [55, 9 * BAR + 3.5 * SEC, SEC / 2],
    ]);
  });

  it("a clip covered by the next part on its track ends there, and so do its notes", () => {
    const { doc, voz, clip } = setup(0, 10);
    doc.transact({ actor: USER, label: "otro" }, (tx) => addClips(tx, voz, 2 * BAR, [{ file: "otra.wav", name: "Otra.wav", length: 4 }]));
    expect(doc.song.parts![clip]!.end).toBe(2 * BAR);
    const id = addVoiceNotes(doc, clip, [
      { pitch: 60, start: 3, end: 5 },
      { pitch: 62, start: 5, end: 6 },
    ]);
    expect(notesOf(doc, id)).toEqual([[60, 3 * SEC, SEC]]);
  });

  it("follows the song's tempo changes: the notes land where the voice sounds", () => {
    const { doc, clip } = setup(0, 10);
    // 120 BPM for the first bar, then 60 BPM: a second of audio is a beat from bar 2.
    doc.transact({ actor: USER, label: "tempo" }, (tx) => setTempoChanges(tx, [{ tick: BAR, tempo: 1_000_000 }]));
    const id = addVoiceNotes(doc, clip, [
      { pitch: 60, start: 1, end: 2 },
      { pitch: 62, start: 3, end: 4 },
    ]);
    expect(notesOf(doc, id)).toEqual([
      [60, SEC, SEC],
      [62, BAR + PPQ, PPQ],
    ]);
  });

  it("only an audio clip has notes to read", () => {
    const { doc, piano } = setup();
    const [part] = doc.transact({ actor: USER, label: "parte" }, (tx) => [addPart(tx, { trackId: piano, start: 0, end: BAR })]) as string[];
    expect(() => heardTracks(doc.song, part!, [])).toThrow(/Not an audio clip/);
    expect(trackParts(doc.song, piano)).toHaveLength(1);
  });

  it("a recording of several instruments makes a track of each, one after another under it, with their sounds and velocities (A5b)", () => {
    const { doc, voz, piano, clip } = setup();
    const made = heardTracks(doc.song, clip, [
      { name: "Toma 3 · Piano", program: 0, notes: [{ pitch: 60, start: 0, end: 1, velocity: 45 }] },
      { name: "Toma 3 · Flauta", program: 73, notes: [{ pitch: 72, start: 20, end: 21 }] }, // past the clip: no track
      { name: "Toma 3 · Cuerdas", program: 48, notes: [{ pitch: 55, start: 0, end: 4, velocity: 200 }, { pitch: 50, start: 0, end: 4 }] },
    ]);
    const [keys, strings] = doc.transact({ actor: USER, label: "notas" }, (tx) => runCommands(tx, made.map((m) => ({ type: "addTrack", ...m })))) as string[];
    expect(doc.song.trackOrder).toEqual([voz, keys, strings, piano]);
    expect([doc.song.tracks[keys!]!.program, doc.song.tracks[strings!]!.program]).toEqual([0, 48]);
    const velocities = (id: string) => Object.values(doc.song.notes).filter((n) => n.trackId === id).sort((a, b) => a.pitch - b.pitch).map((n) => n.velocity);
    expect(velocities(keys!)).toEqual([45]);
    expect(velocities(strings!)).toEqual([VOICE_NOTES_VELOCITY, 127]);
    doc.undo(USER);
    expect(doc.song.trackOrder).toEqual([voz, piano]);
  });
});
