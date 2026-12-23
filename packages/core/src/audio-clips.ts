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
import { CLIP_BPM_MAX, CLIP_BPM_MIN, clipSecondAt } from "./clip-time.js";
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
}

function checkFile(f: ClipFile): void {
  check(/^[\w.-]{1,200}$/.test(f.file), `Invalid audio file: ${f.file}`);
  check(f.name.trim().length > 0 && f.name.length <= 255, "An audio file needs its name");
  check(Number.isFinite(f.length) && f.length > 0 && f.length < 24 * 3600, `Invalid audio length: ${f.length}`);
  if (f.bpm !== undefined) checkBpm(f.bpm);
  check(!f.follow || f.bpm !== undefined, "An audio file needs its own tempo to follow the song's");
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

/** Sets a part's edges, and its clip with them when it has one. */
export function setSpan(tx: Transaction, id: string, before: Span, start: number, end: number): void {
  if (before.audio) {
    const clip = clipWithin(tx.song, before, start, end);
    tx.set(["parts", id, "audio"], clip);
  }
  if (start !== before.start) tx.set(["parts", id, "start"], start);
  if (end !== before.end) tx.set(["parts", id, "end"], end);
}

/** Room on an audio track for a stretch: clips under it are cut back, split or removed. */
function cutClipsUnder(tx: Transaction, trackId: string, start: number, end: number): void {
  for (const p of trackParts(tx.song, trackId)) {
    if (p.end <= start || p.start >= end) continue;
    const before = { start: p.start, end: p.end, audio: p.audio };
    if (p.start >= start && p.end <= end) tx.remove(["parts", p.id]);
    else if (p.start < start && p.end > end) {
      setSpan(tx, p.id, before, before.start, start);
      const id = tx.nextId("p");
      const tail: Part = { id, trackId, start: end, end: before.end, name: p.name };
      if (before.audio) tail.audio = clipWithin(tx.song, before, end, before.end);
      tx.set(["parts", id], tail);
    } else if (p.start < start) setSpan(tx, p.id, before, before.start, start);
    else setSpan(tx, p.id, before, end, before.end);
  }
}

