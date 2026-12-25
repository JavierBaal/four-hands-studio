/**
 * A WAV of the audio folder backwards (FX5, «Invertir»; docs/audio-engine.md, 18): the same samples,
 * from the last to the first, in a new file. It moves whole frames and never reads them, so it is
 * exact in any format, and it goes by pieces: a stem of a song is about 90 MB.
 */
import fs from "node:fs";
import path from "node:path";

/** What is read and written at a time: some 2 ms of work between one breath of the app and the next. */
const PIECE = 1 << 20;
const PCM = 1;
const FLOAT = 3;
const EXTENSIBLE = 0xfffe;

interface Shape {
  /** The format chunk as it came. */
  fmt: Buffer;
  /** Bytes of a sample of every channel. */
  frame: number;
  at: number;
  size: number;
}

async function shapeOf(file: fs.promises.FileHandle): Promise<Shape> {
  const { size: total } = await file.stat();
  const head = Buffer.alloc(12);
  await file.read(head, 0, 12, 0);
  const kind = head.toString("latin1", 0, 4);
  if ((kind !== "RIFF" && kind !== "RF64") || head.toString("latin1", 8, 12) !== "WAVE") throw new Error("Not a WAV file");
  let fmt: Buffer | null = null;
  const chunk = Buffer.alloc(8);
  for (let at = 12; at + 8 <= total; ) {
    await file.read(chunk, 0, 8, at);
    const id = chunk.toString("latin1", 0, 4);
    const size = chunk.readUInt32LE(4);
    if (id === "fmt " && size >= 16 && size < 1000) {
      fmt = Buffer.alloc(size);
      await file.read(fmt, 0, size, at + 8);
    } else if (id === "data") {
      if (!fmt) break;
      const tag = fmt.readUInt16LE(0);
      const format = tag === EXTENSIBLE && size >= 26 && fmt.length >= 26 ? fmt.readUInt16LE(24) : tag;
      const frame = fmt.readUInt16LE(12);
      if ((format !== PCM && format !== FLOAT) || !frame) throw new Error(`A WAV format that cannot be turned round: ${format}`);
      // A size its writer never filled, or past 4 GB: what is there.
      const there = Math.min(size, total - at - 8);
      return { fmt, frame, at: at + 8, size: there - (there % frame) };
    }
    at += 8 + size + (size & 1);
  }
  throw new Error("A WAV file without its format or its data");
}

/** The new file only takes its name when it is whole, so half a copy is never played. */
export async function reverseWav(source: string, target: string, progress: (done: number) => void = () => {}, signal?: AbortSignal): Promise<void> {
  await fs.promises.mkdir(path.dirname(target), { recursive: true });
  const part = `${target}.part`;
  const from = await fs.promises.open(source, "r");
  try {
    const { fmt, frame, at, size } = await shapeOf(from);
    const to = await fs.promises.open(part, "w");
    try {
      const pad = fmt.length & 1;
      const head = Buffer.alloc(12 + 8 + fmt.length + pad + 8);
      if (head.length - 8 + size + (size & 1) > 0xffffffff) throw new Error("A WAV file too long to turn round");
      head.write("RIFF", 0, "latin1");
      head.writeUInt32LE(head.length - 8 + size + (size & 1), 4);
      head.write("WAVEfmt ", 8, "latin1");
      head.writeUInt32LE(fmt.length, 16);
      fmt.copy(head, 20);
      head.write("data", 20 + fmt.length + pad, "latin1");
      head.writeUInt32LE(size, 24 + fmt.length + pad);
      await to.write(head, 0, head.length, 0);
      const step = Math.max(frame, PIECE - (PIECE % frame));
      const read = Buffer.allocUnsafe(step);
      const out = Buffer.allocUnsafe(step);
      let written = 0;
      while (written < size) {
        signal?.throwIfAborted();
        const n = Math.min(step, size - written);
        let got = 0;
        while (got < n) {
          const { bytesRead } = await from.read(read, got, n - got, at + size - written - n + got);
          if (!bytesRead) throw new Error("The audio could not be read whole");
          got += bytesRead;
        }
        for (let a = 0, b = n - frame; a < n; a += frame, b -= frame) for (let k = 0; k < frame; k++) out[a + k] = read[b + k]!;
        await to.write(out, 0, n, head.length + written);
        written += n;
        progress(written / size);
      }
      if (size & 1) await to.write(Buffer.alloc(1), 0, 1, head.length + size);
    } finally {
      await to.close();
    }
    signal?.throwIfAborted();
    await fs.promises.rename(part, target);
  } catch (e) {
    await fs.promises.rm(part, { force: true }).catch(() => {});
    throw e;
  } finally {
    await from.close();
  }
}
