import { describe, expect, it } from "vitest";
import { type Authorship, SongDocument, ai, addInsert, addNotes, addTrack, canFreeze, cloneTrack, emptySong, freezeTracks, frozenStale, frozenToAudio, parseSongFile, removeTrack, serializeSong, setAutomation, setSongProperties, songAsHeard, songEnd, trackParts, unfreezeTracks, updateInsert, updatePart, updateTrack } from "./index.js";

const user: Authorship = { by: "user" };
const claude = ai("claude-ai");
const run = <T>(doc: SongDocument, fn: Parameters<typeof doc.transact<T>>[1]) => doc.transact({ actor: user, label: "x" }, fn);

function song(effects = true) {
  const doc = new SongDocument(emptySong("T"));
  const [a, b] = run(doc, (tx) => {
    const one = addTrack(tx, { name: "Dron" });
    updateTrack(tx, one, { output: "plugin", plugin: { id: "k", name: "Kontakt" } });
    const two = addTrack(tx, { name: "Piano" });
    addNotes(tx, one, [{ pitch: 60, start: 0, duration: 960, velocity: 90 }]);
    addNotes(tx, two, [{ pitch: 62, start: 0, duration: 1920, velocity: 90 }]);
    return [one, two];
  });
  const fx = run(doc, (tx) => addInsert(tx, a!, { kind: "eq" }));
  run(doc, (tx) => {
    setAutomation(tx, a!, "vol", [{ tick: 0, value: -6 }]);
    setAutomation(tx, a!, "inst:#3", [{ tick: 0, value: 0.5 }], "Cutoff");
  });
  run(doc, (tx) => freezeTracks(tx, [{ id: a!, file: "abc.wav", seconds: 4.5, effects }]));
  return { doc, a: a!, b: b!, fx };
}

