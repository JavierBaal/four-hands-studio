import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { type CommandData, SongDocument, USER, emptySong, runCommands } from "@fourhands/core";
import { ReferenceLibraryFile } from "./reference-library.js";
import { type ReferenceEngine, ReferencesController } from "./references.js";

/** An engine that measures any file as -11.8 LUFS and reads it at once. */
class FakeEngine implements ReferenceEngine {
  sent: Array<Record<string, unknown>> = [];
  asked: Array<Record<string, unknown>> = [];
  private listeners = new Set<(e: Record<string, unknown>) => void>();
  async start(): Promise<void> {}
  send(m: Record<string, unknown>): boolean {
    this.sent.push(m);
    return true;
  }
  listen(l: (e: Record<string, unknown>) => void): () => void {
    this.listeners.add(l);
    return () => this.listeners.delete(l);
  }
  async request(m: Record<string, unknown>): Promise<Record<string, unknown>> {
    this.asked.push(m);
    if (!m.path) return { type: "referenceCleared" };
    const frames = Array.from({ length: 5 }, (_, i) => [i * 2, -11.8, -20, -18, -22, -24, -28, -30, -34, -3, 0.8, 0.2]);
    setTimeout(() => {
      for (const l of this.listeners)
        l(m.type === "referenceMeasure" ? { type: "event", event: "referenceMeasured", id: m.id, ok: true, measure: { integrated: -11.8, shortMax: -9, range: 9.4, peak: -1, truePeak: -0.6, seconds: 5, frames } } : { type: "event", event: "referenceLoaded", id: m.id, ok: true, seconds: 5 });
    }, 1);
    return { type: m.type === "referenceMeasure" ? "referenceMeasuring" : "referenceLoading" };
  }
}

let dir: string;
let engine: FakeEngine;
let doc: SongDocument;
let library: ReferenceLibraryFile;
let matched = true;
let mixLufs: number | null = -14;
let ids = 0;
const controller = () =>
  new ReferencesController({
    engine: () => engine,
    library,
    song: () => doc.song,
    run: (label: string, commands: CommandData[]) => doc.transact({ actor: USER, label }, (tx) => runCommands(tx, commands)),
    mixLufs: () => mixLufs,
    matched: () => matched,
    setMatched: (on) => (matched = on),
    onState: () => {},
    exists: (f) => !f.includes("movido"),
    newId: () => `r${++ids}`,
    log: () => {},
    labels: { add: "añadir referencia", choose: "elegir referencia", remove: "quitar referencia" },
  });

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "fh-ref-"));
  engine = new FakeEngine();
  doc = new SongDocument(emptySong("Ref"), { now: () => 0 });
  library = new ReferenceLibraryFile(path.join(dir, "references.json"));
  matched = true;
  mixLufs = -14;
  ids = 0;
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

describe("the reference track in the app (F2.4, second part)", () => {
  it("adds a file: measured by the engine, kept in the library, compared in this song (one undo step)", async () => {
    const c = controller();
    const added = await c.add("D:\\Referencias\\Orquestal.wav");
    expect(added).toEqual({ ok: true, id: "r2" });
    expect(library.get("r2")).toMatchObject({ name: "Orquestal", path: "D:\\Referencias\\Orquestal.wav", byDefault: false, measure: { integrated: -11.8 } });
    expect(doc.song.references).toEqual({ list: [{ id: "r2", name: "Orquestal" }], active: "r2" });
    // On disk, for every song; the same file again is not measured again.
    expect(new ReferenceLibraryFile(path.join(dir, "references.json")).read().references).toHaveLength(1);
    const measures = engine.asked.filter((m) => m.type === "referenceMeasure").length;
    await c.add("D:\\Referencias\\Orquestal.wav");
    expect(engine.asked.filter((m) => m.type === "referenceMeasure").length).toBe(measures);
    doc.undo(USER);
    doc.undo(USER);
    expect(doc.song.references).toBeUndefined();
  });

  it("A/B plays the active one at the mix's loudness, or as it is when matching is off", async () => {
    const c = controller();
    await c.add("D:\\Referencias\\Orquestal.wav");
    await c.sync();
    expect(engine.asked.at(-1)).toMatchObject({ type: "referenceLoad", path: "D:\\Referencias\\Orquestal.wav" });
    c.listen(true);
    const on = engine.sent.at(-1)!;
    expect(on).toMatchObject({ type: "referenceListen", on: true });
    expect(20 * Math.log10(on.gain as number)).toBeCloseTo(-2.2, 6);
    c.setMatched(false);
    expect(engine.sent.at(-1)).toMatchObject({ on: true, gain: 1 });
    expect(c.state()).toMatchObject({ listening: true, matched: false, active: "r2" });
    c.listen(false);
    expect(engine.sent.at(-1)).toMatchObject({ on: false });
  });

  it("removing the active one from the song stops it, and the library keeps it", async () => {
    const c = controller();
    await c.add("D:\\Referencias\\Orquestal.wav");
    const trailer = await c.add("D:\\Referencias\\Trailer.mp3");
    if (!trailer.ok) throw new Error(trailer.error);
    await c.sync();
    c.listen(true);
    c.removeFromSong(trailer.id);
    expect(doc.song.references).toEqual({ list: [{ id: "r2", name: "Orquestal" }], active: "r2" });
    await c.sync();
    expect(c.state().listening).toBe(false);
    expect(library.read().references.map((r) => r.name)).toEqual(["Orquestal", "Trailer"]);
  });

  it("a moved file cannot be heard, but its measurements stay; new songs start with the default ones", async () => {
    const c = controller();
    await c.add("D:\\Referencias\\movido.wav");
    await c.sync();
    c.listen(true);
    expect(c.state()).toMatchObject({ listening: false, library: [{ missing: true, lufs: -11.8 }] });
    c.setDefault("r2", true);
    expect(c.defaultsForNewSong()).toEqual([{ type: "setReferences", list: [{ id: "r2", name: "movido" }], active: "r2" }]);
  });
});
