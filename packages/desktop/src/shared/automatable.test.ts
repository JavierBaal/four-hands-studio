import { SongDocument, USER, addBus, addInsert, addTrack, OWN_KINDS, paramDefs, setAutomation, setSend, starterSong, updateTrack } from "@fourhands/core";
import { describe, expect, it } from "vitest";
import { type PluginParam, automatableGroups, automatedPlugins, matchesParam, pluginParams } from "./automatable.js";
import { translator } from "./i18n.js";
import { paramLabel } from "./param-labels.js";

const PLUGIN = { id: "VST3-x", name: "Sala Grande" };
const published = (index: number, name: string, extra: Partial<PluginParam> = {}): PluginParam => ({ index, name, text: "0.5", label: "", value: 0.5, ...extra });

function doc() {
  const d = new SongDocument(starterSong());
  d.transact({ actor: USER, label: "x" }, (tx) => {
    addTrack(tx, { name: "Pad", program: 88 }); // t2
    updateTrack(tx, "t2", { output: "plugin", plugin: { id: "VST3-s", name: "Sinte" } });
    addBus(tx, { name: "Hall" }); // b1
    setSend(tx, "t2", "b1", { level: 0.5 });
    addInsert(tx, "t2", { kind: "compressor" }); // x1
    addInsert(tx, "t2", { kind: "plugin", plugin: PLUGIN }); // x2
    addInsert(tx, "master", { kind: "plugin", plugin: PLUGIN }); // x3
  });
  return d;
}

describe("what can be automated by hand (docs/design.md, Automating by hand)", () => {
  it("a track offers its channel, its effects and its instrument, and nothing of another's", () => {
    const groups = automatableGroups(doc().song, "t2", "es", translator("es"));
    expect(groups.map((g) => g.name)).toEqual(["Canal", "Compresor", "Sala Grande", "Sinte"]);
    expect(groups[0]!.params.map((p) => p.key)).toEqual(["vol", "pan", "send:b1"]);
    expect(groups[1]!.params[0]).toMatchObject({ key: "fx:x1:threshold", name: "Umbral", also: "Threshold" });
    expect(groups[2]).toMatchObject({ plugin: { insert: "x2" }, params: [] });
    expect(groups[3]).toMatchObject({ id: "inst", plugin: { track: "t2" } });
  });

  it("the Master has no balance, and a built-in sound has no instrument parameters", () => {
    const { song } = doc();
    expect(automatableGroups(song, "master", "es", translator("es"))[0]!.params.map((p) => p.key)).toEqual(["vol"]);
    expect(automatableGroups(song, "t1", "es", translator("es")).map((g) => g.id)).toEqual(["mix"]);
    expect(automatableGroups(song, "b1", "es", translator("es"))[0]!.params.map((p) => p.key)).toEqual(["vol", "pan"]);
  });

  it("a plugin's parameters keep their index, without the ones that only hear MIDI or have no name", () => {
    const list = pluginParams({ insert: "x2" }, [published(0, "Mix", { text: "51", label: "%" }), published(1, "MIDI CC 0|1"), published(2, " "), published(3, "Decay", { text: "4.2 s", label: "s" })]);
    expect(list).toEqual([
      { key: "fx:x2:#0", name: "Mix", text: "51 %", value: 0.5 },
      { key: "fx:x2:#3", name: "Decay", text: "4.2 s", value: 0.5 },
    ]);
    expect(pluginParams({ track: "t2" }, [published(7, "Cutoff")])[0]!.key).toBe("inst:#7");
  });

  it("the search takes words in any order, without accents, in either language", () => {
    expect(matchesParam("cut filt", "Sinte", { name: "Filter 1 Cutoff" })).toBe(true);
    expect(matchesParam("relajacion", "Compresor", { name: "Relajación", also: "Release" })).toBe(true);
    expect(matchesParam("release", "Compresor", { name: "Relajación", also: "Release" })).toBe(true);
    expect(matchesParam("cutoff 2", "Sinte", { name: "Filter 1 Cutoff" })).toBe(false);
  });

  it("every parameter of Four Hands' own effects has a Spanish name, or one that is the same", () => {
    const left = OWN_KINDS.flatMap((kind) => paramDefs(kind).filter((d) => paramLabel(d, "es") === d.name).map((d) => `${kind}.${d.id}=${d.name}`));
    expect(left).toEqual(["compressor.ratio=Ratio", "delay.pingPong=Ping-pong"]);
  });

  it("the strips are told which plugin parameters have a lane, and only those", () => {
    const d = doc();
    const at = [{ tick: 0, value: 0.5 }];
    d.transact({ actor: USER, label: "x" }, (tx) => {
      setAutomation(tx, "t2", "vol", at);
      setAutomation(tx, "t2", "fx:x2:#4", at, "Mix");
      setAutomation(tx, "t2", "inst:#9", at, "Cutoff");
      setAutomation(tx, "master", "fx:x3:#1", at, "Decay");
    });
    expect(automatedPlugins(d.song, (id) => (id === "t2" ? 5 : 0))).toEqual([
      { who: "x2", indexes: [4] },
      { who: "#5", indexes: [9] },
      { who: "x3", indexes: [1] },
    ]);
  });
});
