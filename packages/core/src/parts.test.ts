import { describe, expect, it } from "vitest";
import { addNotes, addSection, addTrack, moveNotes, removeTrack, setCurve, setPedal } from "./commands.js";
import { CommandError, SongDocument } from "./document.js";
import { parseSongFile, serializeSong } from "./file.js";
import { USER, ai, emptySong, notesOf } from "./model.js";
import { addPart, duplicateParts, mergeParts, moveParts, partNotes, removeParts, splitPart, trackParts, updatePart } from "./parts.js";
import { PPQ } from "./time.js";

const BAR = 4 * PPQ;
const claude = ai("claude-ai");

function setup() {
  const doc = new SongDocument(emptySong("Prueba"), { now: () => 1000 });
  const [piano, cello] = doc.transact({ actor: USER, label: "pistas" }, (tx) => [addTrack(tx, { name: "Piano" }), addTrack(tx, { name: "Chelo" })]);
  return { doc, piano: piano!, cello: cello! };
}
const note = (start: number, pitch = 60, duration = PPQ) => ({ pitch, start, duration, velocity: 80 });
const snapshot = (doc: SongDocument) => structuredClone({ notes: doc.song.notes, parts: doc.song.parts, tracks: doc.song.tracks });

describe("every note is in a part (rule 1, kept when a transaction closes)", () => {
  it("wraps new notes in whole bars named after the track, in the same undo step", () => {
    const { doc, piano } = setup();
    doc.transact({ actor: claude, label: "Claude escribe" }, (tx) => addNotes(tx, piano, [note(BAR + PPQ), note(BAR + 3 * PPQ, 64, 2 * PPQ)]));
    const parts = trackParts(doc.song, piano);
    // The second note ends in bar 3: the part covers bars 2 and 3.
    expect(parts).toEqual([{ id: "p1", trackId: piano, start: BAR, end: 3 * BAR, name: "Piano" }]);
    expect(doc.undo(USER)).toBe(true);
    expect(trackParts(doc.song, piano)).toEqual([]);
  });

  it("a note right after a part lengthens it; one far away starts a new part", () => {
    const { doc, piano } = setup();
    doc.transact({ actor: USER, label: "a" }, (tx) => addNotes(tx, piano, [note(0)]));
    doc.transact({ actor: USER, label: "b" }, (tx) => addNotes(tx, piano, [note(BAR + PPQ)]));
    expect(trackParts(doc.song, piano).map((p) => [p.start, p.end])).toEqual([[0, 2 * BAR]]);
    doc.transact({ actor: USER, label: "c" }, (tx) => addNotes(tx, piano, [note(8 * BAR)]));
    expect(trackParts(doc.song, piano).map((p) => [p.start, p.end])).toEqual([
      [0, 2 * BAR],
      [8 * BAR, 9 * BAR],
    ]);
  });

  it("a note moved out of its part is wrapped where it lands, and nothing else is touched", () => {
    const { doc, piano } = setup();
    const [id] = doc.transact({ actor: USER, label: "a" }, (tx) => addNotes(tx, piano, [note(0)]));
    doc.transact({ actor: USER, label: "b" }, (tx) => moveNotes(tx, [id!], { ticks: 6 * BAR }));
    const parts = trackParts(doc.song, piano);
    expect(parts.map((p) => [p.start, p.end])).toEqual([
      [0, BAR],
      [6 * BAR, 7 * BAR],
    ]);
    expect(partNotes(doc.song, parts[0]!)).toEqual([]);
  });

  it("a transaction that changes no notes writes no parts", () => {
    const { doc, piano } = setup();
    doc.transact({ actor: USER, label: "a" }, (tx) => addNotes(tx, piano, [note(0)]));
    const paths: string[] = [];
    doc.subscribe((p) => paths.push(...p.ops.map((op) => op.path[0]!)));
    doc.transact({ actor: USER, label: "pedal" }, (tx) => setPedal(tx, piano, [{ start: 0, end: PPQ }]));
    expect(paths).not.toContain("parts");
  });
});

