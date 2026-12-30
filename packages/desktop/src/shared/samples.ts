/**
 * The sample browser (ESTUDIO_NAVEGADOR_SAMPLES.md; docs/architecture.md, 4.7): what Four Hands knows
 * of the files in the folders the user chose, how well each goes with the song, and how it is heard
 * and goes in. Pure: the main process reads the folders (main/samples.ts), the window shows them.
 */
import { CLIP_BPM_MAX, CLIP_BPM_MIN, type ClipFile, type KeySignature, keyShift } from "@fourhands/core";
import { type HeardNotes, heardKey, keyOf, modeHeard } from "./clip-key.js";
import { keyInPack, tempoInPack } from "./pack-names.js";
import { tempoInName } from "./clip-fit.js";

export interface Sample {
  /** Its whole path: what tells it apart. */
  id: string;
  name: string;
  /** The folder of the list it is in, and where inside it ("" at its top). */
  folder: string;
  dir: string;
  /** Absent until its header is read. */
  seconds?: number;
  bpm?: number;
  /** Written (by its library's app, in the name, the folder or the file) or heard. */
  bpmFrom?: "name" | "heard";
  key?: KeySignature;
  keyFrom?: "name" | "heard";
  /** Played once (a hit), or a loop. */
  loop: boolean;
  /** What its library's app says it is: "cinematic", "strings". */
  tags?: string[];
  /** Its waveform, `SHAPE_POINTS` levels in base64, once it has been drawn. */
  shape?: string;
}

export interface SampleFolder {
  path: string;
  count: number;
  /** The disk is not there now: what was known of it is kept. */
  missing?: true;
}
export interface SamplesState {
  folders: SampleFolder[];
  /** Looking for files. */
  scanning: boolean;
  /** Files still to be listened to, and how many there were. */
  pending: number;
  of: number;
  stars: string[];
}
/** What changed since the last time: all of it after a scan. */
export interface SamplesChange {
  state: SamplesState;
  samples: Sample[];
  all: boolean;
}

/** What listening to a file found. */
export interface SampleFacts {
  seconds?: number | undefined;
  tempo?: { bpm: number; loop: boolean } | null | undefined;
  notes?: HeardNotes | null | undefined;
  shape?: string | undefined;
  /** What the file itself says (the "acid" chunk of a WAV); null, nothing; absent, not looked at. */
  acid?: AcidFacts | null | undefined;
}
export interface AcidFacts {
  loop?: true;
  bpm?: number;
  tonic?: number;
}
/** What the app of a sample library says of one (main/splice.ts). */
export interface KnownSample {
  loop: boolean;
  bpm?: number;
  tonic?: number;
  mode?: KeySignature["mode"] | null;
  tags: string[];
}

export const SHAPE_POINTS = 96;
/** A file longer than this is a recording: it is not listened to by itself. */
export const LISTEN_MAX_SECONDS = 60;

/** Said outright, and what is usually played once unless something says it is a loop. */
const ONCE = /one[\s_-]?shots?|(?<!\p{L})(single[\s_-]?)?(shots|hits)(?!\p{L})/iu;
const HIT = /(?<!\p{L})(kicks?|snares?|claps?|hits?|stabs?|impacts?)(?!\p{L})/iu;
const LOOP = /(?<!\p{L})loops?(?!\p{L})/iu;

