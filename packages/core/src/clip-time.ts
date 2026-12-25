/**
 * Where an audio clip's file is in the song (ESTUDIO_PISTAS_AUDIO.md, 14.2, phase A4a;
 * docs/architecture.md, 4.5). A clip plays at its own speed unless it follows the song's tempo;
 * then each beat of its file falls on a beat of the song, whatever the tempo does there, and the
 * engine plays a copy of the file stretched that way (`clipWarp` says how). The same copy is moved to
 * the song's key, or by the semitones the user says (phase A4b, `clipShift`).
 *
 * Everything that asks "which second of the file sounds here?" comes through this file: the clip's
 * ends and edges, its waveform, what the engine plays and where the notes heard in it go.
 */
import type { AudioClip, KeySignature, Part, Song } from "./model.js";
import { keyAt, secondsAt, tickAtSeconds } from "./tempo.js";
import { PPQ } from "./time.js";

/** What a clip needs to be placed: its start in the song and what of its file it plays. */
export interface PlacedClip {
  start: number;
  audio: Pick<AudioClip, "offset" | "bpm" | "follow">;
}

/** The slowest and the fastest an audio file's own tempo can be said to be. */
export const CLIP_BPM_MIN = 20;
export const CLIP_BPM_MAX = 400;

/** A clip that follows the song's tempo. */
export function clipFollows(audio: Pick<AudioClip, "bpm" | "follow">): audio is { bpm: number; follow: true } {
  return audio.follow === true && audio.bpm !== undefined;
}

const ticksPerSecond = (bpm: number): number => (bpm * PPQ) / 60;

/** The second of its file that falls at a song tick (before its start or past its end too). */
export function clipSecondAt(song: Song, clip: PlacedClip, tick: number): number {
  const { audio, start } = clip;
  if (clipFollows(audio)) return audio.offset + (tick - start) / ticksPerSecond(audio.bpm);
  return audio.offset + secondsAt(song, tick) - secondsAt(song, start);
}

/** The song tick (fractional) where a second of its file falls. */
export function clipTickAt(song: Song, clip: PlacedClip, second: number): number {
  const { audio, start } = clip;
  if (clipFollows(audio)) return start + (second - audio.offset) * ticksPerSecond(audio.bpm);
  return tickAtSeconds(song, secondsAt(song, start) + second - audio.offset);
}

/** The stretch of its file a clip plays, in seconds of the file itself: one that plays it backwards counts from its end. */
export function clipSource(audio: Pick<AudioClip, "offset" | "seconds" | "length" | "reverse">): { offset: number; seconds: number } {
  const { offset, seconds, length } = audio;
  return { offset: audio.reverse ? Math.max(0, length - offset - seconds) : offset, seconds };
}

/** How long a clip is heard, in seconds: from its start to its end, at the song's tempo there. */
export function clipHeardSeconds(song: Song, part: Pick<Part, "start" | "end">): number {
  return secondsAt(song, part.end) - secondsAt(song, part.start);
}

/** A clip's volume (dB) and its fades (seconds as heard), as they sound. */
export interface ClipShape {
  gain: number;
  fadeIn: number;
  fadeOut: number;
  /** How long the clip is heard. */
  seconds: number;
}

/**
 * A2 (ESTUDIO_PISTAS_AUDIO.md, 15): how a clip comes in, how loud it is and how it goes out. The two
 * fades never overlap: in a clip that has become shorter than them (trimmed, covered, a faster
 * song) both shrink by the same.
 */
export function clipShape(song: Song, part: Pick<Part, "start" | "end" | "audio">): ClipShape {
  const seconds = clipHeardSeconds(song, part);
  const { gain = 0, fadeIn = 0, fadeOut = 0 } = part.audio ?? {};
  const by = fadeIn + fadeOut > seconds ? seconds / (fadeIn + fadeOut) : 1;
  return { gain, fadeIn: fadeIn * by, fadeOut: fadeOut * by, seconds };
}

/** How loud a clip is `at` seconds after its start, 0 to 1 times its volume: the engine's curve (ClipPlayer.cpp). */
export function fadeLevel(shape: ClipShape, at: number): number {
  const curve = (x: number) => Math.sin((Math.PI / 2) * Math.max(0, Math.min(1, x)));
  return (shape.fadeIn > 0 ? curve(at / shape.fadeIn) : 1) * (shape.fadeOut > 0 ? curve((shape.seconds - at) / shape.fadeOut) : 1);
}

/**
 * Semitones from audio in `from` to a song in `to`: the ones that make their seven notes the same,
 * the short way round (six at most, and then down). With both major or both minor that takes one
 * tonic to the other; audio in E major in a song in D minor goes to F major, its relative.
 */
export function keyShift(from: KeySignature, to: KeySignature): number {
  const up = ((((to.fifths - from.fifths) * 7) % 12) + 12) % 12;
  return up >= 6 ? up - 12 : up;
}

/**
 * The semitones a clip sounds above its file: to the song's key where it starts, and by hand. Audio
 * with no key of its own (drums; `keyFrom` "song") stays where it is whatever the song does: the key
 * written in it was only the song's when it was told to fit (Fran's drum loop, 23/12/2026).
 */
