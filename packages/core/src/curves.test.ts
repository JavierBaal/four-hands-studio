import { describe, expect, it } from "vitest";
import { writeAutomation } from "./automation.js";
import { changesText } from "./changes.js";
import { addTrack, removeTrack } from "./commands.js";
import { CURVE_BANDS, CURVE_MODULES, bandsIndex, bandsOf, parseBands, CURVE_PRESETS, CURVE_TOP, cleanCurve, curveAt, curveLength, curvePreset, curveRows, curvePointsText, parseCurve } from "./curves.js";
import { SongDocument } from "./document.js";
import { OWN_EFFECTS, addInsert, chainOf, findInsert, paramText, parseParamValue, updateInsert } from "./effects.js";
import { parseSongFile, serializeSong } from "./file.js";
import { USER, ai, emptySong } from "./model.js";

const CLAUDE = ai("claude-ai");

function doc() {
  const d = new SongDocument(emptySong("Curvas"), { now: () => 0 });
  d.transact({ actor: USER, label: "pistas" }, (tx) => {
    addTrack(tx, { name: "Pad" });
    addTrack(tx, { name: "Bombo" });
    addInsert(tx, "t1", { kind: "curves" });
  });
  return d;
}

describe("curves (FX3)", () => {
  it("reads what the AI writes and writes it back the same", () => {
    const text = "0 0% curve 5, 3/16 62.5% s -20, 1/2 100% hold, 0.7 0% stairs 4, 1 100%";
    const points = parseCurve("volume", text);
    expect(points).toEqual([
      { x: 0, y: 0, shape: "curve", amount: 5 },
      { x: 3 / 16, y: 0.625, shape: "s", amount: -20 },
      { x: 0.5, y: 1, shape: "hold" },
      { x: 0.7, y: 0, shape: "stairs", amount: 4 },
      { x: 1, y: 1 },
    ]);
    expect(curvePointsText(points)).toBe("0 0% curve 5, 3/16 62.5% s -20, 1/2 100% hold, 7/10 0% stairs 4, 1 100%");
    expect(parseCurve("volume", curvePointsText(points))).toEqual(points);
    // Other ways of writing the same: spaces, percentages as places, no % in the value, a line by its name.
    expect(parseCurve("filter", " 0 20 LINE ,  25% 80")).toEqual([{ x: 0, y: 0.2 }, { x: 0.25, y: 0.8 }]);
    expect(parseCurve("filter", "none")).toEqual([]);
  });

  it("has ready-made curves, valid and known by their name", () => {
    for (const p of CURVE_PRESETS) {
      expect(cleanCurve(p.module, p.points)).toEqual(p.points);
      const points = parseCurve(p.module, p.name);
      expect(curvePreset(p.module, points)).toBe(p.name);
      expect(parseCurve(p.module, curvePointsText(points))).toEqual(p.points);
      expect(parseCurve(p.module, curvePreset(p.module, points, "es")!)).toEqual(p.points);
    }
    expect(curvePointsText(parseCurve("time", "repeat 4"))).toBe("0 0% hold, 1/4 25% hold, 1/2 50% hold, 3/4 75% hold");
    expect(curvePreset("time", parseCurve("time", "repeat 6"))).toBe("repeat 6");
    // A name belongs to its curve: there is no volume tape stop.
    expect(() => parseCurve("volume", "tape stop")).toThrow(/pump/);
  });

  it("refuses what is not a curve and says why", () => {
    expect(() => parseCurve("volume", "0 120%")).toThrow(/from 0% to 100%/);
    expect(parseCurve("time", "0 0%, 1 200%")[1]!.y).toBe(CURVE_TOP.time);
    expect(() => parseCurve("volume", "1/2 0%, 1/4 100%")).toThrow(/out of order/);
    expect(() => parseCurve("volume", "3/2 0%")).toThrow(/from 0/);
    expect(() => parseCurve("volume", "0 0% zigzag")).toThrow(/line, curve, s, sine/);
    expect(() => parseCurve("volume", "0 0% curve 140")).toThrow(/-100 to 100/);
    expect(() => parseCurve("volume", "0 0% pulse 2.5")).toThrow(/whole number/);
    expect(() => parseCurve("volume", "0 0%, 0 50%, 0 100%")).toThrow(/three points/);
    expect(() => parseCurve("volume", Array.from({ length: 65 }, (_, i) => `${i}/65 0%`).join(","))).toThrow(/64 at most/);
    expect(() => parseCurve("volume", "bombear")).toThrow(/place value shape/);
  });

  it("belongs to the effect: written, undone, kept in the file and read in the changes", () => {
    const d = doc();
    const before = structuredClone(d.song);
    d.transact({ actor: CLAUDE, label: "bombeo" }, (tx) => updateInsert(tx, "x1", { params: { volumeEvery: curveLength("1/8") }, curves: { volume: parseCurve("volume", "pump"), time: parseCurve("time", "tape stop") } }));
    expect(Object.keys(chainOf(d.song, "t1")[0]!.curves!)).toEqual(["time", "volume"]);
    const text = changesText(before, d.song, { since: "r1", history: [] });
    expect(text).toContain("volume every 1/4 → 1/8");
    expect(text).toContain("time curve none → tape stop");
    expect(text).toContain("volume curve none → pump");
    const back = parseSongFile(serializeSong({ song: d.song, history: [], proposals: [] }));
    expect(back.song.tracks.t1!.inserts![0]!.curves).toEqual(chainOf(d.song, "t1")[0]!.curves);
    // One curve goes, the other stays; without any, the effect is as it was.
    d.transact({ actor: CLAUDE, label: "sin freno" }, (tx) => updateInsert(tx, "x1", { curves: { time: null } }));
    expect(Object.keys(chainOf(d.song, "t1")[0]!.curves!)).toEqual(["volume"]);
    d.transact({ actor: CLAUDE, label: "sin nada" }, (tx) => updateInsert(tx, "x1", { curves: { volume: [] } }));
    expect(chainOf(d.song, "t1")[0]!.curves).toBeUndefined();
    d.undo(CLAUDE);
    d.undo(CLAUDE);
    d.undo(CLAUDE);
    expect(chainOf(d.song, "t1")).toEqual(chainOf(before, "t1"));
    d.transact({ actor: USER, label: "eq" }, (tx) => addInsert(tx, "t1", { kind: "eq" }));
    expect(() => d.transact({ actor: CLAUDE, label: "x" }, (tx) => updateInsert(tx, "x2", { curves: { volume: parseCurve("volume", "gate") } }))).toThrow(/Only the Curves effect/);
  });

  it("starts with the notes of another track, or with one of them", () => {
    const d = doc();
    d.transact({ actor: CLAUDE, label: "bombo" }, (tx) => updateInsert(tx, "x1", { sidechain: { from: "t2", by: "notes", note: 36 } }));
    expect(findInsert(d.song, "x1")!.insert.sidechain).toEqual({ from: "t2", by: "notes", note: 36 });
    expect(parseSongFile(serializeSong({ song: d.song, history: [], proposals: [] })).song.tracks.t1!.inserts![0]!.sidechain!.note).toBe(36);
    d.transact({ actor: USER, label: "comp" }, (tx) => addInsert(tx, "t1", { kind: "compressor" }));
    expect(() => d.transact({ actor: CLAUDE, label: "x" }, (tx) => updateInsert(tx, "x2", { sidechain: { from: "t2", by: "notes", note: 36 } }))).toThrow(/Only Curves/);
    d.transact({ actor: USER, label: "fuera" }, (tx) => removeTrack(tx, "t2"));
    expect(findInsert(d.song, "x1")!.insert.sidechain).toBeUndefined();
  });

  it("its length and its amount are parameters, so they can be automated", () => {
    const def = (id: string) => OWN_EFFECTS.curves.params.find((p) => p.id === id)!;
    expect(paramText(def("volumeEvery"), def("volumeEvery").default)).toBe("1/4");
    expect(paramText(def("timeEvery"), def("timeEvery").default, "es")).toBe("1 compás");
    expect(parseParamValue(def("volumeEvery"), "1/16")).toBe(curveLength("1/16"));
    expect(parseParamValue(def("filterEvery"), "4 bars")).toBe(curveLength("4b"));
    // It listens back up to twice its length: no longer than two bars.
    expect(parseParamValue(def("timeEvery"), "4 bars")).toBeNull();
    const d = doc();
    d.transact({ actor: CLAUDE, label: "acelera" }, (tx) => writeAutomation(tx, "t1", "fx:x1:volumeEvery", 3840, 7680, [curveLength("1/16")], curveLength("1/4")));
    expect(d.song.tracks.t1!.automation!["fx:x1:volumeEvery"]!.points).toContainEqual({ tick: 3840, value: curveLength("1/16") });
  });

  it("goes to the engine as rows of numbers", () => {
    expect(curveRows(parseCurve("volume", "0 0% curve 5, 1/2 100% hold, 1 50%"))).toEqual([[0, 0, 1, 5], [0.5, 1, 4, 0], [1, 0.5, 0, 0]]);
  });
});

