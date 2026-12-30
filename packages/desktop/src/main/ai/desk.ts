/**
 * The AI's hand (milestone H3; docs/mcp.md; docs/architecture.md, 6).
 *
 * Answers every tool call of every connected AI on the open song, through the same command layer
 * as the window. No Electron and no network here: the WebSocket server (server.ts) only carries
 * messages, so all of this is tested with plain Node.
 *
 * - Reading tools answer in compact text (no structuredContent).
 * - Writing happens inside an intervention: begin, write, end. Each call is applied at once, so the
 *   user sees it live, and all of them form one undo step (SongDocument groups).
 * - An intervention closes by itself after 5 minutes without calls, and the user can close it.
 * - Notes the user changed after the revision the AI read are protected: the write is refused and
 *   the answer says what changed (docs/mcp.md, 5.2).
 * - Several AIs can be connected at once; each one has at most one open intervention.
 *
 * H3 applies changes directly. Proposal mode (H4, off by default: Tu IA > Lo que escribe) only
 * changes what closing does: the intervention leaves the song and waits as a proposal.
 */
import path from "node:path";
import type { EngineLevels, EngineLoad } from "../../shared/mix.js";
import { curveLines, levelsText } from "./texts.js";
import { type AnalysisContext, mixReport, referenceReport } from "./listen.js";
import type { ChannelAnalysis } from "../../shared/analysis.js";
import { type LoudnessTarget, TARGETS } from "../../shared/analysis.js";
import { clipName, SAMPLER_CONTROLS, SAMPLER_PLUGIN, type SamplerChanges, isSampler, isSliced, samplerSummary, samplerText, samplerToTravel, setSampler, TRANSITIONS_PLUGIN, isTransitions, CLIP_BPM_MAX, CLIP_BPM_MIN, CLIP_GAIN_MAX, CLIP_GAIN_MIN, CLIP_SEMITONES, type ClipFit, type ClipShaping, SILENCE_DB, clipSource, clipWarp, reverseClips, reversedBefore, setClipFit, setClipShape, automationOwners, bpmAt, kindName, laneLabel, laneText, lanesOf, shiftAutomation, writeAutomation, setAutomation } from "@fourhands/core";
import { staticValue } from "../../shared/automation.js";
import { parsePan } from "../../shared/mix.js";
import { type ChainTarget, type CurveModule, type CurvePoint, CURVE_MODULES, parseCurve, type Insert, type InsertKind, type InsertSpec, DYNAMIC_BANDS, OWN_EFFECTS, OWN_KINDS, SIDECHAIN_KINDS, type Sidechain, addInsert, allInserts, chainOf, findInsert, insertName, moveInsert, paramDefs, paramText, removeInsert, updateInsert, parseParamValue, NOTE_VALUES } from "@fourhands/core";
import { TRACK_PALETTE, trackColorByName, trackColorId } from "../../shared/track-colors.js";
import {
  type Authorship,
  type CommandData,
  type Part,
  USER,
  runCommands,
  CommandError,
  type NoteChange,
  type NoteSpec,
  type PedalSpan,
  type Song,
  PPQ,
  type Transaction,
  type TrackSound,
  MusicError,
  addAnnotation,
  addNotes,
  addSection,
  addTrack,
  analysisText,
  parsePitch,
  removeAnnotation,
  updateAnnotation,
  ai,
  barStart,
  beatTicks,
  deleteNotes,
  formatNote,
  formatPosition,
  formatNotes,
  lines,
  nominalDuration,
  nominalGridPosition,
  notesInRange,
  orderedTracks,
  parseChordPosition,
  parseDuration,
  parseKey,
  parseMeter,
  parseNewNotes,
  parseNoteEdits,
  parseNoteTokens,
  parsePosition,
  parseShift,
  REPEAT_MAX,
  cloneTrack,
  addPart,
  updatePart,
  mergeParts,
  moveBus,
  moveParts,
  partNotes,
  removeParts,
  repeatShifts,
  splitPart,
  positionText,
  removeSection,
  resolveRange,
  setChord,
  setPedal,
  setSongProperties,
  setKeyChanges,
  setTempoChanges,
  parseTempoChanges,
  parseKeyChanges,
  tempoChangesText,
  keyChangesText,
  keyAt,
  secondsAt,
  songEnd,
  transposeByDegrees,
  updateNotes,
  updateSection,
  updateTrack,
  moveTrack,
  removeTrack,
  changesText,
  historyLine,
  summaryText,
  curveText,
  rampPoints,
  setCurve,
  type CurveKind,
  CURVE_KINDS,
  nextChannel,
  addBus,
  busList,
  removeBus,
  setOutput,
  setSend,
  removeSend,
  updateBus,
  isBusId,
  orderedSections,
} from "@fourhands/core";
import { type AddedSound, SAMPLER_SECONDS, shapeText, slicesKeyboard, soundChanges } from "../../shared/sampler.js";
import { TRANSITION_KEYS, transitionsText } from "../../shared/transitions.js";
import { NAMED_PROGRAMS, PALETTE } from "../../shared/instruments.js";
import type { AiApply, AiClientInfo, AiMark, AiRecent, AiState, AiTone, AiWriting, PatchMessage, SoundBankInfo } from "../../shared/protocol.js";
import type { SongSession } from "../session.js";
import type { EnginePlugin } from "../../shared/engine.js";
import type { BankPreset } from "../../shared/soundbank-info.js";
import { type LibraryCard, type LibraryStore, cardText, emptyCard, newCardId, parseKeyswitches, parseRange, parseResponse } from "../../shared/library-cards.js";
import { type FileFacts, tempoForSong } from "../../shared/clip-fit.js";
import { type NotesKind, type ReadNotesResult, type ReadTrack, isNotesKind } from "../../shared/heard.js";
import { appTools } from "./app-tools.js";
import type { AppControl } from "../../shared/ai-control.js";
import type { Strings } from "../../shared/i18n.js";
import { SkillError, type SkillSource, skillText, skillsFooter, skillsListText } from "./skills.js";
import type { ExportResult, ExportedStems, StemRequest, WavQuality } from "../../shared/export.js";
import { type SumCheck, checkSum, resolveStems, stemChoices } from "../../shared/stems.js";
import { DEFAULT_WINDOW, type WindowInfo, bankText, chainText, clipsText, effectText, instrumentsText, mixText, overviewText, paletteItem, spanText, userContextText } from "./texts.js";

export type ToolReply = { ok: true; text: string } | { ok: false; error: string };

/** A plugin's parameter as the engine reads it (F2.2 part C). */
export interface EffectParam {
  index: number;
  name: string;
  text: string;
  label: string;
  /** Normalised, 0–1. */
  value: number;
}

export interface AiDeskOptions {
  /** The open song (it changes when the user opens another one). */
  session: () => SongSession;
  banks?: () => SoundBankInfo[];
  /** The default bank's presets with their profiles, for the built-in palette. */
  builtInSounds?: () => BankPreset[];
  /** Instrument plugins the engine found on this computer (phase 2), for sound 'plugin / <name>'. */
  plugins?: () => EnginePlugin[];
  /** Built-in and user skills. */
  skills?: SkillSource;
  /** F2.2: what the engine measured in the last playback (the window asks it when playback stops). */
  /** The last playback's levels, and the strip each track had then (A2). */
  levels?: () => { levels: EngineLevels; at: number; strips?: Record<string, number>; buses?: Record<string, number> } | null;
  /** F2.3: what the engine heard in the last playback (analyze_mix). */
  analysis?: () => AnalysisContext | null;
  /** F2.4, second part: a reference of the user's library, by id (compare_reference). */
  reference?: (id: string) => { name: string; measure: ChannelAnalysis; missing: boolean } | null;
  /** The user's library cards (05/11/2026). */
  libraries?: () => LibraryStore;
  /** F2.2 part B: the engine's last load reading (for get_levels), null without engine. */
  load?: () => EngineLoad | null;
  /**
   * F2.2 part C: a plugin effect's parameters (null: the engine is not running or does not have it),
   * and setting one by its value text (what it reads after, and its normalised value). A text the
   * plugin has nothing like is not ok and changes nothing: `range` says what it can be.
   */
  effectParams?: (insertId: string) => Promise<EffectParam[] | null>;
  /** MA5: each multiband's reduction per band since the last ask, mean and most in dB (null without engine). */
  bandStats?: (insertIds: string[]) => Promise<Record<string, Array<{ mean: number; max: number }>> | null>;
  setEffectParam?: (insertId: string, index: number, text: string) => Promise<{ ok: boolean; text: string; value: number; range?: string } | null>;
  /**
   * F2.4: an instrument plugin's parameters (the track's), and the normalised value a plugin
   * parameter takes for a text, without setting it (automate). Null without the engine.
   */
  instrumentParams?: (trackId: string) => Promise<EffectParam[] | null>;
  paramValue?: (where: { insertId: string } | { trackId: string }, index: number, text: string) => Promise<number | null>;
  /**
   * F2.4: export_audio. Renders the song (or its loop) to files; the window builds what the engine
   * plays. Absent without the app's window.
   */
  /** F2.4, second part: renders the song or some bars offline and measures them (analyze_mix with render). */
  measureMix?: (bars?: { from: number; to: number }) => Promise<{ ok: true; seconds: number; ms: number } | { ok: false; error: string }>;
  exportAudio?: (choices: { range: "song" | "loop"; wav: WavQuality | null; mp3: boolean; title?: string | undefined; stems?: StemRequest | undefined; folder?: string | undefined }) => Promise<ExportResult>;
  /**
   * A5b: get_clip_notes. Whether a notes model is on this computer, reading a clip with it, and the
   * commands (with their undo step's label, in the app's language) that put what was read in the song.
   */
  clipNotes?: {
    model: (kind: NotesKind) => { ready: boolean; bytes: number };
    download?: (kind: NotesKind) => Promise<{ ok: boolean; error?: string; cancelled?: boolean }>;
    read: (kind: NotesKind, partId: string, file: string, offset: number, seconds: number) => Promise<ReadNotesResult>;
    commands: (song: Song, partId: string, offset: number, tracks: readonly ReadTrack[]) => { commands: CommandData[]; notes: number; label: string };
  };
  /** The rest of the app: playing, the view, files, references, songs and settings (app-tools.ts). */
  app?: () => AppControl | undefined;
  /** A text of the app in its language, for the history. */
  label?: (key: keyof Strings, params: Record<string, string | number>) => string;
  /** A4a, A4b: a file's own tempo and key, as the user or its name say, or heard in it (set_clip). */
  /** SA2: a sound for a sampler, into the audio folder with the note it is; and a file's waveform. */
  samplerSound?: (source: string | { file: string; name: string }) => Promise<AddedSound>;
  soundPeaks?: (file: string) => Promise<Uint8Array | null>;
  clipFacts?: (file: string, name: string) => Promise<FileFacts>;
  now?: () => number;
  /** 5 minutes (docs/mcp.md, 5.1). */
  autoCloseMs?: number;
  /** How long "reading the song" shows after a read. */
  readingMs?: number;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (handle: unknown) => void;
  onState?: (state: AiState) => void;
  /** Tu IA > Opiniones: how the user wants opinions given. */
  tone?: () => AiTone;
  /** Tu IA > Lo que escribe (H4): straight in (default) or as a proposal the user accepts. */
  apply?: () => AiApply;
  log?: (entry: Record<string, unknown>) => void;
}

/** A2 (03/11/2026): as in the window (song-actions.ts); before, 15, one per MIDI channel. */
const MAX_TRACKS = 500;
const PAGE_NOTES = 800;
const SNAPSHOTS_MAX = 12;
/** Calls after which the AI has seen everything that changed. */
const SEES_EVERYTHING = new Set(["get_changes_since", "get_song_overview"]);
const RECENT_MAX = 6;

interface NotePlace {
  start: number;
  duration: number;
  trackId: string;
}

interface Intervention {
  id: string;
  /** The AI client that opened it: only it writes in it. */
  owner: string;
  author: Authorship;
  description: string;
  base: number;
  openedAt: number;
  timer: unknown;
  added: number;
  changed: number;
  removed: number;
  other: string[];
  trackIds: Set<string>;
  /** Owners whose automation lanes it wrote (F2.4). */
  automated: Set<string>;
  start: number | null;
  end: number | null;
  closed: null | { how: "ai" | "user" | "timeout" | "song"; revision: number; proposal?: boolean };
  /** The first note id this intervention can create (ids only grow): to tell its own notes apart. */
  firstNote: number;
  /** Notes of earlier interventions this one changed or removed, by intervention (the corrections log, H4). */
  corrects: Map<string, number>;
}

interface Connection {
  id: string;
  client: string;
  name: string;
}

/** "claude-ai" → "Claude"; "local-agent-mode-Four Hands Studio" → "Claude"; anything else as it comes. */
export function displayName(client: string, title?: string): string {
  if (/^claude|^local-agent-mode/i.test(client)) return "Claude";
  return title?.trim() || client || "IA";
}

function fold(text: string): string {
  return text.normalize("NFD").replace(/\p{Diacritic}/gu, "").toLowerCase().trim();
}

function plural(n: number, one: string, many = `${one}s`): string {
  return `${n} ${n === 1 ? one : many}`;
}

function parseRevision(text: string | undefined): number | null {
  if (text === undefined) return null;
  const m = /^\s*r?(\d+)\s*$/i.exec(text);
  return m ? Number(m[1]) : NaN;
}

/** What one line of set_mix changes on a track or bus. */
interface MixChanges {
  volume?: number;
  pan?: number;
  mute?: boolean;
  solo?: boolean;
  /** A bus, or null: the Master. */
  to?: string | null;
  sends: Array<{ bus: string; level: number; pre?: boolean }>;
  noSends: string[];
}

export class AiDesk {
  private readonly connections = new Map<string, Connection>();
  private readonly interventions = new Map<string, Intervention>();
  /**
   * Which intervention wrote each note, for notes written in this session (H4, the corrections log:
   * "qué intervención corrige a cuál", to measure whether the skills reduce corrections).
   */
  private readonly noteOrigin = new Map<string, string>();
  /** Notes the user changed or deleted, with the revision of that change. */
  private readonly userTouched = new Map<string, number>();
  private window: WindowInfo = DEFAULT_WINDOW;
  private mark: AiMark | null = null;
  private reading: { name: string; timer: unknown } | null = null;
  private measuring: string | null = null;
  private markSeq = 0;
  private readonly now: () => number;
  private readonly setTimer: (fn: () => void, ms: number) => unknown;
  private readonly clearTimer: (handle: unknown) => void;
  private unsubscribe: () => void = () => {};

  constructor(private readonly options: AiDeskOptions) {
    this.now = options.now ?? Date.now;
    this.setTimer = options.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
    this.clearTimer = options.clearTimer ?? ((h) => clearTimeout(h as ReturnType<typeof setTimeout>));
    this.watch();
  }

  private get session(): SongSession {
    return this.options.session();
  }

  private get song(): Song {
    return this.session.song;
  }

  /** Follows the song's changes to protect what the user edits (docs/mcp.md, 5.2). */
  private watch(): void {
    this.unsubscribe();
    this.unsubscribe = this.session.onPatch((m) => this.onPatch(m));
  }

  private onPatch(m: PatchMessage): void {
    if (!m.history.some((h) => h.actor.by === "user")) return;
    for (const op of m.patch.ops) if (op.path[0] === "notes" && op.path[1]) this.userTouched.set(op.path[1], m.patch.revision);
  }

  /** A different song was opened: everything about the previous one is forgotten. */
  songChanged(): void {
    for (const iv of this.interventions.values()) if (!iv.closed) this.close(iv, "song");
    this.seen.clear();
    this.snapshots.clear();
    this.recent = [];
    this.interventions.clear();
    this.noteOrigin.clear();
    this.userTouched.clear();
    this.mark = null;
    this.watch();
    this.emit();
  }

  setWindow(info: WindowInfo): void {
    this.window = info;
  }

  // -------------------------------------------------------------------------
  // Connections

  connect(id: string, client: string, title?: string): void {
    this.connections.set(id, { id, client: client || "unknown", name: displayName(client, title) });
    this.options.log?.({ type: "ai_connected", connection: id, client });
    this.emit();
  }

  disconnect(id: string): void {
    const c = this.connections.get(id);
    this.connections.delete(id);
    if (c) this.options.log?.({ type: "ai_disconnected", connection: id, client: c.client });
    this.emit();
  }

  state(): AiState {
    const clients = new Map<string, AiClientInfo>();
    for (const c of this.connections.values()) clients.set(c.client, { client: c.client, name: c.name });
    const writing: AiWriting[] = [];
    for (const iv of this.interventions.values()) {
      if (iv.closed) continue;
      writing.push({
        id: iv.id,
        name: this.nameOf(iv.owner),
        description: iv.description,
        notes: iv.added + iv.changed + iv.removed,
        trackIds: [...iv.trackIds],
        start: iv.start,
        end: iv.end,
      });
    }
    return { clients: [...clients.values()], reading: this.reading?.name ?? null, measuring: this.measuring, writing, mark: this.mark, skillsUsed: [...this.skillsUsed], recent: [...this.recent] };
  }

  private nameOf(client: string): string {
    for (const c of this.connections.values()) if (c.client === client) return c.name;
    return displayName(client);
  }

  private emit(): void {
    this.options.onState?.(this.state());
  }

  /** The user went to the mark (or dismissed it). */
  markSeen(id: string): void {
    if (this.mark?.id === id) {
      this.mark = null;
      this.emit();
    }
  }

  // -------------------------------------------------------------------------
  // Calls

  /**
   * F2.2 part C: tools that wait for the engine (a plugin effect's parameters). The others answer at
   * once through `call`.
   */
  async callAsync(connectionId: string, tool: string, rawArgs: unknown): Promise<ToolReply> {
    const asyncHandler = this.asyncHandlers[tool] ?? this.appHandlers[tool];
    if (!asyncHandler) return this.call(connectionId, tool, rawArgs);
    const args = (rawArgs && typeof rawArgs === "object" ? rawArgs : {}) as Record<string, unknown>;
    const started = this.now();
    let text: string;
    try {
      text = await asyncHandler(this.connections.get(connectionId) ?? { id: connectionId, client: "unknown", name: "IA" }, args);
    } catch (error) {
      return this.call(connectionId, tool, rawArgs, error, undefined, started);
    }
    return this.call(connectionId, tool, rawArgs, undefined, text, started);
  }

  call(connectionId: string, tool: string, rawArgs: unknown, failed?: unknown, answered?: string, started = this.now()): ToolReply {
    const conn = this.connections.get(connectionId) ?? { id: connectionId, client: "unknown", name: "IA" };
    const args = (rawArgs && typeof rawArgs === "object" ? rawArgs : {}) as Record<string, unknown>;
    const handler = answered !== undefined || failed !== undefined ? () => {
      if (failed !== undefined) throw failed;
      return answered!;
    } : this.handlers[tool];
    let reply: ToolReply;
    if (!handler) reply = { ok: false, error: `Four Hands does not know the tool '${tool}'. Update the connection with Claude from Four Hands.` };
    else {
      try {
        reply = { ok: true, text: handler(conn, args) };
      } catch (error) {
        if (error instanceof MusicError || error instanceof CommandError) {
          const message = error.message.replace(/\.?$/, ".");
          reply = { ok: false, error: /Nothing was (written|changed)/.test(message) || READ_TOOLS.has(tool) ? message : `${message} Nothing was written.` };
        } else {
          this.options.log?.({ type: "ai_tool_crashed", tool, error: String((error as Error)?.stack ?? error) });
          reply = { ok: false, error: `Four Hands could not do that (${(error as Error)?.message ?? error}). Nothing was written.` };
        }
      }
    }
    this.options.log?.({
      type: "ai_call",
      client: conn.client,
      tool,
      ok: reply.ok,
      ms: this.now() - started,
      chars: reply.ok ? reply.text.length : 0,
      ...(reply.ok ? {} : { error: reply.error }),
    });
    // "Reading the song": not for pointing, nor for loading skills, which don't read the song.
    if (READ_TOOLS.has(tool) && !NOT_READING_THE_SONG.has(tool)) this.showReading(conn.name);
    this.remember(conn.client, tool);
    return reply;
  }

  /**
   * The song as this AI client last saw it, for get_changes_since and the "changed since your last
   * call" line of get_user_context. It moves on when the AI reads the whole picture
   * (get_changes_since, get_song_overview), and when it writes with nothing unseen in between;
   * reading a few bars or the user context does not count as having seen the user's changes.
   */
  private remember(client: string, tool: string): void {
    const song = this.song;
    const seen = this.seen.get(client);
    if (seen?.revision === song.revision) return;
    if (seen && !SEES_EVERYTHING.has(tool)) {
      if (READ_TOOLS.has(tool)) return;
      const unseen = this.historySince(seen.revision).some((h) => !(h.actor.by === "ai" && h.actor.client === client));
      if (unseen) return;
    }
    const copy = this.snapshots.get(song.revision) ?? structuredClone(song);
    this.seen.set(client, copy);
    this.snapshots.set(song.revision, copy);
    while (this.snapshots.size > SNAPSHOTS_MAX) this.snapshots.delete(this.snapshots.keys().next().value!);
  }