/** What a file is, from what its library's app says of it, its name, where it is, itself and what was heard in it, in that order. */
export function describeSample(id: string, folder: string, dir: string, name: string, facts: SampleFacts = {}, known?: KnownSample): Sample {
  const { seconds, tempo, notes, shape, acid } = facts;
  // The name first, then the nearest folder that says it: "Drums/Loops/Kick 125" is a loop.
  const outright = [name, ...dir.split(/[\\/]/).reverse()].map((x) => (LOOP.test(x) ? true : ONCE.test(x) ? false : undefined)).find((x) => x !== undefined);
  const strict = tempoInName(name, seconds);
  const says = known?.loop ?? outright ?? (acid?.loop || (strict !== null && (seconds ?? 0) > 1) ? true : HIT.test(name) || HIT.test(dir) ? false : undefined);
  const loop = says ?? (strict !== null ? seconds === undefined || seconds > 1 : !!tempo?.loop && (seconds ?? 0) > 1.5);
  const written = known?.bpm ?? (loop ? tempoInPack(name, dir, seconds) : strict) ?? (loop ? acid?.bpm : undefined);
  const near = written ?? (loop ? tempo?.bpm : undefined);
  const bpm = loop && typeof near === "number" ? exactTempo(near, seconds) : near;
  const key = keyOfSample(name, facts, known);
  return {
    id,
    name,
    folder,
    dir,
    loop,
    ...(seconds === undefined ? {} : { seconds }),
    ...(bpm === undefined || bpm === null ? {} : { bpm: Math.round(bpm * 100) / 100, bpmFrom: written === undefined || written === null ? ("heard" as const) : ("name" as const) }),
    ...(key ? { key: key.key, keyFrom: key.from } : {}),
    ...(known?.tags.length ? { tags: known.tags } : {}),
    ...(shape ? { shape } : {}),
  };
}

/** Written, or heard: also when only the note is written and whether it is major or minor was heard. */
function keyOfSample(name: string, { notes, acid }: SampleFacts, known?: KnownSample): { key: KeySignature; from: "name" | "heard" } | null {
  const named = keyInPack(name);
  // Splice may know only the note, and the name the rest.
  const said = known?.tonic === undefined ? named : { tonic: known.tonic, mode: known.mode ?? (named?.tonic === known.tonic ? named.mode : null) };
  const tonic = said?.tonic ?? (known ? undefined : acid?.tonic);
  if (tonic !== undefined) return said?.mode ? { key: keyOf(tonic, said.mode), from: "name" } : { key: keyOf(tonic, modeHeard(tonic, notes ?? null)), from: "heard" };
  // Its library's app says it has no key: drums, effects.
  if (known) return null;
  const heard = heardKey(notes ?? null);
  return heard && { key: heard, from: "heard" };
}

/** Whether listening to it would say something that is not written. */
export function worthListening(s: Sample, known?: KnownSample): boolean {
  if ((s.seconds ?? 0) > LISTEN_MAX_SECONDS) return false;
  if (s.loop && s.bpm === undefined) return true;
  return s.keyFrom !== "name" && (!known || known.tonic !== undefined);
}

/** The song where the sample would go. */
export interface SongPlace {
  bpm: number;
  key: KeySignature;
  /** Quarter notes in a bar. */
  barBeats: number;
}

export type Times = 0.5 | 1 | 2;
/** Counting its beats at half or double, so that it is stretched as little as it can be: 145 in a song at 72 is 72.5. */
export function nearestTimes(bpm: number, song: number): Times {
  const far = (t: Times) => Math.abs(Math.log2((bpm * t) / song));
  const ok = (t: Times) => bpm * t >= CLIP_BPM_MIN && bpm * t <= CLIP_BPM_MAX;
  return ([0.5, 2] as const).reduce<Times>((best, t) => (ok(t) && far(t) < far(best) - 0.01 ? t : best), 1);
}

/** How much has to be done to it to go with the song: 0, nothing. */
export function fitCost(s: Sample, song: SongPlace): number {
  const tempo = !s.loop ? 0.3 : s.bpm === undefined ? 1.5 : Math.abs(Math.log2((s.bpm * nearestTimes(s.bpm, song.bpm)) / song.bpm)) * 6;
  const key = s.key ? Math.abs(keyShift(s.key, song.key)) / 6 : 0.4;
  return tempo + key + (s.bpmFrom === "heard" || s.keyFrom === "heard" ? 0.05 : 0);
}

export interface SampleFilter {
  query: string;
  kind: "all" | "loops" | "hits" | "stars";
  /** "song": the same seven notes as the song; a number: this tonic (0 is C). */
  key: "song" | number | null;
  /** "song": within 8 % of the song's (counting half and double). */
  tempo: "song" | readonly [number, number] | null;
  folder: string | null;
  /** The tags they all have to carry, in the order they were chosen. */
  tags: readonly string[];
  sort: "fit" | "name" | "tempo";
}
export const NO_FILTER: SampleFilter = { query: "", kind: "all", key: null, tempo: null, folder: null, tags: [], sort: "fit" };
export const TEMPO_RANGES: ReadonlyArray<readonly [number, number]> = [[0, 90], [90, 110], [110, 130], [130, 150], [150, 999]];

