/**
 * The notes of a voice (A5a, ESTUDIO_PISTAS_AUDIO.md, 12): what the app reads in an audio clip,
 * in seconds of its file, becomes a MIDI track under the clip's audio track, at the song's tempo.
 * The reading itself happens outside the core (a model in the app); this only places its notes.
 */
import type { TrackSpec, NoteSpec } from "./commands.js";
import type { Song } from "./model.js";
import { isAudioTrack } from "./model.js";
import { secondsAt, tickAtSeconds } from "./tempo.js";

/** A note read in an audio file: its pitch and where it starts and ends, in seconds of the file. */
export interface HeardNote {
  pitch: number;
  start: number;
  end: number;
}

/** General MIDI «Choir Aahs»: the sound the notes of a voice arrive with (approved sketch notas_5). */
export const VOICE_NOTES_PROGRAM = 52;
/** A voice model gives no loudness per note: one velocity for all, as it would be typed. */
export const VOICE_NOTES_VELOCITY = 80;

/**
 * Where the notes heard in an audio clip go: a new track spec, with the notes at the song's tempo,
 * and its place in the track order, right under the clip's track (approved sketch notas_5).
 *
 * Only what the clip plays counts: its offset into the file, its seconds and, when the next part
 * covers it, its end. A note that starts before the clip is cut at its start; one that ends after
 * it, at its end. A note that keeps nothing is left out.
 */
export function voiceNotesTrack(song: Song, partId: string, heard: readonly HeardNote[], name: string): { spec: TrackSpec; index: number } {
  const part = song.parts?.[partId];
  if (!part?.audio) throw new Error(`Not an audio clip: ${partId}`);
  const track = song.tracks[part.trackId];
  if (!isAudioTrack(track)) throw new Error(`Not an audio track: ${part.trackId}`);
  const { offset, seconds } = part.audio;
  const base = secondsAt(song, part.start);
  // The clip may be cut short by the next part on its track (clip-ends.ts): its end in the song.
  const until = Math.min(base + seconds, secondsAt(song, part.end));
  const notes: NoteSpec[] = [];
  for (const n of heard) {
    const a = Math.max(base, base + n.start - offset);
    const b = Math.min(until, base + n.end - offset);
    if (!(b > a)) continue;
    const start = Math.round(tickAtSeconds(song, a));
    const end = Math.round(tickAtSeconds(song, b));
    if (end <= start) continue;
    notes.push({ pitch: Math.min(127, Math.max(0, Math.round(n.pitch))), start, duration: end - start, velocity: VOICE_NOTES_VELOCITY });
  }
  notes.sort((x, y) => x.start - y.start || x.pitch - y.pitch);
  const index = song.trackOrder.indexOf(part.trackId) + 1;
  return { spec: { name, program: VOICE_NOTES_PROGRAM, notes }, index };
}
