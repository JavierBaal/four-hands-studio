import { describe, expect, it } from "vitest";
import { type MidiFragment, PPQ, SongDocument, USER, addTrack, emptySong, notesOf, orderedTracks, runCommands, setPedal } from "@fourhands/core";
import { baseName, isMidiFile, planMidiDrop, unionSpans } from "./midi-drop.js";

function songWithTrack() {
  const doc = new SongDocument(emptySong("Prueba"), { now: () => 1000 });
  const t = doc.transact({ actor: USER, label: "pista" }, (tx) => {
    const id = addTrack(tx, { name: "Piano" });
    setPedal(tx, id, [{ start: 0, end: PPQ }, { start: PPQ * 8, end: PPQ * 9 }]);
    return id;
  });
  return { doc, t };
}

const phrase: MidiFragment = {
  parts: [
    {
      name: "",
      program: null,
      percussion: false,
      notes: [
        { pitch: 60, start: PPQ / 2, duration: PPQ, velocity: 90 },
        { pitch: 64, start: PPQ * 2, duration: PPQ, velocity: 70 },
      ],
      pedal: [{ start: PPQ, end: PPQ * 3 }],
    },
  ],
  length: PPQ * 3,
};

describe("planMidiDrop", () => {
  it("puts the phrase on the track where it was let go of, in one step, by the user", () => {
    const { doc, t } = songWithTrack();
    const at = PPQ * 4;
    const plan = planMidiDrop(doc.song, phrase, { trackId: t, tick: at }, "frase.mid", 500);
    expect(plan).toMatchObject({ kind: "notes", trackId: t, notes: 2, first: at + PPQ / 2, last: at + PPQ * 3 });
    if (plan.kind !== "notes") return;
    doc.transact({ actor: USER, label: "soltar" }, (tx) => runCommands(tx, plan.commands));
    const notes = notesOf(doc.song, t);
    expect(notes.map((n) => [n.pitch, n.start])).toEqual([
      [60, at + PPQ / 2],
      [64, at + PPQ * 2],
    ]);
    expect(notes.every((n) => n.createdBy.by === "user")).toBe(true);
    // The file's pedal replaces the track's only inside the dropped stretch.
    expect(doc.song.tracks[t]!.pedal).toEqual([
      { start: 0, end: PPQ },
      { start: at + PPQ, end: at + PPQ * 3 },
      { start: PPQ * 8, end: PPQ * 9 },
    ]);
    expect(doc.undo(USER)).toBe(true);
    expect(notesOf(doc.song, t)).toHaveLength(0);
  });

  it("makes one new track per part under the others, named after the part or the file", () => {
    const { doc } = songWithTrack();
    const two: MidiFragment = {
      parts: [
        { ...phrase.parts[0]!, name: "" },
        { name: "Bajo", program: 33, percussion: false, notes: [{ pitch: 36, start: 0, duration: PPQ, velocity: 80 }], pedal: [] },
        { name: "Batería", program: null, percussion: true, notes: [{ pitch: 36, start: 0, duration: PPQ / 4, velocity: 100 }], pedal: [] },
      ],
      length: PPQ * 3,
    };
    const plan = planMidiDrop(doc.song, two, { trackId: null, tick: 0 }, "Piano.mid", 500);
    expect(plan).toMatchObject({ kind: "tracks", tracks: 3 });
    if (plan.kind !== "tracks") return;
    doc.transact({ actor: USER, label: "soltar" }, (tx) => runCommands(tx, plan.commands));
    const tracks = orderedTracks(doc.song);
    // "Piano" is taken by the song's own track.
    expect(tracks.map((t) => t.name)).toEqual(["Piano", "Piano 2", "Bajo", "Batería"]);
    expect(tracks[2]!.program).toBe(33);
    expect(tracks[3]!.channel).toBe(9);
    expect(new Set(tracks.slice(0, 3).map((t) => t.channel)).size).toBe(3);
    expect(notesOf(doc.song, tracks[1]!.id)).toHaveLength(2);
    expect(doc.undo(USER)).toBe(true);
    expect(orderedTracks(doc.song)).toHaveLength(1);
  });

  it("says when there is nothing to drop or no room for tracks", () => {
    const { doc, t } = songWithTrack();
    expect(planMidiDrop(doc.song, { parts: [], length: 0 }, { trackId: t, tick: 0 }, "x.mid", 500)).toEqual({ kind: "empty" });
    expect(planMidiDrop(doc.song, phrase, { trackId: null, tick: 0 }, "x.mid", 1)).toEqual({ kind: "full" });
  });

  it("joins pedal spans that overlap", () => {
    expect(unionSpans([{ start: 5, end: 9 }, { start: 0, end: 6 }, { start: 12, end: 14 }])).toEqual([
      { start: 0, end: 9 },
      { start: 12, end: 14 },
    ]);
  });
});

describe("recognising a dropped MIDI file", () => {
  it("by its extension or, without one, by its header", async () => {
    const header = new Uint8Array([0x4d, 0x54, 0x68, 0x64, 0, 0, 0, 6, 0, 0, 0, 1, 1, 0xe0]);
    expect(await isMidiFile(new File([header], "frase.MID"))).toBe(true);
    expect(await isMidiFile(new File([header], "tmp_drag_4f2a"))).toBe(true);
    expect(await isMidiFile(new File([new Uint8Array(20)], "banco.sf2"))).toBe(false);
    expect(baseName("Melodía 3.mid")).toBe("Melodía 3");
  });
});