const plain = (s: string) => s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
export const tonicOfKey = (k: KeySignature): number => ((((k.fifths * 7) % 12) + 12) % 12 + (k.mode === "minor" ? 9 : 0)) % 12;

export function filterSamples(all: readonly Sample[], f: SampleFilter, stars: ReadonlySet<string>, song: SongPlace): Sample[] {
  const words = plain(f.query).split(/\s+/).filter(Boolean);
  const out = all.filter((s) => {
    if (f.kind === "loops" ? !s.loop : f.kind === "hits" ? s.loop : f.kind === "stars" && !stars.has(s.id)) return false;
    if (f.folder !== null && s.folder !== f.folder) return false;
    if (f.key !== null && (!s.key || (f.key === "song" ? keyShift(s.key, song.key) !== 0 : tonicOfKey(s.key) !== f.key))) return false;
    if (f.tempo !== null) {
      if (s.bpm === undefined) return false;
      if (f.tempo === "song" ? Math.abs(Math.log2((s.bpm * nearestTimes(s.bpm, song.bpm)) / song.bpm)) > 0.111 : s.bpm < f.tempo[0] || s.bpm >= f.tempo[1]) return false;
    }
    if (!f.tags.every((t) => s.tags?.includes(t))) return false;
    if (!words.length) return true;
    const text = plain(`${s.dir} ${s.name} ${s.tags?.join(" ") ?? ""}`);
    return words.every((w) => text.includes(w));
  });
  const byName = (a: Sample, b: Sample) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0);
  if (f.sort === "name") return out.sort(byName);
  if (f.sort === "tempo") return out.sort((a, b) => (a.bpm ?? 1e9) - (b.bpm ?? 1e9) || byName(a, b));
  const cost = new Map(out.map((s) => [s, fitCost(s, song)]));
  return out.sort((a, b) => cost.get(a)! - cost.get(b)! || byName(a, b));
}

/** The tags to choose from: the chosen ones first, with what each one left; then those of the samples in sight, most used first. */
export function tagChoices(all: readonly Sample[], f: SampleFilter, stars: ReadonlySet<string>, song: SongPlace): Array<{ tag: string; count: number; on: boolean }> {
  let left = filterSamples(all, { ...f, tags: [], sort: "name" }, stars, song);
  const chosen = f.tags.map((tag) => {
    left = left.filter((s) => s.tags?.includes(tag));
    return { tag, count: left.length, on: true };
  });
  const counts = new Map<string, number>();
  for (const s of left) for (const t of s.tags ?? []) if (!f.tags.includes(t)) counts.set(t, (counts.get(t) ?? 0) + 1);
  return [...chosen, ...[...counts].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([tag, count]) => ({ tag, count, on: false }))];
}

/** How the user listens to samples: kept from one to the next. */
export interface Listening {
  loop: boolean;
  withSong: boolean;
  toTempo: boolean;
  toKey: boolean;
  /** Decibels. */
  gain: number;
}
export const LISTENING: Listening = { loop: true, withSong: true, toTempo: true, toKey: true, gain: -6 };
/** What is chosen for one sample only. */
export interface Tuning {
  times: Times | null;
  semitones: number;
}
export const NO_TUNING: Tuning = { times: null, semitones: 0 };

/** What the engine is asked for (docs/audio-engine.md, 22). */
export interface PreviewRequest {
  id: string;
  path: string;
  bpm: number;
  beats: number;
  semitones: number;
  loop: boolean;
  withSong: boolean;
  /** Over the song, it comes in from its start at the next multiple of this many beats. */
  grid: number;
  songBpm: number;
  /** Linear. */
  gain: number;
}

