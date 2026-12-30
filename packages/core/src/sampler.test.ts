import { describe, expect, it } from "vitest";
import {
  SAMPLER_CONTROLS,
  SAMPLER_PLUGIN,
  SongDocument,
  addNotes,
  addTrack,
  changesText,
  cloneTrack,
  emptySong,
  freezeTracks,
  isKit,
  isSampler,
  laneValueText,
  parseSongFile,
  samplerControls,
  samplerFromTravel,
  samplerSummary,
  samplerText,
  samplerToTravel,
  serializeSong,
  setAutomation,
  setSampler,
  updateTrack,
} from "./index.js";

const user = { actor: { by: "user" as const }, label: "x" };
const sound = { file: "0123456789abcdef.wav", name: "Madre.wav", seconds: 3.2 };
function song() {
  const doc = new SongDocument(emptySong("Prueba"));
  const id = doc.transact(user, (tx) => addTrack(tx, { name: "Coro raro" }));
  return { doc, id, track: () => doc.song.tracks[id]! };
}

describe("the sampler of a track", () => {
  it("makes the track a sampler, and one undo takes everything back", () => {
    const { doc, id, track } = song();
    doc.transact(user, (tx) => setSampler(tx, id, { sound, mode: "loop", controls: { root: 52, size: 400 }, rootFrom: "heard" }));
    expect(isSampler(track())).toBe(true);
    expect(track().sampler).toEqual({ sound, mode: "loop", controls: { root: 52, size: 400 }, rootFrom: "heard" });
    doc.undo(user.actor);
    expect(track().sampler).toBeUndefined();
    expect(track().output).toBeUndefined();
    doc.redo(user.actor);
    expect(track().sampler?.sound?.name).toBe("Madre.wav");
  });

  it("says only what is not as it comes, and refuses what makes no sense", () => {
    const { doc, id, track } = song();
    doc.transact(user, (tx) => setSampler(tx, id, { sound, controls: { tune: 3, filter: 900 }, reverse: true }));
    doc.transact(user, (tx) => setSampler(tx, id, { controls: { tune: 0, filter: 20000 }, reverse: false }));
    expect(track().sampler).toEqual({ sound, mode: "keyboard" });
    const wrong = (changes: Parameters<typeof setSampler>[2]) => () => doc.transact(user, (tx) => setSampler(tx, id, changes));
    expect(wrong({ controls: { tune: 25 } })).toThrow(/Tune goes from -24 to 24/);
    expect(wrong({ controls: { start: 60, end: 40 } })).toThrow(/end must come after/);
    expect(wrong({ sound: { ...sound, file: "../x.wav" } })).toThrow(/Invalid audio file/);
    expect(wrong({ controls: { nope: 1 } as never })).toThrow(/no control/);
    const audio = doc.transact(user, (tx) => addTrack(tx, { name: "Voz", kind: "audio" }));
    expect(() => doc.transact(user, (tx) => setSampler(tx, audio, { mode: "loop" }))).toThrow(/audio track/);
  });

  it("starts another sound from its beginning and keeps the way it is played", () => {
    const { doc, id, track } = song();
    doc.transact(user, (tx) => setSampler(tx, id, { sound, mode: "slices", controls: { start: 20, end: 60, root: 52, slices: 4, filter: 900 }, rootFrom: "user" }));
    doc.transact(user, (tx) => setSampler(tx, id, { sound: { file: "ffff.wav", name: "Otro.wav", seconds: 1 } }));
    expect(track().sampler).toEqual({ sound: { file: "ffff.wav", name: "Otro.wav", seconds: 1 }, mode: "slices", controls: { slices: 4, filter: 900 } });
  });

  it("leaves with its instrument, and goes with a clone", () => {
    const { doc, id, track } = song();
    doc.transact(user, (tx) => setSampler(tx, id, { sound, mode: "slices" }));
    const copy = doc.transact(user, (tx) => cloneTrack(tx, id));
    expect(doc.song.tracks[copy]!.sampler).toEqual(track().sampler);
    doc.transact(user, (tx) => updateTrack(tx, id, { output: "plugin", plugin: { id: "x", name: "Kontakt" } }));
    expect(track().sampler).toBeUndefined();
  });

  it("in slices, its keys are not notes of the music", () => {
    const { doc, id, track } = song();
    doc.transact(user, (tx) => setSampler(tx, id, { sound }));
    expect(isKit(track())).toBe(false);
    doc.transact(user, (tx) => setSampler(tx, id, { mode: "slices" }));
    expect(isKit(track())).toBe(true);
  });

  it("is saved with the song; one that a file cannot have is refused", () => {
    const { doc, id } = song();
    doc.transact(user, (tx) => setSampler(tx, id, { sound, mode: "loop", reverse: true, controls: { position: 12.5 }, rootFrom: "name" }));
    const text = serializeSong({ song: doc.song, history: [], proposals: [] });
    expect(parseSongFile(text).song.tracks[id]!.sampler).toEqual(doc.song.tracks[id]!.sampler);
    expect(() => parseSongFile(text.replace(sound.file, "..\\\\x"))).toThrow(/damaged/);
  });

  it("cannot change while the track is frozen", () => {
    const { doc, id } = song();
    doc.transact(user, (tx) => {
      setSampler(tx, id, { sound });
      addNotes(tx, id, [{ pitch: 60, start: 0, duration: 960, velocity: 80 }]);
    });
    doc.transact(user, (tx) => freezeTracks(tx, [{ id, file: "f.wav", seconds: 3 }]));
    expect(() => doc.transact(user, (tx) => setSampler(tx, id, { mode: "loop" }))).toThrow(/frozen/i);
  });

  it("counts a control's travel as the engine does", () => {
    for (const c of SAMPLER_CONTROLS) for (const v of [c.min, c.usual, c.max]) expect(samplerFromTravel(c.id, samplerToTravel(c.id, v))).toBeCloseTo(v, 6);
    expect(samplerToTravel("filter", 1500)).toBeCloseTo(0.5, 9);
    expect(samplerFromTravel("size", 0.5)).toBeCloseTo(250, 6);
    expect(SAMPLER_CONTROLS.map((c) => c.index)).toEqual(SAMPLER_CONTROLS.map((_, i) => i));
    expect(samplerControls({ mode: "loop", reverse: true })).toMatchObject({ mode: 2, reverse: 1, size: 250, root: 60 });
  });

  it("reads in words, automated too", () => {
    const { doc, id } = song();
    const before = structuredClone(doc.song);
    doc.transact(user, (tx) => {
      setSampler(tx, id, { sound, mode: "slices", controls: { slices: 4, tune: -2 } });
      setAutomation(tx, id, "inst:#1", [{ tick: 0, value: 0.5 }]);
    });
    expect(samplerSummary(doc.song.tracks[id]!.sampler)).toBe("«Madre.wav» (3.2 s), 4 slices, one per key from C3 to D#3, tune −2 st");
    expect(changesText(before, doc.song, { since: "x", history: [] })).toMatch(/sampler: «Madre\.wav»/);
    expect(laneValueText(doc.song, "inst:#1", 0.5, "es", id)).toBe("1,5 kHz");
    expect(samplerText("attack", 1500, "es")).toBe("1,5 s");
    expect(SAMPLER_PLUGIN.name).toBe("Sampler");
  });
});
