import { describe, expect, it } from "vitest";
import { CURVE_PRESETS, CURVE_TOP, MAX_CURVE_POINTS, cleanCurve, curveAt, curvePointsText, parseCurve, type CurvePoint } from "@fourhands/core";
import { addPoint, bendBy, bendPlace, flipHorizontal, flipVertical, movePoint, paintCell, parsePlace, removePoint, setAmount, setShape, snapTo, twice, type Points } from "./curve-edit.js";

const c = (text: string) => parseCurve("volume", text);
const text = (p: Points) => curvePointsText(p);
/** The song takes it as it is. */
const fine = (p: Points, module: "time" | "volume" = "volume") => expect(cleanCurve(module, p)).toEqual(p);
/** The same drawing everywhere but at the jumps themselves. */
function draws(points: Points, wanted: (x: number) => number) {
  for (let i = 0; i < 997; i++) {
    const x = (i + 0.37) / 997;
    expect(curveAt(points, x), `at ${x}`).toBeCloseTo(wanted(x), 6);
  }
}
const MANY: CurvePoint[][] = [
  ...CURVE_PRESETS.map((p) => p.points),
  c("1/4 0% curve 20, 1/2 100%, 1/2 30% hold, 3/4 60%"),
  c("0 0% s 40, 1/3 100% stairs 4, 2/3 20% pulse 3, 1 80%"),
  c("0 0%, 0 50% hold, 1/2 100%"),
  c("0 100% wave 3, 5/8 0% hold, 1 40%"),
  c("1/2 70%"),
];

describe("the arrow", () => {
  it("adds a point where one clicks, which holds if the stretch holds", () => {
    expect(text(addPoint(c("0 0%, 1 100%"), 0.5, 0.2)!.points)).toBe("0 0%, 1/2 20%, 1 100%");
    const added = addPoint(c("0 100% hold, 1/2 0% hold"), 0.75, 0.6)!;
    expect([text(added.points), added.index]).toEqual(["0 100% hold, 1/2 0% hold, 3/4 60% hold", 2]);
    expect(text(addPoint(c("1/2 0% hold"), 0.25, 1)!.points)).toBe("1/4 100% hold, 1/2 0% hold");
  });

  it("makes a jump with a second point at the same place, and no more than that", () => {
    const jump = addPoint(c("0 0%, 1/2 100%, 1 100%"), 0.5, 0)!;
    expect(text(jump.points)).toBe("0 0%, 1/2 100%, 1/2 0%, 1 100%");
    expect(addPoint(jump.points, 0.5, 0.3)).toBeNull();
    expect(addPoint(Array.from({ length: MAX_CURVE_POINTS }, (_, i) => ({ x: i / 100, y: 0 })), 0.9, 0)).toBeNull();
  });

  it("moves a point between its neighbours, never a third one onto the same place", () => {
    const p = c("0 0%, 1/4 50%, 1/2 100%, 1/2 0%, 1 100%");
    expect(text(movePoint(p, 1, 0.3, 0.7))).toBe("0 0%, 3/10 70%, 1/2 100%, 1/2 0%, 1 100%");
    expect(movePoint(p, 1, 0.9, 0.7)[1]).toEqual({ x: 0.25, y: 0.7 });
    expect(movePoint(p, 0, -1, 1)[0]).toEqual({ x: 0, y: 1 });
    fine(movePoint(p, 1, 0.9, 0.7));
  });

  it("snaps to the grid", () => {
    expect([snapTo(0.3, 8), snapTo(0.32, 8), snapTo(1.4, 8)]).toEqual([0.25, 0.375, 1]);
  });

  it("bends a stretch: up lifts it, whether it rises or falls; at 0 it is straight again", () => {
    const up = bendBy(c("0 0%, 1 100%"), 0, 0, 50);
    expect(up[0]).toEqual({ x: 0, y: 0, shape: "curve", amount: -30 });
    expect(curveAt(up, 0.5)).toBeGreaterThan(0.5);
    expect(curveAt(bendBy(c("0 100%, 1 0%"), 0, 0, 50), 0.5)).toBeGreaterThan(0.5);
    expect(bendBy(up, 0, -30, -50)[0]).toEqual({ x: 0, y: 0 });
    expect(bendBy(c("0 0% pulse 4, 1 100%"), 0, 4, 24)[0]!.amount).toBe(6);
    expect(bendBy(c("0 0% pulse 4, 1 100%"), 0, 4, -900)[0]!.amount).toBe(1);
  });

  it("shows the small point only where there is something to bend", () => {
    const p = c("0 0%, 1/4 100% hold, 1/2 50% sine, 3/4 50%, 1 50%");
    expect([0, 1, 2, 3, 4].map((i) => bendPlace(p, i) !== null)).toEqual([true, false, false, false, false]);
    expect(bendPlace(c("0 50% wave 4, 1 50%"), 0)).toEqual({ x: 0.5, y: 0.5 });
  });
});

