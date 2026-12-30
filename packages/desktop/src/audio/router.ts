/**
 * MIDI out (H4, 20/10/2026): tracks set to sound in another program (Studio One, through a
 * virtual port such as loopMIDI) send their events out on their own channel instead of playing
 * the built-in sound. The player keeps scheduling as always; this sits between it and the synth
 * and splits by track (A2: by the track's strip, `ev.strip`, or its channel without one). Program changes never go out (they would change the preset loaded in the
 * other program); notes, pedal, expression, modulation, volume, pan and reverb send do.
 */
import { type EngineAutomationLane, type EngineMidiEvent, type EnginePlan, type EnginePlay, type EngineTransportPoint, SOUNDS_SLOT } from "../shared/engine.js";
import type { SynthEvent } from "../shared/messages.js";

/** What the player plays through: the synth itself, or this router around it. */
/** A transport point at an audio time (the player's clock), before the router turns it into a delay. */
export type TransportAt = Omit<EngineTransportPoint, "delay"> & { time: number };

/** An automation lane's points at audio times (F2.4), before the router turns them into delays. */
export type AutomationAt = Omit<EngineAutomationLane, "points"> & { points?: Array<{ time: number; value: number }> };

export interface SoundOut {
  readonly ctx: { readonly currentTime: number };
  now(ev: SynthEvent, inputTime?: number, source?: "keyboard" | "midi"): void;
  sched(events: Array<{ time: number; ev: SynthEvent }>): void;
  panic(): void;
  /** Where the song is, for the engine's plugins (F2.2, 04/11/2026). Optional: only the engine needs it. */
  transport?(points: TransportAt[]): void;
  /** The mix automation (F2.4); only the engine needs it. */
  automation?(lanes: AutomationAt[]): void;
  /** P1: the engine's sequencer, when the engine can play the song on its own clock (else null). */
  sequencer?(): EngineSequencer | null;
}

/** Where a strip sounds in the engine: through its plugin, in the built-in sounds, or not there. */
export type EngineSide = "plugin" | "sounds" | null;

/**
 * P1 (12/12/2026, docs/audio-engine.md, 11): the engine plays the song on its own clock. While it
 * does, the router leaves out of the window's batches everything the engine plays by itself (its
 * notes, transport and automation); the rest (another program by MIDI, the window's synth) goes on
 * as before.
 */
export interface EngineSequencer {
  where(strip: number): EngineSide;
  play(message: EnginePlay): void;
  update(plan: EnginePlan): void;
  /** Stops it and silences the engine (the next panic leaves the engine alone: it is done). */
  stop(): void;
  /**
   * Seconds the engine starts after the window for both to be heard together: the window's synth
   * leaves the speakers `delayMs` late, the engine `latency` late.
   */
  shift(): number;
  /** Seconds from the engine's position to its speakers. */
  latency(): number;
  /**
   * How many times an audio track's slot has been given its files: after each one its clips are
   * silent until the next plan (engine/src/Sequencer.h, clipsChanged), so the player sends one.
   */
  clips?(): number;
}

/** A MIDI output port (Web MIDI's MIDIOutput has this shape). */
export interface MidiPort {
  send(data: number[], timestamp?: number): void;
}

/**
 * Is this MIDI input the other end of our own output? A virtual port (loopMIDI) has the same name
 * on both sides: listening to it would play back everything we send, send it again, and so on
 * (loopMIDI then mutes the port). Windows may add a number to a repeated name ("Four Hands 2").
 */
export function isOwnLoopback(inputName: string | null | undefined, outName: string | null): boolean {
  if (!inputName || !outName) return false;
  const norm = (s: string) => s.trim().toLowerCase().replace(/\s+\d+$/, "");
  return norm(inputName) === norm(outName);
}

