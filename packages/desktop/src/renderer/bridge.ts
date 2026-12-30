/**
 * The window's door to the main process (exposed by the preload as `window.fh`), plus an in-page
 * stand-in that runs the core directly, for the browser harness and the interface tests.
 */
import type { CurveSlices } from "./roll/curve-scope.js";
import type { EngineBusMix, EngineInsert, EngineLevels, EngineLoad, EngineRouting, EngineStrip } from "../shared/mix.js";
import type { PluginParam, StripsInfo } from "../shared/automatable.js";
import { ENGINE_OFF, type EngineLoadResult, type EngineMidiEvent, type EnginePlugin, type EngineTransportPoint, type EngineAutomationLane, type EnginePlan, type EnginePlay, type EnginePlayhead, type EnginePluginList, type EngineScanProgress, type EngineSoundsResult, type EngineStatus, type PluginFolders, DEFAULT_PROTECTION, type ProtectionLevel, DEFAULT_OUTPUT, type OutputSetting, type OutputsInfo } from "../shared/engine.js";
import { NO_SOUND_PREFS, type SoundPrefs } from "../shared/sound-catalog.js";
import { type LibraryCard, type LibraryCatalog, cleanCard } from "../shared/library-cards.js";
import { SongDocument, USER, runCommands, type Song } from "@fourhands/core";
import { checkSum, stemChoices, stemFileName, stemsFolderName, type StemKey } from "../shared/stems.js";
import type { ReferencesWindowState } from "../shared/references.js";
import { harnessReferenceSeed } from "./harness-references.js";
import type { ReferenceAction } from "./references-store.js";
import { type PreviewRequest, type Sample, type SamplesChange, type SamplesState } from "../shared/samples.js";
import type { WindowAskKind } from "../shared/ai-control.js";
import type { FreezeRequest, FreezeResult } from "../shared/freeze.js";
import type { ExportDefaults, ExportPlan, ExportProgress, ExportRangeKind, ExportRequest, ExportResult, ExportedStem } from "../shared/export.js";
import { type AddedAudio, type AudioProgress, type AiApply, type AiState, type AiTone, DEFAULT_AI_APPLY, DEFAULT_AI_TONE, type FileState, type FolderKind, type Folders, type MenuAction, type ToolKind, NO_AI, type PatchMessage, type Reply, type Request, type SkillCardInfo, type SkillImportResult, type Snapshot, type SoundBankInfo, type ViewInfo, type NotesModelState, type NotesWorking, undoStateOf } from "../shared/protocol.js";
import type { NotesKind, ReadNotesResult } from "../shared/heard.js";
import { type FileFacts, type FitState, type FitWanted, tempoInName } from "../shared/clip-fit.js";
import { fileKey, keyInName } from "../shared/clip-key.js";
import { type AddedSound, SAMPLER_INSTRUMENT, type SoundSource } from "../shared/sampler.js";

export interface AppInfo {
  soundFont: string | null;
  locale: string;
  platform: string;
  versions: Record<string, string>;
}

