/**
 * Sound in the window: SoundFont, transport, the computer keyboard as a piano (docs/piano-roll.md,
 * 8.2), Web MIDI input and recording (ESPEC, 8). Recording is a take: everything played goes in
 * as one command at the end, so the whole take undoes in one step, and it is never quantized.
 */
import { currentProposal, songWithProposal } from "./proposals.js";
import { type Note, OWN_EFFECTS, type PedalSpan, type Song, type Track, PPQ, allInserts, audible, findInsert, isTransitions, barAt, barStart, busList, orderedSections, reverbLevel, secondsBetween, isAudioTrack, trackParts, songAsHeard, type FreezeSpec, type Part, SAMPLER_PLUGIN, type SamplerSettings, isSampler, samplerControls } from "@fourhands/core";
import { PREVIEW_MS, previewControllers } from "../shared/transitions.js";
import { clipFiles } from "../shared/clip-events.js";
import { type FileFacts, type FitState, type FitWanted, clipPlays, fitsWanted, isFittedFile, isSteady } from "../shared/clip-fit.js";
import type { Lang, Strings, Translate } from "../shared/i18n.js";
import { Engine } from "../audio/engine.js";
import { INITIAL_KEYBOARD, type KeyboardState, keyAction } from "../audio/keyboard.js";
import { HIDDEN_LOOKAHEAD, Player, type Target } from "../audio/player.js";
import { type EnginePort, type MidiPort, SoundRouter, isOwnLoopback } from "../audio/router.js";
import { type EngineCost, type EngineLevels, type EngineLoad, type KeySource, addCost, costReport, busChainKey, engineBuses, engineChain, engineRouting, engineStrips, keyFlagsFor, levelsReport, masterGain, shareOfWork } from "../shared/mix.js";
import { BusMap, METRONOME_KEY, StripMap } from "../shared/strips.js";
import type { ExportPlan, ExportRangeKind } from "../shared/export.js";
import { exportMessages, exportRange } from "../audio/export-plan.js";
import { freezePlan, frozenInput } from "../audio/freeze-plan.js";
import { audibleTracks } from "../audio/schedule.js";
import type { LibraryCard, LibraryCatalog } from "../shared/library-cards.js";
import { type EffectItem, NO_SOUND_PREFS, type SoundItem, type SoundPrefs, buildCatalog, buildEffectCatalog, withRecent } from "../shared/sound-catalog.js";
import { DEFAULT_PROTECTION, ENGINE_OFF, type OutputSetting, type OutputsInfo, type ProtectionLevel, type EnginePlan, type EnginePlay, type EnginePluginList, type EngineScanProgress, type EngineStatus } from "../shared/engine.js";
import type { Bridge } from "./bridge.js";
import type { SoundBankInfo } from "../shared/protocol.js";
import { activeTrack } from "./context.js";
import { barRange } from "./music.js";
import type { Replica } from "./replica.js";
import { checkSum, stemPlan, type StemKey } from "../shared/stems.js";
import { type AutomationResolvers, automationSignature } from "../shared/automation.js";
import { type PluginParam, type PluginRef, automatedPlugins } from "../shared/automatable.js";

export type SoundStatus = "loading" | "ready" | "none" | "error";

/** A bank a track uses: being loaded, playing, not installed on this computer, or failed. */
export type BankStatus = "loading" | "ready" | "missing" | "error";

interface Take {
  trackId: string;
  open: Map<number, { start: number; velocity: number }>;
  notes: { pitch: number; start: number; duration: number; velocity: number }[];
  pedalDown: number | null;
  pedal: PedalSpan[];
  from: number;
}

function loadGuide(): boolean {
  try {
    return localStorage.getItem("fh.keyGuide") !== "0";
  } catch {
    return true;
  }
}

/** Bars that sound before a measured range without being measured (ESTUDIO_MEZCLA_MASTER.md, M3). */
const MEASURE_PREPARATION_BARS = 2;
/** A4a: how long the song's tempo stands still before its clips are stretched to it. */
const FIT_WAIT_MS = 600;

/** How long freezing waits for plugins that are still loading, and then for the samples they read. */
const PLUGINS_BACK_MS = 120_000;
const SAMPLES_BACK_MS = 3_000;

export class AudioLayer {
  readonly player: Player;
  status: SoundStatus = "loading";
  /** Worklet health while playing: notes that reached the audio thread late, and its worst load. */
  stats = { lateEvents: 0, maxLoad: 0, seconds: 0 };
  pianoMode = false;
  /** The on-screen guide of the computer keyboard while it plays notes (docs/piano-roll.md, 8.2). */
  keyGuide = loadGuide();
  keyboard: KeyboardState = { ...INITIAL_KEYBOARD };
  countInBars = 1;
  take: Take | null = null;
  version = 0;
  /** Shows the take as it is being played (the Editor's draft layer). */
  onDraft: (notes: Note[]) => void = () => {};
  private listeners = new Set<() => void>();
  private held = new Map<string, number>();
  private draftTimer: ReturnType<typeof setInterval> | null = null;
  private trackSignature = "";
  private mixSignature = "";
  /**
   * F2.2 part B: the engine's load for «Carga» (read every second while the engine runs), and when
   * the audio was last cut (the indicator says so for a while).
   */
  engineLoad: EngineLoad | null = null;
  /** What the engine spent on this playback, per track (09/11/2026; logged at the stop). */
  private playCost: EngineCost | null = null;
  lastDropoutAt = 0;
  private loadTimer: ReturnType<typeof setInterval> | null = null;
  /**
   * F2.2 part C: the chain last sent for each strip (-1: the Master), and the effects that failed to
   * load (id → why), for the console.
   */
  private chainsSent = new Map<number, string>();
  private insertsGeneration = -1;
  /** The AI's plugin parameters last applied, with the value each had before (to undo them). */
  private pluginParamsSent = new Map<string, { params: Record<string, number>; base: Record<string, number> }>();
  insertProblems = new Map<string, string>();
  private engine: Engine | null = null;
  /** Sound banks the user installed (refreshed when the sounds folder changes). */
  banks: SoundBankInfo[] = [];
  private bankStates = new Map<string, BankStatus>();
  /**
   * Con / Sin (H4): "without" plays the song as it was before the last AI intervention, to hear
   * what it changed. Only what sounds changes: the window keeps showing the song as it is.
   */
  compare: "with" | "without" = "with";
  private before: { revision: number; song: Song } | null = null;
  /**
   * Proposal mode (H4): hear the pending proposal ("with", the default when one arrives) or the song
   * as it is ("without"). The proposal is not in the song until the user accepts it.
   */
  proposalListen: "with" | "without" = "with";
  private proposalSeen: string | null = null;
  /**
   * MIDI out (H4): tracks set to "Studio One" send their MIDI through this port instead of
   * sounding here. `outPorts` lists what the system offers; `outName` is the user's choice.
   */
  outPorts: string[] = [];
  outName: string | null = null;
  /** P2 (docs/audio-engine.md, 13): Ajustes › Sonido › Protección contra cortes. */
  protection: ProtectionLevel = DEFAULT_PROTECTION;
  /** P5 (docs/audio-engine.md, 15): Ajustes › Sonido › Salida de audio, read while it is open. */
  outputs: OutputsInfo | null = null;
  outputsBusy = false;
  private outputsWatched = false;
  private midiAccess: MIDIAccess | null = null;
  private router: SoundRouter | null = null;
  private outSides = new Map<string, string>();
  /**
   * The native engine (phase 2, test S2): its state, which plugin each slot has, and the last
   * plugin that could not load (with why). A plugin that failed is not tried again on its own.
   */
  engineStatus: EngineStatus = { ...ENGINE_OFF };
  private engineLoaded = new Map<number, string>();
  /**
   * A2 (03/11/2026): each track's strip in the engine (shared/strips.ts), and strips to put back to
   * neutral at the next mix (their track went).
   */
  private strips = new StripMap();
  /** F2.2 part D: each bus's place in the engine, and the routing last sent (with its engine run). */
  private buses = new BusMap();
  private routingSent = "";
  private automationSig = "";
  /** What the strips over the plugins' windows were last told (and by which run of the engine). */
  private stripsSent = "";
  private stripReset: number[] = [];
  /**
   * The song that is on its way out: main has opened another and the replica still has this one.
   * Until the new one is here nothing goes to the engine (28/12/2026: whatever moved in between, the
   * file's name was enough, loaded the last song's plugins again, in the new song's strips).
   */
  private leaving: Song | null = null;
  /** Goes up with every song opened: what was asked for the last one does not count for this one. */
  private songEpoch = 0;
  /** Where the last song's instruments are: the ones the new song does not replace are let go. */
  private leftSlots = new Set<number>();
  private engineLoading = new Set<string>();
  private engineRefused = new Set<string>();
  pluginProblem: { name: string; error: string } | null = null;
  /** Ajustes › Plugins: what the engine knows, and the scan under way (it goes on with the card closed). */
  pluginList: EnginePluginList | null = null;
  pluginScan: EngineScanProgress | null = null;
  /** The Sonidos browser's marks: favourites, recents, hidden plugins, moved categories. */
  soundPrefs: SoundPrefs = { ...NO_SOUND_PREFS };
  /** The user's library cards (05/11/2026), shared by every song. */
  libraries: LibraryCatalog = { cards: [] };
  /**
   * F2.1 (01/11/2026): the built-in sounds play in the engine once its banks are there (the
   * same banks, at the same bank select offsets as the window's synth). Until then, and if the
   * engine is not built or stops, they play here as before. `builtinWhere` comes from
   * ajustes.json (`builtinSounds`); the banks loaded are kept per engine generation.
   */
  builtinWhere: "engine" | "app" = "app";
  private engineBanks = new Map<string, number>();
  private engineBanksLoading = new Set<string>();
  private engineBanksRefused = new Map<string, number>();
  /** Listens to the MIDI inputs again (the output port changed: skip its loopback). */
  private relisten: () => void = () => {};

