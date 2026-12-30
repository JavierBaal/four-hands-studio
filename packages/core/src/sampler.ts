/**
 * The sampler (SA2; docs/architecture.md, 4.8; docs/audio-engine.md, 23): Four Hands' own instrument
 * that plays one sound with the keys. The engine makes it from the plugin id, as the transitions;
 * unlike a plugin's, everything set in it is in the song (`Track.sampler`), so undo, the history and
 * the AI see it.
 */
import { updateTrack } from "./commands.js";
import { CommandError, type Transaction } from "./document.js";
import type { SamplerMode, SamplerSettings, SamplerSound, Track } from "./model.js";
import { SAMPLER_FIRST_SLICE, SAMPLER_PLUGIN, isSampler } from "./sampler-track.js";
import { isTransitions } from "./transitions.js";

export { SAMPLER_FIRST_SLICE, SAMPLER_PLUGIN, isSampler, isSliced } from "./sampler-track.js";

export const SAMPLER_MODES = ["keyboard", "slices", "loop"] as const;

export interface SamplerControl {
  id: SamplerControlId;
  name: string;
  min: number;
  max: number;
  usual: number;
  unit: "" | "st" | "Hz" | "%" | "ms" | "dB";
  /** Its value at the middle of its travel, for the ear. Absent: halfway. */
  middle?: number;
  whole?: true;
  /** Its number in the engine: what an automation lane is called (inst:#0). */
  index: number;
  /** It moves while a note sounds, so it can be automated. The rest count from the next note. */
  moves?: true;
}
export type SamplerControlId = "tune" | "filter" | "position" | "size" | "volume" | "attack" | "release" | "start" | "end" | "slices" | "root";

/** In the engine's order (engine/src/Sampler.cpp); `mode` and `reverse` come after, as 11 and 12. */
export const SAMPLER_CONTROLS: readonly SamplerControl[] = [
  { id: "tune", name: "Tune", min: -24, max: 24, usual: 0, unit: "st", index: 0, moves: true },
  { id: "filter", name: "Filter", min: 100, max: 20000, usual: 20000, middle: 1500, unit: "Hz", index: 1, moves: true },
  { id: "position", name: "Loop position", min: 0, max: 100, usual: 35, unit: "%", index: 2, moves: true },
  { id: "size", name: "Loop size", min: 30, max: 2000, usual: 250, middle: 250, unit: "ms", index: 3, moves: true },
  { id: "volume", name: "Volume", min: -36, max: 24, usual: 0, unit: "dB", index: 4, moves: true },
  { id: "attack", name: "Attack", min: 2, max: 3000, usual: 2, middle: 200, unit: "ms", index: 5 },
  { id: "release", name: "Release", min: 20, max: 5000, usual: 300, middle: 500, unit: "ms", index: 6 },
  { id: "start", name: "Start", min: 0, max: 100, usual: 0, unit: "%", index: 7 },
  { id: "end", name: "End", min: 0, max: 100, usual: 100, unit: "%", index: 8 },
  { id: "slices", name: "Slices", min: 2, max: 16, usual: 8, unit: "", whole: true, index: 9 },
  { id: "root", name: "Root note", min: 0, max: 127, usual: 60, unit: "", whole: true, index: 10 },
];
const BY_ID = new Map(SAMPLER_CONTROLS.map((c) => [c.id, c]));
export const samplerControl = (id: SamplerControlId): SamplerControl => BY_ID.get(id)!;

/** Start and End never closer than this, in %. */
const LEAST = 0.5;

/** 0 to 1 along a control's travel, as the engine counts it (its automation too). */
export function samplerToTravel(id: SamplerControlId, value: number): number {
  const c = samplerControl(id);
  const at = Math.max(0, Math.min(1, (value - c.min) / (c.max - c.min)));
  return c.middle === undefined ? at : at ** skew(c);
}
export function samplerFromTravel(id: SamplerControlId, travel: number): number {
  const c = samplerControl(id);
  const at = Math.max(0, Math.min(1, travel));
  const value = c.min + (c.max - c.min) * (c.middle === undefined ? at : at ** (1 / skew(c)));
  return c.whole ? Math.round(value) : value;
}
const skew = (c: SamplerControl): number => Math.log(0.5) / Math.log((c.middle! - c.min) / (c.max - c.min));

export const samplerValue = (s: SamplerSettings | undefined, id: SamplerControlId): number => s?.controls?.[id] ?? samplerControl(id).usual;

/** What the engine is told: every control, in its units. */
export function samplerControls(s: SamplerSettings | undefined): Record<string, number> {
  const out: Record<string, number> = { mode: SAMPLER_MODES.indexOf(s?.mode ?? "keyboard"), reverse: s?.reverse ? 1 : 0 };
  for (const c of SAMPLER_CONTROLS) out[c.id] = samplerValue(s, c.id);
  return out;
}

export interface SamplerChanges {
  /** Another sound: its start, end and loop place begin again, and its root is `root` or C4. */
  sound?: SamplerSound;
  mode?: SamplerMode;
  reverse?: boolean;
  controls?: Partial<Record<SamplerControlId, number>>;
  /** Where the root comes from; whoever sets it says so. Null: nobody knows it. */
  rootFrom?: SamplerSettings["rootFrom"] | null;
}

function check(condition: boolean, message: string): asserts condition {
  if (!condition) throw new CommandError(message);
}

