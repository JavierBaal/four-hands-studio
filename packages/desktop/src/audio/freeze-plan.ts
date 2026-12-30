/**
 * What the engine plays to freeze tracks (docs/audio-engine.md, 21): the song from its start, with
 * those tracks alone, muted or not. The tracks their effects listen to play too, if the effects go
 * into the audio: without their notes a ducked pad would be frozen with no ducking.
 */
import { type Song, type Track, songAsHeard, tempoSignature } from "@fourhands/core";
import type { ExportPlan } from "../shared/export.js";
import { type ExportRouting, exportMessages } from "./export-plan.js";

/** Null: none of them has a note. */
export function freezePlan(song: Song, ids: readonly string[], effects: boolean, routing: ExportRouting): ExportPlan | null {
  const frozen = new Set(ids);
  let end = 0;
  for (const n of Object.values(song.notes)) if (frozen.has(n.trackId)) end = Math.max(end, n.start + n.duration);
  if (end === 0) return null;
  const heard = songAsHeard(song);
  const listened = new Set(effects ? sources(song, ids) : []);
  const tracks: Record<string, Track> = {};
  for (const id of heard.trackOrder) tracks[id] = { ...(frozen.has(id) ? song.tracks[id]! : heard.tracks[id]!), mute: !frozen.has(id) && !listened.has(id), solo: false };
  // No audio clips: nobody hears them here.
  return exportMessages({ ...heard, tracks, parts: {} }, { from: 0, to: end }, routing);
}

/** The tracks whose notes the effects of `ids` listen to. */
function sources(song: Song, ids: readonly string[]): string[] {
  return ids.flatMap((id) => (song.tracks[id]?.inserts ?? []).flatMap((x) => (x.sidechain ? [x.sidechain.from] : [])));
}

/** Everything that ends up in the audio, to tell whether it changed while the engine was rendering it. */
export function frozenInput(song: Song, ids: readonly string[], effects: boolean): string {
  const notesOf = new Set([...ids, ...(effects ? sources(song, ids) : [])]);
  const notes = Object.values(song.notes).filter((n) => notesOf.has(n.trackId)).map((n) => [n.trackId, n.pitch, n.start, n.duration, n.velocity]);
  const tracks = ids.map((id) => {
    const t = song.tracks[id];
    if (!t) return null;
    const lanes = Object.entries(t.automation ?? {}).filter(([key]) => key.startsWith("inst:") || (effects && key.startsWith("fx:")));
    return [t.output, t.plugin, t.pedal, t.curves, effects ? t.inserts : null, lanes];
  });
  return JSON.stringify([tempoSignature(song), song.meter, song.key, notes, tracks]);
}
