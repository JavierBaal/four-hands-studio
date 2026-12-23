import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { FitState } from "../shared/clip-fit.js";
import { AudioFitter, type StretchJob } from "./audio-fitter.js";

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
    for (const name of ["aaaa-t1.wav", "bbbb-t1.wav", "mía.wav"]) fs.utimesSync(path.join(dir, name), old, old);
    fitter.want([want("bbbb-t1.wav", "bbbb.wav")]);
    await fitter.clean();
    expect(fs.readdirSync(dir).sort()).toEqual(["bbbb-t1.wav", "cccc-t1.wav", "mía.wav"].sort());
  });
});
