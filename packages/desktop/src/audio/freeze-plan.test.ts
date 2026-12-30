import { SongDocument, USER, addInsert, addNotes, addTrack, barTicks, emptySong, freezeTracks, setCurve, setPedal, songAsHeard, updateInsert, updateTrack } from "@fourhands/core";
import { describe, expect, it } from "vitest";
import { clipFiles } from "../shared/clip-events.js";
import { engineStrips } from "../shared/mix.js";
import { type ExportRouting, exportMessages } from "./export-plan.js";
import { freezePlan, frozenInput } from "./freeze-plan.js";
import { playbackPlan } from "./playback-plan.js";

const plugin = { id: "k", name: "Kontakt" };

/** Pad (t1) ducked by the notes of Bombo (t2), and a Piano (t3). */
function setup() {
  const doc = new SongDocument(emptySong("T"));
  const run = <T>(fn: Parameters<typeof doc.transact<T>>[1]) => doc.transact({ actor: USER, label: "x" }, fn);
  run((tx) => {
    for (const name of ["Pad", "Bombo", "Piano"]) addTrack(tx, { name });
    updateTrack(tx, "t1", { output: "plugin", plugin, mute: true });
    updateTrack(tx, "t2", { output: "plugin", plugin });
    addNotes(tx, "t1", [{ pitch: 60, start: 0, duration: 3840, velocity: 90 }]);
    addNotes(tx, "t2", [{ pitch: 36, start: 960, duration: 100, velocity: 100 }, { pitch: 36, start: 7680, duration: 100, velocity: 100 }]);
    addNotes(tx, "t3", [{ pitch: 72, start: 0, duration: 9600, velocity: 90 }]);
    setPedal(tx, "t2", [{ start: 0, end: 500 }]);
    setCurve(tx, "t2", "expression", 0, 960, [{ tick: 0, value: 80 }]);
    updateInsert(tx, addInsert(tx, "t1", { kind: "compressor" }), { sidechain: { from: "t2", by: "notes" } });
  });
  const strips: Record<string, number> = { t1: 1, t2: 2, t3: 3 };
  const routing = (): ExportRouting => ({ stripOf: (t) => strips[t.id]!, soundFor: () => null, plugin: new Set([1, 2]), external: new Set() });
  return { doc, run, routing, stripOf: (t: { id: string }) => strips[t.id]! };
}
const notesOf = (midi: ReadonlyArray<{ slot: number; data: number[] }>, slot: number) => midi.filter((e) => e.slot === slot && e.data[0]! >> 4 === 9);

describe("freezing tracks (docs/audio-engine.md, 21)", () => {
  it("plays the track alone, muted or not, with the notes its effects listen to, to its own last note", () => {
    const { doc, routing } = setup();
    const plan = freezePlan(doc.song, ["t1"], true, routing())!;
    expect(notesOf(plan.midi, 1)).toHaveLength(1);
    expect(notesOf(plan.midi, 2).length).toBeGreaterThan(0);
    expect(notesOf(plan.midi, 0)).toHaveLength(0);
    expect(plan.midi.some((e) => e.ch === 3 && e.data[0]! >> 4 === 9)).toBe(false);
    expect(plan.seconds).toBeCloseTo(2, 6);
    // With its effects out, nobody listens.
    expect(notesOf(freezePlan(doc.song, ["t1"], false, routing())!.midi, 2)).toHaveLength(0);
  });

  it("a track without notes has nothing to freeze", () => {
    const { doc, run, routing } = setup();
    const empty = run((tx) => addTrack(tx, { name: "Vacía" }));
    expect(freezePlan(doc.song, [empty], true, routing())).toBeNull();
  });

  it("knows when what is in the audio changed meanwhile, and only that", () => {
    const { doc, run } = setup();
    const before = frozenInput(doc.song, ["t1"], true);
    run((tx) => updateTrack(tx, "t1", { volume: 0.2, name: "Otro" }));
    expect(frozenInput(doc.song, ["t1"], true)).toBe(before);
    run((tx) => addNotes(tx, "t2", [{ pitch: 36, start: 1920, duration: 100, velocity: 100 }]));
    expect(frozenInput(doc.song, ["t1"], true)).not.toBe(before);
  });

  it("frozen, its slot plays one clip from the start and none of its notes", () => {
    const { doc, run, routing, stripOf } = setup();
    run((tx) => (updateTrack(tx, "t1", { mute: false, pan: -0.5 }), freezeTracks(tx, [{ id: "t1", file: "pad.wav", seconds: 6, effects: true }])));
    const heard = songAsHeard(doc.song);
    expect(clipFiles(heard, "t1")).toEqual(["pad.wav"]);
    const plan = playbackPlan(heard, { stripOf, where: (s) => (s < 3 ? "plugin" : "sounds"), metronomeStrip: 15, automation: null }, { loop: null, metronome: false, from: 0, horizon: 20000 });
    const mine = plan.events.filter((e) => e.slot === 1);
    // The clip's start (voice 0) and its end; every one on channel 1, which is the clip player's.
    expect(mine.filter((e) => e.data[0] === 0x90)).toHaveLength(1);
    expect(mine.every((e) => (e.data[0]! & 15) === 0)).toBe(true);
    expect(mine.find((e) => e.data[0] === 0x80)!.t).toBeCloseTo(6, 3);
    // The song ends where it did, not where the tail does.
    expect(plan.end).toBeCloseTo(5 + 2, 3);
    // Its fader and its balance are still the strip's.
    expect(engineStrips([{ ...heard.tracks.t1!, strip: 1 }])[0]).toMatchObject({ ch: 1, pan: -0.5 });
    // An export lets its tail ring, as it lets the notes.
    const out = exportMessages(heard, { from: 0, to: 9600 }, routing());
    expect(out.midi.find((e) => e.slot === 1 && e.data[0] === 0x80)!.delay).toBeCloseTo(6, 3);
    // A loop does not.
    const loop = exportMessages(heard, { from: 0, to: barTicks(heard.meter) }, routing());
    expect(loop.midi.find((e) => e.slot === 1 && e.data[0] === 0x80)!.delay).toBeCloseTo(2, 3);
  });

  it("its notes still reach the effects of other tracks that listen to them, on a channel that is not the clip's", () => {
    const { doc, run, stripOf } = setup();
    run((tx) => freezeTracks(tx, [{ id: "t2", file: "bombo.wav", seconds: 6 }]));
    const plan = playbackPlan(songAsHeard(doc.song), { stripOf, where: (s) => (s < 3 ? "plugin" : "sounds"), metronomeStrip: 15, automation: null }, { loop: null, metronome: false, from: 0, horizon: 20000 });
    const mine = plan.events.filter((e) => e.slot === 2);
    expect(mine.filter((e) => e.data[0] === 0x9f)).toHaveLength(2);
    expect(mine.filter((e) => e.data[0] === 0xbf && e.data[1] === 11)).toHaveLength(1);
    expect(mine.some((e) => e.data[1] === 64)).toBe(false);
    expect(mine.filter((e) => e.data[0] === 0x90)).toHaveLength(1);
  });
});
