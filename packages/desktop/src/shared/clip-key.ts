/**
 * The key of an audio file (A4b, ESTUDIO_PISTAS_AUDIO.md, 14.2): what the user said, what its name
 * says, or which key the notes heard in it are most like. The notes come from main/tempo/key.ts; the
 * choice is here, without audio, so it can be made again with another name.
 *
 * Taking a key for its relative (B minor for D major) does no harm: a clip is moved the same
 * semitones from either (core, `keyShift`). What counts is the set of seven notes.
 */
import type { KeySignature } from "@fourhands/core";

/** What is heard of a file's notes, kept beside it. */
export interface HeardNotes {
  /** How much of each note, C first, adding up to 1. */
  chroma: number[];
  /** How much of the sound is steady notes, 0 to 1 (drums are near 0). */
  tonal: number;
}

export interface FileKey {
  key: KeySignature;
  from: "user" | "name" | "heard";
}

/** How much of each degree a key has, from the tonic (Temperley's profiles). */
const MAJOR = [5, 2, 3.5, 2, 4.5, 4, 2, 4.5, 2, 3.5, 1.5, 4];
const MINOR = [5, 2, 3.5, 4.5, 2, 4, 2, 4.5, 3.5, 2, 1.5, 4];

/** The signature of a tonic (0 is C), with as few sharps or flats as it can. */
export function keyOf(tonic: number, mode: KeySignature["mode"]): KeySignature {
  const fifths = (((tonic + (mode === "minor" ? 3 : 0)) % 12) * 7) % 12;
  return { fifths: fifths > 6 ? fifths - 12 : fifths, mode };
}

/** Every key, by how like it the notes are (1 the most), the best first. */
export function keysLike(chroma: readonly number[]): Array<{ key: KeySignature; tonic: number; like: number }> {
  const out: Array<{ key: KeySignature; tonic: number; like: number }> = [];
  for (let tonic = 0; tonic < 12; tonic++) {
    for (const [mode, profile] of [["major", MAJOR], ["minor", MINOR]] as const) {
      out.push({ key: keyOf(tonic, mode), tonic, like: correlation(chroma, chroma.map((_, i) => profile[(i - tonic + 12) % 12]!)) });
    }
  }
  return out.sort((a, b) => b.like - a.like);
}

function correlation(a: readonly number[], b: readonly number[]): number {
  const mean = (v: readonly number[]) => v.reduce((s, x) => s + x, 0) / v.length;
  const [ma, mb] = [mean(a), mean(b)];
  const sum = (f: (i: number) => number) => a.reduce((s, _, i) => s + f(i), 0);
  const both = Math.sqrt(sum((i) => (a[i]! - ma) ** 2) * sum((i) => (b[i]! - mb) ** 2));
  return both > 0 ? sum((i) => (a[i]! - ma) * (b[i]! - mb)) / both : 0;
}

/** Under these nothing is said (14.5: drums, spoken voices, a handful of notes). */
const LIKE = 0.5;
const AHEAD = 0.05;
const TONAL = 0.05;

export function heardKey(notes: HeardNotes | null): KeySignature | null {
  if (!notes || notes.tonal < TONAL) return null;
  const keys = keysLike(notes.chroma);
  const best = keys[0]!;
  const other = keys.find((k) => k.key.fifths !== best.key.fifths)!;
  return best.like >= LIKE && best.like - other.like >= AHEAD ? best.key : null;
}

const LETTERS: Record<string, number> = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };
const SOLFEGE: Record<string, number> = { do: 0, re: 2, mi: 4, fa: 5, sol: 7, la: 9, si: 11 };

/**
 * The key a file's name says: "…_F#m.wav", "Pad Bb minor.wav", "Bajo La menor.wav". A letter alone is
 * a key only at the end or next to the tempo ("…_100_E.wav"): anywhere else it is an initial. Then
 * the name gives the tonic, and whether it is major or minor comes from the notes.
 */
export function keyInName(fileName: string): { tonic: number; mode: KeySignature["mode"] | null } | null {
  const name = fileName.replace(/\.[a-z0-9]{2,4}$/i, "").trim();
  const spanish = [...name.matchAll(/(?<!\p{L})(do|re|mi|fa|sol|la|si)[\s_-]?(#|♯|b|♭|sostenido|bemol)?[\s_-]?(mayor|menor)(?!\p{L})/giu)].at(-1);
  if (spanish) return { tonic: tonicOf(SOLFEGE[spanish[1]!.toLowerCase()]!, spanish[2]), mode: spanish[3]!.toLowerCase() === "menor" ? "minor" : "major" };
  let found: { tonic: number; mode: KeySignature["mode"] | null } | null = null;
  for (const m of name.matchAll(/(?<![\p{L}\p{N}#♯])([A-G]|[a-g](?=[#♯]|[\s_-]?min(?:or)?(?!\p{L})|(?<=_[a-g])m$))([#♯♭b])?(?:([\s_-]?(?:[Mm]inor|[Mm]ajor|[Mm]in|[Mm]aj|MINOR|MAJOR|MIN|MAJ)|m|M)(?![\p{L}]))?(?![\p{L}\p{N}#♯])/gu)) {
    const said = m[3]?.replace(/^[\s_-]/, "");
    if (!said && !m[2]) {
      const before = name.slice(0, m.index);
      const after = name.slice(m.index + m[0].length);
      if (after.trim() !== "" && !/^[\s_-]*\d{2,3}(?!\d)/.test(after) && !/(?<!\d)\d{2,3}([\s_-]*bpm)?[\s_-]*$/i.test(before)) continue;
      if (before.trim() === "") continue;
    }
    // "M" alone is major; everything else with an m first is minor, except "maj".
    const mode = !said ? null : said === "M" || /^maj/i.test(said) ? "major" : "minor";
    found = { tonic: tonicOf(LETTERS[m[1]!.toUpperCase()]!, m[2]), mode };
  }
  return found;
}

function tonicOf(letter: number, accidental: string | undefined): number {
  const by = !accidental ? 0 : /^(#|♯|sostenido)$/i.test(accidental) ? 1 : -1;
  return (letter + by + 12) % 12;
}

/** Major or minor, for a file that only says its tonic. */
export function modeHeard(tonic: number, notes: HeardNotes | null): KeySignature["mode"] {
  return notes && notes.tonal >= TONAL ? keysLike(notes.chroma).find((k) => k.tonic === tonic)!.key.mode : "major";
}

export function fileKey(name: string, notes: HeardNotes | null, said?: KeySignature): FileKey | null {
  if (said) return { key: said, from: "user" };
  const named = keyInName(name);
  if (named) {
    const mode = named.mode ?? modeHeard(named.tonic, notes);
    return { key: keyOf(named.tonic, mode), from: "name" };
  }
  const key = heardKey(notes);
  return key && { key, from: "heard" };
}
