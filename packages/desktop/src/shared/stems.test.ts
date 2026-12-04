import { describe, expect, it } from "vitest";
import { SongDocument, USER, addBus, addInsert, addTrack, setOutput, setSend, starterSong, updateBus, updateTrack, type Song } from "@fourhands/core";
import { checkSum, groupsChoice, resolveStems, stemChoices, stemFileName, stemPlan, stemsFolderName, sumChoice, tracksChoice, type StemKey } from "./stems.js";

/**
 * Piano (t1) straight to the Master with a send to Reverb (b1); Violines (t2) and Violas (t3) into
 * Cuerdas (b2), which goes to the Master; Fuera (t4) plays in another program by MIDI.
 */
function song(): Song {
  const doc = new SongDocument(starterSong("Stems"), { now: () => 0 });
  doc.transact({ actor: USER, label: "setup" }, (tx) => {
    addTrack(tx, { name: "Violines" }); // t2
    addTrack(tx, { name: "Violas" }); // t3
    addTrack(tx, { name: "Fuera" }); // t4
    updateTrack(tx, "t4", { output: "external" });
    const reverb = addBus(tx, { name: "Reverb" }); // b1
    const strings = addBus(tx, { name: "Cuerdas" }); // b2
    setOutput(tx, "t2", strings);
    setOutput(tx, "t3", strings);
    setSend(tx, "t1", reverb, { level: 0.4 });
    setSend(tx, "t2", reverb, { level: 0.3 });
  });
  return doc.song;
}
const keys = (...k: StemKey[]) => new Set<StemKey>(k);

describe("stems (F2.4, second part)", () => {
  it("lists the tracks and buses with where they go, without the MIDI-out tracks", () => {
    const { tracks, buses } = stemChoices(song());
    expect(tracks.map((c) => [c.name, c.to])).toEqual([
      ["Piano", null],
      ["Violines", "Cuerdas"],
      ["Violas", "Cuerdas"],
    ]);
    expect(buses.map((c) => [c.key, c.name, c.to])).toEqual([
      ["b:b1", "Reverb", null],
      ["b:b2", "Cuerdas", null],
    ]);
  });

  it("the shortcut picks what reaches the Master, and that adds up to the mix", () => {
    const s = song();
    const picked = sumChoice(s);
    expect(picked).toEqual(["t:t1", "b:b1", "b:b2"]);
    expect(checkSum(s, new Set(picked))).toEqual({ sums: true });
  });

  it("every track and the effects bus add up too, while the group bus leaves the sound as it is", () => {
    const s = song();
    expect(checkSum(s, keys("t:t1", "t:t2", "t:t3", "b:b1"))).toEqual({ sums: true });
    // An effect on Cuerdas changes the violins' sound after their stem: no longer exact.
    const doc = new SongDocument(s, { now: () => 0 });
    doc.transact({ actor: USER, label: "fader" }, (tx) => updateBus(tx, "b2", { volume: 0.5 }));
    expect(checkSum(doc.song, keys("t:t1", "t:t2", "t:t3", "b:b1"))).toEqual({ sums: false, reason: "changed", name: "Violines", bus: "Cuerdas", busId: "b2", group: false });
  });

  it("says what sounds twice and what is missing", () => {
    const s = song();
    expect(checkSum(s, keys("t:t1", "t:t2", "b:b1", "b:b2"))).toEqual({ sums: false, reason: "twice", inner: "Violines", outer: "Cuerdas" });
    expect(checkSum(s, keys("t:t1", "b:b2"))).toEqual({ sums: false, reason: "missing", name: "Reverb" });
    expect(checkSum(s, keys())).toEqual({ sums: false, reason: "empty" });
  });

  it("what does not sound does not have to be there", () => {
    const doc = new SongDocument(song(), { now: () => 0 });
    doc.transact({ actor: USER, label: "mute" }, (tx) => updateTrack(tx, "t1", { mute: true }));
    expect(stemChoices(doc.song).tracks[0]!.silent).toBe(true);
    // Piano is muted, and nothing else sends to Reverb but Violines, which is inside Cuerdas's stem.
    expect(checkSum(doc.song, keys("b:b1", "b:b2"))).toEqual({ sums: true });
  });

  it("by tracks: every track and the buses that make sound from sends", () => {
    expect(tracksChoice(song())).toEqual(["t:t1", "t:t2", "t:t3", "b:b1"]);
  });

  it("by groups: without a mix bus, what reaches the Master", () => {
    const s = song();
    expect(groupsChoice(s)).toEqual(sumChoice(s));
  });

  it("by groups: with a mix bus, what goes into it (as the demo is mixed); its compressor is said", () => {
    const doc = new SongDocument(song(), { now: () => 0 });
    doc.transact({ actor: USER, label: "mix bus" }, (tx) => {
      const mix = addBus(tx, { name: "Mix bus" }); // b3
      for (const id of ["t1", "b1", "b2"]) setOutput(tx, id, mix);
      addInsert(tx, mix, { kind: "compressor" });
    });
    const s = doc.song;
    expect(sumChoice(s)).toEqual(["b:b3"]);
    expect(groupsChoice(s)).toEqual(["t:t1", "b:b1", "b:b2"]);
    expect(checkSum(s, new Set(groupsChoice(s)))).toEqual({ sums: false, reason: "changed", name: "Piano", bus: "Mix bus", busId: "b3", group: false });
  });

  it("tells the engine each stem in the console's order, and the built-in sounds' reverb last", () => {
    const s = song();
    const plan = stemPlan(s, ["b:b2", "t:t1", "b:b1"], (t) => ({ t1: 0, t2: 1, t3: 2 })[t.id]!, (id) => ({ b1: 0, b2: 1 })[id]!, "Reverb de serie");
    expect(plan).toEqual([
      { name: "Piano", kind: "track", index: 0 },
      { name: "Reverb", kind: "bus", index: 0 },
      { name: "Cuerdas", kind: "bus", index: 1 },
      { name: "Reverb de serie", kind: "builtIn", index: 0 },
    ]);
    // Every track through a plugin: no built-in stem.
    const doc = new SongDocument(s, { now: () => 0 });
    doc.transact({ actor: USER, label: "plugins" }, (tx) => {
      for (const id of ["t1", "t2", "t3"]) updateTrack(tx, id, { output: "external" });
    });
    expect(stemPlan(doc.song, ["b:b1"], () => 0, () => 0, "x").map((x) => x.kind)).toEqual(["bus"]);
  });

  it("reads what the AI asks for: a shortcut or names", () => {
    const s = song();
    expect(resolveStems(s, "groups")).toEqual({ keys: groupsChoice(s) });
    expect(resolveStems(s, "tracks")).toEqual({ keys: tracksChoice(s) });
    expect(resolveStems(s, ["cuerdas", "PIANO"])).toEqual({ keys: ["b:b2", "t:t1"] });
    expect(resolveStems(s, ["Cuerdas", "Trompas"])).toEqual({ unknown: ["Trompas"] });
  });

  it("names files as the console shows them", () => {
    expect(stemsFolderName("Invasion")).toBe("Invasion - stems");
    expect(stemFileName(3, "Cuerdas")).toBe("03 Cuerdas.wav");
    expect(stemFileName(12, 'Voz: "lead"/doble')).toBe("12 Voz lead doble.wav");
    expect(stemFileName(1, "  ")).toBe("01 Stem.wav");
  });
});