/** Changes a track's sampler. A track that sounded through something else becomes one, in the same step. */
export function setSampler(tx: Transaction, id: string, changes: SamplerChanges): void {
  const track = tx.song.tracks[id];
  if (!track) throw new CommandError(`Unknown track: ${id}`);
  check(track.kind !== "audio", "An audio track plays its clips, not a sampler");
  if (!isSampler(track)) updateTrack(tx, id, { output: "plugin", plugin: { ...SAMPLER_PLUGIN } });
  const old: SamplerSettings = tx.song.tracks[id]!.sampler ?? { mode: "keyboard" };
  const next: SamplerSettings = { ...old, controls: { ...old.controls } };
  const controls = next.controls!;
  if (changes.sound) {
    const { file, name, seconds } = changes.sound;
    check(/^[\w.-]{1,200}$/.test(file), `Invalid audio file: ${file}`);
    check(name.trim().length > 0 && name.length <= 255, "A sound needs its name");
    check(Number.isFinite(seconds) && seconds > 0 && seconds < 24 * 3600, `Invalid sound length: ${seconds}`);
    if (old.sound?.file !== file) {
      for (const k of ["start", "end", "position", "root"] as const) delete controls[k];
      delete next.rootFrom;
    }
    next.sound = { file, name, seconds };
  }
  if (changes.mode !== undefined) {
    check((SAMPLER_MODES as readonly string[]).includes(changes.mode), `Unknown sampler mode: ${String(changes.mode)}`);
    next.mode = changes.mode;
  }
  if (changes.reverse !== undefined) {
    if (changes.reverse) next.reverse = true;
    else delete next.reverse;
  }
  for (const [key, value] of Object.entries(changes.controls ?? {})) {
    if (value === undefined) continue;
    const c = BY_ID.get(key as SamplerControlId);
    check(!!c, `The sampler has no control '${key}'`);
    check(Number.isFinite(value) && value >= c!.min && value <= c!.max, `${c!.name} goes from ${c!.min} to ${c!.max} ${c!.unit}`.trim());
    const clean = c!.whole ? Math.round(value) : Math.round(value * 100) / 100;
    // Its usual value is not written: the song says only what was changed.
    if (clean === c!.usual) delete controls[c!.id];
    else controls[c!.id] = clean;
  }
  check(samplerValue(next, "end") - samplerValue(next, "start") >= LEAST, "The sampler's end must come after its start");
  if (changes.rootFrom === null) delete next.rootFrom;
  else if (changes.rootFrom !== undefined) next.rootFrom = changes.rootFrom;
  if (!Object.keys(controls).length) delete next.controls;
  if (JSON.stringify(next) !== JSON.stringify(tx.song.tracks[id]!.sampler)) tx.set(["tracks", id, "sampler"], next);
}

/** A control's value as people read it: "+3 st", "1,5 kHz", "250 ms", "2,5 s". */
export function samplerText(id: SamplerControlId, value: number, lang: "es" | "en" = "en"): string {
  const c = samplerControl(id);
  const dec = (v: number, d: number) => {
    const s = String(Number(v.toFixed(d)));
    return lang === "es" ? s.replace(".", ",") : s;
  };
  const sign = (v: number, d: number) => `${Number(v.toFixed(d)) > 0 ? "+" : Number(v.toFixed(d)) < 0 ? "−" : ""}${dec(Math.abs(v), d)}`;
  switch (c.unit) {
    case "st":
      return `${sign(value, 1)} st`;
    case "dB":
      return `${sign(value, 1)} dB`;
    case "Hz":
      return value >= 1000 ? `${dec(value / 1000, 1)} kHz` : `${Math.round(value)} Hz`;
    case "ms":
      return value >= 1000 ? `${dec(value / 1000, 2)} s` : `${Math.round(value)} ms`;
    case "%":
      return `${dec(value, 1)} %`;
    default:
      return String(Math.round(value));
  }
}

/** How many of its keys are slices, for whoever names them: 0 when they are notes. */
export const sliceCount = (track: Track | undefined): number => (track && isSampler(track) && track.sampler?.mode === "slices" ? samplerValue(track.sampler, "slices") : 0);

/** The sampler in a line, for the AI and the history: only what is not as it comes. */
export function samplerSummary(s: SamplerSettings | undefined): string {
  if (!s?.sound) return `no sound yet${s && s.mode !== "keyboard" ? `, ${s.mode}` : ""}`;
  const has = (id: SamplerControlId) => s.controls?.[id] !== undefined;
  const last = SAMPLER_FIRST_SLICE + samplerValue(s, "slices") - 1;
  const parts = [`«${s.sound.name}» (${Number(s.sound.seconds.toFixed(2))} s)`];
  if (s.mode === "slices") parts.push(`${samplerValue(s, "slices")} slices, one per key from ${note(SAMPLER_FIRST_SLICE)} to ${note(last)}`);
  else {
    parts.push(s.mode === "loop" ? `loop of ${samplerText("size", samplerValue(s, "size"))} at ${samplerText("position", samplerValue(s, "position"))}` : "keyboard");
    parts.push(`root ${note(samplerValue(s, "root"))}${s.rootFrom === "heard" ? " (heard: it can be wrong)" : s.rootFrom === undefined ? " (nobody knows its note)" : ""}`);
  }
  if (has("start") || has("end")) parts.push(`from ${samplerText("start", samplerValue(s, "start"))} to ${samplerText("end", samplerValue(s, "end"))}`);
  for (const id of ["tune", "filter", "attack", "release", "volume"] as const) if (has(id)) parts.push(`${id} ${samplerText(id, samplerValue(s, id))}`);
  if (s.reverse) parts.push("backwards");
  return parts.join(", ");
}
const note = (pitch: number): string => `${["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"][pitch % 12]}${Math.floor(pitch / 12) - 1}`;

/** An instrument of Four Hands itself, played from the plugin's slot: it has no window and no library card. */
export const isOwnInstrument = (track: Pick<Track, "output" | "plugin"> | null | undefined): boolean => isTransitions(track) || isSampler(track);
