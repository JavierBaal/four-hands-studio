import { describe, expect, it } from "vitest";
import { laneValueAt, lanesOf, setAutomation, shiftAutomation, writeAutomation } from "./automation.js";
import { addBus, removeBus, removeSend, setSend, withDefaultBuses } from "./buses.js";
import { addTrack, updateTrack } from "./commands.js";
import { runCommands } from "./command-data.js";
import { SongDocument } from "./document.js";
import { addInsert, moveInsert, removeInsert } from "./effects.js";
import { parseSongFile, serializeSong } from "./file.js";
import { PPQ } from "./time.js";
import { USER, ai, emptySong } from "./model.js";

const CLAUDE = ai("claude-ai");
const BAR = 4 * PPQ;
/** Start of bar n (1-based), in 4/4. */
const bar = (n: number) => (n - 1) * BAR;

function doc() {
  const d = new SongDocument(withDefaultBuses(emptySong("Automatización")), { now: () => 0 });
  d.transact({ actor: USER, label: "pistas" }, (tx) => {
    addTrack(tx, { name: "Cuerdas" });
    addTrack(tx, { name: "Chelo" });
  });
  return d;
}

describe("mix automation (F2.4, ESTUDIO_AUTOMATIZACION.md)", () => {
  it("between points, a straight line; before the first and after the last, they hold", () => {
    const points = [
      { tick: 100, value: -24 },
      { tick: 300, value: 0 },
    ];
    expect(laneValueAt(points, 0, -6)).toBe(-24);
    expect(laneValueAt(points, 200, -6)).toBe(-12);
    expect(laneValueAt(points, 1000, -6)).toBe(0);
    expect(laneValueAt([], 50, -6)).toBe(-6);
  });

  it("writes a span without touching the rest: a new lane keeps the fader outside it", () => {
    const d = doc();
    d.transact({ actor: CLAUDE, label: "crece" }, (tx) => writeAutomation(tx, "t1", "vol", bar(17), bar(25), [-12, -4], -3));
    const lane = d.song.tracks.t1!.automation!.vol!.points;
    expect(laneValueAt(lane, bar(5), 0)).toBe(-3);
    expect(laneValueAt(lane, bar(17), 0)).toBe(-12);
    expect(laneValueAt(lane, bar(25) - 1, 0)).toBe(-4);
    // Where the span ends, back to what was there.
    expect(laneValueAt(lane, bar(25), 0)).toBe(-3);
    expect(laneValueAt(lane, bar(40), 0)).toBe(-3);
    // One undo step takes it all away.
    d.undo(USER);
    expect(d.song.tracks.t1!.automation).toBeUndefined();
  });

  it("a second span keeps the first: each line edits only its bars", () => {
    const d = doc();
    d.transact({ actor: CLAUDE, label: "a" }, (tx) => {
      writeAutomation(tx, "t1", "vol", bar(17), bar(25), [-12, -4], -3);
      writeAutomation(tx, "t1", "vol", bar(25), bar(33), [-4], -3);
    });
    const lane = d.song.tracks.t1!.automation!.vol!.points;
    expect(laneValueAt(lane, bar(17) + BAR * 4, 0)).toBeCloseTo(-12 + (8 * (4 * BAR)) / (8 * BAR - 1), 3);
    expect(laneValueAt(lane, bar(28), 0)).toBe(-4);
    expect(laneValueAt(lane, bar(33), 0)).toBe(-3);
    // Clearing a span drops the points inside it.
    d.transact({ actor: CLAUDE, label: "b" }, (tx) => writeAutomation(tx, "t1", "vol", bar(25), bar(33), [], -3));
    expect(d.song.tracks.t1!.automation!.vol!.points.some((p) => p.tick >= bar(25) && p.tick < bar(33))).toBe(false);
  });

  it("values stay in range, and checks that the parameter exists there", () => {
    const d = doc();
    d.transact({ actor: USER, label: "x" }, (tx) => setAutomation(tx, "t1", "pan", [{ tick: 0, value: -3 }]));
    expect(d.song.tracks.t1!.automation!.pan!.points[0]!.value).toBe(-1);
    expect(() => d.transact({ actor: USER, label: "x" }, (tx) => setAutomation(tx, "master", "pan", [{ tick: 0, value: 0 }]))).toThrow(/balance/);
    expect(() => d.transact({ actor: USER, label: "x" }, (tx) => setAutomation(tx, "t1", "send:b1", [{ tick: 0, value: -6 }]))).toThrow(/send/);
    expect(() => d.transact({ actor: USER, label: "x" }, (tx) => setAutomation(tx, "t1", "volume", [{ tick: 0, value: 0 }]))).toThrow(/Unknown/);
    expect(() => d.transact({ actor: USER, label: "x" }, (tx) => setAutomation(tx, "t1", "inst:#3", [{ tick: 0, value: 0.5 }]))).toThrow(/plugin/);
  });

  it("an effect's lanes go with it: deleted, moved to another channel, and back with undo", () => {
    const d = doc();
    let eq = "";
    d.transact({ actor: USER, label: "eq" }, (tx) => {
      eq = addInsert(tx, "t1", { kind: "eq" });
      writeAutomation(tx, "t1", `fx:${eq}:highCutFreq`, bar(1), bar(9), [2000, 18000], 18000);
    });
    expect(Object.keys(lanesOf(d.song, "t1"))).toEqual([`fx:${eq}:highCutFreq`]);
    d.transact({ actor: USER, label: "mover" }, (tx) => moveInsert(tx, eq, 0, "b1"));
    expect(lanesOf(d.song, "t1")).toEqual({});
    expect(Object.keys(lanesOf(d.song, "b1"))).toEqual([`fx:${eq}:highCutFreq`]);
    d.transact({ actor: USER, label: "quitar" }, (tx) => removeInsert(tx, eq));
    expect(d.song.buses!.b1!.automation).toBeUndefined();
    d.undo(USER);
    d.undo(USER);
    expect(Object.keys(lanesOf(d.song, "t1"))).toEqual([`fx:${eq}:highCutFreq`]);
  });

  it("a send's lane goes with the send, and with its bus", () => {
    const d = doc();
    let delay = "";
    d.transact({ actor: USER, label: "envíos" }, (tx) => {
      delay = addBus(tx, { name: "Delay" });
      setSend(tx, "t1", "b1", { level: 0.5 });
      setSend(tx, "t1", delay, { level: 0.5 });
      writeAutomation(tx, "t1", "send:b1", bar(25), bar(33), [-18, -9], -6);
      writeAutomation(tx, "t1", `send:${delay}`, bar(25), bar(33), [-12], -6);
    });
    d.transact({ actor: USER, label: "x" }, (tx) => removeSend(tx, "t1", "b1"));
    expect(Object.keys(lanesOf(d.song, "t1"))).toEqual([`send:${delay}`]);
    d.transact({ actor: USER, label: "x" }, (tx) => removeBus(tx, delay));
    expect(d.song.tracks.t1!.automation).toBeUndefined();
  });

  it("another instrument drops the old one's parameter lanes", () => {
    const d = doc();
    d.transact({ actor: USER, label: "x" }, (tx) => {
      updateTrack(tx, "t1", { output: "plugin", plugin: { id: "vst3|Vital", name: "Vital" } });
      setAutomation(tx, "t1", "inst:#12", [{ tick: 0, value: 0.2 }], "Filter 1 Cutoff");
      setAutomation(tx, "t1", "vol", [{ tick: 0, value: -6 }]);
    });
    expect(d.song.tracks.t1!.automation!["inst:#12"]!.name).toBe("Filter 1 Cutoff");
    d.transact({ actor: USER, label: "x" }, (tx) => updateTrack(tx, "t1", { plugin: { id: "vst3|Serum", name: "Serum" } }));
    expect(Object.keys(lanesOf(d.song, "t1"))).toEqual(["vol"]);
  });

  it("moving the fader shifts the whole curve (A6), stops at 0 dB; silence stays silence", () => {
    const d = doc();
    d.transact({ actor: USER, label: "x" }, (tx) =>
      setAutomation(tx, "t1", "vol", [
        { tick: 0, value: -100 },
        { tick: BAR, value: -10 },
        { tick: 2 * BAR, value: -1 },
      ]),
    );
    d.transact({ actor: USER, label: "x" }, (tx) => shiftAutomation(tx, "t1", "vol", -3));
    expect(d.song.tracks.t1!.automation!.vol!.points.map((p) => p.value)).toEqual([-100, -13, -4]);
    // It stops when the highest point reaches 0 dB: the shape is kept, never squashed.
    let applied = 0;
    d.transact({ actor: USER, label: "x" }, (tx) => (applied = shiftAutomation(tx, "t1", "vol", 10)));
    expect(applied).toBe(4);
    expect(d.song.tracks.t1!.automation!.vol!.points.map((p) => p.value)).toEqual([-100, -9, 0]);
  });

  it("goes through the commands as data and saves and opens in the .fourhands", () => {
    const d = doc();
    d.transact({ actor: CLAUDE, label: "x" }, (tx) =>
      runCommands(tx, [
        { type: "writeAutomation", owner: "master", key: "vol", from: bar(49), to: bar(53), values: [0, -6], base: 0 },
        { type: "writeAutomation", owner: "b1", key: "vol", from: 0, to: bar(9), values: [-6], base: 0 },
      ]),
    );
    const again = parseSongFile(serializeSong({ song: d.song, history: [], proposals: [] }));
    expect(again.song.masterAutomation).toEqual(d.song.masterAutomation);
    expect(again.song.buses!.b1!.automation).toEqual(d.song.buses!.b1!.automation);
  });
});
