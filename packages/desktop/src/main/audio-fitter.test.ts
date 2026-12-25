import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { FitState } from "../shared/clip-fit.js";
import { AudioFitter, type StretchJob, forwardsMap } from "./audio-fitter.js";

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

function setup() {
  const dir = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "fh-fit-")), "Ajustados");
  dirs.push(path.dirname(dir));
  const jobs: Array<{ target: string; progress: (d: number) => void; signal: AbortSignal; end: (ok: boolean, error?: string) => void }> = [];
  const job: StretchJob = (_source, target, _how, progress, signal) =>
    new Promise((resolve) => {
      const end = (ok: boolean, error?: string) => {
        if (ok) {
          fs.mkdirSync(dir, { recursive: true });
          fs.writeFileSync(target, "wav");
        }
        resolve({ ok, ...(error ? { error } : {}) });
      };
      signal.addEventListener("abort", () => end(false, "Cancelled"));
      jobs.push({ target: path.basename(target), progress, signal, end });
    });
  const said: Array<Record<string, FitState>> = [];
  const fitter = new AudioFitter({ dir, original: (f) => (f === "gone.wav" ? null : `/audio/${f}`), job, onChange: (s) => said.push(s), log: () => {} });
  return { dir, fitter, jobs, said };
}
const want = (name: string, file = "aaaa.wav") => ({ name, file, map: [[0, 0], [10, 12]] as Array<[number, number]>, semitones: 0 });
const settle = () => new Promise((r) => setTimeout(r, 5));

describe("the stretched copies of the audio folder (A4a)", () => {
  it("makes what is missing once, says how it goes, and next time it is there", async () => {
    const { fitter, jobs, said } = setup();
    expect(fitter.want([want("aaaa-t1.wav")])).toEqual({ "aaaa-t1.wav": { state: "working", done: 0 } });
    fitter.want([want("aaaa-t1.wav")]);
    expect(jobs).toHaveLength(1);
    jobs[0]!.progress(0.4);
    expect(said.at(-1)).toEqual({ "aaaa-t1.wav": { state: "working", done: 0.4 } });
    jobs[0]!.end(true);
    await settle();
    expect(said.at(-1)).toEqual({ "aaaa-t1.wav": { state: "ready" } });
    fitter.want([]);
    expect(fitter.want([want("aaaa-t1.wav")])).toEqual({ "aaaa-t1.wav": { state: "ready" } });
    expect(jobs).toHaveLength(1);
  });

  it("a tempo that went on changing stops the copies nobody needs, and going back makes them again", async () => {
    const { fitter, jobs } = setup();
    fitter.want([want("aaaa-t1.wav")]);
    fitter.want([want("aaaa-t2.wav")]);
    expect(jobs.map((j) => [j.target, j.signal.aborted])).toEqual([["aaaa-t1.wav", true], ["aaaa-t2.wav", false]]);
    // Undone before the first one had stopped.
    fitter.want([want("aaaa-t1.wav")]);
    await settle();
    expect(jobs.map((j) => j.target)).toEqual(["aaaa-t1.wav", "aaaa-t2.wav", "aaaa-t1.wav"]);
    expect(fitter.current()).toEqual({ "aaaa-t1.wav": { state: "working", done: 0 } });
  });

  it("says why one failed, and does not try again on every edit", async () => {
    const { fitter, jobs } = setup();
    expect(fitter.want([want("gone-t1.wav", "gone.wav")])).toEqual({ "gone-t1.wav": { state: "failed", error: "That audio is not in the audio folder" } });
    fitter.want([want("aaaa-t1.wav")]);
    jobs[0]!.end(false, "disk full");
    await settle();
    expect(fitter.want([want("aaaa-t1.wav")])).toEqual({ "aaaa-t1.wav": { state: "failed", error: "disk full" } });
    expect(jobs).toHaveLength(1);
  });

  it("cleans the copies nobody has used in a month, never anything else in the folder", async () => {
    const { dir, fitter } = setup();
    fs.mkdirSync(dir, { recursive: true });
    const old = new Date(Date.now() - 40 * 24 * 3600 * 1000);
    for (const name of ["aaaa-t1.wav", "bbbb-t1.wav", "cccc-t1.wav", "mía.wav"]) fs.writeFileSync(path.join(dir, name), "x");
    // Two cut short by the app closing, and one being made now.
    for (const name of ["aaaa-t1r.wav.part", "bbbb-t1r.forwards.wav", "cccc-t1r.wav.part"]) fs.writeFileSync(path.join(dir, name), "x");
    for (const name of ["aaaa-t1.wav", "bbbb-t1.wav", "mía.wav", "aaaa-t1r.wav.part", "bbbb-t1r.forwards.wav"]) fs.utimesSync(path.join(dir, name), old, old);
    fitter.want([want("bbbb-t1.wav", "bbbb.wav")]);
    await fitter.clean();
    expect(fs.readdirSync(dir).sort()).toEqual(["bbbb-t1.wav", "cccc-t1.wav", "cccc-t1r.wav.part", "mía.wav"].sort());
  });
});

