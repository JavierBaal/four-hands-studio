import { describe, expect, it } from "vitest";
import { changesText } from "./changes.js";
import { setReferences } from "./commands.js";
import { SongDocument } from "./document.js";
import { parseSongFile, serializeSong } from "./file.js";
import { USER, emptySong } from "./model.js";

const ORQUESTAL = { id: "r1", name: "Referencia orquestal" };
const TRAILER = { id: "r2", name: "Tráiler épico" };

describe("the song's reference tracks (F2.4, second part)", () => {
  it("are absent until chosen, one undo step each, and an empty list removes the field", () => {
    const d = new SongDocument(emptySong("Ref"), { now: () => 0 });
    expect(d.song.references).toBeUndefined();
    d.transact({ actor: USER, label: "referencias" }, (tx) => setReferences(tx, [ORQUESTAL, TRAILER], "r1"));
    expect(d.song.references).toEqual({ list: [ORQUESTAL, TRAILER], active: "r1" });
    d.transact({ actor: USER, label: "referencias" }, (tx) => setReferences(tx, [ORQUESTAL, TRAILER], "r2"));
    expect(d.song.references!.active).toBe("r2");
    d.transact({ actor: USER, label: "referencias" }, (tx) => setReferences(tx, []));
    expect("references" in d.song).toBe(false);
    d.undo(USER);
    expect(d.song.references!.active).toBe("r2");
    d.undo(USER);
    expect(d.song.references!.active).toBe("r1");
  });

  it("refuses an active one that is not in the list, and the same one twice", () => {
    const d = new SongDocument(emptySong("Ref"), { now: () => 0 });
    expect(() => d.transact({ actor: USER, label: "x" }, (tx) => setReferences(tx, [ORQUESTAL], "r2"))).toThrow(/must be one of the song's/);
    expect(() => d.transact({ actor: USER, label: "x" }, (tx) => setReferences(tx, [ORQUESTAL, ORQUESTAL]))).toThrow(/twice/);
  });

  it("travels in the .fourhands file (names, never audio) and shows in the changes", () => {
    const d = new SongDocument(emptySong("Ref"), { now: () => 0 });
    const before = structuredClone(d.song);
    d.transact({ actor: USER, label: "referencias" }, (tx) => setReferences(tx, [ORQUESTAL], "r1"));
    const back = parseSongFile(serializeSong({ song: d.song, history: d.history, proposals: [] }));
    expect(back.song.references).toEqual({ list: [ORQUESTAL], active: "r1" });
    expect(changesText(before, d.song, { since: "r0", history: [] })).toMatch(/references Referencia orquestal; comparing with Referencia orquestal/);
  });
});
