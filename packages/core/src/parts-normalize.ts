/**
 * Parts (ESTUDIO_EDICION_ARREGLO.md; docs/architecture.md, 4.4): the rule that every note is in
 * a part, kept in one place. `SongDocument` runs `wrapLooseNotes` when every transaction closes,
 * so no way of writing notes (the AI, recording, pasting, a dropped MIDI, the piano roll) can
 * forget it; and `ensureParts` gives a song from before parts its parts when it is opened.
 *
 * Imports only the model (the document imports this file; the part commands live in parts.ts).
 */
import { type Note, type Part, type Song, barAt, barStart, barTicks, orderedSections } from "./model.js";

/** Writes into the song: a transaction's `set` or, when opening a song, a plain assignment. */
export interface PartWriter {
  set(path: string[], value: unknown): void;
  nextId(): string;
}

/** The parts of a track, sorted by start. */
export function trackParts(song: Song, trackId: string): Part[] {
  return Object.values(song.parts ?? {})
    .filter((p) => p.trackId === trackId)
    .sort((a, b) => a.start - b.start);
}

/** The part a note belongs to: the one on its track that contains its start. */
export function partAt(parts: readonly Part[], tick: number): Part | undefined {
  return parts.find((p) => p.start <= tick && tick < p.end);
}

/** The whole bars a note touches: [first bar's start, the next bar after its end). */
function barsOf(song: Song, n: Note): [number, number] {
  const a = barStart(song.meter, barAt(song.meter, n.start));
  const b = barStart(song.meter, barAt(song.meter, Math.max(n.start, n.start + n.duration - 1)) + 1);
  return [a, b];
}

/**
 * Wraps the notes that are in no part of their track (rule 1): a note right after a part (within
 * a bar of its end) lengthens it, one right before a part (its bars reach it) moves its start
 * back, and any other starts a new part in whole bars, named after the track. Never overlaps
 * another part. Writes nothing when every note already has its part.
 */
export function wrapLooseNotes(song: Song, w: PartWriter): void {
  if (!song.parts) w.set(["parts"], {});
  const bar = barTicks(song.meter);
  const byTrack = new Map<string, Note[]>();
  for (const n of Object.values(song.notes)) {
    const list = byTrack.get(n.trackId);
    if (list) list.push(n);
    else byTrack.set(n.trackId, [n]);
  }
  for (const [trackId, notes] of byTrack) {
    const track = song.tracks[trackId];
    if (!track) continue;
    const parts = trackParts(song, trackId).map((p) => ({ ...p }));
    const loose = notes.filter((n) => !partAt(parts, n.start)).sort((a, b) => a.start - b.start);
    if (loose.length === 0) continue;
    const changed = new Set<string>();
    for (const n of loose) {
      if (partAt(parts, n.start)) continue;
      const [b0, b1] = barsOf(song, n);
      const prev = [...parts].reverse().find((p) => p.end <= n.start);
      const next = parts.find((p) => p.start > n.start);
      const gapStart = prev?.end ?? 0;
      const gapEnd = next?.start ?? Number.POSITIVE_INFINITY;
      if (prev && n.start < prev.end + bar) {
        prev.end = Math.min(gapEnd, Math.max(prev.end, b1));
        changed.add(prev.id);
      } else if (next && b1 >= next.start) {
        next.start = Math.max(gapStart, Math.min(next.start, b0));
        changed.add(next.id);
      } else {
        const part: Part = { id: w.nextId(), trackId, start: Math.max(gapStart, b0), end: Math.min(gapEnd, b1), name: track.name };
        parts.push(part);
        parts.sort((a, b) => a.start - b.start);
        changed.add(part.id);
      }
    }
    // A part made or grown here also covers the tails of its notes, up to the next part: the
    // phrase is seen whole (its edges can still be moved in to the notes' starts later).
    for (const p of parts) {
      if (!changed.has(p.id)) continue;
      const next = parts.find((q) => q.start >= p.end);
      const tails = notes.filter((n) => n.start >= p.start && n.start < p.end).map((n) => barsOf(song, n)[1]);
      p.end = Math.min(next?.start ?? Number.POSITIVE_INFINITY, Math.max(p.end, ...tails));
    }
    const before = song.parts ?? {};
    for (const p of parts) {
      if (!changed.has(p.id)) continue;
      const old = before[p.id];
      if (!old) w.set(["parts", p.id], p);
      else {
        if (old.start !== p.start) w.set(["parts", p.id, "start"], p.start);
        if (old.end !== p.end) w.set(["parts", p.id, "end"], p.end);
      }
    }
  }
}

/**
 * Parts for a song from before them (opened from a file, imported from MIDI): one per section
 * where each track has notes starting, named after the section, as the arrangement's colour
 * blocks were drawn (H3.2); without sections, one from the track's first to its last bar. Then
 * any note left out is wrapped. Done in place, outside any transaction: the song opens with them.
 * A song that already has parts only gets its loose notes wrapped.
 */
export function ensureParts(song: Song): void {
  const set = (path: string[], value: unknown) => {
    let parent = song as unknown as Record<string, unknown>;
    for (const key of path.slice(0, -1)) parent = parent[key] as Record<string, unknown>;
    parent[path[path.length - 1]!] = value;
  };
  const nextId = () => `p${song.counters.p++}`;
  // A song with parts (saved by this version) only needs its loose notes wrapped, if any (a file
  // edited by hand): here, so they do not land in the user's next undo step.
  if (song.parts) return wrapLooseNotes(song, { set, nextId });
  song.parts = {};
  const sections = orderedSections(song);
  for (const trackId of song.trackOrder) {
    const notes = Object.values(song.notes).filter((n) => n.trackId === trackId);
    if (notes.length === 0) continue;
    if (sections.length === 0) {
      const first = Math.min(...notes.map((n) => n.start));
      const last = Math.max(...notes.map((n) => n.start + n.duration));
      const id = nextId();
      song.parts[id] = {
        id,
        trackId,
        start: barStart(song.meter, barAt(song.meter, first)),
        end: barStart(song.meter, barAt(song.meter, Math.max(first, last - 1)) + 1),
        name: song.tracks[trackId]!.name,
      };
      continue;
    }
    for (const sec of sections) {
      const a = barStart(song.meter, sec.startBar);
      const b = barStart(song.meter, sec.endBar + 1);
      if (!notes.some((n) => n.start >= a && n.start < b)) continue;
      // Sections may overlap: a part never does.
      const taken = trackParts(song, trackId).some((p) => p.start < b && a < p.end);
      if (taken) continue;
      const id = nextId();
      song.parts[id] = { id, trackId, start: a, end: b, name: sec.name };
    }
  }
  wrapLooseNotes(song, { set, nextId });
}