describe("the row of the point", () => {
  it("changes the shape with its usual amount, and the amount inside its range", () => {
    expect(setShape(c("0 0%, 1 100%"), 0, "stairs")[0]).toEqual({ x: 0, y: 0, shape: "stairs", amount: 4 });
    expect(setShape(c("0 0% curve 30, 1 100%"), 0, "line")[0]).toEqual({ x: 0, y: 0 });
    expect(setShape(c("0 0% curve 30, 1 100%"), 0, "hold")[0]).toEqual({ x: 0, y: 0, shape: "hold" });
    expect(setAmount(c("0 0% curve 30, 1 100%"), 0, 400)[0]!.amount).toBe(100);
    expect(setAmount(c("0 0% s 30, 1 100%"), 0, 0)[0]).toEqual({ x: 0, y: 0, shape: "s", amount: 0 });
  });

  it("reads a place as it is written", () => {
    expect(["3/8", "0,25", "25 %", ".5", "1", "2", "a", "3/0"].map(parsePlace)).toEqual([0.375, 0.25, 0.25, 0.5, 1, null, null, null]);
  });
});

describe("the eraser", () => {
  it("takes a point away, but not the last one", () => {
    expect(text(removePoint(c("0 0%, 1/2 100%, 1 0%"), 1))).toBe("0 0%, 1 0%");
    expect(text(removePoint(c("0 50%"), 0))).toBe("0 50%");
  });
});

describe("the pencil", () => {
  it("paints a flat cell and leaves the rest as it was, on any curve", () => {
    for (const points of MANY)
      for (const parts of [4, 6, 8, 16])
        for (let cell = 0; cell < parts; cell++) {
          const painted = paintCell(points, parts, cell, 0.35)!;
          fine(painted.points, "time");
          expect(painted.points[painted.index]).toEqual({ x: cell / parts, y: 0.35, shape: "hold" });
          const inside = (x: number) => x >= cell / parts && x < (cell + 1) / parts;
          for (let i = 0; i < 97; i++) {
            const x = (i + 0.37) / 97;
            if (inside(x)) expect(curveAt(painted.points, x)).toBeCloseTo(0.35, 9);
            // A bent stretch cut in two cannot be bent the same: only the straight and flat ones.
            else if (points.every((p) => !p.shape || p.shape === "hold")) expect(curveAt(painted.points, x), `${text(points)} cell ${cell}/${parts} at ${x}`).toBeCloseTo(curveAt(points, x), 6);
          }
        }
  });

  it("makes a gate by hand, and painting a cell again only changes its height", () => {
    let p = c("0 100%");
    for (const cell of [1, 3]) p = paintCell(p, 4, cell, 0)!.points;
    draws(p, (x) => (Math.floor(x * 4) % 2 ? 0 : 1));
    const ramp = paintCell(c("0 0%, 1 100%"), 4, 1, 0)!.points;
    expect(text(paintCell(ramp, 4, 1, 0.9)!.points)).toBe("0 0%, 1/4 25%, 1/4 90% hold, 1/2 50%, 1 100%");
  });

  it("stops where no more points fit", () => {
    const full = Array.from({ length: MAX_CURVE_POINTS }, (_, i) => ({ x: i / 128, y: 0.5 }));
    expect(paintCell(full, 32, 31, 0)).toBeNull();
  });
});

describe("the whole curve", () => {
  it("goes backwards, and backwards again is the same drawing", () => {
    for (const points of MANY) {
      const back = flipHorizontal(points);
      fine(back, "time");
      draws(back, (x) => curveAt(points, 1 - x));
      draws(flipHorizontal(back), (x) => curveAt(points, x));
    }
    expect(text(flipHorizontal(c("0 0% curve 5, 3/4 100%, 1 100%")))).toBe("0 100%, 1/4 100% curve -5, 1 0%");
    expect(text(flipHorizontal(flipHorizontal(c("gate"))))).toBe(text(c("gate")));
  });

  it("goes upside down", () => {
    for (const points of MANY) draws(flipVertical(points, CURVE_TOP.time), (x) => 2 - curveAt(points, x));
  });

  it("fits twice", () => {
    for (const points of MANY) {
      const two = twice(points)!;
      fine(two, "time");
      draws(two, (x) => curveAt(points, (x * 2) % 1));
    }
    expect(twice(Array.from({ length: 40 }, (_, i) => ({ x: i / 40, y: 0.5 })))).toBeNull();
  });
});