export interface Bridge {
  info(): Promise<AppInfo>;
  snapshot(): Promise<Snapshot>;
  request(request: Request): Promise<Reply>;
  onPatch(listener: (message: PatchMessage) => void): () => void;
  onFile(listener: (state: FileState) => void): () => void;
  onReload(listener: () => void): () => void;
  onMenu(listener: (action: MenuAction) => void): () => void;
  soundFont(): Promise<ArrayBuffer | null>;
  log(entry: Record<string, unknown>): void;
  /** Sound banks the user installed (not the default one). */
  sounds(): Promise<SoundBankInfo[]>;
  soundBank(id: string): Promise<ArrayBuffer | null>;
  onSoundsChanged(listener: () => void): () => void;
  openSoundsFolder(): void;
  /** Copies dropped files into the sounds folder; gives the names copied. */
  importSounds(files: File[]): Promise<string[]>;
  openLink(url: string): void;
  /** The AI (H3): who is connected, reading, writing or pointing. */
  ai(): Promise<AiState>;
  onAiState(listener: (state: AiState) => void): () => void;
  /** "Cerrar intervención". */
  closeIntervention(id: string): void;
  /** The user went to (or dismissed) the AI's mark. */
  markSeen(id: string): void;
  /** What the user sees, for the AI's get_user_context. */
  viewInfo(info: ViewInfo): void;
  /** "Cómo conectarla": hands the extension to Claude Desktop. */
  connectClaude(): void;
  /** Ctrl+S: saves now, or asks where if the song still has its provisional name. */
  save(): void;
  /** Skills de la IA: every skill, on or off. */
  skills(): Promise<SkillCardInfo[]>;
  setSkillEnabled(name: string, on: boolean): Promise<SkillCardInfo[]>;
  /** Unpacks dropped skill ZIPs into the user's skills folder. */
  importSkills(files: File[]): Promise<SkillImportResult>;
  /** "Importar ZIP…": the system's open dialog, then the same import. */
  pickSkills(): Promise<SkillImportResult>;
  openSkillsFolder(): void;
  /** "Con / Sin": the song as it was before the last AI intervention (null if there is none to compare). */
  songBefore(): Promise<Song | null>;
  /** Tu IA > Opiniones: how the AI gives its opinions. */
  aiTone(): Promise<AiTone>;
  setAiTone(tone: AiTone): Promise<AiTone>;
  /** Tu IA > Lo que escribe (H4). */
  aiApply(): Promise<AiApply>;
  setAiApply(mode: AiApply): Promise<AiApply>;
  /** MIDI out (H4): the port chosen for the tracks that sound in another program. */
  midiOutPort(): Promise<string | null>;
  setMidiOutPort(name: string | null): Promise<string | null>;
  /** File > Export MIDI (to drag into the DAW and get its tracks with their names). */
  exportMidi(): void;
  /** The native engine (phase 2, test S2). */
  engineStatus(): Promise<EngineStatus>;
  onEngineStatus(listener: (status: EngineStatus) => void): () => void;
  /** The plugins the engine knows; `scan` looks for them on the computer first (slow). */
  enginePlugins(scan: boolean): Promise<EnginePluginList>;
  onEngineScanning(listener: (p: EngineScanProgress) => void): () => void;
  /** Loads a plugin into a slot; with the track, what it had loaded in this song comes back (F2.1). */
  engineLoad(slot: number, id: string, trackId?: string): Promise<EngineLoadResult>;
  /** The sampler in a slot: its sound (null: the one it has) and its controls. Resolves when it plays them. */
  engineSampler(slot: number, file: string | null, controls: Record<string, number>): Promise<{ ok: true } | { ok: false; error: string }>;
  /** Opens the plugin's own window. False if it has none (or is not loaded). */
  engineShow(slot: number): Promise<boolean>;
  /** Lets go of the instrument in a slot nobody uses any more. */
  engineUnload(slot: number): void;
  engineMidi(events: EngineMidiEvent[]): void;
  enginePanic(): void;
  /**
   * F2.1: loads a sound bank into the engine's built-in sounds at its bank select offset ("main":
   * the built-in bank, at 0) and says when it is ready. It starts the engine if needed.
   */
  engineSounds(id: string, offset: number): Promise<EngineSoundsResult>;
  /**
   * F2.2: the engine's channel strips (fader and balance; on or off for mute and solo), when given
   * the master fader's gain (part B) and the buses' faders (part D).
   */
  engineMix(channels: EngineStrip[], master?: number, buses?: EngineBusMix[]): void;
  /** F2.2 part D: where every strip and bus goes (outputs and sends), whole. */
  engineRouting(routing: EngineRouting): void;
  /** F2.2 part B: the strips' levels since the last call, for the console's meters (null without engine). */
  engineMeters(): Promise<EngineLevels | null>;
  /** F2.2 part B: the engine's load since the last call (null without engine). */
  engineStats(): Promise<EngineLoad | null>;
  /**
   * F2.2 part C: a strip's effect chain (-1: the Master; part D: -2 - n, bus n, `busChainKey`);
   * what failed to load comes back.
   */
  engineInserts(strip: number, chain: EngineInsert[]): Promise<{ ok: boolean; errors: Array<{ id: string; error: string }>; latency?: number; compensation?: number }>;
  /** A plugin effect's own window. */
  engineShowInsert(id: string): Promise<boolean>;
  /** A plugin effect's parameter (by index, normalised): the AI's values, and undoing them. */
  engineSetParam(id: string, index: number, value: number): void;
  /** F2.2 (04/11/2026): the plugins' transport, with the notes. */
  engineTransport(points: EngineTransportPoint[]): void;
  /** F2.4: the mix automation's points (docs/audio-engine.md, 10.4). */
  engineAutomation(lanes: EngineAutomationLane[]): void;
  /** What a plugin publishes: an effect's (`id`) or the instrument's in a slot; null if it is not loaded. */
  engineParams(where: { id: string } | { slot: number }): Promise<PluginParam[] | null>;
  /** What the strips over the plugins' windows say, and what already has a lane (docs/audio-engine.md, 3.1). */
  engineStrips(info: StripsInfo): void;
  onEngineStrip(listener: (e: StripEvent) => void): () => void;
  /** P1 (docs/audio-engine.md, 11): the engine plays the song on its own clock. */
  enginePlay(message: EnginePlay): void;
  /** The song changed while the engine plays it. */
  enginePlanUpdate(plan: EnginePlan): void;
  /** Stops the engine's playback and silences it (what `enginePanic` does). */
  enginePlayStop(): void;
  /** Where the engine's song is, about 30 times a second while it plays. */
  onEnginePlayhead(listener: (p: EnginePlayhead) => void): () => void;
  /** F2.2 part C2: how many dB each of these compressors and limiters is reducing now. */
  engineReductions(ids: string[]): Promise<Record<string, number> | null>;
  /** FX4: what went through a «Curves» effect since the last call (null without engine). */
  engineCurveSlices(id: string): Promise<CurveSlices | null>;
  /** F2.2: `reset` starts counting again; otherwise the strips' levels since then (null without engine). */
  engineLevels(reset: boolean): Promise<EngineLevels | null>;
  /** F2.1: where the built-in sounds play (ajustes.json, `builtinSounds`). */
  builtinSounds(): Promise<"engine" | "app">;
  /** P2 (docs/audio-engine.md, 13): Ajustes › Sonido › Protección contra cortes (ajustes.json, `protection`). */
  protection(): Promise<ProtectionLevel>;
  setProtection(level: ProtectionLevel): Promise<ProtectionLevel>;
  /** P5 (docs/audio-engine.md, 15): Ajustes › Sonido › Salida de audio (null: no engine). */
  outputs(): Promise<OutputsInfo | null>;
  setOutput(setting: OutputSetting): Promise<OutputsInfo | null>;
  /** Ajustes › Carpetas. */
  folders(): Promise<Folders>;
  openFolder(kind: FolderKind): void;
  /** Ajustes › Avanzado. */
  openTool(kind: ToolKind): void;
  /** Ajustes › Plugins: where the engine looks. */
  pluginFolders(): Promise<PluginFolders>;
  /** The system's folder dialog; gives the folders after adding (unchanged if cancelled). */
  addPluginFolder(): Promise<PluginFolders>;
  removePluginFolder(dir: string): Promise<PluginFolders>;
  /** The Sonidos browser: favourites, recents, hidden plugins and moved categories. */
  soundPrefs(): Promise<SoundPrefs>;
  setSoundPrefs(prefs: SoundPrefs): Promise<SoundPrefs>;
  /** Library cards (05/11/2026): the user's catalog, shared by every song (libraries.json). */
  libraries(): Promise<LibraryCatalog>;
  /** Adds or replaces a card; gives it as saved (null if it was not valid). */
  saveLibrary(card: LibraryCard): Promise<LibraryCard | null>;
  onLibrariesChanged(listener: (catalog: LibraryCatalog) => void): () => void;
  /** F2.4, second part: reference tracks (main/references.ts). */
  references(): Promise<ReferencesWindowState>;
  onReferencesChanged(listener: (state: ReferencesWindowState) => void): () => void;
  referenceAction(action: ReferenceAction): Promise<{ ok: boolean; error?: string; cancelled?: boolean }>;
  addReferenceFiles(files: File[]): Promise<string[]>;
  /** A1: adds audio files (dropped, or paths from pickAudio) to the audio folder, in order. */
  importAudio(files: Array<File | string>): Promise<AddedAudio[]>;
  /** A sound for the sampler: into the audio folder, with the note it is. */
  importSound(source: SoundSource): Promise<AddedSound>;
  onAudioProgress(listener: (p: AudioProgress) => void): () => void;
  /** The system's dialog to choose audio files; [] if cancelled. */
  pickAudio(): Promise<string[]>;
  /** A file's waveform: one byte per 10 ms (null when the file is not in the folder). */
  audioPeaks(file: string): Promise<Uint8Array | null>;
  /** Shows a file of the audio folder in the system's file browser. */
  revealAudio(file: string): Promise<void>;
  /** The files an audio track's slot plays, by index (the engine's clip player). */
  audioClips(slot: number, files: string[]): void;
  /** A4a, A4b: a file's own tempo and key; null where there is none to tell. */
  audioFacts(file: string, name: string): Promise<FileFacts>;
  /** The stretched copies the song needs now, in place of the ones it needed; how each is. */
  audioFits(wanted: FitWanted[]): Promise<Record<string, FitState>>;
  onAudioFits(listener: (states: Record<string, FitState>) => void): () => void;
  /** A5a, A5b: whether a notes model is downloaded, and its size. */
  notesModel(kind: NotesKind): Promise<NotesModelState>;
  /** Downloads a notes model once; resolves when done, cancelled or failed. */
  downloadNotesModel(kind: NotesKind): Promise<{ ok: boolean; error?: string; cancelled?: boolean }>;
  onNotesModelProgress(listener: (p: { done: number; total: number }) => void): () => void;
  cancelNotesModel(): void;
  /** The notes in `seconds` of a file of the audio folder from `offset`, for the clip `partId`. */
  readNotes(kind: NotesKind, partId: string, file: string, offset: number, seconds: number): Promise<ReadNotesResult>;
  /** The clip being read and how far, whoever asked for it (the user or their AI). */
  onNotesWorking(listener: (w: NotesWorking) => void): () => void;
  /** F2.4: export to WAV and MP3. The window's last choices and the default folder. */
  exportDefaults(): Promise<ExportDefaults>;
  /** The system's folder dialog; null if cancelled. */
  exportPickFolder(current: string): Promise<string | null>;
  /** Renders and writes the files; resolves when done, cancelled or failed. */
  exportAudio(request: ExportRequest): Promise<ExportResult>;
  exportCancel(): void;
  onExportProgress(listener: (progress: ExportProgress) => void): () => void;
  /** Renders tracks to freeze them (shared/freeze.ts); the song changes afterwards, from here. */
  freeze(request: FreezeRequest): Promise<FreezeResult>;
  freezeCancel(): void;
  onFreezeProgress(listener: (fraction: number) => void): () => void;
  /** Shows the file in the system's file manager. */
  exportShow(file: string): void;
  /** The AI's export_audio: the main process asks the window for what the engine plays. */
  onExportPlanRequest(listener: (request: { id: number; range: ExportRangeKind; stems?: StemKey[]; measure?: { from?: number; to?: number } }) => void): () => void;
  exportPlanReply(reply: { id: number; plan: ExportPlan | null; error?: string | undefined; measureFrom?: number }): void;
  /** 30/12/2026: the sample browser (main/samples.ts): everything there is; the first call looks at the folders. */
  samples(): Promise<SamplesChange>;
  onSamplesChanged(listener: (change: SamplesChange) => void): () => void;
  /** The files on the screen: listened to and drawn first. */
  lookSamples(ids: string[]): void;
  /** One file with all that can be known of it, listened to now if needed; null if it is not in the folders. */
  knowSample(id: string): Promise<Sample | null>;
  setSampleStars(ids: string[]): Promise<void>;
  revealSample(id: string): void;
  /** The system's folder dialog, then the scan. */
  addSampleFolder(): Promise<void>;
  removeSampleFolder(dir: string): Promise<void>;
  rescanSamples(): Promise<void>;
  /** Hears a sample over the song (docs/audio-engine.md, 22). */
  preview(request: PreviewRequest): Promise<{ ok: boolean; error?: string }>;
  previewStop(): void;
  previewGain(gain: number): void;
  /** Where it is, 0 to 1; -1 when nothing sounds. */
  previewAt(): Promise<number>;
  onPreviewReady(listener: (r: { id: string; ok: boolean; error: string }) => void): () => void;
  /** 30/12/2026: what the user's AI asks the window to do (shared/ai-control.ts, renderer/ai-control.ts). */
  onAiAsk(listener: (ask: { id: number; kind: WindowAskKind; ask: unknown }) => void): () => void;
  aiAnswer(id: number, answer: { ok: true; value: unknown } | { ok: false; error: string }): void;
  /** Ajustes › Carpetas › Tu nombre: the artist of exported files. */
  userName(): Promise<string>;
  setUserName(name: string): Promise<string>;
}

