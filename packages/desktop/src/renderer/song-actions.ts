/**
 * Song-level editing: tracks and instruments, tempo, meter, key and title,
 * sections, chords and annotations. Every action is one command list (one undo step) with its
 * sentence in the history. Also holds which field is being typed into (one at a time).
 */
import { SAMPLER_PLUGIN, type SamplerChanges, type SamplerControlId, isOwnInstrument, isSampler, samplerText, TRANSITIONS_PLUGIN, TRANSITIONS_TUNE, isTransitions, BUS_NAME_MAX, EFFECT_NAME_MAX, type InsertSpec, type Sidechain, type CurveModule, type CurvePoint, OWN_EFFECTS, OWN_KINDS, busList, findInsert, insertName, kindName, paramDefs, parseParamValue, reaches } from "@fourhands/core";
import {
  type CommandData,
  type KeySignature,
  type Song,
  type Track,
  type TrackSound,
  barAt,
  barStart,
  barTicks,
  beatTicks,
  bpmAt,
  formatPosition,
  keyAt,
  orderedSections,
  orderedTracks,
  parseTempoChanges,
  tempoMarks,
  tempoChangesText,
  nextChannel,
} from "@fourhands/core";
import type { AudioLayer } from "./audio-layer.js";
import type { EffectItem, SoundItem } from "../shared/sound-catalog.js";
import { type LibraryCard, emptyCard, newCardId } from "../shared/library-cards.js";
import type { ViewStore } from "./view.js";
import type { SkillImportResult, SoundBankInfo } from "../shared/protocol.js";
import { type Bridge, type StripEvent, memoryBridge } from "./bridge.js";
import type { AddedAudio } from "../shared/protocol.js";
import { arrivesAs } from "../shared/samples.js";
import { SamplesStore, placeInSong } from "./samples-store.js";
import type { BankPreset } from "../shared/soundbank-info.js";
import type { Lang, Strings, Translate } from "../shared/i18n.js";
import { activeTrack } from "./context.js";
import type { Editor, MenuItem } from "./editor.js";
import { type AddedSound, SAMPLER_SECONDS, type SoundSource, samplerLabel, soundChanges } from "../shared/sampler.js";
import { TRANSITION_CONTROLS, transitionsName } from "../shared/transitions.js";
import { PALETTE, type PaletteItem, instrumentName, paletteName } from "../shared/instruments.js";
import { barRange, keyName, noteName } from "./music.js";
import { type ClipFile, type ClipFit, type ClipShaping, MidiFileError, type Part, REPEAT_MAX, clipName, clipSource, isAudioTrack, midiFragment, partAt, trackParts } from "@fourhands/core";
import { heardCommands, type NotesKind } from "../shared/heard.js";
import type { NotesWorking } from "../shared/protocol.js";
import { type MidiDropTarget, baseName, isMidiFile, planMidiDrop } from "../shared/midi-drop.js";
import { gridTicks, snapNearest } from "./roll/geometry.js";
import type { Replica } from "./replica.js";
import { SIZE, TRACK_PALETTE, trackColor, trackColorIndex } from "./theme.js";
import { dbToVolume, formatDb, parseDb, parsePan, parseReverb, volumeToDb } from "../shared/mix.js";
import { formatBpm, formatGain, formatSeconds, signed, clipArrivesWith } from "../shared/clip-fit.js";
import { canFreeze, frozenStale } from "@fourhands/core";
import { SILENCE_DB, type AutoPoint, laneValueAt, lanesOf, parseLaneKey } from "@fourhands/core";
import { staticValue } from "../shared/automation.js";
import { paramLabel } from "../shared/param-labels.js";

/** A new send starts at half (−6 dB): heard, and with room both ways (F2.2 part D). */
const DEFAULT_SEND = 0.5;

/** The sections of Ajustes, in their order. */
export const SETTINGS_SECTIONS = ["ai", "sound", "plugins", "midi", "folders", "advanced"] as const;
export type SettingsSection = (typeof SETTINGS_SECTIONS)[number];

/** What is being typed into right now. */
export type Typing =
  | { kind: "trackName"; id: string }
  | { kind: "trackVolume"; id: string }
  | { kind: "trackPan"; id: string }
  | { kind: "title" }
  | { kind: "tempo" }
  | { kind: "section"; id: string }
  | { kind: "chord"; tick: number }
  | { kind: "annotation"; id: string | null; tick: number }
  /** A tempo change typed on the Tempo ruler (H4); `editing` is the tick of the change being rewritten. */
  | { kind: "tempoChange"; tick: number; editing: number | null }
  | { kind: "effectName"; id: string }
  /** F2.2 part D: a bus's name, and a send's level typed in place (0–100). */
  | { kind: "busName"; id: string }
  | { kind: "sendLevel"; source: string; bus: string };

/** What the palette gives: an instrument of the default bank, or a preset of an installed bank. */
export type SoundChoice = { kind: "default"; item: PaletteItem } | { kind: "bank"; bank: SoundBankInfo; preset: BankPreset };

/**
 * A2 (03/11/2026): no longer 15 (one per MIDI channel). Each track has a strip of its own in the
 * engine (512, with the metronome); past 15, tracks share MIDI channels for a DAW and a .mid file.
 */
export const MAX_TRACKS = 500;

const METERS: [number, number][] = [
  [2, 4],
  [3, 4],
  [4, 4],
  [5, 4],
  [2, 2],
  [3, 8],
  [6, 8],
  [9, 8],
  [12, 8],
];

export class SongActions {
  typing: Typing | null = null;
  mixer: { trackId: string; x: number; y: number } | null = null;
  /**
   * Ajustes: the section open, or null when closed. Tu IA, the sound
   * banks, the plugins, MIDI, the folders and the test tools live here, not in the Help menu.
   */
  settings: SettingsSection | null = null;
  /** A short message at the bottom of the window, gone after a few seconds. */
  notice: string | null = null;
  /** F2.2 part C: the effect slot selected in the console (Supr removes it). */
  selectedEffect: string | null = null;
  /** F2.2 part D: the bus selected in the console (Supr removes it, after an effect). */
  selectedBus: string | null = null;
  /**
   * The Sonidos tab shows instruments or effects (04/11/2026), and where an effect goes from
   * there: a track's chain or the Master's (null: the active track).
   */
  soundsMode: "instruments" | "effects" | "samples" = "instruments";
  /** 30/12/2026: the sample browser, the third face of Sonidos. */
  readonly samples: SamplesStore;
  /** F2.2 part C2: the window of an own effect that is open (one at a time), and where it was left. */
  effectWindow: { id: string } | null = null;
  effectWindowPos: { left: number; top: number } | null = null;
  fxTarget: string | null = null;
  private noticeTimer: ReturnType<typeof setTimeout> | null = null;

  say(text: string): void {
    this.notice = text;
    if (this.noticeTimer) clearTimeout(this.noticeTimer);
    this.noticeTimer = setTimeout(() => {
      this.notice = null;
      this.changed();
    }, 4000);
    this.changed();
  }

  /** Sound banks dropped onto the window go to the sounds folder. */
  async dropSounds(files: File[]): Promise<void> {
    if (!this.audio) return;
    const added = await this.audio.importSounds(files);
    this.say(added.length ? this.t("soundsAdded", { names: added.join(", ") }) : this.t("soundsNotAdded"));
    if (added.length) void this.audio.refreshBanks();
  }
  version = 0;
  private listeners = new Set<() => void>();

  constructor(
    private readonly replica: Replica,
    private readonly editor: Editor,
    private readonly t: Translate,
    private readonly lang: Lang,
    private readonly audio: AudioLayer | null = null,
    private readonly bridge: Bridge | null = null,
    private readonly viewStore: ViewStore | null = null,
  ) {
    // Also when the user's AI asked for it (get_clip_notes): the clip shows it the same.
    this.bridge?.onEngineStrip((e) => this.stripAction(e));
    this.samples = new SamplesStore(bridge ?? memoryBridge(this.song), () => this.song);
    if (this.audio) this.audio.onSay = (text) => this.say(text);
    this.replica.onFrozen = (name) => {
      const text = this.t("frozenLocked", { name });
      this.say(text);
      return text;
    };
    this.bridge?.onNotesWorking((w) => {
      this.notesWorking = w;
      this.changed();
    });
  }

  // -------------------------------------------------------------------------
  // Sonidos: the browser is the door to a track's sound

  /** A context menu for a panel (the browser's rows). */
  menu(x: number, y: number, items: MenuItem[]): void {
    this.editor.openMenu(x, y, items);
  }

  closeMenus(): void {
    this.editor.closeMenus();
  }

  /** Opens the Sonidos tab for this track (it becomes the active one). */
  setSoundsMode(mode: SongActions["soundsMode"]): void {
    if (this.soundsMode === mode) return;
    this.soundsMode = mode;
    if (mode !== "effects") this.fxTarget = null;
    this.changed();
  }

  /** Effects from the browser go to the Master, or to the active track (null). */
  setFxTarget(target: "master" | null): void {
    this.fxTarget = target;
    this.changed();
  }

  /** «Todos los efectos…»: the Sonidos tab with the effects, for that chain ("master" or a track). */
  openEffects(target: string): void {
    this.editor.closeMenus();
    this.soundsMode = "effects";
    this.fxTarget = target === "master" ? "master" : null;
    if (target !== "master" && this.song.tracks[target] && this.song.context.activeTrackId !== target) void this.replica.setContext({ activeTrackId: target });
    this.changed();
    const v = this.viewStore?.state;
    if (!v) return;
    const compact = typeof window !== "undefined" && window.innerWidth < SIZE.compactBelow;
    const folded = compact ? !v.compactPanel : !v.panelOpen;
    this.viewStore!.set({ panelOpen: true, panelTab: "sounds", compactPanel: true, panelPeek: folded });
  }

  /** Where an effect from the browser goes now: the Master, or the active track. */
  effectTarget(): string | null {
    if (this.fxTarget === "master") return "master";
    return activeTrack(this.song)?.id ?? null;
  }

  /** An effect of the catalog onto a chain (double click in the browser, or dropped on a slot). */
  addEffectItem(item: EffectItem, target: string, index?: number): void {
    const spec: InsertSpec = item.target.kind === "plugin" ? { kind: "plugin", plugin: { id: item.target.plugin.id, name: item.target.plugin.name } } : { kind: item.target.kind };
    this.addEffect(target, spec, index);
    this.audio?.rememberSound(item.key);
  }

  openSounds(trackId: string): void {
    if (!this.song.tracks[trackId]) return;
    this.editor.closeMenus();
    this.soundsMode = "instruments";
    this.fxTarget = null;
    if (this.song.context.activeTrackId !== trackId) void this.replica.setContext({ activeTrackId: trackId });
    const v = this.viewStore?.state;
    if (!v) return;
    // Folded, it opens only for this: once the sound is chosen it folds again (panelPeek).
    const compact = typeof window !== "undefined" && window.innerWidth < SIZE.compactBelow;
    const folded = compact ? !v.compactPanel : !v.panelOpen;
    // A1: an audio track has no instrument to choose: its card says what it plays.
    if (isAudioTrack(this.song.tracks[trackId])) {
      this.viewStore!.set({ panelOpen: true, panelTab: "track", compactPanel: true, panelPeek: folded });
      return;
    }
    this.viewStore!.set({ panelOpen: true, panelTab: "sounds", compactPanel: true, panelPeek: folded || (v.panelPeek && v.panelTab === "sounds") });
  }

  /** A sound of the catalog on a track (double click, Enter, or dropped on its header). */
  applySound(trackId: string, item: SoundItem): void {
    const choice = this.choiceOf(item);
    if (item.target.kind === "plugin") this.choosePlugin(trackId, item.target.plugin);
    else if (choice) this.setInstrument(trackId, choice);
    else return;
    this.audio?.rememberSound(item.key);
    this.foldIfPeeking();
  }

  /** The column opened only to choose a sound: the sound is chosen, it folds again. */
  private foldIfPeeking(): void {
    const v = this.viewStore?.state;
    if (!v?.panelPeek) return;
    const compact = typeof window !== "undefined" && window.innerWidth < SIZE.compactBelow;
    this.viewStore!.set(compact ? { compactPanel: false, panelPeek: false } : { panelOpen: false, panelPeek: false });
  }

  /** A sound dropped on an empty part of the arrangement: a new track with it. */
  async addTrackWithSound(item: SoundItem): Promise<void> {
    const choice = this.choiceOf(item) ?? { kind: "default" as const, item: PALETTE[0]!.items[0]! };
    const id = await this.addTrack(choice);
    if (id && item.target.kind === "plugin") this.choosePlugin(id, item.target.plugin);
    this.audio?.rememberSound(item.key);
    this.foldIfPeeking();
  }

  private choiceOf(item: SoundItem): SoundChoice | null {
    const t = item.target;
    if (t.kind === "default") return { kind: "default", item: t.item };
    if (t.kind === "bank") {
      const bank = this.audio?.banks.find((b) => b.id === t.bankId);
      return bank ? { kind: "bank", bank, preset: t.preset } : null;
    }
    return null;
  }

  /** F2.4: the Exportar audio window (File › Exportar audio…, Ctrl+E). */
  exportOpen = false;

  /**
   * A5a and A5b (ESTUDIO_PISTAS_AUDIO.md, 12 and 13; approved sketches notas_* and instrumento_*):
   * a notes model's window, asked the first time, and the clip whose notes are being read, by the
   * user or by their AI, with how far it is.
   */
  notesModel: { kind: NotesKind; stage: "ask" | "downloading"; done: number; total: number; partId: string; error?: string } | null = null;
  notesWorking: NotesWorking = null;

  /** «Sacar notas de la voz» and «del instrumento»: the model first, if it is not here yet; then the clip's notes. */
  async notesFrom(kind: NotesKind, partId: string): Promise<void> {
    this.editor.closeMenus();
    if (!this.bridge || !this.song.parts?.[partId]?.audio) return;
    if (this.notesWorking) return this.say(this.t("notesBusy"));
    const model = await this.bridge.notesModel(kind);
    if (!model.ready) {
      this.notesModel = { kind, stage: "ask", done: 0, total: model.bytes, partId };
      this.changed();
      return;
    }
    await this.readNotes(kind, partId);
  }

