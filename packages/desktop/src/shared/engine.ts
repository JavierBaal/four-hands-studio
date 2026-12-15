/**
 * The native engine as the window sees it (phase 2, test S2; docs/audio-engine.md, 3). The
 * main process starts the engine and talks to it; the window asks for plugins, loads them into
 * slots (one per track, its strip: shared/strips.ts) and sends MIDI ahead of time.
 */

export interface EngineStatus {
  /**
   * "off": not started (it starts when a track needs it). "missing": the engine is not on this
   * computer (not compiled yet). "failed": it did not start or stopped by itself.
   */
  state: "off" | "starting" | "ready" | "missing" | "failed";
  /** "Windows Audio · Altavoces · 48000 Hz · 480 samples", once ready. */
  device?: string | undefined;
  /** Seconds from the engine receiving a note to the speakers (its buffer and the device's). */
  latency?: number | undefined;
  /** Why it is "failed", or a device problem while "ready", in English for the log. */
  error?: string | undefined;
  /** Goes up every time the engine (re)starts: plugins must be loaded again. */
  generation: number;
  /**
   * P1 (12/12/2026, docs/audio-engine.md, 11): the engine plays the song on its own clock (its hello
   * says so). An older engine gets the notes from the window, as before.
   */
  sequencer?: boolean | undefined;
  /**
   * P2 (14/12/2026, docs/audio-engine.md, 13): the engine can work the song ahead of the device
   * (Ajustes › Sonido › Protección contra cortes), and how far ahead it does now (0: off). The
   * latency above already counts it.
   */
  protection?: boolean | undefined;
  protectionMs?: number | undefined;
  /**
   * P4 (15/12/2026, docs/audio-engine.md, 14): how late the plugins make the sound (seconds): the
   * slowest track's instrument and effects, the buses and the master's chain. `latency` counts it.
   */
  pluginLatency?: number | undefined;
  /** P3: the machine's physical cores, and how many threads the engine shares the tracks between. */
  cores?: number | undefined;
  audioThreads?: number | undefined;
}

/** P2: the protection's levels (Ajustes › Sonido), in ms ahead. */
export const PROTECTION_LEVELS = { off: 0, low: 25, medium: 60, high: 120 } as const;
export type ProtectionLevel = keyof typeof PROTECTION_LEVELS;
/** Fran approved the sketch with «Media» as the default (14/12/2026). */
export const DEFAULT_PROTECTION: ProtectionLevel = "medium";
export const protectionLevel = (value: unknown): ProtectionLevel =>
  typeof value === "string" && value in PROTECTION_LEVELS ? (value as ProtectionLevel) : DEFAULT_PROTECTION;

export const ENGINE_OFF: EngineStatus = { state: "off", generation: 0 };

/**
 * F2.1 (01/11/2026): the engine's slot for the built-in sounds, after the plugin slots (one
 * per strip, A2: 512). Its synth has a channel per strip, given with each event (`ch`).
 */
export const SOUNDS_SLOT = 512;

/** What the engine says when a sound bank is ready in it (or could not load). */
export interface EngineSoundsResult {
  ok: boolean;
  error?: string | undefined;
  presets?: number | undefined;
  ms?: number | undefined;
}

/** A plugin the engine found on this computer. */
export interface EnginePlugin {
  id: string;
  name: string;
  vendor: string;
  category: string;
  format: string;
  instrument: boolean;
}

/**
 * One MIDI event for a slot, `delay` seconds after the engine receives it. A plugin's slot is its
 * track's strip; for the built-in sounds, `ch` is the strip (A2) and the bytes keep the MIDI channel
 * (10: drums).
 */
export interface EngineMidiEvent {
  slot: number;
  delay: number;
  data: number[];
  ch?: number;
}

/**
 * P1 (docs/audio-engine.md, 11): the song for the engine's sequencer, in its own seconds from its
 * start (not from now): an event at `t`, the plugins' transport at `t`, a lane's points at `t`.
 */
export interface EnginePlanEvent {
  t: number;
  slot: number;
  data: number[];
  /** The built-in sounds' strip (SOUNDS_SLOT only). */
  ch?: number;
}

