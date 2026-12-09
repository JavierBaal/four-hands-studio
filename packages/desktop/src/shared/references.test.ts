import { describe, expect, it } from "vitest";
import type { AnalysisFrame, ChannelAnalysis } from "./analysis.js";
import { cleanReferences, compareWithReference, loudestStretch, matchedGain, referenceName } from "./references.js";

/** One frame a second: loudness, seven bands, stereo. */
const frame = (lufs: number, bands: number[], side = 0.2, correlation = 0.8): AnalysisFrame => ({ ppq: 0, lufs, bands, peakDb: -3, side, correlation });
const channel = (integrated: number, frames: AnalysisFrame[], extra: Partial<ChannelAnalysis> = {}): ChannelAnalysis => ({
  integrated,
  shortMax: integrated + 3,
  range: 8,
  peak: -1,
  truePeak: -1,
  seconds: frames.length,
  frames,
  ...extra,
});
const flat = [-20, -20, -20, -20, -20, -20, -20];

describe("reference tracks (F2.4, second part)", () => {
  it("plays the reference at the mix's loudness, and does nothing without a measured mix", () => {
    expect(20 * Math.log10(matchedGain(-14, -11.8))).toBeCloseTo(-2.2, 6);
    expect(20 * Math.log10(matchedGain(-14, -17.3))).toBeCloseTo(3.3, 6);
    expect(matchedGain(null, -11.8)).toBe(1);
    expect(20 * Math.log10(matchedGain(-10, -60))).toBeCloseTo(24, 6);
  });

  it("compares the tonal balance at the same loudness: a louder reference is not 'more of everything'", () => {
    const mix = channel(-14, Array.from({ length: 10 }, () => frame(-14, flat)));
    // The same balance 6 dB louder: no tonal difference, 6 dB quieter.
    const same = channel(-8, Array.from({ length: 10 }, () => frame(-8, flat.map((b) => b + 6))));
    const c = compareWithReference(mix, same);
    expect(c.loudness).toBeCloseTo(-6, 6);
    for (const d of c.tonal) expect(Math.abs(d)).toBeLessThan(1e-9);
    // A reference with 6 dB more bass: the mix shows less bass and a little more of the rest.
    const bassy = channel(-14, Array.from({ length: 10 }, () => frame(-14, flat.map((b, i) => (i === 1 ? b + 6 : b)))));
    const t = compareWithReference(mix, bassy).tonal;
    expect(t[1]!).toBeLessThan(-4);
    expect(t[3]!).toBeGreaterThan(0);
  });

  it("finds each one's loudest 30 seconds and compares stereo while they play", () => {
    const frames = [...Array.from({ length: 40 }, () => frame(-20, flat)), ...Array.from({ length: 30 }, () => frame(-10, flat, 0.4, 0.3)), frame(-80, flat)];
    expect(loudestStretch(frames)).toEqual({ lufs: expect.closeTo(-10, 6), from: 40 });
    const c = compareWithReference(channel(-14, frames), channel(-12, Array.from({ length: 50 }, () => frame(-12, flat, 0.1, 0.9))));
    expect(c.loudest!.mix).toBeCloseTo(-10, 6);
    expect(c.stereo!.mix.side).toBeGreaterThan(c.stereo!.reference.side);
    expect(c.stereo!.mix.correlation).toBeCloseTo(0.3, 6);
  });

  it("reads a library, dropping what is not a reference, and names references after their files", () => {
    const lib = cleanReferences({
      references: [
        { id: "r1", name: "Orquestal", path: "D:\\Ref\\Orquestal.wav", byDefault: true, measure: channel(-11.8, []), addedAt: "2026-12-09" },
        { id: "r2", path: "x.mp3" },
        "nada",
      ],
    });
    expect(lib.references.map((r) => [r.id, r.name, r.byDefault])).toEqual([["r1", "Orquestal", true]]);
    expect(referenceName("D:\\Música\\Referencias\\Trailer epico.mp3")).toBe("Trailer epico");
    expect(referenceName("/home/fran/ref.final.flac")).toBe("ref.final");
  });
});
