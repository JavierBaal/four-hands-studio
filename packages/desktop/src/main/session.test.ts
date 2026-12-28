import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { exportMidi, importMidi, parseSongFile } from "@fourhands/core";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { FileState, PatchMessage } from "../shared/protocol.js";
import { backup, uniquePath, writeAtomic } from "./files.js";
import { unpackStates } from "./plugin-watch.js";
import { SongSession, type SessionOptions } from "./session.js";

const DILATACION = path.resolve(__dirname, "../../../core/test-data/Dilatacion.mid");
const PPQ = 960;

let root: string;
let clock: number;
let patches: PatchMessage[];
let files: FileState[];
let reloads: number;

function options(extra: Partial<SessionOptions> = {}): SessionOptions {
  return {
    songsDir: path.join(root, "Four Hands"),
    backupsDir: path.join(root, "data", "copias"),
    untitledName: "Sin título",
    autosaveDelayMs: 20,
    now: () => clock,
    onPatch: (m) => patches.push(m),
    onFile: (s) => files.push(s),
    onReload: () => reloads++,
    ...extra,
  };
}

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
/** Waits until `done()` holds (a save on a slow CI machine can take longer than the autosave delay). */
async function until(done: () => boolean, timeoutMs = 5000): Promise<void> {
  const end = Date.now() + timeoutMs;
  while (!done() && Date.now() < end) await wait(10);
}

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "fh-session-"));
  clock = 1_000_000;
  patches = [];
  files = [];
  reloads = 0;
});

afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

describe("files", () => {
  it("write atomically and leave no temporary files", async () => {
    const f = path.join(root, "a", "song.fourhands");
    await writeAtomic(f, "one");
    await writeAtomic(f, "two");
    expect(fs.readFileSync(f, "utf8")).toBe("two");
    expect(fs.readdirSync(path.dirname(f))).toEqual(["song.fourhands"]);
  });

  it("keep only the newest backups", async () => {
    const f = path.join(root, "song.fourhands");
    fs.writeFileSync(f, "x");
    const dir = path.join(root, "copias");
    for (let i = 0; i < 4; i++) await backup(f, dir, Date.UTC(2026, 9, 13, 10, 0, i), 3);
    expect(fs.readdirSync(dir)).toHaveLength(3);
    expect(await backup(path.join(root, "missing.fourhands"), dir, 0)).toBeNull();
  });

  it("never overwrite an existing song when naming a new one", () => {
    fs.writeFileSync(path.join(root, "Sin título.fourhands"), "");
    fs.writeFileSync(path.join(root, "Sin título 2.fourhands"), "");
    expect(path.basename(uniquePath(root, "Sin título", ".fourhands"))).toBe("Sin título 3.fourhands");
    expect(path.basename(uniquePath(root, 'a/b:c*"d', ".fourhands"))).toBe("abcd.fourhands");
  });
});

