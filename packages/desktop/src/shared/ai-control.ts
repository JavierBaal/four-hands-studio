/**
 * What the user's AI asks the app to do outside the song (docs/architecture.md, 6.4): the desk
 * (main/ai/desk.ts) speaks to `AppControl`, the main process does files and references, and the
 * rest is asked of the window (renderer/ai-control.ts), which does it as the user's hands would.
 */
import type { FreezeSpec } from "@fourhands/core";
import type { OutputMode, OutputsInfo, PluginFolders, ProtectionLevel } from "./engine.js";
import type { AddedAudio, AiApply, AiTone, FileState, Folders, SkillCardInfo, SkillImportResult } from "./protocol.js";
import type { Listening, Sample, SamplesChange, Tuning } from "./samples.js";
import type { ReferencesWindowState } from "./references.js";

/** The settings' changes; only what is there changes. */
export interface SettingsChange {
  output?: { mode?: OutputMode; device?: string; rate?: number; buffer?: number };
  protection?: ProtectionLevel;
  /** null: none. */
  midiPort?: string | null;
  removePluginFolder?: string;
  scanPlugins?: boolean;
  favorite?: string[];
  unfavorite?: string[];
  hide?: string[];
  unhide?: string[];
  category?: { sound: string; category: string };
  skillsOn?: string[];
  skillsOff?: string[];
  opinions?: AiTone;
  writes?: AiApply;
  userName?: string;
}

/** The settings as they are, and what they can be. */
export interface SettingsNow {
  output: OutputsInfo | null;
  protection: ProtectionLevel;
  midiPort: string | null;
  midiPorts: string[];
  pluginFolders: PluginFolders;
  plugins: { instruments: number; effects: number; scannedAt: number | null; error?: string } | null;
  favorites: string[];
  hidden: string[];
  categories: Record<string, string>;
  skills: SkillCardInfo[];
  opinions: AiTone;
  writes: AiApply;
  userName: string;
  folders: Folders;
}

export interface PlaybackAsk {
  action?: "play" | "stop" | "record";
  /** Where to play from; the cursor when absent. */
  from?: number;
  metronome?: boolean;
  keyboard?: boolean;
  listen?: "with" | "without";
}
export interface PlaybackNow {
  playing: boolean;
  recording: boolean;
  metronome: boolean;
  keyboard: boolean;
  listen: "with" | "without";
  /** Why it did not do something it was asked. */
  problem?: string;
}

export interface ViewAsk {
  parts?: string[];
  /** Ticks that fill the piano roll. */
  show?: { start: number; end: number };
  /** Ticks that fill the arrangement; null for the whole song. */
  arrangement?: { start: number; end: number } | null;
  rows?: "taller" | "shorter";
  main?: "piano_roll" | "sampler" | "console";
  console?: "wide" | "narrow" | "full" | "normal";
  side?: "track" | "sounds" | "ai" | "closed";
  tool?: "arrow" | "pencil" | "eraser" | "zoom" | "scissors";
  grid?: string;
  lane?: "velocity" | "pedal" | "expression" | "modulation";
  automationLanes?: string[];
  authorship?: boolean;
  scale?: boolean;
  keyboardGuide?: boolean;
  noteNames?: "solfege" | "letters";
  open?: OpenAsk;
  resetLayout?: boolean;
}
export type OpenAsk =
  | { what: "instrument" | "effect"; id: string }
  | { what: "settings"; section: string }
  | { what: "folder"; folder: string }
  | { what: "tool"; tool: string }
  | { what: "export" | "freeze" | "samples" | "nothing" };

/** Hearing a sample in the browser, on their screen; what is absent stays as the user has it. */
export type SampleAsk = { stop: true } | ({ id: string; tuning: Tuning } & Partial<Listening>);

/** What the main process asks the window, and the type of each answer. */
export interface WindowAsks {
  freeze: { ask: { ids: string[]; effects: boolean }; answer: { frozen: FreezeSpec[]; silent: string[] } };
  cancelFreeze: { ask: Record<string, never>; answer: { was: boolean } };
  playback: { ask: PlaybackAsk; answer: PlaybackNow };
  view: { ask: ViewAsk; answer: { problem?: string } };
  settings: { ask: Record<string, never>; answer: SettingsNow };
  /** What each change did, a line each. */
  change: { ask: SettingsChange; answer: { done: string[]; problems: string[] } };
  sample: { ask: SampleAsk; answer: { how: Listening; problem?: string } };
  /** The app's folders or lists changed from outside the window: it reads them again. */
  refresh: { ask: Record<string, never>; answer: Record<string, never> };
}
export type WindowAskKind = keyof WindowAsks;
export type WindowAnswer<K extends WindowAskKind> = { ok: true; value: WindowAsks[K]["answer"] } | { ok: false; error: string };
export type AskWindow = <K extends WindowAskKind>(kind: K, ask: WindowAsks[K]["ask"]) => Promise<WindowAnswer<K>>;

export type ReferenceAsk = { kind: "add"; path: string } | { kind: "choose" | "removeFromSong"; id: string } | { kind: "inSong" | "default"; id: string; on: boolean } | { kind: "listen" | "matched"; on: boolean };

/** What the app lets the desk do outside the song. */
export interface AppControl {
  window: AskWindow;
  /** Adds audio files to the audio folder, in order. */
  addAudio(paths: string[]): Promise<AddedAudio[]>;
  /** A file's bytes (a MIDI file to bring in). */
  read(path: string): Promise<Uint8Array>;
  /** True for a file (`folder` false) or a folder that exists. */
  exists(path: string, folder?: boolean): boolean;
  /** Copies sound banks to the user's folder; the names copied. */
  addBanks(paths: string[]): Promise<string[]>;
  addSkills(paths: string[]): SkillImportResult;
  addPluginFolder(dir: string): void;
  samples: {
    /** Every sample, with the folders read (the first time it waits for it). */
    all(): Promise<SamplesChange>;
    know(id: string): Promise<Sample | null>;
    addFolder(dir: string): void;
    removeFolder(dir: string): void;
    rescan(): void;
    setStars(ids: string[]): void;
  };
  references(): ReferencesWindowState;
  /** `by`: who the song's history says did it. */
  reference(ask: ReferenceAsk, client: string): Promise<{ ok: boolean; error?: string; id?: string }>;
  songs: {
    folder: string;
    list(): string[];
    state(): FileState;
    create(): Promise<void>;
    open(path: string): Promise<void>;
    demo(): Promise<void>;
    save(): Promise<void>;
    saveAs(path: string): Promise<void>;
    exportMidi(path: string): Promise<void>;
    reveal(): void;
  };
}
