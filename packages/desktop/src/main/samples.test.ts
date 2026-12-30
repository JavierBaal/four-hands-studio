import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import type { SampleFacts, SamplesChange } from "../shared/samples.js";
import { SampleIndex, wavSeconds } from "./samples.js";

let root: string;
let folders: string[];
let heard: string[];
let last: SamplesChange;
const made: SampleIndex[] = [];

function wav(seconds: number): Buffer {
  const rate = 8000;
  const data = Math.round(seconds * rate) * 2;
  const b = Buffer.alloc(44 + data);
  b.write("RIFF", 0, "latin1"), b.writeUInt32LE(36 + data, 4), b.write("WAVEfmt ", 8, "latin1"), b.writeUInt32LE(16, 16), b.writeUInt16LE(1, 20), b.writeUInt16LE(1, 22);
  b.writeUInt32LE(rate, 24), b.writeUInt32LE(rate * 2, 28), b.writeUInt16LE(2, 32), b.writeUInt16LE(16, 34), b.write("data", 36, "latin1"), b.writeUInt32LE(data, 40);
  return b;
}
const put = (rel: string, seconds = 4) => {
  const file = path.join(root, rel);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, wav(seconds));
  return file;
};
const index = (hear?: (f: string) => Promise<SampleFacts>) => {
  const i = new SampleIndex({
    file: path.join(root, "data", "samples.json"),
    folders: () => folders,
    stars: () => [],
    hear: async (f) => {
      heard.push(path.basename(f));
      return hear ? hear(f) : { seconds: 4, tempo: { bpm: 120, loop: true }, notes: null, shape: "AA==" };
    },
    onChange: (c) => (last = c),
    tellMs: 1,
    saveMs: 1,
  });
  made.push(i);
  return i;
};
const until = async (ok: () => boolean) => {
  for (let i = 0; i < 300 && !ok(); i++) await new Promise((r) => setTimeout(r, 10));
  expect(ok()).toBe(true);
};

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "fh-samples-"));
  folders = [path.join(root, "A")];
  heard = [];
});
afterEach(async () => {
  for (const i of made.splice(0)) await i.stop();
  fs.rmSync(root, { recursive: true, force: true });
});

it("finds the audio of the folders inside, and leaves out what is not audio", async () => {
  put("A/uno/dos/tres/loop_120_Am.wav", 8);
  put("A/uno/._loop.wav");
  put("A/__MACOSX/x.wav");
  fs.writeFileSync(path.join(root, "A", "nota.txt"), "x");
  const i = index();
  await i.start();
  expect(i.all().samples).toMatchObject([{ name: "loop_120_Am", dir: path.join("uno", "dos", "tres"), seconds: 8, bpm: 120 }]);
});

it("listens in the background to what the names do not say, once, and remembers it", async () => {
  put("A/loop_120_Am.wav", 8);
  put("A/misterio.wav");
  const i = index();
  await i.start();
  await until(() => i.state().pending === 0 && heard.length === 1);
  expect(heard).toEqual(["misterio.wav"]);
  await i.stop();
  const again = index();
  await again.start();
  expect(again.all().samples.find((s) => s.name === "misterio")).toMatchObject({ bpm: 120, bpmFrom: "heard" });
  await new Promise((r) => setTimeout(r, 30));
  expect(heard).toEqual(["misterio.wav"]);
});

it("keeps what it knew of a disk that is not there, and never writes in the folders", async () => {
  const file = put("A/misterio.wav");
  const before = fs.readdirSync(path.join(root, "A"));
  const i = index();
  await i.start();
  await until(() => heard.length === 1 && i.state().pending === 0);
  fs.renameSync(path.join(root, "A"), path.join(root, "fuera"));
  await i.refresh();
  expect(i.state().folders).toEqual([{ path: folders[0], count: 0, missing: true }]);
  fs.renameSync(path.join(root, "fuera"), path.join(root, "A"));
  await i.refresh();
  expect(i.get(file)).toMatchObject({ bpm: 120 });
  expect(heard).toHaveLength(1);
  expect(fs.readdirSync(path.join(root, "A"))).toEqual(before);
});

it("goes on when a file cannot be read, and listens again to one that changed", async () => {
  const file = put("A/a.wav");
  put("A/b.wav");
  const i = index(async (f) => {
    if (f.endsWith("b.wav")) throw new Error("roto");
    return { seconds: 4, tempo: null, notes: null, shape: "AA==" };
  });
  await i.start();
  await until(() => heard.length === 2 && i.state().pending === 0);
  fs.writeFileSync(file, wav(6));
  await i.refresh();
  await until(() => heard.filter((h) => h === "a.wav").length === 2);
});

it("tells the window what changed", async () => {
  put("A/a.wav");
  const i = index();
  await i.start();
  i.look([path.join(root, "A", "a.wav")]);
  await until(() => !!i.all().samples[0]?.shape && !!last);
  await until(() => last.samples.some((s) => s.shape === "AA=="));
});

it("reads the length of a WAV from its header, and nothing from a broken one", async () => {
  expect(await wavSeconds(put("A/x.wav", 2.5))).toBeCloseTo(2.5);
  const bad = path.join(root, "bad.wav");
  fs.writeFileSync(bad, "RIFF");
  expect(await wavSeconds(bad)).toBeUndefined();
});
