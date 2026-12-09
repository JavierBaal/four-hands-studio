import { SongDocument, USER, addBus, addTrack, emptySong, writeAutomation } from "@fourhands/core";
import { describe, expect, it } from "vitest";
import { arrangementRows, rowAt } from "./arrangement-rows.js";

const SIZES = { track: 54, lane: 34, group: 24, bus: 28, add: 24, gap: 26 };

function song() {
  const d = new SongDocument(emptySong("Filas"), { now: () => 0 });
  d.transact({ actor: USER, label: "x" }, (tx) => {
    addTrack(tx, { name: "Violín" }); // t1
    addTrack(tx, { name: "Chelo" }); // t2
    addBus(tx, { name: "Hall" }); // b1
    addBus(tx, { name: "Delay" }); // b2
    writeAutomation(tx, "t1", "vol", 0, 3840, [-6], 0);
    writeAutomation(tx, "t1", "pan", 0, 3840, [-0.5], 0);
    writeAutomation(tx, "master", "vol", 0, 3840, [-3], 0);
  });
  return d.song;
}

describe("arrangement rows with automation (F2.4, AU3; the council's amendments)", () => {
  it("closed, only the tracks and the automated buses: lanes never open by themselves", () => {
    const { rows } = arrangementRows(song(), 22, SIZES, new Set(), false);
    expect(rows.map((r) => r.kind)).toEqual(["track", "track", "buses", "bus"]);
    expect(rows[0]).toMatchObject({ id: "t1", lanes: 2, open: false });
    expect(rows[3]).toMatchObject({ id: "master", y: 22 + 2 * 54 + 26 + 24 });
  });

  it("an opened owner shows its lanes and '+ Automate'; unfolded, every bus and the Master", () => {
    const { rows, bottom } = arrangementRows(song(), 22, SIZES, new Set(["t1"]), true);
    expect(rows.map((r) => r.kind)).toEqual(["track", "lane", "lane", "add", "track", "buses", "bus", "bus", "bus"]);
    expect(rows.filter((r) => r.kind === "bus").map((r) => (r as { id: string }).id)).toEqual(["b1", "b2", "master"]);
    expect(rowAt(rows, 22 + 54 + 10)).toMatchObject({ kind: "lane", key: "vol" });
    expect(bottom).toBe(22 + 54 + 2 * 34 + 24 + 54 + 26 + 24 + 3 * 28);
  });

  it("compact: tracks only, no room for lanes", () => {
    const { rows } = arrangementRows(song(), 22, SIZES, new Set(["t1"]), true, true);
    expect(rows.every((r) => r.kind === "track")).toBe(true);
  });
});
