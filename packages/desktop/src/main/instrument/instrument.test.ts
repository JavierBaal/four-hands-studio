/** The instrument notes without the networks (A5b): each step on numbers made up for it. */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { evidence, EVIDENCE } from "./evidence.js";
import { noteWindows, type Answers, type NoteFeatures, type Table } from "./grouper.js";
import { instrumentNotes, type InstrumentModels } from "./instrument-notes.js";
import { credit, INSTRUMENTS } from "./instruments.js";
import { asHalf, erf, HALF, lowerBound, rint, toHalf } from "./numbers.js";
import { repair, type RepairerModel } from "./repairer.js";
import { DEPTH, KEYS, TapAverage, removeLeftovers } from "./taps.js";
import { bestPairs, instrumentTracks, joinNearest, type Layer } from "./tracks.js";
import { hear, MAPS, readNotes, WINDOW, type MapName, type Maps, type TranscriberModel } from "./transcriber.js";
import { RATE, retune, tuning } from "./tuning.js";

const FRAMES = 400;

/** Harmonic notes, `cents` away from A440. */
function chord(cents: number, seconds: number): Float32Array {
  const y = new Float32Array(seconds * RATE);
  for (const midi of [57, 60, 64]) {
    const f = 440 * 2 ** ((midi - 69 + cents / 100) / 12);
    for (let h = 1; h <= 4; h++) for (let i = 0; i < y.length; i++) y[i] = y[i]! + (0.1 / h) * Math.sin((2 * Math.PI * f * h * i) / RATE);
  }
  return y;
}

const maps = (frames: number): Maps => ({ ...(Object.fromEntries(MAPS.map((m) => [m, new Float32Array(frames * KEYS)])) as Record<MapName, Float32Array>), frames });

/** A note in the maps, from frame `a` to frame `b`. */
function write(m: Maps, pitch: number, a: number, b: number, top = 0.9): void {
  const l = pitch - 21;
  m.onset[a * KEYS + l] = top;
  for (let t = a; t < b; t++) m.frame[t * KEYS + l] = 0.9;
  m.offset[b * KEYS + l] = 0.8;
}

const nothing = (n: number) => ({ keep: new Float32Array(n).fill(5), start: new Float32Array(n * 201), length: new Float32Array(n * 161), insert: new Float32Array(n * 2 * 579).fill(-9) });
/** A repairer that leaves every note as it is, but for what `change` does. */
const repairer =
  (change: (o: ReturnType<typeof nothing>) => void = () => {}): RepairerModel =>
  async (w) => {
    const n = w.pitch.length;
    const o = nothing(n);
    for (let i = 0; i < n; i++) {
      // The odds shaped like a hill around "no change", so the densest place is its top.
      for (let k = 0; k < 201; k++) o.start[i * 201 + k] = -Math.abs(k - 100);
      for (let k = 0; k < 161; k++) o.length[i * 161 + k] = -Math.abs(k - 80);
    }
    change(o);
    return o;
  };

describe("numbers", () => {
  it("rounds halves to the even number, as numpy", () => {
    expect([0.5, 1.5, 2.5, -0.5, -1.5, 2.4].map((x) => rint(x) + 0)).toEqual([0, 2, 2, 0, -2, 2]);
  });
  it("keeps every half-precision number through its bits", () => {
    for (let h = 0; h < 65536; h++) if (Number.isFinite(HALF[h]!)) expect(HALF[toHalf(HALF[h]!)]).toBe(HALF[h]);
    expect(asHalf(1 / 3)).toBe(0.333251953125);
    expect(asHalf(1e6)).toBe(Infinity);
  });
  it("knows the error function", () => {
    expect(erf(0.5)).toBeCloseTo(0.5204998778130465, 13);
    expect(erf(-2.4)).toBeCloseTo(-0.9993114861033549, 13);
    expect(erf(3)).toBeCloseTo(0.9999779095030014, 13);
  });
  it("finds a place in a sorted list", () => {
    expect([0, 1, 1.5, 9].map((x) => lowerBound([1, 1, 2], x))).toEqual([0, 0, 2, 3]);
  });
});

describe("tuning", () => {
  it("leaves alone what is near A440, and says how far the rest is", () => {
    expect(tuning(chord(3, 3)).ratio).toBe(1);
    const t = tuning(chord(30, 3));
    expect(t.cents).toBeCloseTo(30, 0);
    expect(t.ratio).toBeCloseTo(2 ** (-t.cents / 1200), 9);
  });
  it("puts it on A440", () => {
    const y = chord(30, 3);
    expect(Math.abs(tuning(retune(y, tuning(y).ratio)).cents)).toBeLessThan(1);
  });
  it("says nothing of silence or of less than half a second", () => {
    expect(tuning(new Float32Array(RATE))).toEqual({ cents: 0, strength: 0, ratio: 1 });
    expect(tuning(new Float32Array(100)).ratio).toBe(1);
  });
});