  /** get_user_context: has anyone else changed the song since this client's last call? */
  private changedLine(client: string): string | null {
    const seen = this.seen.get(client);
    if (!seen) return null;
    const others = this.historySince(seen.revision).filter((h) => !(h.actor.by === "ai" && h.actor.client === client));
    if (!others.length) return "Since your last call: nothing changed.";
    const labels = others.slice(-3).map((h) => (h.kind === "edit" ? h.label : `${h.kind === "undo" ? "undid" : "redid"}: ${h.label}`));
    const by = others.every((h) => h.actor.by === "user") ? "the user" : "the user or another AI";
    return `Since your last call (r${seen.revision}): ${others.length} change${others.length === 1 ? "" : "s"} by ${by} (${labels.join("; ")}${others.length > 3 ? "; …" : ""}). Call get_changes_since before writing.`;
  }

  /** read_notes: the expression and modulation curves of the tracks shown, inside the range. */
  private curvesFor(song: Song, start: number, end: number, trackIds: readonly string[] | undefined): string {
    const out: string[] = [];
    for (const id of trackIds ?? song.trackOrder) {
      const t = song.tracks[id];
      for (const kind of CURVE_KINDS) {
        const text = curveText(song, t?.curves?.[kind] ?? [], start, end);
        if (text) out.push(`${t!.name} (${id}) ${kind === "expression" ? "expression CC11" : "modulation CC1"}: ${text}`);
      }
    }
    return out.length ? `\nCurves (each value holds until the next):\n${out.join("\n")}` : "";
  }

  /** History entries after a revision, oldest first. */
  private historySince(revision: number) {
    return this.session.document.history.filter((h) => h.revision > revision);
  }

  private showReading(name: string): void {
    if (this.reading) this.clearTimer(this.reading.timer);
    this.reading = { name, timer: this.setTimer(() => ((this.reading = null), this.emit()), this.options.readingMs ?? 3000) };
    this.emit();
  }

  // -------------------------------------------------------------------------
  // Helpers shared by the tools

  /** The song as each AI client last saw it, and recent copies by revision (get_changes_since). */
  private readonly seen = new Map<string, Song>();
  private readonly snapshots = new Map<number, Song>();
  /** Interventions finished on this song, newest first (the activity panel lists them). */
  private recent: AiRecent[] = [];

  /** Skills loaded since the app opened (shown in the skills panel). */
  private readonly skillsUsed = new Set<string>();

  private skillList() {
    try {
      return this.options.skills?.list() ?? [];
    } catch (error) {
      this.options.log?.({ type: "skills_unreadable", error: String(error) });
      return [];
    }
  }

  private str(args: Record<string, unknown>, key: string, required = true): string | undefined {
    const v = args[key];
    if (v === undefined || v === null || v === "") {
      if (required) throw new MusicError(`Missing '${key}'`);
      return undefined;
    }
    if (typeof v !== "string") throw new MusicError(`'${key}' must be text`);
    return v;
  }

  private num(args: Record<string, unknown>, key: string): number | undefined {
    const v = args[key];
    if (v === undefined || v === null) return undefined;
    if (typeof v !== "number" || !Number.isFinite(v)) throw new MusicError(`'${key}' must be a number`);
    return v;
  }

  private strings(args: Record<string, unknown>, key: string): string[] | undefined {
    const v = args[key];
    if (v === undefined || v === null) return undefined;
    if (typeof v === "string") return v.split(/[\s,]+/).filter(Boolean);
    if (!Array.isArray(v) || v.some((x) => typeof x !== "string")) throw new MusicError(`'${key}' must be a list of texts`);
    return v as string[];
  }

  /** A track by id ("t3") or by name ("Violines", "violines", "Viol"). */
  private track(text: string): string {
    const song = this.song;
    if (song.tracks[text.trim()]) return text.trim();
    const key = fold(text);
    const tracks = orderedTracks(song);
    const exact = tracks.filter((t) => fold(t.name) === key);
    const found = exact.length ? exact : tracks.filter((t) => fold(t.name).startsWith(key) && key.length > 0);
    if (found.length === 1) return found[0]!.id;
    const list = tracks.map((t) => `${t.id} ${t.name}`).join(", ");
    if (found.length > 1) throw new MusicError(`'${text}' could be several tracks (${found.map((t) => `${t.id} ${t.name}`).join(", ")}): use the id`);
    throw new MusicError(`There is no track '${text}'. ${list ? `Tracks: ${list}` : "The song has no tracks: create one with add_track"}`);
  }

  /** An audio clip by id ("p3") or by name. */
  private clip(text: string): { id: string; name: string; audio: NonNullable<Part["audio"]> } {
    const clips = Object.values(this.song.parts ?? {}).flatMap((p) => (p.audio ? [{ id: p.id, name: p.name, audio: p.audio }] : []));
    const byId = clips.find((c) => c.id === text.trim());
    if (byId) return byId;
    const found = clips.filter((c) => fold(c.name) === fold(text));
    if (found.length === 1) return found[0]!;
    if (found.length > 1) throw new MusicError(`'${text}' could be several clips (${found.map((c) => c.id).join(", ")}): use the id`);
    if (this.song.parts?.[text.trim()]) throw new MusicError(`${text.trim()} is not an audio clip: its notes are already notes, read them with read_notes`);
    throw new MusicError(`There is no audio clip '${text}'. ${clips.length ? `Clips: ${clips.map((c) => `${c.id} ${c.name}`).join(", ")}` : "The song has no audio clips"}`);
  }

  private tracks(args: Record<string, unknown>, key = "tracks"): string[] | undefined {
    const list = this.strings(args, key);
    return list && list.length ? list.map((t) => this.track(t)) : undefined;
  }

  /** Notes chosen by note_ids, or by range (and tracks). */
  /** A phrase or an audio clip, by id or by a name only it has. */
  private part(text: string): Part {
    const all = Object.values(this.song.parts ?? {});
    const byId = all.find((p) => p.id === text.trim());
    if (byId) return { ...byId };
    const found = all.filter((p) => fold(p.name) === fold(text));
    if (found.length === 1) return { ...found[0]! };
    if (found.length > 1) throw new MusicError(`'${text}' could be several parts (${found.map((p) => `${p.id} ${spanText(this.song, p.start, p.end)}`).join(", ")}): use the id`);
    throw new MusicError(`There is no part '${text}'. get_song_overview lists each track's`);
  }

  private partList(args: Record<string, unknown>): Part[] {
    const names = args.parts;
    if (!Array.isArray(names) || !names.length || !names.every((x) => typeof x === "string")) throw new MusicError("'parts' is a list of part ids or names");
    const parts = names.map((n: string) => this.part(n));
    return parts.filter((p, i) => parts.findIndex((q) => q.id === p.id) === i);
  }

  /**
   * What parts would cover where they land. An AI does not cover music without saying so: refused,
   * unless it asked to replace; and even then, never what the user changed after it read the song.
   */
  private checkLanding(song: Song, ids: readonly string[], ticks: number, tracks: number, copy: boolean, replace: boolean, iv: Intervention, args: Record<string, unknown>): void {
    const moving = new Set(copy ? [] : ids);
    const under = new Map<string, Part>();
    const notes: string[] = [];
    for (const id of ids) {
      const p = song.parts![id]!;
      const track = song.trackOrder[song.trackOrder.indexOf(p.trackId) + tracks];
      if (track === undefined) throw new MusicError("They do not all fit there: there are not enough tracks below or above");
      const [from, to] = [p.start + ticks, p.end + ticks];
      if (from < 0) throw new MusicError(`${p.id} would start before the beginning of the song`);
      for (const q of Object.values(song.parts!)) {
        if (q.trackId !== track || moving.has(q.id) || q.end <= from || q.start >= to) continue;
        under.set(q.id, q);
        for (const n of partNotes(song, q)) if (n.start >= from && n.start < to) notes.push(n.id);
      }
    }
    if (!under.size) return;
    if (!replace) throw new MusicError(`There is already something there: ${[...under.values()].map((q) => `${q.id} «${q.name}» in ${song.tracks[q.trackId]!.name}, ${spanText(song, q.start, q.end)}`).join("; ")}. Choose another place, or pass replace true if the user wants it covered. Nothing was changed`);
    this.guard(iv, notes.filter((n) => this.song.notes[n]), args);
  }

  /** Where every note is, apart from the song (which changes in place). */
  private notesNow(): Record<string, NotePlace> {
    return Object.fromEntries(Object.values(this.song.notes).map((n) => [n.id, { start: n.start, duration: n.duration, trackId: n.trackId }]));
  }

  /** What an intervention did with parts: the notes that came, went or moved, and where. */
  private partsWritten(iv: Intervention, before: Record<string, NotePlace>, ids: readonly string[], what: string): void {
    const now = this.song.notes;
    const added = Object.keys(now).filter((id) => !before[id]);
    const removed = Object.keys(before).filter((id) => !now[id]);
    const changed = Object.keys(now).filter((id) => before[id] && (before[id]!.start !== now[id]!.start || before[id]!.trackId !== now[id]!.trackId));
    for (const id of ids) {
      const p = this.song.parts?.[id];
      if (p) this.span(iv, p.start, p.end, p.trackId);
    }
    iv.other.push(what);
    const old = new Map(removed.map((id) => [id, { start: before[id]!.start, end: before[id]!.start + before[id]!.duration, trackId: before[id]!.trackId }]));
    this.touched(iv, [...added, ...removed, ...changed], { added: added.length, removed: removed.length, changed: changed.length }, old);
  }

  /** The parts as they are now, for the answer. */
  private partsNow(ids: readonly string[]): string {
    const list = ids.map((id) => this.song.parts?.[id]).filter((p): p is Part => !!p);
    return list.slice(0, 24).map((p) => `${p.id} «${p.name}» in ${this.song.tracks[p.trackId]!.name}, ${positionText(this.song.meter, p.start)}–${positionText(this.song.meter, p.end)}`).join("; ") + (list.length > 24 ? ` and ${list.length - 24} more` : "");
  }

  private targets(args: Record<string, unknown>): string[] {
    const ids = this.strings(args, "note_ids");
    if (ids && ids.length) {
      for (const id of ids) if (!this.song.notes[id] && !this.userTouched.has(id)) throw new MusicError(`There is no note ${id}. Read the notes again with read_notes`);
      return [...new Set(ids)];
    }
    const rangeText = this.str(args, "range", false);
    if (!rangeText) throw new MusicError("Say which notes: note_ids, or range (and tracks)");
    const range = resolveRange(this.song, rangeText);
    const trackIds = this.tracks(args);
    const found = notesInRange(this.song, range, trackIds);
    if (found.length === 0) {
      const on = trackIds ? ` in ${trackIds.map((t) => this.song.tracks[t]!.name).join(", ")}` : "";
      throw new MusicError(`There are no notes in ${range.label}${on}`);
    }
    return found;
  }

  /** Refuses notes the user changed after the revision the AI read (docs/mcp.md, 5.2). */
  private guard(iv: Intervention, ids: readonly string[], args: Record<string, unknown>): void {
    const given = parseRevision(this.str(args, "base_revision", false));
    if (Number.isNaN(given)) throw new MusicError("base_revision is a revision like 'r1532'");
    const base = Math.max(iv.base, given ?? iv.base);
    const song = this.song;
    for (const id of ids) {
      const touched = this.userTouched.get(id);
      const note = song.notes[id];
      if (!note) {
        if (touched !== undefined && touched > base) throw new MusicError(`The user deleted ${id} after r${base}. Read the notes again with read_notes`);
        throw new MusicError(`There is no note ${id}. Read the notes again with read_notes`);
      }
      if (touched !== undefined && touched > base) {
        throw new MusicError(`${id} has changed since r${base} (the user made it: ${formatNote(song, note)}). Read it again with read_notes; then pass base_revision`);
      }
    }
  }

  private intervention(conn: Connection, args: Record<string, unknown>): Intervention {
    const id = this.str(args, "intervention_id")!.trim();
    const iv = this.interventions.get(id);
    if (!iv) {
      const mine = this.openOf(conn.client);
      throw new MusicError(`There is no intervention ${id}.${mine ? ` Your open intervention is ${mine.id}.` : " Start one with begin_intervention."}`);
    }
    if (iv.owner !== conn.client) throw new MusicError(`Intervention ${id} belongs to another AI. Start your own with begin_intervention`);
    if (iv.closed) {
      const why =
        iv.closed.how === "user"
          ? "The user closed it"
          : iv.closed.how === "timeout"
            ? "It closed by itself after 5 minutes without calls"
            : iv.closed.how === "song"
              ? "The user opened another song"
              : "You closed it";
      throw new MusicError(`Intervention ${id} is closed. ${why}; what you wrote is already in the song. Start another with begin_intervention`);
    }
    this.clearTimer(iv.timer);
    iv.timer = this.setTimer(() => this.close(iv, "timeout"), this.options.autoCloseMs ?? 5 * 60_000);
    return iv;
  }

  private openOf(client: string): Intervention | undefined {
    for (const iv of this.interventions.values()) if (iv.owner === client && !iv.closed) return iv;
    return undefined;
  }

  /** Runs a write as part of the intervention: live, and joined to its undo step. */
  private write<T>(iv: Intervention, fn: (tx: Transaction) => T): T {
    const doc = this.session.document;
    return doc.transact({ actor: iv.author, label: iv.description, group: iv.id }, fn);
  }

  /** Records what a write touched, for the window ("Claude escribe en Chelos, c. 17–20") and end_intervention. */
  private touched(iv: Intervention, noteIds: readonly string[], counts: { added?: number; changed?: number; removed?: number }, before?: Map<string, { start: number; end: number; trackId: string }>): void {
    iv.added += counts.added ?? 0;
    iv.changed += counts.changed ?? 0;
    iv.removed += counts.removed ?? 0;
    const song = this.song;
    for (const id of noteIds) {
      // Corrections log: a note another intervention wrote, changed or removed by this one.
      const origin = this.noteOrigin.get(id);
      if (origin && origin !== iv.id) iv.corrects.set(origin, (iv.corrects.get(origin) ?? 0) + 1);
      else if (!origin && song.notes[id] && Number(id.slice(1)) >= iv.firstNote) this.noteOrigin.set(id, iv.id);
      const n = song.notes[id] ?? before?.get(id);
      if (!n) continue;
      const start = n.start;
      const end = "duration" in n ? n.start + n.duration : n.end;
      iv.trackIds.add(n.trackId);
      iv.start = iv.start === null ? start : Math.min(iv.start, start);
      iv.end = iv.end === null ? end : Math.max(iv.end, end);
    }
    this.emit();
  }

  private span(iv: Intervention, start: number, end: number, trackId?: string): void {
    if (trackId) iv.trackIds.add(trackId);
    iv.start = iv.start === null ? start : Math.min(iv.start, start);
    iv.end = iv.end === null ? end : Math.max(iv.end, end);
  }

  private close(iv: Intervention, how: NonNullable<Intervention["closed"]>["how"]): void {
    if (iv.closed) return;
    this.clearTimer(iv.timer);
    if (how !== "song") this.session.document.closeGroup(iv.id);
    // Proposal mode: what it wrote leaves the song and waits for the user (if it can: see liftLastStep).
    const proposal = how !== "song" && this.options.apply?.() === "proposal" && this.session.document.liftLastStep(iv.id) !== null;
    iv.closed = proposal ? { how, revision: this.song.revision, proposal: true } : { how, revision: this.song.revision };
    if (how !== "song" && iv.added + iv.changed + iv.removed + iv.other.length > 0) {
      this.recent = [
        {
          id: iv.id,
          name: this.nameOf(iv.owner),
          description: iv.description,
          added: iv.added,
          changed: iv.changed,
          removed: iv.removed,
          trackIds: [...iv.trackIds],
          ...(iv.automated.size ? { automated: [...iv.automated] } : {}),
          start: iv.start,
          end: iv.end,
          at: this.now(),
        },
        ...this.recent,
      ].slice(0, RECENT_MAX);
    }
    const corrects = [...iv.corrects.entries()].map(([id, notes]) => ({ id, notes }));
    this.options.log?.({ type: "ai_intervention_closed", id: iv.id, how, added: iv.added, changed: iv.changed, removed: iv.removed, ...(corrects.length ? { corrects } : {}), ...(proposal ? { proposal: true } : {}) });
    this.emit();
  }

  /** The user pressed "Cerrar intervención". */
  closeByUser(id: string): void {
    const iv = this.interventions.get(id);
    if (iv) this.close(iv, "user");
  }

  private summary(iv: Intervention): string {
    const parts: string[] = [];
    if (iv.added) parts.push(`${plural(iv.added, "note")} added`);
    if (iv.changed) parts.push(`${plural(iv.changed, "note")} changed`);
    if (iv.removed) parts.push(`${plural(iv.removed, "note")} removed`);
    parts.push(...iv.other);
    if (parts.length === 0) return "no changes";
    const where = iv.start !== null && iv.end !== null ? ` (${spanText(this.song, iv.start, iv.end)}${iv.trackIds.size ? `, ${[...iv.trackIds].map((t) => this.song.tracks[t]?.name ?? t).join(", ")}` : ""})` : "";
    return parts.join(", ") + where;
  }

  /** An annotation the AI may rewrite or remove: one written by an AI. The user's notes in words are theirs. */
  private ownAnnotation(id: string) {
    const a = this.song.annotations[id];
    if (!a) throw new MusicError(`There is no annotation ${id}. get_song_overview lists them`);
    if (a.author.by === "user") throw new MusicError(`Annotation ${id} is the user's: ask them before changing it`);
    return a;
  }

  private rev(): string {
    return `r${this.song.revision}`;
  }

  /**
   * The range a track's notes should stay in: the usual range of a built-in instrument, or the keys a
   * bank's sound has samples for (outside them it is silent).
   */
  /** The library card of a plugin track, from the user's catalog (05/11/2026). */
  private cardOf(trackId: string): LibraryCard | undefined {
    const track = this.song.tracks[trackId];
    if (!track?.library || track.output !== "plugin") return undefined;
    return this.options.libraries?.().card(track.library.id);
  }

  private rangeOfTrack(trackId: string): { range: readonly [number, number]; what: string; skip?: ReadonlySet<number> } | undefined {
    const track = this.song.tracks[trackId];
    if (!track) return undefined;
    if (isSliced(track)) {
      const { low, high } = slicesKeyboard(track.sampler).range;
      return { range: [low, high], what: "the keys of its slices (they will not sound)" };
    }
    if (isSampler(track)) return undefined;
    if (isTransitions(track)) return { range: [TRANSITION_KEYS[0]!.pitch, TRANSITION_KEYS.at(-1)!.pitch], what: "the keys of the transitions (they will not sound)" };
    const card = this.cardOf(trackId);
    if (card?.range)
      return { range: [card.range.low, card.range.high], what: `the range of its library card '${card.name}' (they will not sound)`, skip: new Set(card.keyswitches.map((k) => k.pitch)) };
    if (track.sound) {
      const { bank, program, bankMSB, name } = track.sound;
      const preset = this.options.banks?.().find((b) => b.id === bank)?.presets.find((p) => p.program === program && p.bankMSB === bankMSB);
      return preset?.profile ? { range: [preset.profile.low, preset.profile.high], what: `the keys "${name}" has samples for` } : undefined;
    }
    const item = paletteItem(track.program);
    return item?.range ? { range: item.range, what: `the usual range of ${item.en}` } : undefined;
  }

  /** "2 notes are outside the usual range of Cellos (C2–A5): n12 n13." */
  private rangeWarning(trackId: string, ids: readonly string[]): string {
    const known = this.rangeOfTrack(trackId);
    if (!known) return "";
    const [low, high] = known.range;
    const out = ids.filter((id) => {
      const p = this.song.notes[id]?.pitch;
      return p !== undefined && !known.skip?.has(p) && (p < low || p > high);
    });
    if (out.length === 0) return "";
    const range = `${formatPitch(low)}–${formatPitch(high)}`;
    return `\nNote: ${plural(out.length, "note is", "notes are")} outside ${known.what} (${range}): ${out.join(" ")}.`;
  }

  // -------------------------------------------------------------------------
  // The tools

