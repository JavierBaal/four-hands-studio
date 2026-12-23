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
import { type AudioClip, type ClipTempoFrom, type Part, type Song, isAudioTrack } from "./model.js";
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
  bpmFrom?: ClipTempoFrom;
  follow?: boolean;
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

/**
 * A4a: the clips' own tempo, and whether they follow the song's. Their starts and what they play of
 * their files stay; their ends move (`syncClipEnds`). A tempo without a source is whose the change is.
 */
export interface ClipTempo {
  bpm?: number;
  bpmFrom?: ClipTempoFrom;
  follow?: boolean;
}
export function setClipTempo(tx: Transaction, ids: readonly string[], tempo: ClipTempo): void {
  check(ids.length > 0, "Give at least one clip");
  if (tempo.bpm !== undefined) checkBpm(tempo.bpm);
  for (const id of ids) {
    const audio = tx.song.parts?.[id]?.audio;
    check(!!audio, `Not an audio clip: ${id}`);
    const next: AudioClip = { ...audio };
    if (tempo.bpm !== undefined) Object.assign(next, { bpm: cleanBpm(tempo.bpm), bpmFrom: tempo.bpmFrom ?? tx.actor.by });
    if (tempo.follow === false) delete next.follow;
    if (tempo.follow) next.follow = true;
    check(!next.follow || next.bpm !== undefined, `«${tx.song.parts![id]!.name}» needs its own tempo to follow the song's`);
    if (next.bpm !== audio.bpm || next.bpmFrom !== audio.bpmFrom || next.follow !== audio.follow) tx.set(["parts", id, "audio"], next);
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