describe("the transcriber's pass", () => {
  it("averages the states the same in memory and in a file, and leaves no file behind", () => {
    const weights = new Float32Array(FRAMES).fill(0.5);
    const run = (file: boolean) => {
      const taps = new TapAverage(450, FRAMES, file);
      const sum = new Float32Array(450);
      for (const [g0, v] of [
        [0, 1],
        [200, 3],
      ] as const) {
        const b = Math.min(450, g0 + FRAMES);
        taps.add(new Float32Array(DEPTH * FRAMES * KEYS).fill(v), g0, b, 0, weights, sum);
        for (let t = g0; t < b; t++) sum[t] = sum[t]! + 0.5;
      }
      taps.finish(sum);
      const read = (from: number, to: number) => {
        const s = new Float64Array(DEPTH);
        taps.addTo(s, 40, from, to);
        return s[7];
      };
      const out = [read(10, 11), read(195, 205), read(449, 450)];
      taps.close();
      return out;
    };
    const left = () => fs.readdirSync(os.tmpdir()).filter((f) => f.startsWith(`four-hands-notes-${process.pid}-`)).length;
    const before = left();
    // One window, then five frames of one and five of both, then only the second.
    expect(run(false)).toEqual([1, 15, 3]);
    expect(run(true)).toEqual([1, 15, 3]);
    expect(left()).toBe(before);
  });

  it("takes away what a reading cut short left, and not what another app is using", () => {
    const make = (pid: number) => fs.mkdtempSync(path.join(os.tmpdir(), `four-hands-notes-${pid}-`));
    // Ours, one of a process that no longer exists, and one of a process that does (our parent).
    const [mine, dead, other] = [make(process.pid), make(2 ** 30), make(process.ppid)];
    removeLeftovers();
    expect([mine, dead, other].map((d) => fs.existsSync(d))).toEqual([false, false, true]);
    fs.rmSync(other!, { recursive: true });
  });

  it("covers the recording with windows of 8 seconds every 2", async () => {
    const seen: Float32Array[] = [];
    const model: TranscriberModel = async (w) => {
      seen.push(w);
      return { maps: Object.fromEntries(MAPS.map((m) => [m, new Float32Array(FRAMES * KEYS)])) as Record<MapName, Float32Array>, hidden: new Float32Array(DEPTH * FRAMES * KEYS), stem: new Float32Array(DEPTH * FRAMES * (KEYS + 8)) };
    };
    const y = Float32Array.from({ length: 3 * RATE }, (_, i) => i + 1);
    const steps: number[] = [];
    const heard = await hear(y, model, (d) => steps.push(d));
    expect(seen.length).toBe(4);
    // The first one starts four seconds before the recording.
    expect([seen[0]![WINDOW / 2 - 1], seen[0]![WINDOW / 2], seen[2]![0], seen[3]![0]]).toEqual([0, 1, 1, 2 * RATE + 1]);
    expect(heard.maps.frames).toBe(150);
    // Nothing said for or against: even odds everywhere.
    expect(heard.maps.onset[75 * KEYS + 3]).toBeCloseTo(0.5, 6);
    expect(steps).toEqual([0.25, 0.5, 0.75, 1]);
    heard.close();
  });

  it("reads the notes: start, end and voice, without doubling a start", () => {
    const m = maps(200);
    write(m, 60, 20, 60);
    write(m, 60, 22, 60, 0.5);
    write(m, 64, 100, 150);
    m.onset2[100 * KEYS + 43] = 0.7;
    const notes = readNotes(m);
    expect(notes.map((n) => [n.pitch, n.voice])).toEqual([
      [60, 1],
      [64, 2],
      [64, 1],
    ]);
    expect(notes[0]!.onset).toBeCloseTo(0.4, 6);
    expect(notes[0]!.offset).toBeCloseTo(1.2, 6);
    expect(notes[0]!.conf).toBeCloseTo(0.9, 6);
  });
});

