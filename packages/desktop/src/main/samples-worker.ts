/**
 * Listens to the files of the user's sample folders, one at a time, on a thread that stays
 * (main/samples.ts): the length, the waveform and, if asked, the beat and the notes.
 */
import fs from "node:fs";
import { parentPort } from "node:worker_threads";
import { SHAPE_POINTS, type SampleFacts } from "../shared/samples.js";
import { notesIn } from "./tempo/key.js";
import { heardInFile } from "./tempo/tempo.js";
import { readWavMono } from "./voice/wav.js";

export interface SampleJob {
  n: number;
  wav: string;
  listen: boolean;
}

/** The loudest sample of each stretch, against the loudest of all. */
export function shapeOf(samples: Float32Array): string {
  const out = new Uint8Array(SHAPE_POINTS);
  const levels = Array.from({ length: SHAPE_POINTS }, (_, i) => {
    let most = 0;
    for (let k = Math.floor((i * samples.length) / SHAPE_POINTS); k < Math.floor(((i + 1) * samples.length) / SHAPE_POINTS); k++) most = Math.max(most, Math.abs(samples[k]!));
    return most;
  });
  const top = Math.max(...levels, 1e-6);
  levels.forEach((l, i) => (out[i] = Math.round((l / top) * 255)));
  return Buffer.from(out).toString("base64");
}

parentPort?.on("message", ({ n, wav, listen }: SampleJob) => {
  try {
    const { samples, rate } = readWavMono(fs.readFileSync(wav));
    const facts: SampleFacts = { seconds: samples.length / rate, shape: shapeOf(samples) };
    if (listen) {
      const tempo = heardInFile(samples, rate);
      facts.tempo = tempo && { bpm: tempo.bpm, loop: tempo.loop };
      facts.notes = notesIn(samples, rate);
    }
    parentPort!.postMessage({ n, facts });
  } catch (error) {
    parentPort!.postMessage({ n, error: (error as Error).message });
  }
});
