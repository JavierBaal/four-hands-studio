/**
 * The stretched copies of the audio folder (A4a, ESTUDIO_PISTAS_AUDIO.md, 14.2; docs/audio-engine.md,
 * 18): `Documentos\Four Hands\Audio\Ajustados`. The window says which ones the song needs now; this
 * asks the engine for the ones that are missing, stops the ones nobody needs any more (a tempo that
 * went on changing) and tells the window how each is. The originals are never touched, and a copy
 * can be deleted at any time: it is made again when a song needs it.
 *
 * A clip that plays backwards (FX5) has a copy too. Turning the samples round needs no engine; one
 * that also changes its tempo or its key is stretched first, forwards, and turned round afterwards:
 * the stretch looks for where each sound starts, and backwards there are only ends.
 */
import fs from "node:fs";
import path from "node:path";
import { type FitState, type FitWanted, isFittedFile, isSteady } from "../shared/clip-fit.js";
import { reverseWav } from "./wav-reverse.js";

/** The engine's half: `source` stretched by `map` and moved `semitones` to the new file `target` (Link.cpp, "audioStretch"). */
export type StretchJob = (source: string, target: string, how: Pick<FitWanted, "map" | "semitones">, progress: (done: number) => void, cancelled: AbortSignal) => Promise<{ ok: boolean; error?: string; ms?: number }>;

export interface AudioFitterOptions {
  dir: string;
  /** The path of an original, or null when it is not in the folder. */
  original: (file: string) => string | null;
  job: StretchJob;
  /** Every copy of the last `want`, whenever one changes. */
  onChange: (states: Record<string, FitState>) => void;
  log: (entry: Record<string, unknown>) => void;
  now?: () => number;
}

const DAY = 24 * 3600 * 1000;
/** A copy nobody has used for this long goes. */
export const FITTED_DAYS = 30;
/** And the oldest ones go while they take more than this (a stem of a song is about 90 MB). */
export const FITTED_BYTES = 10e9;
/** What is left of a copy whose making was cut short (the app closed): never played. */
const LEFTOVER = /\.(part|forwards\.wav)$/;

/** The same stretch, told of the file as it was recorded: `map` tells it of the file turned round. */
export function forwardsMap(map: FitWanted["map"]): FitWanted["map"] {
  const [length, total] = map.at(-1)!;
  return map.map(([a, b]) => [length - a, total - b] as [number, number]).reverse();
}

export class AudioFitter {
  private readonly states = new Map<string, FitState>();
  private readonly running = new Map<string, AbortController>();
  private wanted = new Map<string, FitWanted>();

  constructor(private readonly options: AudioFitterOptions) {}

  path(name: string): string {
    return path.join(this.options.dir, path.basename(name));
  }

  has(name: string): boolean {
    return isFittedFile(name) && fs.existsSync(this.path(name));
  }

  /** What the song needs now, in place of what it needed before. */
  want(list: readonly FitWanted[]): Record<string, FitState> {
    this.wanted = new Map(list.filter((w) => isFittedFile(w.name)).map((w) => [w.name, w]));
    for (const [name, abort] of this.running) if (!this.wanted.has(name)) abort.abort();
    for (const name of [...this.states.keys()]) if (!this.wanted.has(name)) this.states.delete(name);
    for (const w of this.wanted.values()) this.ensure(w);
    return this.current();
  }

  private ensure(w: FitWanted): void {
    if (this.has(w.name)) {
      if (this.states.get(w.name)?.state !== "ready") {
        this.states.set(w.name, { state: "ready" });
        // Used now: the clean-up goes by this date.
        const now = new Date(this.options.now?.() ?? Date.now());
        fs.promises.utimes(this.path(w.name), now, now).catch(() => {});
      }
      return;
    }
    // One that failed is tried again when the song needs it anew, not on every edit.
    if (this.running.has(w.name) || this.states.get(w.name)?.state === "failed") return;
    const source = this.options.original(w.file);
    if (!source) {
      this.states.set(w.name, { state: "failed", error: "That audio is not in the audio folder" });
      return;
    }
    this.states.set(w.name, { state: "working", done: 0 });
    void this.make(w, source);
  }

  /** The engine started again: what it could not finish is asked for again. */
  retry(): void {
    let any = false;
    for (const w of this.wanted.values()) {
      if (this.states.get(w.name)?.state !== "failed") continue;
      this.states.delete(w.name);
      this.ensure(w);
      any = true;
    }
    if (any) this.options.onChange(this.current());
  }

