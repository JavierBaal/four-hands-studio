import { SongDocument, USER, addBus, addInsert, addNotes, addTrack, setAutomation, setSend, starterSong, updateTrack, writeAutomation } from "@fourhands/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { exportMessages, exportRange } from "../audio/export-plan.js";
import { Player } from "../audio/player.js";
import type { Engine } from "../audio/engine.js";
import type { AutomationAt } from "../audio/router.js";
import type { SynthEvent } from "./messages.js";
import { automationLanes, pointsBetween } from "./automation.js";

// starterSong: 120 BPM, 4/4; a bar is 3840 ticks (2 s).
const BAR = 3840;

function doc() {
  const d = new SongDocument(starterSong());
  d.transact({ actor: USER, label: "x" }, (tx) => {
    addTrack(tx, { name: "Cuerdas", program: 48 }); // t2
    addNotes(tx, "t1", [{ pitch: 60, start: 0, duration: 4 * BAR, velocity: 80 }]);
    const reverb = addBus(tx, { name: "Reverb" }); // b1
    setSend(tx, "t2", reverb, { level: 0.5 });
    const eq = addInsert(tx, "master", { kind: "eq" }); // x1
    updateTrack(tx, "t1", { volume: 1 });
    writeAutomation(tx, "t1", "vol", BAR, 3 * BAR, [-24, 0], 0);
    writeAutomation(tx, "t2", "send:b1", 2 * BAR, 3 * BAR, [-6], -6);
    writeAutomation(tx, "t2", "pan", 0, BAR, [-1, 1], 0);
    writeAutomation(tx, "master", `fx:${eq}:highGain`, 0, BAR, [-6], 0);
    writeAutomation(tx, "b1", "vol", 0, BAR, [-12], 0);
  });
  return d;
}

const resolvers = { stripOf: (id: string) => (id === "t1" ? 0 : id === "t2" ? 1 : null), busIndex: (id: string) => (id === "b1" ? 0 : -1) };

describe("automation to the engine (F2.4, docs/audio-engine.md, 10.4)", () => {
  it("each lane has its engine target, its units and its value without automation", () => {
    const lanes = automationLanes(doc().song, resolvers);
    const by = (key: string) => lanes.find((l) => l.key === key)!;
    expect(by("vol")).toMatchObject({ owner: "t1", target: { kind: "gain", strip: 0 }, db: true, base: 0 });
    expect(by("send:b1")).toMatchObject({ target: { kind: "send", strip: 1, to: 0 }, db: true });
    expect(by("send:b1").base).toBeCloseTo(-6.02, 1);
    expect(by("pan")).toMatchObject({ target: { kind: "pan", strip: 1 }, db: false });
    expect(by("fx:x1:highGain")).toMatchObject({ owner: "master", target: { kind: "param", id: "x1", name: "highGain" }, base: 0 });
    expect(lanes.find((l) => l.owner === "b1")).toMatchObject({ target: { kind: "busGain", bus: 0 } });
  });

  it("a track sent out by MIDI has no lanes in the engine", () => {
    const lanes = automationLanes(doc().song, { ...resolvers, stripOf: (id) => (id === "t1" ? null : 1) });
    expect(lanes.some((l) => l.owner === "t1")).toBe(false);
  });

  it("a window gets the value at both ends and the points between", () => {
    const lane = automationLanes(doc().song, resolvers).find((l) => l.key === "vol")!;
    const pts = pointsBetween(lane, 2 * BAR, 2 * BAR + 960);
    expect(pts[0]!.value).toBeCloseTo(-12, 1);
    expect(pts.at(-1)!.tick).toBe(2 * BAR + 960);
  });

  it("an export carries every point of the range, timed from its start", () => {
    const d = doc();
    const plan = exportMessages(d.song, exportRange(d.song, "song")!, {
      stripOf: (t) => t.channel,
      soundFor: () => null,
      plugin: new Set(),
      external: new Set(),
      automation: resolvers,
    });
    const vol = plan.automation!.find((l) => l.target.kind === "gain")!;
    expect(vol).toMatchObject({ db: true, reset: true });
    // Bar 2 starts at 2 s; the fade goes from -24 dB there to 0 dB at bar 4 (6 s).
    expect(vol.points!.find((p) => p.value === -24)!.delay).toBeCloseTo(2, 3);
    expect(vol.points!.at(-1)!.value).toBe(0);
  });

});

describe("the player sends the automation with the notes", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  function setup() {
    const d = doc();
    const sent: AutomationAt[][] = [];
    const immediate: SynthEvent[] = [];
    const engine = {
      ctx: { currentTime: 10 },
      now: (ev: SynthEvent) => immediate.push(ev),
      sched: () => {},
      panic: () => {},
      transport: () => {},
      automation: (lanes: AutomationAt[]) => sent.push(lanes),
    };
    const player = new Player(() => d.song, engine as unknown as Engine);
    player.automationResolvers = () => resolvers;
    const advance = (seconds: number) => {
      for (let t = 0; t < seconds; t += 0.025) {
        engine.ctx.currentTime += 0.025;
        vi.advanceTimersByTime(25);
      }
    };
    return { d, player, sent, immediate, advance };
  }

  it("starts every lane afresh, then sends points window by window", () => {
    const { player, sent, advance } = setup();
    player.play(2 * BAR);
    // The first message is the setup's (stopped, at the cursor); then the first window.
    const first = sent.at(-1)!;
    expect(first.every((l) => l.reset)).toBe(true);
    const fade = first.find((l) => l.target.kind === "gain")!;
    expect(fade.points![0]!.value).toBeCloseTo(-12, 1);
    advance(0.5);
    expect(sent.length).toBeGreaterThan(1);
    expect(sent.at(-1)!.some((l) => l.reset)).toBe(false);
    player.stop();
  });

  it("stopped, a lane that went is cleared and the others sit at the cursor", () => {
    const { d, player, sent } = setup();
    player.setup();
    expect(sent.at(-1)!.length).toBe(5);
    d.transact({ actor: USER, label: "x" }, (tx) => setAutomation(tx, "b1", "vol", []));
    player.syncAutomation();
    expect(sent.at(-1)!.filter((l) => l.clear).map((l) => l.target)).toEqual([{ kind: "busGain", bus: 0 }]);
  });

  it("the synth's pan stays in the centre when the strip automates it", () => {
    const { player, immediate } = setup();
    player.setup();
    const pans = immediate.filter((e): e is Extract<SynthEvent, { kind: "cc" }> => e.kind === "cc" && e.cc === 10);
    expect(pans.find((e) => e.ch === 1)?.value).toBe(64);
  });
});