  constructor(
    private readonly replica: Replica,
    private readonly bridge: Bridge,
    private readonly t: Translate,
  ) {
    this.player = new Player(() => this.heard());
    this.player.stripOf = (t) => this.stripOf(t);
    // F2.4: where each automation lane goes in the engine; without the engine, no automation.
    this.player.automationResolvers = () => (this.engineStatus.state === "ready" ? this.automationResolvers() : null);
    // Hidden window: send the notes further ahead, in case its timers slow down anyway.
    if (typeof document !== "undefined") {
      const follow = () => (this.player.lookahead = document.hidden ? HIDDEN_LOOKAHEAD : 0.2);
      document.addEventListener("visibilitychange", follow);
      follow();
    }
    this.player.metronomeStrip = () => this.strips.of(METRONOME_KEY, 15);
    this.syncStrips();
    this.player.subscribe(() => this.changed());
    this.player.onLive = (kind, n) => this.recordLive(kind, n.pitch, n.velocity, n.tick);
    this.player.onLiveCc = (cc, value, tick) => this.recordCc(cc, value, tick);
    this.player.onStart = () => {
      this.playCost = null;
      void this.bridge.engineLevels(true);
    };
    this.player.onStop = () => {
      this.finishTake();
      if (this.status === "ready") this.bridge.log({ type: "playback_stats", ...this.stats });
      // P1: what the songs given to the engine's sequencer cost to build, and how many edits went.
      if (this.player.planReport) this.bridge.log({ type: "engine_plan", ...this.player.planReport });
      if (this.playCost && this.playCost.blocks > 0) {
        const tracks = this.replica.song.trackOrder.map((id) => this.replica.song.tracks[id]!).filter(Boolean);
        this.workShares = shareOfWork(this.playCost, (strip) => tracks.find((t) => this.stripOf(t) === strip)?.id);
        this.bridge.log({ type: "engine_cost", ...costReport(this.playCost, tracks.map((t) => ({ name: t.name, strip: this.stripOf(t) }))) });
      }
      this.playCost = null;
      // F2.2: what each track measured in the engine while it played (tails included).
      setTimeout(() => {
        void this.bridge.engineLevels(false).then((levels) => {
          if (!levels) return;
          const tracks = this.replica.song.trackOrder.map((id) => this.replica.song.tracks[id]!).filter(Boolean);
          this.bridge.log({ type: "engine_levels", ...levelsReport(levels, tracks.map((t) => ({ ...t, strip: this.stripOf(t) }))) });
        });
      }, 1500);
    };
    // Resend programs, volume, pan and reverb when a track changes.
    this.replica.subscribe(() => {
      if (this.leaving === this.replica.song) return;
      this.leaving = null;
      this.letGo();
      // Anything new on top of the AI's step: back to the song as it is.
      const last = this.replica.undo.lastAi;
      if (this.before && last?.revision !== this.before.revision) this.resetCompare();
      // A new proposal is heard at once; when it goes, the song plays as it is.
      const p = currentProposal(this.replica.undo.proposals);
      if ((p?.id ?? null) !== this.proposalSeen) {
        this.proposalSeen = p?.id ?? null;
        this.proposalListen = "with";
        this.player.setup();
        this.changed();
      }
      this.syncStrips();
      const sig = this.replica.song.trackOrder.map((id) => {
        const tr = this.replica.song.tracks[id];
        return tr ? `${this.stripOf(tr)}:${tr.output ?? ""}:${tr.frozen?.file ?? ""}:${tr.channel}:${tr.program}:${tr.volume}:${tr.pan}${tr.automation?.pan ? "A" : ""}:${reverbLevel(this.replica.song, tr)}:${tr.sound ? `${tr.sound.bank}/${tr.sound.bankMSB}/${tr.sound.program}` : ""}` : "";
      }).join("|");
      // F2.2 part B: mute, solo and the master fader go to the engine (they do not re-set the player);
      // part D: so do the buses and where every track goes.
      const song = this.replica.song;
      const mixSig = `${song.masterVolume ?? 1}|${song.trackOrder.map((id) => {
        const tr = song.tracks[id];
        return tr ? `${tr.mute ? "m" : ""}${tr.solo ? "s" : ""}>${tr.bus ?? ""}${JSON.stringify(tr.sends ?? [])}` : "";
      }).join(",")}|${(song.busOrder ?? []).map((id) => {
        const b = song.buses?.[id];
        return b ? JSON.stringify({ ...b, inserts: undefined, name: undefined, color: undefined }) : "";
      }).join(",")}`;
      if (mixSig !== this.mixSignature && sig === this.trackSignature) {
        this.mixSignature = mixSig;
        this.sendMix();
      }
      this.mixSignature = mixSig;
      // F2.2 part C: the chains that changed go to the engine.
      this.syncInserts();
      // F2.4: stopped, the engine gets every lane at the cursor (and loses the ones that went).
      const autoSig = automationSignature(song);
      if (autoSig !== this.automationSig) {
        this.automationSig = autoSig;
        this.player.syncAutomation();
      }
      this.syncStripsInfo();
      if (sig !== this.trackSignature) {
        this.trackSignature = sig;
        this.sendMix();
        this.player.setup();
        this.ensureBanks();
      }
      this.ensurePlugins();
      // A track that changed sides stops sounding on the side it left.
      for (const id of this.replica.song.trackOrder) {
        const tr = this.replica.song.tracks[id]!;
        const out = tr.output ?? "internal";
        if (this.outSides.has(id) && this.outSides.get(id) !== out) this.router?.silence(tr.channel, this.stripOf(tr));
        this.outSides.set(id, out);
      }
    });
    // A track with a sound from another bank plays it once the bank is loaded; until then, and if
    // the bank is not on this computer, it plays its General MIDI program from the default bank.
    this.player.soundFor = (track) => {
      if (!track.sound || !this.engine) return null;
      const offset = this.engine.bankOffset(track.sound.bank);
      return offset === undefined ? null : { bank: offset + track.sound.bankMSB, prog: track.sound.program };
    };
    void this.refreshBanks();
    this.bridge.onSoundsChanged(() => void this.refreshBanks());
    void this.bridge.engineStatus().then((s) => this.engineChanged(s));
    void this.bridge.protection().then((level) => {
      this.protection = level;
      this.changed();
    });
    this.bridge.onFreezeProgress((fraction) => {
      if (!this.freezing) return;
      this.freezing = { ...this.freezing, fraction };
      this.changed();
    });
    this.bridge.onAudioFits((states) => this.setFits(states));
    this.bridge.onEngineStatus((s) => this.engineChanged(s));
    // P1 (docs/audio-engine.md, 11): where the engine's song is; the cursor follows it.
    this.bridge.onEnginePlayhead((p) => this.player.enginePlayhead(p));
    // Another song: its plugins load again, each with what it had loaded in that song (F2.1).
    this.bridge.onReload(() => {
      if (this.player.playing) this.stop();
      this.leaving = this.replica.song;
      this.songEpoch++;
      for (const slot of this.engineLoaded.keys()) this.leftSlots.add(slot);
      for (const key of this.engineLoading) this.leftSlots.add(Number(key.split(":")[0]));
      this.engineLoaded.clear();
      this.engineLoading.clear();
      this.engineRefused.clear();
      // Its tracks take their strips again (from their channels); the old ones go back to neutral.
      for (const [, strip] of this.strips.entries()) this.stripReset.push(strip);
      this.strips.clear();
      // Its effects are others, even with the same ids (a copy of a song): the last ones go first.
      for (const strip of this.chainsSent.keys()) void this.bridge.engineInserts(strip, []);
      this.chainsSent.clear();
      this.pluginParamsSent.clear();
      // And everything is new for the engine, even if it looks the same (a copy of the song).
      this.trackSignature = "";
      this.mixSignature = "";
      this.routingSent = "";
      this.automationSig = "";
    });
    void this.bridge.soundPrefs().then((p) => {
      this.soundPrefs = p;
      this.changed();
    });
    // A card says what of a track's notes an effect that listens to it hears (keyFlagsFor).
    void this.bridge.libraries().then((c) => {
      this.libraries = c;
      this.syncInserts();
      this.changed();
    });
    this.bridge.onLibrariesChanged((c) => {
      this.libraries = c;
      this.syncInserts();
      this.changed();
    });
    this.bridge.onEngineScanning((p) => {
      this.pluginScan = p;
      this.changed();
    });
  }

  /** A card of the catalog by id. */
  libraryCard(id: string | undefined): LibraryCard | undefined {
    return id ? this.libraries.cards.find((c) => c.id === id) : undefined;
  }

  /** Saves a card in the user's catalog (the change comes back through onLibrariesChanged). */
  async saveLibrary(card: LibraryCard): Promise<LibraryCard | null> {
    const saved = await this.bridge.saveLibrary(card);
    if (saved) {
      this.libraries = { cards: [...this.libraries.cards.filter((c) => c.id !== saved.id), saved].sort((a, b) => a.name.localeCompare(b.name)) };
      this.changed();
    }
    return saved;
  }

  /** Changes the browser's marks and keeps them (ajustes.json). */
  updateSoundPrefs(change: (p: SoundPrefs) => SoundPrefs): void {
    this.soundPrefs = change(this.soundPrefs);
    this.changed();
    void this.bridge.setSoundPrefs(this.soundPrefs);
  }

  /** Every sound a track can have, as the Sonidos browser lists it (also to resolve a dragged key). */
  soundCatalog(lang: Lang, builtInLabel: string): SoundItem[] {
    return buildCatalog({ lang, banks: this.banks, plugins: this.pluginList?.plugins ?? [], prefs: this.soundPrefs, builtInLabel, engine: this.engineStatus.state !== "missing" });
  }

  /** Every insert effect: Four Hands' own and the plugin effects (F2.2 part C, the Sonidos tab). */
  effectCatalog(lang: Lang, ownLabel: string): EffectItem[] {
    const names = Object.fromEntries(Object.entries(OWN_EFFECTS).map(([k, v]) => [k, v.name[lang]])) as Record<keyof typeof OWN_EFFECTS, string>;
    return buildEffectCatalog({ lang, plugins: this.pluginList?.plugins ?? [], prefs: this.soundPrefs, ownLabel, ownNames: names });
  }

  rememberSound(key: string): void {
    this.updateSoundPrefs((p) => withRecent(p, key));
  }

