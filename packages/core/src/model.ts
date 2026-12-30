/**
 * The song model (docs/architecture.md, 4).
 *
 * Plain JSON-friendly data: records keyed by id, no classes, no Maps. The same object
 * is saved in `.fourhands` files, patched by commands and diffed for the window.
 * All times are integer ticks at PPQ (960 per quarter note); ticks never leave the core.
 */
import { PPQ } from "./time.js";
import type { Curves } from "./curves.js";

/** Who decided something. An AI is always identified by its MCP client (e.g. "claude-ai"). */
export type Authorship = { readonly by: "user" } | { readonly by: "ai"; readonly client: string };

export const USER: Authorship = Object.freeze({ by: "user" });
export function ai(client: string): Authorship {
  return { by: "ai", client };
}
export function sameAuthorship(a: Authorship, b: Authorship): boolean {
  return a.by === b.by && (a.by === "user" || (b.by === "ai" && a.client === b.client));
}

export interface Meter {
  numerator: number;
  /** Power of two: 2, 4, 8, 16. */
  denominator: number;
}

/** Key signature as MIDI stores it: number of sharps (positive) or flats (negative), and the mode. */
/**
 * A tempo from a tick on. With `ramp`, the tempo glides there from the previous point (linear in
 * BPM): a ritardando or an accelerando. Without it, it changes at once. A fermata is two points:
 * slower at the held note, the old tempo again after it.
 */
export interface TempoPoint {
  tick: number;
  /** Microseconds per quarter note, like `Song.tempo`. */
  tempo: number;
  ramp?: true;
}

/** A key from a bar line on. */
export interface KeyChange {
  tick: number;
  key: KeySignature;
}

export interface KeySignature {
  fifths: number;
  mode: "major" | "minor";
}

export interface Note {
  id: string;
  trackId: string;
  /** MIDI note number, 0–127. Middle C (C4) = 60. */
  pitch: number;
  start: number;
  duration: number;
  /** 1–127. */
  velocity: number;
  /** Note-off velocity, only when it differs from the song's default (`midiFile.releaseVelocity`). */
  releaseVelocity?: number;
  /** Who created the note. Never changes. */
  createdBy: Authorship;
  /**
   * Who decided its current pitch, position and duration.
   * This is the note's author: what `@u` / `@ai` show and what the authorship layer colours.
   */
  shapedBy: Authorship;
}

export interface PedalSpan {
  start: number;
  end: number;
}

/**
 * A controller curve (H4, 15/10/2026): CC11 expression and CC1 modulation. Points are MIDI
 * events: each value holds until the next point. A ramp is many points (one per 16th by default).
 */
export interface CcPoint {
  tick: number;
  /** 0–127. */
  value: number;
}

export type CurveKind = "expression" | "modulation";
export const CURVE_KINDS: readonly CurveKind[] = ["expression", "modulation"];
/** The MIDI controller of each curve. */
export const CURVE_CC: Record<CurveKind, number> = { expression: 11, modulation: 1 };
/** What a track plays with no point before: full expression, no modulation (General MIDI). */
export const CURVE_DEFAULT: Record<CurveKind, number> = { expression: 127, modulation: 0 };

/** The value of a curve at a tick: the last point at or before it, or the default. */
export function curveValueAt(points: readonly CcPoint[] | undefined, kind: CurveKind, tick: number): number {
  let value = CURVE_DEFAULT[kind];
  for (const p of points ?? []) {
    if (p.tick > tick) break;
    value = p.value;
  }
  return value;
}

/** A point of a mix automation lane (F2.4, automation.ts). Between two points, a straight line. */
export interface AutoPoint {
  tick: number;
  /** In the lane's units: dB for the fader and sends, -1–1 for the balance, the parameter's own. */
  value: number;
}

/** A parameter's automation: points sorted by tick, one per tick. */
export interface AutomationLane {
  points: AutoPoint[];
  /** A plugin parameter's name when it was written ("Filter 1 Cutoff"), to read it without the plugin. */
  name?: string;
}

