/**
 * From a stretch of voice to its notes (A5a, ESTUDIO_PISTAS_AUDIO.md, 12): at the model's rate,
 * cut at the silences, each piece through the model, and the notes it gives laid end to end as
 * SOME's own program does (`build_midi_file` in `utils/infer_utils.py`): a note runs for its
 * duration from where the last one ended, rests are left out, and a piece never runs into the
 * next one. The model itself is passed in, so this runs (and is tested) without it.
 */
import type { HeardNote } from "@fourhands/core";
import { resample } from "./resample.js";
import { slice } from "./slicer.js";
import type { MonoAudio } from "./wav.js";

/** The rate the voice model hears at (its `audio_sample_rate`). */
export const VOICE_RATE = 44100;

/** What the model gives for a piece: per note, its pitch (MIDI, with cents), whether it is a rest and how long it lasts in seconds. */
export interface ModelNotes {
  midi: ArrayLike<number>;
  rest: ArrayLike<boolean | number>;
  dur: ArrayLike<number>;
}

export type VoiceModel = (piece: Float32Array) => Promise<ModelNotes>;

/** The notes of a voice, in seconds from the start of `audio`. `progress` goes from 0 to 1. */
export async function voiceNotes(audio: MonoAudio, model: VoiceModel, progress: (done: number) => void = () => {}): Promise<HeardNote[]> {
  const wave = resample(audio.samples, audio.rate, VOICE_RATE);
  const pieces = slice(wave, VOICE_RATE);
  const total = pieces.reduce((s, p) => s + p.samples.length, 0) || 1;
  const notes: HeardNote[] = [];
  let read = 0;
  for (let i = 0; i < pieces.length; i++) {
    const piece = pieces[i]!;
    const next = pieces[i + 1]?.offset;
    const out = await model(piece.samples);
    let start = piece.offset;
    for (let j = 0; j < out.dur.length; j++) {
      let end = start + out.dur[j]!;
      if (next !== undefined && end > next) end = next;
      if (start < end && !out.rest[j]) notes.push({ pitch: Math.round(out.midi[j]!), start, end });
      start = end;
    }
    read += piece.samples.length;
    progress(read / total);
  }
  return notes;
}