/** The bytes of an event, or null when it does not go out (program changes, panic). */
export function midiBytes(ev: SynthEvent): number[] | null {
  switch (ev.kind) {
    case "on":
      return [0x90 | ev.ch, ev.note & 0x7f, Math.max(1, Math.min(127, ev.vel))];
    case "off":
      return [0x80 | ev.ch, ev.note & 0x7f, 0];
    case "cc":
      return [0xb0 | ev.ch, ev.cc & 0x7f, Math.max(0, Math.min(127, ev.value))];
    default:
      return null;
  }
}

/** Silence on a channel of the other program: sustain up, all notes off, all sound off. */
export function silenceBytes(ch: number): number[][] {
  return [
    [0xb0 | ch, 64, 0],
    [0xb0 | ch, 123, 0],
    [0xb0 | ch, 120, 0],
  ];
}

/**
 * The native engine (phase 2, test S2): a track that sounds through a plugin plays in the slot of
 * its strip (A2; before, of its channel). The plugin always hears MIDI channel 1 (a Kontakt instrument listens there, or on
 * all of them).
 */
export interface EnginePort {
  midi(events: EngineMidiEvent[]): void;
  /** The transport for the plugins; an engine without it ignores it. */
  transport?(points: EngineTransportPoint[]): void;
  /** F2.4: the mix automation's points (docs/audio-engine.md, 10.4). */
  automation?(lanes: EngineAutomationLane[]): void;
  panic(): void;
  /** Seconds from the engine receiving a note to its speakers. */
  latency(): number;
  /** P1: the engine's sequencer (only when its hello says it has one). */
  play?(message: EnginePlay): void;
  planUpdate?(plan: EnginePlan): void;
  playStop?(): void;
  /** How many times an audio track's slot has been given its files (EngineSequencer.clips). */
  clips?(): number;
}

/** Volume, pan and reverb send: the engine's strip does them for a plugin (F2.2, 03/11/2026). */
const STRIP_CCS = new Set([7, 10, 91]);

/** An event for a plugin slot: the same bytes on channel 1 (volume, pan and reverb stay in its strip). */
export function engineBytes(ev: SynthEvent): number[] | null {
  if (ev.kind === "cc" && STRIP_CCS.has(ev.cc)) return null;
  const bytes = midiBytes(ev);
  // A frozen track's notes go on channel 16, which its clip player leaves alone (ClipPlayer::forClips).
  if (bytes) bytes[0] = (bytes[0]! & 0xf0) | ("key" in ev && ev.key ? 15 : 0);
  return bytes;
}

/**
 * F2.1: the bytes of an event for the engine's built-in sounds, on the track's own channel.
 * Unlike the other outputs, program changes go too (with the bank select first, as the worklet
 * does with an added bank's offset): they choose the sound.
 */
export function soundsBytes(ev: SynthEvent): number[][] {
  if (ev.kind === "prog") return ev.bank === undefined ? [[0xc0 | ev.ch, ev.prog & 0x7f]] : [[0xb0 | ev.ch, 0, ev.bank & 0x7f], [0xc0 | ev.ch, ev.prog & 0x7f]];
  const bytes = midiBytes(ev);
  // F2.2 part D: in the engine the track's fader is its strip (the synth stays at full volume, so
  // a send before the fader still gets the sound) and its reverb is a send to the «Reverb» bus.
  if (bytes && ev.kind === "cc" && ev.cc === 7) bytes[2] = 127;
  if (bytes && ev.kind === "cc" && ev.cc === 91) bytes[2] = 0;
  return bytes ? [bytes] : [];
}

/** The strip an event belongs to (A2): its own, or its channel's (the metronome, tests). */
const stripOf = (ev: Exclude<SynthEvent, { kind: "panic" }>): number => ev.strip ?? ev.ch;