describe("a song from before parts", () => {
  it("opens with one part per section where each track plays, named after the section", () => {
    const old = emptySong("Vieja");
    delete old.parts;
    // Build it in a document, then take the parts away as an old file would have none.
    const doc = new SongDocument(old);
    const piano = doc.transact({ actor: USER, label: "x" }, (tx) => {
      const t = addTrack(tx, { name: "Piano" });
      addSection(tx, { name: "Intro", startBar: 1, endBar: 4 });
      addSection(tx, { name: "Verso", startBar: 5, endBar: 12 });
      addNotes(tx, t, [note(0), note(5 * BAR), note(20 * BAR)]);
      return t;
    });
    const song = structuredClone(doc.song);
    delete song.parts;
    const reopened = new SongDocument(song);
    expect(trackParts(reopened.song, piano).map((p) => [p.name, p.start / BAR, p.end / BAR])).toEqual([
      ["Intro", 0, 4],
      ["Verso", 4, 12],
      // Outside every section: wrapped in its bar, after the Verso (not within a bar of it).
      ["Piano", 20, 21],
    ]);
  });

  it("a file without parts (from before them) opens with them, and they are saved and read back", () => {
    const { doc, piano } = setup();
    doc.transact({ actor: USER, label: "a" }, (tx) => addNotes(tx, piano, [note(0), note(9 * BAR)]));
    const file = JSON.parse(serializeSong({ song: doc.song, history: [], proposals: [] }));
    delete file.song.parts;
    const opened = parseSongFile(JSON.stringify(file));
    const reopened = new SongDocument(opened.song);
    expect(trackParts(reopened.song, piano).map((p) => [p.start / BAR, p.end / BAR])).toEqual([[0, 10]]);
    const saved = serializeSong({ song: reopened.song, history: [], proposals: [] });
    // Still format 2: a version from before parts opens it (and drops them).
    expect(JSON.parse(saved).version).toBe(2);
    expect(parseSongFile(saved).song.parts).toEqual(reopened.song.parts);
  });

  it("a part that ends where it starts (left by a split before 17/12/2026) is dropped on opening", () => {
    const { doc, piano } = setup();
    doc.transact({ actor: USER, label: "a" }, (tx) => addNotes(tx, piano, [note(0)]));
    const file = JSON.parse(serializeSong({ song: doc.song, history: [], proposals: [] }));
    file.song.parts.p9 = { id: "p9", trackId: piano, start: 6 * BAR, end: 6 * BAR, name: "x" };
    file.song.counters.p = 10;
    const opened = parseSongFile(JSON.stringify(file));
    expect(Object.keys(opened.song.parts!)).toEqual(["p1"]);
  });

  it("a file with overlapping parts is refused as damaged", () => {
    const { doc, piano } = setup();
    doc.transact({ actor: USER, label: "a" }, (tx) => addNotes(tx, piano, [note(0)]));
    const file = JSON.parse(serializeSong({ song: doc.song, history: [], proposals: [] }));
    file.song.parts.p9 = { id: "p9", trackId: piano, start: 0, end: BAR, name: "x" };
    expect(() => parseSongFile(JSON.stringify(file))).toThrow(/overlaps/);
  });
});

