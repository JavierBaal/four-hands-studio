/**
 * The transitions instrument as the app sees it (FX2; docs/audio-engine.md, 20): the names of its
 * keys, and what the engine has to know before each note. A riser must reach its top exactly where
 * its note ends, so it needs to know how long the note is before it starts, and MIDI does not say:
 * Four Hands does, with the controllers of the clip player (engine/src/Transitions.h).
 */
import { type Note, type Song, TRANSITIONS_PLUGIN, bpmAt, keyAt, secondsAt, tonicOf } from "@fourhands/core";
import type { EnginePlugin } from "./engine.js";
import type { Lang } from "./i18n.js";

export interface TransitionKey {
  /** MIDI pitch, Four Hands' numbering (60 = middle C). In the order of the engine's kit. */
  pitch: number;
  es: string;
  en: string;
  /** On the piano roll's keyboard, where little fits (Spanish, English): the arrow back is "reversed". */
  key: readonly [es: string, en: string];
  /** What it does and how long it usually is, for the AI. */
  what: string;
}

export const TRANSITION_KEYS: readonly TransitionKey[] = [
  { pitch: 36, es: "Impacto", en: "Impact", key: ["Impacto", "Impact"], what: "a blow with a sub tail on the song's tonic, for a downbeat; rings about 6 s whatever the note's length" },
  { pitch: 37, es: "Impacto al revés", en: "Impact, reversed", key: ["Imp ←", "Imp ←"], what: "the same backwards: grows and stops dead at the note's end; 2 to 4 beats" },
  { pitch: 38, es: "Caída de sub", en: "Sub drop", key: ["Sub", "Sub drop"], what: "a low sine that falls a ninth onto the tonic (35-65 Hz); 2 to 8 beats, under the first bar of a drop" },
  { pitch: 39, es: "Splash al revés", en: "Splash, reversed", key: ["Spl ←", "Spl ←"], what: "a cymbal that sucks in and stops dead at the note's end; 2 to 4 beats" },
  { pitch: 40, es: "Splash", en: "Splash", key: ["Splash", "Splash"], what: "a bright metallic wash on a downbeat; rings about 4 s whatever the note's length" },
  { pitch: 41, es: "Riser", en: "Riser", key: ["Riser", "Riser"], what: "noise that opens and climbs to the note's end; 1 to 8 bars" },
  { pitch: 42, es: "Riser con pulso", en: "Riser, pulsing", key: ["Pulso", "Pulse"], what: "noise and notes cut in eighths, then sixteenths, then 1/32 as it nears the end; 2 to 8 bars" },
  { pitch: 43, es: "Riser con tono", en: "Riser, tonal", key: ["Tono", "Tonal"], what: "saws on tonic and fifth that climb an octave, with noise; 2 to 8 bars" },
  { pitch: 44, es: "Downlifter", en: "Downlifter", key: ["Down", "Down"], what: "noise that falls and closes, from a downbeat; 1 to 4 bars" },
  { pitch: 45, es: "Downlifter con tono", en: "Downlifter, tonal", key: ["Down tono", "Down tonal"], what: "the same with notes that fall an octave to the tonic" },
  { pitch: 46, es: "Sweep", en: "Sweep", key: ["Sweep", "Sweep"], what: "noise that opens and closes again, its top a little past the middle; 1 to 4 bars" },
  { pitch: 47, es: "Whoosh →", en: "Whoosh →", key: ["Whoosh →", "Whoosh →"], what: "something passing from left to right, its top at 62 % of the note; half a beat to 4 beats" },
  { pitch: 48, es: "Whoosh ←", en: "Whoosh ←", key: ["Whoosh ←", "Whoosh ←"], what: "the same from right to left" },
];

/** What they move, in the engine's order of parameters: half way is as designed. */
export const TRANSITION_CONTROLS = ["Brightness", "Dirt", "Space", "Movement", "Tune"] as const;

/** It is not among the VST3s of the computer: Four Hands brings it. */
export const TRANSITIONS_INSTRUMENT: EnginePlugin = { ...TRANSITIONS_PLUGIN, vendor: "Four Hands", category: "Instrument|Synth", format: "Four Hands", instrument: true };

export const transitionsName = (lang: Lang): string => (lang === "es" ? "Transiciones" : "Transitions");

export function transitionName(pitch: number, lang: Lang): string | undefined {
  return TRANSITION_KEYS.find((k) => k.pitch === pitch)?.[lang];
}

/** The keyboard of its piano roll: every key with its transition's name, the rest out of its range. */
export function transitionsKeyboard(lang: Lang): { range: { low: number; high: number }; keyswitches: { pitch: number; name: string }[] } {
  return { range: { low: TRANSITION_KEYS[0]!.pitch, high: TRANSITION_KEYS.at(-1)!.pitch }, keyswitches: TRANSITION_KEYS.map((k) => ({ pitch: k.pitch, name: k.key[lang === "es" ? 0 : 1] })) };
}

/** What a number told to it is (Transitions::Field in the engine). */
const FIELD = { length: 0, from: 1, tonic: 2, beat: 3 } as const;

/** A number for it as controllers: 102 to 106, seven bits each, and 109 that says what it is. */
function tell(field: keyof typeof FIELD, value: number): [cc: number, value: number][] {
  return [...Array.from({ length: 5 }, (_, i): [number, number] => [102 + i, Math.floor(value / 2 ** (7 * (4 - i))) & 0x7f]), [109, FIELD[field]]];
}
const micros = (seconds: number): number => Math.max(0, Math.round(seconds * 1e6));

/**
 * What goes just before a note's note-on when it starts at `tick` (its own start, or inside it when
 * playback begins there): how long the note is as written, how far into it that is, a quarter
 * note's length and the song's tonic there.
 */
export function transitionControllers(song: Song, note: Pick<Note, "start" | "duration">, tick: number): [cc: number, value: number][] {
  const start = secondsAt(song, note.start);
  return [
    ...tell("length", micros(secondsAt(song, note.start + note.duration) - start)),
    ...(tick > note.start ? tell("from", micros(secondsAt(song, tick) - start)) : []),
    ...tell("beat", micros(60 / bpmAt(song, note.start))),
    ...tell("tonic", tonicOf(keyAt(song, note.start))),
  ];
}

/**
 * To try one with a click, where there is no note yet that says its length: a riser heard for the
 * third of a second of any other preview is still silent, so it goes through whole in a moment.
 */
export const PREVIEW_MS = 1200;
export const previewControllers = (song: Song): [cc: number, value: number][] => [...tell("length", PREVIEW_MS * 1000), ...tell("beat", (PREVIEW_MS * 1000) / 4), ...tell("tonic", tonicOf(keyAt(song, 0)))];

/** The tonic alone, for the notes played by hand. */
export const tonicControllers = (song: Song): [cc: number, value: number][] => tell("tonic", tonicOf(keyAt(song, 0)));

/** In the AI's overview, in place of a plugin nobody has told it about. */
export function transitionsText(): string {
  return `Four Hands' own transitions: a kit, each key an effect as long as its note (${TRANSITION_KEYS.map((k) => `${k.pitch} ${k.en}`).join(", ")}); see list_instruments and the 'transitions' skill`;
}
