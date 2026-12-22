/**
 * From a stretch of a recording to its notes, one track per instrument (A5b,
 * ESTUDIO_PISTAS_AUDIO.md, 13): dettato's chain (`pipeline.py`) without its drums. The networks
 * are passed in, so this runs, and is tested, without them.
 *
 * These files follow dettato 2.0.1 (Apache-2.0, THIRD_PARTY_NOTICES.md), rewritten in TypeScript.
 */
import { resample } from "../voice/resample.js";
import type { MonoAudio } from "../voice/wav.js";
import { evidence } from "./evidence.js";
import { ask, noteFeatures, type GrouperModel, type NoteFeatures } from "./grouper.js";
import { repair, type RepairerModel } from "./repairer.js";
import { instrumentTracks, type InstrumentTrack, type Layer } from "./tracks.js";
import { hear, readNotes, type TranscriberModel } from "./transcriber.js";
import { RATE, retune, tuning } from "./tuning.js";

export interface InstrumentModels {
  transcriber: TranscriberModel;
  repairer: RepairerModel;
  grouper: GrouperModel;
  naming: readonly Layer[];
}

/** Every note lasts at least this long before it is given an instrument. */
const MIN_SECONDS = 0.03;
/** The first network's share of the work, on a graphics card and without one much the same. */
const HEARING = 0.9;

/** The tracks heard in `audio`, in seconds from its start. `progress` goes from 0 to 1. */
export async function instrumentNotes(audio: MonoAudio, models: InstrumentModels, progress: (done: number) => void = () => {}): Promise<InstrumentTrack[]> {
  const x = resample(audio.samples, audio.rate, RATE);
  const { ratio } = tuning(x);
  const y = retune(x, ratio);
  const heard = await hear(y, models.transcriber, (d) => progress(d * HEARING));
  let features: NoteFeatures;
  try {
    const notes = readNotes(heard.maps);
    const repaired = await repair(notes, evidence(heard.maps, heard.hidden, notes), models.repairer);
    // A note already sounding when the recording starts is read a hair before it, and dettato then
    // loses it: here it starts with the recording, since a clip is often cut in the middle of a chord.
    features = noteFeatures(
      repaired.map((n) => ({ onset: Math.max(0, n.onset), offset: Math.max(n.offset, n.onset + MIN_SECONDS), pitch: n.pitch })),
      heard,
    );
  } finally {
    // Before the last network, which needs a good deal of memory of its own.
    heard.close();
  }
  const answers = await ask(y, features, models.grouper, (d) => progress(HEARING + d * (1 - HEARING)));
  return instrumentTracks(features, answers, models.naming, ratio);
}