  /** «Descargar» in the model's window: with its progress; then the clip it was asked for. */
  async downloadNotesModel(): Promise<void> {
    const m = this.notesModel;
    if (!this.bridge || !m || m.stage === "downloading") return;
    this.notesModel = { kind: m.kind, stage: "downloading", done: 0, total: m.total, partId: m.partId };
    this.changed();
    const stop = this.bridge.onNotesModelProgress((p) => {
      if (this.notesModel?.stage !== "downloading") return;
      this.notesModel = { ...this.notesModel, done: p.done, total: p.total };
      this.changed();
    });
    let r;
    try {
      r = await this.bridge.downloadNotesModel(m.kind);
    } finally {
      stop();
    }
    if (r.ok) {
      this.notesModel = null;
      this.changed();
      await this.readNotes(m.kind, m.partId);
    } else if (r.cancelled) {
      this.notesModel = null;
      this.changed();
    } else {
      this.notesModel = { ...m, stage: "ask", done: 0, error: this.t("notesDownloadFailed", { error: r.error ?? "" }) };
      this.changed();
    }
  }

  /** Esc, the cross, «Ahora no» or «Cancelar»: a download on its way stops. */
  closeNotesModel(): void {
    if (this.notesModel?.stage === "downloading") this.bridge?.cancelNotesModel();
    this.notesModel = null;
    this.changed();
  }

  /**
   * The notes of a clip, read on a thread of the main process while the user goes on working,
   * then a MIDI track per voice or instrument under it, one undo step (shared/heard.ts). The clip
   * is read as it is when asked; if it was trimmed meanwhile, its new edges cut the notes.
   */
  private async readNotes(kind: NotesKind, partId: string): Promise<void> {
    const part = this.song.parts?.[partId];
    if (!this.bridge || !part?.audio) return;
    // Its AI may have started one while the model came.
    if (this.notesWorking) return this.say(this.t("notesBusy"));
    const { file } = part.audio;
    const { offset, seconds } = clipSource(part.audio);
    const name = part.name;
    this.notesWorking = { partId, done: 0 };
    this.changed();
    let r;
    try {
      r = await this.bridge.readNotes(kind, partId, file, offset, seconds);
    } finally {
      this.notesWorking = null;
      this.changed();
    }
    if (!r.ok) return this.say(this.t("notesFailed", { name, error: r.error }));
    // Deleted meanwhile: nothing to put the notes under.
    const now = this.song.parts?.[partId];
    if (!now?.audio) return;
    const { commands, notes } = heardCommands(this.song, partId, offset, r.tracks, (key, params) => this.t(key, params), this.lang);
    if (commands.length === 0) return this.say(this.t("notesNone", { name: now.name }));
    const reply = await this.run(this.h("hVoiceNotes", { count: notes, name: now.name }), commands);
    if (reply.ok) await this.replica.setContext({ activeTrackId: reply.results[0] as string, selection: [] });
  }

  openExport(open: boolean): void {
    this.exportOpen = open;
    if (open) {
      this.editor.closeMenus();
      this.settings = null;
    }
    this.changed();
  }

  /** Goes up when a setting changes from outside its panel (the user's AI): the open one reads it again. */
  settingsVersion = 0;
  settingsChanged(): void {
    this.settingsVersion++;
    this.skillsChanged();
    this.changed();
  }

  openSettings(section: SettingsSection | null): void {
    this.settings = section;
    if (section) this.editor.closeMenus();
    this.changed();
  }

  /** Ajustes › Tu IA (from "Gestionar skills…", the AI chip and the menu). */
  openSkills(open: boolean): void {
    this.openSettings(open ? "ai" : null);
  }

  /**
   * Files dropped onto the window: ZIPs are skills, audio files are references, MIDI files are
   * notes (on the active track, at the cursor) and the rest go to the sound banks.
   */
  async dropFiles(files: File[], midiTarget: MidiDropTarget | null = null): Promise<void> {
    const zips = files.filter((f) => /\.zip$/i.test(f.name));
    const audio = files.filter((f) => /\.(wav|aiff?|flac|mp3|ogg)$/i.test(f.name));
    // A1: audio let go of on the tracks (or the piano roll) is audio for the song; anywhere else
    // in the window it is still a reference (F2.4, second part).
    if (audio.length && midiTarget) {
      await this.dropAudio(audio, midiTarget);
      audio.length = 0;
    }
    const others = files.filter((f) => !zips.includes(f) && !audio.includes(f));
    const midi: File[] = [];
    for (const f of others) if (await isMidiFile(f)) midi.push(f);
    const rest = others.filter((f) => !midi.includes(f));
    if (midi.length) await this.dropMidi(midi, midiTarget);
    if (zips.length) await this.importSkills(() => this.bridge!.importSkills(zips));
    if (audio.length && this.bridge) {
      this.say(this.t("refMeasuring"));
      const added = await this.bridge.addReferenceFiles(audio);
      this.say(added.length ? this.t("refAdded", { names: added.join(", ") }) : this.t("refNotAdded", { error: audio.map((f) => f.name).join(", ") }));
    }
    if (rest.length) await this.dropSounds(rest);
  }

  /**
   * MIDI files dropped on the song (a phrase dragged out of a plugin, a file from the file
   * browser). `target` is where they were let go of: a track and a tick, or a null track for new
   * tracks. Without one (the drop fell elsewhere in the window), the active track at the cursor.
   * The start snaps to the piano roll's grid when it is on. Several files go one after another.
   */
  async dropMidi(files: File[], target: MidiDropTarget | null): Promise<void> {
    const v = this.viewStore?.state;
    const snap = (t: number) => Math.max(0, v?.gridOn ? snapNearest(t, gridTicks(v.grid)) : Math.round(t));
    let where: MidiDropTarget = target
      ? { trackId: target.trackId, tick: snap(target.tick) }
      : { trackId: activeTrack(this.song)?.id ?? null, tick: this.song.context.cursor };
    for (const file of files) {
      let fragment;
      try {
        fragment = midiFragment(new Uint8Array(await file.arrayBuffer()));
      } catch (error) {
        if (!(error instanceof MidiFileError)) throw error;
        this.say(this.t("midiUnreadable", { name: file.name }));
        continue;
      }
      const plan = planMidiDrop(this.song, fragment, where, file.name, MAX_TRACKS);
      if (plan.kind === "empty") {
        this.say(this.t("midiNoNotes", { name: file.name }));
        continue;
      }
      if (plan.kind === "full") {
        this.say(this.t("midiNoTrack"));
        return;
      }
      const bars = barRange(this.song.meter, plan.first, plan.last);
      const name = baseName(file.name);
      if (plan.kind === "notes") {
        const track = this.song.tracks[plan.trackId]!;
        const reply = await this.run(this.h(plan.notes === 1 ? "hMidiDropOne" : "hMidiDrop", { n: plan.notes, file: name, track: track.name, bars }), plan.commands);
        if (reply.ok) void this.replica.setContext({ activeTrackId: plan.trackId, selection: reply.results[0] as string[] });
      } else {
        const label = plan.tracks === 1 ? this.h("hMidiDropTrack", { file: name, bars }) : this.h("hMidiDropTracks", { file: name, count: plan.tracks, bars });
        const reply = await this.run(label, plan.commands);
        if (reply.ok) void this.replica.setContext({ activeTrackId: reply.results[0] as string, selection: [] });
      }
      // The next file goes after this one, from the bar after it ends.
      const bar = barTicks(this.song.meter);
      where = { trackId: where.trackId, tick: Math.ceil(plan.last / bar) * bar };
    }
  }

  // -------------------------------------------------------------------------
  // Audio tracks (ESTUDIO_PISTAS_AUDIO.md, A1; the sketches of its section 10).

  /** Files being prepared (copied, decoded, their waveform): where they will go and how far they are. */
  audioPending: { trackId: string | null; tick: number; names: string[]; done: number[] } | null = null;

  /**
   * Audio files let go of on the arrangement: on an audio track, one after another from where
   * they fell; anywhere else, a new audio track for each. While they are prepared the arrangement
   * shows where they will go; then they go in, one undo step.
   */
  async dropAudio(
    files: Array<File | string>,
    target: MidiDropTarget,
    arrives: (a: Extract<AddedAudio, { ok: true }>, tick: number) => Partial<ClipFile> = (a, tick) => clipArrivesWith(a, bpmAt(this.song, tick)),
  ): Promise<void> {
    if (!this.bridge || !files.length) return;
    if (target.trackId && isSampler(this.song.tracks[target.trackId])) return this.playInSampler(files[0]!, target.trackId);
    const v = this.viewStore?.state;
    const tick = Math.max(0, v?.gridOn ? snapNearest(target.tick, gridTicks(v.grid)) : Math.round(target.tick));
    const onTrack = target.trackId && isAudioTrack(this.song.tracks[target.trackId]) ? target.trackId : null;
    const names = files.map((f) => (typeof f === "string" ? f.split(/[\\/]/).pop()! : f.name));
    this.audioPending = { trackId: onTrack, tick, names, done: names.map(() => 0) };
    this.changed();
    const stop = this.bridge.onAudioProgress((p) => {
      if (!this.audioPending || p.index >= this.audioPending.done.length) return;
      this.audioPending.done[p.index] = p.done;
      this.changed();
    });
    let added;
    try {
      added = await this.bridge.importAudio(files);
    } finally {
      stop();
      this.audioPending = null;
      this.changed();
    }
    for (const a of added) if (!a.ok) this.say(this.t("audioNotAdded", { name: a.name, error: a.error }));
    const ok: ClipFile[] = added.flatMap((a) => (a.ok ? [{ file: a.file, name: a.name, length: a.length, ...arrives(a, tick) }] : []));
    if (!ok.length) return;
    if (onTrack) {
      const track = this.song.tracks[onTrack]!;
      const label = ok.length === 1 ? this.h("hAudioAdd", { file: ok[0]!.name, track: track.name }) : this.h("hAudioAddMany", { count: ok.length, track: track.name });
      const reply = await this.run(label, [{ type: "addClips", trackId: onTrack, at: tick, files: ok }]);
      if (reply.ok) this.selectParts(reply.results[0] as string[]);
      return;
    }
    // New tracks: the first audio track of a song shows over the piano roll from the start.
    const guided = Object.values(this.song.tracks).some((t) => t.guide);
    const label = ok.length === 1 ? this.h("hAudioAddTrack", { file: ok[0]!.name }) : this.h("hAudioAddTracks", { count: ok.length });
    await this.run(
      label,
      ok.map((f, i) => ({ type: "addTrack", spec: { name: clipName(f.name), kind: "audio", guide: !guided && i === 0, clips: { at: tick, files: [f] } } })),
    );
  }

  /** «Añadir audio…»: files from the system's dialog, on `trackId` (an audio track) at the cursor, or on new tracks. */
  async addAudio(trackId: string | null): Promise<void> {
    const paths = (await this.bridge?.pickAudio()) ?? [];
    if (paths.length) await this.dropAudio(paths, { trackId, tick: this.song.context.cursor });
  }

  /**
   * A sample of the browser into the song, as it was heard there: at the song's tempo and key, if so
   * chosen. `target` is where it was let go of; null, the cursor, on the active track if it is of audio.
   */
  async addSample(id: string, target: MidiDropTarget | null): Promise<void> {
    const { samples } = this;
    if (samples.chosen !== id) samples.choose(id);
    const { how, tuning } = samples;
    if (samples.heard) samples.stop();
    // What it is, now: the browser may still be listening to it.
    const sample = (await this.bridge?.knowSample(id)) ?? samples.samples.get(id);
    if (!sample) return;
    const active = this.song.context.activeTrackId;
    // Let go of on a sampler, or chosen while one is being worked on: it is its sound.
    const sampler = target ? target.trackId : active;
    if (sampler && isSampler(this.song.tracks[sampler])) return this.playInSampler(id, sampler);
    const place = target ?? { trackId: active && isAudioTrack(this.song.tracks[active]) ? active : null, tick: this.song.context.cursor };
    await this.dropAudio([id], place, (_a, tick) => arrivesAs(sample, how, tuning, placeInSong(this.song, tick)));
  }

  /** The cursor on the active track if it is of audio, or on a new one. */
  cursorPlace(): MidiDropTarget {
    const active = this.song.context.activeTrackId;
    return { trackId: active && isAudioTrack(this.song.tracks[active]) ? active : null, tick: this.song.context.cursor };
  }

  // -------------------------------------------------------------------------
  // The sampler (SA2; docs/architecture.md, 4.8)

  /** A sound is being brought into a sampler: copied, decoded, its note listened to. */
  samplerBusy = false;

  /** The sampler's tab of a track. */
  showSampler(trackId: string): void {
    void this.replica.setContext({ activeTrackId: trackId, selection: [] });
    this.viewStore?.set({ rollTab: "sampler", bottom: "editor" });
  }

  /** One change of a track's sampler, one undo step. `after`, once it is in the song (or refused). */
  setSampler(trackId: string, changes: SamplerChanges, after?: () => void): void {
    const track = this.song.tracks[trackId];
    if (!track) return;
    const [id, value] = Object.entries(changes.controls ?? {})[0] ?? [];
    const what = changes.mode ? this.t(({ keyboard: "splKeyboard", slices: "splSlicesMode", loop: "splLoop" } as const)[changes.mode])
      : changes.reverse !== undefined ? this.t(changes.reverse ? "splReverse" : "splForwards")
      : id === "root" ? `${this.t("splRoot")} ${noteName(value!, this.viewStore?.state.noteNames ?? "letters")}`
      : `${samplerLabel(id as SamplerControlId, this.t)} ${samplerText(id as SamplerControlId, value!, this.lang)}`;
    void this.run(this.h("hSampler", { name: track.name, what }), [{ type: "setSampler", id: trackId, changes }]).then((r) => {
      if (!r.ok) this.say(r.error);
      after?.();
    });
  }

  /** A sound on the keys: in that track's sampler, in the active one, or on a new track. */
  async playInSampler(source: SoundSource, trackId: string | null = null, also: SamplerChanges = {}, name?: string): Promise<void> {
    if (!this.bridge) return;
    if (this.samples.heard) this.samples.stop();
    const active = this.song.context.activeTrackId;
    const into = trackId ?? (active && isSampler(this.song.tracks[active]) && !name ? active : null);
    if (into && this.song.tracks[into]?.frozen) return this.frozenTry();
    this.samplerBusy = true;
    this.changed();
    let added: AddedSound;
    try {
      added = await this.bridge.importSound(source);
    } finally {
      this.samplerBusy = false;
      this.changed();
    }
    if (!added.ok) return this.say(this.t("audioNotAdded", { name: added.name, error: added.error === "missing" ? this.t("splMissing") : added.error }));
    const from = soundChanges(added);
    const changes: SamplerChanges = { ...from, ...also, controls: { ...from.controls, ...also.controls } };
    const file = clipName(name ?? added.name);
    if (into && this.song.tracks[into]) {
      const r = await this.run(this.h("hSamplerSound", { file, name: this.song.tracks[into]!.name }), [{ type: "setSampler", id: into, changes }]);
      if (!r.ok) return this.say(r.error);
      this.showSampler(into);
    } else {
      const r = await this.run(this.h("hSamplerNew", { file }), [{ type: "addTrack", spec: { name: file }, sampler: changes }]);
      if (!r.ok) return this.say(r.error);
      this.showSampler(r.results[0] as string);
    }
    if (added.seconds > SAMPLER_SECONDS) this.say(this.t("splFirstMinute"));
  }

