/**
 * What sounds when (docs/architecture.md, 7.1): pure functions the player calls every 25 ms to send
 * the next ~200 ms to the synth worklet. Reading the replica at every window means notes the AI
 * writes ahead of the playhead simply play when it gets there.
 */
import { type Song, allInserts, CURVE_CC, CURVE_DEFAULT, CURVE_KINDS, PPQ, beatTicks, barTicks, bpmAt, curveValueAt, isTransitions, reverbLevel, type Note, type Track } from "@fourhands/core";
import type { SynthEvent } from "../shared/messages.js";
import { tonicControllers, transitionControllers } from "../shared/transitions.js";

/** The metronome uses its own channel and a woodblock, so it never clashes with a track. */
export const METRONOME_CHANNEL = 15;
export const METRONOME_PROGRAM = 115;

export function secondsPerTick(song: Pick<Song, "tempo">): number {
  return song.tempo / 1_000_000 / PPQ;
}

/** Tracks that sound: solo wins over mute; with no solo, every track not muted. */
export function audibleTracks(song: Song): Set<string> {
  const tracks = song.trackOrder.map((id) => song.tracks[id]).filter((t) => t !== undefined);
  const solo = tracks.filter((t) => t.solo);
  return new Set((solo.length > 0 ? solo : tracks.filter((t) => !t.mute)).map((t) => t.id));
}

/**
 * A2 (03/11/2026): the engine strip a track plays on (shared/strips.ts). By default its MIDI
 * channel, as before.
 */
export type StripResolver = (track: Track) => number;
const byChannel: StripResolver = (t) => t.channel;

/**
 * Frozen tracks (core `songAsHeard`): their notes are in their audio already. Null: this track's
 * notes do not go out. "key": they do, for the effects of other tracks that listen to them.
 */
function notesOut(song: Song): (track: Track) => "play" | "key" | null {
  let listened: Set<string> | null = null;
  return (track) => {
    if (track.kind !== "audio") return "play";
    listened ??= new Set(allInserts(song).flatMap((x) => (x.sidechain ? [x.sidechain.from] : [])));
    return track.frozen && listened.has(track.id) ? "key" : null;
  };
}

export interface TickEvent {
  tick: number;
  ev: SynthEvent;
}

/**
 * Note events that start in [from, to), plus their note-offs (which may fall after `to`).
 * `cutAt`: notes are cut there (the loop end), so nothing keeps ringing across the jump.
 */
export function noteEvents(song: Song, from: number, to: number, cutAt = Infinity, stripOf: StripResolver = byChannel): TickEvent[] {
  const audible = audibleTracks(song);
  const out: TickEvent[] = [];
  const repeats = repeatedStarts(song, audible);
  const goes = notesOut(song);
  for (const n of Object.values(song.notes)) {
    if (n.start < from || n.start >= to || !audible.has(n.trackId)) continue;
    const track = song.tracks[n.trackId]!;
    const how = goes(track);
    if (how === null) continue;
    const key = how === "key" ? { key: true as const } : {};
    const strip = stripOf(track);
    let end = Math.min(n.start + n.duration, cutAt);
    // 05/11/2026: on a plugin, the same note again with no gap can cut the new one (the
    // library takes the release and the new press together). The sound lets go a little earlier;
    // the note written does not change.
    const next = repeats.get(n.trackId)?.get(n.pitch)?.find((s) => s > n.start);
    if (next !== undefined) {
      const gap = Math.round((REPEAT_GAP_SECONDS * bpmAt(song, next) * PPQ) / 60);
      if (end > next - gap) end = Math.max(n.start + Math.ceil((next - n.start) / 2), next - gap);
    }
    // FX2: a transition knows how long it is before it starts.
    if (isTransitions(track)) out.push(...transitionEvents(song, n, n.start, track, strip));
    out.push({ tick: n.start, ev: { kind: "on", ch: track.channel, note: n.pitch, vel: n.velocity, strip, ...key } });
    out.push({ tick: Math.max(n.start + 1, end), ev: { kind: "off", ch: track.channel, note: n.pitch, strip, ...key } });
  }
  for (const id of audible) {
    const track = song.tracks[id]!;
    const how = goes(track);
    if (how === null) continue;
    const key = how === "key" ? { key: true as const } : {};
    const strip = stripOf(track);
    for (const p of how === "key" ? [] : track.pedal) {
      if (p.start >= from && p.start < to) out.push({ tick: p.start, ev: { kind: "cc", ch: track.channel, cc: 64, value: 127, strip } });
      if (p.end >= from && p.end < to) out.push({ tick: Math.min(p.end, cutAt), ev: { kind: "cc", ch: track.channel, cc: 64, value: 0, strip } });
    }
    // Expression (CC11) and modulation (CC1), H4: each point when playback reaches it.
    for (const kind of CURVE_KINDS)
      for (const p of track.curves?.[kind] ?? []) {
        if (p.tick >= to) break;
        if (p.tick >= from) out.push({ tick: p.tick, ev: { kind: "cc", ch: track.channel, cc: CURVE_CC[kind], value: p.value, strip, ...key } });
      }
  }
  return out.sort((a, b) => a.tick - b.tick || (a.ev.kind === "off" ? -1 : 0) - (b.ev.kind === "off" ? -1 : 0));
}