  private readonly handlers: Record<string, (conn: Connection, args: Record<string, unknown>) => string> = {
    get_song_overview: () => {
      const text = overviewText(this.song, {
        open: [...this.interventions.values()].filter((iv) => !iv.closed).map((iv) => ({ id: iv.id, who: this.nameOf(iv.owner), description: iv.description })),
        card: (track) => this.cardOf(track.id),
      });
      const footer = skillsFooter(this.skillList());
      return footer ? `${text}\n${footer}` : text;
    },

    get_user_context: (conn) => {
      const mine = this.openOf(conn.client);
      const others = [...new Set([...this.connections.values()].filter((c) => c.client !== conn.client).map((c) => `${c.name} (${c.client})`))];
      return userContextText(this.song, this.window, {
        mine: mine ? { id: mine.id, description: mine.description } : null,
        others,
        tone: this.options.tone?.() ?? "direct",
        apply: this.options.apply?.() ?? "direct",
        proposals: this.session.document.proposals.map((p) => ({ id: p.id, label: p.label, stale: p.stale })),
        changed: this.changedLine(conn.client),
      });
    },

    read_notes: (_conn, args) => {
      const song = this.song;
      const range = resolveRange(song, this.str(args, "range")!);
      const trackIds = this.tracks(args);
      const ids = notesInRange(song, range, trackIds);
      const order = new Map(song.trackOrder.map((t, i) => [t, i]));
      ids.sort((a, b) => {
        const na = song.notes[a]!;
        const nb = song.notes[b]!;
        return (order.get(na.trackId) ?? 0) - (order.get(nb.trackId) ?? 0) || na.start - nb.start;
      });
      const pages = Math.max(1, Math.ceil(ids.length / PAGE_NOTES));
      const page = Math.round(this.num(args, "page") ?? 1);
      if (page < 1 || page > pages) throw new MusicError(`There ${pages === 1 ? "is 1 page" : `are ${pages} pages`} for ${range.label}`);
      const slice = ids.slice((page - 1) * PAGE_NOTES, page * PAGE_NOTES);
      const noteIds = new Set(slice);
      const shownTracks = page === 1 ? trackIds : [...new Set(slice.map((id) => song.notes[id]!.trackId))];
      const options: Parameters<typeof formatNotes>[1] = { fromBar: range.fromBar, toBar: range.toBar, noteIds };
      if (shownTracks) options.trackIds = shownTracks;
      const body = formatNotes(song, options);
      const footer =
        pages > 1
          ? `\nPage ${page} of ${pages} (${slice.length} of ${ids.length} notes in ${range.label}).${page < pages ? ` Next: read_notes with page ${page + 1}.` : ""}`
          : `\n${plural(ids.length, "note")} in ${range.label}.`;
      return body + (page === 1 ? this.curvesFor(song, range.start, range.end, trackIds) : "") + footer;
    },

    get_changes_since: (conn, args) => {
      const wanted = this.str(args, "since", false);
      const song = this.song;
      let before: Song | undefined;
      let since: string;
      if (wanted) {
        const m = /^r?(\d+)$/i.exec(wanted.trim());
        if (!m) throw new MusicError(`'${wanted}' is not a revision: write it like r120`);
        const rev = Number(m[1]);
        if (rev > song.revision) throw new MusicError(`The song is at r${song.revision}; r${rev} does not exist yet`);
        before = this.snapshots.get(rev);
        since = `since r${rev}`;
        if (!before) {
          const history = this.historySince(rev);
          const lines = [`Four Hands · changes since r${rev} → r${song.revision}`, `No copy of r${rev} is kept (only the versions an AI saw recently), so here is the history; read the bars it names with read_notes.`];
          for (const h of history.slice(-30)) lines.push(`  ${historyLine(h, displayName)}`);
          if (!history.length) lines.push("  Nothing changed.");
          return lines.join("\n");
        }
      } else {
        before = this.seen.get(conn.client);
        since = "since your last call";
        if (!before) return "This is your first call on this song: there is nothing to compare with. Read it with get_song_overview.";
      }
      return changesText(before, song, { since, history: this.historySince(before.revision), aiName: displayName });
    },

    get_history: (_conn, args) => {
      const limit = Math.max(1, Math.min(200, Math.round(this.num(args, "limit") ?? 30)));
      const history = this.session.document.history;
      const lines = [`Four Hands · r${this.song.revision} · history, newest first (${Math.min(limit, history.length)} of ${history.length})`];
      for (const h of history.slice(-limit).reverse()) lines.push(historyLine(h, displayName));
      if (!history.length) lines.push("Nothing yet.");
      return lines.join("\n");
    },

    summarize: (_conn, args) => {
      const song = this.song;
      const range = resolveRange(song, this.str(args, "range", false) ?? "all");
      const trackIds = this.tracks(args);
      const options: Parameters<typeof summaryText>[1] = { fromBar: range.fromBar, toBar: range.toBar };
      if (trackIds) options.trackIds = trackIds;
      return summaryText(song, options);
    },

    analyze: (_conn, args) => {
      const song = this.song;
      const range = resolveRange(song, this.str(args, "range", false) ?? "all");
      const trackIds = this.tracks(args);
      const options: Parameters<typeof analysisText>[1] = {
        start: range.start,
        end: range.end,
        label: range.label,
        // Usual range of the built-in instrument, or the keys a bank's sound has samples for.
        rangeOf: (trackId) => this.rangeOfTrack(trackId)?.range,
      };
      if (trackIds) options.trackIds = trackIds;
      return analysisText(song, options);
    },

    list_instruments: (_conn, args) => {
      const banks = this.options.banks?.() ?? [];
      const wanted = this.str(args, "bank", false);
      if (!wanted) return instrumentsText(banks, this.options.builtInSounds?.() ?? [], this.pluginList(), (this.options.plugins?.() ?? []).filter((p) => !p.instrument));
      return bankText(this.bank(wanted, banks));
    },

    get_levels: () => {
      const last = this.options.levels?.() ?? null;
      const song = this.options.session().snapshot().song;
      const tracks = song.trackOrder.map((id) => song.tracks[id]!).filter(Boolean);
      return levelsText(last?.levels ?? null, tracks.map((t) => ({ name: t.name, channel: t.channel, strip: last?.strips?.[t.id] })), last?.at ?? null, {
        masterVolume: song.masterVolume ?? 1,
        load: this.options.load?.() ?? null,
        buses: busList(song).flatMap((b) => (last?.buses?.[b.id] === undefined ? [] : [{ name: b.name, index: last.buses[b.id]! }])),
      });
    },

    // F2.3, the AI's ear (04/11/2026); with `render`, asynchronous (asyncHandlers).
    analyze_mix: (_conn, args) => this.mixReportFor(args),
    // F2.4, second part: the mix against the user's reference.
    compare_reference: (_conn, args) => {
      const song = this.options.session().snapshot().song;
      const refs = song.references;
      if (!refs?.list.length) throw new MusicError("This song has no reference track. The user adds one in the console's Reference strip (beside the Master) or by dropping a WAV, MP3 or FLAC on the window");
      const asked = this.str(args, "reference", false);
      const entry = asked ? refs.list.find((r) => fold(r.name) === fold(asked)) : refs.list.find((r) => r.id === refs.active);
      if (!entry) throw new MusicError(`No reference called '${asked}' in this song. Its references: ${refs.list.map((r) => r.name).join(", ")}`);
      const reference = this.options.reference?.(entry.id);
      if (!reference) throw new MusicError(`The reference «${entry.name}» is not in this computer's library of references: ask the user to add its file again`);
      return referenceReport(song, this.options.analysis?.() ?? null, reference);
    },

    list_skills: () => skillsListText(this.skillList()),

    load_skill: (_conn, args) => {
      const name = this.str(args, "name")!;
      const file = this.str(args, "file", false);
      if (!this.options.skills) throw new MusicError("This copy of Four Hands has no skills");
      try {
        const { skill, text } = this.options.skills.load(name, file);
        if (!this.skillsUsed.has(skill.name)) {
          this.skillsUsed.add(skill.name);
          this.emit();
        }
        return skillText(skill, text, file);
      } catch (error) {
        if (error instanceof SkillError) throw new MusicError(error.message);
        throw error;
      }
    },

    point_to: (conn, args) => {
      const song = this.song;
      const reason = this.str(args, "reason")!.trim();
      if (!reason) throw new MusicError("point_to needs a short reason for the user");
      const range = resolveRange(song, this.str(args, "range")!);
      const trackIds = this.tracks(args) ?? [];
      const noteIds = this.strings(args, "note_ids") ?? [];
      for (const id of noteIds) if (!song.notes[id]) throw new MusicError(`There is no note ${id}`);
      this.mark = { id: `m${++this.markSeq}`, name: conn.name, start: range.start, end: range.end, trackIds, noteIds, reason, at: this.now() };
      this.emit();
      const on = trackIds.length ? ` (${trackIds.map((t) => song.tracks[t]!.name).join(", ")})` : "";
      return `Pointed to ${range.label}${on}. The user sees a mark with your reason and a button to go there; their view did not move.`;
    },

    begin_intervention: (conn, args) => {
      const description = this.str(args, "description")!.trim();
      if (!description) throw new MusicError("begin_intervention needs a short description for the user");
      const open = this.openOf(conn.client);
      if (open) throw new MusicError(`Your intervention ${open.id} ("${open.description}") is still open. Keep writing in it, or close it with end_intervention`);
      const song = this.song;
      const base = parseRevision(this.str(args, "base_revision", false) ?? undefined);
      if (base === null || Number.isNaN(base)) throw new MusicError(`base_revision is the revision you read, like 'r${song.revision}'`);
      if (base > song.revision) throw new MusicError(`r${base} does not exist yet: the song is at r${song.revision}`);
      const id = `i${song.counters.i++}`;
      const iv: Intervention = {
        id,
        owner: conn.client,
        author: ai(conn.client),
        description,
        base,
        openedAt: this.now(),
        timer: null,
        added: 0,
        changed: 0,
        removed: 0,
        other: [],
        trackIds: new Set(),
        automated: new Set(),
        start: null,
        end: null,
        closed: null,
        firstNote: song.counters.n,
        corrects: new Map(),
      };
      iv.timer = this.setTimer(() => this.close(iv, "timeout"), this.options.autoCloseMs ?? 5 * 60_000);
      this.interventions.set(id, iv);
      this.options.log?.({ type: "ai_intervention_opened", id, client: conn.client, description, base });
      this.emit();
      const stale = base < song.revision ? ` The song is now at r${song.revision}: notes the user changed after r${base} are protected.` : "";
      return (
        `Intervention ${id} open: "${description}" (base r${base}).${stale}\n` +
        "Your changes go straight into the song as you write them; the user sees them live and can undo the whole intervention in one step.\n" +
        "Close it with end_intervention when you are done."
      );
    },

    end_intervention: (conn, args) => {
      const iv = this.intervention(conn, args);
      this.close(iv, "ai");
      if (iv.closed?.proposal) {
        return (
          `Intervention ${iv.id} closed: ${this.summary(iv)}. The user reviews changes as proposals: it left the song and waits, drawn with a dashed outline, ` +
          `until they accept or discard it (they hear it with and without it). Don't build on it until it is accepted; get_user_context lists pending proposals. The song is at ${this.rev()}.`
        );
      }
      if (this.options.apply?.() === "proposal") {
        return `Intervention ${iv.id} closed: ${this.summary(iv)}. It stays in the song (the user edited while you wrote, so it could not wait as a proposal); it is one undo step. The song is at ${this.rev()}.`;
      }
      return `Intervention ${iv.id} closed: ${this.summary(iv)}. It is one undo step for the user. The song is at ${this.rev()}.`;
    },

    add_notes: (conn, args) => {
      const iv = this.intervention(conn, args);
      const trackId = this.track(this.str(args, "track")!);
      const specs = parseNewNotes(this.song.meter, this.str(args, "notes")!);
      const ids = this.write(iv, (tx) => addNotes(tx, trackId, specs));
      this.touched(iv, ids, { added: ids.length });
      const track = this.song.tracks[trackId]!;
      const where = spanText(this.song, Math.min(...specs.map((s) => s.start)), Math.max(...specs.map((s) => s.start + s.duration)));
      return `Added ${plural(ids.length, "note")} to ${track.name} (${trackId}), ${where}: ${ids.join(" ")} · ${this.rev()}${this.rangeWarning(trackId, ids)}`;
    },

    edit_notes: (conn, args) => {
      const iv = this.intervention(conn, args);
      const song = this.song;
      const edits = parseNoteEdits(song.meter, this.str(args, "changes")!);
      this.guard(iv, edits.map((e) => e.id), args);
      const changes: NoteChange[] = edits.map((e) => {
        const n = song.notes[e.id]!;
        const c: NoteChange = { id: e.id };
        if (e.pitch !== undefined) c.pitch = e.pitch;
        if (e.start !== undefined) c.start = e.start + (e.startDeviation ?? 0);
        else if (e.startDeviation !== undefined) c.start = nominalGridPosition(n.start).gridTick + e.startDeviation;
        if (e.duration !== undefined) c.duration = e.duration + (e.durationDeviation ?? 0);
        else if (e.durationDeviation !== undefined) c.duration = nominalDuration(n.duration) + e.durationDeviation;
        if (e.velocity !== undefined) c.velocity = e.velocity;
        if (c.start !== undefined && c.start < 0) throw new MusicError(`${e.id} would start before the beginning of the song`);
        if (c.duration !== undefined && c.duration < 1) throw new MusicError(`${e.id} would have no duration`);
        return c;
      });
      const ids = changes.map((c) => c.id);
      this.write(iv, (tx) => updateNotes(tx, changes));
      this.touched(iv, ids, { changed: ids.length });
      return `Changed ${plural(ids.length, "note")}:\n${ids.map((id) => formatNote(this.song, this.song.notes[id]!)).join("\n")}\n${this.rev()}`;
    },

    repitch_notes: (conn, args) => {
      const iv = this.intervention(conn, args);
      const song = this.song;
      const all = lines(this.str(args, "pitches")!);
      if (all.length === 0) throw new MusicError("No pitches: one note per line, its id and the new pitch, e.g. 'n482 E5'");
      const changes = all.map(({ n, text }) => {
        let t;
        try {
          t = parseNoteTokens(song.meter, text);
        } catch (error) {
          throw new MusicError(`Line ${n} ("${text}"): ${(error as Error).message}`);
        }
        if (!t.id || t.pitch === undefined) throw new MusicError(`Line ${n} ("${text}"): write the note id and its new pitch, e.g. 'n482 E5'`);
        const extra = Object.keys(t).filter((k) => !["id", "pitch"].includes(k));
        if (extra.length) throw new MusicError(`Line ${n} ("${text}"): repitch_notes only changes pitches (rhythm and velocity stay); use edit_notes for the rest`);
        return { id: t.id, pitch: t.pitch };
      });
      this.guard(iv, changes.map((c) => c.id), args);
      this.write(iv, (tx) => updateNotes(tx, changes));
      const ids = changes.map((c) => c.id);
      this.touched(iv, ids, { changed: ids.length });
      const trackId = song.notes[ids[0]!]!.trackId;
      return `Repitched ${plural(ids.length, "note")}; rhythm, durations, velocities and deviations untouched:\n${ids.map((id) => formatNote(this.song, this.song.notes[id]!)).join("\n")}\n${this.rev()}${this.rangeWarning(trackId, ids)}`;
    },

    move_notes: (conn, args) => {
      const iv = this.intervention(conn, args);
      const song = this.song;
      const ids = this.targets(args);
      this.guard(iv, ids, args);
      const byTime = this.str(args, "by_time", false);
      const ticks = byTime ? parseShift(song.meter, byTime) : 0;
      const semitones = Math.round(this.num(args, "by_semitones") ?? 0);
      const degrees = Math.round(this.num(args, "by_degrees") ?? 0);
      if (ticks === 0 && semitones === 0 && degrees === 0) throw new MusicError("Say how to move them: by_time, by_semitones or by_degrees");
      const changes = ids.map((id) => {
        const n = song.notes[id]!;
        const pitch = (degrees ? transposeByDegrees(n.pitch, degrees, keyAt(song, n.start)) : n.pitch) + semitones;
        if (n.start + ticks < 0) throw new MusicError(`${id} would move before the beginning of the song`);
        if (pitch < 0 || pitch > 127) throw new MusicError(`${id} would leave the MIDI range`);
        return { id, start: n.start + ticks, pitch };
      });
      this.write(iv, (tx) => updateNotes(tx, changes));
      this.touched(iv, ids, { changed: ids.length });
      return `Moved ${plural(ids.length, "note")}${byTime ? ` ${byTime}` : ""}${semitones ? ` ${semitones > 0 ? "+" : ""}${semitones} semitones` : ""}${degrees ? ` ${degrees > 0 ? "+" : ""}${degrees} degrees` : ""}; each keeps its deviation. ${this.rev()}`;
    },

    copy_notes: (conn, args) => {
      const iv = this.intervention(conn, args);
      const song = this.song;
      const ids = this.targets(args);
      const to = parsePosition(song.meter, this.str(args, "to")!.trim()).tick;
      const toTrack = this.str(args, "to_track", false);
      const target = toTrack ? this.track(toTrack) : null;
      const rangeText = this.strings(args, "note_ids")?.length ? undefined : this.str(args, "range", false);
      const origin = rangeText ? resolveRange(song, rangeText).start : Math.min(...ids.map((id) => nominalGridPosition(song.notes[id]!.start).gridTick));
      const offset = to - origin;
      const byTrack = new Map<string, NoteSpec[]>();
      for (const id of ids) {
        const n = song.notes[id]!;
        if (n.start + offset < 0) throw new MusicError(`The copy of ${id} would start before the beginning of the song`);
        const t = target ?? n.trackId;
        const list = byTrack.get(t) ?? [];
        list.push({ pitch: n.pitch, start: n.start + offset, duration: n.duration, velocity: n.velocity });
        byTrack.set(t, list);
      }
      const created = this.write(iv, (tx) => [...byTrack].flatMap(([t, specs]) => addNotes(tx, t, specs)));
      this.touched(iv, created, { added: created.length });
      return `Copied ${plural(created.length, "note")}, deviations included: ${created.join(" ")} · ${this.rev()}`;
    },

    delete_notes: (conn, args) => {
      const iv = this.intervention(conn, args);
      const ids = this.targets(args);
      this.guard(iv, ids, args);
      const before = new Map(ids.map((id) => {
        const n = this.song.notes[id]!;
        return [id, { start: n.start, end: n.start + n.duration, trackId: n.trackId }];
      }));
      this.write(iv, (tx) => deleteNotes(tx, ids));
      this.touched(iv, ids, { removed: ids.length }, before);
      return `Deleted ${plural(ids.length, "note")}: ${ids.join(" ")} · ${this.rev()}`;
    },

    quantize_notes: (conn, args) => {
      const iv = this.intervention(conn, args);
      const song = this.song;
      const ids = this.targets(args);
      this.guard(iv, ids, args);
      const grid = parseDuration(this.str(args, "grid")!.trim());
      const strength = Math.max(0, Math.min(100, this.num(args, "strength") ?? 100)) / 100;
      const ends = args.ends === true;
      const changes = ids.map((id) => {
        const n = song.notes[id]!;
        const start = n.start + Math.round((Math.round(n.start / grid) * grid - n.start) * strength);
        const change: NoteChange = { id, start };
        if (ends) {
          const end = n.start + n.duration;
          let target = Math.round(end / grid) * grid;
          if (target <= Math.round(n.start / grid) * grid) target = Math.round(n.start / grid) * grid + grid;
          change.duration = Math.max(1, end + Math.round((target - end) * strength) - start);
        }
        return change;
      });
      this.write(iv, (tx) => updateNotes(tx, changes));
      this.touched(iv, ids, { changed: ids.length });
      return `Quantized ${plural(ids.length, "note")} to ${this.str(args, "grid")} at ${Math.round(strength * 100)} %${ends ? ", ends too" : ""}. ${this.rev()}`;
    },

    shape_velocities: (conn, args) => {
      const iv = this.intervention(conn, args);
      const song = this.song;
      const ids = this.targets(args);
      this.guard(iv, ids, args);
      const velocity = this.num(args, "velocity");
      const from = this.num(args, "from");
      const to = this.num(args, "to");
      const accent = this.num(args, "accent");
      const every = this.num(args, "every_beats");
      const modes = [velocity !== undefined, from !== undefined || to !== undefined, accent !== undefined].filter(Boolean).length;
      if (modes !== 1) throw new MusicError("Use one of: velocity; from and to; or accent with every_beats");
      const clamp = (v: number) => Math.max(1, Math.min(127, Math.round(v)));
      const notes = ids.map((id) => song.notes[id]!).sort((a, b) => a.start - b.start);
      let changes: { id: string; velocity: number }[];
      if (velocity !== undefined) changes = notes.map((n) => ({ id: n.id, velocity: clamp(velocity) }));
      else if (accent !== undefined) {
        if (!every || every < 1) throw new MusicError("accent needs every_beats (1 = every beat, 2 = every other beat…)");
        const beat = beatTicks(song.meter);
        changes = notes
          .filter((n) => {
            const start = nominalGridPosition(n.start).gridTick;
            const inBar = start - barStart(song.meter, Math.floor(start / (beat * song.meter.numerator)) + 1);
            return inBar % beat === 0 && (inBar / beat) % every === 0;
          })
          .map((n) => ({ id: n.id, velocity: clamp(n.velocity + accent) }));
        if (changes.length === 0) throw new MusicError("None of those notes falls on the accented beats");
      } else {
        if (from === undefined || to === undefined) throw new MusicError("A crescendo or diminuendo needs both from and to");
        const first = notes[0]!.start;
        const span = notes.at(-1)!.start - first;
        changes = notes.map((n) => ({ id: n.id, velocity: clamp(span === 0 ? from : from + ((to - from) * (n.start - first)) / span) }));
      }
      this.write(iv, (tx) => updateNotes(tx, changes));
      this.touched(iv, changes.map((c) => c.id), { changed: changes.length });
      return `Velocities of ${plural(changes.length, "note")} set (${changes.slice(0, 12).map((c) => `${c.id} v${c.velocity}`).join(", ")}${changes.length > 12 ? "…" : ""}). The notes stay whose they were. ${this.rev()}`;
    },

    write_pedal: (conn, args) => {
      const iv = this.intervention(conn, args);
      const song = this.song;
      const trackId = this.track(this.str(args, "track")!);
      const spans: PedalSpan[] = lines(String(args.spans ?? "")).map(({ n, text }) => {
        const m = /^(\S+)\s*-\s*(\S+)$/.exec(text);
        if (!m) throw new MusicError(`Line ${n} ("${text}"): a span is 'start-end', e.g. '17.1-17.4+1/2'`);
        try {
          const start = parseChordPosition(song.meter, m[1]!);
          const end = parseChordPosition(song.meter, m[2]!);
          if (end <= start) throw new MusicError("the pedal comes up before it goes down");
          return { start, end };
        } catch (error) {
          throw new MusicError(`Line ${n} ("${text}"): ${(error as Error).message}`);
        }
      });
      const rangeText = this.str(args, "range", false);
      if (spans.length === 0 && !rangeText) throw new MusicError("No spans: one per line, e.g. '17.1-17.4+1/2' (or give a range to clear)");
      const range = rangeText
        ? resolveRange(song, rangeText, { allowBeyondEnd: true })
        : { start: Math.min(...spans.map((s) => s.start)), end: Math.max(...spans.map((s) => s.end)) };
      const kept: PedalSpan[] = [];
      for (const s of song.tracks[trackId]!.pedal) {
        if (s.end <= range.start || s.start >= range.end) kept.push(s);
        else {
          if (s.start < range.start) kept.push({ start: s.start, end: range.start });
          if (s.end > range.end) kept.push({ start: range.end, end: s.end });
        }
      }
      this.write(iv, (tx) => setPedal(tx, trackId, [...kept, ...spans]));
      this.span(iv, range.start, range.end, trackId);
      iv.other.push(`pedal of ${song.tracks[trackId]!.name}`);
      this.emit();
      return `Pedal of ${song.tracks[trackId]!.name} written in ${spanText(song, range.start, range.end)}: ${plural(spans.length, "span")}. ${this.rev()}`;
    },

    write_expression: (conn, args) => {
      const iv = this.intervention(conn, args);
      const song = this.song;
      const trackId = this.track(this.str(args, "track")!);
      const kind = this.str(args, "curve") as CurveKind;
      if (kind !== "expression" && kind !== "modulation") throw new MusicError("curve is 'expression' (CC11) or 'modulation' (CC1)");
      const stepText = this.str(args, "step", false) ?? "1/16";
      const step = parseDuration(stepText);
      if (step < PPQ / 8 || step > PPQ) throw new MusicError(`step '${stepText}' is too fine or too coarse: use 1/8, 1/16 or 1/32`);
      const spans = lines(this.str(args, "lines")!).map(({ n, text }) => {
        const m = /^(.+?)\s+(clear|\d{1,3}(?:\s*>\s*\d{1,3})?)$/i.exec(text);
        if (!m) throw new MusicError(`Line ${n} ("${text}"): write '<range> <from>><to>', '<range> <value>' or '<range> clear', e.g. '17-20 40>100'`);
        let range;
        try {
          range = resolveRange(song, m[1]!, { allowBeyondEnd: true });
        } catch (error) {
          throw new MusicError(`Line ${n} ("${text}"): ${(error as Error).message}`);
        }
        const spec = m[2]!.toLowerCase();
        const values = spec === "clear" ? [] : spec.split(">").map((v) => Number(v.trim()));
        if (values.some((v) => v > 127)) throw new MusicError(`Line ${n} ("${text}"): values go from 0 to 127`);
        const points = values.length === 0 ? [] : values.length === 1 ? [{ tick: range.start, value: values[0]! }] : rampPoints(range.start, range.end, values[0]!, values[1]!, step);
        return { range, points };
      });
      for (let i = 1; i < spans.length; i++)
        for (let j = 0; j < i; j++)
          if (spans[i]!.range.start < spans[j]!.range.end && spans[j]!.range.start < spans[i]!.range.end) throw new MusicError(`Lines ${j + 1} and ${i + 1} overlap: give each span its own bars`);
      this.write(iv, (tx) => {
        for (const s of spans) setCurve(tx, trackId, kind, s.range.start, s.range.end, s.points);
      });
      for (const s of spans) this.span(iv, s.range.start, s.range.end, trackId);
      const name = song.tracks[trackId]!.name;
      iv.other.push(`${kind} of ${name}`);
      this.emit();
      const start = Math.min(...spans.map((s) => s.range.start));
      const end = Math.max(...spans.map((s) => s.range.end));
      const now = curveText(song, song.tracks[trackId]!.curves?.[kind] ?? [], start, end);
      return `${kind === "expression" ? "Expression (CC11)" : "Modulation (CC1)"} of ${name} in ${spanText(song, start, end)}: ${now || "cleared"}. ${this.rev()}`;
    },

    set_harmony: (conn, args) => {
      const iv = this.intervention(conn, args);
      const song = this.song;
      const chords = lines(this.str(args, "chords", false) ?? "").map(({ n, text }) => {
        const m = /^(\S+)\s+(\S+)$/.exec(text);
        if (!m) throw new MusicError(`Line ${n} ("${text}"): write the position and the chord, e.g. '17 Am' or '17.3 F/A'`);
        try {
          return { tick: parseChordPosition(song.meter, m[1]!), symbol: m[2] === "-" ? null : m[2]! };
        } catch (error) {
          throw new MusicError(`Line ${n} ("${text}"): ${(error as Error).message}`);
        }
      });
      const clear = this.str(args, "clear_range", false);
      const range = clear ? resolveRange(song, clear, { allowBeyondEnd: true }) : null;
      if (chords.length === 0 && !range) throw new MusicError("No chords: one per line, e.g. '17 Am'");
      this.write(iv, (tx) => {
        if (range) for (const tick of Object.keys(song.harmony).map(Number)) if (tick >= range.start && tick < range.end) setChord(tx, tick, null);
        for (const c of chords) setChord(tx, c.tick, c.symbol);
      });
      const ticks = chords.map((c) => c.tick);
      if (range) ticks.push(range.start, range.end - 1);
      this.span(iv, Math.min(...ticks), Math.max(...ticks) + 1);
      iv.other.push("chords");
      this.emit();
      return `Harmony written: ${chords.map((c) => `${formatPosition(song.meter, c.tick)} ${c.symbol ?? "(cleared)"}`).join(", ") || "cleared"}${range ? ` (cleared ${range.label} first)` : ""}. ${this.rev()}`;
    },

    set_sections: (conn, args) => {
      const iv = this.intervention(conn, args);
      const song = this.song;
      const done: string[] = [];
      const ops = lines(this.str(args, "sections")!).map(({ n, text }) => {
        const tokens = text.split(/\s+/);
        const id = /^s\d+$/.test(tokens[0]!) ? tokens.shift()! : null;
        if (id && !song.sections[id]) throw new MusicError(`Line ${n} ("${text}"): there is no section ${id}`);
        if (id && tokens.length === 1 && tokens[0] === "-") return { kind: "remove" as const, id };
        let bars: { startBar: number; endBar: number } | null = null;
        const last = tokens.at(-1) ?? "";
        const m = /^(\d+)(?:-(\d+))?$/.exec(last);
        if (m) {
          tokens.pop();
          bars = { startBar: Number(m[1]), endBar: Number(m[2] ?? m[1]) };
          if (bars.startBar < 1 || bars.endBar < bars.startBar) throw new MusicError(`Line ${n} ("${text}"): bars ${last} are not a range`);
        }
        const name = tokens.join(" ").trim();
        if (!id && (!name || !bars)) throw new MusicError(`Line ${n} ("${text}"): a new section needs a name and bars, e.g. 'Coro 17-24'`);
        return { kind: id ? ("update" as const) : ("add" as const), id, name, bars };
      });
      this.write(iv, (tx) => {
        for (const op of ops) {
          if (op.kind === "remove") {
            done.push(`removed ${song.sections[op.id]!.name}`);
            removeSection(tx, op.id);
          } else if (op.kind === "update") {
            const changes: { name?: string; startBar?: number; endBar?: number } = {};
            if (op.name) changes.name = op.name;
            if (op.bars) Object.assign(changes, op.bars);
            updateSection(tx, op.id!, changes);
            done.push(`${op.id} ${song.sections[op.id!]!.name} ${song.sections[op.id!]!.startBar}-${song.sections[op.id!]!.endBar}`);
          } else {
            const sid = addSection(tx, { name: op.name, startBar: op.bars!.startBar, endBar: op.bars!.endBar });
            done.push(`${sid} ${op.name} ${op.bars!.startBar}-${op.bars!.endBar}`);
          }
        }
      });
      iv.other.push("sections");
      this.emit();
      return `Sections: ${done.join(" · ")}. ${this.rev()}`;
    },

    set_song_properties: (conn, args) => {
      const iv = this.intervention(conn, args);
      const props: Parameters<typeof setSongProperties>[1] = {};
      const said: string[] = [];
      const title = this.str(args, "title", false);
      if (title !== undefined) (props.title = title.trim()), said.push(`title "${title.trim()}"`);
      const concept = args.concept;
      if (concept !== undefined && concept !== null) {
        if (typeof concept !== "string") throw new MusicError("'concept' must be text");
        props.concept = concept;
        said.push(concept.trim() ? "concept rewritten" : "concept removed");
      }
      const tempo = this.num(args, "tempo");
      if (tempo !== undefined) {
        if (tempo < 10 || tempo > 400) throw new MusicError("tempo is in BPM, between 10 and 400");
        props.tempo = Math.round(60_000_000 / tempo);
        said.push(`tempo ${tempo} BPM`);
      }
      const meter = this.str(args, "meter", false);
      if (meter !== undefined) (props.meter = parseMeter(meter)), said.push(`meter ${meter.trim()}`);
      const key = this.str(args, "key", false);
      if (key !== undefined) (props.key = parseKey(key)), said.push(`key ${key.trim()}`);
      if (said.length === 0) throw new MusicError("Say what to change: title, concept, tempo, meter or key");
      this.write(iv, (tx) => setSongProperties(tx, props));
      iv.other.push(said.join(", "));
      this.emit();
      return `Song: ${said.join(", ")}. ${this.rev()}`;
    },

    set_tempo_changes: (conn, args) => {
      const iv = this.intervention(conn, args);
      if (typeof args.changes !== "string") throw new MusicError("'changes' is text: one change per line, or '' for none");
      const before = secondsAt(this.song, songEnd(this.song));
      const points = parseTempoChanges(this.song, args.changes);
      this.write(iv, (tx) => setTempoChanges(tx, points));
      iv.other.push(points.length ? "tempo changes" : "tempo changes removed");
      this.emit();
      const after = secondsAt(this.song, songEnd(this.song));
      const clock = (x: number) => `${Math.floor(Math.round(x) / 60)}:${String(Math.round(x) % 60).padStart(2, "0")}`;
      const text = tempoChangesText(this.song);
      return `Tempo changes: ${text ? text.split("\n").join(" · ") : "none (one tempo)"}. The music lasts ${clock(after)} (was ${clock(before)}). ${this.rev()}`;
    },

    set_key_changes: (conn, args) => {
      const iv = this.intervention(conn, args);
      if (typeof args.changes !== "string") throw new MusicError("'changes' is text: one change per line, or '' for none");
      const changes = parseKeyChanges(this.song, args.changes);
      this.write(iv, (tx) => setKeyChanges(tx, changes));
      iv.other.push(changes.length ? "key changes" : "key changes removed");
      this.emit();
      const text = keyChangesText(this.song);
      return `Key changes: ${text ? text.split("\n").join(" · ") : "none (one key)"}. ${this.rev()}`;
    },

    add_track: (conn, args) => {
      const iv = this.intervention(conn, args);
      const song = this.song;
      const name = this.str(args, "name")!.trim();
      if (!name) throw new MusicError("A track needs a name");
      if (song.trackOrder.length >= MAX_TRACKS) throw new MusicError(`The song already has ${MAX_TRACKS} tracks, the most it can have`);
      const instrument = this.instrument(this.str(args, "instrument", false));
      const soundText = this.str(args, "sound", false);
      const plugin = soundText && isPluginSound(soundText) ? this.plugin(soundText) : undefined;
      const sound = soundText && !plugin ? this.sound(soundText) : undefined;
      const percussion = instrument === null && !sound && !plugin;
      const channel = percussion ? 9 : nextChannel(Object.values(song.tracks));
      const colorText = this.str(args, "color", false);
      const color = colorText !== undefined ? colorIndex(colorText) : undefined;
      const id = this.write(iv, (tx) =>
        {
          const id = addTrack(tx, { name, program: percussion ? null : (instrument ?? 0), channel, ...(sound ? { sound } : {}), ...(percussion ? { percussion: true } : {}), ...(color !== undefined ? { color } : {}) });
          if (plugin) updateTrack(tx, id, { output: "plugin", plugin });
          return id;
        },
      );
      iv.trackIds.add(id);
      iv.other.push(`track ${name}`);
      this.emit();
      return `Track ${id} "${name}" created · ${this.song.tracks[id] ? describeTrack(this.song, id) : ""}. ${this.rev()}`;
    },

    update_track: (conn, args) => {
      const iv = this.intervention(conn, args);
      const trackId = this.track(this.str(args, "track")!);
      const changes: Parameters<typeof updateTrack>[2] = {};
      const name = this.str(args, "name", false);
      if (name !== undefined) changes.name = name.trim();
      const instrumentText = this.str(args, "instrument", false);
      if (instrumentText !== undefined) {
        const program = this.instrument(instrumentText);
        if (program === null) throw new MusicError("A track cannot become drums: create a drums track with add_track");
        changes.program = program;
      }
      const soundText = this.str(args, "sound", false);
      const current = this.song.tracks[trackId]!;
      if (soundText !== undefined && isPluginSound(soundText)) {
        changes.plugin = this.plugin(soundText);
        changes.output = "plugin";
      } else {
        if (soundText !== undefined) changes.sound = fold(soundText) === "default" ? null : this.sound(soundText);
        // One sound per track: a built-in sound or a bank's replaces the plugin.
        if ((soundText !== undefined || instrumentText !== undefined) && current.plugin) {
          changes.plugin = null;
          if (current.output === "plugin") changes.output = "internal";
        }
      }
      const volume = this.num(args, "volume");
      if (volume !== undefined) changes.volume = Math.max(0, Math.min(100, volume)) / 100;
      const pan = this.num(args, "pan");
      if (pan !== undefined) changes.pan = Math.max(-100, Math.min(100, pan)) / 100;
      if (args.mute !== undefined) {
        if (typeof args.mute !== "boolean") throw new MusicError("'mute' is true or false");
        changes.mute = args.mute;
      }
      const colorText = this.str(args, "color", false);
      if (colorText !== undefined) changes.color = colorIndex(colorText);
      const output = this.str(args, "output", false);
      if (output !== undefined) {
        if (output !== "here" && output !== "midi_out") throw new MusicError("output is 'here' or 'midi_out'");
        if (current.kind === "audio") throw new MusicError(`${current.name} is an audio track: it always sounds here`);
        // Back here, a track with a plugin plays through it again (song-actions.ts, setOutput).
        const plugin = changes.plugin === undefined ? current.plugin : changes.plugin;
        changes.output = output === "midi_out" ? "external" : plugin ? "plugin" : "internal";
      }
      if (args.guide !== undefined) {
        if (typeof args.guide !== "boolean") throw new MusicError("'guide' is true or false");
        if (current.kind !== "audio") throw new MusicError(`${current.name} is not an audio track: only audio shows over the piano roll`);
        changes.guide = args.guide;
      }
      if (Object.keys(changes).length === 0) throw new MusicError("Say what to change: name, instrument, sound, volume, pan, mute, color, output or guide");
      this.write(iv, (tx) => updateTrack(tx, trackId, changes));
      iv.trackIds.add(trackId);
      iv.other.push(`track ${this.song.tracks[trackId]!.name}`);
      this.emit();
      return `Track ${trackId}: ${describeTrack(this.song, trackId)}. ${this.rev()}`;
    },

    // Library cards (05/11/2026): the card lives in the user's catalog; the song only links it.
    set_library_card: (conn, args) => {
      const iv = this.intervention(conn, args);
      const store = this.options.libraries?.();
      if (!store) throw new MusicError("Library cards are not available in this Four Hands");
      const trackId = this.track(this.str(args, "track")!);
      const track = this.song.tracks[trackId]!;
      if (track.output !== "plugin" || !track.plugin) throw new MusicError(`${track.name} does not sound through a plugin: library cards are for sample libraries inside plugins (Kontakt and the like)`);
      if (args.unlink === true) {
        if (!track.library) throw new MusicError(`${track.name} has no library card`);
        const was = track.library.name;
        this.write(iv, (tx) => updateTrack(tx, trackId, { library: null }));
        iv.trackIds.add(trackId);
        iv.other.push(`library card of ${track.name}`);
        this.emit();
        return `${track.name} has no library card now; '${was}' stays in the catalog. ${this.rev()}`;
      }
      const names = () => store.read().cards.map((c) => `'${c.name}'`).join(", ") || "none yet";
      const useName = this.str(args, "use", false);
      const newName = this.str(args, "name", false)?.trim();
      let card: LibraryCard | undefined;
      let created = false;
      if (useName !== undefined) {
        card = store.read().cards.find((c) => fold(c.name) === fold(useName));
        if (!card) throw new MusicError(`No card called '${useName}' in the catalog. Cards: ${names()}`);
      } else if (track.library) card = store.card(track.library.id);
      if (!card) {
        if (!newName) throw new MusicError(`${track.name} has no library card yet: give it a 'name' (the library and instrument, e.g. 'Symphonic Strings · Violas'), or 'use' one of the catalog: ${names()}`);
        card = emptyCard(newCardId(store.read(), this.now()), newName, track.plugin.name);
        created = true;
      }
      const next: LibraryCard = structuredClone(card);
      let changed = created;
      if (newName && !created && newName !== next.name) [next.name, changed] = [newName, true];
      for (const field of ["velocity", "expression", "modulation"] as const) {
        const value = this.str(args, field, false);
        if (value !== undefined) [next[field], changed] = [parseResponse(value, field), true];
      }
      const range = this.str(args, "range", false);
      if (range !== undefined) {
        const r = parseRange(range);
        if (r) next.range = r;
        else delete next.range;
        changed = true;
      }
      const keyswitches = this.str(args, "keyswitches", false);
      if (keyswitches !== undefined) [next.keyswitches, changed] = [parseKeyswitches(keyswitches), true];
      const reverb = this.str(args, "own_reverb", false);
      if (reverb !== undefined) {
        if (reverb !== "off" && reverb !== "on" && reverb !== "none") throw new MusicError("own_reverb is 'off', 'on' or 'none'");
        [next.ownReverb, changed] = [reverb, true];
      }
      const notes = this.str(args, "notes", false);
      if (notes !== undefined) {
        if (notes.trim()) next.notes = notes.trim();
        else delete next.notes;
        changed = true;
      }
      if (!changed && useName === undefined) throw new MusicError("Say what to write: velocity, expression, modulation, range, keyswitches, own_reverb, notes or name");
      let saved = card;
      if (changed) {
        const why = this.str(args, "why", false)?.trim();
        next.updated = why ? { by: "ai", at: this.now(), why } : { by: "ai", at: this.now() };
        saved = store.save(next) ?? card;
      }
      const link = { id: saved.id, name: saved.name };
      const linked = track.library?.id !== link.id;
      if (linked) {
        this.write(iv, (tx) => updateTrack(tx, trackId, { library: link }));
        iv.trackIds.add(trackId);
      }
      iv.other.push(`library card of ${track.name}`);
      this.emit();
      return `${track.name} (${trackId}) → ${cardText(saved)}.${linked ? " Linked to the track (one undo step)." : ""}${changed ? " Saved in the user's catalog: it serves every song that uses this library." : ""} ${this.rev()}`;
    },

    read_automation: (_conn, args) => {
      const song = this.song;
      const which = this.str(args, "channel", false);
      const owners = which ? [this.chainTarget(which)] : automationOwners(song);
      const range = this.str(args, "range", false);
      const r = range ? resolveRange(song, range, { allowBeyondEnd: true }) : null;
      const out: string[] = [`Four Hands · r${song.revision} · mix automation${r ? ` in ${r.label}` : ""} (between points, straight lines; outside them, the first and last values hold)`];
      for (const owner of owners) {
        const lanes = Object.keys(lanesOf(song, owner));
        if (lanes.length === 0) {
          if (which) out.push(`${this.chainName(owner)}: no automation`);
          continue;
        }
        out.push(`${this.chainName(owner)}:`);
        for (const key of lanes) out.push(`  ${laneLabel(song, owner, key)} [${key}]: ${laneText(song, owner, key, r?.start ?? 0, r?.end ?? Infinity) || "(no point in that span)"}`);
      }
      if (out.length === 1) out.push("No automation in the song.");
      return out.join("\n");
    },

    set_mix: (conn, args) => {
      const iv = this.intervention(conn, args);
      const all = lines(this.str(args, "mix")!);
      if (all.length === 0) throw new MusicError("No tracks: one per line, e.g. 't1 vol 65 pan -40'");
      // F2.2 part B: a 'master vol 90' line sets the master fader (a track called so wins).
      let master: number | undefined;
      const trackLines = all.filter(({ n, text }) => {
        const m = /^(master|máster|master bus)\s+(.*)$/i.exec(text.trim());
        if (!m || orderedTracks(this.song).some((t) => t.name.toLowerCase() === m[1]!.toLowerCase())) return true;
        if (master !== undefined) throw new MusicError(`Line ${n}: the master appears twice`);
        const v = /^(?:vol|volume)\s+(\d+(?:\.\d+)?)$/i.exec(m[2]!.trim());
        if (!v) throw new MusicError(`Line ${n} ("${text}"): the master only has 'vol' (0-100, 100 = 0 dB)`);
        const vol = Number(v[1]);
        if (!(vol >= 0 && vol <= 100)) throw new MusicError(`Line ${n}: volume goes from 0 to 100`);
        master = vol / 100;
        return false;
      });
      const changes = trackLines.map(({ n, text }) => {
        try {
          return { ...this.mixLine(text), line: n };
        } catch (error) {
          throw new MusicError(`Line ${n} ("${text}"): ${(error as Error).message}`);
        }
      });
      const seen = new Set<string>();
      for (const c of changes) {
        if (seen.has(c.id)) throw new MusicError(`Line ${c.line}: ${this.channelName(c.id)} appears twice`);
        seen.add(c.id);
      }
      // A6 (ESTUDIO_AUTOMATIZACION.md): an automated volume or send moves its whole curve, by the
      // difference with the static value; an automated balance is changed with automate.
      const shifted: string[] = [];
      for (const c of changes) {
        const lanes = lanesOf(this.song, c.id);
        if (c.changes.pan !== undefined && lanes.pan) throw new MusicError(`${this.channelName(c.id)}'s balance is automated: change it with automate (or clear it there first)`);
      }
      this.write(iv, (tx) => {
        for (const c of changes) {
          const lanes = lanesOf(tx.song, c.id);
          const ch = tx.song.tracks[c.id] ?? tx.song.buses![c.id]!;
          if (c.changes.volume !== undefined && lanes.vol) {
            const asked = staticDb(c.changes.volume) - staticDb(ch.volume);
            const done = shiftAutomation(tx, c.id, "vol", asked);
            shifted.push(`${ch.name} vol${done < asked - 0.05 ? ` (${done.toFixed(1)} dB of ${asked.toFixed(1)}: its highest point is at 0 dB)` : ""}`);
          }
          for (const x of c.changes.sends) {
            const send = ch.sends?.find((s) => s.bus === x.bus);
            if (send && x.level !== undefined && lanes[`send:${x.bus}`]) {
              const asked = levelToDb(x.level) - levelToDb(send.level);
              const done = shiftAutomation(tx, c.id, `send:${x.bus}`, asked);
              shifted.push(`${ch.name} send ${this.song.buses?.[x.bus]?.name ?? x.bus}${done < asked - 0.05 ? ` (${done.toFixed(1)} dB of ${asked.toFixed(1)}: its highest point is at 0 dB)` : ""}`);
            }
          }
        }
        for (const c of changes) {
          const { volume, pan, mute, solo } = c.changes;
          const mix = { ...(volume === undefined ? {} : { volume }), ...(pan === undefined ? {} : { pan }), ...(mute === undefined ? {} : { mute }), ...(solo === undefined ? {} : { solo }) };
          if (isBusId(c.id)) updateBus(tx, c.id, mix);
          else updateTrack(tx, c.id, mix);
          if (c.changes.to !== undefined) setOutput(tx, c.id, c.changes.to);
          for (const x of c.changes.sends) setSend(tx, c.id, x.bus, { level: x.level, ...(x.pre === undefined ? {} : { pre: x.pre }) });
          for (const bus of c.changes.noSends) removeSend(tx, c.id, bus);
        }
        if (master !== undefined) setSongProperties(tx, { masterVolume: master });
      });
      for (const c of changes) if (!isBusId(c.id)) iv.trackIds.add(c.id);
      iv.other.push(master !== undefined ? "the mix and the master" : "the mix");
      this.emit();
      const after = changes.map((c) => {
        const ch = this.song.tracks[c.id] ?? this.song.buses![c.id]!;
        return `${c.id} ${ch.name} · ${mixText({ ...ch, mute: !!ch.mute, solo: !!ch.solo }, this.song)}`;
      });
      if (master !== undefined) after.push(`Master · vol ${Math.round((this.song.masterVolume ?? 1) * 100)}`);
      if (shifted.length) after.push(`Automated, so the whole curve moved: ${shifted.join(", ")} (read_automation)`);
      return `Mix set:\n${after.join("\n")}\n${this.rev()}`;
    },

    // F2.2 part D: buses.
    add_bus: (conn, args) => {
      const iv = this.intervention(conn, args);
      const name = this.str(args, "name")!;
      const colorText = this.str(args, "color", false);
      const toText = this.str(args, "to", false);
      const to = toText && !/^(master|máster)$/i.test(toText.trim()) ? this.bus(toText) : undefined;
      const tracks = this.tracks(args) ?? [];
      const reverbOn = args.reverb === true;
      const delayOn = args.delay === true;
      let id = "";
      this.write(iv, (tx) => {
        id = addBus(tx, { name, ...(colorText === undefined ? {} : { color: colorIndex(colorText) }), ...(to ? { bus: to } : {}) });
        for (const t of tracks) setOutput(tx, t, id);
        if (reverbOn) addInsert(tx, id, { kind: "reverb" });
        if (delayOn) addInsert(tx, id, { kind: "delay" });
      });
      for (const t of tracks) iv.trackIds.add(t);
      iv.other.push(`bus ${name}`);
      this.emit();
      const bus = this.song.buses![id]!;
      const fed = tracks.length ? ` Now going into it: ${tracks.map((t) => this.song.tracks[t]!.name).join(", ")}.` : " Nothing goes into it yet: route tracks with set_mix ('Violín 1 to " + bus.name + "') or send to it ('send " + bus.name + " 30').";
      return `Bus ${id} ${bus.name} → ${bus.bus ? this.song.buses![bus.bus]!.name : "Master"}${bus.inserts?.length ? ` · effects: ${chainText(bus.inserts)}` : ""}.${fed}\n${this.rev()}`;
    },

    remove_bus: (conn, args) => {
      const iv = this.intervention(conn, args);
      const id = this.bus(this.str(args, "bus")!);
      const name = this.song.buses![id]!.name;
      let result: ReturnType<typeof removeBus> | undefined;
      this.write(iv, (tx) => (result = removeBus(tx, id)));
      iv.other.push(`bus ${name}`);
      this.emit();
      const to = result!.to === "master" ? "the Master" : this.song.buses![result!.to]!.name;
      const names = (ids: string[]) => ids.map((c) => this.song.tracks[c]?.name ?? this.song.buses?.[c]?.name ?? c).join(", ");
      const parts = [`Removed the bus ${name} (${id}).`];
      if (result!.rerouted.length) parts.push(`${names(result!.rerouted)} went through it and now go to ${to}.`);
      if (result!.sendsDropped.length) parts.push(`The sends of ${names(result!.sendsDropped)} to it are gone.`);
      parts.push("Tell the user; it is one undo step.");
      return `${parts.join(" ")}\n${this.rev()}`;
    },

    // F2.2 part C: insert effects.
    add_effect: (conn, args) => {
      const iv = this.intervention(conn, args);
      const target = this.chainTarget(this.str(args, "track")!);
      const spec = this.effectSpec(this.str(args, "effect")!);
      const position = this.num(args, "position");
      const settings = this.str(args, "settings", false);
      if (spec.kind === "plugin" && settings) throw new MusicError("A plugin effect's settings go with set_effect once it is added (read them with list_effect_parameters)");
      const own = spec.kind !== "plugin" && settings ? this.ownSettings(spec.kind, settings) : null;
      const givenName = this.str(args, "name", false) ?? own?.name;
      let id = "";
      this.write(iv, (tx) => {
        id = addInsert(tx, target, own ? { kind: spec.kind as Exclude<InsertKind, "plugin">, params: own.params } : spec, position === undefined ? undefined : position - 1);
        if (own?.bypass !== undefined || givenName !== undefined || own?.sidechain !== undefined || own?.curves !== undefined)
          updateInsert(tx, id, { ...(own?.bypass === undefined ? {} : { bypass: own.bypass }), ...(givenName === undefined ? {} : { name: givenName }), ...(own?.sidechain === undefined ? {} : { sidechain: own.sidechain }), ...(own?.curves === undefined ? {} : { curves: own.curves }) });
      });
      if (target !== "master" && !isBusId(target)) iv.trackIds.add(target);
      iv.other.push(`effects of ${this.chainName(target)}`);
      this.emit();
      return `Added ${id} ${effectText(findInsert(this.song, id)!.insert)} to ${this.chainName(target)}.\nChain: ${chainText(chainOf(this.song, target))}\n${this.rev()}`;
    },

    remove_effect: (conn, args) => {
      const iv = this.intervention(conn, args);
      const found = this.effect(this.str(args, "effect")!);
      this.write(iv, (tx) => removeInsert(tx, found.insert.id));
      iv.other.push(`effects of ${this.chainName(found.target)}`);
      this.emit();
      return `Removed ${found.insert.id} ${insertName(found.insert)} from ${this.chainName(found.target)}.\nChain: ${chainText(chainOf(this.song, found.target)) || "empty"}\n${this.rev()}`;
    },

    move_effect: (conn, args) => {
      const iv = this.intervention(conn, args);
      const found = this.effect(this.str(args, "effect")!);
      const position = Math.round(this.num(args, "position") ?? NaN);
      if (!(position >= 1)) throw new MusicError("position starts at 1");
      const trackText = this.str(args, "track", false);
      const target = trackText ? this.chainTarget(trackText) : found.target;
      this.write(iv, (tx) => moveInsert(tx, found.insert.id, position - 1, target));
      iv.other.push(`effects of ${this.chainName(target)}`);
      this.emit();
      return `Chain of ${this.chainName(target)}: ${chainText(chainOf(this.song, target))}\n${this.rev()}`;
    },

    // Phase 3 of the parts and A3 of the audio (ESTUDIO_EDICION_ARREGLO.md, ESTUDIO_PISTAS_AUDIO.md).
    move_parts: (conn, args) => {
      const iv = this.intervention(conn, args);
      const parts = this.partList(args);
      const { meter, trackOrder } = this.song;
      const copy = args.copy === true;
      const times = Math.round(this.num(args, "times") ?? 1);
      if (!(times >= 1 && times <= REPEAT_MAX)) throw new MusicError(`times goes from 1 to ${REPEAT_MAX}`);
      if (times > 1 && !copy) throw new MusicError("times repeats a copy: pass copy true");
      const toText = this.str(args, "to", false);
      const byText = this.str(args, "by", false);
      if (toText && byText) throw new MusicError("Say where with 'to' or with 'by', not both");
      const toTrack = this.str(args, "to_track", false);
      const first = Math.min(...parts.map((p) => p.start));
      const last = Math.max(...parts.map((p) => p.end));
      let ticks = toText ? parsePosition(meter, toText.trim()).tick - first : byText ? parseShift(meter, byText) : 0;
      const top = Math.min(...parts.map((p) => trackOrder.indexOf(p.trackId)));
      const tracks = toTrack ? trackOrder.indexOf(this.track(toTrack)) - top : 0;
      if (!toText && !byText && !toTrack) {
        if (!copy) throw new MusicError("Say where they go: 'to', 'by' or 'to_track'");
        ticks = last - first;
      }
      if (ticks === 0 && tracks === 0) throw new MusicError("They are already there: say another place");
      const replace = args.replace === true;
      const ids = parts.map((p) => p.id);
      if (!copy) this.guard(iv, ids.flatMap((id) => partNotes(this.song, this.song.parts![id]!).map((n) => n.id)), args);
      const before = this.notesNow();
      const done = this.write(iv, (tx) => {
        const put = (from: string[], shift: number, down: number): string[] => {
          this.checkLanding(tx.song, from, shift, down, copy, replace, iv, args);
          return moveParts(tx, from, { ticks: shift, tracks: down, ...(copy ? { copy: true } : {}) });
        };
        const out = put(ids, ticks, tracks);
        // Each repetition right after the one before, from the first copy.
        for (const shift of times > 1 ? repeatShifts(tx.song, out, times - 1) : []) out.push(...put(out.slice(0, ids.length), shift, 0));
        return out;
      });
      this.partsWritten(iv, before, done, `${plural(ids.length, "part")} ${copy ? "copied" : "moved"}`);
      return `${copy ? "Copied" : "Moved"} ${plural(ids.length, "part")}${times > 1 ? `, ${times} times` : ""}: ${this.partsNow(done)}. ${this.rev()}`;
    },

    split_part: (conn, args) => {
      const iv = this.intervention(conn, args);
      const part = this.part(this.str(args, "part")!);
      const at = args.at;
      if (!Array.isArray(at) || !at.length || !at.every((x) => typeof x === "string")) throw new MusicError("'at' is a list of positions, e.g. ['17.1']");
      const cuts = [...new Set(at.map((x: string) => parsePosition(this.song.meter, x.trim()).tick))].sort((a, b) => a - b);
      const outside = cuts.find((t) => t <= part.start || t >= part.end);
      if (outside !== undefined) throw new MusicError(`${at[at.findIndex((x: string) => parsePosition(this.song.meter, x.trim()).tick === outside)]} is not inside ${part.id} «${part.name}» (${spanText(this.song, part.start, part.end)}): nothing was cut`);
      const pieces = this.write(iv, (tx) => {
        const out = [part.id];
        for (const t of cuts) out.push(splitPart(tx, out.at(-1)!, t));
        return out;
      });
      this.partsWritten(iv, this.notesNow(), pieces, `«${part.name}» split in ${pieces.length}`);
      return `Split in ${pieces.length}: ${this.partsNow(pieces)}. What sounds is the same. ${this.rev()}`;
    },

    remove_parts: (conn, args) => {
      const iv = this.intervention(conn, args);
      const parts = this.partList(args);
      this.guard(iv, parts.flatMap((p) => partNotes(this.song, p).map((n) => n.id)), args);
      const gone = this.partsNow(parts.map((p) => p.id));
      const before = this.notesNow();
      for (const p of parts) this.span(iv, p.start, p.end, p.trackId);
      this.write(iv, (tx) => removeParts(tx, parts.map((p) => p.id)));
      this.partsWritten(iv, before, [], `${plural(parts.length, "part")} removed`);
      return `Removed ${plural(parts.length, "part")}: ${gone}. The user can undo it. ${this.rev()}`;
    },

    edit_parts: (conn, args) => {
      const iv = this.intervention(conn, args);
      const action = this.str(args, "action")!;
      const { meter } = this.song;
      const at = (key: string) => {
        const text = this.str(args, key, false);
        return text === undefined ? undefined : parsePosition(meter, text.trim()).tick;
      };
      const name = this.str(args, "name", false)?.trim();
      const before = this.notesNow();
      let done: string[];
      let what: string;
      if (action === "add") {
        const trackId = this.track(this.str(args, "track")!);
        const [start, end] = [at("start"), at("end")];
        if (start === undefined || end === undefined || end <= start) throw new MusicError("Say 'start' and 'end', and the end after the start");
        done = [this.write(iv, (tx) => addPart(tx, { trackId, start, end, ...(name ? { name } : {}) }))];
        what = "Added";
      } else {
        const parts = this.partList(args);
        const ids = parts.map((p) => p.id);
        if (action === "rename") {
          if (!name) throw new MusicError("Say the new 'name'");
          this.write(iv, (tx) => ids.forEach((id) => updatePart(tx, id, { name })));
          [done, what] = [ids, "Renamed"];
        } else if (action === "resize") {
          if (ids.length !== 1) throw new MusicError("One part at a time");
          const [start, end] = [at("start"), at("end")];
          if (start === undefined && end === undefined) throw new MusicError("Say its new 'start', its new 'end' or both");
          this.write(iv, (tx) => updatePart(tx, ids[0]!, { ...(start === undefined ? {} : { start }), ...(end === undefined ? {} : { end }) }));
          [done, what] = [ids, "Now"];
        } else if (action === "join") {
          if (ids.length < 2) throw new MusicError("Join at least two parts");
          done = [this.write(iv, (tx) => mergeParts(tx, ids))];
          what = `${ids.length} parts joined`;
        } else throw new MusicError("action is 'rename', 'resize', 'join' or 'add'");
      }
      this.partsWritten(iv, before, done, `${plural(done.length, "part")} changed`);
      return `${what}: ${this.partsNow(done)}. ${this.rev()}`;
    },

    update_bus: (conn, args) => {
      const iv = this.intervention(conn, args);
      const id = this.bus(this.str(args, "bus")!);
      const name = this.str(args, "name", false)?.trim();
      const color = this.str(args, "color", false);
      const position = this.num(args, "position");
      const count = this.song.busOrder?.length ?? 0;
      if (name === undefined && color === undefined && position === undefined) throw new MusicError("Say what to change: name, color or position");
      if (position !== undefined && !(position >= 1 && position <= count)) throw new MusicError(`position goes from 1 to ${count}`);
      this.write(iv, (tx) => {
        if (name !== undefined || color !== undefined) updateBus(tx, id, { ...(name === undefined ? {} : { name }), ...(color === undefined ? {} : { color: colorIndex(color) }) });
        if (position !== undefined) moveBus(tx, id, Math.round(position) - 1);
      });
      iv.other.push(`bus ${this.song.buses![id]!.name}`);
      this.emit();
      return `Buses now: ${(this.song.busOrder ?? []).map((b, i) => `${i + 1}. ${this.song.buses![b]!.name} (${b})`).join(" · ")}. ${this.rev()}`;
    },

    move_track: (conn, args) => {
      const iv = this.intervention(conn, args);
      const trackId = this.track(this.str(args, "track")!);
      const position = Math.round(this.num(args, "position") ?? NaN);
      const count = this.song.trackOrder.length;
      if (!(position >= 1 && position <= count)) throw new MusicError(`position goes from 1 to ${count}`);
      this.write(iv, (tx) => moveTrack(tx, trackId, position - 1));
      iv.other.push(`order of tracks`);
      this.emit();
      return `Tracks now: ${orderedTracks(this.song).map((t, i) => `${i + 1}. ${t.name} (${t.id})`).join(" · ")}. ${this.rev()}`;
    },

    remove_track: (conn, args) => {
      const iv = this.intervention(conn, args);
      const trackId = this.track(this.str(args, "track")!);
      const track = this.song.tracks[trackId]!;
      const ids = Object.values(this.song.notes).filter((n) => n.trackId === trackId).map((n) => n.id);
      this.guard(iv, ids, args);
      this.write(iv, (tx) => removeTrack(tx, trackId));
      iv.removed += ids.length;
      iv.other.push(`removed track ${track.name}`);
      this.emit();
      return `Track ${trackId} "${track.name}" removed, with its ${plural(ids.length, "note")}. The user can undo it in one step. ${this.rev()}`;
    },

    annotate: (conn, args) => {
      const iv = this.intervention(conn, args);
      const song = this.song;
      const text = this.str(args, "text")!.trim();
      if (!text) throw new MusicError("An annotation needs some text");
      const editing = this.str(args, "id", false);
      if (editing) {
        // Rewrite an annotation instead of piling a new one on top (the Severance sessions, 20/10/2026).
        const oldText = this.ownAnnotation(editing).text;
        const rangeText = this.str(args, "range", false);
        const range = rangeText ? resolveRange(song, rangeText, { allowBeyondEnd: true }) : null;
        const tracks = this.tracks(args);
        this.write(iv, (tx) =>
          updateAnnotation(tx, editing, { text, ...(range ? { start: range.start, end: range.end } : {}), ...(tracks ? { trackIds: tracks } : {}) }),
        );
        const a = this.song.annotations[editing]!;
        this.span(iv, a.start, a.end);
        iv.other.push("an annotation");
        this.emit();
        return `Annotation ${editing} rewritten on ${spanText(this.song, a.start, a.end)}: "${text}" (was "${oldText}"). ${this.rev()}`;
      }
      const range = resolveRange(song, this.str(args, "range")!, { allowBeyondEnd: true });
      const trackIds = this.tracks(args) ?? [];
      const id = this.write(iv, (tx) => addAnnotation(tx, { start: range.start, end: range.end, trackIds, text }));
      this.span(iv, range.start, range.end);
      iv.other.push("an annotation");
      this.emit();
      return `Annotation ${id} on ${range.label}: "${text}". ${this.rev()}`;
    },

    remove_annotations: (conn, args) => {
      const iv = this.intervention(conn, args);
      const song = this.song;
      const ids = this.strings(args, "ids") ?? [];
      const rangeText = this.str(args, "range", false);
      if (ids.length === 0 && !rangeText) throw new MusicError("Say which annotations: ids (from get_song_overview), or a range");
      let chosen: string[];
      if (ids.length) {
        for (const id of ids) if (args.the_users !== true || !song.annotations[id]) this.ownAnnotation(id);
        chosen = [...new Set(ids)];
      } else {
        const range = resolveRange(song, rangeText!, { allowBeyondEnd: true });
        chosen = Object.values(song.annotations)
          .filter((a) => a.start >= range.start && a.start < range.end && a.author.by === "ai")
          .map((a) => a.id);
      }
      const kept = rangeText && !ids.length
        ? Object.values(song.annotations).filter((a) => a.author.by === "user").length
        : 0;
      if (chosen.length === 0) return `No annotations of yours there.${kept ? " The user's annotations are theirs: with their ids and the_users true, if they asked for it." : ""}`;
      this.write(iv, (tx) => {
        for (const id of chosen) removeAnnotation(tx, id);
      });
      iv.other.push(plural(chosen.length, "annotation") + " removed");
      this.emit();
      return `Removed ${chosen.join(" ")}.${kept ? " The user's annotations stay: with their ids and the_users true, if they asked for it." : ""} ${this.rev()}`;
    },
  };

