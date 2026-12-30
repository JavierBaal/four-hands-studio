/**
 * The audio folder (ESTUDIO_PISTAS_AUDIO.md, 3.3; docs/architecture.md, 9): every file added to an
 * audio track is kept once, by its content, in `Documentos\Four Hands\Audio`, so a song does not
 * depend on where the original was, and the same file added twice (or in two songs) is stored once.
 *
 * A WAV is copied as it is; anything else (MP3, Ogg, FLAC, AIFF) is decoded to WAV once by the
 * engine, because a WAV can be read from any point at once and an MP3 cannot (PRUEBA_AUDIO_MOTOR.md).
 * Next to each file: its waveform (`.peaks`, one byte per 10 ms) and what it is (`.json`).
 */
import type { KeySignature } from "@fourhands/core";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { type FileFacts, type FileTempo, tempoInName } from "../shared/clip-fit.js";
import type { AddedAudio } from "../shared/protocol.js";
import { type HeardNotes, fileKey } from "../shared/clip-key.js";
import type { Said } from "./tempo/clip-memory.js";
import type { HeardFile } from "./tempo/listen-worker.js";
import type { HeardInFile } from "./tempo/tempo.js";

export type { AddedAudio } from "../shared/protocol.js";

export const AUDIO_EXTENSIONS = ["wav", "aif", "aiff", "flac", "mp3", "ogg"];

export function isAudioPath(file: string): boolean {
  return AUDIO_EXTENSIONS.includes(path.extname(file).slice(1).toLowerCase());
}

/** What the engine says of a file it prepared (Link.cpp, "audioImported"). */
export interface EngineImport {
  ok: boolean;
  error?: string;
  seconds: number;
  rate: number;
  channels: number;
}

/** The engine's half: decode `source` to `wav` (empty: only the waveform) and write `peaks`. */
export type ImportJob = (source: string, wav: string, peaks: string, progress: (done: number) => void) => Promise<EngineImport>;

/** The beat and the notes heard in a WAV of the folder (tempo/listen-worker.ts). */
export type ListenJob = (wav: string) => Promise<HeardFile>;

export interface Meta {
  name: string;
  seconds: number;
  rate: number;
  channels: number;
  /** The tempo heard in it, once it has been listened to (null: no beat). */
  heard?: HeardInFile | null;
  /** The notes heard in it (null: it has none to speak of). */
  sounds?: HeardNotes | null;
  /** The tempo and the key the user says it has. */
  said?: number | undefined;
  saidKey?: KeySignature | undefined;
}

/** The first 16 hex digits of the SHA-256 of a file's content: its name in the audio folder. */
export async function contentId(file: string): Promise<string> {
  const hash = createHash("sha256");
  await new Promise<void>((resolve, reject) => {
    fs.createReadStream(file)
      .on("data", (chunk) => hash.update(chunk))
      .on("end", () => resolve())
      .on("error", reject);
  });
  return hash.digest("hex").slice(0, 16);
}

export class AudioLibrary {
  constructor(
    readonly dir: string,
    private readonly job: ImportJob,
    private readonly listen: ListenJob = async () => ({ tempo: null, notes: null }),
  ) {}

  /**
   * A file's own tempo and key: what the user said they are, in any song; if not, what `name` says;
   * if not, what is heard in it (listened to once: all of it is kept beside the file).
   */
  async facts(file: string, name: string): Promise<FileFacts> {
    if (!this.has(file)) return { tempo: null, key: null };
    const id = path.basename(file, ".wav");
    const said = await this.saidOf(id);
    await this.notes;
    const meta = await this.readMeta(id);
    let { heard, sounds } = meta ?? {};
    if (heard === undefined || sounds === undefined) {
      try {
        const now = await this.listen(this.wavPath(file));
        [heard, sounds] = [now.tempo, now.notes];
        await this.note(id, { heard, sounds });
      } catch {
        // Not listened to: its name and the user may still say it.
      }
    }
    const named = tempoInName(name, meta?.seconds);
    const loop = named !== null || (heard?.loop ?? false);
    const tempo: FileTempo | null = said.bpm != null ? { bpm: said.bpm, from: "user", loop } : named !== null ? { bpm: named, from: "name", loop } : heard ? { bpm: heard.bpm, from: "heard", loop } : null;
    return { tempo, key: fileKey(name, sounds ?? null, said.key ?? undefined) };
  }

