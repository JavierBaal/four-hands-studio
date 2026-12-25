/**
 * Part commands (ESTUDIO_EDICION_ARREGLO.md, phase 1; docs/architecture.md, 4.4). A part is a
 * frame over a track; its notes are the notes of the track that start inside it. Moving a part
 * moves its notes, its sustain pedal and its expression and modulation points with it, in one
 * transaction (one undo step). Every command checks before it writes.
 */
import { addNotes, setCurve, setPedal, updateNotes } from "./commands.js";
import { CommandError, type Transaction } from "./document.js";
import { CURVE_KINDS, type CcPoint, type CurveKind, type Note, type Part, type PedalSpan, type Song, isAudioTrack } from "./model.js";
import { clipNaturalEnd, cutInTwo, micro, setSpan, withoutFade } from "./audio-clips.js";
import { trackParts } from "./parts-normalize.js";

export { ensureParts, partAt, trackParts } from "./parts-normalize.js";

const NAME_MAX = 200;

function check(condition: boolean, message: string): asserts condition {
  if (!condition) throw new CommandError(message);
}

function isInt(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value);
}

export function getPart(song: Song, id: string): Part {
  const part = song.parts?.[id];
  if (!part) throw new CommandError(`Unknown part: ${id}`);
  return part;
}

/** The notes of a part: those of its track that start inside it, in time order. */
export function partNotes(song: Song, part: Pick<Part, "trackId" | "start" | "end">): Note[] {
  return Object.values(song.notes)
    .filter((n) => n.trackId === part.trackId && n.start >= part.start && n.start < part.end)
    .sort((a, b) => a.start - b.start || a.pitch - b.pitch);
}

function checkRange(start: number, end: number): void {
  check(isInt(start) && start >= 0, `Invalid part start: ${start}`);
  check(isInt(end) && end > start, `A part must end after it starts (${start}-${end})`);
}

function checkFree(song: Song, trackId: string, start: number, end: number, except: ReadonlySet<string> = new Set()): void {
  const other = trackParts(song, trackId).find((p) => !except.has(p.id) && p.start < end && start < p.end);
  check(!other, `It would overlap the part «${other?.name}» on that track`);
}

function checkName(name: string): void {
  check(name.trim().length > 0, "A part needs a name");
  check(name.length <= NAME_MAX, `A part name has at most ${NAME_MAX} characters`);
}

export interface PartSpec {
  trackId: string;
  start: number;
  end: number;
  /** The track's name by default. */
  name?: string;
}

/** An empty part (or one around notes that are already there: they become its notes). */
export function addPart(tx: Transaction, spec: PartSpec): string {
  const track = tx.song.tracks[spec.trackId];
  check(!!track, `Unknown track: ${spec.trackId}`);
  check(!isAudioTrack(track), `«${track.name}» is an audio track: its parts are its audio clips`);
  checkRange(spec.start, spec.end);
  checkFree(tx.song, spec.trackId, spec.start, spec.end);
  const name = spec.name ?? track.name;
  checkName(name);
  if (!tx.song.parts) tx.set(["parts"], {});
  const id = tx.nextId("p");
  tx.set(["parts", id], { id, trackId: spec.trackId, start: spec.start, end: spec.end, name });
  return id;
}

export interface PartChanges {
  start?: number;
  end?: number;
  name?: string;
}

/**
 * Edges and name. An edge stops at the part's notes (ESTUDIO_EDICION_ARREGLO.md, decision 3,
 * as the council decided on 16/12/2026): the start never passes its first note, the end never
 * reaches its last note's start, so what sounds is always what is in the song.
 */
export function updatePart(tx: Transaction, id: string, changes: PartChanges): void {
  const part = getPart(tx.song, id);
  const start = changes.start ?? part.start;
  const end = changes.end ?? part.end;
  checkRange(start, end);
  checkFree(tx.song, part.trackId, start, end, new Set([id]));
  const notes = partNotes(tx.song, part);
  if (notes.length) {
    check(start <= notes[0]!.start, "The start of a part stops at its first note");
    check(end > notes[notes.length - 1]!.start, "The end of a part stops at its last note");
  }
  // An audio clip trims without losing audio (A1, decision 4): its edges move within its file.
  setSpan(tx, id, { start: part.start, end: part.end, audio: part.audio }, start, end);
  if (changes.name !== undefined) {
    const name = changes.name.trim();
    checkName(name);
    if (name !== part.name) tx.set(["parts", id, "name"], name);
  }
}