  // -------------------------------------------------------------------------
  // Instruments

  /** A palette instrument (Spanish or English, singular or plural), a General MIDI number, or null for drums. */
  private instrument(text: string | undefined): number | null {
    if (text === undefined) return 0;
    const raw = text.trim();
    if (/^\d{1,3}$/.test(raw)) {
      const n = Number(raw);
      if (n > 127) throw new MusicError("General MIDI programs go from 0 to 127");
      return n;
    }
    const key = fold(raw);
    if (/^(drums|percussion|percusion|bateria)$/.test(key)) return null;
    const candidates: { program: number | null; names: string[] }[] = [];
    for (const group of PALETTE) for (const item of group.items) candidates.push({ program: item.program, names: [item.es, item.en] });
    for (const [program, names] of Object.entries(NAMED_PROGRAMS)) candidates.push({ program: Number(program), names: [...names] });
    const stem = (s: string) => fold(s).replace(/(es|s)$/, "");
    const found =
      candidates.find((c) => c.names.some((n) => fold(n) === key)) ??
      candidates.find((c) => c.names.some((n) => stem(n) === stem(raw))) ??
      candidates.find((c) => c.names.some((n) => fold(n).startsWith(key) && key.length >= 3));
    if (!found) throw new MusicError(`'${text}' is not an instrument I know. See list_instruments, or give a General MIDI program number`);
    return found.program;
  }

