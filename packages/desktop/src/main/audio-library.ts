/**
 * The audio folder (ESTUDIO_PISTAS_AUDIO.md, 3.3; docs/architecture.md, 9): every file added to an
 * audio track is kept once, by its content, in `Documentos\Four Hands\Audio`, so a song does not
 * depend on where the original was, and the same file added twice (or in two songs) is stored once.
 *
 * A WAV is copied as it is; anything else (MP3, Ogg, FLAC, AIFF) is decoded to WAV once by the
 * engine, because a WAV can be read from any point at once and an MP3 cannot (PRUEBA_AUDIO_MOTOR.md).
 * Next to each file: its waveform (`.peaks`, one byte per 10 ms) and what it is (`.json`).
 */
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { AddedAudio } from "../shared/protocol.js";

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


interface Meta {
  name: string;
  seconds: number;
  rate: number;
  channels: number;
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
  ) {}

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
      const id = await contentId(source);
      const file = `${id}.wav`;
      const wav = this.wavPath(file);
      const peaks = this.peaksPath(file);
      const known = await this.readMeta(id);
      if (known && fs.existsSync(wav) && fs.existsSync(peaks)) {
        progress(1);
        return { ok: true, file, name, length: known.seconds, rate: known.rate, channels: known.channels };
      }
      await fs.promises.mkdir(this.dir, { recursive: true });
      const isWav = path.extname(source).toLowerCase() === ".wav";
      if (isWav) await fs.promises.copyFile(source, wav);
      const done = await this.job(isWav ? wav : source, isWav ? "" : wav, peaks, progress);
      if (!done.ok) {
        if (isWav) await fs.promises.rm(wav, { force: true });
        return { ok: false, name, error: done.error || "The engine could not read the file" };
      }
      const meta: Meta = { name, seconds: done.seconds, rate: done.rate, channels: done.channels };
      await fs.promises.writeFile(this.metaPath(id), JSON.stringify(meta, null, 2));
      progress(1);
      return { ok: true, file, name, length: done.seconds, rate: done.rate, channels: done.channels };
    } catch (e) {
      return { ok: false, name, error: e instanceof Error ? e.message : String(e) };
    }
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