/** What goes before a transition's note-on at `tick` (shared/transitions.ts). */
function transitionEvents(song: Song, note: Note, tick: number, track: Track, strip: number): TickEvent[] {
  return transitionControllers(song, note, tick).map(([cc, value]) => ({ tick, ev: { kind: "cc", ch: track.channel, cc, value, strip } }));
}

/**
 * FX2: the transitions already sounding at `tick` (a playback that starts there, the loop starting
 * again, an export that begins there): each starts there from its middle, so a riser of eight bars
 * is heard from any of them. Other instruments wait for their next note, as always. The ends come
 * with `noteEvents` when it covers the note's start; an export needs these.
 */
export function transitionsSoundingAt(song: Song, tick: number, cutAt = Infinity, stripOf: StripResolver = byChannel): { starts: TickEvent[]; ends: TickEvent[] } {
  const starts: TickEvent[] = [];
  const ends: TickEvent[] = [];
  const kits = song.trackOrder.filter((id) => isTransitions(song.tracks[id]));
  if (!kits.length) return { starts, ends };
  const audible = audibleTracks(song);
  for (const n of Object.values(song.notes)) {
    if (!(n.start < tick && tick < n.start + n.duration) || !kits.includes(n.trackId) || !audible.has(n.trackId)) continue;
    const track = song.tracks[n.trackId]!;
    const strip = stripOf(track);
    starts.push(...transitionEvents(song, n, tick, track, strip), { tick, ev: { kind: "on", ch: track.channel, note: n.pitch, vel: n.velocity, strip } });
    ends.push({ tick: Math.min(n.start + n.duration, cutAt), ev: { kind: "off", ch: track.channel, note: n.pitch, strip } });
  }
  return { starts, ends };
}

/** The gap a plugin gets between a note and the same note right after it (05/11/2026). */
export const REPEAT_GAP_SECONDS = 0.025;

/** For the tracks that sound through a plugin: each pitch's note starts, sorted. */
function repeatedStarts(song: Song, audible: ReadonlySet<string>): Map<string, Map<number, number[]>> {
  const out = new Map<string, Map<number, number[]>>();
  for (const n of Object.values(song.notes)) {
    // The transitions' voices are apart from each other: one lasts its whole note.
    if (song.tracks[n.trackId]?.output !== "plugin" || isTransitions(song.tracks[n.trackId]) || !audible.has(n.trackId)) continue;
    let byPitch = out.get(n.trackId);
    if (!byPitch) out.set(n.trackId, (byPitch = new Map()));
    const list = byPitch.get(n.pitch);
    if (list) list.push(n.start);
    else byPitch.set(n.pitch, [n.start]);
  }
  for (const byPitch of out.values()) for (const list of byPitch.values()) list.sort((a, b) => a - b);
  return out;
}

/**
 * Where the curves stand at a tick, for every track that has one: sent when playback starts or
 * jumps (the loop), so a crescendo heard from its middle starts at its middle value.
 */
export function curveStateEvents(song: Song, tick: number, stripOf: StripResolver = byChannel): SynthEvent[] {
  const out: SynthEvent[] = [];
  const goes = notesOut(song);
  for (const id of song.trackOrder) {
    const t = song.tracks[id];
    if (!t?.curves || goes(t) === null) continue;
    const key = goes(t) === "key" ? { key: true as const } : {};
    for (const kind of CURVE_KINDS) if (t.curves[kind]?.length) out.push({ kind: "cc", ch: t.channel, cc: CURVE_CC[kind], value: curveValueAt(t.curves[kind], kind, tick), strip: stripOf(t), ...key });
  }
  return out;
}

