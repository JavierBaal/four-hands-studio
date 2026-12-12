import { addNotes, addTrack, setCurve, setTempoChanges, SongDocument, starterSong, USER } from "@fourhands/core";
import { describe, expect, it } from "vitest";
import { type EnginePlanEvent, SOUNDS_SLOT } from "../shared/engine.js";
import { type PlanRouting, type PlanSide, playbackPlan, playbackStart } from "./playback-plan.js";

// starterSong: 120 BPM, 4/4, a quarter note is 960 ticks (0.5 s). t1 is on channel 0, t2 on 1.
function song() {
  const doc = new SongDocument(starterSong());
  doc.transact({ actor: USER, label: "x" }, (tx) => {
    addTrack(tx, { name: "Chelo", program: 42 }); // t2
    addTrack(tx, { name: "Fuera", program: 0 }); // t3, sent to another program
    addNotes(tx, "t1", [
      { pitch: 60, start: 0, duration: 960, velocity: 80 },
      { pitch: 64, start: 3840, duration: 960, velocity: 70 },
    ]);
    addNotes(tx, "t2", [{ pitch: 48, start: 1920, duration: 3840, velocity: 90 }]);
    addNotes(tx, "t3", [{ pitch: 72, start: 0, duration: 960, velocity: 90 }]);
  });
  return doc;
}

/** t1 through its plugin, t2 in the built-in sounds, t3 (and the metronome, 15) not in the engine. */
const sides: Record<number, PlanSide> = { 0: "plugin", 1: "sounds", 15: "sounds" };
const routing = (over: Partial<PlanRouting> = {}): PlanRouting => ({
  stripOf: (t) => t.channel,
  where: (strip) => sides[strip] ?? null,
  metronomeStrip: 15,
  automation: null,
  ...over,
});

const ons = (events: EnginePlanEvent[]) => events.filter((e) => (e.data[0]! & 0xf0) === 0x90 && e.data[2]! > 0);
const offs = (events: EnginePlanEvent[]) => events.filter((e) => (e.data[0]! & 0xf0) === 0x80);

describe("playback plan", () => {
  it("has the song in its own seconds from its start, only what sounds in the engine", () => {
    const doc = song();
    const plan = playbackPlan(doc.song, routing(), { loop: null, metronome: false, from: 1920, horizon: 5760 + 3840 });
    // From tick 0 whatever `from` is: the engine starts where it is told.
    expect(ons(plan.events).map((e) => [e.data[1], e.t, e.slot])).toEqual([
      [60, 0, 0],
      [48, 1, SOUNDS_SLOT],
      [64, 2, 0],
    ]);
    // The plugin hears channel 1; the built-in sound keeps its strip.
    expect(ons(plan.events)[0]!.data[0]).toBe(0x90);
    expect(ons(plan.events)[1]).toMatchObject({ data: [0x91, 48, 90], ch: 1 });
    // The track sent to another program by MIDI stays with the window.
    expect(plan.events.some((e) => e.data[1] === 72)).toBe(false);
    expect(plan.loop).toBeUndefined();
    expect(plan.end).toBeCloseTo(5);
    // The transport: every quarter note, and `from`.
    expect(plan.transport[0]).toMatchObject({ t: 0, ppq: 0, bpm: 120, num: 4, den: 4, bar: 0, playing: true });
    expect(plan.transport.some((p) => p.ppq === 2 && p.t === 1)).toBe(true);
    expect(plan.transport.length).toBe(10);
    // In time order, an off before an on at the same moment.
    for (let i = 1; i < plan.events.length; i++) expect(plan.events[i]!.t).toBeGreaterThanOrEqual(plan.events[i - 1]!.t);

    doc.transact({ actor: USER, label: "slower" }, (tx) => setTempoChanges(tx, [{ tick: 3840, tempo: 1_000_000 }]));
    const slower = playbackPlan(doc.song, routing(), { loop: null, metronome: false, from: 0, horizon: 20000 });
    expect(ons(slower.events).find((e) => e.data[1] === 64)!.t).toBeCloseTo(2);
    // A bar after the last note: 2 s, then a bar and a half at 60.
    expect(slower.end).toBeCloseTo(8);
  });

  it("cuts the notes that cross the loop's end there, and lets the ones after it ring", () => {
    const doc = song();
    doc.transact({ actor: USER, label: "x" }, (tx) => addNotes(tx, "t1", [{ pitch: 67, start: 4800, duration: 1920, velocity: 80 }]));
    const loop = { start: 960, end: 3840 };
    const plan = playbackPlan(doc.song, routing(), { loop, metronome: false, from: 1440, horizon: 9600 });
    expect(plan.loop).toEqual({ start: 0.5, end: 2 });
    // The cello (1 s to 3 s) ends at the loop's end, 2 s.
    expect(offs(plan.events).find((e) => e.data[1] === 48)!.t).toBe(2);
    // The note after the loop (2.5 s to 3.5 s) rings whole.
    expect(offs(plan.events).find((e) => e.data[1] === 67)!.t).toBe(3.5);
    // The note right at the loop's end is in the plan (the engine never plays it there).
    expect(ons(plan.events).find((e) => e.data[1] === 64)!.t).toBe(2);
    // The transport jumps at the loop's start and where playback starts, between beats.
    expect(plan.transport.find((p) => p.t === 0.75)).toMatchObject({ ppq: 1.5 });
    expect(plan.transport.find((p) => p.t === 0.5)).toMatchObject({ ppq: 1 });
  });

  it("sends the curves where the loop starts again and where playback starts", () => {
    const doc = song();
    doc.transact({ actor: USER, label: "x" }, (tx) =>
      setCurve(tx, "t1", "expression", 0, 3841, [
        { tick: 0, value: 20 },
        { tick: 3840, value: 120 },
      ]),
    );
    const r = routing();
    const plan = playbackPlan(doc.song, r, { loop: { start: 1920, end: 3840 }, metronome: false, from: 1920, horizon: 9600 });
    expect(plan.wrap).toHaveLength(1);
    expect(plan.wrap[0]).toMatchObject({ slot: 0, data: [0xb0, 11, expect.any(Number)] });
    const start = playbackStart(doc.song, r, 1920, 0);
    expect(start).toEqual([{ t: 1, slot: 0, data: plan.wrap[0]!.data }]);
  });

  it("clicks the metronome up to the horizon, and counts in before `from`", () => {
    const doc = song();
    const r = routing();
    const plan = playbackPlan(doc.song, r, { loop: null, metronome: true, from: 0, horizon: 3840 * 4 });
    const clicks = ons(plan.events).filter((e) => e.ch === 15);
    expect(clicks).toHaveLength(16);
    expect(clicks[0]!.data[1]).toBe(84);
    expect(clicks[1]!.data[1]).toBe(77);
    expect(clicks.at(-1)!.t).toBe(7.5);
    // One bar of count-in before bar 2 (2 s): four clicks from 0 s, the first one high.
    const count = ons(playbackStart(doc.song, r, 3840, 3840));
    expect(count.map((e) => [e.t, e.data[1]])).toEqual([
      [0, 84],
      [0.5, 77],
      [1, 77],
      [1.5, 77],
    ]);
    // A metronome the window plays is not in the plan.
    const windowClicks = playbackPlan(doc.song, routing({ where: (s) => (s === 15 ? null : (sides[s] ?? null)) }), { loop: null, metronome: true, from: 0, horizon: 3840 });
    expect(windowClicks.events.some((e) => e.ch === 15)).toBe(false);
  });
});
