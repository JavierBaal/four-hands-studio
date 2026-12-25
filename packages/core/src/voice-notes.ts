/**
 * The notes of a voice or an instrument (A5a and A5b, ESTUDIO_PISTAS_AUDIO.md, 12 and 13): what
 * the app reads in an audio clip, in seconds of its file, becomes MIDI tracks under the clip's
 * audio track, at the song's tempo.
 * The reading itself happens outside the core (a model in the app); this only places its notes.
 */
import type { TrackSpec, NoteSpec } from "./commands.js";
import type { Song } from "./model.js";
import { isAudioTrack } from "./model.js";
import { clipSecondAt, clipShift, clipTickAt } from "./clip-time.js";

/** A note read in an audio file: its pitch and where it starts and ends, in seconds of the file. */
export interface HeardNote {
  pitch: number;
  start: number;
  end: number;
  /** How strong it was played, when the model says (the instrument one does). */
  velocity?: number;
}

/** What was heard of one voice or instrument: a track to be. */
export interface HeardTrack {
  name: string;
  /** General MIDI sound, from 0. */
  program: number;
  notes: readonly HeardNote[];
}

/** General MIDI «Choir Aahs»: the sound the notes of a voice arrive with (approved sketch notas_5). */
export const VOICE_NOTES_PROGRAM = 52;
/** A voice model gives no loudness per note: one velocity for all, as it would be typed. */
export const VOICE_NOTES_VELOCITY = 80;

/**
 * Where the notes heard in an audio clip go: a new track spec per voice or instrument, with the
 * notes at the song's tempo, and its place in the track order, right under the clip's track and
 * one after another (approved sketches notas_5 and instrumento_5). To be added in this order.
 *
 * Only what the clip plays counts: its offset into the file, its seconds and, when the next part
 * covers it, its end. A note that starts before the clip is cut at its start; one that ends after
 * it, at its end. A note that keeps nothing is left out, and so is a track with no notes.
 */
export function heardTracks(song: Song, partId: string, heard: readonly HeardTrack[]): Array<{ spec: TrackSpec; index: number }> {
  const part = song.parts?.[partId];
  if (!part?.audio) throw new Error(`Not an audio clip: ${partId}`);
  const track = song.tracks[part.trackId];
  if (!isAudioTrack(track)) throw new Error(`Not an audio track: ${part.trackId}`);
  const { offset, seconds, length, reverse } = part.audio;
  // Where the clip sounds higher or lower than its file (A4b), its notes do too.
  const shift = clipShift(song, part);
  const placed = { start: part.start, audio: part.audio };
  // The clip may be cut short by the next part on its track (clip-ends.ts): its end in the song.
  const until = Math.min(offset + seconds, clipSecondAt(song, placed, part.end));
  const first = song.trackOrder.indexOf(part.trackId) + 1;
  const out: Array<{ spec: TrackSpec; index: number }> = [];
  for (const h of heard) {
    const notes: NoteSpec[] = [];
    for (const n of h.notes) {
      // Heard in the file as it was recorded: in a clip that plays it backwards, from its end.
      const [from, to] = reverse ? [length - n.end, length - n.start] : [n.start, n.end];
      const a = Math.max(offset, from);
      const b = Math.min(until, to);
      if (!(b > a)) continue;
      const start = Math.round(clipTickAt(song, placed, a));
      const end = Math.round(clipTickAt(song, placed, b));
      if (end <= start) continue;
      const velocity = Math.min(127, Math.max(1, Math.round(n.velocity ?? VOICE_NOTES_VELOCITY)));
      notes.push({ pitch: Math.min(127, Math.max(0, Math.round(n.pitch) + shift)), start, duration: end - start, velocity });
    }
    if (notes.length === 0) continue;
    notes.sort((x, y) => x.start - y.start || x.pitch - y.pitch);
    out.push({ spec: { name: h.name, program: h.program, notes }, index: first + out.length });
  }
  return out;
}