/** A MIDI event the model does not interpret, kept so that exporting gives the file back unchanged. */
export interface PassthroughEvent {
  tick: number;
  /** midi-file event without `deltaTime` and `running`. Byte arrays are plain number arrays. */
  event: { type: string; [field: string]: unknown };
}

/**
 * A frozen track's own audio (frozen.ts): a file of the audio folder that starts with the song and
 * lasts until its tail dies away.
 */
export interface FrozenAudio {
  file: string;
  seconds: number;
  /** The tempo it was rendered at (`tempoSignature`): with another one it no longer fits. */
  tempo: string;
  /** Its effects are in the audio too. Absent: they still play after it. */
  effects?: true;
}

/** Number of colours in the track palette (the names and tones live in the app). */
export const TRACK_COLOR_COUNT = 10;

export interface Track {
  id: string;
  name: string;
  /**
   * "audio" (ESTUDIO_PISTAS_AUDIO.md, phase A1): its sound is its audio clips (parts with `audio`),
   * not notes and an instrument; it has no notes. Absent: a MIDI track.
   */
  kind?: "audio";
  /** An audio track shown as a row over the piano roll, to write over it (A1). Absent: not shown. */
  guide?: true;
  /** General MIDI program 0–127, or null when the track sets none (drums, for instance). */
  program: number | null;
  /** MIDI channel 0–15. Channel 9 is percussion. */
  channel: number;
  /** 0–1. */
  volume: number;
  /** -1 (left) to 1 (right). */
  pan: number;
  /**
   * Where its sound goes after its fader (F2.2 part D): a bus id. Absent: the Master.
   * (H4's per-track reverb is gone, 04/11/2026: reverb is a bus or an effect on the track.)
   */
  bus?: string;
  /** Sends to buses (F2.2 part D), one per bus at most, in the order they were added. Absent: none. */
  sends?: Send[];
  mute: boolean;
  solo: boolean;
  /** Index in the track palette (docs/design.md, 2.7), 0 to TRACK_COLOR_COUNT - 1. */
  color: number;
  /** Insert effects after its sound, in order (F2.2 part C, effects.ts). Absent: none. */
  inserts?: Insert[];
  /** Sustain pedal. */
  pedal: PedalSpan[];
  /**
   * Where the track sounds (H4, 20/10/2026): "external" sends its MIDI out (to Studio One
   * through a virtual port) instead of playing the built-in sound. "plugin" (phase 2, test S2):
   * a plugin hosted by the native engine plays it (`plugin` says which). Absent: inside Four Hands.
   */
  output?: "external" | "plugin";
  /** The plugin that plays the track when `output` is "plugin". */
  plugin?: TrackPlugin;
  /**
   * Its library card (05/11/2026): what the sample library inside the plugin responds to,
   * its range and its keyswitches. The card lives in the user's catalog, outside the song, so the
   * same one serves every song; the track only says which. Absent: none.
   */
  library?: TrackLibrary;
  /** Expression (CC11) and modulation (CC1), sorted by tick, one point per tick. Absent: none. */
  curves?: Partial<Record<CurveKind, CcPoint[]>>;
  /** Mix automation by parameter key (F2.4, automation.ts). Absent: none. */
  automation?: Record<string, AutomationLane>;
  /** Events of this track the model does not interpret (controllers, pitch bend, text…). */
  extraEvents: PassthroughEvent[];
  /**
   * The sound from a sound bank other than the default one, if the user chose one. Absent: the
   * default bank plays `program`. `program` stays the General MIDI program for MIDI export.
   */
  sound?: TrackSound;
  /** The sampler's sound and everything set in it (sampler.ts), when `plugin` is Four Hands' own. Absent: as it comes, without a sound. */
  sampler?: SamplerSettings;
  /** Frozen: it plays this audio instead of its plugin, and its score cannot change (frozen.ts). Absent: it is not. */
  frozen?: FrozenAudio;
}

