/**
 * Messages between the window and the synth AudioWorklet.
 * Times: `time` is AudioContext time in seconds; omitted = apply at the start of the next block.
 */

/**
 * `ch` is the MIDI channel (what goes out to a DAW and what the window's synth plays on). `strip`
 * (A2, 03/11/2026) is the track's strip in the engine (shared/strips.ts); without it, the channel.
 * `key`: a frozen track's note, which its audio already has: it only goes to the engine for the
 * effects of other tracks that listen to it (docs/audio-engine.md, 21).
 */
export type SynthEvent =
  | { kind: "on"; ch: number; note: number; vel: number; strip?: number; key?: true }
  | { kind: "off"; ch: number; note: number; strip?: number; key?: true }
  /** Program change; `bank` (MSB) first if given: 0 is the default bank, others are added banks. */
  | { kind: "prog"; ch: number; prog: number; bank?: number; strip?: number }
  | { kind: "cc"; ch: number; cc: number; value: number; strip?: number; key?: true }
  | { kind: "panic" };

export type ToWorklet =
  | { t: "load"; soundfont: ArrayBuffer; predecode: boolean }
  | { t: "now"; ev: SynthEvent; id?: number }
  | { t: "sched"; events: Array<{ time: number; ev: SynthEvent }> }
  | { t: "effects"; enabled: boolean }
  /** Adds a sound bank next to the main one; its banks are shifted by `offset` (bank select MSB). */
  | { t: "bank"; id: string; soundfont: ArrayBuffer; offset: number };

export interface WorkletStats {
  /** Average share of the block budget used by the synth, 0..1+. */
  avgLoad: number;
  /** Worst block in the period, as share of the budget. */
  maxLoad: number;
  /** Worst block in the period, in ms. */
  maxBlockMs: number;
  /** Scheduled events that arrived after their time had passed. */
  lateEvents: number;
  /** Blocks measured in the period. */
  blocks: number;
  /** Which clock the worklet could use to measure itself. */
  clock: "performance" | "date";
}

export type FromWorklet =
  | { t: "ready"; parseMs: number; initMs: number; decodeMs: number; samples: number; presets: Array<{ program: number; bank: number; name: string }> }
  | { t: "error"; message: string }
  | { t: "bankReady"; id: string }
  | { t: "bankError"; id: string; message: string }
  | { t: "applied"; id: number; frame: number }
  | ({ t: "stats" } & WorkletStats);
