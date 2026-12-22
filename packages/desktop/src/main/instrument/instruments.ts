/**
 * The 73 instruments the model tells apart (A5b; dettato's `grouper/instruments.py`), in its own
 * order, each with its families. A track's name is chosen by expected credit: a whole point for
 * the right instrument, half for another of its family.
 *
 * `program` is the General MIDI sound its track arrives with, from 0. It is ours, not the model's:
 * its first program for a string ensemble is the tremolo one (approved sketch instrumento_5).
 */
export interface Instrument {
  id: string;
  program: number;
  families: readonly string[];
}

const T = (id: string, program: number, ...families: string[]): Instrument => ({ id, program, families });

export const INSTRUMENTS: readonly Instrument[] = [
  T("piano", 0, "keys"),
  T("electric_piano", 4, "keys"),
  T("harpsichord", 6, "keys"),
  T("clavinet", 7, "keys"),
  T("harp", 46, "keys", "plucked"),
  T("celesta", 8, "mallets", "keys"),
  T("glockenspiel", 9, "mallets"),
  T("music_box", 10, "mallets"),
  T("vibraphone", 11, "mallets"),
  T("marimba", 12, "mallets"),
  T("xylophone", 13, "mallets"),
  T("tubular_bells", 14, "mallets"),
  T("dulcimer", 15, "plucked", "mallets"),
  T("kalimba", 108, "mallets"),
  T("tinkle_bell", 112, "mallets"),
  T("steel_drums", 114, "mallets"),
  T("organ", 16, "organ"),
  T("church_organ", 19, "organ"),
  T("reed_organ", 20, "organ"),
  T("accordion", 21, "organ"),
  T("harmonica", 22, "organ", "reeds"),
  T("acoustic_guitar", 24, "plucked"),
  T("electric_guitar", 27, "plucked"),
  T("sitar", 104, "plucked"),
  T("banjo", 105, "plucked"),
  T("shamisen", 106, "plucked"),
  T("koto", 107, "plucked"),
  T("double_bass", 32, "bass", "strings"),
  T("electric_bass", 33, "bass"),
  T("synth_bass", 38, "bass", "synth"),
  T("violin", 40, "strings"),
  T("viola", 41, "strings"),
  T("cello", 42, "strings"),
  T("string_ensemble", 48, "strings"),
  T("synth_strings", 50, "strings", "synth"),
  T("voice", 52, "voice"),
  T("synth_voice", 54, "voice", "synth"),
  T("trumpet", 56, "brass"),
  T("trombone", 57, "brass"),
  T("tuba", 58, "brass"),
  T("french_horn", 60, "brass"),
  T("brass_section", 61, "brass"),
  T("synth_brass", 62, "brass", "synth"),
  T("soprano_sax", 64, "reeds"),
  T("alto_sax", 65, "reeds"),
  T("tenor_sax", 66, "reeds"),
  T("baritone_sax", 67, "reeds"),
  T("oboe", 68, "reeds"),
  T("english_horn", 69, "reeds"),
  T("bassoon", 70, "reeds"),
  T("clarinet", 71, "reeds"),
  T("bagpipe", 109, "reeds"),
  T("shanai", 111, "reeds"),
  T("piccolo", 72, "flutes"),
  T("flute", 73, "flutes"),
  T("recorder", 74, "flutes"),
  T("pan_flute", 75, "flutes"),
  T("blown_bottle", 76, "flutes"),
  T("shakuhachi", 77, "flutes"),
  T("whistle", 78, "flutes"),
  T("ocarina", 79, "flutes"),
  T("orchestra_hit", 55, "synth"),
  T("synth_lead", 80, "synth"),
  T("synth_pad", 88, "synth"),
  T("synth_fx", 96, "synth"),
  T("timpani", 47, "percussion"),
  T("agogo", 113, "percussion"),
  T("woodblock", 115, "percussion"),
  T("taiko", 116, "percussion"),
  T("melodic_tom", 117, "percussion"),
  T("synth_drum", 118, "percussion", "synth"),
  T("reverse_cymbal", 119, "percussion"),
  T("sound_effect", 120, "sfx"),
];

/** How right it is to say `a` when it was `b`. */
export function credit(a: number, b: number): number {
  if (a === b) return 1;
  return INSTRUMENTS[a]!.families.some((f) => INSTRUMENTS[b]!.families.includes(f)) ? 0.5 : 0;
}
