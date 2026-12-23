/**
 * What the user says an audio's own tempo and key are, kept with the file (A4a, asked for by Fran on
 * 23/12/2026; the key, A4b): the same recording added again, in this song or another, starts from
 * what they said and not from what Four Hands hears. It watches the song instead of the panel, so an
 * undo takes it back from the file too, and whatever way there is to say it counts.
 */
import type { AudioClip, KeySignature, Song } from "@fourhands/core";

/** What the user said of a file; null: back to what it had when the app met the change. */
export interface Said {
  bpm?: number | null | undefined;
  key?: KeySignature | null | undefined;
}

type Field = "bpm" | "key";
const FIELDS = [
  ["bpm", "bpmFrom"],
  ["key", "keyFrom"],
] as const;

export class ClipMemory {
  /** What the user said of each clip (as text; null: nothing), by clip id, as last seen. */
  private seen = new Map<string, Record<Field, string | null>>();
  private song: unknown = null;

  constructor(private readonly say: (file: string, said: Said) => void) {}

  /** The song changed. `key` is the open document: another one is only looked at, not learnt from. */
  look(song: Song, key: unknown): void {
    const fresh = key !== this.song;
    this.song = key;
    const clips = Object.entries(song.parts ?? {}).flatMap(([id, part]) => (part.audio ? [{ id, audio: part.audio }] : []));
    const now = new Map<string, Record<Field, string | null>>();
    for (const { id, audio } of clips) now.set(id, { bpm: theirs(audio, "bpm", "bpmFrom"), key: theirs(audio, "key", "keyFrom") });
    if (!fresh) for (const [field, from] of FIELDS) this.learn(field, from, clips, now);
    this.seen = now;
  }

  private learn(field: Field, from: "bpmFrom" | "keyFrom", clips: Array<{ id: string; audio: AudioClip }>, now: Map<string, Record<Field, string | null>>): void {
    const changed = new Map<string, string | null>();
    for (const { id, audio } of clips) {
      const before = this.seen.get(id);
      const mine = now.get(id)![field];
      // A clip not seen before brings what it was added or saved with: nothing was said now.
      if (!before || before[field] === mine) continue;
      if (mine !== null) changed.set(audio.file, mine);
      // The AI writing over it does not mean the user was wrong.
      else if (audio[from] !== "ai" && !changed.has(audio.file)) changed.set(audio.file, null);
    }
    for (const [file, value] of changed) {
      // Taken back in one clip, it may still stand in another of the same file.
      const left = value ?? clips.map((c) => (c.audio.file === file ? now.get(c.id)![field] : null)).find((v) => v !== null) ?? null;
      this.say(file, { [field]: left === null ? null : JSON.parse(left) });
    }
  }
}

function theirs(audio: AudioClip, field: Field, from: "bpmFrom" | "keyFrom"): string | null {
  return audio[from] === "user" && audio[field] !== undefined ? JSON.stringify(audio[field]) : null;
}
