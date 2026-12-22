/**
 * The voice model (A5a, ESTUDIO_PISTAS_AUDIO.md, 12): SOME (openvpi, MIT), exported to ONNX with
 * its weights at half precision (the same notes as the original: PRUEBA_BASIC_PITCH.md, 8). It is
 * too big for the installer, so it is downloaded the first time the notes of a voice are asked
 * for, to Documentos\Four Hands\Modelos, and checked against its SHA-256 before it is used: a
 * file cut short or changed on the way is never loaded.
 */
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

export interface ModelInfo {
  file: string;
  url: string;
  bytes: number;
  sha256: string;
}

/** Published with the repository (release voice-model-v1), with its licence beside it. */
export const VOICE_MODEL: ModelInfo = {
  file: "some-voice-v1.onnx",
  url: "https://github.com/JavierBaal/four-hands-studio/releases/download/voice-model-v1/some-voice-v1.onnx",
  bytes: 235_896_074,
  sha256: "ce62d2bdd9df2502c618baf14b68ef2c4a02343e29977b43e2856cec88b30520",
};

export interface ModelProgress {
  done: number;
  total: number;
}

/** Fetching a URL as a stream of bytes (Electron's `net.fetch` in the app, a fake in the tests). */
export type Fetch = (url: string, init: { signal: AbortSignal }) => Promise<{ ok: boolean; status: number; headers: { get(name: string): string | null }; body: ReadableStream<Uint8Array> | null }>;

/** One model of the folder. The voice's and the instruments' (instrument/model-file.ts) each have theirs. */
export class ModelStore {
  private downloading: { promise: Promise<void>; abort: AbortController } | null = null;

  constructor(
    private readonly dir: string,
    private readonly info: ModelInfo,
    private readonly fetcher: Fetch,
  ) {}

  get path(): string {
    return path.join(this.dir, this.info.file);
  }

  /**
   * Whether the model is there. Its size is checked here, its SHA-256 when it was downloaded:
   * the file is only renamed into place once the whole download matched.
   */
  ready(): boolean {
    try {
      return fs.statSync(this.path).size === this.info.bytes;
    } catch {
      return false;
    }
  }

  /** Downloads the model once; a second call while it downloads waits for the same download. */
  download(progress: (p: ModelProgress) => void): Promise<void> {
    if (this.ready()) return Promise.resolve();
    if (this.downloading) return this.downloading.promise;
    const abort = new AbortController();
    const promise = this.fetchTo(abort.signal, progress).finally(() => {
      this.downloading = null;
    });
    this.downloading = { promise, abort };
    return promise;
  }

  cancel(): void {
    this.downloading?.abort.abort();
  }

  private async fetchTo(signal: AbortSignal, progress: (p: ModelProgress) => void): Promise<void> {
    fs.mkdirSync(this.dir, { recursive: true });
    const part = `${this.path}.part`;
    const total = this.info.bytes;
    const hash = createHash("sha256");
    let done = 0;
    const out = fs.createWriteStream(part);
    const closed = new Promise<void>((resolve, reject) => {
      out.on("close", resolve);
      out.on("error", reject);
    });
    try {
      const res = await this.fetcher(this.info.url, { signal });
      if (!res.ok || !res.body) throw new Error(`The download failed (${res.status})`);
      progress({ done, total });
      const reader = res.body.getReader();
      let last = 0;
      for (;;) {
        const { done: end, value } = await reader.read();
        if (end) break;
        hash.update(value);
        done += value.byteLength;
        if (!out.write(value)) await new Promise<void>((r) => out.once("drain", () => r()));
        // Progress about every megabyte, not for every packet.
        if (done - last >= 1_000_000) {
          last = done;
          progress({ done, total });
        }
      }
      out.end();
      await closed;
      if (done !== total || hash.digest("hex") !== this.info.sha256) throw new Error("The downloaded model is not the expected one");
      fs.renameSync(part, this.path);
      progress({ done, total });
    } catch (e) {
      out.destroy();
      await closed.catch(() => {});
      fs.rmSync(part, { force: true });
      throw signal.aborted ? new Error("cancelled") : e;
    }
  }
}