  /** The plugins the engine knows; with `scan`, it looks for them first (minutes, the first time). */
  async loadPlugins(scan = false): Promise<void> {
    if (this.pluginScan) return;
    if (scan) {
      this.pluginScan = { file: "", progress: 0 };
      this.bridge.log({ type: "engine_scan_asked" });
      this.changed();
    }
    try {
      this.pluginList = await this.bridge.enginePlugins(scan);
    } finally {
      this.pluginScan = null;
      this.changed();
    }
  }

  // -------------------------------------------------------------------------
  // The native engine (phase 2, test S2): tracks that sound through a plugin

  private engineChanged(status: EngineStatus): void {
    // A new engine (it started, or started again after a crash) has no plugins yet.
    if (status.generation !== this.engineStatus.generation || status.state !== "ready") this.engineLoaded.clear();
    const hadSounds = this.soundsInEngine();
    const was = this.engineStatus.state;
    // P5: another output, latency or engine: what Ajustes shows is read again.
    const outputMoved = status.device !== this.engineStatus.device || status.latency !== this.engineStatus.latency || status.generation !== this.engineStatus.generation;
    this.engineStatus = status;
    this.watchLoad();
    if (outputMoved && this.outputsWatched && !this.outputsBusy) void this.refreshOutputs();
    // Its sounds went with it: the window plays them again, with the song's programs.
    if (hadSounds && !this.soundsInEngine()) {
      this.bridge.log({ type: "builtin_sounds", where: "app", reason: status.state });
      this.player.setup();
    }
    if (status.state === "ready") {
      // A new engine starts with neutral strips: it gets the song's mix and effects again.
      if (status.generation !== this.insertsGeneration) this.player.forgetAutomation();
      this.sendMix();
      this.syncInserts(status.generation !== this.insertsGeneration);
      this.insertsGeneration = status.generation;
      this.ensurePlugins();
      this.ensureEngineSounds();
      this.player.syncAutomation();
      this.syncStripsInfo();
    }
    // It stopped by itself (a plugin crashed it): start it again with the plugins of the song.
    if (status.state === "failed" && was === "ready") {
      this.bridge.log({ type: "engine_restart", error: status.error });
      setTimeout(() => this.ensurePlugins(), 1000);
    }
    this.changed();
  }

  // -------------------------------------------------------------------------
  // A2: strips

  /**
   * Gives every track (and the metronome) its strip; the strips of tracks that went lose their
   * plugin here and go back to neutral at the next mix. The song heard may have a track the
   * replica does not (a proposal that adds one).
   */
  /** Another song is here: the last one's instruments that it does not replace leave the engine. */
  private letGo(): void {
    if (!this.leftSlots.size) return;
    this.syncStrips();
    const song = this.replica.song;
    const used = new Set(song.trackOrder.map((id) => song.tracks[id]!).filter((t) => t?.output === "plugin" && t.plugin).map((t) => this.stripOf(t)));
    for (const slot of this.leftSlots) if (!used.has(slot)) this.bridge.engineUnload(slot);
    this.leftSlots.clear();
  }

  private syncStrips(): void {
    if (this.leaving) return;
    const tracks: Track[] = [];
    for (const song of [this.replica.song, this.heard()]) for (const id of song.trackOrder) if (song.tracks[id]) tracks.push(song.tracks[id]!);
    const { freed } = this.strips.sync(tracks);
    for (const strip of freed) {
      this.engineLoaded.delete(strip);
      this.stripReset.push(strip);
    }
  }

  /** The engine strip a track plays on. */
  stripOf(track: Pick<Track, "id" | "channel">): number {
    if (!this.strips.has(track.id)) this.syncStrips();
    return this.strips.of(track.id, track.channel);
  }

  /**
   * F2.4: what the engine plays to export the song or its loop (the song as it is: a pending
   * proposal is not in it). Stops playback. Says why not when the engine is not ready for it: the
   * built-in sounds or a track's plugin still loading in the engine.
   */
  exportPlan(kind: ExportRangeKind, stems?: { keys: readonly StemKey[]; builtInName: string }): { plan: ExportPlan } | { error: "empty" | "engine" | "sounds" | "plugins" | "clips" | "clipsFailed"; tracks?: string[] } {
    const range = exportRange(this.replica.song, kind);
    if (!range) return { error: "empty" };
    if (this.player.playing) this.stop();
    return this.planFor(range, stems);
  }

  /**
   * Measuring without playing (F2.4, second part; docs/audio-engine.md, 10.2): the whole song, or
   * some bars with two bars before them that sound but are not measured (reverbs, delays and
   * compressors start as they would). Never while the user plays or records: the render takes the
   * sound card, and the user's playing is theirs.
   */
  measurePlan(bars?: { from: number; to: number }): { plan: ExportPlan; measureFrom: number } | { error: "empty" | "engine" | "sounds" | "plugins" | "clips" | "clipsFailed" | "playing"; tracks?: string[] } {
    if (this.player.playing) return { error: "playing" };
    const song = this.replica.song;
    const whole = exportRange(song, "song");
    if (!whole) return { error: "empty" };
    if (!bars) {
      const made = this.planFor(whole);
      return "plan" in made ? { plan: made.plan, measureFrom: 0 } : made;
    }
    const start = barStart(song.meter, bars.from);
    const from = barStart(song.meter, Math.max(1, bars.from - MEASURE_PREPARATION_BARS));
    const to = Math.min(barStart(song.meter, bars.to + 1), Math.max(whole.to, start + 1));
    if (to <= start) return { error: "empty" };
    const made = this.planFor({ from, to });
    return "plan" in made ? { plan: made.plan, measureFrom: secondsBetween(song, from, start) } : made;
  }

  private planFor(range: { from: number; to: number }, stems?: { keys: readonly StemKey[]; builtInName: string }): { plan: ExportPlan } | { error: "engine" | "sounds" | "plugins" | "clips" | "clipsFailed"; tracks?: string[] } {
    const song = songAsHeard(this.replica.song);
    if (this.engineStatus.state !== "ready") return { error: "engine" };
    const audible = audibleTracks(song);
    const tracks = [...audible].map((id) => song.tracks[id]!).filter(Boolean);
    const waiting = tracks.filter((t) => t.output === "plugin" && t.plugin && !this.pluginReady(t.id, t.plugin.id)).map((t) => t.name);
    if (waiting.length) return { error: "plugins", tracks: waiting };
    // A4a: every clip that sounds in the range, at the song's tempo.
    const clips = tracks.filter(isAudioTrack).flatMap((t) => trackParts(song, t.id)).filter((p) => p.audio && p.start < range.to && range.from < p.end);
    const adjusting = clips.filter((p) => this.fitOf(p)?.state === "working");
    if (adjusting.length) return { error: "clips", tracks: adjusting.map((p) => p.name) };
    const unfit = clips.filter((p) => this.fitOf(p)?.state === "failed");
    if (unfit.length) return { error: "clipsFailed", tracks: unfit.map((p) => p.name) };
    if (tracks.some((t) => t.output !== "plugin" && t.output !== "external" && !isAudioTrack(t)) && !this.soundsInEngine()) return { error: "sounds" };
    const plan = exportMessages(song, range, {
      stripOf: (t) => this.stripOf(t),
      soundFor: this.player.soundFor,
      plugin: this.pluginStrips(),
      external: this.externalStrips(),
      metronomeStrip: this.strips.of(METRONOME_KEY, 15),
      automation: this.automationResolvers(),
    });
    // Stems (F2.4, second part): which strip or bus each one is, in the engine.
    if (stems && stems.keys.length) {
      this.syncBuses();
      plan.stems = { list: stemPlan(song, stems.keys, (t) => this.stripOf(t), (id) => this.busIndexOf(id), stems.builtInName), sums: checkSum(song, new Set(stems.keys)).sums };
    }
    return { plan };
  }

  // -------------------------------------------------------------------------
  // Freezing tracks (core frozen.ts; docs/audio-engine.md, 21)

  /** The tracks being frozen, and how far they are (0 to 1). While there are any, nothing plays. */
  freezing: { ids: ReadonlySet<string>; fraction: number } | null = null;

  /**
   * Renders tracks to audio, all in one pass. Changes nothing in the song: whoever asked freezes them
   * with what comes back. The engine cannot play meanwhile, as when it exports.
   */
  async renderFrozen(ids: readonly string[], effects: boolean): Promise<{ ok: true; frozen: FreezeSpec[]; silent: string[] } | { ok: false; error: "engine" | "plugins" | "busy" | "changed" | "cancelled" | "failed"; detail?: string }> {
    if (this.freezing) return { ok: false, error: "busy" };
    if (this.engineStatus.state !== "ready") return { ok: false, error: "engine" };
    if (this.player.playing) this.stop();
    this.freezing = { ids: new Set(ids), fraction: 0 };
    this.changed();
    try {
      // Just unfrozen (to freeze it again) or just opened: its plugins may still be coming back.
      if (!(await this.pluginsBack(ids))) return { ok: false, error: "plugins" };
      const song = this.replica.song;
      const made = freezePlan(song, ids, effects, {
        stripOf: (t) => this.stripOf(t),
        soundFor: this.player.soundFor,
        plugin: this.pluginStrips(),
        external: this.externalStrips(),
        metronomeStrip: this.strips.of(METRONOME_KEY, 15),
        automation: this.automationResolvers(),
      });
      if (!made) return { ok: true, frozen: [], silent: [...ids] };
      const before = frozenInput(song, ids, effects);
      const result = await this.bridge.freeze({ tracks: ids.map((id) => ({ id, strip: this.stripOf(song.tracks[id]!) })), effects, plan: made });
      if (!result.ok) return result.cancelled ? { ok: false, error: "cancelled" } : { ok: false, error: "failed", detail: result.error };
      // The user (or their AI) went on writing in them: that audio is not theirs any more.
      if (frozenInput(this.replica.song, ids, effects) !== before) return { ok: false, error: "changed" };
      return {
        ok: true,
        frozen: result.files.flatMap((f) => (f.file ? [{ id: f.id, file: f.file, seconds: f.seconds, ...(effects ? { effects: true } : {}) }] : [])),
        silent: result.files.flatMap((f) => (f.file ? [] : [f.id])),
      };
    } finally {
      this.freezing = null;
      this.changed();
    }
  }

