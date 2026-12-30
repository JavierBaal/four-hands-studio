/**
 * Audio clips (ESTUDIO_PISTAS_AUDIO.md, phase A1; docs/architecture.md, 4.5): parts of an audio
 * track that play a stretch of a file. A clip starts at a tick (it follows its bar when the tempo
 * changes) and lasts a number of seconds of its file, so its end in ticks follows the tempo:
 * `syncClipEnds` puts it right at the close of every transaction. A clip that follows the song's
 * tempo (A4a, clip-time.ts) lasts beats instead, and its audio is stretched to them.
 *
 * The edges trim without losing audio: the left one moves where in the file the clip starts, so
 * the audio does not slide; the right one, how much of it plays. Neither goes past the file.
 */
import { CommandError, type Transaction } from "./document.js";
import { CLIP_BPM_MAX, CLIP_BPM_MIN, clipHeardSeconds, clipSecondAt, clipTickAt } from "./clip-time.js";
import { type AudioClip, type ClipFrom, type KeySignature, type Part, type Song, isAudioTrack } from "./model.js";
import { trackParts } from "./parts-normalize.js";
import { clipNaturalEnd } from "./clip-ends.js";

export { clipNaturalEnd, syncClipEnds } from "./clip-ends.js";

/** Seconds are kept to the microsecond: a file says the same in every computer. */
export const micro = (s: number): number => Math.round(s * 1e6) / 1e6;
/** Room for rounding when an edge reaches the start or the end of its file (a tick's seconds). */
const SLACK = 0.0005;

function check(condition: boolean, message: string): asserts condition {
  if (!condition) throw new CommandError(message);
}

/** A part's edges and clip as they were, read before a change. */
export interface Span {
  start: number;
  end: number;
  audio?: AudioClip | undefined;
}

/** A file being added: what it is and how long it lasts. */
export interface ClipFile {
  file: string;
  name: string;
  /** Seconds. */
  length: number;
  /** Its own tempo, if known, and whether it starts following the song's (a loop does). */
  bpm?: number;
  bpmFrom?: ClipFrom;
  follow?: boolean;
  /** Its own key, if known. */
  key?: KeySignature;
  keyFrom?: ClipFrom;
  /** It arrives fitted to the song's key (a sample heard that way), and moved by hand. */
  toKey?: boolean;
  semitones?: number;
}

function checkFile(f: ClipFile): void {
  check(/^[\w.-]{1,200}$/.test(f.file), `Invalid audio file: ${f.file}`);
  check(f.name.trim().length > 0 && f.name.length <= 255, "An audio file needs its name");
  check(Number.isFinite(f.length) && f.length > 0 && f.length < 24 * 3600, `Invalid audio length: ${f.length}`);
  if (f.bpm !== undefined) checkBpm(f.bpm);
  check(!f.follow || f.bpm !== undefined, "An audio file needs its own tempo to follow the song's");
  check(!f.toKey || !!f.key, "An audio file needs its own key to go to the song's");
  check(f.semitones === undefined || (Number.isInteger(f.semitones) && Math.abs(f.semitones) <= CLIP_SEMITONES), `Invalid semitones of an audio clip: ${f.semitones}`);
}

function checkBpm(bpm: number): void {
  check(Number.isFinite(bpm) && bpm >= CLIP_BPM_MIN && bpm <= CLIP_BPM_MAX, `Invalid tempo of an audio clip: ${bpm} (${CLIP_BPM_MIN} to ${CLIP_BPM_MAX} BPM)`);
}

/** A tempo as it is kept: to the thousandth, finer than anyone types or than it is heard. */
const cleanBpm = (bpm: number): number => Math.round(bpm * 1000) / 1000;

function cleanKey(key: KeySignature): KeySignature {
  check(Number.isInteger(key.fifths) && Math.abs(key.fifths) <= 7 && (key.mode === "major" || key.mode === "minor"), "Invalid key of an audio clip");
  return { fifths: key.fifths, mode: key.mode };
}

/** The most a clip is moved by hand, either way: an octave. */
export const CLIP_SEMITONES = 12;

/**
 * A4a, A4b: the clips' own tempo and key, whether they follow the song's, and their semitones by
 * hand. Their starts and what they play of their files stay; following the tempo moves their ends
 * (`syncClipEnds`). A tempo or a key without a source is whose the change is.
 */