/** Back to the defaults after playing, so what the user auditions is not stuck at a quiet value. */
export function curveResetEvents(song: Song, stripOf: StripResolver = byChannel): SynthEvent[] {
  const out: SynthEvent[] = [];
  const goes = notesOut(song);
  for (const id of song.trackOrder) {
    const t = song.tracks[id];
    if (!t?.curves || goes(t) === null) continue;
    const key = goes(t) === "key" ? { key: true as const } : {};
    for (const kind of CURVE_KINDS) if (t.curves[kind]?.length) out.push({ kind: "cc", ch: t.channel, cc: CURVE_CC[kind], value: CURVE_DEFAULT[kind], strip: stripOf(t), ...key });
  }
  return out;
}

/** Metronome clicks in [from, to): a higher one on the first beat of each bar. */
export function clickEvents(song: Song, from: number, to: number, strip = METRONOME_CHANNEL): TickEvent[] {
  const beat = beatTicks(song.meter);
  const bar = barTicks(song.meter);
  const out: TickEvent[] = [];
  for (let t = Math.ceil(from / beat) * beat; t < to; t += beat) {
    const down = t % bar === 0;
    out.push({ tick: t, ev: { kind: "on", ch: METRONOME_CHANNEL, note: down ? 84 : 77, vel: down ? 110 : 80, strip } });
    out.push({ tick: t + PPQ / 8, ev: { kind: "off", ch: METRONOME_CHANNEL, note: down ? 84 : 77, strip } });
  }
  return out;
}

/** Bank select and preset a track plays with, when it is not the default bank's General MIDI program. */
export type SoundResolver = (track: Track) => { bank: number; prog: number } | null;

/**
 * Programs (with their bank), volume, pan and reverb send of every track, to send before playing.
 * The reverb is the track's send to the «Reverb» bus (F2.2 part D): CC91 for the window's synth
 * and for a DAW; in the engine the bus does it (router.ts turns CC91 off there).
 */
export function setupEvents(song: Song, soundFor: SoundResolver = () => null, stripOf: StripResolver = byChannel, metronomeStrip = METRONOME_CHANNEL): SynthEvent[] {
  const out: SynthEvent[] = [{ kind: "prog", ch: METRONOME_CHANNEL, prog: METRONOME_PROGRAM, bank: 0, strip: metronomeStrip }];
  for (const id of song.trackOrder) {
    const t = song.tracks[id];
    if (!t) continue;
    const strip = stripOf(t);
    if (isTransitions(t)) for (const [cc, value] of tonicControllers(song)) out.push({ kind: "cc", ch: t.channel, cc, value, strip });
    const custom = t.channel !== 9 ? soundFor(t) : null;
    if (custom) out.push({ kind: "prog", ch: t.channel, prog: custom.prog, bank: custom.bank, strip });
    else if (t.program !== null && t.channel !== 9) out.push({ kind: "prog", ch: t.channel, prog: t.program, bank: 0, strip });
    out.push({ kind: "cc", ch: t.channel, cc: 7, value: Math.round(t.volume * 127), strip });
    // F2.4: an automated balance is the engine strip's (shared/automation.ts); the synth stays centred.
    const pan = t.automation?.pan ? 0 : t.pan;
    out.push({ kind: "cc", ch: t.channel, cc: 10, value: Math.round(64 + pan * 63), strip });
    // Always sent, 0 included: a track whose reverb goes back to 0 must sound dry again.
    out.push({ kind: "cc", ch: t.channel, cc: 91, value: Math.round(reverbLevel(song, t) * 127), strip });
  }
  return out;
}

export interface LoopRange {
  start: number;
  end: number;
}

/**
 * Splits a window of song time into the pieces to schedule, following the loop: when the window
 * crosses the loop end, the rest continues from the loop start.
 * `at` is the song tick where the window starts; `length` its size in ticks.
 * Returns pieces with the song ticks they cover and the offset in ticks from the window start.
 */
export function windowPieces(at: number, length: number, loop: LoopRange | null): { from: number; to: number; offset: number }[] {
  if (!loop || loop.end <= loop.start || at >= loop.end) return [{ from: at, to: at + length, offset: 0 }];
  const out: { from: number; to: number; offset: number }[] = [];
  let pos = at;
  let offset = 0;
  let left = length;
  while (left > 0) {
    const room = loop.end - pos;
    const take = Math.min(room, left);
    out.push({ from: pos, to: pos + take, offset });
    left -= take;
    offset += take;
    pos = pos + take >= loop.end ? loop.start : pos + take;
  }
  return out;
}
