import { USER, SongDocument, TRANSITIONS_PLUGIN, addNotes, addTrack, isKit, laneText, setAutomation, setKeyChanges, setTempoChanges, starterSong, tonicOf, updateTrack } from "@fourhands/core";
import { describe, expect, it } from "vitest";
import { exportMessages } from "../audio/export-plan.js";
import { type PlanRouting, playbackPlan, playbackStart } from "../audio/playback-plan.js";
import { noteEvents, setupEvents } from "../audio/schedule.js";
import { staticValue } from "./automation.js";
import { NO_SOUND_PREFS, buildCatalog, filterCatalog } from "./sound-catalog.js";
import { TRANSITION_KEYS, transitionControllers, transitionsKeyboard } from "./transitions.js";

const BAR = 3840;
/** starterSong: 120 BPM, 4/4. t2 plays the transitions: a riser over bars 2 to 5 and the impact it lands on. */
function song() {
  const doc = new SongDocument(starterSong());
  doc.transact({ actor: USER, label: "x" }, (tx) => {
    addTrack(tx, { name: "Transiciones", program: 0 });
    updateTrack(tx, "t2", { output: "plugin", plugin: { ...TRANSITIONS_PLUGIN } });
    addNotes(tx, "t2", [
      { pitch: 41, start: BAR, duration: 4 * BAR, velocity: 100 },
      { pitch: 36, start: 5 * BAR, duration: BAR, velocity: 110 },
    ]);
  });
  return doc;
}
const routing: PlanRouting = { stripOf: (t) => t.channel, where: (s) => (s === 1 ? "plugin" : null), metronomeStrip: 15, automation: null };

/** What the engine understands from the messages before each note-on (engine/src/Transitions.cpp). */
function heard(events: { data: number[] }[]) {
  const out: { pitch: number; length?: number; from?: number; tonic?: number; beat?: number }[] = [];
  let number = 0;
  let next: Record<string, number> = {};
  for (const { data } of events) {
    const [status, a, b] = data as [number, number, number];
    if (status >> 4 === 0xb && a >= 102 && a <= 106) {
      const unit = 2 ** (7 * (106 - a));
      number += (b - (Math.floor(number / unit) % 128)) * unit;
    } else if (status >> 4 === 0xb && a === 109) next[["length", "from", "tonic", "beat"][b]!] = number;
    else if (status >> 4 === 0x9) {
      out.push({ pitch: a, ...next });
      next = {};
    }
  }
  return out;
}

