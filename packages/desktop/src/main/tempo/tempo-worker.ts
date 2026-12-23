/**
 * The tempo of a file of the audio folder, on a thread of its own (A4a): a whole song takes about a
 * second, and the app never waits for it. In: workerData { wav }. Out: HeardInFile or null.
 */
import fs from "node:fs";
import { parentPort, workerData } from "node:worker_threads";
import { readWavMono } from "../voice/wav.js";
import { heardInFile } from "./tempo.js";

const { samples, rate } = readWavMono(fs.readFileSync((workerData as { wav: string }).wav));
parentPort?.postMessage(heardInFile(samples, rate));