// ---------------------------------------------------------------------------
// What travels with a part: pedal and curves in its stretch

interface Riders {
  pedal: PedalSpan[];
  curves: Partial<Record<CurveKind, CcPoint[]>>;
}

function ridersOf(song: Song, trackId: string, start: number, end: number): Riders {
  const track = song.tracks[trackId]!;
  const curves: Partial<Record<CurveKind, CcPoint[]>> = {};
  for (const kind of CURVE_KINDS) {
    const pts = (track.curves?.[kind] ?? []).filter((p) => p.tick >= start && p.tick < end);
    if (pts.length) curves[kind] = pts.map((p) => ({ ...p }));
  }
  return { pedal: track.pedal.filter((s) => s.start >= start && s.start < end).map((s) => ({ ...s })), curves };
}

/**
 * Joins spans that overlap, so the pedal stays valid after spans arrive. Spans that only touch
 * stay apart: lifting and pressing again on the same tick is a re-pedal.
 */
function union(spans: readonly PedalSpan[]): PedalSpan[] {
  const out: PedalSpan[] = [];
  for (const s of [...spans].sort((a, b) => a.start - b.start)) {
    const prev = out[out.length - 1];
    if (prev && s.start < prev.end) prev.end = Math.max(prev.end, s.end);
    else out.push({ start: s.start, end: s.end });
  }
  return out;
}

/** Takes the pedal and the curves out of a stretch of a track (a span that began before it is cut there). */
function clearRiders(tx: Transaction, trackId: string, start: number, end: number): void {
  const track = tx.song.tracks[trackId]!;
  const kept = track.pedal
    .filter((s) => s.start < start || s.start >= end)
    .map((s) => (s.start < start && s.end > start ? { start: s.start, end: start } : s));
  if (JSON.stringify(kept) !== JSON.stringify(track.pedal)) setPedal(tx, trackId, kept);
  for (const kind of CURVE_KINDS) if (track.curves?.[kind]?.some((p) => p.tick >= start && p.tick < end)) setCurve(tx, trackId, kind, start, end, []);
}

function putRiders(tx: Transaction, trackId: string, start: number, end: number, riders: Riders, shift: number): void {
  if (riders.pedal.length) {
    const track = tx.song.tracks[trackId]!;
    setPedal(tx, trackId, union([...track.pedal, ...riders.pedal.map((s) => ({ start: s.start + shift, end: s.end + shift }))]));
  }
  for (const kind of CURVE_KINDS) {
    const pts = riders.curves[kind];
    if (pts?.length) setCurve(tx, trackId, kind, start, end, pts.map((p) => ({ tick: p.tick + shift, value: p.value })));
  }
}

/**
 * Makes room on a track (rule 6): the parts there are cut back or split around the stretch, and
 * what was inside it (notes, pedal, curve points) goes, as when a part is dropped over another in
 * the DAWs. `keep`: notes that are on their way somewhere else and must not be deleted.
 */
function clearStretch(tx: Transaction, trackId: string, start: number, end: number, keep: ReadonlySet<string>): void {
  for (const p of trackParts(tx.song, trackId)) {
    if (p.end <= start || p.start >= end) continue;
    // `p` is the song's own object: it changes with the sets below, so read it first.
    const before = { start: p.start, end: p.end, audio: p.audio };
    if (p.start >= start && p.end <= end) tx.remove(["parts", p.id]);
    else if (p.start < start && p.end > end) {
      cutInTwo(tx, p.id, before, start, { id: tx.nextId("p"), trackId, start: end, end: before.end, name: p.name });
    } else if (p.start < start) setSpan(tx, p.id, before, before.start, start);
    else setSpan(tx, p.id, before, end, before.end);
  }
  for (const n of Object.values(tx.song.notes)) {
    if (n.trackId === trackId && n.start >= start && n.start < end && !keep.has(n.id)) tx.remove(["notes", n.id]);
  }
  clearRiders(tx, trackId, start, end);
}

/** Deletes parts with their notes, pedal and curve points. */
export function removeParts(tx: Transaction, ids: readonly string[]): void {
  const parts = [...new Set(ids)].map((id) => getPart(tx.song, id));
  for (const p of parts) {
    for (const n of partNotes(tx.song, p)) tx.remove(["notes", n.id]);
    clearRiders(tx, p.trackId, p.start, p.end);
    tx.remove(["parts", p.id]);
  }
}