describe("the repairer", () => {
  const heardNotes = [
    { onset: -0.01, offset: 0.5, pitch: 50, conf: 0.9, voice: 1 as const },
    { onset: 1, offset: 2, pitch: 60, conf: 0.9, voice: 1 as const },
    { onset: 9, offset: 9.5, pitch: 62, conf: 0.3, voice: 1 as const },
  ];
  const rows = new Float32Array(3 * EVIDENCE);

  it("gives a row of evidence per note, in the steps the model learned", () => {
    const m = maps(200);
    write(m, 60, 20, 60);
    const ev = evidence(m, { addTo: (s) => s.forEach((_, c) => (s[c] = s[c]! + c)) }, readNotes(m));
    expect(ev.length).toBe(EVIDENCE);
    expect(ev[2]).toBeCloseTo(0.9, 2);
    expect(ev[33]! * 32).toBe(Math.round(ev[33]! * 32));
    expect(ev[33]).toBeCloseTo(-ev[33 + DEPTH - 1]!, 6);
  });

  it("leaves alone what it has nothing against, also a note that was already sounding", async () => {
    const out = await repair(heardNotes, rows, repairer());
    expect(out.map((n) => [n.onset, n.pitch])).toEqual([
      [-0.01, 50],
      [1, 60],
      [9, 62],
    ]);
    expect(out[1]!.offset).toBeCloseTo(2, 3);
  });

  it("drops, moves and adds, and never adds what is there", async () => {
    const out = await repair(
      heardNotes.slice(1, 2),
      rows,
      repairer((o) => {
        for (let k = 0; k < 201; k++) o.start[k] = -Math.abs(k - 120);
        // Two new notes: one an octave up, one the same note again.
        o.insert[0] = 5;
        o.insert[1 + 24 + 12] = 9;
        for (let k = 0; k < 401; k++) o.insert[1 + 49 + k] = -Math.abs(k - 100);
        o.insert[579] = 5;
        o.insert[579 + 1 + 24] = 9;
        for (let k = 0; k < 401; k++) o.insert[579 + 1 + 49 + k] = -Math.abs(k - 110);
      }),
    );
    expect(out.map((n) => [n.pitch, n.inserted])).toEqual([
      [60, false],
      [72, true],
    ]);
    expect(out[0]!.onset).toBeCloseTo(1.1, 4);
    expect(await repair(heardNotes.slice(1, 2), rows, repairer((o) => o.keep.fill(-5)))).toEqual([]);
  });
});

describe("putting the notes in tracks", () => {
  it("joins the nearest until they are too far apart", () => {
    const x = [0, 1, 10, 11, 12, 30];
    const d = Float64Array.from({ length: 36 }, (_, i) => Math.abs(x[i % 6]! - x[Math.floor(i / 6)]!));
    const g = joinNearest(d, [1, 1, 1, 1, 1, 1], 5);
    expect(g[0]).toBe(g[1]);
    expect(new Set([g[2], g[3], g[4]]).size).toBe(1);
    expect(new Set(g).size).toBe(3);
  });

  it("pairs for the most in total, not row by row", () => {
    expect(
      bestPairs([
        [5, 4],
        [5, 0],
        [1, 1],
      ]),
    ).toEqual([1, 0, -1]);
  });

  it("covers every note with windows, more of them where there are too many", () => {
    expect(noteWindows([0, 5, 30]).map((w) => [w.start, w.from, w.to])).toEqual([
      [0, 0, 2],
      [12, 2, 3],
    ]);
    const many = Array.from({ length: 2000 }, (_, i) => i / 100);
    const covered = new Set(noteWindows(many).flatMap((w) => Array.from({ length: w.to - w.from }, (_, i) => w.from + i)));
    expect(covered.size).toBe(2000);
  });

  it("knows 73 instruments, each once", () => {
    expect(new Set(INSTRUMENTS.map((i) => i.id)).size).toBe(73);
    expect(INSTRUMENTS.every((i) => i.program >= 0 && i.program <= 127)).toBe(true);
    const at = (id: string) => INSTRUMENTS.findIndex((i) => i.id === id);
    expect([credit(at("violin"), at("violin")), credit(at("violin"), at("cello")), credit(at("violin"), at("piano"))]).toEqual([1, 0.5, 0]);
  });

  /** Notes that alternate between instruments, as the model would answer if it had no doubts. */
  function answered(kinds: number[]): { f: NoteFeatures; a: Answers; naming: Layer[] } {
    const n = kinds.length;
    const K = INSTRUMENTS.length;
    const table = (width: number): Table => ({ width, data: new Float64Array(n * width) });
    const f: NoteFeatures = { count: n, scalars: new Float32Array(n * 12), states: new Float32Array(0) };
    const a: Answers = { kinds: table(K), place: table(32), state: table(176), windows: [] };
    kinds.forEach((k, i) => {
      f.scalars.set([i / 10, i / 10 + 0.05, 60 + (i % 12), 0, 0.5], i * 12);
      a.kinds.data[i * K + k] = 1;
      a.place.data[i * 32 + (k % 32)] = 1;
    });
    a.windows.push({ start: 0, notes: kinds.map((_, i) => i), kinds: a.kinds, place: a.place });
    return { f, a, naming: [{ rows: K, columns: 182, weights: new Float32Array(K * 182), bias: new Float32Array(K) }] };
  }

  it("gives a track per instrument, the one with most notes first, with each note's strength", () => {
    const { f, a, naming } = answered(Array.from({ length: 120 }, (_, i) => (i % 3 === 0 ? 33 : 0)));
    const tracks = instrumentTracks(f, a, naming, 2);
    expect(tracks.map((t) => [INSTRUMENTS[t.instrument]!.id, t.notes.length])).toEqual([
      ["piano", 80],
      ["string_ensemble", 40],
    ]);
    // On the recording's own time, and 0.5 of certainty as a middling velocity.
    expect(tracks[1]!.notes[1]!.start).toBeCloseTo(0.6, 5);
    expect(tracks[0]!.notes[0]!.velocity).toBe(73);
  });

  it("does not make a track of a few stray notes", () => {
    const { f, a, naming } = answered(Array.from({ length: 100 }, (_, i) => (i % 25 === 0 ? 33 : 0)));
    expect(instrumentTracks(f, a, naming, 1).map((t) => t.notes.length)).toEqual([100]);
  });
});

