/**
 * How sample packs name their files, measured on 30/12/2026 with 9,808 samples of 2,800 packs whose
 * tempo and key a database says (docs/architecture.md, 4.7): "LABEL_PACK_126_synth_loop_name_F#m".
 * Freer than the names of any audio file (clip-fit.ts, clip-key.ts), because here it is known to be a loop.
 */
import type { KeySignature } from "@fourhands/core";
import { keyInName } from "./clip-key.js";

const BPM = /(?<![\d.,])(\d{2,3}(?:[.,]\d{1,3})?)[\s_-]*bpm(?![a-z])|(?<![a-z])bpm[\s_-]*(\d{2,3}(?:[.,]\d{1,3})?)(?!\d)/gi;
const ALONE = /(?<![\p{L}\p{N}.,])(\d{2,3})(?![\p{L}\p{N}]|[.,]\d)/gu;
/** "syn120", "drm127": a short word with the tempo stuck to it. */
const STUCK = /(?<![\p{L}\p{N}])\p{L}{2,5}(\d{2,3})(?![\p{L}\p{N}])/gu;

function numbers(text: string, pattern: RegExp, low: number, high: number): number[] {
  return [...text.matchAll(pattern)].map((m) => Number((m[1] ?? m[2])!.replace(",", "."))).filter((n) => n >= low && n <= high);
}
/** The one that makes whole bars of the file, or the last: the first ones number the files. */
function best(all: number[], seconds: number | undefined): number | null {
  const bars = (n: number) => ((seconds ?? 0) * n) / 240;
  return all.find((n) => bars(n) > 0.9 && Math.abs(bars(n) - Math.round(bars(n))) < 0.008) ?? all.at(-1) ?? null;
}

/** The tempo of a loop, by its name and then by its folders, the nearest first. */
export function tempoInPack(name: string, dir: string, seconds?: number): number | null {
  for (const text of [name, ...dir.split(/[\\/]/).reverse()]) {
    const said = best(numbers(text, BPM, 40, 300), seconds) ?? best(numbers(text, ALONE, 60, 200), seconds) ?? best(numbers(text, STUCK, 60, 200), seconds);
    if (said !== null) return said;
  }
  return null;
}

const TONICS: Record<string, number> = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };
/** The key: as in any file's name, or a capital letter on its own, which says only the tonic. */
export function keyInPack(name: string): { tonic: number; mode: KeySignature["mode"] | null } | null {
  const said = keyInName(name);
  if (said) return said;
  // Not the first word: that is the label's initial.
  const alone = [...name.matchAll(/(?<=[\s_-])([A-G])([#♯♭b])?(?:7|9)?(?![\p{L}\p{N}#♯])/gu)].at(-1);
  if (!alone) return null;
  return { tonic: (TONICS[alone[1]!]! + (!alone[2] ? 0 : /[#♯]/.test(alone[2]) ? 1 : -1) + 12) % 12, mode: null };
}
