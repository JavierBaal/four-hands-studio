import { SongDocument, USER, addInsert, addTrack, emptySong } from "@fourhands/core";
import { describe, expect, it } from "vitest";
import { addPoint, drawStroke, eraseBetween, fromFraction, movePoint, pointAt, scaleMarks, snapTick, toFraction } from "./automation-edit.js";

function song() {
  const d = new SongDocument(emptySong("Edición"), { now: () => 0 });
  d.transact({ actor: USER, label: "x" }, (tx) => {
    addTrack(tx, { name: "Violín" });
    addInsert(tx, "t1", { kind: "eq" }); // x1
  });
  return d.song;
}

describe("editing automation lanes (F2.4, AU3)", () => {
  it("places values as their control shows them, and back", () => {
    const s = song();
    const vol = toFraction(s, "vol");
    const volBack = fromFraction(s, "vol");
    expect(vol(0)).toBe(1);
    expect(vol(-12)).toBeCloseTo(0.501, 2);
    expect(volBack(vol(-12))).toBeCloseTo(-12, 6);
    expect(volBack(0)).toBe(-100);
    expect(fromFraction(s, "pan")(0.5)).toBe(0);
    // A frequency on a log scale: the middle of 20 Hz–20 kHz is about 632 Hz.
    const f = fromFraction(s, "fx:x1:highCutFreq")(0.5);
    expect(toFraction(s, "fx:x1:highCutFreq")(f)).toBeCloseTo(0.5, 6);
  });

  it("draws a scale for tall lanes", () => {
    const s = song();
    expect(scaleMarks(s, "vol", "es").map((m) => m.label)).toEqual(["0 dB", "−6", "−12", "−24"]);
    expect(scaleMarks(s, "pan", "es").map((m) => m.label)).toEqual(["R", "C", "L"]);
    expect(scaleMarks(s, "fx:x1:highCutFreq", "es")).toHaveLength(3);
  });

  it("snaps to sixteenths unless free, finds the point under the mouse", () => {
    expect(snapTick(250, false)).toBe(240);
    expect(snapTick(250, true)).toBe(250);
    const pts = [
      { tick: 0, value: 0 },
      { tick: 960, value: 1 },
    ];
    expect(pointAt(pts, (t) => t / 10, (v) => 100 - v * 100, 97, 3)).toBe(1);
    expect(pointAt(pts, (t) => t / 10, (v) => 100 - v * 100, 50, 50)).toBe(-1);
  });

  it("a pencil stroke replaces what was under it; the eraser removes points; a moved point stays between its neighbours", () => {
    const pts = [
      { tick: 0, value: -6 },
      { tick: 1000, value: -6 },
      { tick: 5000, value: -3 },
    ];
    const drawn = drawStroke(pts, [
      { tick: 800, value: -12 },
      { tick: 1200, value: -10 },
    ]);
    expect(drawn.map((p) => p.tick)).toEqual([0, 800, 1200, 5000]);
    expect(eraseBetween(drawn, 1300, 700).map((p) => p.tick)).toEqual([0, 5000]);
    expect(movePoint(pts, 1, 9000, -1)[1]).toEqual({ tick: 4999, value: -1 });
    expect(addPoint(pts, 2000, -9)).toEqual({ points: [pts[0], pts[1], { tick: 2000, value: -9 }, pts[2]], index: 2 });
  });
});