  /** What an audio clip plays, on the keys of a new track. */
  async clipInSampler(partId: string): Promise<void> {
    const audio = this.song.parts?.[partId]?.audio;
    if (!audio) return;
    const { offset, seconds } = clipSource(audio);
    const kept = Math.min(SAMPLER_SECONDS, audio.length);
    if (offset >= kept - 0.05) return this.say(this.t("splTooFar"));
    const at = (s: number) => Math.round((Math.min(kept, s) / kept) * 10000) / 100;
    await this.playInSampler({ file: audio.file, name: audio.name }, null, { controls: { start: at(offset), end: at(offset + seconds) }, ...(audio.reverse ? { reverse: true } : {}) }, this.song.parts![partId]!.name);
  }

  /** The system's dialog to choose a sampler's sound. */
  async pickSamplerSound(trackId: string): Promise<void> {
    const [path] = (await this.bridge?.pickAudio()) ?? [];
    if (path) await this.playInSampler(path, trackId);
  }

  /** The sample browser, to choose from it. */
  showSamples(): void {
    this.viewStore?.set({ panelOpen: true, compactPanel: true, panelPeek: false, panelTab: "sounds" });
    this.setSoundsMode("samples");
  }

  /** «Pista de audio…» at the top of the add-track menu (A1), before the long list of sounds. */
  audioTrackItems(): MenuItem[] {
    return [{ label: this.t("audioAddTrack"), run: () => (this.editor.closeMenus(), void this.addAudio(null)) }, { separator: true }];
  }

  /**
   * A4a, A4b: the chosen clips' own tempo and key, whether they follow the song's, and semitones by
   * hand, one undo step. Each one brings its own, because what Four Hands heard in each is not
   * written in the song until then.
   */
  setClipFit(changes: ReadonlyArray<{ id: string } & ClipFit>): void {
    const parts = changes.flatMap((c) => this.song.parts?.[c.id] ?? []);
    if (!parts.length) return;
    const name = parts.length === 1 ? parts[0]!.name : this.h("hClips", { n: parts.length });
    const c = changes[0]!;
    const label =
      c.follow !== undefined ? this.h(c.follow ? "hClipFollow" : "hClipFree", { name })
      : c.toKey !== undefined ? this.h(c.toKey ? "hClipToKey" : "hClipOwnKey", { name })
      : c.semitones !== undefined ? this.h("hClipSemitones", { name, n: signed(c.semitones) })
      : c.key ? this.h("hClipKey", { name, key: keyName(c.key, this.lang) })
      : this.h("hClipTempo", { name, bpm: formatBpm(c.bpm!, this.lang) });
    void this.run(label, changes.map(({ id, ...fit }) => ({ type: "setClipFit", ids: [id], fit })));
  }

  /**
   * A2: the clips' own volume and fades, one undo step, each clip with its own values. `what` is the
   * one the user moved: a fade brings the other with it, as it sounds now (in a trimmed clip it may
   * be shorter than the one written).
   */
  setClipShape(changes: ReadonlyArray<{ id: string } & ClipShaping>, what: keyof ClipShaping): void {
    const moved = changes.filter((c) => (this.song.parts?.[c.id]?.audio?.[what] ?? 0) !== c[what]);
    if (!moved.length) return;
    const name = moved.length === 1 ? this.song.parts![moved[0]!.id]!.name : this.h("hClips", { n: moved.length });
    const value = moved[0]![what]!;
    const label =
      what === "gain" ? this.h("hClipGain", { name, db: formatGain(value, this.lang) })
      : value ? this.h(what === "fadeIn" ? "hClipFadeIn" : "hClipFadeOut", { name, s: formatSeconds(value, this.lang) })
      : this.h(what === "fadeIn" ? "hClipNoFadeIn" : "hClipNoFadeOut", { name });
    void this.run(label, moved.map(({ id, ...shape }) => ({ type: "setClipShape", ids: [id], shape }))).then((r) => {
      if (!r.ok) this.say(r.error);
    });
  }

  /** FX5: turns the clips round where they are (each one what it was not), or all of them one way. */
  reverseClips(ids: readonly string[], reverse?: boolean): void {
    const parts = ids.map((id) => this.part(id)).filter((p): p is Part => !!p?.audio && (reverse === undefined || reverse !== (p.audio.reverse === true)));
    if (!parts.length) return;
    const name = parts.length === 1 ? parts[0]!.name : this.h("hClips", { n: parts.length });
    // Turned back to how it was recorded, it says so.
    const label = this.h(parts.every((p) => p.audio!.reverse) ? "hClipForwards" : "hClipReverse", { name });
    void this.run(label, [{ type: "reverseClips", ids: parts.map((p) => p.id), ...(reverse === undefined ? {} : { reverse }) }]).then((r) => {
      if (!r.ok) this.say(r.error);
    });
  }

  /** FX5: a copy of each clip, turned round, that ends where it starts. The copies stay chosen. */
  async reversedBefore(ids: readonly string[]): Promise<void> {
    const parts = ids.map((id) => this.part(id)).filter((p): p is Part => !!p?.audio);
    if (!parts.length) return;
    const name = parts.length === 1 ? parts[0]!.name : this.h("hClips", { n: parts.length });
    const reply = await this.run(this.h("hClipReverseBefore", { name }), [{ type: "reversedBefore", ids: parts.map((p) => p.id) }]);
    if (!reply.ok) return this.say(reply.error);
    this.selectParts(reply.results[0] as string[]);
  }

  /** Shows or hides an audio track over the piano roll. */
  setGuide(trackId: string, on: boolean): void {
    void this.run(this.h("hAudioGuide", {}), [{ type: "updateTrack", id: trackId, changes: { guide: on } }]);
  }

  revealAudio(file: string): void {
    void this.bridge?.revealAudio(file);
  }

  // -------------------------------------------------------------------------
  // Parts in the arrangement (ESTUDIO_EDICION_ARREGLO.md, phase 1). Every gesture is one command,
  // one undo step; the window keeps the selection (the AI reads it in get_user_context).

  selectParts(ids: string[]): void {
    const v = this.viewStore;
    if (!v || v.state.partSel.join() === ids.join()) return;
    v.set({ partSel: ids });
  }

  private part(id: string): Part | undefined {
    return this.song.parts?.[id];
  }

  private partBars(p: { start: number; end: number }): string {
    return barRange(this.song.meter, p.start, p.end);
  }

  /** Moves (or with `copy`, copies) parts by ticks and tracks; selects them where they land. */
  async moveParts(ids: string[], ticks: number, tracks: number, copy: boolean): Promise<void> {
    const parts = ids.map((id) => this.part(id)).filter((p): p is Part => !!p);
    if (!parts.length || (ticks === 0 && tracks === 0 && !copy)) return;
    const order = this.song.trackOrder;
    const first = parts[0]!;
    const dest = this.song.tracks[order[order.indexOf(first.trackId) + tracks] ?? ""];
    const where = this.partBars({ start: first.start + ticks, end: first.end + ticks });
    const label =
      parts.length > 1
        ? this.h(copy ? "hPartsCopy" : "hPartsMove", { n: parts.length })
        : tracks !== 0 && dest
          ? this.h(copy ? "hPartCopyTo" : "hPartMoveTo", { name: first.name, track: dest.name, bars: where })
          : this.h(copy ? "hPartCopy" : "hPartMove", { name: first.name, bars: where });
    const reply = await this.run(label, [{ type: "moveParts", ids: parts.map((p) => p.id), by: { ticks, tracks, copy } }]);
    if (!reply.ok) return this.say(reply.error);
    this.selectParts(reply.results[0] as string[]);
    if (dest && dest.id !== this.song.context.activeTrackId) void this.replica.setContext({ activeTrackId: dest.id, selection: [] });
  }

  /** D: copies right after the selection. */
  async duplicateParts(ids: string[]): Promise<void> {
    const parts = ids.map((id) => this.part(id)).filter((p): p is Part => !!p);
    if (!parts.length) return;
    const label = parts.length > 1 ? this.h("hPartsDuplicate", { n: parts.length }) : this.h("hPartDuplicate", { name: parts[0]!.name });
    const reply = await this.run(label, [{ type: "duplicateParts", ids: parts.map((p) => p.id) }]);
    if (!reply.ok) return this.say(reply.error);
    this.selectParts(reply.results[0] as string[]);
  }

  /** «Repeat…» open (RepeatDialog): which parts, how many times more and where the card goes. */
  repeating: { ids: string[]; times: number; x: number; y: number } | null = null;

  openRepeat(ids: string[], x: number, y: number): void {
    this.editor.closeMenus();
    this.repeating = { ids, times: 1, x, y };
    this.changed();
  }

  setRepeatTimes(times: number): void {
    if (!this.repeating) return;
    this.repeating = { ...this.repeating, times: Math.max(1, Math.min(REPEAT_MAX, Math.round(times))) };
    this.changed();
  }

  closeRepeat(): void {
    if (!this.repeating) return;
    this.repeating = null;
    this.changed();
  }

  /** The parts again, as many times as the card says; what is selected after is all of them. */
  async repeatParts(): Promise<void> {
    const r = this.repeating;
    this.closeRepeat();
    const parts = (r?.ids ?? []).map((id) => this.part(id)).filter((p): p is Part => !!p);
    if (!r || !parts.length) return;
    const ids = parts.map((p) => p.id);
    const once = r.times === 1;
    const label = parts.length > 1 ? this.h(once ? "hPartsRepeatOnce" : "hPartsRepeat", { n: parts.length, times: r.times }) : this.h(once ? "hPartRepeatOnce" : "hPartRepeat", { name: parts[0]!.name, times: r.times });
    const reply = await this.run(label, [{ type: "repeatParts", ids, times: r.times }]);
    if (!reply.ok) return this.say(reply.error);
    this.selectParts([...ids, ...(reply.results[0] as string[])]);
  }

  /** Splits at a tick the given parts that contain it (the scissors, Alt + X at the cursor). */
  async splitParts(ids: string[], at: number): Promise<void> {
    const parts = ids.map((id) => this.part(id)).filter((p): p is Part => !!p && p.start < at && at < p.end);
    if (!parts.length) return this.say(this.t("partCursorOutside"));
    const bar = barAt(this.song.meter, at);
    const label = parts.length > 1 ? this.h("hPartsSplit", { n: parts.length, bar }) : this.h("hPartSplit", { name: parts[0]!.name, bar });
    const reply = await this.run(label, parts.map((p) => ({ type: "splitPart" as const, id: p.id, at })));
    if (!reply.ok) return this.say(reply.error);
    // The right halves stay selected: the part where the cut was made goes on.
    this.selectParts(reply.results as string[]);
  }

  /** G: joins the selected parts of one track. */
  async mergeParts(ids: string[]): Promise<boolean> {
    const parts = ids.map((id) => this.part(id)).filter((p): p is Part => !!p);
    if (parts.length < 2) return false;
    if (new Set(parts.map((p) => p.trackId)).size > 1) {
      this.say(this.t("partMergeTracks"));
      return true;
    }
    const track = this.song.tracks[parts[0]!.trackId]!;
    const reply = await this.run(this.h("hPartMerge", { n: parts.length, track: track.name }), [{ type: "mergeParts", ids: parts.map((p) => p.id) }]);
    if (!reply.ok) this.say(/different volumes/.test(reply.error) ? this.t("partMergeVolumes") : /follow on/.test(reply.error) ? this.t("partMergeClips") : reply.error);
    else this.selectParts([reply.results[0] as string]);
    return true;
  }

  /** An edge dragged: the window has already stopped it at the notes and the neighbours. */
  resizePart(id: string, start: number, end: number): void {
    const p = this.part(id);
    if (!p || (p.start === start && p.end === end)) return;
    void this.run(this.h("hPartResize", { name: p.name, bars: this.partBars({ start, end }) }), [{ type: "updatePart", id, changes: { start, end } }]).then((r) => {
      if (!r.ok) this.say(r.error);
    });
  }

  renamePart(id: string, name: string): void {
    const p = this.part(id);
    const clean = name.trim();
    if (!p || !clean || clean === p.name) return;
    void this.run(this.h("hPartRename", { old: p.name, name: clean }), [{ type: "updatePart", id, changes: { name: clean } }]);
  }

  removeParts(ids: string[]): void {
    const parts = ids.map((id) => this.part(id)).filter((p): p is Part => !!p);
    if (!parts.length) return;
    const label = parts.length > 1 ? this.h("hPartsDelete", { n: parts.length }) : this.h("hPartDelete", { name: parts[0]!.name, bars: this.partBars(parts[0]!) });
    void this.run(label, [{ type: "removeParts", ids: parts.map((p) => p.id) }]);
    this.selectParts([]);
  }

  /** Double click on an empty place of a track: an empty part of one bar (less if a part is right there). */
  async addPartAt(trackId: string, tick: number): Promise<void> {
    const track = this.song.tracks[trackId];
    if (!track) return;
    const parts = trackParts(this.song, trackId);
    if (partAt(parts, tick)) return;
    const bar = barAt(this.song.meter, tick);
    const start = Math.max(barStart(this.song.meter, bar), ...parts.filter((p) => p.end <= tick).map((p) => p.end));
    const end = Math.min(barStart(this.song.meter, bar + 1), ...parts.filter((p) => p.start > tick).map((p) => p.start));
    if (end <= start) return this.say(this.t("partNoRoom"));
    const reply = await this.run(this.h("hPartNew", { track: track.name, bar }), [{ type: "addPart", spec: { trackId, start, end } }]);
    if (reply.ok) this.selectParts([reply.results[0] as string]);
  }

  /** Imports skills and says what happened; the panel reloads its list when it sees the new version. */
  async importSkills(run: () => Promise<SkillImportResult>): Promise<void> {
    if (!this.bridge) return;
    const result = await run();
    const added = result.added.filter((a) => !a.replaced).map((a) => a.name);
    const updated = result.added.filter((a) => a.replaced).map((a) => a.name);
    const why: Record<SkillImportResult["failed"][number]["problem"], Parameters<Translate>[0]> = {
      badZip: "skillsBadZip",
      noSkill: "skillsNoSkill",
      noName: "skillsNoName",
      tooBig: "skillsTooBig",
      unreadable: "skillsUnreadable",
    };
    const lines = [
      ...(added.length ? [this.t("skillsAdded", { names: added.join(", ") })] : []),
      ...(updated.length ? [this.t("skillsUpdated", { names: updated.join(", ") })] : []),
      ...result.failed.map((f) => this.t("skillsFailed", { file: f.file, why: this.t(why[f.problem]) })),
    ];
    if (lines.length) this.say(lines.join(" · "));
    this.skillsVersion++;
    this.changed();
  }
  /** Bumped when skills were imported or turned on and off, so the lists reload. */
  skillsVersion = 0;
  skillsChanged(): void {
    this.skillsVersion++;
    this.changed();
  }