  cancelFreeze(): void {
    this.bridge.freezeCancel();
  }

  /** The tracks' instruments and every effect are in the engine, with what the song has in them. */
  private async pluginsBack(ids: readonly string[]): Promise<boolean> {
    const failed = () => !!this.pluginProblem && ids.some((id) => this.replica.song.tracks[id]?.plugin?.name === this.pluginProblem?.name);
    const back = () => !this.chainsBusy && ids.every((id) => this.pluginReady(id, this.replica.song.tracks[id]?.plugin?.id ?? ""));
    if (back()) return true;
    for (let waited = 0; waited < PLUGINS_BACK_MS; waited += 200) {
      await new Promise((r) => setTimeout(r, 200));
      if (this.engineStatus.state !== "ready" || failed()) return false;
      if (back()) {
        // A sampler says it is there while it is still reading its samples.
        await new Promise((r) => setTimeout(r, SAMPLES_BACK_MS));
        return true;
      }
    }
    return false;
  }
  private chainsBusy = 0;

  /** Each track's share of the engine's work in the last playback (0 to 1); null before there is one. */
  workShares: ReadonlyMap<string, number> | null = null;

  /** A frozen track whose audio is not in the audio folder (a song from another computer): it has to be frozen again. */
  frozenLost(track: Track): boolean {
    return !!track.frozen && this.peaks(track.frozen.file) === null;
  }

  /** Says something at the bottom of the window (set by App's actions). */
  onSay: (text: string) => void = () => {};

  /** Starts the engine (asking for its plugins does); its status comes back as it changes. */
  startEngine(): void {
    void this.bridge.enginePlugins(false);
  }

  /** Strips of the tracks that sound through a plugin. */
  pluginStrips(): Set<number> {
    const out = new Set<number>();
    // A1: an audio track's clips play in its slot, as a plugin does.
    for (const t of this.heardTracks()) if (t.output === "plugin" || isAudioTrack(t)) out.add(this.stripOf(t));
    return out;
  }

  /** Those whose slot plays audio: audio tracks, and frozen ones. */
  private clipStrips(): Set<number> {
    return new Set(this.heardTracks().filter(isAudioTrack).map((t) => this.stripOf(t)));
  }

  /** The song's tracks (read for every event: not the song with a proposal, which is built each time). */
  private heardTracks(): Track[] {
    const song = songAsHeard(this.replica.song);
    return song.trackOrder.map((id) => song.tracks[id]!).filter(Boolean);
  }

  /**
   * F2.2: the engine's strips for the song's tracks (fader, balance, on or off), the master fader,
   * and (part D) the buses' faders and the whole routing when it changed.
   */
  private sendMix(): void {
    if (this.engineStatus.state !== "ready" || this.leaving) return;
    // The song heard (Con / Sin, a proposal): the AI's mix changes can be compared too.
    const song = this.heard();
    this.syncBuses();
    const tracks = song.trackOrder.map((id) => song.tracks[id]!).filter(Boolean);
    const reset = [...this.stripReset, this.strips.of(METRONOME_KEY, 15)];
    this.stripReset = [];
    const on = audible(song);
    this.bridge.engineMix(engineStrips(tracks.map((t) => ({ ...t, strip: this.stripOf(t) })), reset, on), masterGain(song.masterVolume), engineBuses(song, (id) => this.busIndexOf(id), on));
    const routing = engineRouting(song, (t) => this.stripOf(t), (id) => this.busIndexOf(id));
    const sig = `${this.engineStatus.generation}:${JSON.stringify(routing)}`;
    if (sig !== this.routingSent) {
      this.routingSent = sig;
      this.bridge.engineRouting(routing);
    }
  }

  /** F2.2 part D: every bus of the song (and of the song heard) keeps its place in the engine. */
  private syncBuses(): void {
    const ids = new Set<string>();
    for (const song of [this.replica.song, this.heard()]) for (const id of song.busOrder ?? []) ids.add(id);
    this.buses.sync([...ids]);
  }

  /** F2.4: where each lane of the song heard goes in the engine (shared/automation.ts). */
  private automationResolvers(): AutomationResolvers {
    const song = this.heard();
    return {
      stripOf: (id) => {
        const t = song.tracks[id];
        return t && t.output !== "external" ? this.stripOf(t) : null;
      },
      busIndex: (id) => this.busIndexOf(id),
    };
  }

  /** The strips over the plugins' windows: their texts, and which parameters have a lane (docs/audio-engine.md, 3.1). */
  private syncStripsInfo(): void {
    if (this.engineStatus.state !== "ready" || this.leaving) return;
    const song = this.replica.song;
    const automated = automatedPlugins(song, (id) => this.stripOf(song.tracks[id]!));
    const sig = `${this.engineStatus.generation}:${JSON.stringify(automated)}`;
    if (sig === this.stripsSent) return;
    this.stripsSent = sig;
    this.bridge.engineStrips({ texts: { hint: this.t("stripHint"), moved: this.t("stripMoved"), automate: this.t("stripAutomate"), lane: this.t("stripLane"), all: this.t("stripAll") }, automated });
  }

  /** What a plugin of the song publishes to automate; null if the engine has not loaded it. */
  async pluginParams(ref: PluginRef): Promise<PluginParam[] | null> {
    if (this.engineStatus.state !== "ready") return null;
    if ("insert" in ref) return this.bridge.engineParams({ id: ref.insert });
    const track = this.replica.song.tracks[ref.track];
    // A slot still loading may hold the last instrument: its parameters would be another plugin's.
    return track?.plugin && this.pluginReady(track.id, track.plugin.id) ? this.bridge.engineParams({ slot: this.stripOf(track) }) : null;
  }

  /** The channel and lane key of a plugin parameter, as the engine's strips name it. */
  stripTarget(who: string, index: number): { owner: string; key: string } | null {
    const song = this.replica.song;
    if (!who.startsWith("#")) {
      const found = findInsert(song, who);
      return found ? { owner: found.target, key: `fx:${who}:#${index}` } : null;
    }
    const track = song.trackOrder.map((id) => song.tracks[id]!).find((t) => t?.output === "plugin" && this.stripOf(t) === Number(who.slice(1)));
    return track ? { owner: track.id, key: `inst:#${index}` } : null;
  }

  /** A bus's place in the engine (-1: none). */
  busIndexOf(id: string): number {
    if (this.buses.of(id) < 0) this.syncBuses();
    return this.buses.of(id);
  }

  /**
   * F2.2 part C: every strip's effect chain to the engine, only where it changed (`force`: all of
   * them, a new engine). From the song heard, so Con / Sin and proposals reach the effects too.
   */
  private syncInserts(force = false): void {
    if (this.engineStatus.state !== "ready" || this.leaving) return;
    if (force) this.chainsSent.clear();
    const song = this.heard();
    const want = new Map<number, ReturnType<typeof engineChain>>();
    const keyOf = this.keyResolver(song);
    for (const id of song.trackOrder) {
      const t = song.tracks[id];
      if (t && t.output !== "external") want.set(this.stripOf(t), engineChain(t.inserts ?? [], keyOf));
    }
    want.set(-1, engineChain(song.masterInserts ?? [], keyOf));
    this.syncBuses();
    for (const b of busList(song)) {
      const index = this.busIndexOf(b.id);
      if (index >= 0) want.set(busChainKey(index), engineChain(b.inserts ?? [], keyOf));
    }
    // Strips whose track went (or now sounds outside): their chain goes.
    for (const strip of this.chainsSent.keys()) if (!want.has(strip)) want.set(strip, []);
    // F2.4: an own effect's parameter whose lane went needs its value again (the engine kept the
    // lane's last one): the automated parameters are part of what was sent.
    const automated = automationSignature(song);
    for (const [strip, chain] of want) {
      const sig = JSON.stringify(chain) + (chain.some((x) => automated.includes(`fx:${x.id}:`)) ? automated : "");
      const was = this.chainsSent.get(strip);
      if (was === sig || (was === undefined && chain.length === 0)) continue;
      if (chain.length === 0) this.chainsSent.delete(strip);
      else this.chainsSent.set(strip, sig);
      this.chainsBusy++;
      void this.bridge.engineInserts(strip, chain).finally(() => this.chainsBusy--).then((r) => {
        for (const x of chain) this.insertProblems.delete(x.id);
        for (const e of r.errors) if (e.id) this.insertProblems.set(e.id, e.error);
        if (r.errors.length) this.bridge.log({ type: "insert_problems", strip, errors: r.errors });
        this.changed();
      });
    }
    // After the chains (the engine loads a new plugin effect before it gets its parameters).
    // The AI's plugin parameters: only the ones that changed, and back to what was there when undone.
    // One the engine has just been given already has them, in its state or from main (insert-chains.ts):
    // sending them again would undo what the user moved in its window since.
    const seen = new Set<string>();
    for (const x of allInserts(song)) {
      if (x.kind !== "plugin") continue;
      seen.add(x.id);
      const now = x.pluginParams ?? {};
      const before = (force ? undefined : this.pluginParamsSent.get(x.id)) ?? { params: now, base: {} };
      for (const [k, v] of Object.entries(now)) if (before.params[k] !== v) this.bridge.engineSetParam(x.id, Number(k), v);
      for (const k of Object.keys(before.params)) if (!(k in now)) {
        const was = before.base[k];
        if (was !== undefined) this.bridge.engineSetParam(x.id, Number(k), was);
      }
      this.pluginParamsSent.set(x.id, { params: { ...now }, base: { ...before.base, ...(x.pluginBase ?? {}) } });
    }
    for (const id of [...this.pluginParamsSent.keys()]) if (!seen.has(id)) this.pluginParamsSent.delete(id);
    this.ensureSamplers();
  }

  /** DI3: a track's strip, for an effect that listens to its notes (none if it sounds outside). */
  private keyResolver(song: import("@fourhands/core").Song): (trackId: string) => KeySource | undefined {
    return (trackId) => {
      const t = song.tracks[trackId];
      return t && t.output !== "external" ? { strip: this.stripOf(t), flags: keyFlagsFor(this.libraryCard(t.library?.id)) } : undefined;
    };
  }

