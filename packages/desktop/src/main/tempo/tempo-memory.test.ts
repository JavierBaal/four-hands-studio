import { SongDocument, USER, addClips, addTrack, ai, emptySong, removeParts, setClipTempo } from "@fourhands/core";
import { beforeEach, describe, expect, it } from "vitest";
import { TempoMemory } from "./tempo-memory.js";

describe("the tempos the user gives their audio (A4a)", () => {
  const said: Array<[string, number | null]> = [];
  let doc: SongDocument;
  let memory: TempoMemory;
  let ids: string[];
  const file = (name: string) => ({ file: `${name}.wav`, name: `${name}.wav`, length: 10 });
  const edit = (fn: Parameters<SongDocument["transact"]>[1], actor = USER) => {
    const out = doc.transact({ actor, label: "x" }, fn);
    memory.look(doc.song, doc);
    return out;
  };
  beforeEach(() => {
    said.length = 0;
    doc = new SongDocument(emptySong("x"), { now: () => 0 });
    memory = new TempoMemory({ say: (f, bpm) => said.push([f, bpm]) });
    memory.look(doc.song, doc);
    ids = edit((tx) => addClips(tx, addTrack(tx, { name: "Voz", kind: "audio" }), 0, [file("voz"), { ...file("bajo"), bpm: 90, bpmFrom: "user" }])) as string[];
  });

  it("learns the number typed, and an undo takes it back", () => {
    expect(said).toEqual([]); // what a clip arrives with is not news
    edit((tx) => setClipTempo(tx, [ids[0]!], { bpm: 150 }));
    edit((tx) => setClipTempo(tx, [ids[0]!], { follow: true }));
    expect(said).toEqual([["voz.wav", 150]]);
    doc.undo(USER);
    doc.undo(USER);
    memory.look(doc.song, doc);
    expect(said.at(-1)).toEqual(["voz.wav", null]);
  });

  it("deleting the clip, or the AI setting another tempo, does not make it forget", () => {
    edit((tx) => setClipTempo(tx, [ids[0]!], { bpm: 150 }));
    edit((tx) => setClipTempo(tx, [ids[0]!], { bpm: 140 }), ai("Claude"));
    edit((tx) => removeParts(tx, [ids[1]!]));
    expect(said).toEqual([["voz.wav", 150]]);
  });

  it("opening another song teaches nothing", () => {
    const other = new SongDocument(emptySong("y"), { now: () => 0 });
    other.transact({ actor: USER, label: "x" }, (tx) => addClips(tx, addTrack(tx, { name: "Voz", kind: "audio" }), 0, [{ ...file("voz"), bpm: 80 }]));
    memory.look(other.song, other);
    expect(said).toEqual([]);
  });
});