export function windowBridge(): Bridge | null {
  return (window as unknown as { fh?: Bridge }).fh ?? null;
}

/** What the harness's engine does when it freezes, for the tests to look at and to change. */
export interface FreezeState {
  cancelled: boolean;
  stepMs: number;
  requests: FreezeRequest[];
  /** Tracks that never sound. */
  silent: Set<string>;
}

/** What the user did in the strip over a plugin's window. */
export interface StripEvent {
  action: string;
  /** "x7" (an effect) or "#3" (the instrument in the engine's strip 3). */
  who: string;
  index: number;
  name: string;
}

/** Runs the core inside the page, the way the main process would. */
export function memoryBridge(
  song: Song,
  options: {
    locale?: string;
    now?: () => number;
    name?: string;
    soundFont?: () => Promise<ArrayBuffer | null>;
    sounds?: SoundBankInfo[];
    soundBank?: (id: string) => Promise<ArrayBuffer | null>;
    skills?: SkillCardInfo[];
    /** Plugins of a pretend engine (interface tests); absent: the engine is "missing". */
    enginePlugins?: EnginePlugin[];
    /** The user's library cards at start. */
    libraries?: LibraryCard[];
    /** The sample browser's files (interface tests). */
    samples?: Sample[];
    sampleFolders?: SamplesState["folders"];
  } = {},
): Bridge & { previews: Array<PreviewRequest | null>; doc: SongDocument; setAi(state: AiState): void; closed: string[]; freezeState: FreezeState; exportState: { defaults: ExportDefaults; requests: ExportRequest[]; cancelled: boolean; stepMs: number }; engine: { loaded: Map<number, string>; midi: EngineMidiEvent[]; shown: number[]; mix: EngineStrip[]; buses: EngineBusMix[]; routing?: EngineRouting; master?: number; meters?: EngineLevels; load?: EngineLoad; inserts: Map<number, EngineInsert[]>; shownInserts: string[]; failPlugin?: string; params: Array<[string, number, number]>; reduction?: number; transport: EngineTransportPoint[]; automation: EngineAutomationLane[]; published: Record<string, PluginParam[]>; strips?: StripsInfo; strip?: (e: StripEvent) => void } } {
  const now = options.now ?? Date.now;
  const doc = new SongDocument(song, { now });
  const patchListeners = new Set<(m: PatchMessage) => void>();
  const sampleList = options.samples ?? [];
  const sampleState: SamplesState = { folders: options.sampleFolders ?? [], scanning: false, pending: 0, of: 0, stars: [] };
  const sampleListeners = new Set<(c: SamplesChange) => void>();
  const tellSamples = () => sampleListeners.forEach((l) => l({ state: { ...sampleState }, samples: [...sampleList], all: true }));
  const previewListeners = new Set<(r: { id: string; ok: boolean; error: string }) => void>();
  const previews: Array<PreviewRequest | null> = [];
  const fileListeners = new Set<(s: FileState) => void>();
  let historySent = 0;
  const file: FileState = { name: options.name ?? song.title, path: `/${song.title}.fourhands`, savedAt: now(), dirty: false, error: null, provisional: false };
  const undoState = () => undoStateOf(doc);
  doc.subscribe((patch) => {
    const history = doc.history.slice(historySent);
    historySent = doc.history.length;
    const message = { patch, history, ...undoState() };
    // Like IPC: delivered asynchronously.
    queueMicrotask(() => patchListeners.forEach((l) => l(structuredClone(message))));
  });
  let aiState: AiState = NO_AI;
  const aiListeners = new Set<(s: AiState) => void>();
  const closed: string[] = [];
  let skills: SkillCardInfo[] = structuredClone(options.skills ?? []);
  let tone: AiTone = DEFAULT_AI_TONE;
  let apply: AiApply = DEFAULT_AI_APPLY;
  let outPort: string | null = null;
  let protection: ProtectionLevel = DEFAULT_PROTECTION;
  let output: OutputSetting = DEFAULT_OUTPUT;
  const fakePlugins = options.enginePlugins;
  const engineState: EngineStatus = fakePlugins ? { state: "ready", device: "Prueba · 48000 Hz", latency: 0.02, generation: 1 } : { ...ENGINE_OFF, state: "missing" };
  const engine: { loaded: Map<number, string>; midi: EngineMidiEvent[]; shown: number[]; mix: EngineStrip[]; buses: EngineBusMix[]; routing?: EngineRouting; master?: number; meters?: EngineLevels; load?: EngineLoad; inserts: Map<number, EngineInsert[]>; shownInserts: string[]; failPlugin?: string; params: Array<[string, number, number]>; reduction?: number; transport: EngineTransportPoint[]; automation: EngineAutomationLane[]; published: Record<string, PluginParam[]>; strips?: StripsInfo; strip?: (e: StripEvent) => void } = { loaded: new Map<number, string>(), midi: [], shown: [], mix: [], buses: [], inserts: new Map(), shownInserts: [], params: [], transport: [], automation: [], published: {} };
  let pluginDirs: string[] = [];
  let soundPrefs: SoundPrefs = structuredClone(NO_SOUND_PREFS);
  let catalog: LibraryCatalog = { cards: structuredClone(options.libraries ?? []) };
  // F2.4, second part: the harness's references, seeded by `?ref=` (the sketch's data).
const refSeed = harnessReferenceSeed();
const refs = { library: refSeed.library, inSong: refSeed.inSong, active: refSeed.active, listening: refSeed.listening, matched: true };
const refListeners = new Set<(s: ReferencesWindowState) => void>();
// A1: the harness's audio files: a name's hash, a waveform made from it, the clips each slot got.
const audioListeners = new Set<(p: AudioProgress) => void>();
const notesModelListeners = new Set<(p: { done: number; total: number }) => void>();
const fitListeners = new Set<(states: Record<string, FitState>) => void>();
function harnessFits(wanted: FitWanted[]): Record<string, FitState> {
  const given = (globalThis as { __harnessFits?: FitState }).__harnessFits;
  return Object.fromEntries(wanted.map((w) => [w.name, given ?? { state: "ready" }]));
}
const notesWorkingListeners = new Set<(w: NotesWorking) => void>();
const harnessNotes: Record<NotesKind, { ready: boolean; bytes: number }> = { voice: { ready: false, bytes: 235_896_074 }, instrument: { ready: false, bytes: 111_723_080 } };
const harnessClips = new Map<number, string[]>();
const harnessSamplers = new Map<number, { file: string | null; controls: Record<string, number> }>();
function harnessHash(name: string): string {
  let h = 2166136261;
  for (let i = 0; i < name.length; i++) h = Math.imul(h ^ name.charCodeAt(i), 16777619);
  return (h >>> 0).toString(16).padStart(8, "0").repeat(2);
}
function harnessPeaks(file: string): Uint8Array {
  // 40 s, one byte per 10 ms: phrases with breaths, like a voice.
  const seed = parseInt(file.slice(0, 6), 16) || 1;
  const out = new Uint8Array(4000);
  for (let i = 0; i < out.length; i++) {
    const phrase = (i / 400) % 1;
    const syllable = Math.abs(Math.sin((i + seed) / 9));
    out[i] = phrase > 0.85 ? 4 : Math.round(60 + 170 * syllable * (0.7 + 0.3 * Math.sin(i / 37 + seed)));
  }
  return out;
}
const refState = (): ReferencesWindowState => ({
  library: refs.library,
  inSong: refs.inSong.map((id) => ({ id, name: refs.library.find((r) => r.id === id)?.name ?? id, known: true })),
  active: refs.active,
  listening: refs.listening,
  matched: refs.matched,
  mixLufs: -14,
  busy: false,
});

const libraryListeners = new Set<(c: LibraryCatalog) => void>();
  const exportProgress = new Set<(p: ExportProgress) => void>();
  const freezeProgress = new Set<(fraction: number) => void>();
  const freezeState: FreezeState = { cancelled: false, stepMs: 60, requests: [], silent: new Set() };
  const exportFolder = "C:\\Users\\fran\\Documents\\Four Hands\\Exportaciones";
  const exportState = {
    defaults: { folder: exportFolder, defaultFolder: exportFolder, artist: "", wav: { rate: 48000, bits: 24 }, mp3: true } as ExportDefaults,
    requests: [] as ExportRequest[],
    cancelled: false,
    stepMs: 400,
  };
  const pluginState = (): PluginFolders => ({ system: ["C:\\Program Files\\Common Files\\VST3"], user: [...pluginDirs] });
  const on = <T>(set: Set<T>, l: T) => {
    set.add(l);
    return () => void set.delete(l);
  };
  return {
    doc,
    info: async () => ({ soundFont: null, locale: options.locale ?? "es-ES", platform: "browser", versions: {} }),
    snapshot: async () => ({ song: structuredClone(doc.song), history: [...doc.history], file: { ...file }, ...undoState() }),
    request: async (r: Request): Promise<Reply> => {
      try {
        switch (r.type) {
          case "run":
            return { ok: true, results: doc.transact({ actor: USER, label: r.label }, (tx) => runCommands(tx, r.commands)) };
          case "undo":
            doc.undo(USER);
            return { ok: true, results: [] };
          case "redo":
            doc.redo(USER);
            return { ok: true, results: [] };
          case "goTo":
            doc.goTo(r.revision, USER);
            return { ok: true, results: [] };
          case "setContext":
            doc.setContext(r.changes);
            return { ok: true, results: [] };
          case "acceptProposal":
            doc.acceptProposal(r.id, USER, r.label);
            return { ok: true, results: [] };
          case "discardProposal":
            doc.discardProposal(r.id);
            return { ok: true, results: [] };
        }
      } catch (error) {
        return { ok: false, error: (error as Error).message };
      }
    },
    onPatch: (l) => on(patchListeners, l),
    onFile: (l) => on(fileListeners, l),
    onReload: () => () => {},
    onMenu: () => () => {},
    soundFont: options.soundFont ?? (async () => null),
    log: (entry) => console.log("[fh]", JSON.stringify(entry)),
    sounds: async () => structuredClone(options.sounds ?? []),
    soundBank: options.soundBank ?? (async () => null),
    onSoundsChanged: () => () => {},
    openSoundsFolder: () => console.log("[fh] open sounds folder"),
    importSounds: async (files) => files.map((f) => f.name).filter((n) => /\.sf[23]$/i.test(n)),
    openLink: (url) => console.log("[fh] open", url),
    ai: async () => structuredClone(aiState),
    onAiState: (l) => on(aiListeners, l),
    closeIntervention: (id) => {
      closed.push(id);
      aiState = { ...aiState, writing: aiState.writing.filter((w) => w.id !== id) };
      aiListeners.forEach((l) => l(structuredClone(aiState)));
    },
    markSeen: (id) => {
      if (aiState.mark?.id === id) aiState = { ...aiState, mark: null };
      aiListeners.forEach((l) => l(structuredClone(aiState)));
    },
    viewInfo: () => {},
    connectClaude: () => console.log("[fh] connect claude"),
    skills: async () => structuredClone(skills),
    setSkillEnabled: async (name, on) => {
      skills = skills.map((k) => (k.name === name ? { ...k, enabled: on } : k));
      return structuredClone(skills);
    },
    importSkills: async (files) => {
      const result: SkillImportResult = { added: [], failed: [] };
      for (const f of files) {
        const name = f.name.replace(/\.zip$/i, "").toLowerCase();
        if (!/\.zip$/i.test(f.name)) result.failed.push({ file: f.name, problem: "badZip" });
        else {
          const replaced = skills.some((k) => k.name === name && k.origin === "user");
          skills = [...skills.filter((k) => !(k.name === name && k.origin === "user")), { name, description: "Imported in the harness.", origin: "user", enabled: true, replacesBuiltIn: false, files: 0 }];
          result.added.push({ name, replaced });
        }
      }
      return result;
    },
    pickSkills: async () => ({ added: [], failed: [] }),
    openSkillsFolder: () => console.log("[fh] open skills folder"),
    songBefore: async () => (doc.lastAiStep ? doc.songBeforeLastStep() : null),
    aiTone: async () => tone,
    setAiTone: async (next) => (tone = next),
    aiApply: async () => apply,
    setAiApply: async (next) => (apply = next),
    midiOutPort: async () => outPort,
    setMidiOutPort: async (name) => (outPort = name),
    exportMidi: () => console.log("[fh] export MIDI"),
    engine,
    engineStatus: async () => ({ ...engineState }),
    onEngineStatus: () => () => {},
    enginePlugins: async () => (fakePlugins ? { plugins: structuredClone(fakePlugins), scannedAt: Date.UTC(2026, 9, 28, 19, 55) } : { plugins: [], error: "The engine is not built on this computer" }),
    onEngineScanning: () => () => {},
    engineLoad: async (slot, id) => {
      const p = [...(fakePlugins ?? []), SAMPLER_INSTRUMENT].find((x) => x.id === id);
      if (!p) return { ok: false, error: `Unknown plugin: ${id}` };
      engine.loaded.set(slot, id);
      return { ok: true, name: p.name };
    },
    engineSampler: async (slot, file, controls) => {
      harnessSamplers.set(slot, { file: file ?? harnessSamplers.get(slot)?.file ?? null, controls });
      return { ok: true };
    },
    engineUnload: () => {},
    engineShow: async (slot) => {
      engine.shown.push(slot);
      return engine.loaded.has(slot);
    },
    engineMidi: (events) => void engine.midi.push(...structuredClone(events)),
    enginePanic: () => {},
    // The pretend engine has no sounds: the interface tests keep the window's synth.
    engineSounds: async () => ({ ok: false, error: "The engine is not built on this computer" }),
    builtinSounds: async () => "app",
    protection: async () => protection,
    setProtection: async (level) => (protection = level),
    outputs: async () => fakeOutputs(output),
    setOutput: async (setting) => fakeOutputs((output = setting)),
    engineMix: (channels, master, buses) => {
      engine.mix = structuredClone(channels);
      if (master !== undefined) engine.master = master;
      if (buses !== undefined) engine.buses = structuredClone(buses);
    },
    engineRouting: (routing) => void (engine.routing = structuredClone(routing)),
    engineLevels: async () => null,
    // The harness's meters and load: what the test page sets (scripts/interaccion.mjs).
    engineMeters: async () => (engine.meters ? structuredClone(engine.meters) : null),
    engineStats: async () => (engine.load ? { ...engine.load } : null),
    engineInserts: async (strip, chain) => {
      engine.inserts.set(strip, structuredClone(chain));
      // The harness's Ozone fails to load if asked to (scripts/interaccion.mjs).
      const errors = chain.filter((x) => x.plugin && engine.failPlugin === x.plugin).map((x) => ({ id: x.id, error: "The plugin could not be created" }));
      return { ok: true, errors };
    },
    engineSetParam: (id, index, value) => void engine.params.push([id, index, value]),
    engineTransport: (points) => void engine.transport.push(...structuredClone(points)),
    engineAutomation: (lanes) => void engine.automation.push(...structuredClone(lanes)),
    // What the test page says the pretend plugins publish, by effect id or "#slot".
    engineParams: async (where) => structuredClone(engine.published["id" in where ? where.id : `#${where.slot}`] ?? null),
    engineStrips: (info) => void (engine.strips = structuredClone(info)),
    onEngineStrip: (l) => ((engine.strip = l), () => {}),
    // The pretend engine has no sequencer (its status never says so): these are never called.
    enginePlay: () => {},
    enginePlanUpdate: () => {},
    enginePlayStop: () => {},
    onEnginePlayhead: () => () => {},
    engineReductions: async (ids) => (engine.reduction === undefined ? null : Object.fromEntries(ids.map((id) => [id, engine.reduction!]))),
    engineCurveSlices: async () => null,
    engineShowInsert: async (id) => {
      engine.shownInserts.push(id);
      return true;
    },
    folders: async () => ({ songs: "C:\\Users\\fran\\Documents\\Four Hands", exports: "C:\\Users\\fran\\Documents\\Four Hands\\Exportaciones", backups: "C:\\Users\\fran\\AppData\\Roaming\\Four Hands Studio\\copias", sounds: "C:\\Users\\fran\\Documents\\Four Hands\\Sonidos", skills: "C:\\Users\\fran\\Documents\\Four Hands\\Skills" }),
    openFolder: (kind) => console.log("[fh] open folder", kind),
    openTool: (kind) => console.log("[fh] open tool", kind),
    pluginFolders: async () => pluginState(),
    addPluginFolder: async () => (pluginDirs.includes("D:\\VST3") || pluginDirs.push("D:\\VST3"), pluginState()),
    soundPrefs: async () => structuredClone(soundPrefs),
    setSoundPrefs: async (p) => (soundPrefs = structuredClone(p)),
    libraries: async () => structuredClone(catalog),
    saveLibrary: async (input) => {
      const card = cleanCard(input);
      if (!card) return null;
      catalog = { cards: [...catalog.cards.filter((c) => c.id !== card.id), card].sort((a, b) => a.name.localeCompare(b.name)) };
      queueMicrotask(() => libraryListeners.forEach((l) => l(structuredClone(catalog))));
      return structuredClone(card);
    },
    onLibrariesChanged: (l) => on(libraryListeners, l),
    // F2.4, second part: the harness keeps references in memory (`?ref=on|ab|empty|lista` seeds them).
    references: async () => refState(),
    onReferencesChanged: (l) => on(refListeners, l),
    referenceAction: async (a) => {
      if (a.kind === "listen") refs.listening = a.on && !!refs.active;
      else if (a.kind === "matched") refs.matched = a.on;
      else if (a.kind === "choose") {
        if (!refs.inSong.includes(a.id)) refs.inSong.push(a.id);
        refs.active = a.id;
      } else if (a.kind === "removeFromSong" || (a.kind === "inSong" && !a.on)) {
        refs.inSong = refs.inSong.filter((id) => id !== a.id);
        if (refs.active === a.id) refs.active = refs.inSong[0] ?? null;
      } else if (a.kind === "inSong") {
        if (!refs.inSong.includes(a.id)) refs.inSong.push(a.id);
        refs.active ??= a.id;
      } else if (a.kind === "default") refs.library = refs.library.map((r) => (r.id === a.id ? { ...r, byDefault: a.on } : r));
      for (const l of refListeners) l(refState());
      return { ok: true };
    },
    addReferenceFiles: async (files) => files.map((f) => f.name).filter((n) => /\.(wav|aiff?|flac|mp3|ogg)$/i.test(n)),
    // A1: the harness "adds" audio by name: 40 s per file, and a made-up waveform.
    importAudio: async (files) => {
      const out: AddedAudio[] = [];
      for (const [index, f] of files.entries()) {
        const name = typeof f === "string" ? f.split(/[\\/]/).pop()! : f.name;
        for (const l of audioListeners) l({ index, done: 1 });
        out.push({ ok: true, file: `${harnessHash(name)}.wav`, name, length: 40, rate: 48000, channels: 2 });
      }
      return out;
    },
    // The harness hears an E3 in every sound whose name does not say otherwise.
    importSound: async (s) => {
      const name = typeof s === "string" ? s.split(/[\\/]/).pop()! : s.name;
      const said = keyInName(name);
      return { ok: true, file: typeof s === "object" && "file" in s ? s.file : `${harnessHash(name)}.wav`, name, seconds: 3.2, root: { note: said ? 48 + said.tonic : 52, from: said ? "name" : "heard" } };
    },
    onAudioProgress: (l) => on(audioListeners, l),
    pickAudio: async () => ["C:\\Audio\\Voz guía.wav"],
    audioPeaks: async (file) => harnessPeaks(file),
    revealAudio: async () => {},
    audioClips: (slot, files) => harnessClips.set(slot, [...files]),
    // A4a: the harness hears 90 BPM and B minor in every file whose name does not say otherwise, and has every
    // stretched copy at once (or what a script leaves in __harnessFits).
    audioFacts: async (_file, name) => ({
      tempo: { bpm: tempoInName(name) ?? 90, from: tempoInName(name) ? "name" : "heard", loop: false },
      key: keyInName(name) ? fileKey(name, null) : { key: { fifths: 2, mode: "minor" }, from: "heard" },
    }),
    audioFits: async (wanted) => harnessFits(wanted),
    onAudioFits: (l) => on(fitListeners, l),
    // A5a, A5b: the harness has no models: it "downloads" in a few steps and hears a few notes, of a
    // voice or of a piano with strings.
    notesModel: async (kind) => ({ ...harnessNotes[kind] }),
    downloadNotesModel: async (kind) => {
      const total = harnessNotes[kind].bytes;
      for (let step = 0; step <= 5; step++) {
        for (const l of notesModelListeners) l({ done: (total * step) / 5, total });
        await new Promise((r) => setTimeout(r, 20));
      }
      harnessNotes[kind].ready = true;
      return { ok: true };
    },
    onNotesModelProgress: (l) => on(notesModelListeners, l),
    cancelNotesModel: () => {},
    readNotes: async (kind, partId, _file, _offset, seconds) => {
      for (const done of [0.25, 0.5, 0.75, 1]) for (const l of notesWorkingListeners) l({ partId, done });
      for (const l of notesWorkingListeners) l(null);
      const line = (every: number, low: number, velocity?: number) => {
        const notes = [];
        for (let t = 0.5; t + 0.4 < seconds; t += every) notes.push({ pitch: low + (Math.round(t * 4) % 5), start: t, end: t + every * 0.66, ...(velocity ? { velocity } : {}) });
        return notes;
      };
      if (kind === "voice") return { ok: true as const, tracks: [{ instrument: null, program: 52, notes: line(0.75, 57) }] };
      return { ok: true as const, tracks: [{ instrument: "piano", program: 0, notes: line(0.5, 60, 70) }, { instrument: "string_ensemble", program: 48, notes: line(2, 48, 95) }] };
    },
    onNotesWorking: (l) => on(notesWorkingListeners, l),
    // F2.4: the harness exports in a few steps, as the engine would (scripts/capturas.mjs).
    exportDefaults: async () => ({ ...exportState.defaults }),
    exportPickFolder: async () => "D:\\Mezclas",
    exportAudio: async (request) => {
      exportState.requests.push(structuredClone(request));
      const total = request.plan.seconds;
      for (const fraction of [0.2, 0.46, 0.8, 1]) {
        if (exportState.cancelled) break;
        await new Promise((r) => setTimeout(r, exportState.stepMs));
        exportProgress.forEach((l) => l({ phase: "render", seconds: total * fraction, total, fraction }));
      }
      if (exportState.cancelled) {
        exportState.cancelled = false;
        return { ok: false, cancelled: true, files: [], seconds: 0, lufs: -100, truePeak: -120 };
      }
      const folder = request.folder ?? exportState.defaults.folder;
      const files: ExportResult["files"] = [];
      if (request.wav) files.push({ path: `${folder}\\${request.title}.wav`, format: "wav", bytes: Math.round((total + 2) * request.wav.rate * 2 * (request.wav.bits / 8)) });
      if (request.mp3) files.push({ path: `${folder}\\${request.title}.mp3`, format: "mp3", bytes: Math.round(((total + 2) * 320_000) / 8) });
      exportState.defaults = { ...exportState.defaults, artist: request.artist, wav: request.wav, mp3: request.mp3, folder };
      if (!request.stems) return { ok: true, files, seconds: total + 2, lufs: -15.8, truePeak: -1.4 };
      // Stems: in the console's order, the built-in sounds' reverb last; the first muted one did not sound.
      const { tracks, buses } = stemChoices(doc.song);
      const chosen = [...tracks, ...buses].filter((c) => request.stems!.keys.includes(c.key));
      const stemFolder = `${folder}\\${stemsFolderName(request.title)}`;
      const stems: ExportedStem[] = chosen.map((c, i) => ({ name: c.name, path: `${stemFolder}\\${stemFileName(i + 1, c.name)}`, lufs: c.silent ? null : -18.5 - ((i * 3.7) % 9), peak: c.silent ? -120 : -4.2 - ((i * 2.3) % 6), silent: c.silent }));
      stems.push({ name: "built-in", path: `${stemFolder}\\${stemFileName(stems.length + 1, "Reverb de los sonidos de serie")}`, lufs: null, peak: -21.3, silent: false });
      const sums = checkSum(doc.song, new Set(request.stems.keys)).sums;
      return { ok: true, files: request.stems.mix ? files : [], seconds: total + 2, lufs: -15.8, truePeak: -1.4, stems: { folder: stemFolder, files: stems, sums, residual: sums ? -142.3 : null } };
    },
    exportCancel: () => void (exportState.cancelled = true),
    onExportProgress: (l) => on(exportProgress, l),
    freeze: async (request) => {
      freezeState.requests.push(structuredClone(request));
      freezeState.cancelled = false;
      for (const fraction of [0.15, 0.4, 0.62, 0.85]) {
        await new Promise((r) => setTimeout(r, freezeState.stepMs));
        if (freezeState.cancelled) return { ok: false, cancelled: true, error: "Cancelled" };
        freezeProgress.forEach((l) => l(fraction));
      }
      return { ok: true, files: request.tracks.map((t) => ({ id: t.id, file: freezeState.silent.has(t.id) ? null : `frozen-${t.id}.wav`, seconds: request.plan.seconds + 2 })) };
    },
    freezeCancel: () => void (freezeState.cancelled = true),
    onFreezeProgress: (l) => on(freezeProgress, l),
    exportShow: (file) => console.log("[fh] show", file),
    samples: async () => ({ state: { ...sampleState }, samples: [...sampleList], all: true }),
    onSamplesChanged: (l) => on(sampleListeners, l),
    lookSamples: () => {},
    knowSample: async (id) => sampleList.find((s) => s.id === id) ?? null,
    setSampleStars: async (ids) => void (sampleState.stars = ids),
    revealSample: () => {},
    addSampleFolder: async () => {
      sampleState.folders = [{ path: "D:\\Samples\\Muestras", count: sampleList.length }];
      tellSamples();
    },
    removeSampleFolder: async (dir) => {
      sampleState.folders = sampleState.folders.filter((f) => f.path !== dir);
      tellSamples();
    },
    rescanSamples: async () => {},
    preview: async (request) => {
      previews.push(request);
      setTimeout(() => previewListeners.forEach((l) => l({ id: request.id, ok: true, error: "" })), 5);
      return { ok: true };
    },
    previewStop: () => void previews.push(null),
    previewGain: () => {},
    previewAt: async () => 0.4,
    onPreviewReady: (l) => on(previewListeners, l),
    previews,
    onAiAsk: () => () => {},
    aiAnswer: () => {},
    onExportPlanRequest: () => () => {},
    exportPlanReply: () => {},
    userName: async () => exportState.defaults.artist,
    setUserName: async (name) => (exportState.defaults.artist = name.trim()),
    removePluginFolder: async (dir) => (pluginDirs = pluginDirs.filter((d) => d !== dir), pluginState()),
    save: () => {
      file.savedAt = now();
      for (const l of fileListeners) l({ ...file });
    },
    /** The harness plays the AI's side (scripts/capturas.mjs, scripts/interaccion.mjs). */
    setAi: (state) => {
      aiState = structuredClone(state);
      aiListeners.forEach((l) => l(structuredClone(aiState)));
    },
    closed,
    exportState,
    freezeState,
  };
}