export type SamplerMode = "keyboard" | "slices" | "loop";

/** A sound of the sampler: a file of the audio folder, its original name and how long it is. */
export interface SamplerSound {
  file: string;
  name: string;
  /** Seconds. */
  seconds: number;
}

export interface SamplerSettings {
  sound?: SamplerSound;
  /** Its keys play the sound higher and lower, cut in equal parts, or a moment of it going round. */
  mode: SamplerMode;
  /** Backwards. Start, end and loop place still speak of the sound as it is in its file. */
  reverse?: true;
  /** Its controls (sampler.ts, SAMPLER_CONTROLS), in their units; one that is not here is at its usual value. */
  controls?: Record<string, number>;
  /** Who said the note the sound is. Absent: nobody, it is taken for a C4. */
  rootFrom?: "name" | "heard" | "user" | "ai";
}

/**
 * A send to a bus (F2.2 part D, 04/11/2026): a copy of the sound at `level` (0–1, linear;
 * 1 = as loud as the strip), after the fader unless `pre`.
 */
export interface Send {
  bus: string;
  level: number;
  /** Before the fader: the fader does not change what goes to the bus. Absent: after. */
  pre?: true;
}

/**
 * A bus (F2.2 part D): a channel fed by tracks (their output or their sends) and by other buses,
 * with its own effects, fader and output. Buses chain (Voces → Mix bus → Máster), never in a loop.
 */
export interface Bus {
  /** "b3": never reused in the song. */
  id: string;
  name: string;
  /** Index in the track palette, like a track's. */
  color: number;
  /** The tracks' scale: 0–1, the CC7 curve, 1 = 0 dB. */
  volume: number;
  pan: number;
  mute?: true;
  solo?: true;
  /** Where it goes: another bus. Absent: the Master. */
  bus?: string;
  sends?: Send[];
  inserts?: Insert[];
  /** Mix automation (F2.4, automation.ts). Absent: none. */
  automation?: Record<string, AutomationLane>;
}

/** An insert effect (F2.2 part C): one of Four Hands' own, or a plugin (VST3). */
export type InsertKind = "eq" | "compressor" | "limiter" | "reverb" | "delay" | "multiband" | "width" | "saturation" | "curves" | "plugin";

export interface Insert {
  /** "x12": never reused in the song. */
  id: string;
  kind: InsertKind;
  /** The user's own name for it ("EQ graves"), 04/11/2026. Absent: the effect's name. */
  name?: string;
  /** Off: the sound goes through untouched. Absent: on. */
  bypass?: boolean;
  /** Own effects: every parameter, by id (effects.ts OWN_EFFECTS). */
  params?: Record<string, number>;
  /** A plugin effect: which plugin (its state is kept by the app, like an instrument's). */
  plugin?: TrackPlugin;
  /**
   * A plugin effect's parameters the AI set (by the plugin's parameter index, normalised 0–1), and
   * what each one was before the AI first touched it: undoing that puts the plugin back. What the
   * user turns in the plugin's own window is not here (03/11/2026: it is only saved).
   */
  pluginParams?: Record<string, number>;
  pluginBase?: Record<string, number>;
  /**
   * The detector listens to another track or bus instead of the effect's own input (ESTUDIO_DINAMICAS.md,
   * 4.2): its notes ("notes", a track only) or its sound ("audio"). Compressor, multiband and EQ.
   */
  sidechain?: Sidechain;
  /** The «Curves» effect: what each of its curves draws (curves.ts). Absent: that part does nothing. */
  curves?: Curves;
}

export interface Sidechain {
  /** A track id ("t3") or a bus id ("b2"). */
  from: string;
  by: "notes" | "audio";
  /** Curves only: just the notes of this pitch (the kick of a drum kit). Absent: any note. */
  note?: number;
}