describe("reading a curve at any place (FX4: to draw it)", () => {
  const at = (text: string, x: number, before = false) => curveAt(parseCurve("volume", text), x, before);

  it("goes from point to point with each shape", () => {
    expect(at("0 0%, 1 100%", 0.25)).toBeCloseTo(0.25);
    expect(at("0 0% curve 30, 1 100%", 0.5)).toBeCloseTo(0.5 ** 1.1 ** 15);
    expect(at("0 0% curve -30, 1 100%", 0.5)).toBeCloseTo(1 - 0.5 ** 1.1 ** 15);
    expect(at("0 0% s 30, 1 100%", 0.5)).toBeCloseTo(0.5);
    expect(at("0 0% sine, 1 100%", 0.25)).toBeCloseTo((1 - Math.SQRT1_2) / 2);
    expect(at("0 30% hold, 1 100%", 0.99)).toBeCloseTo(0.3);
    expect([0.1, 0.2, 0.3, 0.4].map((x) => at("0 0% pulse 4, 1 100%", x))).toEqual([0, 1, 0, 1]);
    expect(at("0 0% wave 2, 1 100%", 1 / 3)).toBeCloseTo(1);
    expect([0.1, 0.4, 0.6, 0.9].map((x) => at("0 0% stairs 3, 1 100%", x))).toEqual([0, 0.5, 0.5, 1]);
  });

  it("jumps where two points share a place, and joins its end with its start", () => {
    expect([at("0 0%, 1/2 100%, 1/2 20%, 1 20%", 0.5, true), at("0 0%, 1/2 100%, 1/2 20%, 1 20%", 0.5)]).toEqual([1, 0.2]);
    // From the last point (3/4) to the first of the next time (1/4), half of the way at the seam.
    expect([at("1/4 0%, 3/4 100%", 1, true), at("1/4 0%, 3/4 100%", 0), at("1/4 0%, 3/4 100%", 0.125)]).toEqual([0.5, 0.5, 0.25]);
    expect([at("0 100% hold, 1/2 0% hold", 1, true), at("0 0%, 1 100%", 1, true)]).toEqual([0, 1]);
  });
});