export interface PartMove {
  /** In ticks, later (positive) or earlier. */
  ticks?: number;
  /** Tracks down (positive) or up, in the track order: every part moves by the same. */
  tracks?: number;
  /** Copy instead of move (Alt): the copies' notes belong to whoever copies. */
  copy?: boolean;
}

/**
 * Moves or copies parts with their notes, pedal and curves, in time and to other tracks, making
 * room where they land (rule 6). Returns the ids of the parts in their new place, in the order
 * given (new ids when copying).
 */
export function moveParts(tx: Transaction, ids: readonly string[], by: PartMove): string[] {
  const ticks = by.ticks ?? 0;
  const shiftTracks = by.tracks ?? 0;
  check(isInt(ticks) && isInt(shiftTracks), "Parts move by whole ticks and whole tracks");
  check(new Set(ids).size === ids.length && ids.length > 0, "Give each part once");
  const order = tx.song.trackOrder;
  const items = ids.map((id) => {
    const p = getPart(tx.song, id);
    const dest = order[order.indexOf(p.trackId) + shiftTracks];
    check(dest !== undefined, "There is no track there");
    // A clip goes only to an audio track, and a part with notes only to a MIDI track (A1).
    const toAudio = isAudioTrack(tx.song.tracks[dest]);
    check(toAudio === !!p.audio, toAudio ? `«${tx.song.tracks[dest]!.name}» is an audio track: only audio goes there` : `«${tx.song.tracks[dest]!.name}» is a MIDI track: audio does not go there`);
    check(p.start + ticks >= 0, "A part cannot start before the song does");
    return { part: { ...p }, dest, notes: partNotes(tx.song, p), riders: ridersOf(tx.song, p.trackId, p.start, p.end) };
  });
  if (ticks === 0 && shiftTracks === 0 && !by.copy) return [...ids];
  const moving = new Set<string>();
  if (!by.copy) {
    for (const it of items) {
      tx.remove(["parts", it.part.id]);
      clearRiders(tx, it.part.trackId, it.part.start, it.part.end);
      for (const n of it.notes) moving.add(n.id);
    }
  }
  for (const it of items) clearStretch(tx, it.dest, it.part.start + ticks, it.part.end + ticks, moving);
  const out: string[] = [];
  for (const it of items) {
    const start = it.part.start + ticks;
    const end = it.part.end + ticks;
    const id = by.copy ? tx.nextId("p") : it.part.id;
    const moved: Part = { id, trackId: it.dest, start, end, name: it.part.name };
    if (it.part.audio) moved.audio = { ...it.part.audio };
    tx.set(["parts", id], moved);
    if (by.copy) {
      if (it.notes.length) {
        addNotes(
          tx,
          it.dest,
          it.notes.map((n) => {
            const spec: { pitch: number; start: number; duration: number; velocity: number; releaseVelocity?: number } = { pitch: n.pitch, start: n.start + ticks, duration: n.duration, velocity: n.velocity };
            if (n.releaseVelocity !== undefined) spec.releaseVelocity = n.releaseVelocity;
            return spec;
          }),
        );
      }
    } else if (it.notes.length) {
      updateNotes(tx, it.notes.map((n) => ({ id: n.id, start: n.start + ticks, trackId: it.dest })));
    }
    putRiders(tx, it.dest, start, end, it.riders, ticks);
    out.push(id);
  }
  return out;
}

/** D: copies of the parts right after them (after the last one, keeping how they sit). */
export function duplicateParts(tx: Transaction, ids: readonly string[]): string[] {
  const parts = ids.map((id) => getPart(tx.song, id));
  const span = Math.max(...parts.map((p) => p.end)) - Math.min(...parts.map((p) => p.start));
  return moveParts(tx, ids, { ticks: span, copy: true });
}

/** The most times parts are repeated at once. */
export const REPEAT_MAX = 99;

/**
 * How far each repetition of the parts goes, in ticks: where «Duplicate» pressed that many times
 * would put it, each one right after the one before. A clip that keeps its own speed lasts more or fewer
 * ticks after a tempo change, so the steps are not always the same.
 */