/** A plugin hosted by the engine (VST3). */
export interface TrackPlugin {
  /** The engine's identifier for it (format, name, file and id). */
  id: string;
  /** "Kontakt 8", as the plugin calls itself. */
  name: string;
}

export interface TrackLibrary {
  /** The card's id in the user's catalog. */
  id: string;
  /** Its name when it was linked ("Symphonic Strings · Violas"), to name it if the catalog lacks it. */
  name: string;
}

export interface TrackSound {
  /** File name of the bank, e.g. "YDP-GrandPiano-20160804.sf2". */
  bank: string;
  /** Preset inside the bank. */
  program: number;
  bankMSB: number;
  /** Preset name, as the bank calls it ("1st Violins Sustain"). */
  name: string;
}

export interface Section {
  id: string;
  name: string;
  /** 1-based, inclusive. */
  startBar: number;
  /** 1-based, inclusive. */
  endBar: number;
}

export interface Annotation {
  id: string;
  start: number;
  end: number;
  /** Empty = the whole score. */
  trackIds: string[];
  text: string;
  author: Authorship;
}

export interface TickRange {
  start: number;
  end: number;
}

/**
 * Selection, loop, cursor, active track and visible area live in the model, not only in the
 * window, so that "this" and "here" mean the same for the user and the AI.
 * They are not undoable and do not bump the revision.
 */
export interface SharedContext {
  selection: string[];
  loop: TickRange | null;
  cursor: number;
  activeTrackId: string | null;
  visible: TickRange | null;
}

export interface ViewPreferences {
  noteNames: "letters" | "solfege";
  /** Octave number of middle C as the user reads it. The AI always writes C4 = 60. */
  middleC: "C4" | "C3";
  degrees: boolean;
}

/** How the song is written to a MIDI file. Taken from the imported file so that it comes back unchanged. */
export interface MidiFileSettings {
  ticksPerBeat: number;
  runningStatus: boolean;
  /** Write note-offs as note-on with velocity 0. */
  noteOffAsNoteOn: boolean;
  /** Default note-off velocity. */
  releaseVelocity: number;
}

export type IdPrefix = "n" | "t" | "s" | "a" | "p" | "i" | "x" | "b";

/**
 * A part (ESTUDIO_EDICION_ARREGLO.md, option B; docs/architecture.md, 4.4): a frame over a track,
 * from `start` to `end`. Notes keep their own absolute times; a note belongs to the part of its
 * track that contains its start. Parts of a track never overlap, and every note is in one
 * (parts-normalize.ts keeps it so).
 */
export interface Part {
  id: string;
  trackId: string;
  start: number;
  end: number;
  name: string;
  /**
   * An audio clip (A1, audio tracks only): the part plays `seconds` of a file from `offset`. Its
   * start follows its bar; its length is in seconds, so its end in ticks follows the tempo
   * (audio-clips.ts, `syncClipEnds`).
   */
  audio?: AudioClip;
}

/** What an audio part plays (ESTUDIO_PISTAS_AUDIO.md, 3.3). Times in seconds, to the microsecond. */
export interface AudioClip {
  /** The file in the audio folder, named by its content ("3f2a…c1.wav"): the same file is kept once. */
  file: string;
  /** The name the file had when it was added ("Voz guía - toma 3.mp3"). */
  name: string;
  /** Where in the file the part starts; counted from its end when it is reversed (`clipSource`). */
  offset: number;
  /** How much of the file the part plays. */
  seconds: number;
  /** How long the whole file is: the edges never go past it. */
  length: number;
  /** A4a: the file's own tempo in BPM, once known. */
  bpm?: number;
  /** Where `bpm` comes from: the file's name, what Four Hands heard in it, who set it, or
   * the song's own when it was told to follow and there was no beat to hear. */
  bpmFrom?: ClipFrom;
  /** It follows the song's tempo (clip-time.ts); needs `bpm`. Absent: it plays at its own speed. */
  follow?: true;
  /** A4b: the file's own key, once known, and where that comes from. */
  key?: KeySignature;
  keyFrom?: ClipFrom;
  /** It is moved to the song's key where it starts (`clipShift`); needs `key`. */
  toKey?: true;
  /** Semitones the user moves it by hand, on top of that. Absent: none. */
  semitones?: number;
  /** A2: its own volume in dB, apart from its track's. Absent: 0. */
  gain?: number;
  /**
   * How long it takes to come in from silence at its start and to go out at its end, in seconds as
   * heard. Kept as the user put them: in a clip trimmed shorter they are fitted when read
   * (`clipShape`), and come back when it grows again. Absent: none.
   */
  fadeIn?: number;
  fadeOut?: number;
  /**
   * FX5: it plays its file backwards. All of it is turned round, so everything else here speaks of
   * the audio as it is heard: trimming, cutting and joining need to know nothing of this.
   */
  reverse?: true;
}