describe("transitions", () => {
  it("is a kit: thirteen keys in a row, each with its name, and not notes of the music", () => {
    expect(TRANSITION_KEYS.map((k) => k.pitch)).toEqual(Array.from({ length: 13 }, (_, i) => 36 + i));
    expect(transitionsKeyboard("es").keyswitches[1]).toEqual({ pitch: 37, name: "Imp ←" });
    const doc = song();
    expect(isKit(doc.song.tracks.t2)).toBe(true);
    expect(isKit(doc.song.tracks.t1)).toBe(false);
  });

  it("finds the tonic of any key", () => {
    expect(tonicOf({ fifths: 0, mode: "major" })).toBe(0);
    expect(tonicOf({ fifths: 1, mode: "minor" })).toBe(4); // E minor
    expect(tonicOf({ fifths: -3, mode: "minor" })).toBe(0); // C minor
    expect(tonicOf({ fifths: -1, mode: "major" })).toBe(5); // F
  });

  it("tells each note its length, its tempo and the tonic there, right before it", () => {
    const doc = song();
    doc.transact({ actor: USER, label: "x" }, (tx) => {
      setKeyChanges(tx, [{ tick: 5 * BAR, key: { fifths: 1, mode: "minor" } }]);
      setTempoChanges(tx, [{ tick: 3 * BAR, tempo: 1_000_000 }]);
    });
    const plan = playbackPlan(doc.song, routing, { loop: null, metronome: false, from: 0, horizon: 8 * BAR });
    // Bars 2 and 3 at 120 (4 s), 4 and 5 at 60 (8 s).
    expect(heard(plan.events)).toEqual([
      { pitch: 41, length: 12_000_000, beat: 500_000, tonic: 0 },
      { pitch: 36, length: 4_000_000, beat: 1_000_000, tonic: 4 },
    ]);
  });

  it("starts in the middle of a riser when playback or the loop does, and says how far in", () => {
    const doc = song();
    expect(heard(playbackStart(doc.song, routing, 3 * BAR, 0))).toEqual([{ pitch: 41, length: 8_000_000, from: 4_000_000, beat: 500_000, tonic: 0 }]);
    expect(heard(playbackStart(doc.song, routing, BAR, 0))).toEqual([]);
    const plan = playbackPlan(doc.song, routing, { loop: { start: 4 * BAR, end: 6 * BAR }, metronome: false, from: 4 * BAR, horizon: 6 * BAR });
    expect(heard(plan.wrap)).toEqual([{ pitch: 41, length: 8_000_000, from: 6_000_000, beat: 500_000, tonic: 0 }]);
    doc.transact({ actor: USER, label: "x" }, (tx) => updateTrack(tx, "t2", { mute: true }));
    expect(playbackStart(doc.song, routing, 3 * BAR, 0)).toEqual([]);
  });

  it("goes in an export that begins inside it, with its end", () => {
    const { midi } = exportMessages(song().song, { from: 4 * BAR, to: 6 * BAR }, { stripOf: (t) => t.channel, soundFor: () => null, plugin: new Set([1]), external: new Set() });
    expect(heard(midi.filter((m) => m.slot === 1)).map((n) => [n.pitch, n.from])).toEqual([
      [41, 6_000_000],
      [36, undefined],
    ]);
    expect(midi.filter((m) => m.slot === 1 && m.data[0]! >> 4 === 8).map((m) => [m.data[1], m.delay])).toEqual([
      [41, 2],
      [36, 4],
    ]);
  });

  it("lasts its whole note, also when the same one comes right after", () => {
    const doc = song();
    doc.transact({ actor: USER, label: "x" }, (tx) => addNotes(tx, "t2", [{ pitch: 47, start: 0, duration: 960, velocity: 90 }, { pitch: 47, start: 960, duration: 960, velocity: 90 }]));
    expect(noteEvents(doc.song, 0, 1920).filter((e) => e.ev.kind === "off").map((e) => e.tick)).toEqual([960, 1920]);
    // Told apart: the messages of each go together, right before its own note-on.
    const at = noteEvents(doc.song, 960, 961).map((e) => e.ev.kind);
    expect(at.indexOf("on")).toBe(at.filter((k) => k === "cc").length);
  });

  it("knows the tonic before anything plays, for the keys pressed by hand", () => {
    const ccs = setupEvents(song().song).filter((e) => e.kind === "cc" && e.strip === 1 && e.cc >= 102);
    expect(ccs).toHaveLength(6);
    expect(transitionControllers(song().song, { start: 0, duration: 960 }, 0)).toHaveLength(18);
  });

  it("moves its controls from as designed, and says them as it reads them", () => {
    const doc = song();
    expect(staticValue(doc.song, "t2", "inst:#0")).toBe(0.5);
    doc.transact({ actor: USER, label: "x" }, (tx) => {
      setAutomation(tx, "t2", "inst:#0", [{ tick: 0, value: 0.5 }, { tick: BAR, value: 0.8 }], "Brightness");
      setAutomation(tx, "t2", "inst:#4", [{ tick: 0, value: 0.625 }], "Tune");
    });
    expect(laneText(doc.song, "t2", "inst:#0")).toMatch(/1\.1 50 %.*2\.1 80 %/);
    expect(laneText(doc.song, "t2", "inst:#4", 0, Infinity, "es")).toMatch(/1\.1 \+3,0 st/);
  });

  it("is one of Four Hands' sounds, when there is an engine to play it", () => {
    const input = { lang: "es" as const, banks: [], plugins: [], prefs: NO_SOUND_PREFS, builtInLabel: "de serie" };
    expect(buildCatalog(input).some((i) => i.name === "Transiciones")).toBe(false);
    const item = filterCatalog(buildCatalog({ ...input, engine: true }), "fourHands", "transic", NO_SOUND_PREFS);
    expect(item.map((i) => [i.name, i.origin, i.target.kind])).toEqual([["Transiciones", "builtin", "plugin"]]);
  });
});