describe("SongSession", () => {
  it("creates a new song already on disk, in Documents/Four Hands", async () => {
    const s = await SongSession.createNew(options());
    expect(s.path).toBe(path.join(root, "Four Hands", "Sin título.fourhands"));
    const saved = parseSongFile(fs.readFileSync(s.path, "utf8")).song;
    expect(saved.title).toBe("Sin título");
    expect(saved.tracks.t1).toMatchObject({ name: "Piano", program: 0 });
    expect(saved.context.activeTrackId).toBe("t1");
    expect(files.at(-1)).toMatchObject({ name: "Sin título", dirty: false, savedAt: clock, error: null, provisional: true });
    s.dispose();
  });

  it("imports a MIDI file into a new song and keeps it identical", async () => {
    const s = await SongSession.open(options(), DILATACION);
    expect(path.basename(s.path)).toBe("Dilatacion.fourhands");
    expect(Object.keys(s.song.notes)).toHaveLength(1024);
    const reopened = parseSongFile(fs.readFileSync(s.path, "utf8")).song;
    expect(Buffer.from(exportMidi(reopened)).equals(fs.readFileSync(DILATACION))).toBe(true);
    s.dispose();
  });

  it("runs the window's commands as one undo step and sends patches with the new history", async () => {
    const s = await SongSession.open(options(), DILATACION);
    const reply = s.handle({
      type: "run",
      label: "Mover dos notas",
      commands: [
        { type: "moveNotes", ids: ["n1"], semitones: 1 },
        { type: "moveNotes", ids: ["n2"], semitones: 1 },
      ],
    });
    expect(reply).toEqual({ ok: true, results: [null, null] });
    expect(patches).toHaveLength(1);
    expect(patches[0]).toMatchObject({ canUndo: true, undoLabel: "Mover dos notas", history: [{ kind: "edit", label: "Mover dos notas" }] });
    s.handle({ type: "undo" });
    expect(s.song.notes.n1!.pitch).toBe(45);
    expect(patches.at(-1)).toMatchObject({ canUndo: false, canRedo: true, redoLabel: "Mover dos notas" });
    s.dispose();
  });

  it("answers errors without changing the song", async () => {
    const s = await SongSession.createNew(options());
    const reply = s.handle({ type: "run", label: "x", commands: [{ type: "addNotes", trackId: "t9", notes: [] }] });
    expect(reply).toEqual({ ok: false, error: "Unknown track: t9" });
    expect(patches).toHaveLength(0);
    s.dispose();
  });

  it("autosaves shortly after the last change, and marks the song dirty meanwhile", async () => {
    const s = await SongSession.createNew(options());
    s.run("Pista", [{ type: "addTrack", spec: { name: "Chelo" } }]);
    expect(files.at(-1)).toMatchObject({ dirty: true });
    s.run("Nota", [{ type: "addNotes", trackId: "t1", notes: [{ pitch: 60, start: 0, duration: PPQ, velocity: 80 }] }]);
    expect(Object.keys(parseSongFile(fs.readFileSync(s.path, "utf8")).song.notes)).toHaveLength(0);
    await until(() => files.at(-1)?.dirty === false);
    const saved = parseSongFile(fs.readFileSync(s.path, "utf8"));
    expect(Object.keys(saved.song.notes)).toEqual(["n1"]);
    expect(saved.history.map((h) => h.label)).toEqual(["Pista", "Nota"]);
    expect(files.at(-1)).toMatchObject({ dirty: false, error: null });
    s.dispose();
  });

  it("does not consider moving the cursor a change to save", async () => {
    const s = await SongSession.createNew(options());
    s.handle({ type: "setContext", changes: { cursor: 4 * PPQ } });
    expect(s.fileState().dirty).toBe(false);
    expect(patches).toHaveLength(1);
    s.dispose();
  });

  it("flushes pending changes before quitting", async () => {
    const s = await SongSession.createNew(options({ autosaveDelayMs: 60_000 }));
    s.run("Pista", [{ type: "addTrack", spec: { name: "Piano" } }]);
    await s.flush();
    expect(parseSongFile(fs.readFileSync(s.path, "utf8")).song.trackOrder).toEqual(["t1", "t2"]);
    s.dispose();
  });

  it("keeps a backup of the previous version, at most every few minutes", async () => {
    const s = await SongSession.open(options({ backupEveryMs: 1000 }), DILATACION);
    const copies = () => (fs.existsSync(path.join(root, "data", "copias")) ? fs.readdirSync(path.join(root, "data", "copias")) : []);
    expect(copies()).toHaveLength(0); // nothing to back up before the first save
    clock += 2000;
    s.run("a", [{ type: "moveNotes", ids: ["n1"], semitones: 1 }]);
    await s.flush();
    expect(copies()).toHaveLength(1);
    clock += 500;
    s.run("b", [{ type: "moveNotes", ids: ["n1"], semitones: 1 }]);
    await s.flush();
    expect(copies()).toHaveLength(1);
    s.dispose();
  });

  it("saves as a new file and keeps autosaving there", async () => {
    const s = await SongSession.createNew(options());
    // A new song keeps a provisional name until saved by hand: Ctrl+S asks where (H3.2).
    expect(s.fileState().provisional).toBe(true);
    const target = path.join(root, "mis canciones", "Nocturno");
    await s.saveAs(target);
    expect(s.path).toBe(`${target}.fourhands`);
    expect(s.fileState().provisional).toBe(false);
    s.run("Pista", [{ type: "addTrack", spec: { name: "Chelo" } }]);
    await s.flush();
    expect(parseSongFile(fs.readFileSync(s.path, "utf8")).song.trackOrder).toEqual(["t1", "t2"]);
    s.dispose();
  });

  it("reports a failed save instead of losing the change silently", async () => {
    const s = await SongSession.createNew(options());
    fs.rmSync(s.path);
    fs.mkdirSync(s.path); // a folder where the song should be: the rename fails
    s.run("Pista", [{ type: "addTrack", spec: { name: "Piano" } }]);
    await s.flush();
    expect(files.at(-1)!.error).toBeTruthy();
    expect(files.at(-1)!.dirty).toBe(true);
    s.dispose();
  });

  it("opens a saved song with its history and exports MIDI", async () => {
    const first = await SongSession.open(options(), DILATACION);
    first.run("Editar", [{ type: "updateNotes", changes: [{ id: "n1", velocity: 99 }] }]);
    await first.flush();
    first.dispose();
    const s = await SongSession.open(options(), first.path);
    expect(s.history.map((h) => h.label)).toEqual(["Editar"]);
    expect(s.snapshot()).toMatchObject({ canUndo: false, file: { name: "Dilatacion", dirty: false } });
    const midi = path.join(root, "out.mid");
    await s.exportMidi(midi);
    expect(importMidi(fs.readFileSync(midi)).song.notes.n1!.velocity).toBe(99);
    s.dispose();
  });

  it("loads another song in place and tells the window to reload", async () => {
    const s = await SongSession.createNew(options());
    await s.load(DILATACION);
    expect(reloads).toBe(1);
    expect(path.basename(s.path)).toBe("Dilatacion.fourhands");
    s.run("x", [{ type: "moveNotes", ids: ["n3"], ticks: PPQ }]);
    expect(patches.at(-1)!.history[0]!.label).toBe("x");
    await s.newSong();
    expect(path.basename(s.path)).toBe("Sin título 2.fourhands");
    expect(reloads).toBe(2);
    s.dispose();
  });

  it("refuses to open a damaged song and keeps the current one", async () => {
    const s = await SongSession.createNew(options());
    const bad = path.join(root, "roto.fourhands");
    fs.writeFileSync(bad, '{"format":"fourhands","version":1,"song":{}}');
    await expect(s.load(bad)).rejects.toThrow(/damaged/);
    expect(path.basename(s.path)).toBe("Sin título.fourhands");
    s.dispose();
  });
});