  /** Ajustes › MIDI. */
  openMidiOut(open: boolean): void {
    this.openSettings(open ? "midi" : null);
  }

  /** Where a track sounds: in Four Hands, in the user's DAW through the MIDI out, or through a plugin. */
  setOutput(id: string, output: "internal" | "external" | "plugin"): void {
    const track = this.song.tracks[id];
    if (!track || (track.output ?? "internal") === output) return;
    if (output === "plugin" || (output === "internal" && track.output === "external" && track.plugin)) {
      if (track.plugin) this.choosePlugin(id, track.plugin);
      return;
    }
    // A plugin sounds in Four Hands: "Four Hands" changes nothing.
    if (output === "internal" && track.output === "plugin") return;
    const key = output === "external" ? "hOutputDaw" : "hOutputHere";
    void this.run(this.h(key, { name: track.name, ch: track.channel + 1 }), [{ type: "updateTrack", id, changes: { output } }]);
  }

  /** The track sounds through this plugin of the engine (test S2). */
  choosePlugin(id: string, plugin: { id: string; name: string }): void {
    const track = this.song.tracks[id];
    if (!track) return;
    this.audio?.retryPlugin(track.id, plugin.id);
    if (track.output === "plugin" && track.plugin?.id === plugin.id) return;
    void this.run(this.h("hOutputPlugin", { name: track.name, plugin: plugin.id === TRANSITIONS_PLUGIN.id ? transitionsName(this.lang) : plugin.name }), [
      { type: "updateTrack", id, changes: { output: "plugin", plugin: { id: plugin.id, name: plugin.name } } },
    ]);
    if (plugin.id === SAMPLER_PLUGIN.id) this.showSampler(id);
  }

  private outputMenu(id: string, x: number, y: number): void {
    const track = this.song.tracks[id];
    if (!track) return;
    const t = this.t;
    const pick = (o: "internal" | "external" | "plugin") => () => (this.editor.closeMenus(), this.setOutput(id, o));
    this.editor.openMenu(x, y, [
      { label: t("soundsBack"), run: () => this.trackMenu(id, x, y) },
      { separator: true },
      { label: `${t("trackMenuOutput")} · ${track.name}`, header: true },
      { label: t("outputHere"), active: track.output !== "external", run: pick("internal") },
      { label: t("outputDaw", { ch: track.channel + 1 }), active: track.output === "external", run: pick("external") },
      { separator: true },
      { label: t("outputSetup"), run: () => this.openMidiOut(true) },
    ]);
  }

