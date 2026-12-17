/**
 * The ends of audio clips (audio-clips.ts): apart, so the document can keep them right at the
 * close of every transaction without depending on the commands.
 */
import type { Song } from "./model.js";
import { trackParts } from "./parts-normalize.js";
import { secondsAt, tickAtSeconds } from "./tempo.js";

/** The tick where `seconds` of audio from `start` ends, at the song's tempo. */
export function clipNaturalEnd(song: Song, start: number, seconds: number): number {
  return Math.max(start + 1, Math.round(tickAtSeconds(song, secondsAt(song, start) + seconds)));
}

/**
 * The end of every clip from its seconds at the song's tempo (run at the close of every
 * transaction, as the notes are wrapped in parts). A clip that would reach the next part on its
 * track ends there, covered, as a part dropped on another covers it; its seconds stay, so it
 * comes back if that part moves away.
 */
export function syncClipEnds(song: Song, write: { set: (path: string[], value: unknown) => void }): void {
  const audio = Object.values(song.parts ?? {}).filter((p) => p.audio);
  if (!audio.length) return;
  const tracks = new Set(audio.map((p) => p.trackId));
  for (const trackId of tracks) {
    const parts = trackParts(song, trackId);
    parts.forEach((p, i) => {
      if (!p.audio) return;
      const natural = clipNaturalEnd(song, p.start, p.audio.seconds);
      const next = parts[i + 1];
      const end = next ? Math.min(natural, next.start) : natural;
      // A tick either way is rounding: the edge stays where it was put.
      if (Math.abs(end - p.end) > 1 || (next && p.end > next.start)) write.set(["parts", p.id, "end"], Math.max(p.start + 1, end));
    });
  }
}