export type ClipFrom = "name" | "heard" | "user" | "ai" | "song";

export function isAudioTrack(track: Pick<Track, "kind"> | undefined): boolean {
  return track?.kind === "audio";
}

/** The song concept: the intention and the limits, in words. */
export interface SongConcept {
  /** "Orquesta infectada. Dura 1:12, como los créditos; se exportará a Vital y Kontakt." */
  text: string;
  author: Authorship;
}

export interface SongReferences {
  list: { id: string; name: string }[];
  active?: string;
}

export interface Song {
  title: string;
  /** What the song is for and its limits; every AI reads it first. Absent until someone writes it. */
  concept?: SongConcept;
  /**
   * Microseconds per quarter note at the start, exactly as MIDI stores it. Use `bpm()` to show it.
   * Later changes are in `tempoChanges` (tempo.ts reads both).
   */
  tempo: number;
  /** Tempo changes after the start (H4, 26/10/2026), sorted by tick. Absent: one tempo. */
  tempoChanges?: TempoPoint[];
  meter: Meter;
  /** The key at the start. Later changes are in `keyChanges`. */
  key: KeySignature;
  /** Key changes after the start (H4, 26/10/2026), sorted by tick, on bar lines. Absent: one key. */
  keyChanges?: KeyChange[];
  /**
   * The master fader (F2.2 part B, 03/11/2026), with the tracks' scale: 0–1 and the CC7 curve,
   * 1 = 0 dB. Absent: 0 dB, so songs from before sound the same.
   */
  masterVolume?: number;
  /**
   * Reference tracks (F2.4, second part; ESTUDIO_MEZCLA_MASTER.md, R2): which of the user's
   * references this song compares with, by the id of their library, with the name to show when
   * the library is not at hand (another computer), and the one being compared. The audio and its
   * measurements stay in the user's library, never in the song. Absent: none.
   */
  references?: SongReferences;
  /** Insert effects on the Master, before its fader (F2.2 part C). Absent: none. */
  masterInserts?: Insert[];
  /** The Master's automation (F2.4, automation.ts): its fader and its effects. Absent: none. */
  masterAutomation?: Record<string, AutomationLane>;
  /**
   * Buses (F2.2 part D) by id, and their order in the console. Absent: none yet. A song starts
   * without buses (04/11/2026); one from before them with reverb on its tracks opens with the
   * «Reverb» bus (file.ts), so it sounds the same.
   */
  buses?: Record<string, Bus>;
  busOrder?: string[];
  /** Current revision (`r1532`). Every transaction, undo and redo increases it. */
  revision: number;
  /** Next number per id prefix. Ids are never reused within a song (docs/architecture.md, 4.3). */
  counters: Record<IdPrefix, number>;
  trackOrder: string[];
  tracks: Record<string, Track>;
  notes: Record<string, Note>;
  /**
   * Parts by id (16/12/2026). Absent only in a song from before them until it is opened in a
   * document, which gives it its parts (parts-normalize.ts, `ensureParts`).
   */
  parts?: Record<string, Part>;
  sections: Record<string, Section>;
  /** Chord symbol by tick, as a string key ("15360": "Am"). */
  harmony: Record<string, string>;
  annotations: Record<string, Annotation>;
  /** Tempo changes, extra meters, markers off the bar lines… kept for export. */
  conductorEvents: PassthroughEvent[];
  context: SharedContext;
  viewPreferences: ViewPreferences;
  midiFile: MidiFileSettings;
}

