import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { reverseWav } from "./wav-reverse.js";
import { readWavMono } from "./voice/wav.js";

let dir: string;
beforeEach(() => void (dir = fs.mkdtempSync(path.join(os.tmpdir(), "fh-back-"))));
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

/** A WAV of `frames` frames of `bytes` per sample; what comes before and after the audio is there to be left out. */
function wav(frames: number, channels: number, bytes: number, { format = 1, extra = true, size = frames * channels * bytes } = {}) {
  const frame = channels * bytes;
  const fmt = Buffer.alloc(24);
  fmt.write("fmt ", 0, "latin1");
  fmt.writeUInt32LE(16, 4);
  fmt.writeUInt16LE(format, 8);
  fmt.writeUInt16LE(channels, 10);
  fmt.writeUInt32LE(48000, 12);
  fmt.writeUInt32LE(48000 * frame, 16);
  fmt.writeUInt16LE(frame, 20);
  fmt.writeUInt16LE(bytes * 8, 22);
  const data = Buffer.alloc(frames * frame);
  for (let i = 0; i < data.length; i++) data[i] = (i * 31 + (i >> 8)) & 0xff;
  const junk = extra ? Buffer.concat([Buffer.from("LIST"), Buffer.from([3, 0, 0, 0]), Buffer.from("abc\0")]) : Buffer.alloc(0);
  const head = Buffer.alloc(8);
  head.write("data", 0, "latin1");
  head.writeUInt32LE(size, 4);
  const body = Buffer.concat([Buffer.from("WAVE"), junk, fmt, head, data, data.length & 1 ? Buffer.alloc(1) : Buffer.alloc(0), junk]);
  const riff = Buffer.alloc(8);
  riff.write("RIFF", 0, "latin1");
  riff.writeUInt32LE(body.length, 4);
  const file = path.join(dir, "a.wav");
  fs.writeFileSync(file, Buffer.concat([riff, body]));
  return { file, data, frame };
}
const backwards = (data: Buffer, frame: number) => Buffer.concat(Array.from({ length: data.length / frame }, (_, i) => data.subarray(data.length - (i + 1) * frame, data.length - i * frame)));

describe("a WAV backwards (FX5)", () => {
  it("has the same samples from the last to the first, whatever its format", async () => {
    for (const [channels, bytes] of [[2, 3], [1, 2], [2, 4], [1, 3]] as const) {
      const { file, data, frame } = wav(1001, channels, bytes);
      const out = path.join(dir, "Ajustados", `b${channels}${bytes}.wav`);
      await reverseWav(file, out);
      const made = fs.readFileSync(out);
      expect(made.length).toBe(44 + data.length + (data.length & 1));
      expect(made.readUInt32LE(4)).toBe(made.length - 8);
      expect(made.subarray(44, 44 + data.length).equals(backwards(data, frame))).toBe(true);
      expect(Array.from(readWavMono(made).samples)).toEqual(Array.from(readWavMono(fs.readFileSync(file)).samples).reverse());
    }
  });

  it("goes by pieces, and twice gives back the first", async () => {
    const { file, data } = wav(500_000, 2, 3);
    const done: number[] = [];
    const back = path.join(dir, "b.wav");
    await reverseWav(file, back, (d) => done.push(d));
    expect(done.length).toBeGreaterThan(2);
    expect(done.at(-1)).toBe(1);
    await reverseWav(back, path.join(dir, "c.wav"));
    expect(fs.readFileSync(path.join(dir, "c.wav")).subarray(44, 44 + data.length).equals(data)).toBe(true);
  });

  it("leaves nothing behind when it is stopped or the file is not one it can turn", async () => {
    const abort = new AbortController();
    const out = path.join(dir, "b.wav");
    const { file } = wav(500_000, 2, 3);
    await expect(reverseWav(file, out, () => abort.abort(), abort.signal)).rejects.toThrow();
    fs.writeFileSync(path.join(dir, "no.wav"), "hello there, no audio");
    await expect(reverseWav(path.join(dir, "no.wav"), out)).rejects.toThrow(/Not a WAV/);
    await expect(reverseWav(wav(10, 2, 3, { format: 2 }).file, out)).rejects.toThrow(/cannot be turned/);
    expect(fs.readdirSync(dir).sort()).toEqual(["a.wav", "no.wav"]);
  });

  it("takes what is there when the size was never written", async () => {
    const { file, data, frame } = wav(100, 2, 2, { extra: false, size: 0xffffffff });
    const out = path.join(dir, "b.wav");
    await reverseWav(file, out);
    expect(fs.readFileSync(out).subarray(44).equals(backwards(data, frame))).toBe(true);
  });
});