export interface RouterOptions {
  /** The built-in synth. */
  inner: SoundOut;
  /** Strips of the tracks that sound outside, read at every call (the song can change). */
  external: () => ReadonlySet<number>;
  /** Their MIDI channels, for the panic (by default, `external`). */
  externalChannels?: () => Iterable<number>;
  /** The chosen port, or null (then external tracks are silent: nothing doubles). */
  port: () => MidiPort | null;
  /** Milliseconds, the clock MIDI timestamps use (performance.now in the window). */
  perfNow?: () => number;
  /**
   * Added to every scheduled event, in ms: the built-in sound leaves the speakers this late, so the
   * other program plays at the same moment.
   */
  delayMs?: () => number;
  /** Strips of the tracks that sound through a plugin of the engine. */
  plugin?: () => ReadonlySet<number>;
  /** Those whose slot plays audio clips and not an instrument (audio and frozen tracks). */
  clips?: () => ReadonlySet<number>;
  engine?: () => EnginePort | null;
  /**
   * F2.1: the engine, when it plays the built-in sounds (its bank is loaded); null while it is not
   * ready, and then the window's synth plays them as before.
   */
  builtin?: () => EnginePort | null;
}

type Side = "inner" | "port" | "engine" | "builtin";

export class SoundRouter implements SoundOut {
  /** P1: the engine's sequencer plays the song now: the window leaves the engine's part out. */
  private planned = false;
  /** Its stop already silenced the engine: the panic that follows leaves it alone. */
  private engineSilenced = false;

  constructor(private readonly options: RouterOptions) {}

  /** Where a strip sounds in the engine, decided as `side` decides each event. */
  private engineSide(strip: number): EngineSide {
    if (this.options.plugin?.().has(strip)) return "plugin";
    if (this.options.external().has(strip)) return null;
    return this.options.builtin?.() ? "sounds" : null;
  }

  sequencer(): EngineSequencer | null {
    const engine = this.options.engine?.() ?? this.options.builtin?.() ?? null;
    if (!engine?.play || !engine.planUpdate || !engine.playStop) return null;
    return {
      where: (strip) => this.engineSide(strip),
      play: (message) => {
        this.planned = true;
        this.engineSilenced = false;
        engine.play!(message);
      },
      update: (plan) => {
        if (this.planned) engine.planUpdate!(plan);
      },
      stop: () => {
        if (!this.planned) return;
        this.planned = false;
        this.engineSilenced = true;
        engine.playStop!();
      },
      shift: () => (this.options.delayMs?.() ?? 0) / 1000 - engine.latency(),
      latency: () => engine.latency(),
      clips: () => engine.clips?.() ?? 0,
    };
  }

  get ctx(): { readonly currentTime: number } {
    return this.options.inner.ctx;
  }

  private side(ev: SynthEvent): Side {
    if (ev.kind === "panic") return "inner";
    const strip = stripOf(ev);
    if (this.options.plugin?.().has(strip)) return "engine";
    if (this.options.external().has(strip)) return "port";
    return this.options.builtin?.() ? "builtin" : "inner";
  }

  now(ev: SynthEvent, inputTime?: number, source?: "keyboard" | "midi"): void {
    // What is played by hand has nothing to play it in an audio or frozen track: there, a note-on starts a clip.
    if (ev.kind !== "panic" && this.options.clips?.().has(stripOf(ev))) return;
    const side = this.side(ev);
    if (side === "inner") {
      this.options.inner.now(ev, inputTime, source);
      return;
    }
    if (side === "engine") {
      const data = engineBytes(ev);
      if (data && ev.kind !== "panic") this.options.engine?.()?.midi([{ slot: stripOf(ev), delay: 0, data }]);
      return;
    }
    if (side === "builtin" && ev.kind !== "panic") {
      const ch = stripOf(ev);
      const events = soundsBytes(ev).map((data) => ({ slot: SOUNDS_SLOT, delay: 0, data, ch }));
      if (events.length) this.options.builtin?.()?.midi(events);
      return;
    }
    const bytes = midiBytes(ev);
    if (bytes) this.options.port()?.send(bytes);
  }

