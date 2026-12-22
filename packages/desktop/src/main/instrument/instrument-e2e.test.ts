/**
 * The instrument notes stage by stage and from end to end, with the real networks, against what
 * dettato's own program gives for the same recordings (A5b, ESTUDIO_PISTAS_AUDIO.md, 13.3).
 * Recordings are personal, so they are not in the repository: FH_INSTRUMENT_MODEL is a folder with
 * the networks and FH_INSTRUMENT_REFS one with a folder per recording: audio.wav, ref.json and each
 * stage's numbers. The first network's answers may be there too (win0.f32…), which saves waiting
 * for it. Without them this is skipped.
 */
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { resample } from "../voice/resample.js";
import { readWavMono } from "../voice/wav.js";
import { evidence, EVIDENCE } from "./evidence.js";
import { ask, noteFeatures, SCALARS } from "./grouper.js";
import { instrumentNotes } from "./instrument-notes.js";
import { INSTRUMENTS } from "./instruments.js";
import { openNetworks, type Networks } from "./networks.js";
import { repair } from "./repairer.js";
import { DEPTH, KEYS } from "./taps.js";
import { hear, MAPS, readNotes, type MapName, type TranscriberModel } from "./transcriber.js";
import { instrumentTracks, type InstrumentTrack } from "./tracks.js";
import { RATE, tuning } from "./tuning.js";

const model = process.env.FH_INSTRUMENT_MODEL;
const refs = process.env.FH_INSTRUMENT_REFS;

interface Ref {
  tuning: [number, number, number, number];
  tracks: Array<{ instrument: string; notes: Array<[number, number, number, number]> }>;
  [array: string]: unknown;
}

const buffer = (file: string) => {
  const b = fs.readFileSync(file);
  return b.buffer.slice(b.byteOffset, b.byteOffset + b.length) as ArrayBuffer;
};

/** The largest difference between two lists. */
function apart(a: ArrayLike<number>, b: ArrayLike<number>): number {
  expect(a.length).toBe(b.length);
  let d = 0;
  for (let i = 0; i < a.length; i++) d = Math.max(d, Math.abs(a[i]! - b[i]!));
  return d;
}

/** Notes of one that have no partner in the other: same pitch, start within `tol` seconds. */
function unmatched(a: Array<[number, number, number, number]>, b: Array<[number, number, number, number]>, tol: number): number {
  const left = [...b];
  let alone = 0;
  for (const n of a) {
    const i = left.findIndex((m) => m[2] === n[2] && Math.abs(m[0] - n[0]) <= tol);
    if (i < 0) alone++;
    else left.splice(i, 1);
  }
  return alone + left.length;
}

const rows = (t: InstrumentTrack): Array<[number, number, number, number]> => t.notes.map((n) => [n.start, n.end, n.pitch, n.velocity]);

async function open(): Promise<Networks> {
  const read = (f: string) => new Uint8Array(buffer(path.join(model!, f)));
  const ort = await import("onnxruntime-node");
  return openNetworks(ort, { transcriber: read("transcriber.onnx"), repairer: read("repairer.onnx"), grouper: read("grouper.onnx"), naming: new Float32Array(buffer(path.join(model!, "naming.f32"))) }, false);
}

/** The first network's answers as they were written down, in their order. */
function replay(dir: string): TranscriberModel {
  let i = 0;
  return async () => {
    const all = new Float32Array(buffer(path.join(dir, `win${i++}.f32`)));
    const size = 400 * KEYS;
    const hidden = 6 * size;
    const stem = hidden + DEPTH * size;
    return { maps: Object.fromEntries(MAPS.map((m, k) => [m, all.subarray(k * size, (k + 1) * size)])) as Record<MapName, Float32Array>, hidden: all.subarray(hidden, stem), stem: all.subarray(stem) };
  };
}