export function emptySong(title = "Sin título"): Song {
  return {
    title,
    tempo: 500_000,
    meter: { numerator: 4, denominator: 4 },
    key: { fifths: 0, mode: "major" },
    revision: 0,
    counters: { n: 1, t: 1, s: 1, a: 1, p: 1, i: 1, x: 1, b: 1 },
    trackOrder: [],
    tracks: {},
    notes: {},
    parts: {},
    sections: {},
    harmony: {},
    annotations: {},
    conductorEvents: [],
    context: { selection: [], loop: null, cursor: 0, activeTrackId: null, visible: null },
    viewPreferences: { noteNames: "letters", middleC: "C4", degrees: false },
    midiFile: { ticksPerBeat: PPQ, runningStatus: true, noteOffAsNoteOn: false, releaseVelocity: 64 },
  };
}

/** A new song as the app creates it: one piano track, active, so there is somewhere to write. */
export function starterSong(title = "Sin título"): Song {
  const song = emptySong(title);
  song.tracks.t1 = { id: "t1", name: "Piano", program: 0, channel: 0, volume: 0.8, pan: 0, mute: false, solo: false, color: 0, pedal: [], extraEvents: [] };
  song.trackOrder = ["t1"];
  song.counters.t = 2;
  song.context.activeTrackId = "t1";
  return song;
}

// ---------------------------------------------------------------------------
// Time helpers that depend on the meter. The MVP has one meter and one tempo per song.

/** Ticks of one beat: the unit of the meter's denominator (quarter in 4/4, eighth in 6/8). */
export function beatTicks(meter: Meter): number {
  return (PPQ * 4) / meter.denominator;
}

export function barTicks(meter: Meter): number {
  return beatTicks(meter) * meter.numerator;
}

/** First tick of a 1-based bar. */
export function barStart(meter: Meter, bar: number): number {
  return (bar - 1) * barTicks(meter);
}

/** 1-based bar containing a tick. */
export function barAt(meter: Meter, tick: number): number {
  return Math.floor(tick / barTicks(meter)) + 1;
}

export function bpm(song: Pick<Song, "tempo">): number {
  return 60_000_000 / song.tempo;
}

/** End of the last note or audio clip (A1), or 0. */
export function songEnd(song: Song): number {
  let end = 0;
  for (const n of Object.values(song.notes)) end = Math.max(end, n.start + n.duration);
  for (const p of Object.values(song.parts ?? {}))
    // A frozen track ends with its notes: its audio also has the tail (frozen.ts, `songAsHeard`).
    if (p.audio && !song.tracks[p.trackId]?.frozen) end = Math.max(end, p.end);
  return end;
}

/** Number part of an id ("n482" → 482), for stable ordering. */
export function idNumber(id: string): number {
  return Number(id.slice(1));
}

export function compareNotes(a: Note, b: Note): number {
  return a.start - b.start || idNumber(a.id) - idNumber(b.id);
}

/** Notes of a track (or all tracks), ordered by start and then by id. */
export function notesOf(song: Song, trackId?: string): Note[] {
  const notes = Object.values(song.notes).filter((n) => trackId === undefined || n.trackId === trackId);
  return notes.sort(compareNotes);
}

export function orderedSections(song: Song): Section[] {
  return Object.values(song.sections).sort((a, b) => a.startBar - b.startBar || idNumber(a.id) - idNumber(b.id));
}

export function orderedTracks(song: Song): Track[] {
  return song.trackOrder.map((id) => song.tracks[id]).filter((t): t is Track => t !== undefined);
}
