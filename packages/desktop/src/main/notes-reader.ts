/**
 * Reading the notes of an audio clip (A5a, A5b): the two models on this computer, and one reading
 * at a time, each on a thread of its own. The clip's menu and the AI's tool both ask here, so
 * neither starts a second one over the other. No Electron, so it is tested with plain Node.
 */
import fs from "node:fs";
import { Worker } from "node:worker_threads";
import type { NotesKind, ReadNotesResult, ReadTrack } from "../shared/heard.js";
import { removeLeftovers } from "./instrument/taps.js";
import { type Fetch, type ModelInfo, type ModelProgress, ModelStore } from "./voice/voice-model.js";

export interface NotesJob {
  model: string;
  wav: string;
  /** Where in the WAV the stretch starts and how long it is, in seconds. */
  offset: number;
  seconds: number;
  /** The folder with ONNX Runtime's packages when the app is installed, null in development (ort.ts). */
  ort: string | null;
}

/** What a reading thread says. `detail` is for the log. */
export type NotesMessage = { kind: "progress"; done: number } | { kind: "done"; tracks: ReadTrack[]; detail?: Record<string, unknown> } | { kind: "error"; message: string };

export interface NotesModelSource {
  info: ModelInfo;
  /** A model file to use instead of the downloaded one (tests, and trying the app before the download). */
  given?: string | undefined;
  /** The thread's file. */
  worker: string;
}

export interface NotesReaderOptions {
  /** Documentos\Four Hands\Modelos. */
  dir: () => string;
  models: Record<NotesKind, NotesModelSource>;
  fetcher: Fetch;
  ort: string | null;
  log: (entry: Record<string, unknown>) => void;
}

/** Another clip is being read. */
export const NOTES_BUSY = "busy";
/** The model has to be downloaded first, by the user. */
export const NOTES_NO_MODEL = "no-model";

export class NotesReader {
  private readonly stores = new Map<NotesKind, ModelStore>();
  private reading = false;

  constructor(private readonly options: NotesReaderOptions) {}

  private store(kind: NotesKind): ModelStore {
    let s = this.stores.get(kind);
    if (!s) this.stores.set(kind, (s = new ModelStore(this.options.dir(), this.options.models[kind].info, this.options.fetcher)));
    return s;
  }

  private modelPath(kind: NotesKind): string | null {
    const { given } = this.options.models[kind];
    if (given) return fs.existsSync(given) ? given : null;
    return this.store(kind).ready() ? this.store(kind).path : null;
  }

  model(kind: NotesKind): { ready: boolean; bytes: number } {
    return { ready: this.modelPath(kind) !== null, bytes: this.options.models[kind].info.bytes };
  }

  get busy(): boolean {
    return this.reading;
  }

  async download(kind: NotesKind, progress: (p: ModelProgress) => void): Promise<{ ok: boolean; error?: string; cancelled?: boolean }> {
    const started = Date.now();
    try {
      await this.store(kind).download(progress);
      this.options.log({ type: "notes_model", kind, ok: true, ms: Date.now() - started });
      return { ok: true };
    } catch (e) {
      const error = e instanceof Error ? e.message : String(e);
      this.options.log({ type: "notes_model", kind, ok: false, error });
      return error === "cancelled" ? { ok: false, cancelled: true } : { ok: false, error };
    }
  }

  cancelDownload(): void {
    for (const s of this.stores.values()) s.cancel();
  }

  /** The notes in `seconds` of a WAV from `offset`, in seconds from there. `progress` goes from 0 to 1. */
  async read(kind: NotesKind, wav: string, offset: number, seconds: number, progress: (done: number) => void): Promise<ReadNotesResult> {
    if (this.reading) return { ok: false, error: NOTES_BUSY };
    const model = this.modelPath(kind);
    if (!model) return { ok: false, error: NOTES_NO_MODEL };
    this.reading = true;
    removeLeftovers();
    const started = Date.now();
    try {
      const { result, detail } = await this.run(this.options.models[kind].worker, { model, wav, offset, seconds, ort: this.options.ort }, progress);
      const said = result.ok ? { tracks: result.tracks.map((t) => [t.instrument, t.notes.length]) } : { error: result.error };
      this.options.log({ type: "clip_notes", kind, ok: result.ok, seconds, ms: Date.now() - started, ...said, ...detail });
      return result;
    } finally {
      removeLeftovers();
      this.reading = false;
    }
  }

  private run(file: string, job: NotesJob, progress: (done: number) => void): Promise<{ result: ReadNotesResult; detail?: Record<string, unknown> }> {
    return new Promise((resolve) => {
      const worker = new Worker(file, { workerData: job });
      let settled = false;
      const end = (result: ReadNotesResult, detail?: Record<string, unknown>) => {
        if (settled) return;
        settled = true;
        // Once the thread is gone, so the files it left can be taken away.
        void worker.terminate().then(() => resolve({ result, ...(detail ? { detail } : {}) }));
      };
      worker.on("message", (m: NotesMessage) => {
        if (m.kind === "progress") progress(m.done);
        else if (m.kind === "done") end({ ok: true, tracks: m.tracks }, m.detail);
        else end({ ok: false, error: m.message });
      });
      worker.on("error", (e) => end({ ok: false, error: e.message }));
      worker.on("exit", (code) => end({ ok: false, error: `The reading thread stopped (${code})` }));
    });
  }
}