export interface ClipFit {
  bpm?: number;
  bpmFrom?: ClipFrom;
  follow?: boolean;
  key?: KeySignature;
  keyFrom?: ClipFrom;
  toKey?: boolean;
  semitones?: number;
}
export function setClipFit(tx: Transaction, ids: readonly string[], fit: ClipFit): void {
  check(ids.length > 0, "Give at least one clip");
  if (fit.bpm !== undefined) checkBpm(fit.bpm);
  const { semitones } = fit;
  check(semitones === undefined || (Number.isInteger(semitones) && Math.abs(semitones) <= CLIP_SEMITONES), `Invalid semitones of an audio clip: ${semitones} (${CLIP_SEMITONES} at most, up or down)`);
  for (const id of ids) {
    const audio = tx.song.parts?.[id]?.audio;
    check(!!audio, `Not an audio clip: ${id}`);
    const { name } = tx.song.parts![id]!;
    const next: AudioClip = { ...audio };
    if (fit.bpm !== undefined) Object.assign(next, { bpm: cleanBpm(fit.bpm), bpmFrom: fit.bpmFrom ?? tx.actor.by });
    if (fit.follow === false) delete next.follow;
    if (fit.follow) next.follow = true;
    if (fit.key) Object.assign(next, { key: cleanKey(fit.key), keyFrom: fit.keyFrom ?? tx.actor.by });
    if (fit.toKey === false) delete next.toKey;
    if (fit.toKey) next.toKey = true;
    if (semitones !== undefined) next.semitones = semitones;
    if (!next.semitones) delete next.semitones;
    check(!next.follow || next.bpm !== undefined, `«${name}» needs its own tempo to follow the song's`);
    check(!next.toKey || !!next.key, `«${name}» needs its own key to be moved to the song's`);
    if (JSON.stringify(next) !== JSON.stringify(audio)) tx.set(["parts", id, "audio"], next);
  }
}

/** A clip's own volume goes from here to here, in dB. */
export const CLIP_GAIN_MIN = -24;
export const CLIP_GAIN_MAX = 12;

/** A2: the clips' own volume in dB and their fades in seconds; 0 takes them away. */
export interface ClipShaping {
  gain?: number;
  fadeIn?: number;
  fadeOut?: number;
}
export function setClipShape(tx: Transaction, ids: readonly string[], shape: ClipShaping): void {
  check(ids.length > 0, "Give at least one clip");
  const { gain } = shape;
  check(gain === undefined || (Number.isFinite(gain) && gain >= CLIP_GAIN_MIN && gain <= CLIP_GAIN_MAX), `Invalid volume of an audio clip: ${gain} (${CLIP_GAIN_MIN} to ${CLIP_GAIN_MAX} dB)`);
  for (const fade of [shape.fadeIn, shape.fadeOut]) check(fade === undefined || (Number.isFinite(fade) && fade >= 0), `Invalid fade of an audio clip: ${fade}`);
  for (const id of ids) {
    const part = tx.song.parts?.[id];
    check(!!part?.audio, `Not an audio clip: ${id}`);
    const next: AudioClip = { ...part.audio };
    // A tenth of a dB and a millisecond: finer than anyone hears.
    if (gain !== undefined) next.gain = Math.round(gain * 10) / 10;
    if (shape.fadeIn !== undefined) next.fadeIn = Math.round(shape.fadeIn * 1000) / 1000;
    if (shape.fadeOut !== undefined) next.fadeOut = Math.round(shape.fadeOut * 1000) / 1000;
    if (shape.fadeIn !== undefined || shape.fadeOut !== undefined) {
      const lasts = clipHeardSeconds(tx.song, part);
      check((next.fadeIn ?? 0) + (next.fadeOut ?? 0) <= lasts + 0.002, `«${part.name}» lasts ${lasts.toFixed(2)} s: its fades do not fit in it (${next.fadeIn ?? 0} s in and ${next.fadeOut ?? 0} s out)`);
    }
    if (!next.gain) delete next.gain;
    if (!next.fadeIn) delete next.fadeIn;
    if (!next.fadeOut) delete next.fadeOut;
    if (JSON.stringify(next) !== JSON.stringify(part.audio)) tx.set(["parts", id, "audio"], next);
  }
}