  private async make(w: FitWanted, source: string): Promise<void> {
    const abort = new AbortController();
    this.running.set(w.name, abort);
    let result: Awaited<ReturnType<StretchJob>>;
    try {
      result = await this.copy(w, source, (done) => this.say(w.name, { state: "working", done }), abort.signal);
    } catch (e) {
      result = { ok: false, error: e instanceof Error ? e.message : String(e) };
    }
    this.running.delete(w.name);
    const seconds = w.map.at(-1)![0];
    if (abort.signal.aborted && !result.ok) {
      this.options.log({ type: "clip_fit", name: w.name, cancelled: true });
      // Needed again while it was stopping (an undo): from the start.
      if (this.wanted.has(w.name)) {
        this.states.delete(w.name);
        this.ensure(this.wanted.get(w.name)!);
        this.options.onChange(this.current());
      }
      return;
    }
    this.options.log({ type: "clip_fit", name: w.name, ok: result.ok, seconds, ratio: Math.round((w.map.at(-1)![1] / seconds) * 1e4) / 1e4, points: w.map.length, semitones: w.semitones, ...(w.reverse ? { reverse: true } : {}), ms: result.ms, ...(result.ok ? {} : { error: result.error }) });
    this.say(w.name, result.ok ? { state: "ready" } : { state: "failed", error: result.error || "The engine could not adjust it" });
  }

  private async copy(w: FitWanted, source: string, progress: (done: number) => void, signal: AbortSignal): Promise<Awaited<ReturnType<StretchJob>>> {
    const target = this.path(w.name);
    if (!w.reverse) return this.options.job(source, target, w, progress, signal);
    const started = performance.now();
    const ms = () => Math.round(performance.now() - started);
    // One speed all along and the same semitones: turned round it is the copy a clip that goes forwards plays.
    const even = w.map.length === 2;
    if (isSteady(w) && !w.semitones) {
      await reverseWav(source, target, progress, signal);
      return { ok: true, ms: ms() };
    }
    const twin = w.name.replace(/r\.wav$/, ".wav");
    if (even && this.has(twin)) {
      await reverseWav(this.path(twin), target, progress, signal);
      return { ok: true, ms: ms() };
    }
    const forwards = target.replace(/\.wav$/, ".forwards.wav");
    try {
      const made = await this.options.job(source, forwards, { map: forwardsMap(w.map), semitones: w.semitones }, (done) => progress(done * 0.95), signal);
      if (!made.ok) return made;
      await reverseWav(forwards, target, (done) => progress(0.95 + done * 0.05), signal);
      return { ok: true, ms: ms() };
    } finally {
      await fs.promises.rm(forwards, { force: true }).catch(() => {});
    }
  }

  private say(name: string, state: FitState): void {
    if (!this.wanted.has(name)) return;
    this.states.set(name, state);
    this.options.onChange(this.current());
  }

  current(): Record<string, FitState> {
    return Object.fromEntries(this.states);
  }

  /** At the start of the app: the copies nobody uses go. Never one the open song needs. */
  async clean(): Promise<void> {
    const now = this.options.now?.() ?? Date.now();
    let names: string[];
    try {
      names = await fs.promises.readdir(this.options.dir);
    } catch {
      return;
    }
    for (const name of names.filter((n) => LEFTOVER.test(n))) {
      const s = await fs.promises.stat(this.path(name)).catch(() => null);
      // One being made now is newer.
      if (s && now - s.mtimeMs > DAY) await fs.promises.rm(this.path(name), { force: true }).catch(() => {});
    }
    const files: Array<{ name: string; used: number; bytes: number }> = [];
    for (const name of names.filter(isFittedFile)) {
      const s = await fs.promises.stat(this.path(name)).catch(() => null);
      if (s) files.push({ name, used: s.mtimeMs, bytes: s.size });
    }
    files.sort((a, b) => b.used - a.used);
    let kept = 0;
    let gone = 0;
    for (const f of files) {
      kept += f.bytes;
      if (this.wanted.has(f.name) || (now - f.used < FITTED_DAYS * DAY && kept <= FITTED_BYTES)) continue;
      kept -= f.bytes;
      gone += f.bytes;
      await fs.promises.rm(this.path(f.name), { force: true }).catch(() => {});
    }
    if (gone) this.options.log({ type: "clip_fit_clean", bytes: gone });
  }
}