describe("the copies that go backwards (FX5)", () => {
  /** Eight-bit mono, so a sample is a byte: what the test writes is what it reads. */
  const wav = (samples: string) => {
    const b = Buffer.alloc(44 + samples.length);
    b.write("RIFF", 0);
    b.writeUInt32LE(b.length - 8, 4);
    b.write("WAVEfmt ", 8);
    b.writeUInt32LE(16, 16);
    b.writeUInt16LE(1, 20);
    b.writeUInt16LE(1, 22);
    b.writeUInt32LE(8000, 24);
    b.writeUInt32LE(8000, 28);
    b.writeUInt16LE(1, 32);
    b.writeUInt16LE(8, 34);
    b.write("data", 36);
    b.writeUInt32LE(samples.length, 40);
    b.write(samples, 44);
    return b;
  };
  function setupBack() {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "fh-back-"));
    dirs.push(root);
    const dir = path.join(root, "Ajustados");
    fs.writeFileSync(path.join(root, "aaaa.wav"), wav("abcdef"));
    const asked: Array<{ source: string; target: string; map: Array<[number, number]>; semitones: number }> = [];
    let fails = false;
    const job: StretchJob = async (source, target, how) => {
      asked.push({ source: path.basename(source), target: path.basename(target), map: how.map, semitones: how.semitones });
      if (fails) return { ok: false, error: "disk full" };
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(target, wav("aabbccddeeff"));
      return { ok: true };
    };
    const fitter = new AudioFitter({ dir, original: (f) => path.join(root, f), job, onChange: () => {}, log: () => {} });
    const read = (name: string) => fs.readFileSync(path.join(dir, name)).subarray(44).toString();
    const until = async (name: string) => {
      for (let i = 0; i < 200 && fitter.current()[name]?.state === "working"; i++) await settle();
      return fitter.current()[name];
    };
    return { dir, fitter, asked, read, until, fail: () => (fails = true) };
  }
  const back = (name: string, map: Array<[number, number]>, semitones = 0) => ({ name, file: "aaaa.wav", map, semitones, reverse: true as const });

  it("are made without the engine when nothing else changes", async () => {
    const { fitter, asked, read, until } = setupBack();
    fitter.want([back("aaaa-t10000000r.wav", [[0, 0], [6, 6]])]);
    expect(await until("aaaa-t10000000r.wav")).toEqual({ state: "ready" });
    expect(read("aaaa-t10000000r.wav")).toBe("fedcba");
    expect(asked).toEqual([]);
  });

  it("are stretched forwards first, by the same map told from the other end, and nothing is left over", async () => {
    const map: Array<[number, number]> = [[0, 0], [2, 1], [6, 12]];
    expect(forwardsMap(map)).toEqual([[0, 0], [4, 11], [6, 12]]);
    expect(forwardsMap(forwardsMap(map))).toEqual(map);
    const { dir, fitter, asked, read, until } = setupBack();
    fitter.want([back("aaaa-m0123456789abcdefr.wav", map, -2)]);
    expect(await until("aaaa-m0123456789abcdefr.wav")).toEqual({ state: "ready" });
    expect(asked).toEqual([{ source: "aaaa.wav", target: "aaaa-m0123456789abcdefr.forwards.wav", map: [[0, 0], [4, 11], [6, 12]], semitones: -2 }]);
    expect(read("aaaa-m0123456789abcdefr.wav")).toBe("ffeeddccbbaa");
    expect(fs.readdirSync(dir)).toEqual(["aaaa-m0123456789abcdefr.wav"]);
  });

  it("come from the copy its twin plays, when it is there", async () => {
    const { dir, fitter, asked, read, until } = setupBack();
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, "aaaa-t20000000.wav"), wav("aabbccddeeff"));
    fitter.want([back("aaaa-t20000000r.wav", [[0, 0], [6, 12]])]);
    expect(await until("aaaa-t20000000r.wav")).toEqual({ state: "ready" });
    expect([asked, read("aaaa-t20000000r.wav")]).toEqual([[], "ffeeddccbbaa"]);
  });

  it("say why they failed", async () => {
    const { dir, fitter, until, fail } = setupBack();
    fail();
    fitter.want([back("aaaa-t20000000r.wav", [[0, 0], [6, 12]])]);
    expect(await until("aaaa-t20000000r.wav")).toEqual({ state: "failed", error: "disk full" });
    expect(fs.existsSync(path.join(dir, "aaaa-t20000000r.wav"))).toBe(false);
  });
});
