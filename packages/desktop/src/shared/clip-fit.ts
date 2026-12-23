/**
 * A4a (ESTUDIO_PISTAS_AUDIO.md, 14.2): what a clip that follows the song's tempo plays. The engine
 * makes a stretched copy of its file once (main/audio-fitter.ts) and the clip player plays it; both
 * sides name that copy the same way, from the file and the stretch it needs, so a plan built before
 * the copy exists is already right: the clip is silent until it arrives.
 */
import { type ClipWarp, type Part, type Song, clipWarp, isAudioTrack } from "@fourhands/core";

/** The name of a file's stretched copy, in the audio folder's own subfolder. */
export function fittedFile(file: string, key: string): string {
  return `${file.replace(/\.wav$/, "")}-${key}.wav`;
}
/** A stretched copy's name, and only that. */
export const isFittedFile = (name: string): boolean => /^[\w.-]+-(t\d+|m[0-9a-f]{16})\.wav$/.test(name);

/** The file the engine plays for a clip, and its stretch when it is a copy. */
export function clipPlays(song: Song, part: Pick<Part, "start" | "audio">): { file: string; warp: ClipWarp | null } {
  const warp = clipWarp(song, part);
  return { file: warp ? fittedFile(part.audio!.file, warp.key) : part.audio!.file, warp };
}

/** A copy the song needs. */
export interface FitWanted {
  /** Its name (`fittedFile`). */
  name: string;
  /** The file it comes from. */
  file: string;
  map: ClipWarp["map"];
}

/** Every copy the song needs, once each. */
export function fitsWanted(song: Song): FitWanted[] {
  const out = new Map<string, FitWanted>();
  for (const part of Object.values(song.parts ?? {})) {
    if (!part.audio || !isAudioTrack(song.tracks[part.trackId])) continue;
    const { file, warp } = clipPlays(song, part);
    if (warp && !out.has(file)) out.set(file, { name: file, file: part.audio.file, map: warp.map });
  }
  return [...out.values()];
}

/** How a copy is. One that is not in the list has not been asked for yet. */
export type FitState = { state: "working"; done: number } | { state: "ready" } | { state: "failed"; error: string };

/** A file's own tempo as Four Hands takes it: its name's, or what it hears in it. */
export interface FileTempo {
  bpm: number;
  from: "name" | "heard";
  /** A loop: its name says its tempo, or it lasts whole bars. It starts following the song's. */
  loop: boolean;
}

/** "105,5": to the hundredth, without zeros that say nothing. */
export function formatBpm(bpm: number, lang: "es" | "en"): string {
  const text = String(Math.round(bpm * 100) / 100);
  return lang === "es" ? text.replace(".", ",") : text;
}

/** The tempo a file's name says ("Bass 90bpm.wav", "BPM_120 kick.wav"). */
export function tempoInName(name: string): number | null {
  const number = "(\\d{2,3}(?:[.,]\\d{1,3})?)";
  const m = new RegExp(`(?<![\\d.,])${number}[\\s_-]*bpm(?![a-z])`, "i").exec(name) ?? new RegExp(`(?<![a-z])bpm[\\s_-]*${number}(?!\\d)`, "i").exec(name);
  const bpm = m ? Number(m[1]!.replace(",", ".")) : Number.NaN;
  return bpm >= 40 && bpm <= 300 ? bpm : null;
}
