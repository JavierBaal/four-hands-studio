/**
 * What the transcriber was "thinking" at every moment and key (A5b): 368 numbers per 20 ms frame
 * and key, which the two models after it read at each note. That is about three megabytes per
 * second of audio for each of the three averages kept, so they are held at half precision and, in
 * a long recording, in a temporary file instead of in memory: the network runs only once.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { HALF, toHalf } from "./numbers.js";

/** Numbers per frame and key. */
export const DEPTH = 368;
/** Keys the model hears: A0 to C8. */
export const KEYS = 88;
/** Frames written together. Within a block a key's frames follow each other, as notes read them. */
const BLOCK = 100;

export interface TapStore {
  /** Adds `DEPTH` numbers per frame of key `key`, frames `from` to `to`, into `sum`. */
  addTo(sum: Float64Array, key: number, from: number, to: number): void;
}

/** Where the finished blocks go. */
interface Blocks {
  write(block: number, data: Uint16Array): void;
  read(block: number, from: number, length: number): Uint16Array;
  close(): void;
}

function inMemory(): Blocks {
  const kept: Uint16Array[] = [];
  return {
    write: (i, data) => void (kept[i] = data.slice()),
    read: (i, from, length) => kept[i]!.subarray(from, from + length),
    close: () => void (kept.length = 0),
  };
}

/** The process is in the name, to know later whose they were. */
const TEMP = "four-hands-notes-";

/**
 * Takes away the temporary files of readings that were cut short (the app closed, the thread
 * ended): they are over a gigabyte each. Those of another app still open stay. To be called with
 * no reading under way.
 */
export function removeLeftovers(): void {
  const alive = (pid: number) => {
    try {
      process.kill(pid, 0);
      return true;
    } catch (e) {
      return (e as NodeJS.ErrnoException).code === "EPERM";
    }
  };
  try {
    for (const name of fs.readdirSync(os.tmpdir())) {
      if (!name.startsWith(TEMP)) continue;
      const pid = Number(name.slice(TEMP.length).split("-")[0]);
      if (pid === process.pid || !alive(pid)) fs.rmSync(path.join(os.tmpdir(), name), { recursive: true, force: true });
    }
  } catch {
    // Someone holds it, or there is no reading the folder: it is only tidying.
  }
}

function inFile(): Blocks {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `${TEMP}${process.pid}-`));
  const fd = fs.openSync(path.join(dir, "notes.tmp"), "w+");
  const size = BLOCK * KEYS * DEPTH * 2;
  let buf = Buffer.alloc(BLOCK * DEPTH * 2);
  const all = (n: number, step: (done: number) => number) => {
    for (let done = 0; done < n; ) {
      const k = step(done);
      if (k <= 0) throw new Error("The temporary file of the notes was cut short");
      done += k;
    }
  };
  return {
    write(i, data) {
      const b = Buffer.from(data.buffer, data.byteOffset, data.byteLength);
      all(b.length, (d) => fs.writeSync(fd, b, d, b.length - d, i * size + d));
    },
    read(i, from, length) {
      const n = length * 2;
      if (buf.length < n) buf = Buffer.alloc(n);
      all(n, (d) => fs.readSync(fd, buf, d, n - d, i * size + from * 2 + d));
      return new Uint16Array(buf.buffer, buf.byteOffset, length);
    },
    close() {
      fs.closeSync(fd);
      fs.rmSync(dir, { recursive: true, force: true });
    },
  };
}

/**
 * The weighted average of the windows' states. Windows come in order, so a frame before the
 * current window's first is final: it is divided by its weights and stored, and only the frames
 * the windows are still touching are kept in full.
 */
export class TapAverage implements TapStore {
  private readonly blocks: Blocks;
  private readonly live: Float32Array;
  private readonly liveBlocks: number;
  /** First block still being added to. */
  private base = 0;

  constructor(
    private readonly frames: number,
    windowFrames: number,
    file: boolean,
  ) {
    this.liveBlocks = Math.ceil(windowFrames / BLOCK) + 1;
    this.live = new Float32Array(this.liveBlocks * BLOCK * KEYS * DEPTH);
    this.blocks = file ? inFile() : inMemory();
  }

  /**
   * Adds the frames `a` to `b` of the song, which are the window's from `skip`. `state` is the
   * network's own order: numbers, then frames, then keys. `weights` are the window's.
   */
  add(state: Float32Array, a: number, b: number, skip: number, weights: Float32Array, sum: Float32Array): void {
    this.finishBefore(a, sum);
    const windowFrames = weights.length;
    // The least processed state has a few lanes above the last key, which nobody reads.
    const keys = state.length / (DEPTH * windowFrames);
    const L = this.live;
    // Frame by frame: the numbers of a frame and key are written side by side, so this order is
    // several times faster than the network's own.
    for (let t = a; t < b; t++) {
      const w = weights[t - a + skip]!;
      const block = Math.floor(t / BLOCK);
      const at = ((block % this.liveBlocks) * KEYS * BLOCK + (t - block * BLOCK)) * DEPTH;
      for (let c = 0; c < DEPTH; c++) {
        const row = (c * windowFrames + (t - a + skip)) * keys;
        for (let l = 0, out = at + c; l < KEYS; l++, out += BLOCK * DEPTH) L[out] = L[out]! + state[row + l]! * w;
      }
    }
  }

  /** Stores the blocks that end at or before frame `t`: no later window reaches them. */
  private finishBefore(t: number, sum: Float32Array): void {
    while ((this.base + 1) * BLOCK <= t && this.base * BLOCK < this.frames) this.finishBlock(sum);
  }

  private finishBlock(sum: Float32Array): void {
    const size = BLOCK * KEYS * DEPTH;
    const at = (this.base % this.liveBlocks) * size;
    const out = new Uint16Array(size);
    for (let i = 0; i < BLOCK; i++) {
      const t = this.base * BLOCK + i;
      if (t >= this.frames) break;
      const ws = Math.max(sum[t]!, 1e-6);
      for (let l = 0; l < KEYS; l++) {
        const row = (l * BLOCK + i) * DEPTH;
        for (let c = 0; c < DEPTH; c++) out[row + c] = toHalf(this.live[at + row + c]! / ws);
      }
    }
    this.live.fill(0, at, at + size);
    this.blocks.write(this.base, out);
    this.base++;
  }

  /** After the last window. */
  finish(sum: Float32Array): void {
    while (this.base * BLOCK < this.frames) this.finishBlock(sum);
  }

  addTo(sum: Float64Array, key: number, from: number, to: number): void {
    for (let t = from; t < to; ) {
      const block = Math.floor(t / BLOCK);
      const end = Math.min(to, (block + 1) * BLOCK);
      const n = end - t;
      const data = this.blocks.read(block, (key * BLOCK + (t - block * BLOCK)) * DEPTH, n * DEPTH);
      for (let i = 0, k = 0; i < n; i++) for (let c = 0; c < DEPTH; c++, k++) sum[c] = sum[c]! + HALF[data[k]!]!;
      t = end;
    }
  }

  close(): void {
    this.blocks.close();
  }
}
