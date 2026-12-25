import { describe, expect, it } from "vitest";
import { CURVE_MODULES, type CurveModule } from "@fourhands/core";
import { CurveScope, type CurveSlice } from "./curve-scope.js";

const MS = 0.001;
const slice = (came: number, out: number, at: Partial<Record<CurveModule, number>>, left = out, right = out, sides = 0): CurveSlice => [came, out, left, right, sides, ...CURVE_MODULES.map((m) => at[m] ?? -1)];
/** `n` moments of 1 ms of a volume curve of `length` moments, shut in its second half. */
const gate = (from: number, n: number, length: number): CurveSlice[] =>
  Array.from({ length: n }, (_, i) => {
    const x = ((from + i) % length) / length;
    return slice(0.5, x < 0.5 ? 0.5 : 0, { volume: x });
  });

describe("the sound behind the curve", () => {
  it("draws what came in and what left where the curve was", () => {
    const s = new CurveScope(100);
    for (let i = 0; i < 40; i++) {
      s.take({ seconds: MS, slices: gate(i * 30, 30, 400) });
      s.advance(0.03, "volume");
    }
    expect([...s.came].every((v) => Math.abs(v - 0.5) < 1e-6)).toBe(true);
    expect([...s.over].map((v) => (v > 0.4 ? 1 : 0))).toEqual(Array.from({ length: 100 }, (_, i) => (i < 50 ? 1 : 0)));
  });

  it("leaves no gaps with a short curve, and starts each pass over", () => {
    const s = new CurveScope(200);
    s.take({ seconds: MS, slices: gate(0, 100, 20) });
    s.advance(1, "volume");
    expect([...s.came].every((v) => v > 0)).toBe(true);
    s.take({ seconds: MS, slices: gate(0, 100, 20).map((x) => slice(0.1, 0.1, { volume: x[5 + CURVE_MODULES.indexOf("volume")] })) });
    s.advance(1, "volume");
    expect(Math.max(...s.came)).toBeCloseTo(0.1);
  });

  it("goes at its own pace: it waits a little to start, and does not fall far behind", () => {
    const s = new CurveScope(100);
    s.take({ seconds: MS, slices: gate(0, 30, 400) });
    s.advance(0.016, "volume");
    expect(s.place).toBe(-1);
    s.take({ seconds: MS, slices: gate(30, 30, 400) });
    s.advance(0.01, "volume");
    expect(s.place).toBeCloseTo(9 / 400);
    s.take({ seconds: MS, slices: gate(60, 340, 400) });
    s.advance(0.001, "volume");
    expect(s.place).toBeCloseTo(199 / 400);
  });

  it("shows no line for a curve that is not running, nor when the song stops", () => {
    const s = new CurveScope(100);
    s.take({ seconds: MS, slices: gate(0, 100, 400) });
    s.advance(0.05, "volume");
    expect(s.place).toBeGreaterThan(0);
    s.advance(0.01, "time");
    expect(s.place).toBe(-1);
    s.advance(0.01, "volume");
    s.rest();
    expect([s.place, s.came[0]]).toEqual([-1, 0.5]);
  });

  it("moving the pan draws the right over the middle and the left under it; moving the width, only the sides", () => {
    const s = new CurveScope(10);
    const all = Array.from({ length: 100 }, (_, i) => slice(0.5, 0.6, { pan: i / 100, width: i / 100, filter: i / 100 }, 0.1, 0.6, 0.25));
    const levels = (module: CurveModule) => {
      s.clear();
      s.take({ seconds: MS, slices: all });
      s.advance(1, module);
      return [s.over[4], s.under[4]].map((v) => Number(v!.toFixed(2)));
    };
    expect([levels("pan"), levels("width"), levels("filter")]).toEqual([[0.6, 0.1], [0.25, 0.25], [0.6, 0.6]]);
  });

  it("an engine from before these curves draws nothing, rather than something wrong", () => {
    const s = new CurveScope(10);
    s.take({ seconds: MS, slices: Array.from({ length: 100 }, (_, i) => [0.5, 0.5, -1, -1, -1, i / 100]) });
    s.advance(1, "volume");
    expect([s.place, Math.max(...s.over)]).toEqual([-1, 0]);
  });
});