  /** The user set a file's tempo or key; null: they took it back, and it has the one it had before. */
  say(file: string, change: Said): void {
    const id = path.basename(file, ".wav");
    // What there was before this run, so taking it back does not lose it.
    if (!this.before.has(id)) this.before.set(id, this.readMeta(id).then((m) => ({ bpm: m?.said, key: m?.saidKey })));
    const next = Promise.all([this.before.get(id)!, this.said.get(id) ?? this.before.get(id)!]).then(([before, now]) => {
      const out = { ...now };
      if (change.bpm !== undefined) out.bpm = change.bpm ?? before.bpm;
      if (change.key !== undefined) out.key = change.key ?? before.key;
      return out;
    });
    this.said.set(id, next);
    this.notes = this.notes.then(async () => {
      const { bpm, key } = await next;
      await this.write(id, { said: bpm ?? undefined, saidKey: key ?? undefined });
    });
  }
  private readonly before = new Map<string, Promise<Said>>();
  private readonly said = new Map<string, Promise<Said>>();

  private async saidOf(id: string): Promise<Said> {
    const now = this.said.get(id);
    if (now) return now;
    const meta = await this.readMeta(id);
    return { bpm: meta?.said, key: meta?.saidKey };
  }

  /** Adds to what is kept of a file, one change after another: two at once would lose one. */
  private note(id: string, change: Partial<Meta>): Promise<void> {
    return (this.notes = this.notes.then(() => this.write(id, change)));
  }
  private async write(id: string, change: Partial<Meta>): Promise<void> {
    const meta = await this.readMeta(id);
    if (meta) await fs.promises.writeFile(this.metaPath(id), JSON.stringify({ ...meta, ...change }, null, 2)).catch(() => {});
  }
  private notes: Promise<void> = Promise.resolve();
  /** Everything noted so far is on disk. */
  settled(): Promise<void> {
    return this.notes;
  }

  /** What `add` says of a file, with its tempo and key. */
  private async added(file: string, name: string, meta: Meta): Promise<AddedAudio> {
    const { tempo, key } = await this.facts(file, name);
    return { ok: true, file, name, length: meta.seconds, rate: meta.rate, channels: meta.channels, ...(tempo ? { tempo } : {}), ...(key ? { key } : {}) };
  }

  wavPath(file: string): string {
    return path.join(this.dir, path.basename(file));
  }

  peaksPath(file: string): string {
    return path.join(this.dir, `${path.basename(file, ".wav")}.peaks`);
  }

  private metaPath(id: string): string {
    return path.join(this.dir, `${id}.json`);
  }

  /** The waveform of a file of the folder, or null when it is not there. */
  async peaks(file: string): Promise<Uint8Array | null> {
    if (!/^[\w.-]+\.wav$/.test(file)) return null;
    try {
      return new Uint8Array(await fs.promises.readFile(this.peaksPath(file)));
    } catch {
      return null;
    }
  }

  /** Whether a file of the folder is there (a song from another computer may lack it). */
  has(file: string): boolean {
    return /^[\w.-]+\.wav$/.test(file) && fs.existsSync(this.wavPath(file));
  }

  /**
   * Adds one file: copied or decoded into the folder, with its waveform. `progress` goes from 0
   * to 1. A file already in the folder (the same content) is not prepared again.
   */
  async add(source: string, progress: (done: number) => void = () => {}): Promise<AddedAudio> {
    const name = path.basename(source);
    try {
      const { file, meta } = await this.keep(source, name, progress);
      return await this.added(file, name, meta);
    } catch (e) {
      return { ok: false, name, error: e instanceof Error ? e.message : String(e) };
    }
  }

  /** The file in the folder with its waveform, not listened to: all a frozen track needs (docs/audio-engine.md, 21). */
  async keep(source: string, name: string, progress: (done: number) => void = () => {}): Promise<{ file: string; meta: Meta }> {
    const id = await contentId(source);
    const file = `${id}.wav`;
    const wav = this.wavPath(file);
    const peaks = this.peaksPath(file);
    const known = await this.readMeta(id);
    if (known && fs.existsSync(wav) && fs.existsSync(peaks)) {
      progress(1);
      return { file, meta: known };
    }
    await fs.promises.mkdir(this.dir, { recursive: true });
    const isWav = path.extname(source).toLowerCase() === ".wav";
    if (isWav) await fs.promises.copyFile(source, wav);
    const done = await this.job(isWav ? wav : source, isWav ? "" : wav, peaks, progress);
    if (!done.ok) {
      if (isWav) await fs.promises.rm(wav, { force: true });
      throw new Error(done.error || "The engine could not read the file");
    }
    const meta: Meta = { name, seconds: done.seconds, rate: done.rate, channels: done.channels };
    await fs.promises.writeFile(this.metaPath(id), JSON.stringify(meta, null, 2));
    progress(1);
    return { file, meta };
  }

  /** How long a file of the folder is; null if nothing is known of it. */
  async secondsOf(file: string): Promise<number | null> {
    return (await this.readMeta(path.basename(file, ".wav")))?.seconds ?? null;
  }

  private async readMeta(id: string): Promise<Meta | null> {
    try {
      const m = JSON.parse(await fs.promises.readFile(this.metaPath(id), "utf8")) as Meta;
      return typeof m.seconds === "number" && m.seconds > 0 ? m : null;
    } catch {
      return null;
    }
  }
}