  /**
   * F2.2 part C2: an own effect's parameters while a control moves in its window: only the sound
   * changes (the song changes on release, one undo step). The next sync sends the song's chain.
   */
  previewInsert(id: string, params: Record<string, number>, bypass?: boolean, curves?: import("@fourhands/core").Curves): void {
    if (this.engineStatus.state !== "ready") return;
    const song = this.heard();
    const where: Array<[number, readonly import("@fourhands/core").Insert[]]> = [[-1, song.masterInserts ?? []]];
    for (const tid of song.trackOrder) {
      const t = song.tracks[tid];
      if (t && t.output !== "external") where.push([this.stripOf(t), t.inserts ?? []]);
    }
    for (const b of busList(song)) if (this.busIndexOf(b.id) >= 0) where.push([busChainKey(this.busIndexOf(b.id)), b.inserts ?? []]);
    for (const [strip, chain] of where) {
      if (!chain.some((x) => x.id === id)) continue;
      const changed = chain.map((x) => (x.id === id ? { ...x, params: { ...(x.params ?? {}), ...params }, ...(bypass === undefined ? {} : { bypass }), ...(curves ? { curves } : {}) } : x));
      const sent = engineChain(changed, this.keyResolver(song));
      this.chainsSent.set(strip, JSON.stringify(sent));
      void this.bridge.engineInserts(strip, sent);
      return;
    }
  }

  /** How many dB the compressors and limiters with these ids are reducing now (null without engine). */
  async reductions(ids: string[]): Promise<Record<string, number> | null> {
    if (this.engineStatus.state !== "ready" || ids.length === 0) return null;
    return this.bridge.engineReductions(ids);
  }

  /** FX4: what went through a «Curves» since the last call, while its window is open. */
  async curveSlices(id: string): Promise<import("./roll/curve-scope.js").CurveSlices | null> {
    return this.engineStatus.state === "ready" ? this.bridge.engineCurveSlices(id) : null;
  }

  /** A plugin effect's own window, from the engine. */
  async showInsert(id: string): Promise<boolean> {
    const ok = await this.bridge.engineShowInsert(id);
    this.bridge.log({ type: "engine_insert_window", id, ok });
    return ok;
  }

  /** F2.2 part B: the strips' levels since the last reading, for the console (null without engine). */
  async meters(): Promise<EngineLevels | null> {
    if (this.engineStatus.state !== "ready") return null;
    return this.bridge.engineMeters();
  }

  /** Reads the engine's load every second while it runs; the window redraws only when it changes. */
  private watchLoad(): void {
    if (this.engineStatus.state !== "ready") {
      if (this.loadTimer) clearInterval(this.loadTimer);
      this.loadTimer = null;
      if (this.engineLoad) {
        this.engineLoad = null;
        this.changed();
      }
      return;
    }
    if (this.loadTimer) return;
    this.loadTimer = setInterval(() => {
      void this.bridge.engineStats().then((load) => {
        if (!load) return;
        const shown = (l: EngineLoad | null) => (l ? Math.round(l.avgLoad * 100) : -1);
        const before = shown(this.engineLoad);
        this.engineLoad = load;
        if (load.cost && this.player.playing) this.playCost = addCost(this.playCost, load.cost);
        if (load.dropouts > 0) this.lastDropoutAt = Date.now();
        if (shown(load) !== before || load.dropouts > 0) this.changed();
      });
    }, 1000);
  }

  /** F2.1: the engine has the built-in bank of its current run. */
  soundsInEngine(): boolean {
    return this.builtinWhere === "engine" && this.engineStatus.state === "ready" && this.engineBanks.get("main@0") === this.engineStatus.generation;
  }

  private builtinPort(): EnginePort | null {
    return this.soundsInEngine() ? this.enginePort() : null;
  }

  /**
   * F2.1: the engine gets the built-in bank and every bank the window's synth has loaded, at the
   * same offset. Asking starts the engine; a bank that fails is not asked again in that run.
   */
  private ensureEngineSounds(): void {
    if (this.builtinWhere !== "engine" || !this.engine) return;
    if (this.engineStatus.state === "missing" || this.engineStatus.state === "starting") return;
    const wanted: Array<[string, number]> = [["main", 0]];
    for (const b of this.banks) {
      const offset = this.engine.bankOffset(b.id);
      if (offset !== undefined) wanted.push([b.id, offset]);
    }
    for (const [id, offset] of wanted) {
      const key = `${id}@${offset}`;
      const generation = this.engineStatus.generation;
      if (this.engineBanks.get(key) === generation || this.engineBanksLoading.has(key) || this.engineBanksRefused.get(key) === generation) continue;
      // The user's banks wait for the built-in one: it decides whether the engine plays at all.
      if (id !== "main" && this.engineBanks.get("main@0") !== generation) continue;
      this.engineBanksLoading.add(key);
      void this.bridge.engineSounds(id, offset).then((r) => {
        this.engineBanksLoading.delete(key);
        const now = this.engineStatus.generation;
        if (!r.ok) {
          // Refused for the run that was asked; a new engine (after a crash) is asked again.
          this.engineBanksRefused.set(key, generation);
          if (now !== generation) this.ensureEngineSounds();
          if (id === "main") this.bridge.log({ type: "builtin_sounds", where: "app", reason: r.error ?? "failed" });
          this.changed();
          return;
        }
        const before = this.soundsInEngine();
        this.engineBanks.set(key, now);
        if (!before && this.soundsInEngine()) {
          // From here the engine plays them: the window's synth goes quiet and the engine gets the programs.
          this.router?.innerPanic();
          this.bridge.log({ type: "builtin_sounds", where: "engine", presets: r.presets, ms: r.ms });
        }
        this.player.setup();
        this.ensureEngineSounds();
        this.changed();
      });
    }
  }

  private enginePort(): EnginePort | null {
    if (this.engineStatus.state !== "ready") return null;
    return {
      midi: (events) => this.bridge.engineMidi(events),
      transport: (points) => this.bridge.engineTransport(points),
      automation: (lanes) => this.bridge.engineAutomation(lanes),
      panic: () => this.bridge.enginePanic(),
      latency: () => this.engineStatus.latency ?? 0,
      clips: () => this.clipsRound,
      // P1 (12/12/2026): an engine with a sequencer plays the song on its own clock.
      ...(this.engineStatus.sequencer
        ? {
            play: (message: EnginePlay) => this.bridge.enginePlay(message),
            planUpdate: (plan: EnginePlan) => this.bridge.enginePlanUpdate(plan),
            playStop: () => this.bridge.enginePlayStop(),
          }
        : {}),
    };
  }

  /** Each plugin track has its plugin loaded in its slot (the slot is the track's strip, A2). */
  /**
   * A1: every audio track's slot plays its files (the engine's clip player), sent again when
   * they change, when the track's strip changes and when the engine starts again.
   */
  private ensureClips(): void {
    // What plays, not what shows: with «Sin» the plan's clips are the ones from before.
    const song = this.heard();
    this.syncFits(song);
    if (this.engineStatus.state !== "ready") return;
    const now = new Map<number, string>();
    for (const id of song.trackOrder) {
      const track = song.tracks[id];
      if (!isAudioTrack(track)) continue;
      const strip = this.stripOf(track!);
      const files = clipFiles(song, id);
      // A stretched copy that arrives makes it another list: the engine opens it then.
      const sig = `${this.engineStatus.generation}:${files.map((f) => (isFittedFile(f) && this.fits[f]?.state !== "ready" ? `(${f})` : f)).join(",")}`;
      now.set(strip, sig);
      if (this.clipsSent.get(strip) !== sig) {
        this.bridge.audioClips(strip, files);
        this.clipsRound++;
        // The clip player takes the slot (a track just frozen had its plugin there).
        this.engineLoaded.delete(strip);
      }
    }
    this.clipsSent = now;
  }
  private clipsSent = new Map<number, string>();
  private clipsRound = 0;

  /**
   * A4a: the stretched copies the song needs. Asked for once the song has stood still a moment: a
   * tempo that is being dragged or typed goes through many values, and each copy takes seconds. One
   * that is only turned round (FX5) takes an instant and comes from one click: at once.
   */
  private syncFits(song: Song): void {
    const wanted = fitsWanted(song);
    const sig = wanted.map((w) => w.name).sort().join(",");
    if (sig === this.fitsSig) return;
    this.fitsSig = sig;
    clearTimeout(this.fitsTimer);
    // The first song asks at once: its copies are usually there already.
    const slow = wanted.some((w) => !this.fits[w.name] && !(w.reverse && isSteady(w) && !w.semitones));
    const wait = this.fitsAsked && slow ? FIT_WAIT_MS : 0;
    this.fitsAsked = true;
    this.fitsTimer = setTimeout(() => void this.askFits(wanted, sig), wait);
  }

  private async askFits(wanted: FitWanted[], sig: string): Promise<void> {
    const states = await this.bridge.audioFits(wanted);
    if (sig === this.fitsSig) this.setFits(states);
  }

  private setFits(states: Record<string, FitState>): void {
    this.fits = states;
    this.ensureClips();
    this.changed();
  }
  private fits: Record<string, FitState> = {};
  private fitsSig = "";
  private fitsAsked = false;
  private fitsTimer: ReturnType<typeof setTimeout> | undefined;

  /** How a clip's stretched copy is, while it is not there; null when the clip can sound. */
  fitOf(part: Part): Exclude<FitState, { state: "ready" }> | null {
    const { file, warp } = clipPlays(this.replica.song, part);
    if (!warp) return null;
    const state = this.fits[file] ?? { state: "working", done: 0 };
    return state.state === "ready" ? null : state;
  }

