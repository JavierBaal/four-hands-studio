/**
 * A4a, A4b (ESTUDIO_PISTAS_AUDIO.md, 14.2): what a clip at the song's tempo or key, or backwards (FX5),
 * plays. A copy of its file is made once (main/audio-fitter.ts) and the clip player plays it; both
 * sides name that copy the same way, from the file and the stretch it needs, so a plan built before
 * the copy exists is already right: the clip is silent until it arrives.
 */
import { CLIP_BPM_MAX, CLIP_BPM_MIN, type ClipFile, type ClipWarp, type Part, type Song, clipWarp, isAudioTrack } from "@fourhands/core";
import type { FileKey } from "./clip-key.js";

/** The name of a file's stretched copy, in the audio folder's own subfolder. */
export function fittedFile(file: string, key: string): string {
  return `${file.replace(/\.wav$/, "")}-${key}.wav`;
}
/** A stretched copy's name, and only that. */
export const isFittedFile = (name: string): boolean => /^[\w.-]+-(t\d+|m[0-9a-f]{16})([ud]\d+)?r?\.wav$/.test(name);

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
  semitones: number;
  /** Backwards: `map` speaks of the file already turned round. */
  reverse?: true;
}

/** Whether a copy goes at its file's own speed: what changes is its pitch, or the way it goes. */
export const isSteady = ({ map }: Pick<FitWanted, "map">): boolean => map.length === 2 && map[1]![0] === map[1]![1];

/** Every copy the song needs, once each. */
export function fitsWanted(song: Song): FitWanted[] {
  const out = new Map<string, FitWanted>();
  for (const part of Object.values(song.parts ?? {})) {
    if (!part.audio || !isAudioTrack(song.tracks[part.trackId])) continue;
    const { file, warp } = clipPlays(song, part);
    if (warp && !out.has(file)) out.set(file, { name: file, file: part.audio.file, map: warp.map, semitones: warp.semitones, ...(warp.reverse ? { reverse: true } : {}) });
  }
  return [...out.values()];
}

/** How a copy is. One that is not in the list has not been asked for yet. */
export type FitState = { state: "working"; done: number } | { state: "ready" } | { state: "failed"; error: string };

/** A file's own tempo as Four Hands takes it: the one the user gave it, its name's, or what it hears in it. */
export interface FileTempo {
  bpm: number;
  from: "user" | "name" | "heard";
  /** A loop: its name says its tempo, or it lasts whole bars. It starts following the song's. */
  loop: boolean;
}

/**
 * A file's tempo for a song that goes at `song` BPM there. A beat heard at 75 may be counted at 150
 * (Fran's voices, 23/12/2026): both are true of the sound, and taking the wrong one would play the
 * clip at double or half speed. So what is only heard is halved or doubled when that brings it close
 * to the song's tempo, and it was not closer already; what the user or the file's name says stays.
 * Close is a third of an octave (26 %): a 106 BPM piano in a song taken down to 72 is still at 106,
 * and is slowed down, as meant.
 */
const CLOSE = 1 / 3;
export function tempoForSong(tempo: FileTempo, song: number): FileTempo {
  if (tempo.from !== "heard") return tempo;
  const far = (bpm: number) => Math.abs(Math.log2(bpm / song));
  const other = [tempo.bpm / 2, tempo.bpm * 2].find((b) => b >= CLIP_BPM_MIN && b <= CLIP_BPM_MAX && far(b) < CLOSE && far(b) < far(tempo.bpm));
  const bpm = other ?? tempo.bpm;
  return { ...tempo, bpm: Math.round(bpm * 1000) / 1000 };
}

/**
 * The tempo and the key an audio is written with when it is added where the song goes at `song`. A
 * tempo that is only heard and does not follow yet is left out: the card proposes it by the song's
 * tempo at each moment, which often is set after the audio comes in.
 */
export function clipArrivesWith({ tempo, key }: { tempo?: FileTempo | undefined; key?: FileKey | undefined }, song: number): Pick<ClipFile, "bpm" | "bpmFrom" | "follow" | "key" | "keyFrom"> {
  const ofKey = key ? { key: key.key, keyFrom: key.from } : {};
  if (!tempo || (tempo.from === "heard" && !tempo.loop)) return ofKey;
  const own = tempoForSong(tempo, song);
  return { bpm: own.bpm, bpmFrom: own.from, follow: own.loop, ...ofKey };
}

/** "105,5": to the hundredth, without zeros that say nothing. */
export function formatBpm(bpm: number, lang: "es" | "en"): string {
  const text = String(Math.round(bpm * 100) / 100);
  return lang === "es" ? text.replace(".", ",") : text;
}

/** What Four Hands takes a file to be by itself. */
export interface FileFacts {
  tempo: FileTempo | null;
  key: FileKey | null;
}

/** "−2", "+3", "0", with the minus sign of a number. */
export const signed = (n: number): string => (n > 0 ? `+${n}` : n < 0 ? `−${-n}` : "0");

const inWords = (text: string, lang: "es" | "en"): string => (lang === "es" ? text.replace(".", ",") : text);

/** A clip's volume, "+4,5", "−3", "0": a tenth of a dB, with its sign. */
export function formatGain(db: number, lang: "es" | "en"): string {
  const n = Math.round(db * 10) / 10;
  return inWords(signed(n), lang);
}

/** A fade's length, "4,0", "0,25", "0": to the hundredth, with one decimal at least. */
export function formatSeconds(seconds: number, lang: "es" | "en"): string {
  const n = Math.round(seconds * 100) / 100;
  return n ? inWords(Number.isInteger(n * 10) ? n.toFixed(1) : n.toFixed(2), lang) : "0";
}

/** A number as people type it: "4,5", "+4.5", "−3", "3 dB", "2 s". Null when it is not one; nothing typed is 0. */
export function typedNumber(text: string): number | null {
  const t = text.trim().replace(/\s*(db|s|seg)$/i, "").replace("−", "-").replace(",", ".");
  if (!t) return 0;
  return /^[-+]?(\d+(\.\d*)?|\.\d+)$/.test(t) ? Number(t) : null;
}

/**
 * The tempo a file's name says ("Bass 90bpm.wav", "BPM_120 kick.wav"). A number on its own says it
 * too when the file lasts whole bars at it, as in the names of sample packs ("DS_145_drum_loop.wav",
 * 6.62 s: four bars at 145).
 */
export function tempoInName(name: string, seconds?: number): number | null {
  const number = "(\\d{2,3}(?:[.,]\\d{1,3})?)";
  const m = new RegExp(`(?<![\\d.,])${number}[\\s_-]*bpm(?![a-z])`, "i").exec(name) ?? new RegExp(`(?<![a-z])bpm[\\s_-]*${number}(?!\\d)`, "i").exec(name);
  const fits = (bpm: number) => bpm >= 40 && bpm <= 300;
  const bpm = m ? Number(m[1]!.replace(",", ".")) : Number.NaN;
  if (fits(bpm)) return bpm;
  if (!seconds) return null;
  for (const [, digits] of name.matchAll(/(?<![\p{L}\p{N}.,])(\d{2,3})(?![\p{L}\p{N}]|[.,]\d)/gu)) {
    const beats = (seconds * Number(digits)) / 60;
    if (fits(Number(digits)) && beats > 3.9 && Math.abs(beats - Math.round(beats / 4) * 4) < 0.03) return Number(digits);
  }
  return null;
}
