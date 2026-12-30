/**
 * Frozen tracks (docs/architecture.md, 4.6): a track that sounds through a plugin plays its own
 * sound already rendered to audio, and its plugins leave the engine. The score stays in the song as
 * it was, visible but closed to changes until the track is unfrozen.
 *
 * The rule lives here and not in each command: the lock (frozen-lock.ts) looks at what a
 * transaction wrote, so no way of writing notes, today's or a future one, can leave a frozen track sounding like a score
 * it no longer has. Undo and redo go through no check: they go back to a state that was right.
 */
import { addClips } from "./audio-clips.js";
import { cloneTrack } from "./clone-track.js";
import { CommandError, type Transaction } from "./document.js";
import { laneInside } from "./frozen-lock.js";
import type { AutomationLane, FrozenAudio, Part, Song, Track } from "./model.js";
import { tickAtSeconds } from "./tempo.js";

/** What a render brings: the track, its file and how long it is. */
export interface FreezeSpec {
  id: string;
  /** The file in the audio folder. */
  file: string;
  /** Its length in seconds: from the start of the song to the end of the tail. */
  seconds: number;
  /** Its effects are in the audio (and leave the engine too). */
  effects?: boolean;
}

/** What the audio of a frozen track was rendered at: with another tempo it no longer fits the song. */
export function tempoSignature(song: Pick<Song, "tempo" | "tempoChanges">): string {
  return JSON.stringify([song.tempo, ...(song.tempoChanges ?? [])]);
}

/** The tempo changed since it was frozen: its audio no longer fits, and it has to be frozen again. */
export function frozenStale(song: Pick<Song, "tempo" | "tempoChanges">, track: Pick<Track, "frozen">): boolean {
  return !!track.frozen && track.frozen.tempo !== tempoSignature(song);
}

/** Only a track that plays through a plugin: the built-in sounds take next to nothing. */
export function canFreeze(track: Track | undefined): boolean {
  return !!track && track.kind !== "audio" && track.output === "plugin" && !!track.plugin;
}

// ---------------------------------------------------------------------------
// Commands

/** Freezes tracks already rendered (again, when they were frozen): one undo step for all of them. */
export function freezeTracks(tx: Transaction, list: readonly FreezeSpec[]): void {
  const tempo = tempoSignature(tx.song);
  for (const spec of list) {
    const track = tx.song.tracks[spec.id];
    if (!track) throw new CommandError(`Unknown track: ${spec.id}`);
    if (!canFreeze(track)) throw new CommandError(`«${track.name}» does not sound through a plugin: there is nothing to freeze`);
    if (!/^[\w.-]{1,200}$/.test(spec.file) || !(spec.seconds > 0)) throw new CommandError(`Invalid frozen audio for «${track.name}»`);
    const frozen: FrozenAudio = { file: spec.file, seconds: spec.seconds, tempo };
    if (spec.effects) frozen.effects = true;
    tx.set(["tracks", spec.id, "frozen"], frozen);
  }
}

export function unfreezeTracks(tx: Transaction, ids: readonly string[]): void {
  for (const id of ids) {
    if (!tx.song.tracks[id]) throw new CommandError(`Unknown track: ${id}`);
    if (tx.song.tracks[id]!.frozen) tx.remove(["tracks", id, "frozen"]);
  }
}

/**
 * The frozen audio as an audio track of its own, right under it and with its mix (and its effects,
 * when they are not in the audio): to cut it, stretch it or turn it round. The original stays
 * frozen and muted. Returns the new track's id.
 */
export function frozenToAudio(tx: Transaction, id: string, name: string): string {
  const track = tx.song.tracks[id];
  if (!track?.frozen) throw new CommandError(`«${track?.name ?? id}» is not frozen`);
  const frozen = track.frozen;
  if (frozenStale(tx.song, track)) throw new CommandError(`The audio of «${track.name}» was rendered at another tempo: freeze it again first`);
  // Its mix automation goes on: the copy sounds as the frozen track did.
  const kept = Object.entries(track.automation ?? {}).filter(([key]) => !key.startsWith("inst:") && !(frozen.effects && key.startsWith("fx:")));
  const copyId = cloneTrack(tx, id, { name });
  const copy = tx.song.tracks[copyId]!;
  const audio: Track = { ...structuredClone(copy), kind: "audio", program: null, mute: track.mute, solo: track.solo };
  for (const key of ["output", "plugin", "sampler", "library", "sound", "curves", "frozen"] as const) delete audio[key];
  if (frozen.effects) delete audio.inserts;
  if (kept.length) {
    const lanes: Record<string, AutomationLane> = {};
    const ids = new Map((track.inserts ?? []).map((x, i) => [x.id, copy.inserts?.[i]?.id ?? x.id]));
    for (const [key, lane] of kept) lanes[key.replace(/^fx:(x\d+):/, (_, x: string) => `fx:${ids.get(x) ?? x}:`)] = structuredClone(lane);
    audio.automation = lanes;
  }
  tx.set(["tracks", copyId], audio);
  addClips(tx, copyId, 0, [{ file: frozen.file, name: `${name}.wav`, length: frozen.seconds }]);
  tx.set(["tracks", id, "mute"], true);
  if (track.solo) tx.set(["tracks", id, "solo"], false);
  return copyId;
}

// ---------------------------------------------------------------------------
// How it sounds

/** The last answer for a song. The same object changes in place (the window's copy, the document's), so its revision counts too. */
const sounding = new WeakMap<Song, Song>();

/**
 * The song as the engine plays it: each frozen track is an audio track with one clip, its audio from
 * the start of the song, and without what is already inside it. Everything after that (playback,
 * export, stems, the AI's ear) treats it as the audio track it now is.
 *
 * Its notes stay, because the song still ends where they end and because an effect of another track
 * may be listening to them (`Track.frozen` in the result tells whoever plays them to keep them out
 * of the clip player: audio/schedule.ts).
 */
export function songAsHeard(song: Song): Song {
  const frozen = song.trackOrder.map((id) => song.tracks[id]).filter((t): t is Track & { frozen: FrozenAudio } => !!t?.frozen);
  if (!frozen.length) return song;
  const known = sounding.get(song);
  if (known?.revision === song.revision) {
    known.context = song.context;
    return known;
  }
  const tracks = { ...song.tracks };
  const parts: Record<string, Part> = {};
  const ids = new Set(frozen.map((t) => t.id));
  for (const [key, p] of Object.entries(song.parts ?? {})) if (!ids.has(p.trackId)) parts[key] = p;
  for (const t of frozen) {
    const { output, plugin, sound, inserts, automation, ...rest } = t;
    const next: Track = { ...rest, kind: "audio", program: null };
    if (inserts && !t.frozen.effects) next.inserts = inserts;
    const lanes = Object.entries(automation ?? {}).filter(([key]) => !laneInside(t.frozen, key));
    if (lanes.length) next.automation = Object.fromEntries(lanes);
    tracks[t.id] = next;
    const { file, seconds } = t.frozen;
    const id = `frozen-${t.id}`;
    parts[id] = { id, trackId: t.id, start: 0, end: Math.max(1, Math.round(tickAtSeconds(song, seconds))), name: t.name, audio: { file, name: t.name, offset: 0, seconds, length: seconds } };
  }
  const out: Song = { ...song, tracks, parts };
  sounding.set(song, out);
  return out;
}
