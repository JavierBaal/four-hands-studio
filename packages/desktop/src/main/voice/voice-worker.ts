/**
 * The notes of a voice on a thread of their own (A5a), so the app never waits for the model: the
 * clip's stretch of its WAV is read, cut at the silences and run through the voice model with
 * ONNX Runtime (MIT). Like the MP3 export (export/mp3-worker.ts), one thread per job.
 *
 * In:  workerData { model, wav, offset, seconds, ort }; `ort` is the folder with ONNX Runtime's two
 *      packages when the app is installed (beside it, as a resource), null in development.
 * Out: { kind: "progress", done } … then { kind: "done", tracks } or { kind: "error", message }
 */
import { VOICE_NOTES_PROGRAM } from "@fourhands/core";
import fs from "node:fs";
import { parentPort, workerData } from "node:worker_threads";
import type { NotesJob, NotesMessage } from "../notes-reader.js";
import { loadOrt } from "../ort.js";
import { voiceNotes } from "./voice-notes.js";
import { readWavMono } from "./wav.js";

const post = (m: NotesMessage) => parentPort?.postMessage(m);

async function run(job: NotesJob): Promise<void> {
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
    post({ kind: "done", tracks: [{ instrument: null, program: VOICE_NOTES_PROGRAM, notes }] });
  } finally {
    await session.release();
  }
}

run(workerData as NotesJob).catch((e: unknown) => post({ kind: "error", message: e instanceof Error ? e.message : String(e) }));
