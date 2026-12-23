/**
 * The tempo and the notes of a file of the audio folder, on a thread of its own (A4a, A4b): a whole
 * song takes two or three seconds, and the app never waits for it. In: workerData { wav }.
 * Out: HeardFile.
 */
import fs from "node:fs";
import { parentPort, workerData } from "node:worker_threads";
import type { HeardNotes } from "../../shared/clip-key.js";
import { readWavMono } from "../voice/wav.js";
import { notesIn } from "./key.js";
import { type HeardInFile, heardInFile } from "./tempo.js";

/** What is heard in a file; null where there is nothing to say (no beat, no notes). */
export interface HeardFile {
  tempo: HeardInFile | null;
  notes: HeardNotes | null;
}

if (parentPort) {
  const { samples, rate } = readWavMono(fs.readFileSync((workerData as { wav: string }).wav));
  parentPort.postMessage({ tempo: heardInFile(samples, rate), notes: notesIn(samples, rate) } satisfies HeardFile);
}