describe("plugin states (F2.1): what Kontakt had loaded comes back with the song", () => {
  const kontakt = { id: "VST3-Kontakt 8-1", name: "Kontakt 8" };
  const b64 = (s: string) => Buffer.from(s).toString("base64");

  it("asks the engine on every save, keeps the state with the file and gives it back on opening", async () => {
    let engineSays: Record<string, { id: string; data: string }> = {};
    const s = await SongSession.createNew(options({ collectPluginStates: async () => engineSays }));
    const t = s.snapshot().song.trackOrder[0]!;
    s.handle({ type: "run", label: "Kontakt", commands: [{ type: "updateTrack", id: t, changes: { output: "plugin", plugin: kontakt } }] });
    engineSays = { [t]: { id: kontakt.id, data: b64("violins") } };
    await s.saveNow();
    const file = s.fileState().path;
    const saved = parseSongFile(fs.readFileSync(file, "utf8")).pluginStates!;
    expect(saved[t]!.data.startsWith("z")).toBe(true);
    expect(unpackStates(saved)).toEqual({ [t]: { id: kontakt.id, data: b64("violins") } });
    // The engine restarted and has nothing yet: the saved state stays.
    engineSays = {};
    await s.saveNow();
    const again = await SongSession.open(options(), file);
    expect(again.pluginState(t, kontakt.id)).toBe(b64("violins"));
    expect(again.pluginState(t, "VST3-Omnisphere")).toBeNull();
    s.dispose();
    again.dispose();
  });

  it("keeps the state of the effects in a bus and in the Master too, also when the engine does not answer (28/12/2026)", async () => {
    const plate = { id: "VST3-Plate-7", name: "Plate" };
    let engineSays: Record<string, { id: string; data: string }> = {};
    const s = await SongSession.createNew(options({ collectPluginStates: async () => engineSays }));
    s.handle({ type: "run", label: "Bus", commands: [{ type: "addBus", spec: { name: "Sala" } }] });
    const b = s.snapshot().song.busOrder!.at(-1)!;
    for (const target of [b, "master"]) s.handle({ type: "run", label: "Plate", commands: [{ type: "addInsert", target, spec: { kind: "plugin", plugin: plate } }] });
    const { song } = s.snapshot();
    const inBus = song.buses![b]!.inserts!.at(-1)!.id;
    const inMaster = song.masterInserts!.at(-1)!.id;
    engineSays = { [inBus]: { id: plate.id, data: b64("long") }, [inMaster]: { id: plate.id, data: b64("short") } };
    await s.saveNow();
    engineSays = {};
    await s.saveNow();
    const again = await SongSession.open(options(), s.fileState().path);
    expect(again.pluginState(inBus, plate.id)).toBe(b64("long"));
    expect(again.pluginState(inMaster, plate.id)).toBe(b64("short"));
    s.dispose();
    again.dispose();
  });

  it("keeps a plugin effect's state under its own id, and drops it when the effect goes (F2.2 part C)", async () => {
    const proQ = { id: "VST3-Pro-Q 3-9", name: "Pro-Q 3" };
    let engineSays: Record<string, { id: string; data: string }> = {};
    const s = await SongSession.createNew(options({ collectPluginStates: async () => engineSays }));
    const t = s.snapshot().song.trackOrder[0]!;
    s.handle({ type: "run", label: "Pro-Q", commands: [{ type: "addInsert", target: t, spec: { kind: "plugin", plugin: proQ } }] });
    engineSays = { x1: { id: proQ.id, data: b64("bands") } };
    await s.saveNow();
    const file = s.fileState().path;
    const again = await SongSession.open(options(), file);
    const onDisk = parseSongFile(fs.readFileSync(file, "utf8"));
    expect(Object.keys(onDisk.pluginStates ?? {})).toEqual(["x1"]);
    expect(again.pluginState("x1", proQ.id)).toBe(b64("bands"));
    // The effect goes: its state is not kept any more.
    s.handle({ type: "run", label: "fuera", commands: [{ type: "removeInsert", id: "x1" }] });
    engineSays = {};
    await s.saveNow();
    expect(parseSongFile(fs.readFileSync(file, "utf8")).pluginStates).toBeUndefined();
    s.dispose();
    again.dispose();
  });

  it("keeps the engine's own encoding (JUCE's base64, with dots), as Kontakt sends it", async () => {
    // What the engine really sends (tested on 29/10/2026): every save failed with it.
    const juce = "18342.4D2+8fa7.2hA9JqXCkt7BBb.Fe3D0K++.KwB..A";
    let engineSays: Record<string, { id: string; data: string }> = {};
    const s = await SongSession.createNew(options({ collectPluginStates: async () => engineSays }));
    const t = s.snapshot().song.trackOrder[0]!;
    s.handle({ type: "run", label: "Kontakt", commands: [{ type: "updateTrack", id: t, changes: { output: "plugin", plugin: kontakt } }] });
    engineSays = { [t]: { id: kontakt.id, data: juce } };
    await s.saveNow();
    expect(s.fileState().error).toBeNull();
    const again = await SongSession.open(options(), s.fileState().path);
    expect(again.snapshot().song.tracks[t]!.plugin).toEqual(kontakt);
    expect(again.pluginState(t, kontakt.id)).toBe(juce);
    s.dispose();
    again.dispose();
  });

  it("packs any state the engine sends, whatever its characters, and keeps saving after", async () => {
    const dropped: string[] = [];
    let engineSays: Record<string, { id: string; data: string }> = {};
    const s = await SongSession.createNew(options({ collectPluginStates: async () => engineSays, onPluginStatesDropped: (e) => dropped.push(e) }));
    const t = s.snapshot().song.trackOrder[0]!;
    s.handle({ type: "run", label: "Kontakt", commands: [{ type: "updateTrack", id: t, changes: { output: "plugin", plugin: kontakt } }] });
    engineSays = { [t]: { id: kontakt.id, data: "spaces & <tags> ñ" } };
    await s.saveNow();
    const file = s.fileState().path;
    expect(dropped).toHaveLength(0);
    expect(unpackStates(parseSongFile(fs.readFileSync(file, "utf8")).pluginStates!)[t]!.data).toBe("spaces & <tags> ñ".replace("ñ", "\u00f1"));
    s.handle({ type: "run", label: "Nombre", commands: [{ type: "updateTrack", id: t, changes: { name: "Coro" } }] });
    await s.saveNow();
    expect(parseSongFile(fs.readFileSync(file, "utf8")).song.tracks[t]!.name).toBe("Coro");
    s.dispose();
  });

  it("keeps saving after a save that failed", async () => {
    let fail = true;
    const s = await SongSession.createNew(options({ collectPluginStates: async () => {
      if (fail) throw new Error("engine gone");
      return {};
    } }));
    const t = s.snapshot().song.trackOrder[0]!;
    s.handle({ type: "run", label: "Kontakt", commands: [{ type: "updateTrack", id: t, changes: { output: "plugin", plugin: kontakt } }] });
    await s.saveNow();
    fail = false;
    s.handle({ type: "run", label: "Nombre", commands: [{ type: "updateTrack", id: t, changes: { name: "Coro" } }] });
    await s.saveNow();
    expect(parseSongFile(fs.readFileSync(s.fileState().path, "utf8")).song.tracks[t]!.name).toBe("Coro");
    s.dispose();
  });

  it("forgets the state of a track that no longer plays the plugin", async () => {
    const engineSays: Record<string, { id: string; data: string }> = {};
    const s = await SongSession.createNew(options({ collectPluginStates: async () => engineSays }));
    const t = s.snapshot().song.trackOrder[0]!;
    s.handle({ type: "run", label: "Kontakt", commands: [{ type: "updateTrack", id: t, changes: { output: "plugin", plugin: kontakt } }] });
    engineSays[t] = { id: kontakt.id, data: b64("x") };
    await s.saveNow();
    s.handle({ type: "run", label: "Piano", commands: [{ type: "updateTrack", id: t, changes: { output: "internal", plugin: null } }] });
    delete engineSays[t];
    await s.saveNow();
    expect(parseSongFile(fs.readFileSync(s.fileState().path, "utf8")).pluginStates).toBeUndefined();
    s.dispose();
  });

  it("a cloned track starts with what the original's instrument and effects hold now, and is another afterwards", async () => {
    const eq = { id: "VST3-Pro-Q 3-9", name: "Pro-Q 3" };
    const asked: unknown[] = [];
    let held: Record<string, string> = { t1: "violins", x1: "bands" };
    const ids: Record<string, string> = { t1: kontakt.id, x1: eq.id };
    const s = await SongSession.createNew(options({ collectPluginStates: async (_song, trackId) => (asked.push(trackId), Object.fromEntries(Object.entries(held).map(([k, v]) => [k, { id: ids[k]!, data: b64(v) }]))) }));
    s.handle({ type: "run", label: "a", commands: [{ type: "updateTrack", id: "t1", changes: { output: "plugin", plugin: kontakt } }, { type: "addInsert", target: "t1", spec: { kind: "plugin", plugin: eq } }] });
    await s.saveNow();
    // Turned in its window since the last save.
    held = { t1: "violas", x1: "bands 2" };
    await s.readPluginStates("t1");
    expect(asked.at(-1)).toBe("t1");
    const r = s.handle({ type: "run", label: "duplicar", commands: [{ type: "cloneTrack", id: "t1" }] });
    expect(r).toEqual({ ok: true, results: ["t2"] });
    const copy = s.song.tracks.t2!.inserts![0]!.id;
    expect(copy).not.toBe("x1");
    expect([s.pluginState("t2", kontakt.id), s.pluginState(copy, eq.id)]).toEqual([b64("violas"), b64("bands 2")]);
    held = { t1: "cellos", x1: "bands 3" };
    await s.saveNow();
    expect(unpackStates(parseSongFile(fs.readFileSync(s.path, "utf8")).pluginStates!)).toEqual({
      t1: { id: kontakt.id, data: b64("cellos") },
      x1: { id: eq.id, data: b64("bands 3") },
      t2: { id: kontakt.id, data: b64("violas") },
      [copy]: { id: eq.id, data: b64("bands 2") },
    });
    s.dispose();
  });

  it("deleting a track and undoing it brings back what its plugin had, even after saving in between", async () => {
    let engineSays: Record<string, { id: string; data: string }> = { t2: { id: kontakt.id, data: b64("violins") } };
    const s = await SongSession.createNew(options({ collectPluginStates: async () => engineSays }));
    s.handle({ type: "run", label: "a", commands: [{ type: "addTrack", spec: { name: "Cuerdas" } }, { type: "updateTrack", id: "t2", changes: { output: "plugin", plugin: kontakt } }] });
    await s.saveNow();
    engineSays = {};
    s.handle({ type: "run", label: "borrar", commands: [{ type: "removeTrack", id: "t2" }] });
    await s.saveNow();
    expect(parseSongFile(fs.readFileSync(s.path, "utf8")).pluginStates).toBeUndefined();
    s.handle({ type: "undo" });
    expect(s.pluginState("t2", kontakt.id)).toBe(b64("violins"));
    await s.saveNow();
    expect(unpackStates(parseSongFile(fs.readFileSync(s.path, "utf8")).pluginStates!)).toEqual({ t2: { id: kontakt.id, data: b64("violins") } });
    s.dispose();
  });
});