describe("from the recording to its tracks", () => {
  it("keeps the chord a clip starts in the middle of, from the clip's start", async () => {
    const K = INSTRUMENTS.length;
    const models: InstrumentModels = {
      transcriber: async (w) => {
        const o = Object.fromEntries(MAPS.map((m) => [m, new Float32Array(FRAMES * KEYS).fill(-9)])) as Record<MapName, Float32Array>;
        // In every window, where the recording starts (its first sample is not silence): a C sounding.
        const first = w.findIndex((x) => x !== 0) / (RATE * 0.02);
        if (first >= 0 && w[0] === 0) {
          const t0 = Math.round(first);
          for (let t = t0; t < Math.min(FRAMES, t0 + 50); t++) o.frame[t * KEYS + 39] = 9;
          // Louder before than after: it was already sounding.
          for (const [d, v] of [[0, 3], [1, 2.9]] as const) if (t0 + d < FRAMES) o.onset[(t0 + d) * KEYS + 39] = v;
        }
        return { maps: o, hidden: new Float32Array(DEPTH * FRAMES * KEYS), stem: new Float32Array(DEPTH * FRAMES * KEYS) };
      },
      repairer: repairer(),
      grouper: async (w) => ({ kinds: Float32Array.from({ length: w.size * K }, (_, i) => (i % K === 0 ? 9 : 0)), place: new Float32Array(w.size * 32).fill(1), state: new Float32Array(w.size * 176) }),
      naming: [{ rows: K, columns: 182, weights: new Float32Array(K * 182), bias: new Float32Array(K) }],
    };
    const samples = new Float32Array(3 * RATE).fill(0.1);
    const tracks = await instrumentNotes({ rate: RATE, samples }, models);
    expect(tracks.map((t) => INSTRUMENTS[t.instrument]!.id)).toEqual(["piano"]);
    expect(tracks[0]!.notes.map((n) => n.pitch)).toEqual([60]);
    expect(tracks[0]!.notes[0]!.start).toBeGreaterThanOrEqual(0);
    expect(tracks[0]!.notes[0]!.start).toBeLessThan(0.02);
  });

  it("gives nothing for silence", async () => {
    const quiet: InstrumentModels = {
      transcriber: async () => ({ maps: Object.fromEntries(MAPS.map((m) => [m, new Float32Array(FRAMES * KEYS).fill(-9)])) as Record<MapName, Float32Array>, hidden: new Float32Array(DEPTH * FRAMES * KEYS), stem: new Float32Array(DEPTH * FRAMES * KEYS) }),
      repairer: () => Promise.reject(new Error("nothing to repair")),
      grouper: () => Promise.reject(new Error("nothing to group")),
      naming: [],
    };
    expect(await instrumentNotes({ rate: RATE, samples: new Float32Array(RATE) }, quiet)).toEqual([]);
  });
});
