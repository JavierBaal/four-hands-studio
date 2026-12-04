/**
 * Stems (F2.4, second part; docs/audio-engine.md, 10.1): what can be exported apart, which choice
 * adds up to the mix, and why another one does not. Pure: the export window and the AI's
 * export_audio use it, and the engine writes the files.
 */
import { audible, busList, type Bus, type Song, type Track } from "@fourhands/core";

/** "t:<track id>" or "b:<bus id>". */
export type StemKey = `t:${string}` | `b:${string}`;

export interface StemChoice {
  key: StemKey;
  kind: "track" | "bus";
  id: string;
  name: string;
  /** Palette index. */
  color: number;
  /** Where its sound goes: a bus's name, or null for the Master. */
  to: string | null;
  /** Muted, or out of the solo: its stem would be silent. */
  silent: boolean;
}

/** Tracks and buses that can be stems, in the console's order. Tracks sent to another program by MIDI are not. */
export function stemChoices(song: Song): { tracks: StemChoice[]; buses: StemChoice[] } {
  const heard = audible(song);
  const busName = (id: string | undefined) => (id && song.buses?.[id] ? song.buses[id]!.name : null);
  const tracks = song.trackOrder
    .map((id) => song.tracks[id])
    .filter((t): t is Track => !!t && t.output !== "external")
    .map((t) => ({ key: `t:${t.id}` as StemKey, kind: "track" as const, id: t.id, name: t.name, color: t.color, to: busName(t.bus), silent: !heard.has(t.id) }));
  const buses = busList(song).map((b) => ({ key: `b:${b.id}` as StemKey, kind: "bus" as const, id: b.id, name: b.name, color: b.color, to: busName(b.bus), silent: !heard.has(b.id) }));
  return { tracks, buses };
}

/** What reaches the Master directly: the buses and the tracks whose output is the Master. */
export function sumChoice(song: Song): StemKey[] {
  const { tracks, buses } = stemChoices(song);
  return [...tracks, ...buses].filter((c) => c.to === null).map((c) => c.key);
}

/**
 * "By groups": what goes into the bus where everything meets. When only one bus reaches the Master
 * and other buses go into it (a mix bus), its inputs are the groups an engineer wants; otherwise,
 * what reaches the Master. Seen with the demo (04/12/2026): everything goes through «Mix bus», so
 * what reaches the Master is a single stem.
 */
export function groupsChoice(song: Song): StemKey[] {
  const { tracks, buses } = stemChoices(song);
  const all = [...tracks, ...buses];
  let picked = all.filter((c) => c.to === null);
  for (let guard = 0; guard < 8 && picked.length === 1 && picked[0]!.kind === "bus"; guard++) {
    const collector = picked[0]!;
    const inputs = all.filter((c) => c.kind === "track" ? song.tracks[c.id]!.bus === collector.id : song.buses![c.id]!.bus === collector.id);
    if (!inputs.some((c) => c.kind === "bus")) break;
    picked = inputs;
  }
  return picked.map((c) => c.key);
}

/** "By tracks": every track, and the buses that make sound from sends (reverbs, delays). */
export function tracksChoice(song: Song): StemKey[] {
  const { tracks, buses } = stemChoices(song);
  return [...tracks.map((c) => c.key), ...buses.filter((c) => makesSound(song, song.buses![c.id]!)).map((c) => c.key)];
}

export type SumCheck =
  | { sums: true }
  | { sums: false; reason: "empty" }
  /** `inner` already sounds inside `outer`, which is also chosen. */
  | { sums: false; reason: "twice"; inner: string; outer: string }
  /** `name` sounds in the mix and in no chosen stem. */
  | { sums: false; reason: "missing"; name: string }
  /** `name` is chosen before `bus`, which changes its sound (effects, fader or pan) on its way to the Master. */
  | { sums: false; reason: "changed"; name: string; bus: string; busId: string; group: boolean };

/**
 * Whether the chosen stems add up to the mix before the Master's chain. Every channel that sounds
 * must reach the Master inside exactly one chosen stem, and nothing may change a chosen stem's
 * sound on its way there. Sends do not count twice: a track's stem is taken without them.
 */
export function checkSum(song: Song, chosen: ReadonlySet<StemKey>): SumCheck {
  if (chosen.size === 0) return { sums: false, reason: "empty" };
  const heard = audible(song);
  const busOf = (id: string | undefined): Bus | undefined => (id ? song.buses?.[id] : undefined);
  const keyOf = (c: Track | Bus): StemKey => (c.id in (song.buses ?? {}) ? `b:${c.id}` : `t:${c.id}`);
  /** The buses after a channel, nearest first. */
  const path = (c: Track | Bus): Bus[] => {
    const out: Bus[] = [];
    for (let b = busOf(c.bus); b && !out.includes(b); b = busOf(b.bus)) out.push(b);
    return out;
  };
  const transparent = (b: Bus) => (b.volume === 1 || Math.abs(b.volume - 1) < 1e-9) && b.pan === 0 && !(b.inserts ?? []).some((x) => !x.bypass);
  const channels: Array<Track | Bus> = [...song.trackOrder.map((id) => song.tracks[id]).filter((t): t is Track => !!t && t.output !== "external"), ...busList(song)];
  for (const c of channels) {
    const chosenHere = chosen.has(keyOf(c));
    const after = path(c);
    const chosenAfter = after.find((b) => chosen.has(`b:${b.id}`));
    if (chosenHere && chosenAfter) return { sums: false, reason: "twice", inner: c.name, outer: chosenAfter.name };
    if (chosenHere) {
      const changing = after.find((b) => !transparent(b));
      if (changing && heard.has(c.id)) return { sums: false, reason: "changed", name: c.name, bus: changing.name, busId: changing.id, group: c.id in (song.buses ?? {}) };
    }
    // What only one channel makes must be inside a chosen stem: a track's sound, and what a bus
    // makes from its sends (a reverb's tail). A bus that only gathers outputs adds nothing of its
    // own: what goes into it is checked channel by channel.
    if (!chosenHere && !chosenAfter && heard.has(c.id) && makesSound(song, c)) return { sums: false, reason: "missing", name: c.name };
  }
  return { sums: true };
}

/** A track, or a bus that receives sends (its effects make sound from them). */
function makesSound(song: Song, c: Track | Bus): boolean {
  if (!(c.id in (song.buses ?? {}))) return true;
  const sends = (x: Track | Bus) => (x.sends ?? []).some((s) => s.bus === c.id);
  return song.trackOrder.some((id) => song.tracks[id] && song.tracks[id]!.output !== "external" && sends(song.tracks[id]!)) || busList(song).some((b) => b.id !== c.id && sends(b));
}

/** "Invasion - stems": the folder of a song's stems (exportBaseName gives the song's part). */
export function stemsFolderName(base: string): string {
  return `${base} - stems`;
}

/** "03 Strings.wav": in the console's order, two digits, with the name the console shows. */
export function stemFileName(position: number, name: string): string {
  const clean = name.replace(/[\\/:*?"<>|]+/g, " ").replace(/\s+/g, " ").trim() || "Stem";
  return `${String(position).padStart(2, "0")} ${clean}.wav`;
}
