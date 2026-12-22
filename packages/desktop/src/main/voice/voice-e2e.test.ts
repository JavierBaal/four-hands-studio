/**
 * The notes of a voice from end to end, with the real model, against what SOME's own program
 * gives for the same files (A5a, ESTUDIO_PISTAS_AUDIO.md, 12.3). Voices are personal, so they are
 * not in the repository: FH_VOICE_MODEL is the model and FH_VOICE_SAMPLES a folder of WAVs, each
 * with a .json of the notes SOME's infer.py gave ([{ pitch, start, end }] in seconds). Without
 * them this is skipped.
 */
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { voiceNotes } from "./voice-notes.js";
import { readWavMono } from "./wav.js";

const model = process.env.FH_VOICE_MODEL;
const samples = process.env.FH_VOICE_SAMPLES;

describe.skipIf(!model || !samples)("the notes of a voice with the real model (A5a)", () => {
  it("gives the notes SOME's own program gives, note for note", async () => {
    const { InferenceSession, Tensor } = await import("onnxruntime-node");
    const session = await InferenceSession.create(model!, { executionProviders: ["cpu"] });
    const files = fs.readdirSync(samples!).filter((f) => f.endsWith(".wav"));
    expect(files.length).toBeGreaterThan(0);
    for (const f of files) {
      const ref = JSON.parse(fs.readFileSync(path.join(samples!, f.replace(/\.wav$/, ".json")), "utf8")) as Array<{ pitch: number; start: number; end: number }>;
      const notes = await voiceNotes(readWavMono(fs.readFileSync(path.join(samples!, f))), async (piece) => {
        const data = piece.slice();
        const out = await session.run({ waveform: new Tensor("float32", data, [1, data.length]) });
        return { midi: out.note_midi!.data as Float32Array, rest: out.note_rest!.data as unknown as ArrayLike<boolean>, dur: out.note_dur!.data as Float32Array };
      });
      // SOME's program writes its MIDI at 960 ticks a second: its times are rounded to about a millisecond.
      expect(notes.map((n) => n.pitch), f).toEqual(ref.map((n) => n.pitch));
      notes.forEach((n, i) => {
        expect(Math.abs(n.start - ref[i]!.start), `${f} ${i}`).toBeLessThan(0.003);
        expect(Math.abs(n.end - ref[i]!.end), `${f} ${i}`).toBeLessThan(0.003);
      });
    }
    await session.release();
  }, 600_000);
});