  /**
   * A file's own tempo and key; undefined while it is being heard. Read once, and again when what
   * the user says of that file changes anywhere in the song (it is kept with the file, clip-memory.ts).
   */
  factsOf(file: string, name: string): FileFacts | undefined {
    const theirs = Object.values(this.replica.song.parts ?? {}).flatMap((p) => (p.audio?.file === file ? [p.audio.bpmFrom === "user" ? p.audio.bpm : 0, p.audio.keyFrom === "user" ? `${p.audio.key!.fifths}${p.audio.key!.mode}` : ""] : []));
    const key = `${file}|${name}|${theirs.join()}`;
    if (!this.factsCache.has(key) && !this.factsLoading.has(key)) {
      this.factsLoading.add(key);
      void this.bridge.audioFacts(file, name).then((facts) => {
        this.factsLoading.delete(key);
        this.factsCache.set(key, facts);
        this.changed();
      });
    }
    return this.factsCache.get(key);
  }
  private factsCache = new Map<string, FileFacts>();
  private factsLoading = new Set<string>();

  /** A1: a file's waveform (one byte per 10 ms), read once; undefined while it is on its way. */
  peaks(file: string): Uint8Array | null | undefined {
    if (!this.peakCache.has(file) && !this.peakLoading.has(file)) {
      this.peakLoading.add(file);
      void this.bridge.audioPeaks(file).then((p) => {
        this.peakLoading.delete(file);
        this.peakCache.set(file, p);
        this.changed();
      });
    }
    return this.peakCache.get(file);
  }
  private peakCache = new Map<string, Uint8Array | null>();
  private peakLoading = new Set<string>();

  private ensurePlugins(): void {
    if (this.leaving) return;
    this.ensureClips();
    if (this.engineStatus.state === "missing" || this.engineStatus.state === "starting") return;
    for (const id of this.replica.song.trackOrder) {
      const track = this.replica.song.tracks[id];
      if (track?.output !== "plugin" || !track.plugin || track.frozen) continue;
      const slot = this.stripOf(track);
      const plugin = track.plugin;
      const key = `${slot}:${plugin.id}`;
      if (this.engineLoaded.get(slot) === plugin.id || this.engineLoading.has(key) || this.engineRefused.has(key)) continue;
      this.engineLoading.add(key);
      const generation = this.engineStatus.generation;
      const epoch = this.songEpoch;
      void this.bridge.engineLoad(slot, plugin.id, id).then((r) => {
        if (epoch !== this.songEpoch) return;
        this.engineLoading.delete(key);
        if (r.ok) {
          this.samplersSent.delete(slot);
          // Frozen while it loaded: its slot plays its audio now.
          if (!this.replica.song.tracks[id]?.frozen) this.engineLoaded.set(slot, plugin.id);
          if (this.pluginProblem?.name === plugin.name) this.pluginProblem = null;
        } else if (this.engineStatus.state === "ready" && this.engineStatus.generation === generation && !/link with the engine closed|engine stopped|not running/i.test(r.error)) {
          // The plugin itself failed: not again on its own (the user can choose it again).
          this.engineRefused.add(key);
          this.pluginProblem = { name: plugin.name, error: r.error };
        }
        // Otherwise the engine went down meanwhile (03/11/2026): the new one loads it again (the
        // new engine may already be up, and it skipped this plugin while it was loading here).
        else setTimeout(() => this.ensurePlugins(), 500);
        this.player.setup();
        this.ensureSamplers();
        this.changed();
      });
    }
    this.ensureSamplers();
  }

  /**
   * SA2: every sampler's slot has its sound and its controls, sent again when they change. From the
   * song heard, so Con / Sin and proposals reach it too.
   */
  private ensureSamplers(): void {
    if (this.engineStatus.state !== "ready" || this.leaving) return;
    const song = this.heard();
    for (const slot of [...this.samplersSent.keys()]) if (this.engineLoaded.get(slot) !== SAMPLER_PLUGIN.id) this.samplersSent.delete(slot);
    for (const id of song.trackOrder) {
      const track = song.tracks[id]!;
      if (!isSampler(track)) continue;
      const slot = this.stripOf(track);
      if (this.engineLoaded.get(slot) !== SAMPLER_PLUGIN.id) continue;
      const file = track.sampler?.sound?.file ?? null;
      const controls = samplerControls(track.sampler);
      // A control whose lane went needs its value again: the engine kept the lane's last one.
      const sig = JSON.stringify([controls, Object.keys(track.automation ?? {}).filter((k) => k.startsWith("inst:"))]);
      const before = this.samplersSent.get(slot);
      if (before?.file === file && before.sig === sig) continue;
      const same = before !== undefined && before.file === file;
      const now = { file, sig, state: same ? before.state : file ? ("loading" as const) : ("ready" as const) };
      this.samplersSent.set(slot, now);
      void this.bridge.engineSampler(slot, same ? null : file, controls).then((r) => {
        // Changed again meanwhile: whoever asked last for a sound says how it went.
        const current = this.samplersSent.get(slot);
        if (same || current?.file !== file) return;
        current.state = r.ok ? "ready" : "failed";
        this.changed();
      });
    }
  }
  private samplersSent = new Map<number, { file: string | null; sig: string; state: "loading" | "ready" | "failed" }>();

  /** How a sampler's sound is in the engine; null when it is not there yet (no engine, or another instrument). */
  samplerState(trackId: string): "loading" | "ready" | "failed" | null {
    const track = this.replica.song.tracks[trackId];
    return track ? (this.samplersSent.get(this.stripOf(track))?.state ?? null) : null;
  }

  /** SA2: a sampler as it would be while a control moves: only the sound changes (the song, on release). */
  previewSampler(trackId: string, settings: SamplerSettings): void {
    const track = this.replica.song.tracks[trackId];
    const sent = track && this.samplersSent.get(this.stripOf(track));
    if (!sent || this.engineStatus.state !== "ready") return;
    // What the song says goes again after this, whatever it is by then.
    sent.sig = "";
    void this.bridge.engineSampler(this.stripOf(track), null, samplerControls(settings));
  }

  /** The user chose this plugin for a track: try it again even if it failed before. */
  retryPlugin(trackId: string, pluginId: string): void {
    const track = this.replica.song.tracks[trackId];
    if (track) this.engineRefused.delete(`${this.stripOf(track)}:${pluginId}`);
    this.pluginProblem = null;
  }

  /** "Abrir ventana del instrumento": the plugin's own window, from the engine. */
  async showPlugin(trackId: string): Promise<boolean> {
    const track = this.replica.song.tracks[trackId];
    if (!track) return false;
    const slot = this.stripOf(track);
    const ok = await this.bridge.engineShow(slot);
    this.bridge.log({ type: "engine_window", slot, ok });
    return ok;
  }

  /** Is the plugin of this track loaded and ready to sound? */
  pluginReady(trackId: string, pluginId: string): boolean {
    const track = this.replica.song.tracks[trackId];
    if (!track || this.engineStatus.state !== "ready" || this.engineLoaded.get(this.stripOf(track)) !== pluginId) return false;
    // A sampler still reading its sound would be exported silent. One whose sound is missing stays silent.
    return pluginId !== SAMPLER_PLUGIN.id || this.samplerState(trackId) !== "loading";
  }

  subscribe = (l: () => void): (() => void) => {
    this.listeners.add(l);
    return () => this.listeners.delete(l);
  };
  getVersion = (): number => this.version;
  private changed(): void {
    this.version++;
    for (const l of this.listeners) l();
  }

  /** What plays: the song, or the song without the last AI intervention (with the current loop and cursor). */
  private heard(): Song {
    const song = this.replica.song;
    const p = currentProposal(this.replica.undo.proposals);
    const withIt = !!p && !p.stale && this.proposalListen === "with";
    const without = this.compare === "without" && !!this.before;
    // A frozen track sounds as the audio track it is meanwhile (core frozen.ts).
    if (!withIt && !without) return songAsHeard(song);
    // The same song while nothing changes (P1: the player sends the engine a new song when this
    // one changes, and the player asks every 25 ms).
    const key = [song, song.revision, p, withIt, without, this.before?.song];
    const cached = this.heardCache;
    if (cached && cached.key.every((v, i) => Object.is(v, key[i]))) return cached.song;
    let out = song;
    if (withIt) {
      const proposed = songWithProposal(song, p!);
      if (proposed) out = { ...proposed, context: song.context };
      else if (without) out = { ...this.before!.song, context: song.context };
    } else out = { ...this.before!.song, context: song.context };
    out = songAsHeard(out);
    this.heardCache = { key, song: out };
    return out;
  }

  private heardCache: { key: unknown[]; song: Song } | null = null;

  /** The proposal bar's Con / Sin (and B while it shows). */
  setProposalListen(mode: "with" | "without"): void {
    if (mode === this.proposalListen) return;
    this.proposalListen = mode;
    this.player.setup();
    this.sendMix();
    this.syncInserts();
    this.bridge.log({ type: "compare_proposal", mode });
    this.changed();
  }

  /** B, or the Con / Sin buttons: hear the song with or without the last AI intervention. */
  async setCompare(mode: "with" | "without"): Promise<void> {
    if (mode === this.compare) return;
    if (mode === "with") {
      this.resetCompare();
      return;
    }
    const last = this.replica.undo.lastAi;
    if (!last || this.take) return;
    if (this.before?.revision !== last.revision) {
      const song = await this.bridge.songBefore();
      if (!song || this.replica.undo.lastAi?.revision !== last.revision) return;
      this.before = { revision: last.revision, song };
    }
    this.compare = "without";
    this.player.setup(); // the AI may have changed sounds or the mix
    this.sendMix();
    this.syncInserts();
    this.bridge.log({ type: "compare", mode: "without", revision: last.revision });
    this.changed();
  }

  toggleCompare(): void {
    const p = currentProposal(this.replica.undo.proposals);
    if (p && !p.stale) return this.setProposalListen(this.proposalListen === "with" ? "without" : "with");
    void this.setCompare(this.compare === "with" ? "without" : "with");
  }

  private resetCompare(): void {
    const was = this.compare;
    this.compare = "with";
    this.before = null;
    if (was === "without") {
      this.player.setup();
      this.sendMix();
      this.syncInserts();
      this.changed();
    }
  }