/** A loop's length in beats: whole bars, or whole beats if the file is that; with a tail, the bars before it. */
export function loopBeats(seconds: number, bpm: number, barBeats: number): number {
  const beats = (seconds * bpm) / 60;
  const whole = Math.round(beats);
  if (whole >= 1 && Math.abs(beats - whole) < 0.12) {
    if (whole % barBeats === 0 || barBeats % whole === 0) return whole;
    // Six beats in a song in four: it waits for the bar, or each time round would fall elsewhere.
    if (whole < 2 * barBeats) return barsFor(whole, barBeats);
  }
  // A tail rings on after the last bar: the loop is 1, 2, 4, 8 bars, and not one more to hold it.
  const bars = Math.floor(beats / barBeats + 0.25);
  if (bars < 1) return barBeats;
  return (bars > 4 && (bars & (bars - 1)) !== 0 && ((bars - 1) & (bars - 2)) === 0 ? bars - 1 : bars) * barBeats;
}
/** The exact tempo of a loop whose bars are whole: a written one is often rounded (127 for 127.9). */
export function exactTempo(bpm: number, seconds: number | undefined): number {
  if (!seconds) return bpm;
  const beats = Math.round((seconds * bpm) / 240) * 4;
  const exact = (beats * 60) / seconds;
  return beats >= 4 && Math.abs(exact / bpm - 1) < 0.008 && Math.abs(exact / bpm - 1) > 0.0005 ? exact : bpm;
}
const barsFor = (beats: number, barBeats: number) => Math.max(1, Math.ceil(beats / barBeats - 0.02)) * barBeats;

export interface Fitting {
  /** The tempo it is taken at (halved or doubled); null: at its own speed. */
  bpm: number | null;
  times: Times;
  /** Semitones to the song's key, without the ones by hand. */
  shift: number;
  semitones: number;
}
export function fitting(s: Sample, how: Pick<Listening, "toTempo" | "toKey">, tuning: Tuning, song: SongPlace): Fitting {
  const times = s.bpm === undefined ? 1 : (tuning.times ?? nearestTimes(s.bpm, song.bpm));
  const bpm = how.toTempo && s.loop && s.bpm !== undefined ? s.bpm * times : null;
  const shift = how.toKey && s.key ? keyShift(s.key, song.key) : 0;
  return { bpm, times, shift, semitones: shift + tuning.semitones };
}

export function previewOf(s: Sample, how: Listening, tuning: Tuning, song: SongPlace): PreviewRequest {
  const f = fitting(s, how, tuning, song);
  const seconds = s.seconds ?? 0;
  // At its own speed a loop keeps no bar; a hit repeats at the bar.
  const beats = !how.loop || !seconds ? 0 : f.bpm !== null ? loopBeats(seconds, f.bpm, song.barBeats) : s.loop ? 0 : barsFor((seconds * song.bpm) / 60, song.barBeats);
  return { id: s.id, path: s.id, bpm: f.bpm ?? 0, beats, semitones: f.semitones, loop: how.loop, withSong: how.withSong, grid: s.loop ? song.barBeats : 1, songBpm: song.bpm, gain: Math.pow(10, how.gain / 20) };
}

/** What its clip is written with, so that it sounds in the song as it was heard. */
export function arrivesAs(s: Sample, how: Pick<Listening, "toTempo" | "toKey">, tuning: Tuning, song: SongPlace): Pick<ClipFile, "bpm" | "bpmFrom" | "follow" | "key" | "keyFrom" | "toKey" | "semitones"> {
  const f = fitting(s, how, tuning, song);
  const bpm = s.bpm === undefined ? undefined : s.bpm * f.times;
  return {
    ...(bpm === undefined || (!s.loop && s.bpmFrom === "heard") ? {} : { bpm, bpmFrom: f.times === 1 ? s.bpmFrom! : ("user" as const), ...(f.bpm === null ? {} : { follow: true }) }),
    ...(s.key ? { key: s.key, keyFrom: s.keyFrom!, ...(how.toKey ? { toKey: true } : {}) } : {}),
    ...(tuning.semitones ? { semitones: tuning.semitones } : {}),
  };
}
