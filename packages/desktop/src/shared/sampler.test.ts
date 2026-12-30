import { describe, expect, it } from "vitest";
import type { Track } from "@fourhands/core";
import { kitKeyName, kitKeyboard } from "./kits.js";
import { loopSpan, shapeText, sliceOfKey, sliceSpan, soundChanges } from "./sampler.js";

const sound = { file: "a.wav", name: "A.wav", seconds: 2 };

describe("the sampler in the app", () => {
  it("names the keys of its slices, and no others", () => {
    const track = { output: "plugin", plugin: { id: "fourhands:sampler", name: "Sampler" }, sampler: { sound, mode: "slices", controls: { slices: 4 } } } as unknown as Track;
    expect(kitKeyName(track, 50, "es")).toBe("Trozo 3");
    expect(kitKeyName(track, 52, "es")).toBeUndefined();
    expect(kitKeyboard(track, "en")!.range).toEqual({ low: 48, high: 51 });
    expect(kitKeyboard({ ...track, sampler: { mode: "loop" } }, "en")).toBeNull();
    expect(sliceOfKey(track.sampler, 47)).toBeUndefined();
  });

  it("says where a slice is; backwards, the first is the last of the file", () => {
    const s = { sound, mode: "slices" as const, controls: { slices: 4, start: 20, end: 60 } };
    expect(sliceSpan(s, 1).map((v) => +v.toFixed(3))).toEqual([0.2, 0.3]);
    expect(sliceSpan({ ...s, reverse: true }, 1).map((v) => +v.toFixed(3))).toEqual([0.5, 0.6]);
  });

  it("keeps the loop's window where there is sound to join it with", () => {
    const at = (position: number, reverse?: true) => loopSpan({ sound, mode: "loop", controls: { position, size: 500 }, ...(reverse ? { reverse } : {}) }).map((v) => +v.toFixed(3));
    expect(at(10)).toEqual([0.1, 0.35]);
    expect(at(100)).toEqual([0.65, 0.9]);
    expect(at(0, true)).toEqual([0.1, 0.35]);
  });

  it("brings a sound in with its note, and only its first minute", () => {
    expect(soundChanges({ ok: true, file: "a.wav", name: "A.wav", seconds: 90, root: { note: 52, from: "heard" } })).toEqual({ sound: { ...sound, seconds: 60 }, controls: { root: 52 }, rootFrom: "heard" });
    expect(soundChanges({ ok: true, file: "a.wav", name: "A.wav", seconds: 2, root: null })).toEqual({ sound, rootFrom: null });
  });

  it("tells its shape to who cannot hear it", () => {
    // Four hits of 0.1 s, half a second apart, and silence.
    const peaks = Uint8Array.from({ length: 200 }, (_, i) => (i % 50 < 10 ? 250 : 0));
    const text = shapeText(peaks, 2);
    expect(text).toMatch(/hits at 0% \(0 s\), 25% \(0\.5 s\), 50% \(1 s\), 75% \(1\.5 s\)/);
    expect(text).toMatch(/silent from 5% \(0\.1 s\) to 25%/);
    expect(shapeText(new Uint8Array(200), 2)).toBe("it is silent");
  });
});