  /** Ajustes › Sonido ("Conseguir más sonidos"). */
  openSoundsHelp(open: boolean): void {
    this.openSettings(open ? "sound" : null);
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

  type(typing: Typing | null): void {
    this.typing = typing;
    this.changed();
  }

  openMixer(trackId: string, x: number, y: number): void {
    this.mixer = { trackId, x, y };
    this.editor.closeMenus();
    this.changed();
  }

  closeMixer(): void {
    this.mixer = null;
    this.changed();
  }

  private get song(): Song {
    return this.replica.song;
  }

  /** The song concept, written by the user in the activity panel. */
  setConcept(text: string): void {
    const next = text.trim();
    const now = this.song.concept?.text ?? "";
    if (next === now) return;
    const label = !now ? this.t("hConceptNew") : next ? this.t("hConceptChanged") : this.t("hConceptRemoved");
    void this.run(label, [{ type: "setSongProperties", props: { concept: next } }]);
  }

  private run(label: string, commands: CommandData[]) {
    return this.replica.run(label, commands);
  }

  private h(key: keyof Strings, params: Record<string, string | number>): string {
    return this.t(key, params);
  }

  // -------------------------------------------------------------------------
  // Tracks

  /** A melodic channel for a track: a free one, or the least used (core's nextChannel). */
  private freeChannel(except?: string): number {
    return nextChannel(orderedTracks(this.song).filter((t) => t.id !== except));
  }

  canAddTrack(): boolean {
    return this.song.trackOrder.length < MAX_TRACKS;
  }

  async addTrack(choice: SoundChoice): Promise<string | null> {
    const item = choice.kind === "default" ? choice.item : null;
    if (!this.canAddTrack()) return null;
    let spec: { name: string; percussion?: boolean; program?: number; channel?: number; sound?: TrackSound };
    let name: string;
    if (choice.kind === "bank") {
      name = this.uniqueName(choice.preset.name);
      spec = { name, program: 0, channel: this.freeChannel(), sound: soundOf(choice) };
    } else {
      name = this.uniqueName(paletteName(choice.item, this.lang));
      spec = choice.item.program === null ? { name, percussion: true } : { name, program: choice.item.program, channel: this.freeChannel() };
    }
    const reply = await this.run(this.h("hTrackAdd", { name }), [{ type: "addTrack", spec }]);
    if (!reply.ok) return null;
    const id = reply.results[0] as string;
    void this.replica.setContext({ activeTrackId: id, selection: [] });
    return id;
  }

  private uniqueName(base: string): string {
    const names = new Set(Object.values(this.song.tracks).map((t) => t.name));
    if (!names.has(base)) return base;
    for (let n = 2; ; n++) if (!names.has(`${base} ${n}`)) return `${base} ${n}`;
  }

  removeTrack(id: string): void {
    const track = this.song.tracks[id];
    if (!track) return;
    const order = this.song.trackOrder;
    const next = order[order.indexOf(id) + 1] ?? order[order.indexOf(id) - 1] ?? null;
    void this.run(this.h("hTrackRemove", { name: track.name }), [{ type: "removeTrack", id }]).then((r) => {
      if (r.ok && next) void this.replica.setContext({ activeTrackId: next });
    });
  }

  /** The track again under it: its instrument, effects and mix; with `content`, its music too. */
  async cloneTrack(id: string, content: boolean): Promise<void> {
    const track = this.song.tracks[id];
    if (!track) return;
    const reply = await this.run(this.h(content ? "hTrackCloneFull" : "hTrackClone", { name: track.name }), [{ type: "cloneTrack", id, ...(content ? { content: true } : {}) }]);
    if (!reply.ok) return this.say(reply.error);
    void this.replica.setContext({ activeTrackId: reply.results[0] as string, selection: [] });
  }

  // -------------------------------------------------------------------------
  // Frozen tracks (core frozen.ts; docs/design.md, "Frozen tracks")

  /** «Congelar varias pistas» is open. */
  freezeOpen = false;

  /** How many times in a row someone tried to change the frozen score they are looking at; the bar over it says why not. */
  frozenTried = 0;

  frozenTry(): void {
    this.frozenTried++;
    clearTimeout(this.triedTimer);
    this.triedTimer = setTimeout(() => {
      this.frozenTried = 0;
      this.changed();
    }, 4000);
    this.changed();
  }
  private triedTimer: ReturnType<typeof setTimeout> | undefined;

  openFreeze(open: boolean): void {
    this.editor.closeMenus();
    this.freezeOpen = open;
    this.changed();
  }

  /** Tracks that can be frozen now, in the song's order. */
  freezable(): Track[] {
    return this.song.trackOrder.map((id) => this.song.tracks[id]).filter((t): t is Track => canFreeze(t));
  }

  /** Renders the tracks and freezes them, in one undo step. True when they are. */
  async freeze(ids: readonly string[], effects = true): Promise<boolean> {
    const audio = this.audio;
    const list = ids.filter((id) => canFreeze(this.song.tracks[id]));
    if (!audio || !list.length) return false;
    const r = await audio.renderFrozen(list, effects);
    if (!r.ok) {
      if (r.error !== "cancelled") this.say(r.error === "failed" ? this.t("freezeFailed", { error: r.detail ?? "" }) : this.t(({ engine: "freezeNoEngine", plugins: "freezeNoPlugins", busy: "freezeNoPlay", changed: "freezeChanged" } as const)[r.error]));
      return false;
    }
    const names = (some: readonly string[]) => some.map((id) => this.song.tracks[id]?.name ?? id).join(", ");
    if (r.silent.length) this.say(this.t("freezeSilent", { name: names(r.silent) }));
    if (!r.frozen.length) return false;
    const label = r.frozen.length === 1 ? this.h("hFreeze", { name: names([r.frozen[0]!.id]) }) : this.h("hFreezeMany", { n: r.frozen.length });
    return (await this.run(label, [{ type: "freezeTracks", tracks: r.frozen }])).ok;
  }

  async unfreeze(id: string): Promise<void> {
    const track = this.song.tracks[id];
    if (track?.frozen) await this.run(this.h("hUnfreeze", { name: track.name }), [{ type: "unfreezeTracks", ids: [id] }]);
  }

  /** The tempo changed: back to its plugin, and to audio again at the tempo of now. */
  async refreeze(id: string): Promise<void> {
    const effects = !!this.song.tracks[id]?.frozen?.effects;
    if (this.audio?.freezing) return this.say(this.t("freezeNoPlay"));
    await this.unfreeze(id);
    await this.freeze([id], effects);
  }

  /** The track's sound as an audio track under it; it stays frozen and muted (frozen first, if it was not). */
  async frozenToAudio(id: string): Promise<void> {
    const track = this.song.tracks[id];
    if (!track || (!track.frozen && !(await this.freeze([id])))) return;
    const name = this.t("frozenAudioName", { name: track.name });
    const reply = await this.run(this.h("hFrozenToAudio", { name: track.name }), [{ type: "frozenToAudio", id, name }]);
    if (!reply.ok) return this.say(reply.error);
    void this.replica.setContext({ activeTrackId: reply.results[0] as string, selection: [] });
  }

  /** The track menu's items: only where there is a plugin to take out of the engine. */
  private freezeItems(track: Track): MenuItem[] {
    if (!canFreeze(track)) return [];
    const { t, audio } = this;
    const close = (fn: () => void) => () => (this.editor.closeMenus(), fn());
    if (audio?.freezing) return [{ separator: true }, { label: t("freezeCancel"), run: close(() => audio.cancelFreeze()) }];
    const stale = frozenStale(this.song, track) || !!audio?.frozenLost(track);
    return [
      { separator: true },
      ...(track.frozen
        ? [{ label: t("unfreeze"), run: close(() => void this.unfreeze(track.id)) }, ...(stale ? [{ label: t("refreeze"), run: close(() => void this.refreeze(track.id)) }] : [])]
        : [{ label: t("freeze"), run: close(() => void this.freeze([track.id])) }]),
      { label: t("freezeMany"), run: () => this.openFreeze(true) },
      { label: t("frozenToAudio"), disabled: stale, run: close(() => void this.frozenToAudio(track.id)) },
    ];
  }

  renameTrack(id: string, name: string): void {
    const track = this.song.tracks[id];
    const clean = name.trim();
    if (!track || !clean || clean === track.name) return;
    void this.run(this.h("hTrackRename", { old: track.name, name: clean }), [{ type: "updateTrack", id, changes: { name: clean } }]);
  }

  moveTrack(id: string, index: number): void {
    const track = this.song.tracks[id];
    if (!track || this.song.trackOrder.indexOf(id) === index) return;
    void this.run(this.h("hTrackMove", { name: track.name }), [{ type: "moveTrack", id, index }]);
  }

  setInstrument(id: string, choice: SoundChoice): void {
    const track = this.song.tracks[id];
    if (!track) return;
    const changes: { program?: number | null; channel?: number; sound: TrackSound | null; output?: "internal"; plugin?: null } = { sound: null };
    // A sound of Four Hands replaces the plugin (one sound per track).
    if (track.output === "plugin") changes.output = "internal";
    if (track.plugin) changes.plugin = null;
    let inst: string;
    if (choice.kind === "bank") {
      inst = choice.preset.name;
      changes.sound = soundOf(choice);
      if (track.channel === 9) {
        changes.channel = this.freeChannel(id);
        changes.program = 0;
      }
    } else {
      const item = choice.item;
      inst = paletteName(item, this.lang);
      changes.program = item.program;
      if (item.program === null) changes.channel = 9;
      else if (track.channel === 9) changes.channel = this.freeChannel(id);
    }
    void this.run(this.h("hInstrument", { name: track.name, inst }), [{ type: "updateTrack", id, changes }]);
  }

  /** While a fader moves: only the sound changes (one undo step on release, with `setMix`). */
  previewMix(id: string, volume: number, pan: number): void {
    this.audio?.previewMix(id, volume, pan);
  }

  /** A typed volume (dB) or pan (C, L30, R25). False if it cannot be read: the field stays open. */
  typeMix(id: string, field: "volume" | "pan", text: string): boolean {
    const track = this.song.tracks[id];
    if (!track) return true;
    const value = field === "volume" ? parseDb(text) : parsePan(text);
    if (value === null) return false;
    if (field === "volume") this.setMix(id, value, track.pan);
    else this.setMix(id, track.volume, value);
    return true;
  }

  /** Volume and pan of a track in one undo step. */
  setMix(id: string, volume: number, pan: number): void {
    const track = this.song.tracks[id];
    if (!track) return;
    const auto = this.automatedMix(id, track.volume, volume);
    // An automated balance moves only in its lane (A6): the fader keeps it.
    const p = lanesOf(this.song, id).pan ? track.pan : pan;
    if (!auto && track.volume === volume && track.pan === p) return;
    void this.run(this.h("hMix", { name: track.name }), [...(auto?.commands ?? []), { type: "updateTrack", id, changes: { volume: auto?.volume ?? volume, pan: p } }]);
  }

  // -------------------------------------------------------------------------
  // Mix automation (F2.4, AU3; ESTUDIO_AUTOMATIZACION.md, 5.3 and 5.5)

  /**
   * What a fader shows on an automated channel: the lane's value where the song is (as a 0–1
   * fader value), or null without a lane. `at`: a tick (the player's while it plays).
   */
  automatedVolume(owner: string, at = this.song.context.cursor): number | null {
    const lane = lanesOf(this.song, owner).vol;
    if (!lane) return null;
    const db = laneValueAt(lane.points, at, staticValue(this.song, owner, "vol"));
    return db <= SILENCE_DB ? 0 : dbToVolume(db);
  }

  /**
   * A6: moving the fader of an automated volume moves its whole curve by what the fader moved
   * (from the lane's value at the cursor), and the static value with it; it stops at 0 dB.
   */
  private automatedMix(owner: string, staticVolume: number, volume: number): { commands: CommandData[]; volume: number } | null {
    const shown = this.automatedVolume(owner);
    if (shown === null || shown === volume) return null;
    const delta = volumeToDb(volume) - volumeToDb(shown);
    if (!Number.isFinite(delta)) return null;
    const moved = volumeToDb(staticVolume) + delta;
    return { commands: [{ type: "shiftAutomation", owner, key: "vol", delta }], volume: Number.isFinite(moved) ? dbToVolume(Math.min(0, moved)) : staticVolume };
  }

  /** A whole lane rewritten by a gesture (one undo step); no points removes it. */
  setLane(owner: string, key: string, points: AutoPoint[], labelKey: "hAutoDraw" | "hAutoErase" | "hAutoPoint" | "hAutoClear" = "hAutoDraw"): void {
    void this.run(this.h(labelKey, { name: this.chainLabel(owner), what: this.laneWhat(owner, key) }), [{ type: "setAutomation", owner, key, points }]);
  }

  /** What a lane moves, for the history ("el volumen", "el envío a Hall"). */
  private laneWhat(owner: string, key: string): string {
    const k = parseLaneKey(key);
    if (!k) return key;
    if (k.kind === "vol") return this.t("autoVol").toLowerCase();
    if (k.kind === "pan") return this.t("autoPan").toLowerCase();
    if (k.kind === "send") return this.t("autoSend", { bus: this.song.buses?.[k.bus]?.name ?? k.bus }).toLowerCase();
    if (k.kind === "instrument") return lanesOf(this.song, owner)[key]?.name ?? key;
    const found = findInsert(this.song, k.insert);
    const fx = found ? insertName(found.insert, this.lang) : k.insert;
    if (k.kind === "plugin") return `${fx}: ${lanesOf(this.song, owner)[key]?.name ?? k.index}`;
    const def = found && found.insert.kind !== "plugin" ? paramDefs(found.insert.kind).find((d) => d.id === k.param) : undefined;
    return `${fx}: ${def ? paramLabel(def, this.lang) : k.param}`;
  }

  /** Opens an owner's lanes in the arrangement: only the user does (the council, 09/12/2026). */
  openLanes(owner: string): void {
    const v = this.viewStore;
    if (!v || v.state.autoOpen.includes(owner)) return;
    v.set({ autoOpen: [...v.state.autoOpen, owner] });
  }

  /** The list that "Automate…" opens (components/AutomatePicker.tsx), over a channel or one of its effects. */
  picker: { owner: string; only?: string; x: number; y: number } | null = null;
  /** The last control the user moved in a plugin's window (the strip over it says so). */
  lastMoved: { owner: string; key: string } | null = null;
  /** The lane just started or asked for: the arrangement brings it into sight and lights it up a moment. */
  freshLane: { owner: string; key: string } | null = null;
  private freshTimer: ReturnType<typeof setTimeout> | null = null;

  /**
   * "Automate…": every parameter of this channel, or with `only` of one effect ("inst": its
   * instrument). Reached from the track, the effect, the console, the lanes and the plugins' windows.
   */
  automateMenu(owner: string, x: number, y: number, only?: string): void {
    this.editor.closeMenus();
    this.picker = { owner, x, y, ...(only ? { only } : {}) };
    this.changed();
  }

  closePicker(): void {
    if (!this.picker) return;
    this.picker = null;
    this.changed();
  }

  /** What the user did in the strip over a plugin's window. */
  private stripAction(e: StripEvent): void {
    const target = this.audio?.stripTarget(e.who, Math.max(0, e.index));
    if (!target) return;
    if (e.index >= 0) this.lastMoved = target;
    if (e.action === "all") {
      const k = parseLaneKey(target.key);
      return this.automateMenu(target.owner, innerWidth / 2 - 180, 90, k?.kind === "plugin" ? k.insert : "inst");
    }
    if (e.action === "lane") return void this.startLane(target.owner, target.key);
    if (e.action !== "automate") return;
    const k = parseLaneKey(target.key);
    // Its lane starts where the control has just been left.
    void this.audio?.pluginParams(k?.kind === "plugin" ? { insert: k.insert } : { track: target.owner }).then((list) => {
      const p = list?.find((q) => q.index === e.index);
      if (p) void this.startLane(target.owner, target.key, p.name, p.value);
    });
  }

  /**
   * Opens a parameter's lane, starting it at the value it has now if it has none. `name`: as the
   * lane keeps it (plugins and instruments). `value`: a plugin's, which the song does not know.
   */
  async startLane(owner: string, key: string, name?: string, value?: number): Promise<void> {
    this.closePicker();
    if (!lanesOf(this.song, owner)[key]) {
      const k = parseLaneKey(key);
      const named = name && (k?.kind === "plugin" || k?.kind === "instrument") ? name : undefined;
      if (k?.kind === "plugin" && value === undefined) return;
      const found = k?.kind === "plugin" ? findInsert(this.song, k.insert) : null;
      const what = named ? (found ? `${insertName(found.insert, this.lang)}: ${named}` : named) : this.laneWhat(owner, key);
      await this.run(this.h("hAutoStart", { name: this.chainLabel(owner), what }), [{ type: "setAutomation", owner, key, points: [{ tick: 0, value: value ?? staticValue(this.song, owner, key) }], ...(named ? { name: named } : {}) }]);
      if (!lanesOf(this.song, owner)[key]) return;
    }
    this.openLanes(owner);
    // With the console over the whole window there is no arrangement to see it in.
    if (this.viewStore?.state.mixMax) this.viewStore.set({ mixMax: false });
    this.freshLane = { owner, key };
    if (this.freshTimer) clearTimeout(this.freshTimer);
    this.freshTimer = setTimeout(() => {
      this.freshLane = null;
      this.changed();
    }, 1800);
    this.changed();
  }

  /** Right click on a control of an own effect's window. */
  paramMenu(owner: string, key: string, name: string, x: number, y: number): void {
    const has = !!lanesOf(this.song, owner)[key];
    const close = (fn: () => void) => () => (this.editor.closeMenus(), fn());
    this.editor.openMenu(x, y, [
      { label: name, header: true },
      { label: has ? this.t("autoSeeLane") : this.t("autoDoParam", { param: name }), run: close(() => void this.startLane(owner, key)) },
      ...(has ? [{ label: this.t("autoClearLane"), run: close(() => this.setLane(owner, key, [], "hAutoClear")) }] : []),
    ]);
  }

  /** Right click on a lane: never deletes by itself (docs/piano-roll.md); it offers. */
  laneMenu(owner: string, key: string, point: number | null, x: number, y: number, typeValue: () => void): void {
    const t = this.t;
    const lane = lanesOf(this.song, owner)[key];
    if (!lane) return;
    const close = (fn: () => void) => () => (this.editor.closeMenus(), fn());
    this.editor.openMenu(x, y, [
      { label: this.laneWhat(owner, key), header: true },
      ...(point !== null
        ? [
            { label: t("autoTypeValue"), shortcut: t("autoDoubleClick"), run: close(typeValue) },
            { label: t("autoDeletePoint"), shortcut: "Supr", run: close(() => this.setLane(owner, key, lane.points.filter((_, i) => i !== point), "hAutoPoint")) },
            { separator: true },
          ]
        : []),
      { label: t("autoClearLane"), run: close(() => this.setLane(owner, key, [], "hAutoClear")) },
    ]);
  }

  /** A value typed for a point, in the lane's units ("-6", "-6 dB", "L30", "2,5 kHz"). Null if it does not read. */
  parseLaneValue(owner: string, key: string, text: string): number | null {
    const k = parseLaneKey(key);
    if (!k) return null;
    if (k.kind === "vol" || k.kind === "send") {
      const x = text.toLowerCase().replace(/db$/, "").trim().replace("−", "-").replace(",", ".");
      if (x === "-inf" || x === "-∞") return SILENCE_DB;
      return /^[-+]?\d+(\.\d+)?$/.test(x) ? Math.max(SILENCE_DB, Math.min(0, Number(x))) : null;
    }
    if (k.kind === "pan") return parsePan(text);
    if (k.kind === "own") {
      const found = findInsert(this.song, k.insert);
      const def = found && found.insert.kind !== "plugin" ? paramDefs(found.insert.kind).find((d) => d.id === k.param) : undefined;
      return def ? parseParamValue(def, text) : null;
    }
    if (k.kind === "instrument" && k.index === TRANSITIONS_TUNE && isTransitions(this.song.tracks[owner])) {
      const st = Number(text.replace(/st$/i, "").replace("−", "-").replace(",", "."));
      return Number.isFinite(st) ? Math.max(0, Math.min(1, (st + 12) / 24)) : null;
    }
    const n = Number(text.replace(",", ".").replace("%", ""));
    return Number.isFinite(n) ? Math.max(0, Math.min(1, text.includes("%") ? n / 100 : n)) : null;
  }

  // -------------------------------------------------------------------------
  // Insert effects (F2.2 part C)

  /** "el Piano" / "el Máster" / "Voces", for the history. */
  private chainLabel(target: string): string {
    return target === "master" ? this.t("consoleMaster") : (this.song.tracks[target]?.name ?? this.song.buses?.[target]?.name ?? target);
  }

  selectEffect(id: string | null): void {
    if (this.selectedEffect === id) return;
    this.selectedEffect = id;
    // One thing selected in the console at a time: Supr removes what the user last chose.
    if (id) this.selectedBus = null;
    this.changed();
  }

  // -------------------------------------------------------------------------
  // Buses, outputs and sends (F2.2 part D)

  selectBus(id: string | null): void {
    if (this.selectedBus === id && (!id || !this.selectedEffect)) return;
    this.selectedBus = id;
    if (id) this.selectedEffect = null;
    this.changed();
  }

  /** «Añadir bus»: a new bus at the end, its name ready to type. `from`: a track or bus that goes into it. */
  async addBus(from?: { source: string; as: "output" | "send" }): Promise<string | null> {
    const names = new Set(busList(this.song).map((b) => b.name));
    let n = busList(this.song).length + 1;
    while (names.has(`${this.t("busDefault")} ${n}`)) n++;
    const name = `${this.t("busDefault")} ${n}`;
    const commands: CommandData[] = [{ type: "addBus", spec: { name } }];
    const id = `b${this.song.counters.b ?? 1}`;
    if (from?.as === "output") commands.push({ type: "setOutput", source: from.source, bus: id });
    if (from?.as === "send") commands.push({ type: "setSend", source: from.source, bus: id, changes: { level: DEFAULT_SEND } });
    const reply = await this.run(this.h("hBusAdd", { name }), commands);
    const made = reply.ok ? reply.results[0] : null;
    if (typeof made !== "string") return null;
    this.selectedBus = made;
    this.type({ kind: "busName", id: made });
    return made;
  }

  /**
   * Deletes a bus (menu or Supr). What went through it goes on to its output, the sends to it go;
   * a notice says so (docs/design.md, 13).
   */
  removeBus(id: string): void {
    const bus = this.song.buses?.[id];
    if (!bus) return;
    const channels = [...this.song.trackOrder.map((t) => this.song.tracks[t]!), ...busList(this.song)].filter((c) => c && c.id !== id);
    const rerouted = channels.filter((c) => c.bus === id).map((c) => c.name);
    const dropped = channels.filter((c) => c.sends?.some((x) => x.bus === id)).map((c) => c.name);
    const to = bus.bus ? (this.song.buses?.[bus.bus]?.name ?? bus.bus) : this.t("consoleMaster");
    if (this.selectedBus === id) this.selectedBus = null;
    void this.run(this.h("hBusRemove", { name: bus.name }), [{ type: "removeBus", id }]).then((r) => {
      if (!r.ok) return;
      const parts = [this.t("busRemoved", { name: bus.name })];
      if (rerouted.length) parts.push(this.t("busRemovedTo", { names: rerouted.join(", "), to }));
      if (dropped.length) parts.push(this.t("busRemovedSends", { names: dropped.join(", ") }));
      this.say(parts.join(" "));
    });
  }

  /** Supr in the console: the selected effect, else the selected bus. False if neither. */
  removeSelectedInConsole(): boolean {
    if (this.removeSelectedEffect()) return true;
    if (this.selectedBus && this.song.buses?.[this.selectedBus]) {
      this.removeBus(this.selectedBus);
      return true;
    }
    return false;
  }

  renameBus(id: string, text: string): void {
    const bus = this.song.buses?.[id];
    const name = text.trim().slice(0, BUS_NAME_MAX);
    if (!bus || !name || name === bus.name) return;
    void this.run(this.h("hBusRename", { old: bus.name, name }), [{ type: "updateBus", id, changes: { name } }]);
  }

  setBusMix(id: string, volume: number, pan: number): void {
    const bus = this.song.buses?.[id];
    if (!bus) return;
    const auto = this.automatedMix(id, bus.volume, volume);
    const p = lanesOf(this.song, id).pan ? bus.pan : pan;
    if (!auto && bus.volume === volume && bus.pan === p) return;
    void this.run(this.h("hBusMix", { name: bus.name }), [...(auto?.commands ?? []), { type: "updateBus", id, changes: { volume: auto?.volume ?? volume, pan: p } }]);
  }

  previewBus(id: string, volume: number, pan: number): void {
    this.audio?.previewBus(id, volume, pan);
  }

  /** A typed volume (dB) or pan of a bus; false (with a notice) if it cannot be read. */
  typeBusMix(id: string, field: "volume" | "pan", text: string): boolean {
    const bus = this.song.buses?.[id];
    if (!bus) return false;
    const value = field === "volume" ? parseDb(text) : parsePan(text);
    if (value === null) {
      this.say(this.t(field === "volume" ? "volumeTypeHint" : "panTypeHint"));
      return false;
    }
    if (field === "volume") this.setBusMix(id, value, bus.pan);
    else this.setBusMix(id, bus.volume, value);
    return true;
  }

  toggleBus(id: string, field: "mute" | "solo"): void {
    const bus = this.song.buses?.[id];
    if (!bus) return;
    const on = !bus[field];
    const key = field === "mute" ? (on ? "hMute" : "hUnmute") : on ? "hSolo" : "hUnsolo";
    void this.run(this.h(key, { name: bus.name }), [{ type: "updateBus", id, changes: { [field]: on } }]);
  }

  setBusColor(id: string, color: number): void {
    const bus = this.song.buses?.[id];
    const c = TRACK_PALETTE[color];
    if (!bus || !c || bus.color === color) return;
    void this.run(this.h("hColor", { name: bus.name, color: (this.lang === "es" ? c.es : c.en).toLowerCase() }), [{ type: "updateBus", id, changes: { color } }]);
  }

  /** Right click on a bus. */
  busMenu(id: string, x: number, y: number): void {
    const bus = this.song.buses?.[id];
    if (!bus) return;
    const t = this.t;
    const close = (fn: () => void) => () => (this.editor.closeMenus(), fn());
    this.selectBus(id);
    this.editor.openMenu(x, y, [
      { label: bus.name, header: true },
      { label: t("fxRename"), run: close(() => this.type({ kind: "busName", id })) },
      { label: t("trackMenuColor"), swatch: trackColor(bus.color), shortcut: "›", run: () => this.busColorMenu(id, x, y) },
      { label: t("autoDo"), run: close(() => this.automateMenu(id, x, y)) },
      { label: t("busOutput"), shortcut: `${this.outputName(bus.bus)} ›`, run: () => this.routeMenu(id, x, y) },
      { separator: true },
      { label: t("busRemove"), shortcut: "Supr", run: close(() => this.removeBus(id)) },
    ]);
  }

  private busColorMenu(id: string, x: number, y: number): void {
    const bus = this.song.buses?.[id];
    if (!bus) return;
    const items: MenuItem[] = [
      { label: this.t("soundsBack"), run: () => this.busMenu(id, x, y) },
      { separator: true },
      { label: `${this.t("trackMenuColor")} · ${bus.name}`, header: true },
    ];
    TRACK_PALETTE.forEach((c, i) =>
      items.push({ label: this.lang === "es" ? c.es : c.en, swatch: trackColor(i), active: trackColorIndex(bus.color) === i, run: () => (this.editor.closeMenus(), this.setBusColor(id, i)) }),
    );
    this.editor.openMenu(x, y, items);
  }

  /** "Máster" or the bus's name. */
  outputName(bus: string | undefined): string {
    return bus ? (this.song.buses?.[bus]?.name ?? bus) : this.t("consoleToMaster");
  }

  /** Where a track's or bus's sound goes: the Master, a bus (never one that would loop), or a new bus. */
  routeMenu(source: string, x: number, y: number): void {
    const item = this.song.tracks[source] ?? this.song.buses?.[source];
    if (!item) return;
    const close = (fn: () => void) => () => (this.editor.closeMenus(), fn());
    const isBus = !!this.song.buses?.[source];
    const items: MenuItem[] = [
      { label: `${this.t("busOutput")} · ${item.name}`, header: true },
      { label: this.t("consoleToMaster"), active: !item.bus, run: close(() => this.setRoute(source, null)) },
    ];
    for (const b of busList(this.song)) {
      if (isBus && (b.id === source || reaches(this.song, b.id, source))) continue;
      items.push({ label: b.name, swatch: trackColor(b.color), active: item.bus === b.id, run: close(() => this.setRoute(source, b.id)) });
    }
    items.push({ separator: true }, { label: this.t("busNew"), run: close(() => void this.addBus({ source, as: "output" })) });
    this.editor.openMenu(x, y, items);
  }

  setRoute(source: string, bus: string | null): void {
    const item = this.song.tracks[source] ?? this.song.buses?.[source];
    if (!item || (item.bus ?? null) === bus) return;
    void this.run(this.h("hOutput", { name: item.name, to: this.outputName(bus ?? undefined) }), [{ type: "setOutput", source, bus }]);
  }

  /** «+ envío»: the buses it does not send to yet (none that would loop), or a new one. */
  sendAddMenu(source: string, x: number, y: number): void {
    const item = this.song.tracks[source] ?? this.song.buses?.[source];
    if (!item) return;
    const close = (fn: () => void) => () => (this.editor.closeMenus(), fn());
    const isBus = !!this.song.buses?.[source];
    const items: MenuItem[] = [{ label: `${this.t("sendTo")} · ${item.name}`, header: true }];
    for (const b of busList(this.song)) {
      if (item.sends?.some((x) => x.bus === b.id)) continue;
      if (isBus && (b.id === source || reaches(this.song, b.id, source))) continue;
      items.push({ label: b.name, swatch: trackColor(b.color), run: close(() => this.setSend(source, b.id, DEFAULT_SEND)) });
    }
    items.push({ separator: true }, { label: this.t("busNew"), run: close(() => void this.addBus({ source, as: "send" })) });
    this.editor.openMenu(x, y, items);
  }

  /** Right click on a send. */
  sendMenu(source: string, bus: string, x: number, y: number): void {
    const item = this.song.tracks[source] ?? this.song.buses?.[source];
    const send = item?.sends?.find((s) => s.bus === bus);
    if (!item || !send) return;
    const close = (fn: () => void) => () => (this.editor.closeMenus(), fn());
    this.editor.openMenu(x, y, [
      { label: `${item.name} → ${this.outputName(bus)}`, header: true },
      { label: this.t("sendPost"), active: !send.pre, run: close(() => this.setSendPre(source, bus, false)) },
      { label: this.t("sendPre"), active: !!send.pre, run: close(() => this.setSendPre(source, bus, true)) },
      { label: this.t("sendType"), run: close(() => this.type({ kind: "sendLevel", source, bus })) },
      { separator: true },
      { label: this.t("sendRemove"), run: close(() => this.removeSend(source, bus)) },
    ]);
  }

  previewSend(source: string, bus: string, level: number): void {
    this.audio?.previewSend(source, bus, level);
  }

  setSend(source: string, bus: string, level: number): void {
    const item = this.song.tracks[source] ?? this.song.buses?.[source];
    if (!item || !this.song.buses?.[bus]) return;
    const v = Math.max(0, Math.min(1, level));
    const was = item.sends?.find((s) => s.bus === bus);
    if (was && was.level === v) return;
    const key = was ? "hSendLevel" : "hSendAdd";
    void this.run(this.h(key, { name: item.name, bus: this.outputName(bus), level: Math.round(v * 100) }), [{ type: "setSend", source, bus, changes: { level: v } }]);
  }

  /** A typed send level, 0–100; false (with a notice) if it cannot be read. */
  typeSend(source: string, bus: string, text: string): boolean {
    const v = parseReverb(text);
    if (v === null) {
      this.say(this.t("sendTypeHint"));
      return false;
    }
    this.setSend(source, bus, v);
    return true;
  }

  setSendPre(source: string, bus: string, pre: boolean): void {
    const item = this.song.tracks[source] ?? this.song.buses?.[source];
    const send = item?.sends?.find((s) => s.bus === bus);
    if (!item || !send || !!send.pre === pre) return;
    void this.run(this.h(pre ? "hSendPre" : "hSendPost", { name: item.name, bus: this.outputName(bus) }), [{ type: "setSend", source, bus, changes: { pre } }]);
  }

  removeSend(source: string, bus: string): void {
    const item = this.song.tracks[source] ?? this.song.buses?.[source];
    if (!item?.sends?.some((s) => s.bus === bus)) return;
    void this.run(this.h("hSendRemove", { name: item.name, bus: this.outputName(bus) }), [{ type: "removeSend", source, bus }]);
  }

  /** «+» in a slot: Four Hands' own effects, then the plugin effects the engine knows. */
  effectAddMenu(target: string, x: number, y: number): void {
    const t = this.t;
    const close = (fn: () => void) => () => (this.editor.closeMenus(), fn());
    // Short (04/11/2026: with many plugins a flat list was chaos): Four Hands' own, the
    // favourite and recent plugins, and the whole organised list in the Sonidos tab.
    const catalog = this.audio?.effectCatalog(this.lang, t("sndBuiltIn")) ?? [];
    const prefs = this.audio?.soundPrefs;
    const plugins = catalog.filter((i) => i.origin === "plugin");
    const favs = plugins.filter((i) => prefs?.favorites.includes(i.key)).sort((a, b) => a.name.localeCompare(b.name));
    const recents = (prefs?.recents ?? []).map((k) => plugins.find((i) => i.key === k)).filter((i): i is EffectItem => !!i && !favs.includes(i)).slice(0, 5);
    const pick = (i: EffectItem): MenuItem => (i.origin === "plugin" ? { label: i.name, shortcut: i.source, run: close(() => this.addEffectItem(i, target)) } : { label: i.name, run: close(() => this.addEffectItem(i, target)) });
    const items: MenuItem[] = [{ label: t("fxOwn"), header: true }, ...catalog.filter((i) => i.origin === "builtin").map(pick)];
    if (favs.length) items.push({ separator: true }, { label: t("fxFavorites"), header: true }, ...favs.map(pick));
    if (recents.length) items.push({ separator: true }, { label: t("fxRecents"), header: true }, ...recents.map(pick));
    items.push({ separator: true });
    if (plugins.length) items.push({ label: t("fxAll", { n: plugins.length }), run: close(() => this.openEffects(target)) });
    else if (this.audio?.engineStatus.state === "missing") items.push({ label: t("fxNoEngine"), disabled: true });
    else items.push({ label: t("fxScan"), run: close(() => void this.audio?.loadPlugins(true)) });
    this.editor.openMenu(x, y, items);
  }

  /** Right click on a slot. */
  effectMenu(id: string, x: number, y: number): void {
    const found = findInsert(this.song, id);
    if (!found) return;
    const t = this.t;
    const close = (fn: () => void) => () => (this.editor.closeMenus(), fn());
    const name = insertName(found.insert, this.lang);
    this.editor.openMenu(x, y, [
      { label: name, header: true },
      { label: t("fxOpen"), run: close(() => this.openEffectWindow(id)) },
      { label: t("autoDo"), run: close(() => this.automateMenu(found.target, x, y, id)) },
      { label: found.insert.bypass ? t("fxEnable") : t("fxBypass"), run: close(() => this.setEffectBypass(id, !found.insert.bypass)) },
      { label: t("fxRename"), run: close(() => this.type({ kind: "effectName", id })) },
      ...(found.insert.name ? [{ label: t("fxRenameBack", { name: kindName(found.insert, this.lang) }), run: close(() => this.renameEffect(id, "")) }] : []),
      { separator: true },
      { label: t("fxRemove"), shortcut: "Supr", run: close(() => this.removeEffect(id)) },
    ]);
  }

  addEffect(target: string, spec: InsertSpec, index?: number): void {
    const name = spec.kind === "plugin" ? spec.plugin.name : OWN_EFFECTS[spec.kind].name[this.lang];
    void this.run(this.h("hEffectAdd", { effect: name, where: this.chainLabel(target) }), [index === undefined ? { type: "addInsert", target, spec } : { type: "addInsert", target, spec, index }]);
  }

  removeEffect(id: string): void {
    const found = findInsert(this.song, id);
    if (!found) return;
    if (this.selectedEffect === id) this.selectedEffect = null;
    void this.run(this.h("hEffectRemove", { effect: insertName(found.insert, this.lang), where: this.chainLabel(found.target) }), [{ type: "removeInsert", id }]);
  }

  /** Supr in the console: the selected effect goes. False if none was selected. */
  removeSelectedEffect(): boolean {
    if (!this.selectedEffect || !findInsert(this.song, this.selectedEffect)) return false;
    this.removeEffect(this.selectedEffect);
    return true;
  }

  /** Dragged to `index` of `target`'s chain (its own chain or another strip's). */
  moveEffect(id: string, index: number, target: string): void {
    const found = findInsert(this.song, id);
    if (!found) return;
    // Dropping before itself or right after itself, in the same chain, is no move.
    if (found.target === target && (index === found.index || index === found.index + 1)) return;
    const at = found.target === target && index > found.index ? index - 1 : index;
    void this.run(this.h("hEffectMove", { effect: insertName(found.insert, this.lang), where: this.chainLabel(target) }), [{ type: "moveInsert", id, index: at, target }]);
  }

  effectAt(id: string) {
    return findInsert(this.song, id);
  }

  /** Double click on an own effect: its window (a plugin opens its own, from the engine). */
  openEffectWindow(id: string): void {
    const found = findInsert(this.song, id);
    if (!found) return;
    if (found.insert.kind === "plugin") {
      const track = this.song.tracks[found.target];
      if (track?.frozen?.effects) return this.say(this.t("frozenLocked", { name: track.name }));
      void this.audio?.showInsert(id);
      return;
    }
    this.effectWindow = { id };
    this.changed();
  }

  closeEffectWindow(): void {
    if (!this.effectWindow) return;
    this.effectWindow = null;
    this.changed();
  }

  /** While a control moves: only the sound changes. */
  previewEffectParams(id: string, params: Record<string, number>): void {
    this.audio?.previewInsert(id, params);
  }

  /** On release (or a typed value): the song, one undo step. */
  setEffectParams(id: string, params: Record<string, number>): void {
    const found = findInsert(this.song, id);
    if (!found || found.insert.kind === "plugin") return;
    const changed = Object.entries(params).filter(([k, v]) => (found.insert.params?.[k] ?? NaN) !== v);
    if (!changed.length) return;
    const defs = paramDefs(found.insert.kind);
    const what = changed.length === 1 ? (defs.find((d) => d.id === changed[0]![0])?.name ?? changed[0]![0]) : "";
    void this.run(this.h(changed.length === 1 ? "hEffectParam" : "hEffectParams", { effect: insertName(found.insert, this.lang), param: what }), [{ type: "updateInsert", id, changes: { params: Object.fromEntries(changed) } }]);
  }

  /** FX4: a curve while it is being drawn: heard at once; the song changes with `setEffectCurve`. */
  previewEffectCurve(id: string, module: CurveModule, points: CurvePoint[]): void {
    const found = findInsert(this.song, id);
    if (found) this.audio?.previewInsert(id, {}, undefined, { ...(found.insert.curves ?? {}), [module]: points });
  }

  /** A curve as it is left (null: none), one undo step per gesture. */
  setEffectCurve(id: string, module: CurveModule, points: readonly CurvePoint[] | null): void {
    const found = findInsert(this.song, id);
    if (!found || JSON.stringify(found.insert.curves?.[module] ?? null) === JSON.stringify(points)) return;
    const names = { time: "hCurveTime", bits: "hCurveBits", distortion: "hCurveDistortion", filter: "hCurveFilter", noise: "hCurveNoise", volume: "hCurveVolume", width: "hCurveWidth", pan: "hCurvePan" } as const;
    void this.run(this.h(points ? "hCurve" : "hCurveOff", { effect: insertName(found.insert, this.lang), curve: this.h(names[module], {}) }), [{ type: "updateInsert", id, changes: { curves: { [module]: points } } }]);
  }

  /** The user's own name for an effect; "" goes back to what it is (04/11/2026). */
  renameEffect(id: string, text: string): void {
    const found = findInsert(this.song, id);
    if (!found) return;
    const name = text.trim().slice(0, EFFECT_NAME_MAX);
    if ((found.insert.name ?? "") === name || (!found.insert.name && name === kindName(found.insert, this.lang))) return;
    void this.run(this.h(name ? "hEffectRename" : "hEffectRenameBack", { effect: insertName(found.insert, this.lang), name: name || kindName(found.insert, this.lang) }), [{ type: "updateInsert", id, changes: { name } }]);
  }

  setEffectBypass(id: string, bypass: boolean): void {
    const found = findInsert(this.song, id);
    if (!found) return;
    const key = bypass ? "hEffectBypass" : "hEffectOn";
    void this.run(this.h(key, { effect: insertName(found.insert, this.lang), where: this.chainLabel(found.target) }), [{ type: "updateInsert", id, changes: { bypass } }]);
  }

  /** ESTUDIO_DINAMICAS.md, 4.2: where an effect's detector listens (null: its own input). */
  setEffectSidechain(id: string, sidechain: Sidechain | null): void {
    const found = findInsert(this.song, id);
    if (!found) return;
    const from = sidechain ? (this.song.tracks[sidechain.from]?.name ?? this.song.buses?.[sidechain.from]?.name ?? sidechain.from) : "";
    const label = sidechain
      ? this.h(sidechain.by === "notes" ? "hSidechainNotes" : "hSidechainAudio", { effect: insertName(found.insert, this.lang), from })
      : this.h(found.insert.kind === "curves" ? "hCurvesSong" : "hSidechainOff", { effect: insertName(found.insert, this.lang) });
    void this.run(label, [{ type: "updateInsert", id, changes: { sidechain } }]);
  }

  /** F2.2 part B: the master fader while it moves; the song changes with `setMasterVolume`. */
  previewMaster(volume: number): void {
    this.audio?.previewMaster(volume);
  }

  /** The master fader (0–1, the tracks' curve), one undo step. */
  setMasterVolume(volume: number): void {
    const v = Math.max(0, Math.min(1, volume));
    const auto = this.automatedMix("master", this.song.masterVolume ?? 1, v);
    if (!auto && v === (this.song.masterVolume ?? 1)) return;
    void this.run(this.t("hMaster", { db: formatDb(auto?.volume ?? v, this.lang) }), [...(auto?.commands ?? []), { type: "setSongProperties", props: { masterVolume: auto?.volume ?? v } }]);
  }

  /** What sounds on a track, for its header, its card and the toolbar: the plugin, the bank preset or the instrument. */
  soundLabel(track: Track): string {
    if (isTransitions(track)) return transitionsName(this.lang);
    if (isSampler(track) && track.sampler?.sound) return `Sampler · ${clipName(track.sampler.sound.name)}`;
    if (track.output === "plugin" && track.plugin) return track.plugin.name;
    return this.instrumentLabel(track);
  }

  /** Where the sound comes from (its icon): Four Hands's own, a bank of yours, a plugin, or your DAW. */
  soundOrigin(track: Track): "builtin" | "bank" | "plugin" | "daw" {
    if (track.output === "external") return "daw";
    if (isOwnInstrument(track)) return "builtin";
    if (track.output === "plugin" && track.plugin) return "plugin";
    return track.sound ? "bank" : "builtin";
  }

  instrumentLabel(track: Track): string {
    if (track.sound) {
      const state = this.audio?.bankStatus(track.sound.bank);
      if (state === "missing") return this.t("bankMissingLabel", { name: track.sound.name });
      if (state === "loading") return this.t("bankLoadingLabel", { name: track.sound.name });
      return track.sound.name;
    }
    for (const g of PALETTE) for (const item of g.items) if (item.program === track.program && (item.program !== null || track.channel === 9)) return paletteName(item, this.lang);
    return instrumentName(track.program, track.channel, this.lang);
  }

  /**
   * The instrument palette as a menu; picking applies to the track, or adds a new one.
   * First the default bank's instruments, then "Your sounds": each installed bank opens its own
   * list of presets (a bank with a single instrument is picked directly).
   */
  paletteMenu(x: number, y: number, onPick: (choice: SoundChoice) => void, current?: Track, extra: MenuItem[] = [], first: MenuItem[] = []): void {
    const t = this.t;
    // A track that plays a plugin has no sound of Four Hands marked.
    if (current?.output === "plugin") current = undefined;
    const pick = (choice: SoundChoice) => () => (this.editor.closeMenus(), onPick(choice));
    const items: MenuItem[] = [...first, { label: t("soundsDefault"), header: true }];
    for (const g of PALETTE) {
      items.push({ label: this.lang === "es" ? g.es : g.en, header: true });
      for (const item of g.items) {
        const active = current && !current.sound ? current.program === item.program && (item.program !== null || current.channel === 9) : false;
        items.push({ label: paletteName(item, this.lang), active, run: pick({ kind: "default", item }) });
      }
    }
    items.push({ separator: true }, { label: t("soundsYours"), header: true });
    const banks = this.audio?.banks ?? [];
    if (banks.length === 0) items.push({ label: t("soundsNone"), disabled: true });
    for (const bank of banks) {
      const usedHere = current?.sound?.bank === bank.id;
      if (bank.presets.length === 1) {
        items.push({ label: bank.name, active: usedHere, run: pick({ kind: "bank", bank, preset: bank.presets[0]! }) });
      } else {
        items.push({ label: bank.name, active: usedHere, shortcut: `${bank.presets.length} ›`, run: () => this.bankMenu(x, y, bank, onPick, current) });
      }
    }
    items.push(...extra);
    items.push(
      { separator: true },
      { label: t("soundsFolder"), run: () => (this.editor.closeMenus(), this.audio?.openSoundsFolder()) },
      { label: t("soundsMore"), run: () => this.openSoundsHelp(true) },
    );
    this.editor.openMenu(x, y, items);
  }

  /** The presets of one installed bank. */
  private bankMenu(x: number, y: number, bank: SoundBankInfo, onPick: (choice: SoundChoice) => void, current?: Track): void {
    const items: MenuItem[] = [
      { label: this.t("soundsBack"), run: () => this.paletteMenu(x, y, onPick, current) },
      { separator: true },
      { label: bank.name, header: true },
    ];
    for (const preset of bank.presets) {
      const active = current?.sound?.bank === bank.id && current.sound.program === preset.program && current.sound.bankMSB === preset.bankMSB;
      items.push({ label: preset.name || `${preset.bankMSB}:${preset.program}`, active, run: () => (this.editor.closeMenus(), onPick({ kind: "bank", bank, preset })) });
    }
    this.editor.openMenu(x, y, items);
  }

  trackMenu(id: string, x: number, y: number): void {
    const t = this.t;
    const order = this.song.trackOrder;
    const i = order.indexOf(id);
    const track = this.song.tracks[id];
    if (!track) return;
    const close = (fn: () => void) => () => (this.editor.closeMenus(), fn());
    // A1: an audio track adds audio and shows over the piano roll instead of choosing a sound.
    const sound: MenuItem[] = isAudioTrack(track)
      ? [
          { label: t("audioAdd"), run: close(() => void this.addAudio(id)) },
          { label: t("trackMenuMix"), run: () => this.openMixer(id, x, y) },
          { label: t("audioGuide"), active: !!track.guide, run: close(() => this.setGuide(id, !track.guide)) },
        ]
      : [
          { label: t("trackMenuSound"), shortcut: this.soundLabel(track), run: () => this.openSounds(id) },
          { label: t("trackMenuMix"), run: () => this.openMixer(id, x, y) },
          {
            label: t("trackMenuOutput"),
            shortcut: track.output === "external" ? t("outputDawShort") : "Four Hands",
            run: () => this.outputMenu(id, x, y),
          },
          ...this.pluginItems(track),
        ];
    this.editor.openMenu(x, y, [
      { label: track.name, header: true },
      ...sound,
      { label: t("autoDo"), run: close(() => this.automateMenu(id, x, y)) },
      { label: t("trackMenuColor"), swatch: trackColor(track.color), shortcut: "›", run: () => this.colorMenu(id, x, y) },
      { label: t("trackMenuRename"), run: close(() => this.type({ kind: "trackName", id })) },
      ...this.freezeItems(track),
      { separator: true },
      { label: t("trackMenuClone"), run: close(() => void this.cloneTrack(id, false)) },
      { label: t(isAudioTrack(track) ? "trackMenuCloneAudio" : "trackMenuCloneFull"), run: close(() => void this.cloneTrack(id, true)) },
      { separator: true },
      { label: t("trackMenuUp"), disabled: i <= 0, run: close(() => this.moveTrack(id, i - 1)) },
      { label: t("trackMenuDown"), disabled: i >= order.length - 1, run: close(() => this.moveTrack(id, i + 1)) },
      { separator: true },
      { label: t("trackMenuDelete"), disabled: order.length <= 1, run: close(() => this.removeTrack(id)) },
    ]);
  }

  /** For a track that sounds through a plugin: its window, or why it is not sounding. */
  private pluginItems(track: Track): MenuItem[] {
    if (track.output !== "plugin" || !track.plugin || track.frozen) return [];
    const plugin = track.plugin;
    const problem = this.audio?.pluginProblem;
    if (problem && problem.name === plugin.name && !this.audio?.pluginReady(track.id, plugin.id)) {
      return [{ label: `${this.t("pluginLoadFailed", { plugin: plugin.name })}: ${problem.error}`, disabled: true }];
    }
    // Four Hands' transitions have no window: their keys say what they are, and "Automate" moves them. The sampler has its tab.
    if (isSampler(track)) return [{ label: this.t("splOpen"), run: () => (this.editor.closeMenus(), this.showSampler(track.id)) }];
    if (isTransitions(track)) return [];
    return [
      {
        label: this.t("trackMenuPluginWindow", { plugin: plugin.name }),
        disabled: !this.audio?.pluginReady(track.id, plugin.id),
        run: () => (this.editor.closeMenus(), void this.audio?.showPlugin(track.id)),
      },
    ];
  }

  /** The track palette, each colour with its name; the current one is marked. */
  private colorMenu(id: string, x: number, y: number): void {
    const track = this.song.tracks[id];
    if (!track) return;
    const items: MenuItem[] = [
      { label: this.t("soundsBack"), run: () => this.trackMenu(id, x, y) },
      { separator: true },
      { label: `${this.t("trackMenuColor")} · ${track.name}`, header: true },
    ];
    TRACK_PALETTE.forEach((c, i) =>
      items.push({ label: this.lang === "es" ? c.es : c.en, swatch: trackColor(i), active: trackColorIndex(track.color) === i, run: () => (this.editor.closeMenus(), this.setColor(id, i)) }),
    );
    this.editor.openMenu(x, y, items);
  }

  setColor(id: string, color: number): void {
    const track = this.song.tracks[id];
    const c = TRACK_PALETTE[color];
    if (!track || !c || track.color === color) return;
    void this.run(this.h("hColor", { name: track.name, color: (this.lang === "es" ? c.es : c.en).toLowerCase() }), [{ type: "updateTrack", id, changes: { color } }]);
  }

  // -------------------------------------------------------------------------
  // Library cards (05/11/2026): the card lives in the user's catalog; the track links it.

  /** Links a card of the catalog to the track (one undo step), or unlinks with null. */
  linkLibrary(id: string, card: { id: string; name: string } | null): void {
    const track = this.song.tracks[id];
    if (!track) return;
    const link = card ? { id: card.id, name: card.name } : null;
    if (JSON.stringify(track.library ?? null) === JSON.stringify(link)) return;
    const label = link ? this.h("hLibLink", { name: track.name, card: link.name }) : this.h("hLibUnlink", { name: track.name });
    void this.run(label, [{ type: "updateTrack", id, changes: { library: link } }]);
  }

  /** A new, empty card named after the track, saved in the catalog and linked. */
  async createLibraryCard(id: string): Promise<LibraryCard | null> {
    const track = this.song.tracks[id];
    if (!track || !this.audio) return null;
    const saved = await this.audio.saveLibrary(emptyCard(newCardId(this.audio.libraries, Date.now()), track.name, track.plugin?.name));
    if (saved) this.linkLibrary(id, saved);
    return saved;
  }

  /** The library cards the track can use instead: those of the same plugin first. */
  libraryMenu(x: number, y: number, id: string): void {
    const track = this.song.tracks[id];
    if (!track || !this.audio) return;
    const host = track.plugin?.name;
    const cards = this.audio.libraries.cards.filter((c) => c.id !== track.library?.id).sort((a, b) => Number(b.host === host) - Number(a.host === host) || a.name.localeCompare(b.name));
    const items: MenuItem[] = cards.length
      ? cards.map((c) => ({ label: c.host && c.host !== host ? `${c.name} · ${c.host}` : c.name, run: () => this.linkLibrary(id, c) }))
      : [{ label: this.t("libNoOthers"), disabled: true }];
    if (track.library) items.push({ separator: true }, { label: this.t("libUnlink"), run: () => this.linkLibrary(id, null) });
    this.menu(x, y, items);
  }

  // -------------------------------------------------------------------------
  // Tempo, meter, key, title

  setTempo(bpm: number): void {
    const clean = Math.round(Math.max(20, Math.min(300, bpm)));
    if (!Number.isFinite(bpm)) return;
    const tempo = Math.round(60_000_000 / clean);
    if (tempo === this.song.tempo) return;
    void this.run(this.h("hTempo", { bpm: clean }), [{ type: "setSongProperties", props: { tempo } }]);
  }

  // -------------------------------------------------------------------------
  // Tempo and key along the song (H4, 26/10/2026)

  /** The tempo in force at a tick, in whole BPM (the top bar shows it at the playhead or the cursor). */
  tempoAt(tick: number): number {
    return Math.round(bpmAt(this.song, tick) * 100) / 100;
  }

  /**
   * The top bar's tempo, typed: it changes the tempo in force where the playhead or the cursor is.
   * Before the first change, that is the song's tempo; after it, the change in force.
   */
  setTempoAt(tick: number, bpm: number): void {
    const points = this.song.tempoChanges ?? [];
    const inForce = [...points].reverse().find((p) => p.tick <= tick);
    if (!inForce) return this.setTempo(bpm);
    if (!Number.isFinite(bpm)) return;
    const clean = Math.round(Math.max(20, Math.min(300, bpm)));
    const tempo = Math.round(60_000_000 / clean);
    if (tempo === inForce.tempo) return;
    const next = points.map((p) => (p === inForce ? { ...p, tempo } : p));
    void this.run(this.h("hTempoAt", { bpm: clean, bar: barAt(this.song.meter, inForce.tick) }), [{ type: "setTempoChanges", points: next }]);
  }

  /** The text a change reads as on its ruler, to edit it: "60", "rit 60", "fermata 2". */
  tempoChangeText(tick: number): string {
    const mark = tempoMarks(this.song).find((m) => m.tick === tick);
    if (!mark) return "";
    if (mark.kind === "fermata") return `${this.t("fermataWord")} ${mark.factor}`;
    if (mark.kind === "ramp") return `${mark.slower ? "rit" : "accel"} ${mark.bpm}`;
    return String(mark.bpm);
  }

  /**
   * Writes a tempo change typed on the ruler ("60", "rit 60", "accel 90", "calderón", "calderón 3"),
   * replacing the change at `editing` (and the second point of a fermata). Empty text removes it.
   * False, with a notice, when the text cannot be read.
   */
  saveTempoChange(editing: number | null, tick: number, text: string): boolean {
    const clean = text
      .trim()
      .toLowerCase()
      .replace(/^calder[oó]n\b/, "fermata");
    const marks = tempoMarks(this.song);
    const drop = new Set<number>();
    if (editing !== null) {
      const m = marks.find((x) => x.tick === editing);
      if (m) drop.add(m.tick);
      if (m?.kind === "fermata") drop.add(m.end);
    }
    const kept = (this.song.tempoChanges ?? []).filter((p) => !drop.has(p.tick));
    const keptSong = { ...this.song, tempoChanges: kept };
    const keptLines = tempoChangesText(keptSong)
      .split("\n")
      .filter(Boolean)
      .map((line, i) => ({ tick: kept[i]!.tick, line }));
    if (editing === null && !clean) return true;
    const all = clean ? [...keptLines.filter((l) => l.tick !== tick), { tick, line: `${formatPosition(this.song.meter, tick)} ${clean}` }] : keptLines;
    all.sort((a, b) => a.tick - b.tick);
    let points;
    try {
      points = parseTempoChanges(this.song, all.map((l) => l.line).join("\n"));
    } catch {
      this.say(this.t("tempoChangeInvalid"));
      return false;
    }
    const bar = barAt(this.song.meter, tick);
    const label = !clean ? this.h("hTempoChangeRemove", { bar }) : this.h("hTempoChange", { text: clean.replace(/^fermata\b/, this.t("fermataWord")), bar });
    void this.run(label, [{ type: "setTempoChanges", points }]);
    return true;
  }

  /** Right click on the Tempo ruler: on a change, edit / glide or jump / remove; elsewhere, add one. */
  tempoMenu(tick: number, onMark: number | null, x: number, y: number): void {
    const close = (fn: () => void) => () => (this.editor.closeMenus(), fn());
    const at = this.beatAt(tick);
    if (onMark === null) {
      this.editor.openMenu(x, y, this.tempoAddItems(at));
      return;
    }
    const mark = tempoMarks(this.song).find((m) => m.tick === onMark);
    if (!mark) return;
    const items: MenuItem[] = [{ label: this.t("tempoChangeEdit"), run: close(() => this.type({ kind: "tempoChange", tick: onMark, editing: onMark })) }];
    if (mark.kind !== "fermata") {
      const ramp = mark.kind === "ramp";
      items.push({
        label: this.t(ramp ? "tempoChangeJump" : "tempoChangeGlide"),
        run: close(() => {
          const points = (this.song.tempoChanges ?? []).map((p) => (p.tick === onMark ? (ramp ? { tick: p.tick, tempo: p.tempo } : { ...p, ramp: true as const }) : p));
          void this.run(this.h(ramp ? "hTempoJump" : "hTempoGlide", { bar: barAt(this.song.meter, onMark) }), [{ type: "setTempoChanges", points }]);
        }),
      });
    }
    items.push({ label: this.t(mark.kind === "fermata" ? "fermataRemove" : "tempoChangeRemove"), run: close(() => this.saveTempoChange(onMark, onMark, "")) });
    this.editor.openMenu(x, y, items);
  }

  /** "Cambio de tempo aquí…", "Calderón aquí": on the rulers, wherever there is room for them. */
  private tempoAddItems(at: number): MenuItem[] {
    const close = (fn: () => void) => () => (this.editor.closeMenus(), fn());
    return [
      { label: this.t("tempoChangeHere"), run: close(() => this.type({ kind: "tempoChange", tick: Math.max(beatTicks(this.song.meter), at), editing: null })) },
      { label: this.t("fermataHere"), run: close(() => void this.saveTempoChange(null, Math.max(beatTicks(this.song.meter), at), "fermata")) },
    ];
  }

  /** The key in force at a tick. */
  keyAt(tick: number): KeySignature {
    return keyAt(this.song, tick);
  }

  /** Writes the key from a bar line on (bar 1: the song's key). The same key as before removes the change. */
  setKeyFrom(barTick: number, key: KeySignature): void {
    const name = keyName(key, this.lang);
    if (barTick <= 0) {
      const k = this.song.key;
      if (k.fifths === key.fifths && k.mode === key.mode) return;
      void this.run(this.h("hKey", { key: name }), [{ type: "setSongProperties", props: { key } }]);
      return;
    }
    const others = (this.song.keyChanges ?? []).filter((c) => c.tick !== barTick);
    const changes = [...others, { tick: barTick, key }].sort((a, b) => a.tick - b.tick);
    void this.run(this.h("hKeyChange", { key: name, bar: barAt(this.song.meter, barTick) }), [{ type: "setKeyChanges", changes }]);
  }

  removeKeyChange(barTick: number): void {
    const changes = (this.song.keyChanges ?? []).filter((c) => c.tick !== barTick);
    void this.run(this.h("hKeyChangeRemove", { bar: barAt(this.song.meter, barTick) }), [{ type: "setKeyChanges", changes }]);
  }

  /** The keys to choose from, marking `current`. */
  private keyItems(current: KeySignature, pick: (key: KeySignature) => void): MenuItem[] {
    const items: MenuItem[] = [];
    for (const mode of ["major", "minor"] as const) {
      items.push({ label: this.t(mode === "major" ? "keysMajor" : "keysMinor"), header: true });
      for (let fifths = -6; fifths <= 6; fifths++) {
        const key = { fifths, mode };
        items.push({
          label: keyName(key, this.lang),
          active: current.fifths === fifths && current.mode === mode,
          run: () => (this.editor.closeMenus(), pick(key)),
        });
      }
    }
    return items;
  }

  /** The Key ruler: a change's menu (pick another key, or remove it), or a new change at that bar. */
  keyChangeMenu(tick: number, x: number, y: number): void {
    const bar = barStart(this.song.meter, barAt(this.song.meter, tick));
    const existing = (this.song.keyChanges ?? []).find((c) => c.tick === bar);
    const items: MenuItem[] = [];
    if (existing) items.push({ label: this.t("keyChangeRemove"), run: () => (this.editor.closeMenus(), this.removeKeyChange(bar)) });
    if (bar === 0) items.push({ label: this.t("keyChangeFirstBar"), header: true });
    items.push(...this.keyItems(keyAt(this.song, bar), (key) => this.setKeyFrom(bar, key)));
    this.editor.openMenu(x, y, items);
  }

  /** Right click on the bar numbers: tempo and key changes there (H4). */
  barMenu(tick: number, x: number, y: number): void {
    const bar = barStart(this.song.meter, barAt(this.song.meter, tick));
    const close = (fn: () => void) => () => (this.editor.closeMenus(), fn());
    this.editor.openMenu(x, y, [
      ...this.tempoAddItems(this.beatAt(tick)),
      ...(bar > 0 ? [{ label: this.t("keyChangeHere"), run: close(() => this.keyChangeMenu(bar, x, y)) }] : []),
    ]);
  }

  meterMenu(x: number, y: number): void {
    const m = this.song.meter;
    this.editor.openMenu(x, y, [
      { label: this.t("meters"), header: true },
      ...METERS.map(([n, d]) => ({
        label: `${n}/${d}`,
        active: m.numerator === n && m.denominator === d,
        run: () => {
          this.editor.closeMenus();
          if (m.numerator === n && m.denominator === d) return;
          void this.run(this.h("hMeter", { meter: `${n}/${d}` }), [{ type: "setSongProperties", props: { meter: { numerator: n, denominator: d } } }]);
        },
      })),
    ]);
  }

  /** The top bar's key: the key in force where the playhead or the cursor is (H4). */
  keyMenu(x: number, y: number, at = 0): void {
    const inForce = [...(this.song.keyChanges ?? [])].reverse().find((c) => c.tick <= at);
    const from = inForce?.tick ?? 0;
    this.editor.openMenu(x, y, this.keyItems(keyAt(this.song, from), (key) => this.setKeyFrom(from, key)));
  }

  setTitle(title: string): void {
    const clean = title.trim();
    if (!clean || clean === this.song.title) return;
    void this.run(this.h("hTitle", { title: clean }), [{ type: "setSongProperties", props: { title: clean } }]);
  }

  // -------------------------------------------------------------------------
  // Sections

  /** A new section over whole bars; its name is typed right away. */
  async addSection(startTick: number, endTick: number): Promise<void> {
    const meter = this.song.meter;
    const startBar = barAt(meter, Math.min(startTick, endTick));
    const endBar = Math.max(startBar, barAt(meter, Math.max(startTick, endTick) - 1));
    const name = this.t("newSection");
    const reply = await this.run(this.h("hSectionAdd", { name, bars: barRange(meter, barStart(meter, startBar), barStart(meter, endBar + 1)) }), [
      { type: "addSection", spec: { name, startBar, endBar } },
    ]);
    if (reply.ok) this.type({ kind: "section", id: reply.results[0] as string });
  }

  /** The empty state's button: the loop, or eight bars from the cursor. */
  addSectionHere(): void {
    const ctx = this.song.context;
    const bar = barTicks(this.song.meter);
    if (ctx.loop) void this.addSection(ctx.loop.start, ctx.loop.end);
    else {
      const start = Math.floor(ctx.cursor / bar) * bar;
      void this.addSection(start, start + 8 * bar);
    }
  }

  renameSection(id: string, name: string): void {
    const s = this.song.sections[id];
    const clean = name.trim();
    if (!s || !clean || clean === s.name) return;
    void this.run(this.h("hSectionRename", { old: s.name, name: clean }), [{ type: "updateSection", id, changes: { name: clean } }]);
  }

  resizeSection(id: string, startBar: number, endBar: number): void {
    const s = this.song.sections[id];
    if (!s || (s.startBar === startBar && s.endBar === endBar) || endBar < startBar || startBar < 1) return;
    const meter = this.song.meter;
    void this.run(this.h("hSectionResize", { name: s.name, bars: barRange(meter, barStart(meter, startBar), barStart(meter, endBar + 1)) }), [
      { type: "updateSection", id, changes: { startBar, endBar } },
    ]);
  }

  removeSection(id: string): void {
    const s = this.song.sections[id];
    if (s) void this.run(this.h("hSectionRemove", { name: s.name }), [{ type: "removeSection", id }]);
  }

  sectionMenu(id: string, x: number, y: number): void {
    const s = this.song.sections[id];
    if (!s) return;
    const meter = this.song.meter;
    const close = (fn: () => void) => () => (this.editor.closeMenus(), fn());
    this.editor.openMenu(x, y, [
      { label: s.name, header: true },
      { label: this.t("sectionRename"), run: close(() => this.type({ kind: "section", id })) },
      { label: this.t("sectionLoop"), run: close(() => void this.replica.setContext({ loop: { start: barStart(meter, s.startBar), end: barStart(meter, s.endBar + 1) } })) },
      { separator: true },
      { label: this.t("sectionDelete"), run: close(() => this.removeSection(id)) },
    ]);
  }

  // -------------------------------------------------------------------------
  // Chords: typed in place, one per bar or per beat

  /** Tick of the beat under a tick (chords sit on beats). */
  beatAt(tick: number): number {
    const beat = beatTicks(this.song.meter);
    return Math.max(0, Math.floor(tick / beat) * beat);
  }

  setChord(tick: number, symbol: string): void {
    const clean = symbol.trim().slice(0, 16);
    const bar = barAt(this.song.meter, tick);
    const current = this.song.harmony[String(tick)];
    if (!clean) {
      if (current) void this.run(this.h("hChordRemove", { bar }), [{ type: "setChord", tick, symbol: null }]);
      return;
    }
    if (clean === current) return;
    void this.run(this.h("hChord", { chord: clean, bar }), [{ type: "setChord", tick, symbol: clean }]);
  }

  /** After typing a chord, the next bar is ready for the next one. */
  nextChordBar(tick: number): number {
    const bar = barTicks(this.song.meter);
    return (Math.floor(tick / bar) + 1) * bar;
  }

  chordMenu(tick: number, x: number, y: number): void {
    this.editor.openMenu(x, y, [{ label: this.t("chordRemove"), run: () => (this.editor.closeMenus(), this.setChord(tick, "")) }]);
  }

  /** The empty state's button: start typing at the bar of the cursor. */
  writeChordsHere(): void {
    const bar = barTicks(this.song.meter);
    this.type({ kind: "chord", tick: Math.floor(this.song.context.cursor / bar) * bar });
  }

  // -------------------------------------------------------------------------
  // Annotations: on the Notes ruler, in lanes (roll/annotation-lanes.ts)

  saveAnnotation(id: string | null, tick: number, text: string): void {
    const clean = text.trim();
    const bar = barAt(this.song.meter, tick);
    if (id === null) {
      if (!clean) return;
      const end = barStart(this.song.meter, bar + 1);
      void this.run(this.h("hAnnotate", { text: clean, bar }), [{ type: "addAnnotation", spec: { start: tick, end, trackIds: [], text: clean } }]);
      return;
    }
    const a = this.song.annotations[id];
    if (!a) return;
    if (!clean) void this.run(this.h("hAnnotationRemove", { text: a.text }), [{ type: "removeAnnotation", id }]);
    else if (clean !== a.text) void this.run(this.h("hAnnotationEdit", { text: clean }), [{ type: "updateAnnotation", id, changes: { text: clean } }]);
  }

  formMenu(tick: number, x: number, y: number): void {
    const bar = barStart(this.song.meter, barAt(this.song.meter, tick));
    const close = (fn: () => void) => () => (this.editor.closeMenus(), fn());
    this.editor.openMenu(x, y, [
      { label: this.t("addAnnotation"), run: close(() => this.type({ kind: "annotation", id: null, tick: bar })) },
      { label: "", separator: true },
      ...this.tempoAddItems(this.beatAt(tick)),
      ...(bar > 0 ? [{ label: this.t("keyChangeHere"), run: close(() => this.keyChangeMenu(bar, x, y)) }] : []),
    ]);
  }

  annotationMenu(id: string, x: number, y: number): void {
    const a = this.song.annotations[id];
    if (!a) return;
    const close = (fn: () => void) => () => (this.editor.closeMenus(), fn());
    this.editor.openMenu(x, y, [
      { label: this.t("annotationEdit"), run: close(() => this.type({ kind: "annotation", id, tick: a.start })) },
      { label: this.t("annotationDelete"), run: close(() => this.saveAnnotation(id, a.start, "")) },
    ]);
  }

  activeTrackId(): string | null {
    return activeTrack(this.song)?.id ?? null;
  }

  sections() {
    return orderedSections(this.song);
  }
}

function soundOf(choice: Extract<SoundChoice, { kind: "bank" }>): TrackSound {
  return { bank: choice.bank.id, program: choice.preset.program, bankMSB: choice.preset.bankMSB, name: choice.preset.name };
}
