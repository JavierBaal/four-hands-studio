/**
 * The sampler as the app sees it (SA2; docs/architecture.md, 4.8): what it is among the sounds, the
 * names of its slices on the keyboard, and a sound being brought in for it.
 */
import { SAMPLER_FIRST_SLICE, SAMPLER_PLUGIN, type SamplerChanges, type SamplerControlId, type SamplerSettings, samplerValue } from "@fourhands/core";
import type { EnginePlugin } from "./engine.js";
import type { Translate } from "./i18n.js";

/** It is not among the VST3s of the computer: Four Hands brings it. The same name in both languages. */
export const SAMPLER_INSTRUMENT: EnginePlugin = { ...SAMPLER_PLUGIN, vendor: "Four Hands", category: "Instrument|Sampler", format: "Four Hands", instrument: true };

/** The engine keeps a sound's first minute in memory (engine/src/Sampler.h, kMostSeconds). */
export const SAMPLER_SECONDS = 60;

/** The note a sound is, and who says so. */
export interface RootNote {
  note: number;
  from: "name" | "heard";
}

/** A sound for the sampler: a file of the computer, or one that is already in the audio folder. */
export type SoundSource = File | string | { file: string; name: string };

export type AddedSound = { ok: true; file: string; name: string; seconds: number; root: RootNote | null } | { ok: false; name: string; error: string };

/** What a sound brought in changes in its sampler. */
export function soundChanges(s: Extract<AddedSound, { ok: true }>): SamplerChanges {
  return { sound: { file: s.file, name: s.name, seconds: Math.min(SAMPLER_SECONDS, s.seconds) }, ...(s.root ? { controls: { root: s.root.note }, rootFrom: s.root.from } : { rootFrom: null }) };
}

const slices = (s: SamplerSettings | undefined): number => samplerValue(s, "slices");

/** The slice a key plays, from 1; undefined if none. */
export function sliceOfKey(s: SamplerSettings | undefined, pitch: number): number | undefined {
  const n = pitch - SAMPLER_FIRST_SLICE + 1;
  return n >= 1 && n <= slices(s) ? n : undefined;
}

/** The piano roll's keyboard in slices: each key with its number, the rest out of its range. */
export function slicesKeyboard(s: SamplerSettings | undefined): { range: { low: number; high: number }; keyswitches: { pitch: number; name: string }[] } {
  const n = slices(s);
  return { range: { low: SAMPLER_FIRST_SLICE, high: SAMPLER_FIRST_SLICE + n - 1 }, keyswitches: Array.from({ length: n }, (_, i) => ({ pitch: SAMPLER_FIRST_SLICE + i, name: String(i + 1) })) };
}

/** Where slice `n` (from 1) is in the sound, 0 to 1. Backwards, the first is the last of the file. */
export function sliceSpan(s: SamplerSettings, n: number): [from: number, to: number] {
  const [a, b] = [samplerValue(s, "start") / 100, samplerValue(s, "end") / 100];
  const each = (b - a) / slices(s);
  const at = s.reverse ? slices(s) - n : n - 1;
  return [a + at * each, a + (at + 1) * each];
}

/** The loop's window in the sound, 0 to 1, as the engine takes it (there must be sound after it to melt into its start). */
export function loopSpan(s: SamplerSettings): [from: number, to: number] {
  const seconds = s.sound?.seconds ?? 1;
  const length = Math.min(samplerValue(s, "size") / 1000 / seconds, 1 / 1.4);
  const place = samplerValue(s, "position") / 100;
  // Backwards the engine counts from the end: the melting is on the other side.
  const from = s.reverse ? Math.min(1 - length, Math.max(0.4 * length, place)) : Math.min(1 - 1.4 * length, Math.max(0, place));
  return [from, from + length];
}

const LABELS = { tune: "splTune", filter: "splFilter", position: "splPosition", size: "splSize", volume: "splVolume", attack: "splAttack", release: "splRelease", start: "splStart", end: "splEnd", slices: "splSlices", root: "splRoot" } as const;
export const samplerLabel = (id: SamplerControlId, t: Translate): string => t(LABELS[id]);

/**
 * A sound's waveform in words, for an AI that cannot hear it: how loud it is along it, where it hits
 * and where it is silent, in % (what Start, End and the loop's place are said in) and in seconds.
 * `peaks`: a byte per 10 ms, on a square-root scale (main/audio-library.ts).
 */
export function shapeText(peaks: Uint8Array, seconds: number): string {
  const n = Math.min(peaks.length, Math.ceil(seconds * 100));
  if (n < 4) return "too short to say more";
  const level = Array.from(peaks.subarray(0, n), (v) => (v / 255) ** 2);
  const top = Math.max(...level);
  if (top < 0.001) return "it is silent";
  const steps = Math.min(32, n);
  const line = Array.from({ length: steps }, (_, i) => Math.round(9 * Math.sqrt(Math.max(...level.slice(Math.floor((i * n) / steps), Math.max(Math.floor((i * n) / steps) + 1, Math.floor(((i + 1) * n) / steps)))) / top))).join("");
  const at = (i: number) => `${Math.round((i / n) * 1000) / 10}% (${Math.round(i) / 100} s)`;
  const hits: number[] = [];
  for (let i = 0; i < n; i++) {
    const before = i === 0 ? 0 : Math.min(...level.slice(Math.max(0, i - 4), i));
    if (level[i]! > top * 0.15 && level[i]! > 2.5 * before && (!hits.length || i - hits.at(-1)! >= 8)) hits.push(i);
  }
  const silences: string[] = [];
  for (let i = 0; i < n; ) {
    let j = i;
    while (j < n && level[j]! < top * 0.003) j++;
    if (j - i >= 10) silences.push(`${at(i)} to ${at(j)}`);
    i = j + 1;
  }
  return [
    `level in ${steps} equal steps, 0 to 9: ${line}`,
    hits.length ? `hits at ${hits.slice(0, 24).map(at).join(", ")}${hits.length > 24 ? "…" : ""}` : "no hits",
    ...(silences.length ? [`silent from ${silences.slice(0, 6).join(", ")}`] : []),
  ].join("; ");
}