describe("the distortion and the bands (FX5)", () => {
  it("reads the bands as people write them, in any order", () => {
    const id = (text: string) => { const i = parseBands(text); return i === null ? null : CURVE_BANDS[i]!.id; };
    expect(["low", "high, mid", "Low + Mid", "graves y agudos", "mids and highs", "all", "low, mid, high", "treble", ""].map(id)).toEqual(["low", "mid + high", "low + mid", "low + high", "mid + high", "all", "all", null, null]);
    const def = OWN_EFFECTS.curves.params.find((p) => p.id === "volumeBands")!;
    expect(CURVE_BANDS.map((b) => parseParamValue(def, b.en))).toEqual(CURVE_BANDS.map((_, i) => i));
    expect(CURVE_BANDS.map((b) => parseParamValue(def, b.es))).toEqual(CURVE_BANDS.map((_, i) => i));
  });

  it("goes from bands to their choice and back; none is all of them", () => {
    CURVE_BANDS.forEach((_, i) => expect(bandsIndex(bandsOf(i))).toBe(i));
    expect(bandsIndex([false, false, false])).toBe(0);
  });

  it("keeps a distortion curve in the song, with its params, and in the file", () => {
    const d = doc();
    const id = chainOf(d.song, "t1")[0]!.id;
    d.transact({ actor: CLAUDE, label: "distorsión" }, (tx) => updateInsert(tx, id, { curves: { distortion: parseCurve("distortion", "hit") }, params: { distortionBands: 6, distortionType: 2 } }));
    const back = parseSongFile(serializeSong({ song: d.song, history: [], proposals: [] })).song;
    const x = findInsert(back, id)!.insert;
    expect(x.curves!.distortion).toEqual(CURVE_PRESETS.find((p) => p.module === "distortion" && p.name === "hit")!.points);
    expect([x.params!.distortionBands, x.params!.distortionType]).toEqual([6, 2]);
  });
});

describe("the bits, the noise, the width and the pan (FX5, second part)", () => {
  const def = (id: string) => OWN_EFFECTS.curves.params.find((p) => p.id === id)!;

  it("go in the order of the signal, the width before the pan, each with its length, its amount and its bands", () => {
    expect(CURVE_MODULES).toEqual(["time", "bits", "distortion", "filter", "noise", "volume", "width", "pan"]);
    for (const m of CURVE_MODULES) for (const what of ["Every", "Amount", "Bands"]) expect(def(`${m}${what}`), `${m}${what}`).toBeDefined();
    // The bass stays in the centre, and a kick does not set the noise off.
    expect(["width", "noise", "bits", "pan"].map((m) => CURVE_BANDS[def(`${m}Bands`).default]!.id)).toEqual(["mid + high", "mid + high", "all", "all"]);
  });

  it("have ready-made curves the song accepts, that read back by their name in both languages", () => {
    for (const p of CURVE_PRESETS) {
      expect(cleanCurve(p.module, p.points), p.name).toEqual(p.points);
      expect(parseCurve(p.module, p.name)).toEqual(p.points);
      expect(curvePreset(p.module, parseCurve(p.module, p.es), "es")).toBe(p.es);
      expect(parseCurve(p.module, curvePointsText(p.points)), p.name).toEqual(p.points);
    }
  });

  it("count bits as bits", () => {
    expect(paramText(def("bitsDepth"), 3)).toBe("3 bits");
    expect(["4", "4 bits", "13", "1 bit"].map((x) => parseParamValue(def("bitsDepth"), x))).toEqual([4, 4, null, null]);
    expect(parseParamValue(def("noiseFollows"), "el nivel general")).toBe(1);
  });
});