export function clipShift(song: Song, clip: Pick<Part, "start" | "audio">): number {
  const a = clip.audio;
  if (!a) return 0;
  return (a.toKey && a.key && a.keyFrom !== "song" ? keyShift(a.key, keyAt(song, clip.start)) : 0) + (a.semitones ?? 0);
}

/** How a following clip's file is stretched: the whole file, so trimming it needs nothing new. */
export interface ClipWarp {
  /** Names the stretch: the same file with the same key is the same audio. */
  key: string;
  /** Pairs (second of the file, second of the stretched file), rising, from its start to its end. */
  map: Array<[number, number]>;
  /** Semitones it is moved, 0 for none. */
  semitones: number;
  /** The file goes backwards; `map` speaks of it already turned round. */
  reverse?: true;
}

/** The song tick where the stretched file starts: whole, so an edge's rounding never makes a new one. */
const warpStart = (clip: PlacedClip & { audio: { bpm: number } }): number => Math.round(clip.start - clip.audio.offset * ticksPerSecond(clip.audio.bpm));

/** Closer than this the file is already at the song's tempo: 6 ms in five minutes. */
const SAME_SPEED = 2e-5;

/**
 * The copy a clip needs, or null when it sounds as it is (it goes forwards and follows neither the
 * tempo nor the key, or the song is already at both). With one tempo under it the stretch does not depend on where the clip is,
 * so moving, cutting and copying it need nothing new either; over tempo changes it does.
 */
export function clipWarp(song: Song, clip: Pick<Part, "start" | "audio">): ClipWarp | null {
  const audio = clip.audio;
  if (!audio) return null;
  const semitones = clipShift(song, clip);
  if (!clipFollows(audio) && !semitones && !audio.reverse) return null;
  // Asked on every redraw: kept with the clip (an edit makes another object of it).
  const under = `${clip.start}|${song.tempo}|${JSON.stringify(song.tempoChanges ?? [])}|${semitones}`;
  const known = warps.get(audio);
  if (known?.under === under) return known.warp;
  const stretch = clipFollows(audio) ? makeWarp(song, clip.start, audio) : null;
  // At its own speed, but not at its own pitch: the same length, second by second.
  const { key, map } = stretch ?? { key: `t${1e7}`, map: [[0, 0], [audio.length, audio.length]] as ClipWarp["map"] };
  const name = `${key}${semitones ? `${semitones > 0 ? "u" : "d"}${Math.abs(semitones)}` : ""}${audio.reverse ? "r" : ""}`;
  const warp: ClipWarp | null = !stretch && !semitones && !audio.reverse ? null : { key: name, map, semitones, ...(audio.reverse ? { reverse: true } : {}) };
  warps.set(audio, { under, warp });
  return warp;
}

const warps = new WeakMap<object, { under: string; warp: ClipWarp | null }>();

function makeWarp(song: Song, start: number, audio: AudioClip & { bpm: number; follow: true }): Pick<ClipWarp, "key" | "map"> | null {
  const zero = warpStart({ start, audio });
  const base = secondsAt(song, zero);
  const out = (second: number) => secondsAt(song, zero + second * ticksPerSecond(audio.bpm)) - base;
  const total = out(audio.length);
  const ratio = total / audio.length;
  // A point every half beat of the file: over a ramp, closer or further apart lands worse (14.1).
  const half = 30 / audio.bpm;
  const map: Array<[number, number]> = [[0, 0]];
  for (let k = 1; k * half < audio.length - half / 4; k++) map.push([k * half, out(k * half)]);
  if (map.every(([a, b]) => Math.abs(b - a * ratio) < 0.0005)) {
    if (Math.abs(ratio - 1) < SAME_SPEED) return null;
    return { key: `t${Math.round(ratio * 1e7)}`, map: [[0, 0], [audio.length, total]] };
  }
  map.push([audio.length, total]);
  return { key: `m${hash(map.map(([a, b]) => `${Math.round(a * 1e4)}:${Math.round(b * 1e4)}`).join(","))}`, map };
}

/** Whether a copy goes at another speed than its file: one that is only moved in pitch, or only backwards, does not. */
export const warpStretches = (warp: ClipWarp | null): boolean => !!warp && (warp.map.length > 2 || Math.abs(warp.map.at(-1)![1] / warp.map.at(-1)![0] - 1) > 1e-4);

/** The second of the file the engine plays (the stretched one, if it has one) at a song tick. */
export function clipSoundingSecond(song: Song, clip: Pick<Part, "start" | "audio">, tick: number, warp: ClipWarp | null = clipWarp(song, clip)): number {
  const audio = clip.audio!;
  if (warp && clipFollows(audio)) return Math.max(0, secondsAt(song, tick) - secondsAt(song, warpStart({ start: clip.start, audio })));
  return Math.max(0, clipSecondAt(song, { start: clip.start, audio }, tick));
}

/** 64 bits of FNV-1a in two halves: names a stretch, nothing secret. */
function hash(text: string): string {
  let a = 0x811c9dc5;
  let b = 0x9e3779b9;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    a = Math.imul(a ^ c, 0x01000193);
    b = Math.imul(b ^ c, 0x01000197);
  }
  return (a >>> 0).toString(16).padStart(8, "0") + (b >>> 0).toString(16).padStart(8, "0");
}
