/**
 * Reference tracks (F2.4, second part; ESTUDIO_MEZCLA_MASTER.md, 5; docs/audio-engine.md, 10.3):
 * the user's library (shared by all their songs, `references.json`), the gain that plays a
 * reference at the mix's loudness, and how a mix compares with one. Pure.
 */
import { ACTIVE_LUFS, BANDS, type AnalysisFrame, type ChannelAnalysis, bandLevels, energyMeanDb } from "./analysis.js";

export interface ReferenceEntry {
  id: string;
  /** As the user calls it (the file's name at first). */
  name: string;
  /** Where the audio is on the user's disk; never copied. */
  path: string;
  /** New songs start with it. */
  byDefault: boolean;
  /** What the AI's ear measured, as the Master's (frames' "ppq" count seconds at 120 BPM). */
  measure: ChannelAnalysis;
  addedAt: string;
}

export interface ReferenceLibrary {
  references: ReferenceEntry[];
}

export const EMPTY_REFERENCES: ReferenceLibrary = { references: [] };

/** What a references.json holds, cleaned: anything that is not a reference is dropped. */
export function cleanReferences(raw: unknown): ReferenceLibrary {
  const list = raw && typeof raw === "object" && Array.isArray((raw as { references?: unknown }).references) ? ((raw as { references: unknown[] }).references) : [];
  const out: ReferenceEntry[] = [];
  for (const r of list) {
    if (!r || typeof r !== "object") continue;
    const e = r as Record<string, unknown>;
    const m = e.measure as Record<string, unknown> | undefined;
    if (typeof e.id !== "string" || !e.id || typeof e.path !== "string" || !m || typeof m.integrated !== "number" || !Array.isArray(m.frames)) continue;
    out.push({
      id: e.id.slice(0, 64),
      name: typeof e.name === "string" && e.name.trim() ? e.name.trim().slice(0, 200) : e.id,
      path: e.path,
      byDefault: e.byDefault === true,
      measure: m as unknown as ChannelAnalysis,
      addedAt: typeof e.addedAt === "string" ? e.addedAt : "",
    });
  }
  return { references: out };
}

/** "Referencia orquestal.wav" → "Referencia orquestal". */
export function referenceName(path: string): string {
  const file = path.split(/[\\/]/).pop() ?? path;
  return file.replace(/\.[^.]+$/, "").trim() || file;
}

/**
 * The gain that plays a reference at the mix's loudness (R6: the louder one always seems better).
 * Without a measured mix, none. Never more than +24 dB.
 */
export function matchedGain(mixLufs: number | null, referenceLufs: number): number {
  if (mixLufs === null || mixLufs <= -70 || referenceLufs <= -70) return 1;
  return Math.pow(10, Math.min(24, mixLufs - referenceLufs) / 20);
}

/** Stereo while it plays: mean side share (0 mono, 0.5 wide) and the lowest correlation. */
function stereo(frames: readonly AnalysisFrame[]): { side: number; correlation: number } | null {
  const active = frames.filter((f) => f.lufs > ACTIVE_LUFS && f.side !== undefined);
  if (!active.length) return null;
  return { side: active.reduce((s, f) => s + f.side!, 0) / active.length, correlation: Math.min(...active.map((f) => f.correlation ?? 1)) };
}

/** The loudest `seconds` in a row (one frame a second): their loudness and where they start (index). */
export function loudestStretch(frames: readonly AnalysisFrame[], seconds = 30): { lufs: number; from: number } | null {
  if (!frames.length) return null;
  const n = Math.min(seconds, frames.length);
  let best = { lufs: -120, from: 0 };
  for (let i = 0; i + n <= frames.length; i++) {
    const l = energyMeanDb(frames.slice(i, i + n).map((f) => f.lufs));
    if (l > best.lufs) best = { lufs: l, from: i };
  }
  return best;
}

export interface ReferenceComparison {
  /** Mix minus reference. */
  loudness: number;
  range: number;
  truePeak: number;
  /** Per band, mix minus reference with both at the same loudness (BANDS order). */
  tonal: number[];
  stereo: { mix: { side: number; correlation: number }; reference: { side: number; correlation: number } } | null;
  loudest: { mix: number; reference: number } | null;
}

/** How the mix compares with the reference (both measured by the same ear). */
export function compareWithReference(mix: ChannelAnalysis, reference: ChannelAnalysis): ReferenceComparison {
  const m = bandLevels(mix.frames);
  const r = bandLevels(reference.frames);
  const mt = energyMeanDb(m);
  const rt = energyMeanDb(r);
  const ms = stereo(mix.frames);
  const rs = stereo(reference.frames);
  const ml = loudestStretch(mix.frames);
  const rl = loudestStretch(reference.frames);
  return {
    loudness: mix.integrated - reference.integrated,
    range: mix.range - reference.range,
    truePeak: mix.truePeak - reference.truePeak,
    tonal: BANDS.map((_, i) => m[i]! - mt - (r[i]! - rt)),
    stereo: ms && rs ? { mix: ms, reference: rs } : null,
    loudest: ml && rl ? { mix: ml.lufs, reference: rl.lufs } : null,
  };
}

/** What the window shows (the strip, "Ref" and "Tus referencias"): no frames, which it does not need. */
export interface ReferencesWindowState {
  library: Array<{ id: string; name: string; path: string; lufs: number; range: number; truePeak: number; byDefault: boolean; missing: boolean }>;
  /** The song's references, in its order (a name only when this library does not have it). */
  inSong: Array<{ id: string; name: string; known: boolean }>;
  active: string | null;
  listening: boolean;
  matched: boolean;
  /** The last measurement of the mix, for the matching gain; null when nothing was measured yet. */
  mixLufs: number | null;
  /** The engine is reading the active one (a long MP3 takes a moment), or adding one. */
  busy: boolean;
}
