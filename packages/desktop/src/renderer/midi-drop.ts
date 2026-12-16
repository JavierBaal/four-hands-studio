/**
 * A MIDI file dropped onto the song: a phrase dragged out of a plugin (which writes it as a
 * temporary .mid), or a file from the file browser. It lands as notes where it is let go of, as in
 * the DAWs: on a track, on the piano roll's track, or under the tracks as new tracks. The whole
 * drop is one command list, so one undo step.
 *
 * Pure except for reading the file's bytes: the planning is tested in midi-drop.test.ts.
 */
import { type CommandData, type MidiFragment, type PedalSpan, type Song, PPQ } from "@fourhands/core";

const MIDI_NAME = /\.(mid|midi|smf|kar)$/i;

/**
 * True for a MIDI file. Some plugins name the file they drag without an extension, so the
 * header is read too ("MThd", the first four bytes of every standard MIDI file).
 */
export async function isMidiFile(file: File): Promise<boolean> {
  if (MIDI_NAME.test(file.name)) return true;
  if (file.size < 14) return false;
  const head = new Uint8Array(await file.slice(0, 4).arrayBuffer());
  return head[0] === 0x4d && head[1] === 0x54 && head[2] === 0x68 && head[3] === 0x64;
}

/** The file's name without its extension, for a new track and for the history. */
export function baseName(fileName: string): string {
  return fileName.replace(MIDI_NAME, "").trim() || fileName;
}

/** Where a fragment lands: a track (null: new tracks under the others) and the tick of its start. */
export interface MidiDropTarget {
  trackId: string | null;
  tick: number;
}

export type MidiDropPlan =
  | { kind: "notes"; trackId: string; commands: CommandData[]; notes: number; first: number; last: number }
  | { kind: "tracks"; commands: CommandData[]; tracks: number; first: number; last: number }
  | { kind: "empty" }
  | { kind: "full" };

/** Joins pedal spans that touch or overlap (two parts of a file may both hold the pedal). */
export function unionSpans(spans: readonly PedalSpan[]): PedalSpan[] {
  const out: PedalSpan[] = [];
  for (const s of [...spans].sort((a, b) => a.start - b.start)) {
    const prev = out[out.length - 1];
    if (prev && s.start <= prev.end) prev.end = Math.max(prev.end, s.end);
    else out.push({ start: s.start, end: s.end });
  }
  return out;
}

/**
 * The commands for a dropped fragment.
 * - On a track: every part of the file goes into that track (a plugin's phrase is one part; a
 *   file with several is merged, as the user chose that track). The file's pedal replaces the
 *   track's pedal only inside the dropped stretch, like a recorded take.
 * - Under the tracks: one new track per part, with the file's instrument and name (or the file's
 *   name), each arriving with its notes in the same command.
 */
export function planMidiDrop(song: Song, fragment: MidiFragment, target: MidiDropTarget, fileName: string, maxTracks: number): MidiDropPlan {
  if (fragment.parts.length === 0) return { kind: "empty" };
  const at = Math.max(0, Math.round(target.tick));
  const shift = <T extends { start: number }>(x: T): T => ({ ...x, start: x.start + at });
  const first = at + Math.min(...fragment.parts.map((p) => p.notes[0]?.start ?? 0));
  const last = at + Math.max(PPQ / 4, fragment.length);
  const track = target.trackId ? song.tracks[target.trackId] : undefined;
  if (track) {
    const notes = fragment.parts.flatMap((p) => p.notes.map(shift)).sort((a, b) => a.start - b.start || a.pitch - b.pitch);
    const commands: CommandData[] = [{ type: "addNotes", trackId: track.id, notes }];
    const pedal = unionSpans(fragment.parts.flatMap((p) => p.pedal.map((s) => ({ start: s.start + at, end: s.end + at }))));
    if (pedal.length) {
      const kept = track.pedal.filter((p) => p.end <= first || p.start >= last);
      commands.push({ type: "setPedal", trackId: track.id, spans: unionSpans([...kept, ...pedal]) });
    }
    return { kind: "notes", trackId: track.id, commands, notes: notes.length, first, last };
  }
  const room = maxTracks - song.trackOrder.length;
  if (room <= 0) return { kind: "full" };
  const parts = fragment.parts.slice(0, room);
  const names = new Set(Object.values(song.tracks).map((t) => t.name));
  const unique = (base: string): string => {
    if (!names.has(base)) return (names.add(base), base);
    for (let n = 2; ; n++) if (!names.has(`${base} ${n}`)) return (names.add(`${base} ${n}`), `${base} ${n}`);
  };
  const file = baseName(fileName);
  const commands: CommandData[] = parts.map((p) => {
    const name = unique(p.name || file);
    const notes = p.notes.map(shift);
    const pedal = p.pedal.map((s) => ({ start: s.start + at, end: s.end + at }));
    // No channel: the core gives each new track a free one, also within the same command list.
    const spec = p.percussion ? { name, percussion: true, notes, pedal } : { name, program: p.program ?? 0, notes, pedal };
    return { type: "addTrack" as const, spec };
  });
  return { kind: "tracks", commands, tracks: parts.length, first, last };
}