  async init(): Promise<void> {
    try {
      const sf = await this.bridge.soundFont();
      if (!sf) {
        this.status = "none";
        this.changed();
        return;
      }
      const engine = new Engine();
      engine.onStats = (st) => {
        this.stats.lateEvents += st.lateEvents;
        this.stats.maxLoad = Math.max(this.stats.maxLoad, st.maxLoad);
        this.stats.seconds++;
      };
      const info = await engine.init(sf, "worklet.js", false);
      this.engine = engine;
      this.router = new SoundRouter({
        inner: engine,
        external: () => this.externalStrips(),
        externalChannels: () => this.externalChannels(),
        port: () => this.outPort(),
        delayMs: () => engine.outputLatencyMs,
        plugin: () => this.pluginStrips(),
        clips: () => this.clipStrips(),
        engine: () => this.enginePort(),
        builtin: () => this.builtinPort(),
      });
      this.player.setEngine(this.router);
      this.ensureBanks();
      this.builtinWhere = await this.bridge.builtinSounds();
      this.ensureEngineSounds();
      this.status = "ready";
      this.bridge.log({ type: "sound_ready", ...info, baseLatencyMs: engine.baseLatencyMs, outputLatencyMs: engine.outputLatencyMs });
    } catch (error) {
      this.status = "error";
      this.bridge.log({ type: "sound_failed", error: String(error) });
    }
    this.changed();
    void this.attachMidi();
  }

  // -------------------------------------------------------------------------
  // Sound banks the user installed

  async refreshBanks(): Promise<void> {
    try {
      this.banks = await this.bridge.sounds();
    } catch {
      this.banks = [];
    }
    for (const [id, state] of this.bankStates) if (state === "missing" || state === "error") this.bankStates.delete(id);
    this.changed();
    this.ensureBanks();
  }

  openSoundsFolder(): void {
    this.bridge.openSoundsFolder();
  }

  importSounds(files: File[]): Promise<string[]> {
    return this.bridge.importSounds(files);
  }

  openLink(url: string): void {
    this.bridge.openLink(url);
  }

  bankStatus(id: string): BankStatus | null {
    return this.bankStates.get(id) ?? null;
  }

  bank(id: string): SoundBankInfo | undefined {
    return this.banks.find((b) => b.id === id);
  }

  /** Loads the banks the song's tracks use and are not loaded yet. */
  private ensureBanks(): void {
    const engine = this.engine;
    if (!engine) return;
    const wanted = new Set<string>();
    for (const id of this.replica.song.trackOrder) {
      const s = this.replica.song.tracks[id]?.sound;
      if (s) wanted.add(s.bank);
    }
    for (const id of wanted) {
      if (this.bankStates.has(id)) continue;
      if (!this.bank(id)) {
        this.bankStates.set(id, "missing");
        this.changed();
        continue;
      }
      this.bankStates.set(id, "loading");
      this.changed();
      const t0 = performance.now();
      engine
        .addBank(id, () => this.bridge.soundBank(id))
        .then(() => {
          this.bankStates.set(id, "ready");
          this.bridge.log({ type: "bank_loaded", bank: id, ms: Math.round(performance.now() - t0) });
          this.player.setup();
          this.ensureEngineSounds();
        })
        .catch((error: unknown) => {
          this.bankStates.set(id, "error");
          this.bridge.log({ type: "bank_failed", bank: id, error: String(error) });
        })
        .finally(() => this.changed());
    }
  }

  /** Where live input and auditions play: the active track's channel and strip. */
  private channel(): Target {
    const track = activeTrack(this.replica.song);
    return track ? { ch: track.channel, strip: this.stripOf(track) } : { ch: 0, strip: 0 };
  }

  // -------------------------------------------------------------------------
  // Transport

  playStop(): void {
    if (this.player.playing) this.stop();
    else if (this.freezing) this.onSay(this.t("freezeNoPlay"));
    else this.player.play(this.replica.song.context.cursor);
  }

  stop(): void {
    this.player.stop();
  }

  /** Back to the start of the song; if it was playing, it goes on playing from there. */
  toStart(): void {
    if (this.take) return; // a take keeps its place
    const playing = this.player.playing;
    if (playing) this.player.stop();
    void this.replica.setContext({ cursor: 0 });
    if (playing) this.player.play(0);
    this.onToStart();
  }

  /**
   * The start point (the cursor), placed by hand on a ruler (13/12/2026): stopped, playback will
   * start there; playing, it goes on from there at once, as in Studio One. A take keeps its place.
   */
  placeStart(tick: number): void {
    const at = Math.max(0, Math.round(tick));
    void this.replica.setContext({ cursor: at });
    if (!this.player.playing || this.take) return;
    this.player.stop();
    this.player.play(at);
  }

  /** The window brings the start into view (set by App). */
  onToStart: () => void = () => {};

  /**
   * The loop button: on while there is a loop region. Off removes the region. On without a region
   * creates one: the selection's bars, or the section under the cursor, or four bars from the cursor.
   */
  toggleLoop(): void {
    const song = this.replica.song;
    if (song.context.loop) {
      void this.replica.setContext({ loop: null });
      return;
    }
    const meter = song.meter;
    const selected = song.context.selection.map((id) => song.notes[id]).filter((n) => n !== undefined);
    let startBar: number;
    let endBar: number;
    if (selected.length > 0) {
      startBar = barAt(meter, Math.min(...selected.map((n) => n.start)));
      endBar = barAt(meter, Math.max(...selected.map((n) => n.start + n.duration)) - 1);
    } else {
      const bar = barAt(meter, song.context.cursor);
      const section = orderedSections(song).find((sec) => sec.startBar <= bar && sec.endBar >= bar);
      startBar = section?.startBar ?? bar;
      endBar = section?.endBar ?? bar + 3;
    }
    void this.replica.setContext({ loop: { start: barStart(meter, startBar), end: barStart(meter, endBar + 1) } });
  }

  toggleMetronome(): void {
    this.player.metronome = !this.player.metronome;
    this.changed();
  }

  /** R: start recording on the active track after the count-in, or stop and keep the take. */
  toggleRecord(): void {
    if (this.take) {
      this.stop();
      return;
    }
    const track = activeTrack(this.replica.song);
    if (!track) return;
    if (this.freezing) return this.onSay(this.t("freezeNoPlay"));
    // A take in it would have nowhere to go.
    if (track.frozen) return this.onSay(this.t("frozenNoRecord", { name: track.name }));
    this.resetCompare(); // a take goes into the song as it is, so it is heard as it is
    if (this.player.playing) this.player.stop();
    const from = this.replica.song.context.cursor;
    this.take = { trackId: track.id, open: new Map(), notes: [], pedalDown: null, pedal: [], from };
    this.player.play(from, { countIn: this.countInBars, metronome: true, noLoop: true });
    this.draftTimer = setInterval(() => this.showDraft(), 100);
    this.changed();
  }

  // -------------------------------------------------------------------------
  // The take

  private recordLive(kind: "on" | "off", pitch: number, velocity: number, tick: number | null): void {
    const take = this.take;
    if (!take || tick === null) return;
    if (kind === "on") {
      take.open.set(pitch, { start: tick, velocity });
    } else {
      const open = take.open.get(pitch);
      if (!open) return;
      take.open.delete(pitch);
      take.notes.push({ pitch, start: open.start, duration: Math.max(1, tick - open.start), velocity: open.velocity });
    }
    this.showDraft();
  }

  private recordCc(cc: number, value: number, tick: number | null): void {
    const take = this.take;
    if (!take || tick === null || cc !== 64) return;
    if (value >= 64 && take.pedalDown === null) take.pedalDown = tick;
    else if (value < 64 && take.pedalDown !== null) {
      if (tick > take.pedalDown) take.pedal.push({ start: take.pedalDown, end: tick });
      take.pedalDown = null;
    }
  }

  private showDraft(): void {
    const take = this.take;
    if (!take) return;
    const now = this.player.position() ?? take.from;
    const open = [...take.open].map(([pitch, o]) => ({ pitch, start: o.start, duration: Math.max(1, now - o.start), velocity: o.velocity }));
    this.onDraft(
      [...take.notes, ...open].map((n, i) => ({ ...n, id: `rec${i}`, trackId: take.trackId, createdBy: { by: "user" }, shapedBy: { by: "user" } })),
    );
  }

  /** Called when the transport stops: closes held notes and sends the take as one command. */
  private finishTake(): void {
    const take = this.take;
    this.take = null;
    if (this.draftTimer) clearInterval(this.draftTimer);
    this.draftTimer = null;
    this.player.metronome = false;
    this.onDraft([]);
    if (!take) return;
    const end = Math.max(take.from, ...take.notes.map((n) => n.start + n.duration), ...[...take.open.values()].map((o) => o.start + PPQ / 4));
    for (const [pitch, o] of take.open) take.notes.push({ pitch, start: o.start, duration: Math.max(1, end - o.start), velocity: o.velocity });
    if (take.pedalDown !== null && end > take.pedalDown) take.pedal.push({ start: take.pedalDown, end });
    const notes = take.notes.filter((n) => n.start >= 0).sort((a, b) => a.start - b.start || a.pitch - b.pitch);
    this.changed();
    if (notes.length === 0) return;
    const track = this.replica.song.tracks[take.trackId];
    const first = Math.min(...notes.map((n) => n.start));
    const last = Math.max(...notes.map((n) => n.start + n.duration));
    const key = (notes.length === 1 ? "hRecordOne" : "hRecordMany") as keyof Strings;
    const label = this.t(key, { n: notes.length, track: track?.name ?? "", bars: barRange(this.replica.song.meter, first, last) });
    const commands: Parameters<Replica["run"]>[1] = [{ type: "addNotes", trackId: take.trackId, notes }];
    if (take.pedal.length && track) {
      // Recorded pedal replaces the old pedal inside the recorded stretch.
      const kept = track.pedal.filter((p) => p.end <= first || p.start >= last);
      commands.push({ type: "setPedal", trackId: take.trackId, spans: [...kept, ...take.pedal] });
    }
    void this.replica.run(label, commands).then((r) => {
      if (r.ok) void this.replica.setContext({ selection: r.results[0] as string[] });
    });
  }

  // -------------------------------------------------------------------------
  // Playing: the computer keyboard as a piano, MIDI input, auditioning