export type EnginePlanTransport = Omit<EngineTransportPoint, "delay"> & { t: number };

export interface EnginePlanLane {
  target: EngineAutomationTarget;
  db?: boolean;
  points: Array<{ t: number; value: number }>;
}

export interface EnginePlan {
  /** In time order; at the same time, a note-off before a note-on. */
  events: EnginePlanEvent[];
  /** Sent at every start of the loop: the curves as they stand there. */
  wrap: EnginePlanEvent[];
  transport: EnginePlanTransport[];
  lanes: EnginePlanLane[];
  /** Where the song ends, in seconds (without a loop the cursor stops a little after). */
  end: number;
  loop?: { start: number; end: number };
}

/** `play`: the plan, plus where and when it starts. */
export interface EnginePlay extends EnginePlan {
  /** Seconds of the song to start at. */
  from: number;
  /** Seconds after the engine's now when `from` sounds (a count-in included). */
  startDelay: number;
  /** Comes back with every playhead, so an old one is never taken for this playback. */
  id: number;
  /** Placed once, relative to `from`: the curves as they stand there, a count-in before it. */
  start: EnginePlanEvent[];
}

/** Where the engine's song is, about 30 times a second while it plays (docs/audio-engine.md, 11). */
export interface EnginePlayhead {
  id: number;
  /** Seconds of the song at the engine's position (what it is rendering, not yet heard). */
  t: number;
  /** Without a loop, past the end. */
  ended: boolean;
  /** Seconds the engine's output has been silent (under −70 dBFS): the song has rung out (14/12/2026). */
  quiet?: number;
  /** The system clock (ms since 1970) when `t` was true. */
  epoch: number;
}

/**
 * F2.2 (04/11/2026): where the song is, for the plugins (their transport: Ozone's assistant
 * listens only while playing; synced delays and arpeggiators follow the tempo). Sent with the notes,
 * `delay` seconds ahead, so each point lands on its sample; between points the engine moves on at
 * `bpm`.
 */
export interface EngineTransportPoint {
  delay: number;
  playing: boolean;
  /** Quarter notes from the start of the song. */
  ppq: number;
  bpm: number;
  num: number;
  den: number;
  /** Where the bar that holds `ppq` starts, in quarter notes. */
  bar: number;
}

/**
 * F2.4 (docs/audio-engine.md, 10.4): what an automation lane moves, as the engine names it. `strip`
 * for a track's fader, balance or send; `bus` for a bus's; `to` the bus a send goes to; for a
 * parameter, the insert's `id` (an own effect's parameter by `name`, a plugin's by `index`) or, for
 * an instrument plugin, its `slot` and `index`.
 */
export type EngineAutomationTarget =
  | { kind: "gain" | "pan"; strip: number }
  | { kind: "send"; strip: number; to: number }
  | { kind: "busGain" | "busPan"; bus: number }
  | { kind: "busSend"; bus: number; to: number }
  | { kind: "master" }
  | { kind: "param"; id: string; name: string }
  | { kind: "param"; id: string; index: number }
  | { kind: "param"; slot: number; index: number };

/** Points of a lane, `delay` seconds ahead like the notes; `reset` drops the ones still queued, `clear` ends the lane. */
export interface EngineAutomationLane {
  target: EngineAutomationTarget;
  db?: boolean;
  reset?: boolean;
  clear?: boolean;
  points?: Array<{ delay: number; value: number }>;
}

/** What a load gives back: the plugin's name, or why it could not load. */
export type EngineLoadResult = { ok: true; name: string } | { ok: false; error: string };

/** While the engine looks for plugins: the file it is on and how far it is (0 to 1). */
export interface EngineScanProgress {
  file: string;
  progress: number;
}

/** The answer to "which plugins are there": the list, when it was last looked for, or why not. */
export interface EnginePluginList {
  plugins: EnginePlugin[];
  /** Last full scan, ms since the epoch, or null if never. */
  scannedAt?: number | null;
  error?: string;
}

/** Where the engine looks for plugins (Ajustes › Plugins). */
export interface PluginFolders {
  /** The system's VST3 folders: always searched. */
  system: string[];
  /** Added by the user; they can be removed. */
  user: string[];
}