/**
 * A clip as it is seen, turned round: the stretch of its file it plays, and its fades with it (what
 * was the way out is the way in). Kept as it was, a fade out would take away the hit a reversed
 * cymbal ends in. What the next part covers is not heard, so it is not turned round either.
 */
function turned(song: Song, part: Pick<Part, "start" | "end" | "audio">): AudioClip {
  const a = part.audio!;
  const covered = clipNaturalEnd(song, part.start, a) - part.end > 1;
  const seconds = covered ? micro(clipSecondAt(song, { start: part.start, audio: a }, part.end) - a.offset) : a.seconds;
  const { fadeIn, fadeOut, reverse, ...rest } = a;
  return {
    ...rest,
    offset: micro(Math.max(0, a.length - a.offset - seconds)),
    seconds,
    ...(fadeOut ? { fadeIn: fadeOut } : {}),
    ...(fadeIn ? { fadeOut: fadeIn } : {}),
    ...(reverse ? {} : { reverse: true }),
  };
}

/** FX5, «Invertir»: the clips turned round where they are; with `reverse`, only those that are not that way already. */
export function reverseClips(tx: Transaction, ids: readonly string[], reverse?: boolean): void {
  check(ids.length > 0, "Give at least one clip");
  for (const id of ids) {
    const part = tx.song.parts?.[id];
    check(!!part?.audio, `Not an audio clip: ${id}`);
    if (reverse !== undefined && reverse === (part.audio.reverse === true)) continue;
    tx.set(["parts", id, "audio"], turned(tx.song, part));
  }
}

/** The shortest copy worth putting before a clip, in seconds as heard. */
const LEAST_BEFORE = 0.05;

/** Where the free room before a clip starts on its track: at the end of the part before it, or the song's start. */
const roomFrom = (song: Song, part: Part): number => Math.max(0, ...trackParts(song, part.trackId).filter((p) => p.id !== part.id && p.start < part.start).map((p) => p.end));

/** Whether a reversed copy fits before a clip. */
export const fitsBefore = (song: Song, part: Part): boolean => clipHeardSeconds(song, { start: roomFrom(song, part), end: part.start }) >= LEAST_BEFORE;

/**
 * FX5, «Copia al revés delante»: a copy of each clip, turned round, that ends where the clip
 * starts: the swell that leads into its hit. Where it does not fit it loses its beginning, and never
 * covers another part. Clips with no room before them are left out; with none at all, it says so.
 */
export function reversedBefore(tx: Transaction, ids: readonly string[]): string[] {
  check(ids.length > 0, "Give at least one clip");
  const out: string[] = [];
  for (const id of ids) {
    const part = tx.song.parts?.[id];
    check(!!part?.audio, `Not an audio clip: ${id}`);
    if (!fitsBefore(tx.song, part)) continue;
    const audio = turned(tx.song, part);
    const from = roomFrom(tx.song, part);
    // What of it fits, at the song's tempo there; and if all of it does, how far back it starts.
    const room = micro(clipSecondAt(tx.song, { start: from, audio }, part.start) - audio.offset);
    const whole = room >= audio.seconds;
    const start = whole ? Math.max(from, Math.round(clipTickAt(tx.song, { start: part.start, audio }, audio.offset - audio.seconds))) : from;
    if (!whole) {
      audio.offset = micro(audio.offset + audio.seconds - room);
      audio.seconds = room;
    }
    const copy = tx.nextId("p");
    tx.set(["parts", copy], { id: copy, trackId: part.trackId, start, end: part.start, name: part.name, audio });
    out.push(copy);
  }
  check(out.length > 0, "There is no room before the clip: move it, or what is before it");
  return out;
}

/** A clip cut in two: the way in stays with the first half and the way out with the second. */
export function withoutFade(audio: AudioClip, side: "fadeIn" | "fadeOut"): AudioClip {
  const next = { ...audio };
  delete next[side];
  return next;
}

/** The name a clip shows: the file's, without its extension. */
export function clipName(fileName: string): string {
  return fileName.replace(/\.[a-z0-9]{2,4}$/i, "").slice(0, 200) || fileName.slice(0, 200);
}

/**
 * Adds files to an audio track from `at`, one after another, each whole. What was there goes, as
 * when a part is dropped over another. Returns the new parts' ids.
 */
