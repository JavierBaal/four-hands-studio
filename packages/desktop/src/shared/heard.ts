/**
 * The notes read in an audio clip (A5a, A5b), on their way to the song: what the reading gives,
 * and the commands that make its tracks. The window and the AI's tool both go through here, so a
 * clip read by either gives the same tracks with the same names.
 */
import { type CommandData, type HeardNote, type Song, heardTracks } from "@fourhands/core";
import type { Lang, Strings } from "./i18n.js";

/** Which model reads: the voice's or the instruments'. */
export type NotesKind = "voice" | "instrument";
export const isNotesKind = (x: unknown): x is NotesKind => x === "voice" || x === "instrument";

/** One voice or instrument heard, its notes in seconds from the start of the stretch read. */
export interface ReadTrack {
  /** One of `HEARD_INSTRUMENTS`, or null for a voice. */
  instrument: string | null;
  program: number;
  notes: HeardNote[];
}
export type ReadNotesResult = { ok: true; tracks: ReadTrack[] } | { ok: false; error: string };

/** The 73 instruments the model tells apart, as their tracks are called. */
export const HEARD_INSTRUMENTS: Readonly<Record<string, readonly [es: string, en: string]>> = {
  piano: ["Piano", "Piano"],
  electric_piano: ["Piano eléctrico", "Electric piano"],
  harpsichord: ["Clave", "Harpsichord"],
  clavinet: ["Clavinet", "Clavinet"],
  harp: ["Arpa", "Harp"],
  celesta: ["Celesta", "Celesta"],
  glockenspiel: ["Glockenspiel", "Glockenspiel"],
  music_box: ["Caja de música", "Music box"],
  vibraphone: ["Vibráfono", "Vibraphone"],
  marimba: ["Marimba", "Marimba"],
  xylophone: ["Xilófono", "Xylophone"],
  tubular_bells: ["Campanas tubulares", "Tubular bells"],
  dulcimer: ["Dulcémele", "Dulcimer"],
  kalimba: ["Kalimba", "Kalimba"],
  tinkle_bell: ["Campanilla", "Tinkle bell"],
  steel_drums: ["Steel drums", "Steel drums"],
  organ: ["Órgano", "Organ"],
  church_organ: ["Órgano de iglesia", "Church organ"],
  reed_organ: ["Armonio", "Reed organ"],
  accordion: ["Acordeón", "Accordion"],
  harmonica: ["Armónica", "Harmonica"],
  acoustic_guitar: ["Guitarra acústica", "Acoustic guitar"],
  electric_guitar: ["Guitarra eléctrica", "Electric guitar"],
  sitar: ["Sitar", "Sitar"],
  banjo: ["Banjo", "Banjo"],
  shamisen: ["Shamisen", "Shamisen"],
  koto: ["Koto", "Koto"],
  double_bass: ["Contrabajo", "Double bass"],
  electric_bass: ["Bajo eléctrico", "Electric bass"],
  synth_bass: ["Bajo sintetizado", "Synth bass"],
  violin: ["Violín", "Violin"],
  viola: ["Viola", "Viola"],
  cello: ["Chelo", "Cello"],
  string_ensemble: ["Cuerdas", "Strings"],
  synth_strings: ["Cuerdas sintetizadas", "Synth strings"],
  voice: ["Voz", "Voice"],
  synth_voice: ["Voz sintetizada", "Synth voice"],
  trumpet: ["Trompeta", "Trumpet"],
  trombone: ["Trombón", "Trombone"],
  tuba: ["Tuba", "Tuba"],
  french_horn: ["Trompa", "French horn"],
  brass_section: ["Metales", "Brass"],
  synth_brass: ["Metales sintetizados", "Synth brass"],
  soprano_sax: ["Saxo soprano", "Soprano sax"],
  alto_sax: ["Saxo alto", "Alto sax"],
  tenor_sax: ["Saxo tenor", "Tenor sax"],
  baritone_sax: ["Saxo barítono", "Baritone sax"],
  oboe: ["Oboe", "Oboe"],
  english_horn: ["Corno inglés", "English horn"],
  bassoon: ["Fagot", "Bassoon"],
  clarinet: ["Clarinete", "Clarinet"],
  bagpipe: ["Gaita", "Bagpipe"],
  shanai: ["Shanai", "Shanai"],
  piccolo: ["Flautín", "Piccolo"],
  flute: ["Flauta", "Flute"],
  recorder: ["Flauta dulce", "Recorder"],
  pan_flute: ["Flauta de pan", "Pan flute"],
  blown_bottle: ["Botella soplada", "Blown bottle"],
  shakuhachi: ["Shakuhachi", "Shakuhachi"],
  whistle: ["Silbido", "Whistle"],
  ocarina: ["Ocarina", "Ocarina"],
  orchestra_hit: ["Golpe de orquesta", "Orchestra hit"],
  synth_lead: ["Sintetizador", "Synth lead"],
  synth_pad: ["Pad", "Pad"],
  synth_fx: ["Efectos de sintetizador", "Synth effects"],
  timpani: ["Timbales", "Timpani"],
  agogo: ["Agogó", "Agogo"],
  woodblock: ["Caja china", "Woodblock"],
  taiko: ["Taiko", "Taiko"],
  melodic_tom: ["Toms", "Toms"],
  synth_drum: ["Tambor sintetizado", "Synth drum"],
  reverse_cymbal: ["Plato invertido", "Reverse cymbal"],
  sound_effect: ["Efecto de sonido", "Sound effect"],
};

type T = (key: keyof Strings, params?: Record<string, string | number>) => string;

/**
 * The commands that put what was read in the song, under the clip, and how many notes they hold.
 * `offset` is where in its file the stretch read started: the clip may have been trimmed since.
 */
export function heardCommands(song: Song, partId: string, offset: number, tracks: readonly ReadTrack[], t: T, lang: Lang): { commands: CommandData[]; notes: number } {
  const clip = song.parts?.[partId]?.name ?? "";
  const made = heardTracks(
    song,
    partId,
    tracks.map((k) => {
      const names = k.instrument === null ? undefined : HEARD_INSTRUMENTS[k.instrument];
      return {
        name: names ? t("notesInstrumentTrack", { name: clip, instrument: names[lang === "es" ? 0 : 1] }) : t("notesTrackName", { name: clip }),
        program: k.program,
        notes: k.notes.map((n) => ({ ...n, start: n.start + offset, end: n.end + offset })),
      };
    }),
  );
  return { commands: made.map((m) => ({ type: "addTrack" as const, ...m })), notes: made.reduce((s, m) => s + (m.spec.notes?.length ?? 0), 0) };
}