/**
 * P5: the outputs of Fran's machine (registro-app.jsonl, December 2026), for the interface harness.
 * The shared modes use Windows' rate and block; the exclusive one, the chosen ones.
 */
function fakeOutputs(setting: OutputSetting): OutputsInfo {
  const devices = ["Line (Realphones System-Wide)", "Headphone (Realtek(R) Audio)", "Speaker (Realtek(R) Audio)", "LG TV (NVIDIA High Definition Audio)"];
  const exclusive = setting.mode === "exclusive";
  const rate = exclusive ? setting.rate || 48000 : 44100;
  const buffer = exclusive ? setting.buffer || 480 : setting.mode === "fast" ? setting.buffer || 144 : 441;
  const outputLatency = buffer / rate;
  return {
    modes: ["shared", "fast", "exclusive"],
    devices,
    systemDevice: devices[0]!,
    setting,
    device: setting.device ?? devices[0]!,
    deviceText: `Windows Audio · ${setting.device ?? devices[0]!} · ${rate} Hz · ${buffer} samples`,
    rate,
    buffer,
    rates: exclusive ? [44100, 48000, 88200, 96000] : [rate],
    buffers: exclusive ? [128, 256, 480, 512, 1024] : setting.mode === "fast" ? [48, 96, 144, 192, 441] : [441],
    outputLatency,
    protection: 0.065,
    plugins: 0.015,
    latency: outputLatency + 0.08,
    problem: "",
  };
}