  private bank(text: string, banks: SoundBankInfo[]): SoundBankInfo {
    const key = fold(text);
    const bank = banks.find((b) => fold(b.id) === key) ?? banks.find((b) => fold(b.name) === key) ?? banks.find((b) => fold(b.id).startsWith(key));
    if (!bank) throw new MusicError(`There is no installed bank '${text}'. ${banks.length ? `Banks: ${banks.map((b) => b.id).join(", ")}` : "The user has not installed any"}`);
    return bank;
  }

  private pluginList(): EnginePlugin[] {
    return (this.options.plugins?.() ?? []).filter((p) => p.instrument);
  }

  /** "plugin / Kontakt 8" → the plugin the engine found (by name, then by the start of it). */
  private plugin(text: string): { id: string; name: string } {
    if (isTransitionsSound(text)) return { ...TRANSITIONS_PLUGIN };
    if (isSamplerSound(text)) return { ...SAMPLER_PLUGIN };
    const key = fold(text.slice(text.indexOf("/") + 1));
    const list = this.pluginList();
    const found = list.find((p) => fold(p.name) === key) ?? list.find((p) => fold(p.name).startsWith(key));
    if (!found) throw new MusicError(list.length ? `There is no instrument plugin '${text.slice(text.indexOf("/") + 1).trim()}'. See list_instruments` : "Four Hands has not found any instrument plugin on this computer yet (Ajustes › Plugins)");
    return { id: found.id, name: found.name };
  }

