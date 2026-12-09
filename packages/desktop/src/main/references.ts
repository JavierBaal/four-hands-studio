/**
 * The reference track's controller (F2.4, second part; ESTUDIO_MEZCLA_MASTER.md, 5): adds files to
 * the user's library (the engine measures them), keeps the song's choice, has the engine read the
 * active one to play it, and switches what is heard (A/B), matched to the mix's loudness.
 */
import type { CommandData, Song } from "@fourhands/core";
import { parseAnalysis } from "../shared/analysis.js";
import { type ReferenceEntry, type ReferencesWindowState, matchedGain, referenceName } from "../shared/references.js";
import type { ReferenceLibraryFile } from "./reference-library.js";

type Reply = Record<string, unknown>;

export interface ReferenceEngine {
  start(): Promise<void>;
  request(message: Record<string, unknown>): Promise<Reply>;
  send(message: Record<string, unknown>): boolean;
  listen(listener: (event: Reply) => void): () => void;
}

export interface ReferencesDeps {
  engine: () => ReferenceEngine | null;
  library: ReferenceLibraryFile;
  song: () => Song | null;
  /** Runs commands on the song as the user (one undo step). */
  run: (label: string, commands: CommandData[]) => void;
  mixLufs: () => number | null;
  matched: () => boolean;
  setMatched: (on: boolean) => void;
  onState: (state: ReferencesWindowState) => void;
  exists: (file: string) => boolean;
  newId: () => string;
  log: (entry: Record<string, unknown>) => void;
  labels: { add: string; choose: string; remove: string };
}

/** A long MP3 takes a moment to read and measure; ten minutes of audio, at most this. */
const ENGINE_WAIT_MS = 120_000;

export class ReferencesController {
  private listening = false;
  private loaded: string | null = null;
  private busy = 0;

  constructor(private readonly deps: ReferencesDeps) {}

  state(): ReferencesWindowState {
    const lib = this.deps.library.read().references;
    const refs = this.deps.song()?.references;
    return {
      library: lib.map((r) => ({ id: r.id, name: r.name, path: r.path, lufs: r.measure.integrated, range: r.measure.range, truePeak: r.measure.truePeak, byDefault: r.byDefault, missing: !this.deps.exists(r.path) })),
      inSong: (refs?.list ?? []).map((r) => {
        const known = lib.find((e) => e.id === r.id);
        return { id: r.id, name: known?.name ?? r.name, known: !!known };
      }),
      active: refs?.active ?? null,
      listening: this.listening,
      matched: this.deps.matched(),
      mixLufs: this.deps.mixLufs(),
      busy: this.busy > 0,
    };
  }

  private push(): void {
    this.deps.onState(this.state());
  }

  /** The active reference as the library has it, if any. */
  active(): ReferenceEntry | undefined {
    const id = this.deps.song()?.references?.active;
    return id ? this.deps.library.get(id) : undefined;
  }

  /** Adds a file to the library (measured by the engine) and to this song, as the one compared. */
  async add(file: string): Promise<{ ok: true; id: string } | { ok: false; error: string }> {
    let entry = this.deps.library.byPath(file);
    if (!entry) {
      const measured = await this.engineJob("referenceMeasure", file);
      if (!measured.ok) {
        this.deps.log({ type: "reference_add", ok: false, error: measured.error });
        return measured;
      }
      const channel = parseAnalysis({ master: measured.event.measure })?.master;
      if (!channel || !channel.frames.length) return { ok: false, error: "The engine measured nothing in this file" };
      entry = { id: this.deps.newId(), name: referenceName(file), path: file, byDefault: false, measure: channel, addedAt: new Date().toISOString() };
      this.deps.library.put(entry);
      this.deps.log({ type: "reference_add", ok: true, seconds: channel.seconds, lufs: channel.integrated });
    }
    this.choose(entry.id, this.deps.labels.add);
    return { ok: true, id: entry.id };
  }

  /** Makes a reference of the library this song's active one (adding it to the song if needed). */
  choose(id: string, label = this.deps.labels.choose): void {
    const entry = this.deps.library.get(id);
    if (!entry) return;
    const list = this.deps.song()?.references?.list ?? [];
    const next = list.some((r) => r.id === id) ? list : [...list, { id, name: entry.name }];
    this.deps.run(label, [{ type: "setReferences", list: next, active: id }]);
  }