describe("frozen tracks (frozen.ts)", () => {
  it("only a track that sounds through a plugin can be frozen, in one undo step", () => {
    const { doc, a, b } = song();
    expect(canFreeze(doc.song.tracks[a])).toBe(true);
    expect(canFreeze(doc.song.tracks[b])).toBe(false);
    expect(() => run(doc, (tx) => freezeTracks(tx, [{ id: b, file: "abc.wav", seconds: 1 }]))).toThrow(/plugin/);
    doc.undo(user);
    expect(doc.song.tracks[a]!.frozen).toBeUndefined();
    doc.redo(user);
    expect(doc.song.tracks[a]!.frozen).toMatchObject({ file: "abc.wav", effects: true });
  });

  it("what is in the audio cannot change; the mix can", () => {
    const { doc, a, b, fx } = song();
    const note = Object.values(doc.song.notes).find((n) => n.trackId === a)!;
    const part = trackParts(doc.song, a)[0]!;
    const before = structuredClone(doc.song);
    const frozen = /is frozen/;
    expect(() => run(doc, (tx) => addNotes(tx, a, [{ pitch: 64, start: 0, duration: 10, velocity: 90 }]))).toThrow(frozen);
    expect(() => run(doc, (tx) => tx.set(["notes", note.id, "pitch"], 61))).toThrow(frozen);
    expect(() => run(doc, (tx) => tx.remove(["notes", note.id]))).toThrow(frozen);
    expect(() => run(doc, (tx) => tx.set(["notes", note.id, "trackId"], b))).toThrow(frozen);
    expect(() => run(doc, (tx) => updateTrack(tx, a, { output: "internal" }))).toThrow(frozen);
    expect(() => run(doc, (tx) => updateInsert(tx, fx, { bypass: true }))).toThrow(frozen);
    expect(() => run(doc, (tx) => setAutomation(tx, a, "inst:#3", []))).toThrow(frozen);
    // All of it as it was (ids are never given twice, so their counters moved on).
    expect({ ...doc.song, counters: null }).toEqual({ ...before, counters: null });
    run(doc, (tx) => {
      updateTrack(tx, a, { volume: 0.3, pan: 0.5, mute: true, name: "Otro" });
      setAutomation(tx, a, "vol", []);
      updatePart(tx, part.id, { name: "Intro" });
      addNotes(tx, b, [{ pitch: 64, start: 0, duration: 10, velocity: 90 }]);
    });
    expect(doc.song.tracks[a]!.name).toBe("Otro");
    run(doc, (tx) => removeTrack(tx, a));
    expect(doc.song.tracks[a]).toBeUndefined();
  });

  it("with the effects left out, they still change", () => {
    const { doc, a, fx } = song(false);
    run(doc, (tx) => updateInsert(tx, fx, { bypass: true }));
    run(doc, (tx) => unfreezeTracks(tx, [a]));
    run(doc, (tx) => addNotes(tx, a, [{ pitch: 64, start: 0, duration: 10, velocity: 90 }]));
    expect(doc.song.tracks[a]!.frozen).toBeUndefined();
  });

  it("a proposal for a frozen track waits for it, and does not go stale", () => {
    const { doc, a } = song();
    run(doc, (tx) => unfreezeTracks(tx, [a]));
    doc.transact({ actor: claude, label: "more", group: "i1" }, (tx) => addNotes(tx, a, [{ pitch: 70, start: 0, duration: 10, velocity: 90 }]));
    doc.closeGroup("i1");
    const p = doc.liftLastStep("i1")!;
    run(doc, (tx) => freezeTracks(tx, [{ id: a, file: "abc.wav", seconds: 4 }]));
    expect(() => doc.acceptProposal(p.id, user, "ok")).toThrow(/frozen/);
  });

  it("another tempo leaves the audio out of place; the first one back, not", () => {
    const { doc, a } = song();
    expect(frozenStale(doc.song, doc.song.tracks[a]!)).toBe(false);
    run(doc, (tx) => setSongProperties(tx, { tempo: 400000 }));
    expect(frozenStale(doc.song, doc.song.tracks[a]!)).toBe(true);
    doc.undo(user);
    expect(frozenStale(doc.song, doc.song.tracks[a]!)).toBe(false);
  });

  it("sounds as an audio track with its mix, and the song ends where it did", () => {
    const { doc, a, b } = song();
    const heard = songAsHeard(doc.song);
    expect(songAsHeard(doc.song)).toBe(heard);
    // The document changes its song in place: the next answer is another one.
    const live = song();
    songAsHeard(live.doc.song);
    run(live.doc, (tx) => updateTrack(tx, live.a, { volume: 0.1 }));
    expect(songAsHeard(live.doc.song).tracks[live.a]!.volume).toBe(0.1);
    expect(heard.tracks[a]).toMatchObject({ kind: "audio", frozen: { file: "abc.wav" } });
    expect(heard.tracks[a]!.output).toBeUndefined();
    expect(heard.tracks[a]!.inserts).toBeUndefined();
    expect(Object.keys(heard.tracks[a]!.automation!)).toEqual(["vol"]);
    expect(trackParts(heard, a)).toMatchObject([{ start: 0, audio: { file: "abc.wav", offset: 0, seconds: 4.5 } }]);
    expect(heard.tracks[b]).toBe(doc.song.tracks[b]);
    expect(songEnd(heard)).toBe(songEnd(doc.song));
    expect(songAsHeard(emptySong("x")).trackOrder).toEqual([]);
    expect(Object.keys(songAsHeard(song(false).doc.song).tracks[a]!.inserts!)).toHaveLength(1);
  });

  it("becomes an audio track under it, with its mix; the original stays frozen and muted", () => {
    const { doc, a } = song(false);
    const copy = run(doc, (tx) => frozenToAudio(tx, a, "Dron (audio)"));
    const t = doc.song.tracks[copy]!;
    expect(doc.song.trackOrder.indexOf(copy)).toBe(doc.song.trackOrder.indexOf(a) + 1);
    expect(t).toMatchObject({ kind: "audio", mute: false, name: "Dron (audio)" });
    expect(t.plugin).toBeUndefined();
    expect(t.inserts).toHaveLength(1);
    expect(Object.keys(t.automation!)).toEqual(["vol"]);
    expect(trackParts(doc.song, copy)[0]!.audio).toMatchObject({ file: "abc.wav", seconds: 4.5 });
    expect(doc.song.tracks[a]).toMatchObject({ mute: true, frozen: { file: "abc.wav" } });
    run(doc, (tx) => setSongProperties(tx, { tempo: 400000 }));
    expect(() => run(doc, (tx) => frozenToAudio(tx, a, "y"))).toThrow(/another tempo/);
  });

  it("a clone is not frozen, and the file keeps it", () => {
    const { doc, a } = song();
    const copy = run(doc, (tx) => cloneTrack(tx, a, { content: true }));
    expect(doc.song.tracks[copy]!.frozen).toBeUndefined();
    const back = parseSongFile(serializeSong({ song: doc.song, history: [], proposals: [] }));
    expect(back.song.tracks[a]!.frozen).toEqual(doc.song.tracks[a]!.frozen);
  });
});