describe.skipIf(!model || !refs)("the notes of an instrument with the real networks (A5b)", () => {
  const dirs = refs ? fs.readdirSync(refs).filter((d) => fs.existsSync(path.join(refs, d, "ref.json"))) : [];

  it.each(dirs)("%s: every stage gives what dettato gives", async (name) => {
    const dir = path.join(refs!, name);
    const ref = JSON.parse(fs.readFileSync(path.join(dir, "ref.json"), "utf8")) as Ref;
    const f32 = (n: string) => new Float32Array(buffer(path.join(dir, `${n}.bin`)));
    const f64 = (n: string) => new Float64Array(buffer(path.join(dir, `${n}.bin`)));
    const i64 = (n: string) => Array.from(new BigInt64Array(buffer(path.join(dir, `${n}.bin`))), Number);
    const say = (what: string, value: unknown) => console.log(`${name} · ${what}: ${typeof value === "number" ? value.toExponential(1) : JSON.stringify(value)}`);

    const t = tuning(f32("x"));
    say("tuning, cents", Math.abs(t.cents - ref.tuning[0]));
    expect(t.cents).toBeCloseTo(ref.tuning[0], 2);
    expect(t.strength).toBeCloseTo(ref.tuning[1], 3);
    expect(t.ratio).toBeCloseTo(ref.tuning[3], 5);

    const nets = await open();
    const y = f32("y");
    const heard = await hear(y, fs.existsSync(path.join(dir, "win0.f32")) ? replay(dir) : nets.transcriber);
    try {
      for (const m of MAPS) {
        expect(apart(heard.maps[m], f32(`map_${m}`)), m).toBeLessThan(1e-5);
        expect(apart(heard.subMaps[m], f32(`smap_${m}`)), m).toBeLessThan(1e-5);
      }
      const notes = readNotes(heard.maps);
      expect(notes.map((n) => n.pitch)).toEqual(i64("note_pitch"));
      say("transcriber's notes, seconds", apart(notes.map((n) => n.onset), f64("note_onset")));
      expect(apart(notes.map((n) => n.onset), f64("note_onset"))).toBeLessThan(1e-4);
      expect(apart(notes.map((n) => n.offset), f64("note_offset"))).toBeLessThan(1e-4);

      const ev = evidence(heard.maps, heard.hidden, notes);
      const evRef = f32("ev");
      let steps = 0;
      for (let i = 0; i < ev.length; i++) if (Math.abs(ev[i]! - evRef[i]!) > 0.01) steps++;
      say(`evidence, numbers a step apart of ${notes.length * EVIDENCE}`, steps);
      expect(apart(ev, evRef)).toBeLessThan(0.05);

      const repaired = (await repair(notes, ev, nets.repairer)).sort((a, b) => a.onset - b.onset || a.pitch - b.pitch);
      const on = f64("rep_onset");
      const off = f64("rep_offset");
      const wanted = i64("rep_pitch")
        .map((p, i) => [on[i]!, off[i]!, p, 0] as [number, number, number, number])
        .sort((a, b) => a[0] - b[0] || a[2] - b[2]);
      const got = repaired.map((n) => [n.onset, n.offset, n.pitch, 0] as [number, number, number, number]);
      say("repaired notes", [got.length, wanted.length, unmatched(got, wanted, 0.0002)]);
      expect(unmatched(got, wanted, 0.011)).toBe(0);

      // From here on with dettato's repaired notes, so a stage does not carry the one before.
      const features = noteFeatures(wanted.map((n) => ({ onset: n[0], offset: Math.max(n[1], n[0] + 0.03), pitch: n[2] })), heard);
      say("note features", apart(features.scalars, f32("g_meta")));
      expect(features.scalars.length).toBe(wanted.length * SCALARS);
      expect(apart(features.scalars, f32("g_meta"))).toBeLessThan(1e-3);

      // Notes read before the recording starts are lost here in dettato; the app moves them to its
      // start before this stage (instrument-notes.ts), so the comparison goes without them.
      const early = wanted.filter((n) => n[0] < 0).length;
      const inside = { count: features.count - early, scalars: features.scalars.subarray(early * SCALARS), states: features.states.subarray(early * 3 * DEPTH) };
      const answers = await ask(y, inside, nets.grouper);
      const odds = apart(answers.kinds.data, f32("g_probs").subarray(early * INSTRUMENTS.length));
      say("instrument odds", odds);
      say("places", apart(answers.place.data, f32("g_emb").subarray(early * answers.place.width)));
      expect(odds).toBeLessThan(0.05);
      const tracks = instrumentTracks(inside, answers, nets.naming, t.ratio);
      say("tracks", tracks.map((k) => [INSTRUMENTS[k.instrument]!.id, k.notes.length]));
      expect(tracks.map((k) => INSTRUMENTS[k.instrument]!.id)).toEqual(ref.tracks.map((k) => k.instrument));
      tracks.forEach((k, i) => {
        const want = ref.tracks[i]!.notes;
        expect(k.notes.length).toBe(want.length);
        expect(unmatched(rows(k), want, 0.0002)).toBe(0);
      });
    } finally {
      heard.close();
      await nets.release();
    }
  }, 1_800_000);

  it.runIf(process.env.FH_INSTRUMENT_WHOLE).each(dirs)("%s: from the WAV, the notes dettato gives", async (name) => {
    const dir = path.join(refs!, name);
    const ref = JSON.parse(fs.readFileSync(path.join(dir, "ref.json"), "utf8")) as Ref;
    const audio = readWavMono(fs.readFileSync(path.join(dir, "audio.wav")));
    expect(Math.abs(resample(audio.samples, audio.rate, RATE).length - (ref.x as [string, [number]])[1][0])).toBeLessThan(3);
    const nets = await open();
    try {
      const tracks = await instrumentNotes(audio, nets);
      expect(tracks.map((k) => INSTRUMENTS[k.instrument]!.id)).toEqual(ref.tracks.map((k) => k.instrument));
      tracks.forEach((k, i) => {
        // All of dettato's, and besides them only what was already sounding at the start, which it loses.
        const want = ref.tracks[i]!.notes;
        const left = [...want];
        const apartBy: Array<{ end: number; velocity: number }> = [];
        const more = rows(k).filter((n) => {
          const at = left.findIndex((m) => m[2] === n[2] && Math.abs(m[0] - n[0]) <= 0.02);
          if (at < 0) return true;
          const [m] = left.splice(at, 1);
          apartBy.push({ end: Math.abs(m![1] - n[1]), velocity: Math.abs(m![3] - n[3]) });
          return false;
        });
        const far = (f: (d: { end: number; velocity: number }) => number) => apartBy.map(f).sort((a, b) => b - a).slice(0, 6);
        console.log(`${name} · whole, ${INSTRUMENTS[k.instrument]!.id}: ends furthest apart ${JSON.stringify(far((d) => +d.end.toFixed(3)))}, velocities ${JSON.stringify(far((d) => d.velocity))}`);
        console.log(`${name} · whole, ${INSTRUMENTS[k.instrument]!.id}: ${want.length} of dettato's, ${left.length} missing, more: ${JSON.stringify(more.map((n) => [n[0], n[2]]))}`);
        expect(left).toEqual([]);
        // The app's resampler is not dettato's: a long note's end may fall to another frame.
        expect(apartBy.filter((d) => d.end > 0.03).length / apartBy.length).toBeLessThan(0.03);
        expect(Math.max(...apartBy.map((d) => d.velocity))).toBeLessThanOrEqual(2);
        expect(more.filter((n) => n[0] > 0)).toEqual([]);
      });
    } finally {
      await nets.release();
    }
  }, 1_800_000);
});