describe("part commands", () => {
  function withPhrase() {
    const s = setup();
    const ids = s.doc.transact({ actor: USER, label: "frase" }, (tx) => {
      const n = addNotes(tx, s.piano, [note(4 * BAR), note(5 * BAR + 3 * PPQ, 62, 2 * PPQ), note(6 * BAR, 64)]);
      setPedal(tx, s.piano, [{ start: 4 * BAR, end: 5 * BAR }]);
      setCurve(tx, s.piano, "expression", 4 * BAR, 5 * BAR, [{ tick: 4 * BAR, value: 90 }]);
      return n;
    });
    const part = trackParts(s.doc.song, s.piano)[0]!;
    return { ...s, ids, part };
  }

  it("splitting cuts no note: one that crosses the cut stays whole where it starts", () => {
    const { doc, piano, part } = withPhrase();
    const right = doc.transact({ actor: USER, label: "dividir" }, (tx) => splitPart(tx, part.id, 6 * BAR));
    const [left, r] = trackParts(doc.song, piano);
    expect([left!.end, r!.id, r!.start, r!.name]).toEqual([6 * BAR, right, 6 * BAR, "Piano"]);
    // The note at 5.4 lasts into bar 7's start: whole, in the left part.
    expect(partNotes(doc.song, left!).map((n) => [n.start, n.duration])).toEqual([
      [4 * BAR, PPQ],
      [5 * BAR + 3 * PPQ, 2 * PPQ],
    ]);
    expect(() => doc.transact({ actor: USER, label: "x" }, (tx) => splitPart(tx, right, 6 * BAR))).toThrow(CommandError);
  });

  it("splitting keeps the part's end on the right half, also for an empty part, and the song saves and opens", () => {
    const { doc, piano } = setup();
    const id = doc.transact({ actor: USER, label: "p" }, (tx) => addPart(tx, { trackId: piano, start: 8 * BAR, end: 20 * BAR, name: "Toma" }));
    const right = doc.transact({ actor: USER, label: "s" }, (tx) => splitPart(tx, id, 14 * BAR));
    expect(trackParts(doc.song, piano).map((p) => [p.id, p.start / BAR, p.end / BAR])).toEqual([
      [id, 8, 14],
      [right, 14, 20],
    ]);
    const saved = serializeSong({ song: doc.song, history: [], proposals: [] });
    expect(parseSongFile(saved).song.parts).toEqual(doc.song.parts);
  });

  it("a part dropped in the middle of a longer one splits it, and the tail keeps its end", () => {
    const { doc, piano, cello } = setup();
    doc.transact({ actor: USER, label: "a" }, (tx) => {
      addNotes(tx, piano, [note(5 * BAR)]);
      addPart(tx, { trackId: cello, start: 2 * BAR, end: 12 * BAR, name: "Largo" });
    });
    const short = trackParts(doc.song, piano)[0]!;
    doc.transact({ actor: USER, label: "m" }, (tx) => moveParts(tx, [short.id], { tracks: 1, ticks: 0 }));
    expect(trackParts(doc.song, cello).map((p) => [p.start / BAR, p.end / BAR])).toEqual([
      [2, 5],
      [5, 6],
      [6, 12],
    ]);
    const saved = serializeSong({ song: doc.song, history: [], proposals: [] });
    expect(parseSongFile(saved).song.parts).toEqual(doc.song.parts);
  });

  it("an edge stops at the part's notes and never overlaps another part, but grows into empty space", () => {
    const { doc, part } = withPhrase();
    expect(() => doc.transact({ actor: USER, label: "x" }, (tx) => updatePart(tx, part.id, { end: 6 * BAR }))).toThrow(/last note/);
    expect(() => doc.transact({ actor: USER, label: "x" }, (tx) => updatePart(tx, part.id, { start: 4 * BAR + 1 }))).toThrow(/first note/);
    doc.transact({ actor: USER, label: "x" }, (tx) => updatePart(tx, part.id, { end: 10 * BAR, start: 2 * BAR, name: "  Tema " }));
    expect(doc.song.parts![part.id]).toMatchObject({ start: 2 * BAR, end: 10 * BAR, name: "Tema" });
  });

  it("moving to another track takes the notes, pedal and curves, makes room there, and undoes in one step", () => {
    const { doc, piano, cello, part, ids } = withPhrase();
    // The cello already plays across the place where the phrase lands.
    doc.transact({ actor: USER, label: "chelo" }, (tx) => {
      addNotes(tx, cello, [note(3 * BAR, 48), note(5 * BAR, 48), note(8 * BAR, 48)]);
      setPedal(tx, cello, [{ start: 3 * BAR, end: 9 * BAR }]);
    });
    const before = snapshot(doc);
    const [moved] = doc.transact({ actor: USER, label: "mover" }, (tx) => moveParts(tx, [part.id], { tracks: 1, ticks: BAR }));
    expect(moved).toBe(part.id);
    expect(doc.song.parts![part.id]).toMatchObject({ trackId: cello, start: 5 * BAR, end: 8 * BAR });
    // Its notes went with it (same ids), and the cello's note at bar 6 was replaced.
    expect(ids.map((id) => [doc.song.notes[id]!.trackId, doc.song.notes[id]!.start])).toEqual([
      [cello, 5 * BAR],
      [cello, 6 * BAR + 3 * PPQ],
      [cello, 7 * BAR],
    ]);
    expect(notesOf(doc.song, cello).filter((n) => n.pitch === 48).map((n) => n.start)).toEqual([3 * BAR, 8 * BAR]);
    // The cello's part was cut around it.
    expect(trackParts(doc.song, cello).map((p) => [p.start / BAR, p.end / BAR])).toEqual([
      [3, 4],
      [5, 8],
      [8, 9],
    ]);
    expect(doc.song.tracks[piano]!.pedal).toEqual([]);
    expect(doc.song.tracks[cello]!.pedal).toEqual([
      { start: 3 * BAR, end: 5 * BAR },
      { start: 5 * BAR, end: 6 * BAR },
    ]);
    expect(doc.song.tracks[cello]!.curves?.expression).toEqual([{ tick: 5 * BAR, value: 90 }]);
    expect(doc.song.tracks[piano]!.curves).toBeUndefined();
    doc.undo(USER);
    expect(snapshot(doc)).toEqual(before);
  });

  it("copying (Alt) leaves the original and the copies are the copier's", () => {
    const { doc, piano, part, ids } = withPhrase();
    const [copy] = doc.transact({ actor: claude, label: "copiar" }, (tx) => moveParts(tx, [part.id], { ticks: 8 * BAR, copy: true }));
    expect(copy).not.toBe(part.id);
    expect(ids.every((id) => doc.song.notes[id]!.start < 8 * BAR)).toBe(true);
    const copied = partNotes(doc.song, doc.song.parts![copy!]!);
    expect(copied.map((n) => n.start - 8 * BAR)).toEqual([4 * BAR, 5 * BAR + 3 * PPQ, 6 * BAR]);
    expect(copied.every((n) => n.createdBy.by === "ai")).toBe(true);
    expect(doc.song.tracks[piano]!.pedal).toEqual([
      { start: 4 * BAR, end: 5 * BAR },
      { start: 12 * BAR, end: 13 * BAR },
    ]);
  });

  it("moving a part over itself on the same track keeps all its notes", () => {
    const { doc, part, ids } = withPhrase();
    doc.transact({ actor: USER, label: "x" }, (tx) => moveParts(tx, [part.id], { ticks: PPQ }));
    expect(ids.map((id) => doc.song.notes[id]!.start)).toEqual([4 * BAR + PPQ, 5 * BAR + 4 * PPQ, 6 * BAR + PPQ]);
  });

  it("duplicating puts the copy right after; joining makes one part; deleting takes its notes", () => {
    const { doc, piano, part } = withPhrase();
    const [dup] = doc.transact({ actor: USER, label: "d" }, (tx) => duplicateParts(tx, [part.id]));
    expect(doc.song.parts![dup!]).toMatchObject({ start: 7 * BAR, end: 10 * BAR });
    const joined = doc.transact({ actor: USER, label: "g" }, (tx) => mergeParts(tx, [dup!, part.id]));
    expect(joined).toBe(part.id);
    expect(trackParts(doc.song, piano).map((p) => [p.start / BAR, p.end / BAR])).toEqual([[4, 10]]);
    doc.transact({ actor: USER, label: "x" }, (tx) => removeParts(tx, [part.id]));
    expect(notesOf(doc.song, piano)).toEqual([]);
    expect(doc.song.tracks[piano]!.pedal).toEqual([]);
  });

  it("only parts of one track join, and a part never moves off the song", () => {
    const { doc, cello, part } = withPhrase();
    doc.transact({ actor: USER, label: "x" }, (tx) => addNotes(tx, cello, [note(0, 48)]));
    const other = trackParts(doc.song, cello)[0]!.id;
    expect(() => doc.transact({ actor: USER, label: "x" }, (tx) => mergeParts(tx, [part.id, other]))).toThrow(/same track/);
    expect(() => doc.transact({ actor: USER, label: "x" }, (tx) => moveParts(tx, [part.id], { ticks: -5 * BAR }))).toThrow(/before the song/);
    expect(() => doc.transact({ actor: USER, label: "x" }, (tx) => moveParts(tx, [part.id], { tracks: 5 }))).toThrow(/no track/);
  });

  it("removing a track removes its parts", () => {
    const { doc, piano } = withPhrase();
    doc.transact({ actor: USER, label: "x" }, (tx) => removeTrack(tx, piano));
    expect(Object.values(doc.song.parts!)).toEqual([]);
  });
});