export function repeatShifts(song: Song, ids: readonly string[], times: number): number[] {
  const parts = ids.map((id) => getPart(song, id));
  if (!parts.length) return [];
  const start = Math.min(...parts.map((p) => p.start));
  const out: number[] = [];
  let shift = Math.max(...parts.map((p) => p.end)) - start;
  for (let k = 0; k < times; k++) {
    out.push(shift);
    shift = Math.max(...parts.map((p) => (p.audio ? clipNaturalEnd(song, p.start + shift, p.audio) : p.end + shift))) - start;
  }
  return out;
}

/** «Repeat…» (A2): the parts `times` more, one after another. Returns the copies' ids. */
export function repeatParts(tx: Transaction, ids: readonly string[], times: number): string[] {
  check(ids.length > 0, "Give at least one part");
  check(isInt(times) && times >= 1 && times <= REPEAT_MAX, `Parts repeat from 1 to ${REPEAT_MAX} times`);
  return repeatShifts(tx.song, ids, times).flatMap((ticks) => moveParts(tx, ids, { ticks, copy: true }));
}

/**
 * Splits a part in two at a tick. No note is cut (decision 2): a note that crosses the cut stays
 * whole in the part where it starts. The right part keeps the name. Returns its id.
 */
export function splitPart(tx: Transaction, id: string, at: number): string {
  const part = getPart(tx.song, id);
  check(isInt(at) && at > part.start && at < part.end, "The cut must fall inside the part");
  // `part` is the song's own object: its end changes with the set below, so read it first.
  const before = { start: part.start, end: part.end, audio: part.audio };
  const right = tx.nextId("p");
  cutInTwo(tx, id, before, at, { id: right, trackId: part.trackId, start: at, end: before.end, name: part.name });
  return right;
}

/** Joins parts of one track into one, from the first's start to the last's end (any part between joins too). Keeps the first's id and name. */
export function mergeParts(tx: Transaction, ids: readonly string[]): string {
  check(ids.length >= 2, "Join at least two parts");
  const parts = ids.map((id) => getPart(tx.song, id));
  const trackId = parts[0]!.trackId;
  check(parts.every((p) => p.trackId === trackId), "Only parts of the same track can be joined");
  const start = Math.min(...parts.map((p) => p.start));
  const end = Math.max(...parts.map((p) => p.end));
  const first = parts.reduce((a, b) => (b.start < a.start ? b : a));
  if (parts.some((p) => p.audio)) {
    // Clips join only when they are one stretch of one file, one right after the other (A1).
    const all = trackParts(tx.song, trackId).filter((p) => p.start < end && start < p.end);
    const joined = all.every((p, i) => {
      const prev = all[i - 1];
      const same = p.audio?.file === first.audio?.file && p.audio?.follow === first.audio?.follow && (!p.audio?.follow || p.audio.bpm === first.audio?.bpm) &&
        p.audio?.toKey === first.audio?.toKey && (!p.audio?.toKey || JSON.stringify(p.audio.key) === JSON.stringify(first.audio?.key)) && (p.audio?.semitones ?? 0) === (first.audio?.semitones ?? 0) && p.audio?.reverse === first.audio?.reverse;
      return !!p.audio && same && (!prev || (prev.end === p.start && Math.abs(prev.audio!.offset + prev.audio!.seconds - p.audio.offset) < 0.002));
    });
    check(joined, "Only clips that follow on in the same audio can be joined");
    check(all.every((p) => (p.audio!.gain ?? 0) === (first.audio!.gain ?? 0)), "Clips with different volumes cannot be joined");
    const seconds = micro(all.reduce((sum, p) => sum + p.audio!.seconds, 0));
    for (const p of all) if (p.id !== first.id) tx.remove(["parts", p.id]);
    // The way in of the first and the way out of the last; the fades between them go.
    const { fadeOut } = all.at(-1)!.audio!;
    tx.set(["parts", first.id, "audio"], { ...withoutFade(first.audio!, "fadeOut"), ...(fadeOut ? { fadeOut } : {}), seconds: Math.min(seconds, micro(first.audio!.length - first.audio!.offset)) });
    if (first.end !== end) tx.set(["parts", first.id, "end"], end);
    return first.id;
  }
  for (const p of trackParts(tx.song, trackId)) if (p.id !== first.id && p.start < end && start < p.end) tx.remove(["parts", p.id]);
  if (first.start !== start) tx.set(["parts", first.id, "start"], start);
  if (first.end !== end) tx.set(["parts", first.id, "end"], end);
  return first.id;
}
