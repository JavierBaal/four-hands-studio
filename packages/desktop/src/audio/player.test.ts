import { SongDocument, USER, addNotes, setCurve, setTempoChanges, starterSong } from "@fourhands/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SynthEvent } from "../shared/messages.js";
import type { Engine } from "./engine.js";
import { Player } from "./player.js";
import type { EngineSequencer, TransportAt } from "./router.js";
import type { EnginePlan, EnginePlay } from "../shared/engine.js";

// 120 BPM: a quarter note is 0.5 s.
function setup() {
  const song = starterSong();
  song.tempo = 500_000;
  const doc = new SongDocument(song);
  doc.transact({ actor: USER, label: "x" }, (tx) =>
    addNotes(tx, "t1", [
      { pitch: 60, start: 0, duration: 960, velocity: 80 },
      { pitch: 62, start: 960, duration: 960, velocity: 80 },
      { pitch: 64, start: 3840, duration: 960, velocity: 80 },
    ]),
  );
  const scheduled: { time: number; ev: SynthEvent }[] = [];
  const immediate: SynthEvent[] = [];
  const transport: TransportAt[] = [];
  const engine = {
    ctx: { currentTime: 10 },
    now: (ev: SynthEvent) => immediate.push(ev),
    sched: (evs: { time: number; ev: SynthEvent }[]) => scheduled.push(...evs),
    panic: () => immediate.push({ kind: "panic" }),
    transport: (points: TransportAt[]) => transport.push(...points),
  };
  const player = new Player(() => doc.song, engine as unknown as Engine);
  const advance = (seconds: number) => {
    for (let t = 0; t < seconds; t += 0.025) {
      engine.ctx.currentTime += 0.025;
      vi.advanceTimersByTime(25);
    }
  };
  return { doc, player, engine, scheduled, immediate, advance, transport };
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

const ons = (evs: { time: number; ev: SynthEvent }[]) => evs.filter((e) => e.ev.kind === "on" && e.ev.ch === 0).map((e) => [(e.ev as { note: number }).note, Math.round(e.time * 1000) / 1000]);

describe("Player", () => {
  it("schedules each note at its time and moves the playhead", () => {
    const { player, scheduled, advance } = setup();
    player.play(0);
    advance(2.2);
    expect(ons(scheduled)).toEqual([
      [60, 10.08],
      [62, 10.58],
      [64, 12.08],
    ]);
    expect(player.position()).toBeGreaterThan(3840);
  });

  it("starts a crescendo from where it stands, again at each loop, and resets it on stop (H4)", () => {
    const { doc, player, scheduled, immediate, advance } = setup();
    doc.transact({ actor: USER, label: "c" }, (tx) => setCurve(tx, "t1", "expression", 0, 3840, [{ tick: 0, value: 30 }, { tick: 960, value: 90 }]));
    doc.setContext({ loop: { start: 960, end: 1920 } });
    player.play(960);
    advance(1.2);
    const cc11 = scheduled.filter((e) => e.ev.kind === "cc" && e.ev.cc === 11).map((e) => (e.ev as { value: number }).value);
    expect(cc11.slice(0, 2)).toEqual([90, 90]); // the state at 960, then the point at 960
    expect(cc11.length).toBeGreaterThanOrEqual(4); // and again after the jump
    player.stop();
    expect(immediate).toContainEqual({ kind: "cc", ch: 0, cc: 11, value: 127, strip: 0 });
  });

  it("follows the tempo map: a jump and a ritardando delay what comes after (H4)", () => {
    const { doc, player, scheduled, advance } = setup();
    // 120 until beat 2, then 60: the note at beat 2 sounds 0.5 s after the first; the next bar
    // (3 more beats at 60) 3 s later.
    doc.transact({ actor: USER, label: "t" }, (tx) => setTempoChanges(tx, [{ tick: 960, tempo: 1_000_000 }]));
    player.play(0);
    advance(4);
    expect(ons(scheduled)).toEqual([
      [60, 10.08],
      [62, 10.58],
      [64, 13.58],
    ]);
    expect(player.position()).toBeGreaterThan(3840);
    expect(player.position()).toBeLessThan(3840 + 960);
  });

  it("keeps the tempo map inside a loop, lap after lap (H4)", () => {
    const { doc, player, scheduled, advance } = setup();
    // A ritardando inside the loop: 120 at 0, gliding to 60 at beat 2. Each lap lasts the same.
    doc.transact({ actor: USER, label: "t" }, (tx) => setTempoChanges(tx, [{ tick: 960, tempo: 1_000_000, ramp: true }]));
    doc.setContext({ loop: { start: 0, end: 1920 } });
    player.play(0);
    advance(5);
    const c = ons(scheduled).filter(([n]) => n === 60).map(([, t]) => t as number);
    const lap = 0.5 * Math.log(2) * 2 + 1; // ramp 120→60 over one beat (ln 2 / ... ) + one beat at 60
    expect(c.length).toBeGreaterThanOrEqual(2);
    expect(c[1]! - c[0]!).toBeCloseTo(lap, 2);
  });

  it("starts from the cursor", () => {
    const { player, scheduled, advance } = setup();
    player.play(960);
    advance(0.5);
    expect(ons(scheduled)).toEqual([[62, 10.08]]);
  });

  it("loops inside the loop region and cuts notes at its end", () => {
    const { doc, player, scheduled, advance } = setup();
    doc.setContext({ loop: { start: 0, end: 1920 } });
    player.play(0);
    advance(2.1);
    expect(ons(scheduled).map(([n]) => n)).toEqual([60, 62, 60, 62, 60]); // the fifth is already in the 200 ms lookahead
    expect(player.position()).toBeLessThan(1920);
  });

  it("applies a loop drawn while playing, and drops it when it is removed", () => {
    const { doc, player, scheduled, advance } = setup();
    player.play(0);
    advance(0.3);
    doc.setContext({ loop: { start: 0, end: 1920 } });
    advance(1.5);
    expect(player.position()).toBeLessThan(1920);
    expect(ons(scheduled).map(([n]) => n).slice(0, 4)).toEqual([60, 62, 60, 62]);
    doc.setContext({ loop: null });
    advance(1.2);
    expect(player.position()).toBeGreaterThan(1920);
  });

  it("ignores the loop while recording", () => {
    const { doc, player, advance } = setup();
    doc.setContext({ loop: { start: 0, end: 960 } });
    player.play(0, { noLoop: true });
    advance(0.8);
    expect(player.position()).toBeGreaterThan(960);
  });

  it("counts in one bar with the metronome before the first note", () => {
    const { player, scheduled, advance } = setup();
    player.play(0, { countIn: 1, metronome: true });
    advance(0.3);
    expect(player.countingIn()).toBe(true);
    advance(2);
    const clicks = scheduled.filter((e) => e.ev.kind === "on" && e.ev.ch === 15).map((e) => Math.round(e.time * 100) / 100);
    expect(clicks.slice(0, 4)).toEqual([10.08, 10.58, 11.08, 11.58]);
    expect(ons(scheduled)[0]).toEqual([60, 12.08]);
  });

  it("stops: silence everything and report it", () => {
    const { player, immediate } = setup();
    const stopped = vi.fn();
    player.onStop = stopped;
    player.play(0);
    player.stop();
    expect(immediate.at(-1)).toEqual({ kind: "panic" });
    expect(player.position()).toBeNull();
    expect(stopped).toHaveBeenCalled();
  });

  it("stops by itself a bar after the end of the song", () => {
    const { player, advance } = setup();
    player.play(0);
    advance(5);
    expect(player.playing).toBe(false);
  });

  it("tells live notes where they fall in the song", () => {
    const { player, advance } = setup();
    const live: [string, number, number | null][] = [];
    player.onLive = (kind, n) => live.push([kind, n.pitch, n.tick]);
    player.liveOn(67, 90, 0);
    player.play(0);
    advance(0.58);
    player.liveOn(69, 90, 0);
    expect(live[0]).toEqual(["on", 67, null]);
    expect(live[1]![2]).toBeGreaterThan(900);
    expect(live[1]![2]).toBeLessThan(1100);
  });

  it("tells the plugins where the song is: playing, every quarter note at its time and tempo, and stopped (F2.2)", () => {
    const { doc, player, advance, transport } = setup();
    player.play(960);
    advance(1.2);
    const playing = transport.filter((p) => p.playing);
    // From beat 2 (where it started), then beats 3 and 4, half a second apart at 120 BPM.
    expect(playing.slice(0, 3).map((p) => p.ppq)).toEqual([1, 2, 3]);
    expect(Math.round((playing[1]!.time - playing[0]!.time) * 1000)).toBe(500);
    expect(playing[0]!.bpm).toBe(120);
    expect(playing[0]).toMatchObject({ num: 4, den: 4, bar: 0 });
    player.stop();
    expect(transport.at(-1)).toMatchObject({ playing: false });
  });

  it("starts again where the loop goes back (F2.2)", () => {
    const { doc, player, advance, transport } = setup();
    doc.setContext({ loop: { start: 0, end: 1920 } });
    player.play(0);
    advance(1.6);
    // 0, 1, then back to 0 at the loop.
    expect(transport.filter((p) => p.playing).slice(0, 3).map((p) => p.ppq)).toEqual([0, 1, 0]);
  });

  it("gives the song's tempo to the plugins while stopped too (F2.2)", () => {
    const { doc, player, transport } = setup();
    doc.transact({ actor: USER, label: "tempo" }, (tx) => setTempoChanges(tx, []));
    player.setup();
    expect(transport.at(-1)).toMatchObject({ playing: false, bpm: 120, ppq: 0 });
  });
});

// P1 (12/12/2026, docs/audio-engine.md, 11): the engine plays its part on its own clock.
function withSequencer(options: { latency?: number; shift?: number; available?: boolean } = {}) {
  const base = setup();
  const calls: Array<{ kind: "play"; m: EnginePlay } | { kind: "update"; plan: EnginePlan } | { kind: "stop" }> = [];
  const state = { available: options.available ?? true };
  const seq: EngineSequencer = {
    where: (strip) => (strip === 0 ? "plugin" : strip === 15 ? "sounds" : null),
    play: (m) => calls.push({ kind: "play", m }),
    update: (plan) => calls.push({ kind: "update", plan }),
    stop: () => calls.push({ kind: "stop" }),
    shift: () => options.shift ?? 0,
    latency: () => options.latency ?? 0.05,
  };
  (base.engine as unknown as { sequencer: () => EngineSequencer | null }).sequencer = () => (state.available ? seq : null);
  const plays = () => calls.filter((c): c is { kind: "play"; m: EnginePlay } => c.kind === "play").map((c) => c.m);
  const updates = () => calls.filter((c): c is { kind: "update"; plan: EnginePlan } => c.kind === "update").map((c) => c.plan);
  return { ...base, calls, plays, updates, state };
}

describe("Player with the engine's sequencer (P1)", () => {
  it("gives the engine the whole song once, in its seconds, to start with the window", () => {
    const { player, plays, advance } = withSequencer({ shift: 0.02 });
    player.play(960);
    advance(0.5);
    expect(plays()).toHaveLength(1);
    const m = plays()[0]!;
    expect(m.from).toBe(0.5);
    // The window starts in 0.08 s; the engine is heard 0.02 s after it starts, so it starts 0.02 s later.
    expect(m.startDelay).toBeCloseTo(0.1);
    // Every note of the song from its start (the engine starts where it is told), and the plugins' transport.
    expect(m.events.filter((e) => e.data[0] === 0x90).map((e) => [e.data[1], e.t])).toEqual([
      [60, 0],
      [62, 0.5],
      [64, 2],
    ]);
    expect(m.transport.find((p) => p.t === 0.5)).toMatchObject({ ppq: 1, playing: true });
    expect(player.planned).toBe(true);
  });

  it("draws the cursor where the engine says the song is heard, and ignores another playback's reports", () => {
    const { player, plays, advance } = withSequencer({ latency: 0.05 });
    player.play(0);
    advance(0.1);
    const id = plays()[0]!.id;
    player.enginePlayhead({ id, t: 1.05, ended: false, epoch: Date.now() });
    // 1.05 s in the engine, heard 0.05 s later: 1 s, two quarter notes.
    expect(player.position()).toBeCloseTo(1920, 0);
    advance(0.1);
    // Between reports it moves on with the clock.
    expect(player.position()).toBeCloseTo(1920 + 192, -1);
    player.enginePlayhead({ id: id - 1, t: 0.2, ended: false, epoch: Date.now() });
    expect(player.position()!).toBeGreaterThan(2000);
  });

  it("follows the loop: just gone back in the engine, still heard before its end", () => {
    const { doc, player, plays, advance } = withSequencer({ latency: 0.05 });
    doc.setContext({ loop: { start: 960, end: 1920 } });
    player.play(960);
    advance(0.1);
    const id = plays()[0]!.id;
    expect(plays()[0]!.loop).toEqual({ start: 0.5, end: 1 });
    player.enginePlayhead({ id, t: 0.98, ended: false, epoch: Date.now() });
    player.enginePlayhead({ id, t: 0.52, ended: false, epoch: Date.now() });
    // 0.52 − 0.05 is before the loop's start: heard, it is 0.03 s before its end.
    expect(player.position()).toBeCloseTo(1920 - 58, -1);
  });

  it("sends the song again when it changes, not when the selection or the cursor move", () => {
    const { doc, player, updates, advance } = withSequencer();
    player.play(0);
    advance(0.2);
    doc.setContext({ selection: [Object.keys(doc.song.notes)[0]!] });
    advance(0.2);
    expect(updates()).toHaveLength(0);
    doc.transact({ actor: USER, label: "n" }, (tx) => addNotes(tx, "t1", [{ pitch: 72, start: 1920, duration: 480, velocity: 90 }]));
    advance(0.2);
    expect(updates()).toHaveLength(1);
    expect(updates()[0]!.events.some((e) => e.data[1] === 72)).toBe(true);
    // A drag is many edits: at most one plan every 60 ms.
    for (let i = 0; i < 10; i++) {
      doc.transact({ actor: USER, label: "n" }, (tx) => addNotes(tx, "t1", [{ pitch: 40 + i, start: 2880, duration: 480, velocity: 90 }]));
      advance(0.025);
    }
    expect(updates().length).toBeLessThanOrEqual(6);
    expect(player.planReport?.updates).toBe(updates().length);
  });

  it("counts in through the engine, and says it is counting in from what the engine says", () => {
    const { player, plays, advance } = withSequencer({ latency: 0 });
    player.play(0, { countIn: 1, metronome: true });
    advance(0.05);
    const m = plays()[0]!;
    // One bar at 120: 2 s of count-in before the song.
    expect(m.startDelay).toBeCloseTo(2.08);
    expect(m.start.filter((e) => e.data[0] === 0x9f).map((e) => [e.t, e.data[1]])).toEqual([
      [-2, 84],
      [-1.5, 77],
      [-1, 77],
      [-0.5, 77],
    ]);
    player.enginePlayhead({ id: m.id, t: -1.2, ended: false, epoch: Date.now() });
    expect(player.countingIn()).toBe(true);
    expect(player.countInBeatsLeft()).toBe(3);
    player.enginePlayhead({ id: m.id, t: 0.3, ended: false, epoch: Date.now() });
    expect(player.countingIn()).toBe(false);
  });

  it("stops the engine before the window silences everything", () => {
    const { player, calls, immediate } = withSequencer();
    player.play(0);
    player.stop();
    expect(calls.at(-1)).toEqual({ kind: "stop" });
    expect(immediate).toContainEqual({ kind: "panic" });
    expect(player.planned).toBe(false);
  });

  it("an engine that appears while playing joins where the window's batches end", () => {
    const { player, plays, state, advance } = withSequencer({ available: false });
    player.play(0);
    advance(0.5);
    expect(plays()).toHaveLength(0);
    state.available = true;
    advance(0.025);
    expect(plays()).toHaveLength(1);
    const m = plays()[0]!;
    // The window had sent up to 0.2 s ahead: the engine takes over there, with no count-in of its own.
    expect(m.from).toBeGreaterThan(0.5);
    expect(m.startDelay).toBeGreaterThan(0.1);
    expect(m.start.some((e) => e.data[0] === 0x9f)).toBe(false);
  });

  it("after the last note, plays on until the engine says the reverbs have rung out (14/12/2026)", () => {
    const { player, plays, advance } = withSequencer({ latency: 0 });
    player.play(0);
    advance(0.05);
    const id = plays()[0]!.id;
    // The last note ends before 3 s at 120; a bar later is before 5 s: at 7 s it is past it, still ringing.
    const end = 6;
    player.enginePlayhead({ id, t: end + 1, ended: true, quiet: 0, epoch: Date.now() });
    advance(0.05);
    expect(player.playing).toBe(true);
    player.enginePlayhead({ id, t: end + 2, ended: true, quiet: 0.6, epoch: Date.now() });
    advance(0.05);
    expect(player.playing).toBe(false);
    // Never longer than 15 s past the end, even if something keeps sounding.
    player.play(0);
    advance(0.05);
    player.enginePlayhead({ id: plays().at(-1)!.id, t: end + 16, ended: true, quiet: 0, epoch: Date.now() });
    advance(0.05);
    expect(player.playing).toBe(false);
  });
});
