/**
 * What the user says an audio's own tempo is, kept with the file (A4a, asked for by Fran on
 * 23/12/2026): the same recording added again, in this song or another, starts from their number and
 * not from what Four Hands hears. It watches the song instead of the panel, so an undo takes the
 * number back from the file too, and whatever way there is to type it counts.
 */
import type { Song } from "@fourhands/core";

export interface TempoNotes {
  /** Keeps the user's tempo of a file; null: back to the one it had when the app met the change. */
  say(file: string, bpm: number | null): void;
}

export class TempoMemory {
  /** Each clip's tempo as the user set it (null: not theirs), by clip id, as last seen. */
  private seen = new Map<string, number | null>();
  private song: unknown = null;

  constructor(private readonly notes: TempoNotes) {}

  /** The song changed. `key` is the open document: another one is only looked at, not learnt from. */
  look(song: Song, key: unknown): void {
    const fresh = key !== this.song;
    this.song = key;
    const now = new Map<string, number | null>();
    const changed = new Map<string, number | null>();
    const theirs = new Map<string, number>();
    for (const [id, part] of Object.entries(song.parts ?? {})) {
      const a = part.audio;
      if (!a) continue;
      const mine = a.bpmFrom === "user" && a.bpm !== undefined ? a.bpm : null;
      now.set(id, mine);
      if (mine !== null) theirs.set(a.file, mine);
      const before = this.seen.get(id);
      // A clip not seen before brings the number it was added or saved with: nothing was typed.
      if (fresh || before === undefined || before === mine) continue;
      if (mine !== null) changed.set(a.file, mine);
      // The AI writing over it does not mean the user was wrong.
      else if (a.bpmFrom !== "ai" && !changed.has(a.file)) changed.set(a.file, null);
    }
    this.seen = now;
    for (const [file, bpm] of changed) this.notes.say(file, bpm ?? theirs.get(file) ?? null);
  }
}
