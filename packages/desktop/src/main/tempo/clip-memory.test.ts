import { SongDocument, USER, addClips, addTrack, ai, emptySong, removeParts, setClipFit } from "@fourhands/core";
import { beforeEach, describe, expect, it } from "vitest";
import { ClipMemory, type Said } from "./clip-memory.js";

describe("the tempos and keys the user gives their audio (A4a, A4b)", () => {
  const said: Array<[string, Said]> = [];
  let doc: SongDocument;
  let memory: ClipMemory;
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
    memory = new ClipMemory((f, what) => said.push([f, what]));
    memory.look(doc.song, doc);
    ids = edit((tx) => addClips(tx, addTrack(tx, { name: "Voz", kind: "audio" }), 0, [file("voz"), { ...file("bajo"), bpm: 90, bpmFrom: "user" }])) as string[];
  });

  it("learns the number typed, and an undo takes it back", () => {
    expect(said).toEqual([]); // what a clip arrives with is not news
    edit((tx) => setClipFit(tx, [ids[0]!], { bpm: 150 }));
    edit((tx) => setClipFit(tx, [ids[0]!], { follow: true }));
    expect(said).toEqual([["voz.wav", { bpm: 150 }]]);
    doc.undo(USER);
    doc.undo(USER);
    memory.look(doc.song, doc);
    expect(said.at(-1)).toEqual(["voz.wav", { bpm: null }]);
  });

  it("a key is learnt the same way, apart from the tempo", () => {
    const key = { fifths: 2, mode: "minor" as const };
    edit((tx) => setClipFit(tx, [ids[0]!], { key }));
    edit((tx) => setClipFit(tx, [ids[0]!], { toKey: true, semitones: 2 }));
    expect(said).toEqual([["voz.wav", { key }]]);
  });

  it("deleting the clip, or the AI setting another tempo, does not make it forget", () => {
    edit((tx) => setClipFit(tx, [ids[0]!], { bpm: 150 }));
    edit((tx) => setClipFit(tx, [ids[0]!], { bpm: 140 }), ai("Claude"));
    edit((tx) => removeParts(tx, [ids[1]!]));
    expect(said).toEqual([["voz.wav", { bpm: 150 }]]);
  });

  it("opening another song teaches nothing", () => {
    const other = new SongDocument(emptySong("y"), { now: () => 0 });
    other.transact({ actor: USER, label: "x" }, (tx) => addClips(tx, addTrack(tx, { name: "Voz", kind: "audio" }), 0, [{ ...file("voz"), bpm: 80 }]));
    memory.look(other.song, other);
    expect(said).toEqual([]);
  });
});