export function addClips(tx: Transaction, trackId: string, at: number, files: readonly ClipFile[]): string[] {
  const track = tx.song.tracks[trackId];
  check(!!track, `Unknown track: ${trackId}`);
  check(isAudioTrack(track), `«${track.name}» is not an audio track`);
  check(Number.isInteger(at) && at >= 0, `Invalid start: ${at}`);
  check(files.length > 0, "Give at least one file");
  files.forEach(checkFile);
  if (!tx.song.parts) tx.set(["parts"], {});
  const ids: string[] = [];
  let start = at;
  for (const f of files) {
    const audio: AudioClip = { file: f.file, name: f.name, offset: 0, seconds: micro(f.length), length: micro(f.length) };
    if (f.bpm !== undefined) Object.assign(audio, { bpm: cleanBpm(f.bpm), bpmFrom: f.bpmFrom ?? tx.actor.by });
    if (f.follow) audio.follow = true;
    if (f.key) Object.assign(audio, { key: cleanKey(f.key), keyFrom: f.keyFrom ?? tx.actor.by });
    if (f.toKey) audio.toKey = true;
    if (f.semitones) audio.semitones = f.semitones;
    const end = clipNaturalEnd(tx.song, start, audio);
    cutClipsUnder(tx, trackId, start, end);
    const id = tx.nextId("p");
    tx.set(["parts", id], { id, trackId, start, end, name: clipName(f.name), audio });
    ids.push(id);
    start = end;
  }
  return ids;
}

/**
 * A clip with new edges, in the same file: the left edge moves where in the file it starts, the
 * right one how much plays. `before` is the part as it was (read before any change to it).
 */
export function clipWithin(song: Song, before: Pick<Span, "start" | "audio">, start: number, end: number): AudioClip {
  const a = before.audio!;
  const placed = { start: before.start, audio: a };
  const offset = micro(clipSecondAt(song, placed, start));
  const seconds = micro(clipSecondAt(song, placed, end) - clipSecondAt(song, placed, start));
  check(offset >= -SLACK, "The start of a clip stops at the start of its audio");
  check(offset + seconds <= a.length + SLACK, "The end of a clip stops at the end of its audio");
  const o = Math.max(0, offset);
  return { ...a, offset: o, seconds: micro(Math.min(seconds, a.length - o)) };
}

/** Sets a part's edges, and its clip with them when it has one. Its fades stay: they go with its edges. */
export function setSpan(tx: Transaction, id: string, before: Span, start: number, end: number): void {
  if (before.audio) {
    const clip = clipWithin(tx.song, before, start, end);
    tx.set(["parts", id, "audio"], clip);
  }
  if (start !== before.start) tx.set(["parts", id, "start"], start);
  if (end !== before.end) tx.set(["parts", id, "end"], end);
}

/**
 * Leaves a part up to `at` and puts `tail` as what goes on from its own start: a cut, or something
 * dropped on the part's middle. A clip's halves share its file and its volume, and each keeps the fade on its side.
 */
export function cutInTwo(tx: Transaction, id: string, before: Span, at: number, tail: Part): void {
  if (before.audio) {
    tail.audio = withoutFade(clipWithin(tx.song, before, tail.start, before.end), "fadeIn");
    setSpan(tx, id, { ...before, audio: withoutFade(before.audio, "fadeOut") }, before.start, at);
  } else setSpan(tx, id, before, before.start, at);
  tx.set(["parts", tail.id], tail);
}

/** Room on an audio track for a stretch: clips under it are cut back, split or removed. */
function cutClipsUnder(tx: Transaction, trackId: string, start: number, end: number): void {
  for (const p of trackParts(tx.song, trackId)) {
    if (p.end <= start || p.start >= end) continue;
    const before = { start: p.start, end: p.end, audio: p.audio };
    if (p.start >= start && p.end <= end) tx.remove(["parts", p.id]);
    else if (p.start < start && p.end > end) {
      const tail: Part = { id: tx.nextId("p"), trackId, start: end, end: before.end, name: p.name };
      cutInTwo(tx, p.id, before, start, tail);
    } else if (p.start < start) setSpan(tx, p.id, before, before.start, start);
    else setSpan(tx, p.id, before, end, before.end);
  }
}