  /** Takes a reference out of this song (the library keeps it). */
  removeFromSong(id: string): void {
    const refs = this.deps.song()?.references;
    if (!refs) return;
    const list = refs.list.filter((r) => r.id !== id);
    const active = refs.active === id ? list[0]?.id : refs.active;
    this.deps.run(this.deps.labels.remove, [{ type: "setReferences", list, ...(active ? { active } : {}) }]);
  }

  /** Ticks or unticks a library reference in this song ("Tus referencias"). */
  setInSong(id: string, on: boolean): void {
    if (on) {
      const entry = this.deps.library.get(id);
      const refs = this.deps.song()?.references;
      if (!entry || refs?.list.some((r) => r.id === id)) return;
      const list = [...(refs?.list ?? []), { id, name: entry.name }];
      this.deps.run(this.deps.labels.choose, [{ type: "setReferences", list, active: refs?.active ?? id }]);
    } else this.removeFromSong(id);
  }

  setDefault(id: string, on: boolean): void {
    this.deps.library.update(id, { byDefault: on });
    this.push();
  }

  /** The references a new song starts with (R2). */
  defaultsForNewSong(): CommandData[] {
    const list = this.deps.library.read().references.filter((r) => r.byDefault);
    return list.length ? [{ type: "setReferences", list: list.map((r) => ({ id: r.id, name: r.name })), active: list[0]!.id }] : [];
  }

  /** A/B: what is heard, the mix or the active reference. */
  listen(on: boolean): void {
    const ref = this.active();
    this.listening = on && !!ref && this.loaded === ref.path;
    this.sendListen();
    this.push();
  }

  setMatched(on: boolean): void {
    this.deps.setMatched(on);
    this.sendListen();
    this.push();
  }

  /** The mix was measured again: the matching gain follows it. */
  mixMeasured(): void {
    if (this.listening) this.sendListen();
    this.push();
  }

  private sendListen(): void {
    const ref = this.active();
    const gain = ref && this.deps.matched() ? matchedGain(this.deps.mixLufs(), ref.measure.integrated) : 1;
    this.deps.engine()?.send({ type: "referenceListen", on: this.listening, gain });
  }

  /** The song or the engine changed: the engine reads the active reference if it is another one. */
  async sync(): Promise<void> {
    const ref = this.active();
    const want = ref && this.deps.exists(ref.path) ? ref.path : null;
    if (want !== this.loaded) {
      if (this.listening) {
        this.listening = false;
        this.sendListen();
      }
      if (want) {
        const read = await this.engineJob("referenceLoad", want);
        this.loaded = read.ok ? want : null;
        if (!read.ok) this.deps.log({ type: "reference_load", ok: false, error: read.error });
      } else {
        await this.deps.engine()?.request({ type: "referenceLoad", path: "" }).catch(() => undefined);
        this.loaded = null;
      }
    }
    this.push();
  }

  /** The engine started again: whatever it had is gone. */
  engineRestarted(): void {
    this.loaded = null;
    this.listening = false;
    void this.sync();
  }

  private async engineJob(type: "referenceMeasure" | "referenceLoad", file: string): Promise<{ ok: true; event: Reply } | { ok: false; error: string }> {
    const engine = this.deps.engine();
    if (!engine) return { ok: false, error: "The audio engine is not running" };
    this.busy++;
    this.push();
    const id = this.deps.newId();
    let stop = () => {};
    try {
      await engine.start();
      const done = new Promise<Reply>((resolve) => {
        const timer = setTimeout(() => resolve({ ok: false, error: "The engine took too long to read the file" }), ENGINE_WAIT_MS);
        stop = engine.listen((event) => {
          if (event.id === id && (event.event === "referenceMeasured" || event.event === "referenceLoaded")) {
            clearTimeout(timer);
            resolve(event);
          }
        });
      });
      await engine.request({ type, path: file, id });
      const event = await done;
      return event.ok ? { ok: true, event } : { ok: false, error: String(event.error || "The engine could not read the file") };
    } catch (e) {
      return { ok: false, error: e instanceof Error ? e.message : String(e) };
    } finally {
      stop();
      this.busy--;
      this.push();
    }
  }
}
