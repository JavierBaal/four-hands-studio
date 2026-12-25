import { describe, expect, it } from "vitest";
import { CurveScope, type CurveSlice } from "./curve-scope.js";

const MS = 0.001;
/** `n` moments of 1 ms of a volume curve of `length` moments, shut in its second half. */
const gate = (from: number, n: number, length: number): CurveSlice[] =>
  Array.from({ length: n }, (_, i) => {
    const x = ((from + i) % length) / length;
    return [0.5, x < 0.5 ? 0.5 : 0, -1, -1, -1, x];
  });

describe("the sound behind the curve", () => {
  it("draws what came in and what left where the curve was", () => {
    const s = new CurveScope(100);
    for (let i = 0; i < 40; i++) {
      s.take({ seconds: MS, slices: gate(i * 30, 30, 400) });
      s.advance(0.03, "volume");
    }
    expect([...s.came].every((v) => Math.abs(v - 0.5) < 1e-6)).toBe(true);
    expect([...s.left].map((v) => (v > 0.4 ? 1 : 0))).toEqual(Array.from({ length: 100 }, (_, i) => (i < 50 ? 1 : 0)));
  });

  it("leaves no gaps with a short curve, and starts each pass over", () => {
    const s = new CurveScope(200);
    s.take({ seconds: MS, slices: gate(0, 100, 20) });
    s.advance(1, "volume");
    expect([...s.came].every((v) => v > 0)).toBe(true);
    s.take({ seconds: MS, slices: gate(0, 100, 20).map((x) => [0.1, 0.1, -1, -1, -1, x[5]]) });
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
});
