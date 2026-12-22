/**
 * The notes of a voice on a thread of their own (A5a), so the app never waits for the model: the
 * clip's stretch of its WAV is read, cut at the silences and run through the voice model with
 * ONNX Runtime (MIT). Like the MP3 export (export/mp3-worker.ts), one thread per job.
 *
 * In:  workerData { model, wav, offset, seconds, ort }; `ort` is the folder with ONNX Runtime's two
 *      packages when the app is installed (beside it, as a resource), null in development.
 * Out: { kind: "progress", done } … then { kind: "done", notes } or { kind: "error", message }
 */
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { parentPort, workerData } from "node:worker_threads";
import { voiceNotes } from "./voice-notes.js";
import { readWavMono } from "./wav.js";

export interface VoiceJob {
  model: string;
  wav: string;
  offset: number;
  seconds: number;
  ort: string | null;
}

export type VoiceMessage = { kind: "progress"; done: number } | { kind: "done"; notes: Array<{ pitch: number; start: number; end: number }> } | { kind: "error"; message: string };

const post = (m: VoiceMessage) => parentPort?.postMessage(m);

type Ort = typeof import("onnxruntime-node");

/**
 * ONNX Runtime. Installed, its packages are not in a node_modules folder (scripts/package.mjs),
 * so the name its own code asks for, "onnxruntime-common", is pointed at the package beside it.
 */
async function loadOrt(dir: string | null): Promise<Ort> {
  if (!dir) return import("onnxruntime-node");
  const require = createRequire(import.meta.url);
  const Module = require("node:module") as { _resolveFilename: (request: string, ...rest: unknown[]) => string };
  const common = require.resolve(path.join(dir, "onnxruntime-common"));
  const resolve = Module._resolveFilename;
  Module._resolveFilename = function (request: string, ...rest: unknown[]) {
    return request === "onnxruntime-common" ? common : resolve.call(this, request, ...rest);
  };
  return require(path.join(dir, "onnxruntime-node")) as Ort;
}

async function run(job: VoiceJob): Promise<void> {
  const { InferenceSession, Tensor } = await loadOrt(job.ort);
  const audio = readWavMono(fs.readFileSync(job.wav), job.offset, job.seconds);
  const session = await InferenceSession.create(job.model, { executionProviders: ["cpu"] });
  try {
    const notes = await voiceNotes(
      audio,
      async (piece) => {
        // Its own copy: a piece is a view into the whole voice.
        const data = piece.slice();
        const out = await session.run({ waveform: new Tensor("float32", data, [1, data.length]) });
        return { midi: out.note_midi!.data as Float32Array, rest: out.note_rest!.data as unknown as ArrayLike<boolean>, dur: out.note_dur!.data as Float32Array };
      },
      (done) => post({ kind: "progress", done }),
    );
    post({ kind: "done", notes });
  } finally {
    await session.release();
  }
}

run(workerData as VoiceJob).catch((e: unknown) => post({ kind: "error", message: e instanceof Error ? e.message : String(e) }));