  toggleGuide(): void {
    this.keyGuide = !this.keyGuide;
    try {
      localStorage.setItem("fh.keyGuide", this.keyGuide ? "1" : "0");
    } catch {
      /* no storage: the choice lasts this session */
    }
    this.changed();
  }

  /** Physical keys held down right now (the guide lights them). */
  heldKeys(): ReadonlySet<string> {
    return new Set(this.held.keys());
  }

  /** Every note played by hand that is down, whatever plays it, and since when. */
  heldPitches(): ReadonlyMap<number, number> {
    return this.player.heldPitches();
  }

  /** A sampler shows the keys that are down. */
  private onSampler(): boolean {
    return isSampler(activeTrack(this.replica.song));
  }

  /** The computer keyboard as a piano, on or off; on, its A is this note. */
  pianoFrom(base: number): void {
    if (!this.pianoMode) this.keyboard = { ...this.keyboard, base };
    this.togglePiano();
  }

  togglePiano(): void {
    this.pianoMode = !this.pianoMode;
    if (!this.pianoMode) this.releaseAll();
    this.changed();
  }

  /** Returns true when the key was a piano key (and must not reach the shortcuts). */
  keyDown(e: KeyboardEvent): boolean {
    if (!this.pianoMode || e.repeat) return this.pianoMode && !!keyAction(e.code, this.keyboard, { ctrl: e.ctrlKey, meta: e.metaKey, alt: e.altKey });
    const action = keyAction(e.code, this.keyboard, { ctrl: e.ctrlKey, meta: e.metaKey, alt: e.altKey });
    if (!action) return false;
    if (action.type === "note") {
      if (action.note > 127 || this.held.has(e.code)) return true;
      this.held.set(e.code, action.note);
      this.player.liveOn(action.note, this.keyboard.velocity, this.channel(), e.timeStamp, "keyboard");
      if (this.keyGuide || this.onSampler()) this.changed();
    } else {
      this.releaseAll();
      this.keyboard = action.state;
      this.changed();
    }
    return true;
  }

  keyUp(e: KeyboardEvent): boolean {
    const note = this.held.get(e.code);
    if (note === undefined) return false;
    this.held.delete(e.code);
    this.player.liveOff(note);
    if (this.keyGuide || this.onSampler()) this.changed();
    return true;
  }

  releaseAll(): void {
    for (const note of this.held.values()) this.player.liveOff(note);
    const had = this.held.size > 0;
    this.held.clear();
    if (had && (this.keyGuide || this.onSampler())) this.changed();
  }

  // -------------------------------------------------------------------------
  // MIDI out (H4): to Studio One through a virtual port (loopMIDI on Windows)

  /** Strips of the tracks that sound in the other program. */
  externalStrips(): Set<number> {
    const out = new Set<number>();
    for (const t of this.heardTracks()) if (t.output === "external") out.add(this.stripOf(t));
    return out;
  }

  /** Their MIDI channels. */
  externalChannels(): Set<number> {
    const out = new Set<number>();
    for (const id of this.replica.song.trackOrder) {
      const t = this.replica.song.tracks[id];
      if (t?.output === "external") out.add(t.channel);
    }
    return out;
  }

  /** The chosen port, if the system has it now. */
  private outPort(): MidiPort | null {
    if (!this.midiAccess || !this.outName) return null;
    for (const o of this.midiAccess.outputs.values()) if (o.name === this.outName) return o as unknown as MidiPort;
    return null;
  }

  /** "ready": sending; "none": no port chosen; "missing": the chosen one is not there (loopMIDI closed?). */
  get outStatus(): "ready" | "none" | "missing" {
    if (!this.outName) return "none";
    return this.outPort() ? "ready" : "missing";
  }

  /**
   * P2: how far ahead the engine works the song. Playback stops first: the engine starts the new
   * buffer with that much silence and the cursor's latency changes with it.
   */
  /** P5: Ajustes › Sonido is open (true) or closed: while open, what it shows follows the engine. */
  watchOutputs(on: boolean): void {
    this.outputsWatched = on;
    if (on) void this.refreshOutputs();
  }

  async refreshOutputs(): Promise<void> {
    const info = await this.bridge.outputs();
    // A choice on its way wins over an older reading.
    if (this.outputsBusy) return;
    this.outputs = info;
    this.changed();
  }

  /**
   * P5: plays through another output, mode, block or rate. Playback stops first: the device
   * closes and opens again, and the plugins are prepared again at its rate and block.
   */
  async chooseOutput(setting: OutputSetting): Promise<void> {
    this.player.stop();
    this.outputsBusy = true;
    if (this.outputs) this.outputs = { ...this.outputs, setting };
    this.changed();
    try {
      const info = await this.bridge.setOutput(setting);
      this.outputs = info ?? (await this.bridge.outputs());
    } finally {
      this.outputsBusy = false;
      this.changed();
    }
  }

  async chooseProtection(level: ProtectionLevel): Promise<void> {
    if (level === this.protection) return;
    this.player.stop();
    this.protection = level;
    this.changed();
    this.protection = await this.bridge.setProtection(level);
    this.changed();
  }

  async chooseOutPort(name: string | null): Promise<void> {
    this.player.stop();
    this.outName = await this.bridge.setMidiOutPort(name);
    this.relisten();
    this.bridge.log({ type: "midi_out_port", name: this.outName, found: this.outStatus === "ready" });
    this.changed();
  }

  private refreshOutPorts(): void {
    this.outPorts = this.midiAccess ? [...this.midiAccess.outputs.values()].map((o) => o.name ?? "").filter(Boolean) : [];
    this.changed();
  }

  private async attachMidi(): Promise<void> {
    this.outName = await this.bridge.midiOutPort().catch(() => null);
    if (!("requestMIDIAccess" in navigator)) return;
    try {
      const access = await navigator.requestMIDIAccess();
      this.midiAccess = access;
      this.refreshOutPorts();
      const listen = () => {
        for (const input of access.inputs.values()) {
          // Never our own output coming back (loopMIDI): it would feed itself.
          if (isOwnLoopback(input.name, this.outName)) {
            input.onmidimessage = null;
            continue;
          }
          input.onmidimessage = (m) => {
            const [status = 0, a = 0, b = 0] = m.data ?? [];
            const kind = status & 0xf0;
            if (kind === 0x90 && b > 0) this.player.liveOn(a, b, this.channel(), m.timeStamp, "midi");
            else if (kind === 0x80 || (kind === 0x90 && b === 0)) this.player.liveOff(a);
            else if (kind === 0xb0) this.player.liveCc(a, b, this.channel());
          };
        }
      };
      listen();
      this.relisten = listen;
      access.onstatechange = () => {
        listen();
        this.refreshOutPorts();
      };
    } catch (error) {
      this.bridge.log({ type: "midi_unavailable", error: String(error) });
    }
  }

  /** A fader moving: hear it now; the song gets the value on release. */
  previewMix(trackId: string, volume: number, pan: number): void {
    const track = this.replica.song.tracks[trackId];
    if (!track) return;
    this.player.previewMix({ ch: track.channel, strip: this.stripOf(track) }, volume, pan);
    // The strip's fader is audio in the engine (part D: the built-in sounds' too): move it there.
    if (track.output !== "external" && this.engineStatus.state === "ready") {
      const tracks = this.heardTracks().map((t) => (t.id === trackId ? { ...t, volume, pan } : t));
      const mine = engineStrips(tracks.map((t) => ({ ...t, strip: this.stripOf(t) })), [], audible(this.heard())).filter((st) => st.track === trackId);
      this.bridge.engineMix(mine);
    }
  }

  /** F2.2 part D: a send's level while it moves (the song changes on release; 0: as if gone). */
  previewSend(sourceId: string, busId: string, level: number, pre?: boolean): void {
    if (this.engineStatus.state !== "ready") return;
    const song = this.heard();
    const source = song.tracks[sourceId] ?? song.buses?.[sourceId];
    if (!source || !song.buses?.[busId]) return;
    const others = (source.sends ?? []).filter((x) => x.bus !== busId);
    const was = source.sends?.find((x) => x.bus === busId);
    const sends = [...others, { bus: busId, level, ...((pre ?? was?.pre) ? { pre: true as const } : {}) }];
    const changed: Song = song.tracks[sourceId]
      ? { ...song, tracks: { ...song.tracks, [sourceId]: { ...song.tracks[sourceId]!, sends } } }
      : { ...song, buses: { ...song.buses, [sourceId]: { ...song.buses[sourceId]!, sends } } };
    const routing = engineRouting(changed, (t) => this.stripOf(t), (id) => this.busIndexOf(id));
    // Sent as it is; the next mix sends the song's own routing (the signature differs).
    this.routingSent = "";
    this.bridge.engineRouting(routing);
  }

  /** F2.2 part D: a bus's fader or pan while it moves (the song changes on release). */
  previewBus(busId: string, volume: number, pan: number): void {
    if (this.engineStatus.state !== "ready") return;
    const song = this.heard();
    const bus = song.buses?.[busId];
    if (!bus) return;
    const changed = { ...song, buses: { ...song.buses, [busId]: { ...bus, volume, pan } } };
    this.bridge.engineMix([], undefined, engineBuses(changed, (id) => this.busIndexOf(id), audible(song)).filter((b) => b.id === busId));
  }

  /** F2.2 part B: the master fader while it moves (the song changes on release). */
  previewMaster(volume: number): void {
    if (this.engineStatus.state === "ready") this.bridge.engineMix([], masterGain(volume));
  }

  /** SA2: a key of the sampler's own keyboard, for as long as it is held (recorded, as any played key). */
  playKey(pitch: number, down: boolean): void {
    if (down) this.player.liveOn(pitch, 100, this.channel());
    else this.player.liveOff(pitch);
    this.changed();
  }

  audition(pitch: number, velocity: number): void {
    const song = this.replica.song;
    const track = song.tracks[song.context.activeTrackId ?? ""];
    if (isTransitions(track)) this.player.audition(pitch, velocity, this.channel(), PREVIEW_MS, previewControllers(song));
    else this.player.audition(pitch, velocity, this.channel());
  }
}
