/**
 * The notes of an instrument on a thread of their own (A5b), as the voice's (voice/voice-worker.ts):
 * the clip's stretch of its WAV through dettato's chain. On Windows the first network goes on the
 * graphics card when it can (networks.ts).
 *
 * In:  workerData, a NotesJob (notes-reader.ts).
 * Out: { kind: "progress", done } … then { kind: "done", tracks, detail } or { kind: "error", message }
 */
import fs from "node:fs";
import { parentPort, workerData } from "node:worker_threads";
import type { NotesJob, NotesMessage } from "../notes-reader.js";
import { loadOrt } from "../ort.js";
import { readWavMono } from "../voice/wav.js";
import { instrumentNotes } from "./instrument-notes.js";
import { INSTRUMENTS } from "./instruments.js";
import { unpackInstrumentModel } from "./model-file.js";
import { openNetworks } from "./networks.js";

const post = (m: NotesMessage) => parentPort?.postMessage(m);

async function run(job: NotesJob): Promise<void> {
  const ort = await loadOrt(job.ort);
  const audio = readWavMono(fs.readFileSync(job.wav), job.offset, job.seconds);
  const networks = await openNetworks(ort, unpackInstrumentModel(new Uint8Array(fs.readFileSync(job.model))), process.platform === "win32");
  try {
    const tracks = await instrumentNotes(audio, networks, (done) => post({ kind: "progress", done }));
    const cardError = networks.cardError();
    post({
      kind: "done",
      tracks: tracks.map((t) => ({ instrument: INSTRUMENTS[t.instrument]!.id, program: INSTRUMENTS[t.instrument]!.program, notes: t.notes })),
      detail: { card: networks.onCard(), ...(cardError ? { cardError: cardError.slice(0, 300) } : {}) },
    });
  } finally {
    await networks.release();
  }
}

run(workerData as NotesJob).catch((e: unknown) => post({ kind: "error", message: e instanceof Error ? e.message : String(e) }));
