import { describe, expect, it } from "vitest";
import { setAutomation } from "./automation.js";
import { addClips } from "./audio-clips.js";
import { addBus, setOutput, setSend } from "./buses.js";
import { cloneName, cloneTrack } from "./clone-track.js";
import { addNotes, addTrack, setCurve, setPedal, updateTrack } from "./commands.js";
import { SongDocument } from "./document.js";
import { addInsert, updateInsert } from "./effects.js";
import { parseSongFile, serializeSong } from "./file.js";
import { USER, ai, emptySong, notesOf } from "./model.js";
import { addPart, trackParts } from "./parts.js";
import { PPQ } from "./time.js";

const BAR = 4 * PPQ;
const kontakt = { id: "VST3-Kontakt 8-1", name: "Kontakt 8" };
const doc = () => new SongDocument(emptySong("Prueba"), { now: () => 1000 });

function setup() {
  const d = doc();
  d.transact({ actor: ai("claude-ai"), label: "pistas" }, (tx) => {
    addTrack(tx, { name: "Cuerdas" }); // t1
    addTrack(tx, { name: "Bajo" }); // t2
    addBus(tx, { name: "Sala" }); // b1
    addBus(tx, { name: "Grupo" }); // b2
    updateTrack(tx, "t1", { output: "plugin", plugin: kontakt, volume: 0.6, pan: -0.3, mute: true });
    setOutput(tx, "t1", "b2");
    setSend(tx, "t1", "b1", { level: 0.4, pre: true });
    addInsert(tx, "t1", { kind: "eq", params: {} }); // x1
    addInsert(tx, "t1", { kind: "plugin", plugin: { id: "VST3-Saturn", name: "Saturn 2" } }); // x2
    addInsert(tx, "t1", { kind: "compressor", params: { threshold: -30 } }); // x3
    updateInsert(tx, "x3", { sidechain: { from: "t2", by: "notes" } });
    addNotes(tx, "t1", [{ pitch: 60, start: BAR + 7, duration: PPQ, velocity: 71 }, { pitch: 64, start: 2 * BAR, duration: PPQ, velocity: 72 }]);
    setPedal(tx, "t1", [{ start: BAR, end: 2 * BAR }]);
    setCurve(tx, "t1", "expression", 0, BAR, [{ tick: 0, value: 90 }]);
    setAutomation(tx, "t1", "vol", [{ tick: 0, value: -6 }, { tick: BAR, value: 0 }]);
    setAutomation(tx, "t1", "fx:x3:threshold", [{ tick: 0, value: -20 }]);
  });
  return d;
}

describe("cloning a track", () => {
  it("right under it: the instrument, the effects with their settings, the mix and where it goes; empty", () => {
    const d = setup();
    const id = d.transact({ actor: USER, label: "duplicar" }, (tx) => cloneTrack(tx, "t1"));
    expect(d.song.trackOrder).toEqual(["t1", id, "t2"]);
    const [a, b] = [d.song.tracks.t1!, d.song.tracks[id]!];
    expect(b).toMatchObject({ name: "Cuerdas 2", output: "plugin", plugin: kontakt, volume: 0.6, pan: -0.3, bus: "b2", sends: [{ bus: "b1", level: 0.4, pre: true }], mute: false, solo: false, pedal: [] });
    expect(b.inserts!.map((x) => ({ ...x, id: "" }))).toEqual(a.inserts!.map((x) => ({ ...x, id: "" })));
    expect(new Set([...a.inserts!, ...b.inserts!].map((x) => x.id)).size).toBe(6);
    expect(b.channel).not.toBe(a.channel);
    expect(b.color).not.toBe(a.color);
    expect([b.curves, b.automation, notesOf(d.song, id).length, trackParts(d.song, id).length]).toEqual([undefined, undefined, 0, 0]);
    // Nothing shared: changing one leaves the other.
    d.transact({ actor: USER, label: "b" }, (tx) => updateInsert(tx, b.inserts![2]!.id, { params: { threshold: -10 } }));
    expect(d.song.tracks.t1!.inserts![2]!.params!.threshold).toBe(-30);
    d.undo(USER);
    d.undo(USER);
    expect(d.song.trackOrder).toEqual(["t1", "t2"]);
    d.redo(USER);
    expect(parseSongFile(serializeSong({ song: d.song, history: [], proposals: [] })).song.tracks[id]).toEqual(d.song.tracks[id]);
  });

  it("with its content: notes of who clones, parts, pedal, curves, and the automation on its own effects", () => {
    const d = setup();
    d.transact({ actor: USER, label: "parte vacía" }, (tx) => addPart(tx, { trackId: "t1", start: 8 * BAR, end: 9 * BAR, name: "Hueco" }));
    const id = d.transact({ actor: USER, label: "duplicar" }, (tx) => cloneTrack(tx, "t1", { content: true, name: "Violas" }));
    const b = d.song.tracks[id]!;
    expect(b.name).toBe("Violas");
    expect(notesOf(d.song, id).map((n) => [n.pitch, n.start, n.velocity, n.createdBy.by])).toEqual([[60, BAR + 7, 71, "user"], [64, 2 * BAR, 72, "user"]]);
    const shape = (t: string) => trackParts(d.song, t).map((p) => [p.name, p.start, p.end]);
    expect(shape(id)).toEqual(shape("t1"));
    expect(b.pedal).toEqual([{ start: BAR, end: 2 * BAR }]);
    expect(b.curves).toEqual(d.song.tracks.t1!.curves);
    expect(Object.keys(b.automation!).sort()).toEqual([`fx:${b.inserts![2]!.id}:threshold`, "vol"].sort());
    expect(b.inserts![2]!.sidechain).toEqual({ from: "t2", by: "notes" });
  });

  it("an audio track comes with its clips, whole; drums stay drums", () => {
    const d = doc();
    d.transact({ actor: USER, label: "a" }, (tx) => {
      addTrack(tx, { name: "Voz", kind: "audio", guide: true });
      addClips(tx, "t1", BAR, [{ file: "v.wav", name: "Voz.wav", length: 7 }]);
      addTrack(tx, { name: "Batería", percussion: true });
    });
    const [voice, drums] = d.transact({ actor: USER, label: "b" }, (tx) => [cloneTrack(tx, "t1", { content: true }), cloneTrack(tx, "t2")]);
    expect(trackParts(d.song, voice!).map((p) => [p.start, p.end, p.audio])).toEqual(trackParts(d.song, "t1").map((p) => [p.start, p.end, p.audio]));
    expect([d.song.tracks[voice!]!.kind, d.song.tracks[voice!]!.guide]).toEqual(["audio", undefined]);
    expect(d.song.tracks[drums!]).toMatchObject({ channel: 9, program: null, name: "Batería 2" });
  });

  it("numbers names without repeating any", () => {
    const d = setup();
    expect(cloneName(d.song, "Cuerdas")).toBe("Cuerdas 2");
    d.transact({ actor: USER, label: "c" }, (tx) => (cloneTrack(tx, "t1"), cloneTrack(tx, "t1")));
    expect(Object.values(d.song.tracks).map((t) => t.name)).toEqual(["Cuerdas", "Bajo", "Cuerdas 2", "Cuerdas 3"]);
    expect(cloneName(d.song, "Cuerdas 3")).toBe("Cuerdas 4");
    expect(() => d.transact({ actor: USER, label: "x" }, (tx) => cloneTrack(tx, "t99"))).toThrow(/Unknown track/);
  });
});
