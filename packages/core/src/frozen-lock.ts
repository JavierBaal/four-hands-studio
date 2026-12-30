/**
 * What cannot change in a frozen track (frozen.ts; docs/architecture.md, 4.6): apart, so the
 * document can look at the close of every transaction without depending on the commands.
 */
import type { Op, Path } from "./document.js";
import type { FrozenAudio, Song, Track } from "./model.js";

/** A track's fields that are in its frozen audio, always. */
const INSIDE = new Set(["kind", "program", "sound", "output", "plugin", "sampler", "pedal", "extraEvents", "curves"]);

/** Whether an automation lane is in the audio: the instrument's always, the effects' when they are. */
export const laneInside = (frozen: FrozenAudio, key: string): boolean => key.startsWith("inst:") || (!!frozen.effects && key.startsWith("fx:"));

const valueOf = (op: Op): unknown => (op.op === "set" ? op.value : undefined);

/** The name of a track, frozen before this transaction, whose audio no longer has what the transaction changed; null if none. */
export function frozenTouched(song: Song, ops: readonly Op[], inverses: readonly Op[]): string | null {
  if (!Object.values(song.tracks).some((t) => t.frozen)) return null;
  // Frozen in this very transaction (or again): its audio is new.
  const fresh = new Set(ops.filter((op) => op.path[0] === "tracks" && (op.path.length === 2 || op.path[2] === "frozen")).map((op) => op.path[1]!));
  const locked = (id: unknown): Track | null => {
    const track = typeof id === "string" && !fresh.has(id) ? song.tracks[id] : undefined;
    return track?.frozen ? track : null;
  };
  const trackIdIn = (value: unknown): unknown => (value && typeof value === "object" ? (value as { trackId?: unknown }).trackId : undefined);
  const hit = (path: Path, now: unknown, before: unknown): Track | null => {
    const [root, id, field] = path;
    if ((root === "notes" || root === "parts") && id !== undefined) {
      // A part's name is not in the audio.
      if (root === "parts" && field === "name") return null;
      const owners = field === "trackId" ? [now, before] : [(root === "notes" ? song.notes[id] : song.parts?.[id])?.trackId, trackIdIn(now), trackIdIn(before)];
      for (const owner of owners) if (locked(owner)) return locked(owner);
      return null;
    }
    if (root !== "tracks" || field === undefined) return null;
    const track = locked(id);
    if (!track) return null;
    if (INSIDE.has(field) || (field === "inserts" && track.frozen!.effects)) return track;
    if (field !== "automation") return null;
    const keys = path[3] !== undefined ? [path[3]] : [...Object.keys((now as object | undefined) ?? {}), ...Object.keys((before as object | undefined) ?? {})];
    return keys.some((key) => laneInside(track.frozen!, key)) ? track : null;
  };
  for (const [i, op] of ops.entries()) {
    const track = hit(op.path, valueOf(op), inverses[i] ? valueOf(inverses[i]!) : undefined);
    if (track) return track.name;
  }
  return null;
}