  sched(events: Array<{ time: number; ev: SynthEvent }>): void {
    const inside: Array<{ time: number; ev: SynthEvent }> = [];
    const toEngine: EngineMidiEvent[] = [];
    const port = this.options.port();
    const engine = this.options.engine?.() ?? this.options.builtin?.() ?? null;
    const perfNow = (this.options.perfNow ?? (() => performance.now()))();
    const nowSec = this.ctx.currentTime;
    const delay = this.options.delayMs?.() ?? 0;
    // The plugin leaves the speakers at the same moment as the built-in sound: its own delay off.
    const engineShift = delay / 1000 - (engine?.latency() ?? 0);
    for (const e of events) {
      const side = this.side(e.ev);
      // The engine's sequencer has these already, at their samples.
      if (this.planned && (side === "engine" || side === "builtin")) continue;
      if (side === "inner") {
        inside.push(e);
        continue;
      }
      if (side === "engine") {
        const data = engineBytes(e.ev);
        if (data && engine && e.ev.kind !== "panic") toEngine.push({ slot: stripOf(e.ev), delay: Math.max(0, e.time - nowSec + engineShift), data });
        continue;
      }
      if (side === "builtin" && e.ev.kind !== "panic") {
        // Same moment as the plugin tracks: both leave the engine with its own delay.
        const ch = stripOf(e.ev);
        for (const data of soundsBytes(e.ev)) toEngine.push({ slot: SOUNDS_SLOT, delay: Math.max(0, e.time - nowSec + engineShift), data, ch });
        continue;
      }
      const bytes = midiBytes(e.ev);
      if (bytes && port) port.send(bytes, Math.max(perfNow, perfNow + (e.time - nowSec) * 1000 + delay));
    }
    if (inside.length) this.options.inner.sched(inside);
    if (toEngine.length) engine?.midi(toEngine);
  }

  /**
   * The transport goes to the engine with the same shift as the notes, so a plugin hears «playing at
   * beat 9» exactly when the notes of beat 9 reach it.
   */
  transport(points: TransportAt[]): void {
    if (this.planned) return;
    const engine = this.options.engine?.() ?? this.options.builtin?.() ?? null;
    if (!engine?.transport || points.length === 0) return;
    const nowSec = this.ctx.currentTime;
    const shift = (this.options.delayMs?.() ?? 0) / 1000 - engine.latency();
    engine.transport(points.map(({ time, ...p }) => ({ ...p, delay: Math.max(0, time - nowSec + shift) })));
  }

  /** The automation goes like the transport: with the notes' shift, so a fade starts with its bar. */
  automation(lanes: AutomationAt[]): void {
    if (this.planned) return;
    const engine = this.options.engine?.() ?? this.options.builtin?.() ?? null;
    if (!engine?.automation || lanes.length === 0) return;
    const nowSec = this.ctx.currentTime;
    const shift = (this.options.delayMs?.() ?? 0) / 1000 - engine.latency();
    engine.automation(
      lanes.map(({ points, ...lane }) => (points ? { ...lane, points: points.map(({ time, value }) => ({ delay: Math.max(0, time - nowSec + shift), value })) } : lane)),
    );
  }

  panic(): void {
    this.options.inner.panic();
    // Sixteen "all notes off" to every Kontakt twice cost a block several times its budget (09/11/2026).
    if (!this.engineSilenced) this.options.engine?.()?.panic();
    this.engineSilenced = false;
    const port = this.options.port();
    if (!port) return;
    for (const ch of (this.options.externalChannels ?? this.options.external)()) for (const bytes of silenceBytes(ch)) port.send(bytes);
  }

  /** F2.1: the window's synth only, when the engine takes over the built-in sounds. */
  innerPanic(): void {
    this.options.inner.panic();
  }

  /** A track changed sides while something sounded: stop it everywhere (`strip`: its strip, A2). */
  silence(ch: number, strip = ch): void {
    for (const bytes of silenceBytes(ch)) this.options.port()?.send(bytes);
    this.options.engine?.()?.midi(silenceBytes(0).map((data) => ({ slot: strip, delay: 0, data })));
    this.options.builtin?.()?.midi(silenceBytes(ch).map((data) => ({ slot: SOUNDS_SLOT, delay: 0, data, ch: strip })));
    this.options.inner.now({ kind: "cc", ch, cc: 64, value: 0 });
    this.options.inner.now({ kind: "cc", ch, cc: 123, value: 0 });
  }
}