  /** "Sonatina.sf2 / 1st Violins Sustain" → TrackSound. */
  private sound(text: string): TrackSound {
    const at = text.lastIndexOf("/");
    if (at < 0) throw new MusicError(`A sound is 'bank file / sound name', e.g. 'Sonatina.sf2 / Cello Sustain'`);
    const bank = this.bank(text.slice(0, at).trim(), this.options.banks?.() ?? []);
    const key = fold(text.slice(at + 1));
    const preset = bank.presets.find((p) => fold(p.name) === key) ?? bank.presets.find((p) => fold(p.name).startsWith(key));
    if (!preset) throw new MusicError(`${bank.id} has no sound '${text.slice(at + 1).trim()}'. See list_instruments with bank '${bank.id}'`);
    return { bank: bank.id, program: preset.program, bankMSB: preset.bankMSB, name: preset.name };
  }

  /**
   * "Violines vol 80 pan L25 mute", "Voces to Mix bus send Reverb 25 pre": the track or bus is
   * what comes before the first setting. Parte D: 'to <bus|master>', 'send <bus> <0-100> [pre|post]',
   * 'nosend <bus>'. (Solo is the user's listening tool, not the AI's.)
   */
  private mixLine(text: string): { id: string; changes: MixChanges } {
    const tokens = text.split(/\s+/).filter(Boolean);
    const changes: MixChanges = { sends: [], noSends: [] };
    const KEY = /^(vol|volume|pan|mute|unmute|solo|unsolo|to|send|nosend)$/i;
    const value = (raw: string | undefined, what: string): string => {
      if (raw === undefined) throw new MusicError(`'${what}' needs a value`);
      return raw;
    };
    // Settings are pairs ("vol 70", "pan L30") or words ("mute"); scan for the first one.
    const first = tokens.findIndex((t) => KEY.test(t));
    if (first <= 0) throw new MusicError("write the track or bus first, then 'vol', 'pan', 'mute', 'solo', 'to', 'send' or 'nosend'");
    const id = this.channel(tokens.slice(0, first).join(" "));
    // A bus's name may have spaces ("Mix bus"): the words up to the next setting (or number, for 'send').
    const busName = (from: number, stopAtNumber: boolean): [string, number] => {
      let j = from;
      while (j < tokens.length && !KEY.test(tokens[j]!) && !(stopAtNumber && /^\d+(?:\.\d+)?$/.test(tokens[j]!))) j++;
      const name = tokens.slice(from, j).join(" ").replace(/^["'«]|["'»]$/g, "");
      if (!name) throw new MusicError("which bus?");
      return [name, j];
    };
    for (let i = first; i < tokens.length; i++) {
      const key = tokens[i]!.toLowerCase();
      if (key === "mute" || key === "unmute") {
        changes.mute = key === "mute";
      } else if (key === "solo" || key === "unsolo") {
        changes.solo = key === "solo";
      } else if (key === "vol" || key === "volume") {
        const v = Number(value(tokens[++i], key));
        if (!(v >= 0 && v <= 100)) throw new MusicError("volume goes from 0 to 100");
        changes.volume = v / 100;
      } else if (key === "pan") {
        const raw = value(tokens[++i], key).toUpperCase();
        const m = /^(C|CENTER|CENTRO)$|^([LR])(\d{1,3})$|^([+-]?\d{1,3})$/.exec(raw);
        if (!m) throw new MusicError(`'pan ${raw}' is not a pan (-100 to 100, or L30, R20, C)`);
        const v = m[1] ? 0 : m[2] ? (m[2] === "L" ? -1 : 1) * Number(m[3]) : Number(m[4]);
        if (Math.abs(v) > 100) throw new MusicError("pan goes from -100 (left) to 100 (right)");
        changes.pan = v / 100;
      } else if (key === "to") {
        const [name, j] = busName(i + 1, false);
        changes.to = /^(master|máster)$/i.test(name) ? null : this.bus(name);
        i = j - 1;
      } else if (key === "send") {
        const [name, j] = busName(i + 1, true);
        const v = Number(value(tokens[j], `send ${name}`));
        if (!(v >= 0 && v <= 100)) throw new MusicError("a send goes from 0 to 100 (100: as loud as the channel)");
        const send: { bus: string; level: number; pre?: boolean } = { bus: this.bus(name), level: v / 100 };
        i = j;
        const mode = tokens[i + 1]?.toLowerCase();
        if (mode === "pre" || mode === "post") {
          send.pre = mode === "pre";
          i++;
        }
        changes.sends.push(send);
      } else if (key === "nosend") {
        const [name, j] = busName(i + 1, false);
        changes.noSends.push(this.bus(name));
        i = j - 1;
      } else {
        throw new MusicError(`'${tokens[i]}' is not 'vol', 'pan', 'mute', 'solo', 'to', 'send' or 'nosend'`);
      }
    }
    if (Object.keys(changes).length === 2 && !changes.sends.length && !changes.noSends.length) throw new MusicError("nothing to change");
    return { id, changes };
  }

  /**
   * MA5 (ESTUDIO_EFECTOS_MASTER.md, 5): how much each multiband pressed per band in what was just
   * heard or rendered, so the AI knows how hard it is pushing. Empty without multibands or engine.
   */
  private async multibandLines(): Promise<string> {
    const isDynEq = (x: Insert) => x.kind === "eq" && DYNAMIC_BANDS.some(([b]) => (x.params?.[`${b}Dyn`] ?? 0) >= 0.5);
    // ESTUDIO_DINAMICAS.md, 5: also the dynamic EQ bands and the compressors that listen to notes.
    const found = allInserts(this.song).filter((x) => !x.bypass && (x.kind === "multiband" || isDynEq(x) || (x.kind === "compressor" && x.sidechain)));
    if (!found.length || !this.options.bandStats) return "";
    const stats = await this.options.bandStats(found.map((x) => x.id)).catch(() => null);
    if (!stats) return "";
    const names = ["low", "mid", "high", "air"];
    const lines = found.flatMap((x) => {
      const bands = stats[x.id] ?? [];
      if (!bands.length) return [];
      const where = this.chainName(findInsert(this.song, x.id)!.target);
      const db = (v: number) => `${v > 0.05 ? "+" : ""}${v.toFixed(1)} dB`;
      let parts: string[];
      if (x.kind === "multiband") parts = bands.map((b, i) => `${names[i]} ${b.mean.toFixed(1)} dB (most ${b.max.toFixed(1)})`);
      else if (x.kind === "eq")
        parts = DYNAMIC_BANDS.flatMap(([b, name], i) => ((x.params?.[`${b}Dyn`] ?? 0) >= 0.5 && bands[i] ? [`${name.toLowerCase()} moved ${db(bands[i]!.mean)} on average (furthest ${db(bands[i]!.max)})`] : []));
      else parts = [`reduction ${bands[0]!.mean.toFixed(1)} dB on average (most ${bands[0]!.max.toFixed(1)}) while ${x.sidechain!.from} played`];
      return parts.length ? [`${x.id} ${insertName(x)} on ${where}: ${parts.join(", ")}`] : [];
    });
    return lines.length
      ? `\n\nDynamic effects, while it sounded (a multiband's mean over 3 dB on the Master is pressing hard; a dynamic band that never moves is not needed):\n${lines.join("\n")}`
      : "";
  }

  /** analyze_mix's bars: '37-44' or a section's name. */
  private barsOf(args: Record<string, unknown>): { fromBar?: number | undefined; toBar?: number | undefined } {
    const song = this.options.session().snapshot().song;
    const range = this.str(args, "bars", false);
    if (!range) return {};
    const section = orderedSections(song).find((s) => fold(s.name) === fold(range));
    const m = /^(\d+)\s*(?:[-–]\s*(\d+))?$/.exec(range.trim());
    if (section) return { fromBar: section.startBar, toBar: section.endBar };
    if (m) return { fromBar: Number(m[1]), toBar: Number(m[2] ?? m[1]) };
    throw new MusicError(`'${range}' is not bars ('37-44') nor a section of the song`);
  }

  private mixReportFor(args: Record<string, unknown>): string {
    const song = this.options.session().snapshot().song;
    const target = this.loudnessTarget(args);
    const { fromBar, toBar } = this.barsOf(args);
    return mixReport(song, this.options.analysis?.() ?? null, { target, fromBar, toBar });
  }

  /** analyze_mix's target: one of serie, or the user's own (lufs, true_peak). */
  private loudnessTarget(args: Record<string, unknown>): LoudnessTarget {
    const name = fold(this.str(args, "target", false) ?? "none");
    const key = /stream|spotify|youtube|apple/.test(name) ? "streaming" : /cine|cinema|film|tv|broadcast|ebu|r128/.test(name) ? "cinema" : name === "none" || name === "ninguno" || name === "" ? "none" : null;
    const lufs = this.num(args, "lufs");
    const truePeak = this.num(args, "true_peak");
    if (key === null && lufs === undefined) throw new MusicError(`Unknown target '${this.str(args, "target", false)}': 'streaming', 'cinema' or 'none', or give 'lufs' (and 'true_peak') for the user's own`);
    const base = TARGETS[key ?? "none"]!;
    if (lufs === undefined && truePeak === undefined) return base;
    if (lufs !== undefined && !(lufs <= -5 && lufs >= -40)) throw new MusicError("lufs goes from -40 to -5");
    if (truePeak !== undefined && !(truePeak <= 0 && truePeak >= -6)) throw new MusicError("true_peak goes from -6 to 0 dBTP");
    return { name: "the user's own", lufs: lufs ?? base.lufs ?? -14, truePeak: truePeak ?? base.truePeak ?? -1 };
  }

  /** A bus by id ("b2") or by name ("Voces", "voces", "Voc"). */
  private bus(text: string): string {
    const buses = busList(this.song);
    const t = text.trim();
    if (this.song.buses?.[t]) return t;
    const key = fold(t);
    const exact = buses.filter((b) => fold(b.name) === key);
    const found = exact.length ? exact : buses.filter((b) => key.length > 0 && fold(b.name).startsWith(key));
    if (found.length === 1) return found[0]!.id;
    if (found.length > 1) throw new MusicError(`'${text}' could be several buses (${found.map((b) => `${b.id} ${b.name}`).join(", ")}): use the id`);
    throw new MusicError(`There is no bus '${text}'. ${buses.length ? `Buses: ${buses.map((b) => `${b.id} ${b.name}`).join(", ")}` : "The song has no buses: create one with add_bus"}`);
  }

  /** A track or a bus, by id or name; an exact name wins over the start of one. */
  private channel(text: string): string {
    const t = text.trim();
    if (this.song.tracks[t] || this.song.buses?.[t]) return t;
    const key = fold(t);
    const channels: Array<{ id: string; name: string }> = [...orderedTracks(this.song), ...busList(this.song)];
    const exact = channels.filter((c) => fold(c.name) === key);
    if (exact.length === 1) return exact[0]!.id;
    if (exact.length > 1) throw new MusicError(`'${text}' is the name of several (${exact.map((c) => `${c.id} ${c.name}`).join(", ")}): use the id`);
    try {
      return this.track(t);
    } catch (error) {
      if (busList(this.song).some((b) => key.length > 0 && fold(b.name).startsWith(key))) return this.bus(t);
      throw error;
    }
  }

  private channelName(id: string): string {
    return this.song.tracks[id]?.name ?? this.song.buses?.[id]?.name ?? id;
  }

  // -------------------------------------------------------------------------
  // Insert effects (F2.2 part C)

  /** Tools that may wait for the engine: a plugin effect's parameters. Own effects answer at once. */
  private readonly asyncHandlers: Record<string, (conn: Connection, args: Record<string, unknown>) => Promise<string>> = {
    // F2.4 (ESTUDIO_AUTOMATIZACION.md): mix automation. Asynchronous: a plugin's values are read by the engine.
    automate: async (conn, args) => {
      const iv = this.intervention(conn, args);
      const song = this.song;
      const owner = this.chainTarget(this.str(args, "channel")!);
      const param = await this.laneParam(owner, this.str(args, "parameter")!);
      const base = staticValue(song, owner, param.key);
      const spans: Array<{ from: number; to: number; values: number[]; label: string }> = [];
      let clearAll = false;
      for (const { n, text } of lines(this.str(args, "lines")!)) {
        if (/^(all\s+clear|clear\s+all|todo\s+borrar)$/i.test(text.trim())) {
          clearAll = true;
          continue;
        }
        const m = /^(\S+)\s+(.+)$/.exec(text.trim());
        if (!m) throw new MusicError(`Line ${n} ("${text}"): write '<bars> <value>', '<bars> <from>><to>', '<bars> clear' or 'all clear', e.g. '17-24 -12>-4'`);
        let range;
        try {
          range = resolveRange(song, m[1]!, { allowBeyondEnd: true });
        } catch (error) {
          throw new MusicError(`Line ${n} ("${text}"): ${(error as Error).message}`);
        }
        const spec = m[2]!.trim();
        const values: number[] = [];
        if (!/^(clear|borrar)$/i.test(spec)) {
          const parts = spec.split(">").map((v) => v.trim());
          if (parts.length > 2 || parts.some((v) => !v)) throw new MusicError(`Line ${n} ("${text}"): one value, or two joined by '>'`);
          if (parts.length > 1 && param.steps) throw new MusicError(`Line ${n}: ${param.label} has no values in between: hold one per span, e.g. '17-18 1/8' and '19-20 1/16'`);
          for (const v of parts) {
            const value = await param.read(v);
            if (value === null) throw new MusicError(`Line ${n}: '${v}' is not a value for ${param.label} (${param.hint})`);
            values.push(value);
          }
        }
        spans.push({ from: range.start, to: range.end, values, label: range.label });
      }
      if (!clearAll && spans.length === 0) throw new MusicError("No lines: one span per line, e.g. '17-24 -12>-4'");
      for (let i = 1; i < spans.length; i++)
        for (let j = 0; j < i; j++)
          if (spans[i]!.from < spans[j]!.to && spans[j]!.from < spans[i]!.to) throw new MusicError(`Lines ${j + 1} and ${i + 1} overlap: give each span its own bars`);
      this.write(iv, (tx) => {
        if (clearAll) setAutomation(tx, owner, param.key, []);
        for (const sp of spans) writeAutomation(tx, owner, param.key, sp.from, sp.to, sp.values, base, param.name);
      });
      for (const sp of spans) this.span(iv, sp.from, sp.to, owner !== "master" && !isBusId(owner) ? owner : undefined);
      iv.other.push(`automation of ${this.chainName(owner)}`);
      iv.automated.add(owner);
      this.emit();
      const now = laneText(this.song, owner, param.key);
      return `Automation of ${this.chainName(owner)} · ${laneLabel(this.song, owner, param.key)}: ${now || "none (the static value applies)"}\nBetween points, straight lines; outside them, the first and last values hold.\n${this.rev()}`;
    },

    // F2.4, second part (08/12/2026): measure without playing, then the same report.
    analyze_mix: async (conn, args) => {
      if (args.render !== true) return this.mixReportFor(args) + (await this.multibandLines());
      // What the multibands pressed before this render is not this render's.
      await this.multibandLines();
      if (!this.options.measureMix) throw new MusicError("This copy of Four Hands cannot measure without playing: ask the user to play the song and stop");
      const { fromBar, toBar } = this.barsOf(args);
      // The window says so while the engine is silent (ESTUDIO_MEZCLA_MASTER.md, M4).
      this.measuring = conn.name;
      this.emit();
      let measured: Awaited<ReturnType<NonNullable<AiDeskOptions["measureMix"]>>>;
      try {
        measured = await this.options.measureMix(fromBar !== undefined ? { from: fromBar, to: toBar ?? fromBar } : undefined);
      } finally {
        this.measuring = null;
        this.emit();
      }
      if (!measured.ok) {
        if (measured.error === "playing") throw new MusicError("The user is playing or recording: measuring takes the sound card, so it does not interrupt them. Call analyze_mix without render to read the last playback, or try again when they stop");
        throw new MusicError(`Could not measure without playing (${measured.error})`);
      }
      return this.mixReportFor(args) + (await this.multibandLines());
    },
    // F2.4: the mix to WAV and MP3, as File > Exportar audio does.
    export_audio: async (_conn, args) => {
      if (!this.options.exportAudio) throw new MusicError("This copy of Four Hands cannot export audio");
      const range = this.str(args, "range", false) ?? "song";
      const format = this.str(args, "format", false) ?? "both";
      const quality = this.str(args, "quality", false) ?? "studio";
      if (range !== "song" && range !== "loop") throw new MusicError("range is 'song' or 'loop'");
      if (!["wav", "mp3", "both"].includes(format)) throw new MusicError("format is 'wav', 'mp3' or 'both'");
      if (quality !== "studio" && quality !== "cd") throw new MusicError("quality is 'studio' or 'cd'");
      const wav: WavQuality = quality === "cd" ? { rate: 44100, bits: 16 } : { rate: 48000, bits: 24 };
      // Stems (F2.4, second part): a shortcut or names, read against the song as it is.
      let stems: StemRequest | undefined;
      if (args.stems !== undefined) {
        const ask = args.stems;
        if (typeof ask !== "string" && !(Array.isArray(ask) && ask.every((x) => typeof x === "string"))) throw new MusicError("stems is 'groups', 'tracks', 'sum' or a list of track and bus names");
        const found = resolveStems(this.song, ask as string | string[]);
        if ("unknown" in found) {
          const { tracks, buses } = stemChoices(this.song);
          throw new MusicError(`No track or bus called ${found.unknown.map((n) => `'${n}'`).join(", ")}. Tracks: ${tracks.map((c) => c.name).join(", ") || "none"}. Buses: ${buses.map((c) => c.name).join(", ") || "none"}`);
        }
        if (!found.keys.length) throw new MusicError("No stems to write: the song has no tracks or buses that sound here");
        stems = { keys: found.keys, mix: args.with_mix !== false, quality: wav };
      }
      const folder = this.str(args, "folder", false);
      if (folder && !this.options.app?.()?.exists(folder, true)) throw new MusicError(`There is no folder ${folder}: give the whole path of one that exists`);
      // Stems are WAV at the quality asked for, even when the mix is MP3 only.
      const result = await this.options.exportAudio({ range, wav: format === "mp3" ? null : wav, mp3: format !== "wav", title: this.str(args, "title", false), stems, folder });
      return exportText(result, range, stems ? checkSum(this.song, new Set(stems.keys)) : undefined);
    },

    // 28/12/2026: a track again, with what its plugins hold (session.ts, trackCloned).
    duplicate_track: async (conn, args) => {
      this.intervention(conn, args);
      const trackId = this.track(this.str(args, "track")!);
      const document = this.session.document;
      if (this.song.trackOrder.length >= MAX_TRACKS) throw new MusicError(`The song already has ${MAX_TRACKS} tracks, the most it can have`);
      const content = args.with_content === true;
      await this.session.readPluginStates(trackId);
      if (this.session.document !== document) throw new MusicError("The user opened another song meanwhile");
      if (!this.song.tracks[trackId]) throw new MusicError("The user deleted that track meanwhile");
      // Again: it may have closed while the plugins answered.
      const iv = this.intervention(conn, args);
      const name = this.str(args, "name", false)?.trim();
      const from = this.song.tracks[trackId]!.name;
      const id = this.write(iv, (tx) => cloneTrack(tx, trackId, { ...(name ? { name } : {}), content }));
      this.session.trackCloned(trackId, id);
      const notes = Object.values(this.song.notes).filter((n) => n.trackId === id).map((n) => n.id);
      iv.trackIds.add(id);
      iv.other.push(`track ${this.song.tracks[id]!.name}, a copy of ${from}`);
      this.touched(iv, notes, { added: notes.length });
      const chain = this.song.tracks[id]!.inserts ?? [];
      return `Track ${id} "${this.song.tracks[id]!.name}" created under ${from}, ${content ? "with its music" : "empty"}${this.song.tracks[id]!.plugin ? `, playing ${this.song.tracks[id]!.plugin!.name} with what the original has in it` : ` · ${describeTrack(this.song, id)}`}${chain.length ? ` · effects: ${chainText(chain)}` : ""}. ${this.rev()}`;
    },

    // A4a, A4b, A2: a clip's own tempo and key, whether it follows the song's, its volume and its fades, as in its track's card.
    // SA2 (docs/mcp.md, 6): the sampler of a track, or a new one.
    set_sampler: async (conn, args) => {
      this.intervention(conn, args);
      const trackText = this.str(args, "track", false);
      let trackId = trackText ? this.track(trackText) : null;
      if (trackId && this.song.tracks[trackId]!.kind === "audio") throw new MusicError(`${this.song.tracks[trackId]!.name} is an audio track: leave 'track' out for a new one`);
      if (!trackId && this.song.trackOrder.length >= MAX_TRACKS) throw new MusicError(`The song already has ${MAX_TRACKS} tracks, the most it can have`);
      const changes: SamplerChanges = {};
      const controls: NonNullable<SamplerChanges["controls"]> = {};
      const mode = this.str(args, "mode", false);
      if (mode !== undefined) changes.mode = mode as SamplerChanges["mode"] & string;
      if (args.reverse !== undefined) {
        if (typeof args.reverse !== "boolean") throw new MusicError("reverse is true or false");
        changes.reverse = args.reverse;
      }
      for (const [arg, id] of Object.entries({ start: "start", end: "end", slices: "slices", loop_position: "position", loop_size: "size", tune: "tune", filter: "filter", attack: "attack", release: "release", volume: "volume" } as const)) {
        const v = this.num(args, arg);
        if (v !== undefined) controls[id] = v;
      }
      const root = this.str(args, "root", false);
      if (root !== undefined) {
        controls.root = parsePitch(root);
        changes.rootFrom = "ai";
      }
      const soundText = this.str(args, "sound", false);
      if (!trackId && !soundText) throw new MusicError("Say the 'track' whose sampler changes, or the 'sound' of a new one");
      if (trackId && !isSampler(this.song.tracks[trackId]) && !soundText) throw new MusicError(`${this.song.tracks[trackId]!.name} does not play through a sampler: give it a 'sound' to make it one`);
      if (!soundText && !Object.keys(changes).length && !Object.keys(controls).length) throw new MusicError("Say what to change: sound, mode, root, start, end, reverse, slices, loop_position, loop_size, tune, filter, attack, release or volume");
      const notes: string[] = [];
      let from: SamplerChanges = {};
      let soundName = "";
      if (soundText) {
        const document = this.session.document;
        let source: string | { file: string; name: string };
        const whole = /^p\d+$/i.test(soundText) ? this.clip(soundText).audio : null;
        if (whole) {
          source = { file: whole.file, name: whole.name };
          const kept = Math.min(SAMPLER_SECONDS, whole.length);
          const stretch = clipSource(whole);
          if (stretch.offset >= kept - 0.05) throw new MusicError(`${soundText} starts after the first ${SAMPLER_SECONDS} s of its file, which is all the sampler keeps`);
          const at = (sec: number) => Math.round((Math.min(kept, sec) / kept) * 10000) / 100;
          from = { controls: { start: at(stretch.offset), end: at(stretch.offset + stretch.seconds) }, ...(whole.reverse ? { reverse: true } : {}) };
        } else {
          if (!path.isAbsolute(soundText) && !path.win32.isAbsolute(soundText)) throw new MusicError("'sound' is an audio file's whole path (find_samples says a sample's) or a clip's id, 'p12'");
          source = soundText;
        }
        if (!this.options.samplerSound) throw new MusicError("This copy of Four Hands cannot do that from here");
        const added = await this.options.samplerSound(source);
        if (!added.ok) throw new MusicError(`${added.name} could not be read: ${added.error}. Nothing was changed`);
        if (this.session.document !== document) throw new MusicError("The user opened another song meanwhile. Nothing was changed");
        if (trackId && !this.song.tracks[trackId]) throw new MusicError("The user deleted that track meanwhile");
        const own = soundChanges(added);
        from = { ...own, ...from, controls: { ...own.controls, ...from.controls } };
        soundName = added.name;
        if (added.seconds > SAMPLER_SECONDS) notes.push(`it lasts ${Math.round(added.seconds)} s: the sampler keeps its first ${SAMPLER_SECONDS}`);
      }
      // Again: it may have closed while the file was being read.
      const iv = this.intervention(conn, args);
      const name = this.str(args, "name", false)?.trim() || clipName(soundName);
      trackId = this.write(iv, (tx) => {
        const id = trackId ?? addTrack(tx, { name });
        setSampler(tx, id, { ...from, ...changes, controls: { ...from.controls, ...controls } });
        return id;
      });
      iv.trackIds.add(trackId);
      iv.other.push(`track ${this.song.tracks[trackId]!.name}`);
      this.emit();
      const s = this.song.tracks[trackId]!.sampler!;
      const peaks = s.sound ? await this.options.soundPeaks?.(s.sound.file) : null;
      return [
        `Track ${trackId} "${this.song.tracks[trackId]!.name}", sampler: ${samplerSummary(s)}. ${this.rev()}`,
        ...(peaks ? [`The whole sound: ${shapeText(peaks, s.sound!.seconds)}.`] : []),
        ...(notes.length ? [`Note: ${notes.join("; ")}.`] : []),
      ].join("\n");
    },

    set_clip: async (conn, args) => {
      this.intervention(conn, args);
      const names = args.clips;
      if (!Array.isArray(names) || !names.length || !names.every((x) => typeof x === "string")) throw new MusicError("'clips' is a list of clip ids or names");
      const { bpm, follow_tempo: follow, fit_key: toKey, semitones } = args as Record<string, unknown>;
      if (bpm !== undefined && (typeof bpm !== "number" || !(bpm >= CLIP_BPM_MIN && bpm <= CLIP_BPM_MAX))) throw new MusicError(`bpm is the audio's own tempo, from ${CLIP_BPM_MIN} to ${CLIP_BPM_MAX}`);
      if (follow !== undefined && typeof follow !== "boolean") throw new MusicError("follow_tempo is true or false");
      if (toKey !== undefined && typeof toKey !== "boolean") throw new MusicError("fit_key is true or false");
      if (semitones !== undefined && (!Number.isInteger(semitones) || Math.abs(semitones as number) > CLIP_SEMITONES)) throw new MusicError(`semitones is a whole number from -${CLIP_SEMITONES} to ${CLIP_SEMITONES}`);
      const keyArg = this.str(args, "key", false);
      const key = keyArg === undefined ? undefined : parseKey(keyArg);
      const given: ClipFit = {
        ...(follow === undefined ? {} : { follow }),
        ...(bpm === undefined ? {} : { bpm }),
        ...(toKey === undefined ? {} : { toKey }),
        ...(key === undefined ? {} : { key }),
        ...(semitones === undefined ? {} : { semitones: semitones as number }),
      };
      const { gain_db: gain, fade_in: fadeIn, fade_out: fadeOut } = args as Record<string, unknown>;
      if (gain !== undefined && (typeof gain !== "number" || !(gain >= CLIP_GAIN_MIN && gain <= CLIP_GAIN_MAX))) throw new MusicError(`gain_db is the clip's own volume in dB, from ${CLIP_GAIN_MIN} to ${CLIP_GAIN_MAX}; 0 leaves the audio as it is`);
      for (const [name, x] of [["fade_in", fadeIn], ["fade_out", fadeOut]] as const) if (x !== undefined && (typeof x !== "number" || !(x >= 0))) throw new MusicError(`${name} is a number of seconds; 0 for none`);
      const shape: ClipShaping = {
        ...(gain === undefined ? {} : { gain: gain as number }),
        ...(fadeIn === undefined ? {} : { fadeIn: fadeIn as number }),
        ...(fadeOut === undefined ? {} : { fadeOut: fadeOut as number }),
      };
      const shapes = Object.keys(shape).length > 0;
      const { reverse, reversed_copy_before: before } = args as Record<string, unknown>;
      if (reverse !== undefined && typeof reverse !== "boolean") throw new MusicError("reverse is true (backwards) or false (as it was recorded)");
      if (before !== undefined && typeof before !== "boolean") throw new MusicError("reversed_copy_before is true or false");
      if (!Object.keys(given).length && !shapes && reverse === undefined && !before) throw new MusicError("Say what to change: follow_tempo, bpm, fit_key, key, semitones, gain_db, fade_in, fade_out, reverse or reversed_copy_before");
      const document = this.session.document;
      const clips = names.map((n: string) => this.clip(n));
      const changes: Array<{ id: string; fit: ClipFit }> = [];
      const deaf = { bpm: [] as string[], key: [] as string[] };
      for (const c of clips) {
        const fit: ClipFit = { ...given };
        const needsBpm = follow === true && bpm === undefined && c.audio.bpm === undefined;
        const needsKey = toKey === true && !key && !c.audio.key;
        const file = needsBpm || needsKey ? await this.options.clipFacts?.(c.audio.file, c.audio.name) : undefined;
        if (needsBpm) {
          // What is heard may be half or double: the count nearest to the song's.
          const own = file?.tempo && tempoForSong(file.tempo, bpmAt(this.song, this.song.parts?.[c.id]?.start ?? 0));
          if (own) Object.assign(fit, { bpm: own.bpm, bpmFrom: own.from });
          else deaf.bpm.push(`${c.id} «${c.name}»`);
        }
        if (needsKey) {
          if (file?.key) Object.assign(fit, { key: file.key.key, keyFrom: file.key.from });
          else deaf.key.push(`${c.id} «${c.name}»`);
        }
        changes.push({ id: c.id, fit });
      }
      const missing = [
        ...(deaf.bpm.length ? [`Four Hands hears no beat in ${deaf.bpm.join(", ")}: give 'bpm', the tempo it was recorded at (the other tracks of the same recording have the same one; if not, ask the user)`] : []),
        ...(deaf.key.length ? [`Four Hands hears no clear key in ${deaf.key.join(", ")}: drums need none, so leave them out; for the rest give 'key' (the other tracks of the same recording have the same one; if not, ask the user)`] : []),
      ];
      if (missing.length) throw new MusicError(`${missing.join(". ")}. Nothing was changed`);
      if (this.session.document !== document) throw new MusicError("The user opened another song while the clips were being listened to");
      // Again: it may have closed while a file was being listened to.
      const iv = this.intervention(conn, args);
      const copies = this.write(iv, (tx) => {
        for (const c of changes) if (Object.keys(c.fit).length) setClipFit(tx, [c.id], c.fit);
        // Before the fades: the ones given are for the clip as it stays.
        if (reverse !== undefined) reverseClips(tx, changes.map((c) => c.id), reverse);
        // After the tempo: how long a clip that follows it is heard, and so what fades fit, depends on it.
        if (shapes) setClipShape(tx, changes.map((c) => c.id), shape);
        return before ? reversedBefore(tx, changes.map((c) => c.id)) : [];
      });
      const did = [
        ...(follow === undefined ? [] : [follow ? "following the tempo" : "at their own speed"]),
        ...(toKey === undefined ? [] : [toKey ? "fitted to the key" : "in their own key"]),
        ...(semitones === undefined ? [] : [`${semitones as number} semitones by hand`]),
        ...(gain === undefined ? [] : [`at ${gain as number} dB of their own`]),
        ...(fadeIn === undefined && fadeOut === undefined ? [] : ["with other fades"]),
        ...(reverse === undefined ? [] : [reverse ? "backwards" : "forwards"]),
        ...(copies.length ? ["with a reversed copy before"] : []),
      ];
      iv.other.push(`${plural(changes.length, "audio clip")} ${did.join(", ") || "with another original tempo or key"}`);
      this.emit();
      const now = changes.map((c) => this.song.parts![c.id]!);
      const made = copies.map((id) => this.song.parts![id]!);
      const making = [...now, ...made].some((p) => clipWarp(this.song, p));
      const roomless = before && made.length < now.length ? `${plural(now.length - made.length, "clip")} had no room before for a copy. ` : "";
      return `${clipsText(this.song, now)}. ${made.length ? `Reversed copies before: ${clipsText(this.song, made)}. ` : ""}${roomless}${making ? "The app is adjusting the audio now: until it ends those clips are silent. " : ""}${toKey || semitones ? "The MIDI notes stay where they are: the ones taken out of these clips before no longer match them, and repitch_notes moves them if the user wants it. " : ""}${this.rev()}`;
    },

    // A5b: the notes of an audio clip, as its menu does (ESTUDIO_PISTAS_AUDIO.md, 13.7).
    get_clip_notes: async (conn, args) => {
      const notes = this.options.clipNotes;
      if (!notes) throw new MusicError("This copy of Four Hands cannot read the notes of an audio");
      const kind = this.str(args, "source")!;
      if (!isNotesKind(kind)) throw new MusicError("source is 'voice' (one voice, sung or hummed) or 'instrument'");
      const clip = this.clip(this.str(args, "clip")!);
      // Its own undo step: it would split in two the one of an intervention under way.
      const mine = this.openOf(conn.client);
      if (mine) throw new MusicError(`Your intervention ${mine.id} is open, and these notes are an undo step of their own: call end_intervention first`);
      const { file } = clip.audio;
      const { offset, seconds } = clipSource(clip.audio);
      const document = this.session.document;
      const model = notes.model(kind);
      if (!model.ready) {
        const size = `${Math.round(model.bytes / 1e6)} MB`;
        if (args.download_model !== true)
          throw new MusicError(`The ${kind} model is not on this computer yet. It is one download of ${size}: tell the user, and if they agree call this again with download_model true`);
        const got = await notes.download?.(kind);
        if (!got?.ok) throw new MusicError(got?.cancelled ? "The user stopped the download of the model" : `The model could not be downloaded (${got?.error ?? "not available here"})`);
        if (this.session.document !== document) throw new MusicError("The user opened another song while the model was being downloaded");
      }
      const read = await notes.read(kind, clip.id, file, offset, seconds);
      if (!read.ok) throw new MusicError(read.error === "busy" ? "Four Hands is already reading the notes of a clip: one at a time. Wait for its tracks to appear" : `The notes of ${clip.name} could not be read (${read.error})`);
      if (this.session.document !== document) throw new MusicError("The user opened another song while the clip was being read");
      if (!this.song.parts?.[clip.id]?.audio) throw new MusicError(`The user deleted the clip ${clip.id} while it was being read`);
      const made = notes.commands(this.song, clip.id, offset, read.tracks);
      if (made.commands.length === 0) return `Four Hands heard no notes in ${clip.id} «${clip.name}» with the ${kind} model. Nothing was written.`;
      if (this.song.trackOrder.length + made.commands.length > MAX_TRACKS) throw new MusicError(`The song would have more than ${MAX_TRACKS} tracks, the most it can have`);
      // What the user played or sang is theirs; the history says the AI took it out.
      const ids = document.transact({ actor: ai(conn.client), author: USER, label: made.label }, (tx) => runCommands(tx, made.commands)) as string[];
      const count = (id: string) => Object.values(this.song.notes).filter((n) => n.trackId === id).length;
      return [
        `${plural(made.notes, "note")} of ${clip.id} «${clip.name}» in ${plural(ids.length, "new track")} under it, in one undo step: ${ids.map((id) => `${id} "${this.song.tracks[id]!.name}" (${plural(count(id), "note")})`).join(", ")}. ${this.rev()}`,
        "They are the user's notes: what they played or sang. A model wrote them down and can mishear (an octave off, a missed or extra note, the wrong instrument): read them with read_notes, and ask before correcting them.",
        // Seen in Fran's test (22/12/2026): five clips read, then the tempo changed, and all read again.
        this.song.parts[clip.id]!.audio!.follow
          ? "They are on the beats of the clip, which follows the song's tempo: both go together if it changes."
          : `They were placed at the song's tempo as it is now. The audio keeps its own time and notes keep their bars, so a tempo change moves them apart: if the song is not at the recording's tempo yet, set it before getting the notes of any other clip, and get these again after it. Or make the clip follow the song's tempo (set_clip) and get them again: then they stay together.`,
      ].join("\n");
    },

    list_effect_parameters: async (_conn, args) => {
      const found = this.effect(this.str(args, "effect")!);
      const search = fold(this.str(args, "search", false) ?? "");
      const x = found.insert;
      const head = `Four Hands · ${x.id} ${insertName(x)} on ${this.chainName(found.target)}${x.bypass ? " (bypassed)" : ""}`;
      if (x.kind !== "plugin") {
        const rows = paramDefs(x.kind)
          .filter((d) => !search || fold(d.name).includes(search))
          .map(
            (d) =>
              `${d.name}: ${paramText(d, x.params?.[d.id] ?? d.default)}${d.unit === "on" ? " (on/off)" : d.unit === "choice" ? ` (${(d.choices ?? []).map((c) => c.en).join(" or ")})` : ` (${paramText(d, d.min)} to ${paramText(d, d.max)})`}`,
          );
        return [head, ...curveLines(x), ...rows].join("\n");
      }
      const params = await this.options.effectParams?.(x.id);
      if (!params) throw new MusicError("The audio engine is not running or has not loaded this plugin yet: ask the user to play the song once, then try again");
      const rows = params.filter((p) => !search || fold(p.name).includes(search));
      const shown = rows.slice(0, 120).map((p) => `${p.name}: ${p.text}${p.label && !p.text.endsWith(p.label) ? ` ${p.label}` : ""}`);
      return [head, `${rows.length} of ${params.length} parameters${rows.length > 120 ? " (first 120: narrow with search)" : ""}:`, ...shown].join("\n");
    },

    set_effect: async (conn, args) => {
      const iv = this.intervention(conn, args);
      const found = this.effect(this.str(args, "effect")!);
      const x = found.insert;
      const text = this.str(args, "settings")!;
      if (x.kind !== "plugin") {
        const own = this.ownSettings(x.kind, text);
        this.write(iv, (tx) =>
          updateInsert(tx, x.id, { params: own.params, ...(own.bypass === undefined ? {} : { bypass: own.bypass }), ...(own.name === undefined ? {} : { name: own.name }), ...(own.sidechain === undefined ? {} : { sidechain: own.sidechain }), ...(own.curves === undefined ? {} : { curves: own.curves }) }),
        );
        iv.other.push(`effects of ${this.chainName(found.target)}`);
        this.emit();
        return `${x.id} ${effectText(findInsert(this.song, x.id)!.insert)}\n${this.rev()}`;
      }
      // A plugin: each line names one of its parameters; the engine reads the value text.
      const params = await this.options.effectParams?.(x.id);
      if (!params) throw new MusicError("The audio engine is not running or has not loaded this plugin yet: ask the user to play the song once, then try again");
      let bypass: boolean | undefined;
      let rename: string | undefined;
      const wanted: Array<{ p: EffectParam; text: string }> = [];
      for (const { n, text: line } of lines(text)) {
        const [name, value] = splitSetting(line, n);
        if (fold(name) === "bypass") {
          bypass = onOff(value, n);
          continue;
        }
        if (fold(name) === "name" || fold(name) === "nombre") {
          rename = value.replace(/^["'«]|["'»]$/g, "");
          continue;
        }
        const key = fold(name);
        const p = params.find((q) => fold(q.name) === key) ?? params.find((q) => fold(q.name).startsWith(key));
        if (!p) throw new MusicError(`Line ${n}: ${insertName(x)} has no parameter '${name}'. See list_effect_parameters`);
        wanted.push({ p, text: value });
      }
      const changes: Record<string, { value: number; base: number }> = {};
      const after: string[] = [];
      const refused: string[] = [];
      for (const { p, text: value } of wanted) {
        const r = await this.options.setEffectParam?.(x.id, p.index, value);
        if (!r?.ok) {
          refused.push(`'${p.name}: ${value}' (${r?.range ? `it goes from ${r.range}` : `it reads '${p.text}' now: write it the same way`})`);
          continue;
        }
        changes[String(p.index)] = { value: r.value, base: p.value };
        after.push(`${p.name}: ${r.text}`);
      }
      if (refused.length && !after.length && bypass === undefined && rename === undefined) throw new MusicError(`${insertName(x)} did not take ${refused.join(", ")}`);
      // In the song too, so it is undone in one step and kept with the song: also what it did take
      // when another line was refused, for the plugin already has it.
      if (Object.keys(changes).length || bypass !== undefined || rename !== undefined) {
        this.write(iv, (tx) => updateInsert(tx, x.id, { ...(Object.keys(changes).length ? { pluginParams: changes } : {}), ...(bypass === undefined ? {} : { bypass }), ...(rename === undefined ? {} : { name: rename }) }));
        iv.other.push(`effects of ${this.chainName(found.target)}`);
        this.emit();
      }
      if (bypass !== undefined) after.push(`bypass: ${bypass ? "on" : "off"}`);
      if (rename !== undefined) after.push(rename ? `name: "${rename}"` : "name removed");
      return `${x.id} ${insertName(x)}: ${after.join(" · ") || "nothing changed"}${refused.length ? `\nIt did not take ${refused.join(", ")}` : ""}\n${this.rev()}`;
    },
  };

  /** The tools that act on the app besides the song. Their closures read the desk as they are called. */
  private readonly appHandlers = appTools({
    app: () => this.options.app?.(),
    session: () => this.session,
    track: (text) => this.track(text),
    part: (text) => this.part(text).id,
    channel: (text) => this.chainTarget(text),
    author: (client) => ai(client),
    noneOpen: (client, why, anyone) => {
      const mine = this.openOf(client);
      if (mine) throw new MusicError(`Your intervention ${mine.id} is open, and ${why}: call end_intervention first`);
      const other = anyone ? [...this.interventions.values()].find((iv) => !iv.closed) : undefined;
      if (other) throw new MusicError(`${this.nameOf(other.owner)} is writing now («${other.description}»), and ${why}: wait until it ends`);
    },
    label: (key, params) => this.options.label?.(key, params) ?? key,
    aiName: (client) => this.nameOf(client),
    maxTracks: MAX_TRACKS,
  });

  /** "master", or a track or bus by id or name. */
  private chainTarget(text: string): ChainTarget {
    return /^(master|máster)$/i.test(text.trim()) ? "master" : this.channel(text);
  }

  private chainName(target: ChainTarget): string {
    if (target === "master") return "the Master";
    if (isBusId(target)) return `the bus ${this.song.buses?.[target]?.name ?? target} (${target})`;
    return `${this.song.tracks[target]?.name ?? target} (${target})`;
  }

  /**
   * What `automate` moves on a channel: 'vol', 'pan', 'send <bus>', '<effect>: <parameter>' (by
   * the effect's id or name) or 'instrument: <parameter>'; its key, and how to read a value for it.
   */
  private async laneParam(owner: ChainTarget, text: string): Promise<{ key: string; label: string; hint: string; name?: string; steps?: boolean; read: (v: string) => Promise<number | null> }> {
    const t = text.trim();
    const dbValue = async (v: string) => {
      const x = v.toLowerCase().replace(/db$/, "").trim().replace("−", "-").replace(",", ".");
      if (x === "-inf" || x === "-∞" || x === "off") return SILENCE_DB;
      if (!/^[-+]?\d+(\.\d+)?$/.test(x)) return null;
      return Math.max(SILENCE_DB, Math.min(0, Number(x)));
    };
    if (/^(vol|volume|volumen|fader)$/i.test(t)) return { key: "vol", label: "the volume", hint: "dB, e.g. -12, 0 at most, -inf for silence", read: dbValue };
    if (/^(pan|balance|paneo)$/i.test(t)) {
      if (owner === "master") throw new MusicError("The Master has no balance to automate");
      return { key: "pan", label: "the balance", hint: "C, L30, R30", read: async (v) => parsePan(v) };
    }
    const send = /^(?:send|envío|envio)\s+(.+)$/i.exec(t);
    if (send) {
      if (owner === "master") throw new MusicError("The Master has no sends");
      const bus = this.bus(send[1]!);
      const ch = this.song.tracks[owner] ?? this.song.buses?.[owner];
      if (!ch?.sends?.some((s) => s.bus === bus)) throw new MusicError(`${this.chainName(owner)} has no send to ${this.song.buses?.[bus]?.name ?? bus}: add it with set_mix first`);
      return { key: `send:${bus}`, label: `the send to ${this.song.buses?.[bus]?.name}`, hint: "dB, e.g. -12, 0 at most, -inf to close it", read: dbValue };
    }
    const m = /^([^:]+):\s*(.+)$/.exec(t);
    if (!m) throw new MusicError(`'${t}': write 'vol', 'pan', 'send <bus>', '<effect>: <parameter>' (e.g. 'x4: High cut freq') or 'instrument: <parameter>'`);
    const name = m[2]!.trim();
    if (/^(instrument|instrumento)$/i.test(m[1]!.trim())) {
      if (owner === "master" || isBusId(owner) || this.song.tracks[owner]?.output !== "plugin") throw new MusicError("Only a track played by a plugin has instrument parameters");
      if (isSampler(this.song.tracks[owner])) {
        // Its controls are the song's: no need to ask the engine.
        const mine = SAMPLER_CONTROLS.filter((c) => c.moves);
        const c = mine.find((x) => fold(x.name) === fold(name)) ?? mine.find((x) => fold(x.name).startsWith(fold(name)));
        if (!c) throw new MusicError(`The sampler's '${name}' cannot be automated. These can: ${mine.map((x) => x.name).join(", ")}`);
        const read = (v: string): number | null => {
          const n = readValue(v.replace(/\s*(st|semitones?|%)$/i, ""), c.unit);
          return n === null || n < c.min || n > c.max ? null : samplerToTravel(c.id, n);
        };
        return { key: `inst:#${c.index}`, label: `the sampler's ${c.name}`, name: c.name, hint: `from ${samplerText(c.id, c.min)} to ${samplerText(c.id, c.max)}`, read: async (v) => read(v) };
      }
      const params = await this.options.instrumentParams?.(owner);
      if (!params) throw new MusicError("The audio engine is not running or has not loaded this instrument yet: ask the user to play the song once, then try again");
      const p = params.find((q) => fold(q.name) === fold(name)) ?? params.find((q) => fold(q.name).startsWith(fold(name)));
      if (!p) throw new MusicError(`The instrument has no parameter '${name}'. Some of them: ${params.slice(0, 30).map((q) => q.name).join(", ")}`);
      return { key: `inst:#${p.index}`, label: p.name, hint: `as the plugin writes it, e.g. '${p.text}${p.label ? ` ${p.label}` : ""}'`, name: p.name, read: (v) => this.options.paramValue?.({ trackId: owner }, p.index, v) ?? Promise.resolve(null) };
    }
    const found = this.effectOn(owner, m[1]!.trim());
    const x = found.insert;
    if (x.kind !== "plugin") {
      const defs = paramDefs(x.kind);
      const def = defs.find((d) => fold(d.name) === fold(name) || fold(d.id) === fold(name)) ?? defs.find((d) => fold(d.name).startsWith(fold(name)));
      if (!def) throw new MusicError(`The ${OWN_EFFECTS[x.kind].name.en} has no '${name}'. Its parameters: ${defs.map((d) => d.name).join(", ")}`);
      return { key: `fx:${x.id}:${def.id}`, label: `${insertName(x)}: ${def.name}`, hint: `e.g. '${paramText(def, def.default)}'`, steps: x.kind === "curves" && def.unit === "choice", read: async (v) => parseParamValue(def, v) };
    }
    const params = await this.options.effectParams?.(x.id);
    if (!params) throw new MusicError("The audio engine is not running or has not loaded this plugin yet: ask the user to play the song once, then try again");
    const p = params.find((q) => fold(q.name) === fold(name)) ?? params.find((q) => fold(q.name).startsWith(fold(name)));
    if (!p) throw new MusicError(`${insertName(x)} has no parameter '${name}'. See list_effect_parameters`);
    return { key: `fx:${x.id}:#${p.index}`, label: `${insertName(x)}: ${p.name}`, hint: `as the plugin writes it, e.g. '${p.text}${p.label ? ` ${p.label}` : ""}'`, name: p.name, read: (v) => this.options.paramValue?.({ insertId: x.id }, p.index, v) ?? Promise.resolve(null) };
  }

  /** An effect on that channel, by id or by name. */
  private effectOn(owner: ChainTarget, text: string): { target: ChainTarget; index: number; insert: Insert } {
    const byId = findInsert(this.song, text);
    if (byId) {
      if (byId.target !== owner) throw new MusicError(`${text} is on ${this.chainName(byId.target)}, not on ${this.chainName(owner)}`);
      return byId;
    }
    const chain = chainOf(this.song, owner);
    const key = fold(text);
    const hits = chain.filter((x) => fold(insertName(x)) === key || fold(kindName(x)) === key);
    const list = hits.length ? hits : chain.filter((x) => fold(insertName(x)).startsWith(key));
    if (list.length === 1) return findInsert(this.song, list[0]!.id)!;
    if (list.length > 1) throw new MusicError(`'${text}' could be several effects (${list.map((x) => `${x.id} ${insertName(x)}`).join(", ")}): use the id`);
    throw new MusicError(`${this.chainName(owner)} has no effect '${text}'. The overview lists each channel's effects with their ids`);
  }

  private effect(text: string): { target: ChainTarget; index: number; insert: Insert } {
    const found = findInsert(this.song, text.trim());
    if (!found) throw new MusicError(`There is no effect ${text.trim()}. The overview lists each track's effects with their ids`);
    return found;
  }

  /** 'eq', 'compressor', 'limiter' (also in Spanish), or a plugin effect by name. */
  private effectSpec(text: string): InsertSpec {
    const key = fold(text);
    const own: Record<string, Exclude<InsertKind, "plugin">> = {
      eq: "eq",
      ecualizador: "eq",
      equalizer: "eq",
      compressor: "compressor",
      compresor: "compressor",
      limiter: "limiter",
      limitador: "limiter",
      reverb: "reverb",
      reverberacion: "reverb",
      delay: "delay",
      eco: "delay",
      // ESTUDIO_EFECTOS_MASTER.md (MA2–MA4).
      multiband: "multiband",
      "multiband compressor": "multiband",
      multibanda: "multiband",
      "compresor multibanda": "multiband",
      width: "width",
      "stereo width": "width",
      imager: "width",
      "imagen estereo": "width",
      saturation: "saturation",
      saturacion: "saturation",
      saturator: "saturation",
      curves: "curves",
      curvas: "curves",
    };
    if (own[key]) return { kind: own[key] };
    const list = (this.options.plugins?.() ?? []).filter((p) => !p.instrument);
    const found = list.find((p) => fold(p.name) === key) ?? list.find((p) => fold(p.name).startsWith(key));
    if (!found) throw new MusicError(list.length ? `There is no effect '${text.trim()}': one of Four Hands' own (${OWN_KINDS.join(", ")}), or a plugin effect from list_instruments` : `'${text.trim()}' is not one of Four Hands' own effects (${OWN_KINDS.join(", ")}), and Four Hands has not found plugin effects on this computer yet (Ajustes › Plugins)`);
    return { kind: "plugin", plugin: { id: found.id, name: found.name } };
  }

  /** Lines 'Threshold: -24 dB' for an own effect: its parameters (and bypass). */
  private ownSettings(kind: Exclude<InsertKind, "plugin">, text: string): { params: Record<string, number>; bypass?: boolean; name?: string; sidechain?: Sidechain | null; curves?: Partial<Record<CurveModule, CurvePoint[] | null>> } {
    const defs = paramDefs(kind);
    const params: Record<string, number> = {};
    let bypass: boolean | undefined;
    let rename: string | undefined;
    let sidechain: Sidechain | null | undefined;
    let curves: Partial<Record<CurveModule, CurvePoint[] | null>> | undefined;
    for (const { n, text: line } of lines(text)) {
      const [name, value] = splitSetting(line, n);
      const key = fold(name);
      if (key === "bypass") {
        bypass = onOff(value, n);
        continue;
      }
      // DI3 (ESTUDIO_DINAMICAS.md, 4.2): "Listen to: Violin" (its notes) or "Listen to: own".
      if (key === "listen to" || key === "sidechain" || key === "escucha") {
        if (!SIDECHAIN_KINDS.includes(kind)) throw new MusicError(`Line ${n}: only a compressor or an EQ, or Curves, can listen to another track`);
        // FX3: "Listen to: Drums, note C1": only that note of the track (the kick of a kit).
        const one = kind === "curves" ? /^(.+?),?\s+(?:only )?(?:note|nota)\s+(\S+)$/i.exec(value) : null;
        const whose = (one?.[1] ?? value).replace(/^(the )?notes of |^notas de /i, "");
        const v = fold(whose);
        sidechain = ["own", "off", "none", "self", "propia"].includes(v) ? null : { from: this.track(whose), by: "notes", ...(one ? { note: /^\d+$/.test(one[2]!) ? Number(one[2]) : parsePitch(one[2]!) } : {}) };
        continue;
      }
      // FX3: "Volume curve: pump", "Time curve: 0 0%, 1 50%", "Filter curve: none".
      const drawn = kind === "curves" ? CURVE_MODULES.find((m) => key === m || key === `${m} curve`) : undefined;
      if (drawn) {
        const points = parseCurve(drawn, value);
        (curves ??= {})[drawn] = points.length ? points : null;
        continue;
      }
      if (key === "name" || key === "nombre") {
        rename = value.replace(/^["'«]|["'»]$/g, "");
        continue;
      }
      const def = defs.find((d) => fold(d.name) === key || fold(d.id) === key) ?? defs.find((d) => fold(d.name).startsWith(key));
      if (!def) throw new MusicError(`Line ${n}: the ${OWN_EFFECTS[kind].name.en} has no '${name}'. Its parameters: ${defs.map((d) => d.name).join(", ")}`);
      if (def.unit === "on") {
        params[def.id] = onOff(value, n) ? 1 : 0;
        continue;
      }
      // The delay's note value: "1/8 dotted", "1/4 triplet", "1/16"; a choice by its name ("Tube").
      const v =
        def.unit === "note" || def.unit === "choice" ? parseParamValue(def, value) : def.unit === "%" ? readValue(value.replace(/\s*%$/, ""), def.unit) : readValue(value, def.unit);
      if (v === null)
        throw new MusicError(
          def.unit === "note"
            ? `Line ${n}: '${value}' is not a note value. Use one of: ${NOTE_VALUES.map((x) => x.en).join(", ")}`
            : def.unit === "choice"
              ? `Line ${n}: ${def.name} is one of: ${(def.choices ?? []).map((c) => c.en).join(", ")}`
              : `Line ${n}: '${value}' is not a value for ${def.name} (${paramText(def, def.min)} to ${paramText(def, def.max)})`,
        );
      if (v < def.min - 1e-9 || v > def.max + 1e-9) throw new MusicError(`Line ${n}: ${def.name} goes from ${paramText(def, def.min)} to ${paramText(def, def.max)}`);
      params[def.id] = v;
    }
    return { params, ...(bypass === undefined ? {} : { bypass }), ...(rename === undefined ? {} : { name: rename }), ...(sidechain === undefined ? {} : { sidechain }), ...(curves === undefined ? {} : { curves }) };
  }

  dispose(): void {
    this.unsubscribe();
    for (const iv of this.interventions.values()) this.clearTimer(iv.timer);
    if (this.reading) this.clearTimer(this.reading.timer);
  }
}

/** "plugin / Kontakt 8" chooses a plugin; anything else with a slash is a bank's sound. */
function isPluginSound(text: string): boolean {
  return /^\s*plugins?\s*\//i.test(text) || isTransitionsSound(text) || isSamplerSound(text);
}

/** SA2: "Sampler", empty until set_sampler gives it a sound. */
function isSamplerSound(text: string): boolean {
  return /^(?:[^/]*\/)?\s*sampler\s*$/i.test(text);
}

/** FX2: "Transitions", with or without who makes it before a slash. */
function isTransitionsSound(text: string): boolean {
  return /^(?:[^/]*\/)?\s*(?:transitions|transiciones)\s*$/i.test(text);
}

const READ_TOOLS = new Set(["find_samples", "get_settings", "list_effect_parameters", "get_song_overview", "get_user_context", "read_notes", "analyze", "get_changes_since", "get_history", "summarize", "list_instruments", "get_levels", "list_skills", "load_skill", "point_to"]);
const NOT_READING_THE_SONG = new Set(["get_settings", "point_to", "list_skills", "load_skill"]);

/** "Threshold: -24 dB" → ["Threshold", "-24 dB"]; also "Threshold = -24" and "threshold -24". */
function splitSetting(line: string, n: number): [string, string] {
  // "Ratio: 4:1" and "ratio 4:1": the name does not end in a digit before its colon.
  const t = line.trim();
  const m = /^(.*?[^\d\s])\s*[:=]\s*(.+)$/.exec(t) ?? /^(.*\D)\s+([-+−]?\d.*)$/.exec(t) ?? /^(.+?)\s+(on|off|true|false|yes|no|s[ií])$/i.exec(t);
  if (!m) throw new MusicError(`Line ${n} ("${line}"): write 'name: value', e.g. 'Threshold: -24 dB'`);
  return [m[1]!.trim().replace(/\s*[:=]$/, ""), m[2]!.trim()];
}

function onOff(value: string, n: number): boolean {
  const v = fold(value);
  if (["on", "true", "yes", "si", "1", "activo", "activado"].includes(v)) return true;
  if (["off", "false", "no", "0", "inactivo", "desactivado"].includes(v)) return false;
  throw new MusicError(`Line ${n}: '${value}' is not on or off`);
}

/** "-24 dB", "2,5 kHz", "4:1", "5 ms", "90" → a number in the parameter's unit (Hz, dB, ms…). */
function readValue(text: string, unit: string): number | null {
  const t = text.trim().toLowerCase().replace("−", "-").replace(",", ".");
  const m = /^([-+]?\d+(?:\.\d+)?)\s*(khz|hz|dbtp|db|ms|s|:1|bits?)?$/.exec(t);
  if (!m) return null;
  let v = Number(m[1]);
  if (m[2] === "khz") v *= 1000;
  if (m[2] === "s" && unit === "ms") v *= 1000;
  return Number.isFinite(v) ? v : null;
}

function formatPitch(pitch: number): string {
  const names = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"];
  return `${names[pitch % 12]}${Math.floor(pitch / 12) - 1}`;
}

/** Palette index of a colour named by the AI (English or Spanish). */
function colorIndex(text: string): number {
  const i = trackColorByName(text);
  if (i === null) throw new MusicError(`There is no colour '${text}'. Colours: ${TRACK_PALETTE.map((c) => c.id).join(", ")}`);
  return i;
}

function describeTrack(song: Song, id: string): string {
  const t = song.tracks[id]!;
  const parts = [t.name];
  if (isTransitions(t)) parts.push(transitionsText());
  else if (isSampler(t)) parts.push(`Sampler: ${samplerSummary(t.sampler)}`);
  else if (t.sound) parts.push(`sound "${t.sound.name}" from ${t.sound.bank}`);
  else if (t.program === null || t.channel === 9) parts.push("drums");
  else parts.push(`program ${t.program}`);
  parts.push(`volume ${Math.round(t.volume * 100)}`, `pan ${Math.round(t.pan * 100)}`, `color ${trackColorId(t.color)}`);
  return parts.join(" · ");
}

/** F2.4: export_audio's answer, or why not (in words the AI can pass on). */
export function exportText(result: ExportResult, range: "song" | "loop", sum?: SumCheck): string {
  if (result.cancelled) throw new MusicError("The user cancelled the export. Nothing was written");
  if (!result.ok) {
    const why = result.error ?? "unknown error";
    if (/not running/.test(why)) throw new MusicError("The audio engine is not running: ask the user to play the song once (it starts the engine), then try again");
    if (/plugins still loading|sounds/.test(why)) throw new MusicError(`The audio engine is still loading (${why}): try again in a few seconds`);
    if (/empty/.test(why)) throw new MusicError(range === "loop" ? "There is no loop set: ask the user to set one, or export the song" : "The song has no notes: nothing to export");
    throw new MusicError(`The export failed: ${why}. Nothing was written`);
  }
  const mb = (b: number) => `${(b / 1_000_000).toFixed(1)} MB`;
  const whole = Math.round(result.seconds);
  const length = `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, "0")}`;
  return [
    `Exported the ${range === "loop" ? "loop" : "whole song"} (${length} with the tail):`,
    ...result.files.map((f) => `- ${f.path} (${f.format === "wav" ? "WAV" : "MP3 320 kbps"}, ${mb(f.bytes)})`),
    ...(result.files.length ? [`Integrated loudness ${result.lufs.toFixed(1)} LUFS, true peak ${result.truePeak.toFixed(1)} dBTP. Not normalised.`] : []),
    ...(result.stems ? stemsText(result.stems, sum) : []),
  ].join("\n");
}

/** The stems' part of export_audio's answer: where, each with its loudness, and whether they add up. */
function stemsText(stems: ExportedStems, sum: SumCheck | undefined): string[] {
  const written = stems.files.filter((f) => !f.silent);
  const silent = stems.files.filter((f) => f.silent);
  const why =
    !sum || sum.sums
      ? `They add up to the mix before the Master${stems.residual !== null ? ` (largest difference ${stems.residual.toFixed(1)} dB)` : ""}.`
      : sum.reason === "twice"
        ? `They do not add up to the mix: ${sum.inner} also sounds inside ${sum.outer}.`
        : sum.reason === "missing"
          ? `They do not add up to the mix: ${sum.name} is in no stem.`
          : sum.reason === "changed"
            ? `They do not add up to the mix exactly: ${sum.bus} changes the sound after the stems (its effects or fader), as with any group stems.`
            : "";
  return [
    `${written.length} stems (WAV, lined up from the start, without the Master's effects) in ${stems.folder}:`,
    ...written.map((f) => `- ${f.path.split(/[\\/]/).pop()}: ${f.lufs !== null ? `${f.lufs.toFixed(1)} LUFS, ` : ""}peak ${f.peak.toFixed(1)} dBFS`),
    ...(silent.length ? [`Not written (they never sounded): ${silent.map((f) => f.name).join(", ")}.`] : []),
    why,
  ];
}

/** A fader 0–1 in dB for automation (silence at SILENCE_DB). */
function staticDb(volume: number): number {
  const cc = Math.round(Math.max(0, Math.min(1, volume)) * 127);
  return cc === 0 ? SILENCE_DB : 40 * Math.log10(cc / 127);
}
/** A send level 0–1 in dB. */
function levelToDb(level: number): number {
  return level <= 0 ? SILENCE_DB : Math.max(SILENCE_DB, 20 * Math.log10(level));
}
