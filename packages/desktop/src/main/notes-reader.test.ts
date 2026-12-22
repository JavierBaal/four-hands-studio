import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { INSTRUMENT_MAGIC, INSTRUMENT_MODEL, unpackInstrumentModel } from "./instrument/model-file.js";
import { NOTES_BUSY, NOTES_NO_MODEL, NotesReader } from "./notes-reader.js";
import { VOICE_MODEL } from "./voice/voice-model.js";

const dirs: string[] = [];
afterEach(() => dirs.splice(0).forEach((d) => fs.rmSync(d, { recursive: true, force: true })));

/** A reader whose threads run `code` instead of a model. */
function reader(code: string, given = true) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "fh-notes-"));
  dirs.push(dir);
  const worker = path.join(dir, "thread.mjs");
  fs.writeFileSync(worker, `import { parentPort, workerData } from "node:worker_threads";\n${code}`);
  const model = path.join(dir, "model.bin");
  fs.writeFileSync(model, "x");
  const logs: Record<string, unknown>[] = [];
  const source = (info: typeof VOICE_MODEL) => ({ info, worker, ...(given ? { given: model } : {}) });
  const r = new NotesReader({
    dir: () => path.join(dir, "Modelos"),
    models: { voice: source(VOICE_MODEL), instrument: source(INSTRUMENT_MODEL) },
    fetcher: async () => ({ ok: false, status: 404, headers: { get: () => null }, body: null }),
    ort: null,
    log: (e) => logs.push(e),
  });
  return { r, logs };
}

const TRACK = `{ instrument: "piano", program: 0, notes: [{ pitch: 60, start: 0, end: workerData.seconds, velocity: 70 }] }`;

describe("reading the notes of a clip (A5a, A5b)", () => {
  it("gives the tracks, says how far it is and logs what it took", async () => {
    const { r, logs } = reader(`parentPort.postMessage({ kind: "progress", done: 0.5 }); parentPort.postMessage({ kind: "done", tracks: [${TRACK}], detail: { card: true } });`);
    const seen: number[] = [];
    const got = await r.read("instrument", "x.wav", 1, 4, (d) => seen.push(d));
    expect(got).toEqual({ ok: true, tracks: [{ instrument: "piano", program: 0, notes: [{ pitch: 60, start: 0, end: 4, velocity: 70 }] }] });
    expect(seen).toEqual([0.5]);
    expect(logs[0]).toMatchObject({ type: "clip_notes", kind: "instrument", ok: true, card: true, tracks: [["piano", 1]] });
  });

  it("reads one clip at a time, and can read again after an error", async () => {
    const { r } = reader(`setTimeout(() => { throw new Error("out of memory"); }, 100);`);
    const first = r.read("instrument", "x.wav", 0, 1, () => {});
    expect(r.busy).toBe(true);
    expect(await r.read("voice", "x.wav", 0, 1, () => {})).toEqual({ ok: false, error: NOTES_BUSY });
    expect(await first).toEqual({ ok: false, error: "out of memory" });
    expect(r.busy).toBe(false);
  });

  it("a thread that stops without a word is an error, not a wait", async () => {
    const { r } = reader(`process.exit(3);`);
    expect(await r.read("voice", "x.wav", 0, 1, () => {})).toMatchObject({ ok: false, error: expect.stringContaining("(3)") });
  });

  it("without its model it does not read, and each model has its own download", async () => {
    const { r } = reader("", false);
    expect(await r.read("voice", "x.wav", 0, 1, () => {})).toEqual({ ok: false, error: NOTES_NO_MODEL });
    expect(r.model("voice")).toEqual({ ready: false, bytes: VOICE_MODEL.bytes });
    expect(r.model("instrument")).toEqual({ ready: false, bytes: INSTRUMENT_MODEL.bytes });
    expect(await r.download("instrument", () => {})).toMatchObject({ ok: false, error: expect.stringContaining("404") });
  });
});

describe("the instrument model's file (A5b)", () => {
  it("gives its pieces back, and refuses a file that is not one or is cut short", () => {
    const pieces = { transcriber: [1, 2, 3], repairer: [4], grouper: [5, 6], naming: [...new Uint8Array(new Float32Array([0.5, -2]).buffer)] };
    let at = 0;
    const index = Object.fromEntries(Object.entries(pieces).map(([k, v]) => [k, [at, ((at += v.length), v.length)]]));
    const json = Buffer.from(JSON.stringify(index));
    const length = Buffer.alloc(4);
    length.writeUInt32LE(json.length);
    const file = new Uint8Array(Buffer.concat([Buffer.from(INSTRUMENT_MAGIC), length, json, Buffer.from(Object.values(pieces).flat())]));
    const got = unpackInstrumentModel(file);
    expect([[...got.transcriber], [...got.repairer], [...got.grouper], [...got.naming]]).toEqual([[1, 2, 3], [4], [5, 6], [0.5, -2]]);
    expect(() => unpackInstrumentModel(file.subarray(0, file.length - 1))).toThrow(/not the instrument model/);
    expect(() => unpackInstrumentModel(new Uint8Array(50))).toThrow(/not the instrument model/);
  });
});
