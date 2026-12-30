/**
 * Freezing tracks (core frozen.ts; docs/audio-engine.md, 21): what the window asks the main process
 * for and what it gets back. The engine renders every track in one pass, each to its own file.
 */
import type { ExportPlan } from "./export.js";

/** The tail after a track's last note: until it is silent, this long at most. */
export const FREEZE_TAIL_SECONDS = 30;

export interface FreezeTrack {
  id: string;
  /** Its strip in the engine. */
  strip: number;
}

export interface FreezeRequest {
  tracks: FreezeTrack[];
  /** Their effects go into the audio. */
  effects: boolean;
  /** What the engine plays: these tracks, and the notes their effects listen to. */
  plan: ExportPlan;
}

export interface FrozenFile {
  id: string;
  /** In the audio folder; null: the track never sounded. */
  file: string | null;
  seconds: number;
}

export type FreezeResult = { ok: true; files: FrozenFile[] } | { ok: false; error: string; cancelled?: boolean };
