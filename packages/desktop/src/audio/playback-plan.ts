/**
 * P1 (12/12/2026, docs/audio-engine.md, 11): the song for the engine's sequencer. The same events and
 * the same translation as export (export-plan.ts) and as the window's scheduler (schedule.ts,
 * router.ts), but in the song's own seconds from its start, so the engine places each one at its
 * sample on its own clock. Only what sounds in the engine goes in: tracks sent to another program
 * by MIDI, and the built-in sounds while the window's synth plays them, stay with the window.
 */
import { PPQ, type Song, barAt, barStart, barTicks, beatTicks, bpmAt, secondsAt, songEnd } from "@fourhands/core";
import type { SynthEvent } from "../shared/messages.js";
import { type EnginePlan, type EnginePlanEvent, type EnginePlanLane, type EnginePlanTransport, SOUNDS_SLOT } from "../shared/engine.js";
import { type AutomationResolvers, automationLanes, pointsBetween } from "../shared/automation.js";
import { type EngineSide, engineBytes, soundsBytes } from "./router.js";
import { clipEvents, clipsSoundingAt } from "../shared/clip-events.js";
import { type LoopRange, METRONOME_CHANNEL, type StripResolver, type TickEvent, clickEvents, curveStateEvents, noteEvents, transitionsSoundingAt } from "./schedule.js";

/** Where a strip sounds in the engine: through its plugin, in the built-in sounds, or not there. */
export type PlanSide = EngineSide;

export interface PlanRouting {
  stripOf: StripResolver;
  where: (strip: number) => PlanSide;
  metronomeStrip: number;
  /** F2.4: where each automation lane goes in the engine. Null: no automation. */
  automation: AutomationResolvers | null;
}

export interface PlanOptions {
  /** The loop in force (song ticks), or null. */
  loop: LoopRange | null;
  metronome: boolean;
  /** Song tick where this playback starts: the plugins' transport gets a point there. */
  from: number;
  /**
   * How far the transport and the metronome go (song ticks). The notes always go to the end; past
   * it only the clicks and the transport matter (recording past the last note).
   */
  horizon: number;
}

/**
 * Seconds, to the microsecond: a sample is 20 µs, and the same tick gives the same number in every
 * list (the loop's end in its events and in `loop.end`, so the engine compares them as equal).
 */
export const planSeconds = (song: Song, tick: number): number => Math.round(secondsAt(song, tick) * 1e6) / 1e6;
const sec = planSeconds;

/** An event's messages for the engine, at `t`; none when it does not sound in the engine. */
function planEvents(t: number, ev: SynthEvent, routing: PlanRouting): EnginePlanEvent[] {
  if (ev.kind === "panic") return [];
  const strip = ev.strip ?? ev.ch;
  const side = routing.where(strip);
  if (side === "plugin") {
    const data = engineBytes(ev);
    return data ? [{ t, slot: strip, data }] : [];
  }
  if (side === "sounds") return soundsBytes(ev).map((data) => ({ t, slot: SOUNDS_SLOT, data, ch: strip }));
  return [];
}

/** The plugins' transport at a song tick. */
function transportAt(song: Song, tick: number): EnginePlanTransport {
  const bar = barStart(song.meter, barAt(song.meter, tick));
  return { t: sec(song, tick), playing: true, ppq: tick / PPQ, bpm: bpmAt(song, tick), num: song.meter.numerator, den: song.meter.denominator, bar: bar / PPQ };
}

export function playbackPlan(song: Song, routing: PlanRouting, options: PlanOptions): EnginePlan {
  const loop = options.loop && options.loop.end > options.loop.start ? options.loop : null;
  const ticks: TickEvent[] = [];
  // A loop cuts the notes that cross its end, as the window always did; the notes after it ring
  // whole (a playback that starts past the loop plays them).
  if (loop) {
    ticks.push(...noteEvents(song, 0, loop.end, loop.end, routing.stripOf));
    ticks.push(...noteEvents(song, loop.end, Infinity, Infinity, routing.stripOf));
  } else ticks.push(...noteEvents(song, 0, Infinity, Infinity, routing.stripOf));
  if (options.metronome) ticks.push(...clickEvents(song, 0, options.horizon, routing.metronomeStrip));
  // In time order; at the same tick a note-off first (a note again on the same key must not be cut).
  const offFirst = (e: TickEvent) => (e.ev.kind === "off" ? 0 : 1);
  ticks.sort((a, b) => a.tick - b.tick || offFirst(a) - offFirst(b));
  const events: EnginePlanEvent[] = [];
  for (const e of ticks) events.push(...planEvents(sec(song, e.tick), e.ev, routing));
  // A1: audio clips start and end where they are, cut by the loop as notes are.
  const clipStrip = clipStripOf(song, routing);
  const clips = loop ? [...clipEvents(song, clipStrip, 0, loop.end, loop.end), ...clipEvents(song, clipStrip, loop.end, Infinity)] : clipEvents(song, clipStrip, 0, Infinity);
  if (clips.length) {
    for (const c of clips) events.push({ t: sec(song, c.tick), slot: c.strip, data: c.data });
    // In time order, an end before a start at the same moment (as with notes); stable within each.
    const rank = (e: EnginePlanEvent) => (e.data[0]! >> 4 === 0x8 ? 0 : 1);
    events.sort((a, b) => a.t - b.t || rank(a) - rank(b));
  }

  const wrap: EnginePlanEvent[] = [];
  if (loop) for (const ev of curveStateEvents(song, loop.start, routing.stripOf)) wrap.push(...planEvents(sec(song, loop.start), ev, routing));
  // FX2: and the transitions, each from its middle.
  if (loop) for (const e of transitionsSoundingAt(song, loop.start, loop.end, routing.stripOf).starts) wrap.push(...planEvents(sec(song, loop.start), e.ev, routing));
  // A1: the clips that sound where the loop starts again start there, at the right point of their file.
  if (loop) for (const c of clipsSoundingAt(song, clipStrip, loop.start).starts) wrap.push({ t: sec(song, loop.start), slot: c.strip, data: c.data });

  // The plugins' transport: every quarter note, plus where this playback starts and where the loop
  // starts again (so a plugin hears the jump at once, not at the next beat).
  const transportTicks = new Set<number>([Math.max(0, options.from)]);
  if (loop) transportTicks.add(loop.start);
  for (let tick = 0; tick < options.horizon; tick += PPQ) transportTicks.add(tick);
  const transport = [...transportTicks].sort((a, b) => a - b).map((tick) => transportAt(song, tick));

  const lanes: EnginePlanLane[] = routing.automation
    ? automationLanes(song, routing.automation).map((lane) => ({
        target: lane.target,
        db: lane.db,
        points: pointsBetween(lane, 0, options.horizon).map((p) => ({ t: sec(song, p.tick), value: p.value })),
      }))
    : [];

  return {
    events,
    wrap,
    transport,
    lanes,
    // A bar after the last note, as the window stops (with the metronome it goes on: the horizon).
    end: sec(song, options.metronome ? options.horizon : Math.min(options.horizon, songEnd(song) + barTicks(song.meter))),
    ...(loop ? { loop: { start: sec(song, loop.start), end: sec(song, loop.end) } } : {}),
  };
}

/**
 * What a playback needs before the song: the curves as they stand at `from`, and the count-in's
 * clicks (`countIn` ticks at the tempo where it starts), downbeat high, as the window always did.
 */
export function playbackStart(song: Song, routing: PlanRouting, from: number, countIn: number): EnginePlanEvent[] {
  const out: EnginePlanEvent[] = [];
  const start = sec(song, from);
  const spt = 60 / (PPQ * bpmAt(song, from));
  if (countIn > 0) {
    const beat = beatTicks(song.meter);
    const bar = barTicks(song.meter);
    const strip = routing.metronomeStrip;
    for (let l = -countIn; l < 0; l += beat) {
      const down = (l + countIn) % bar === 0;
      const note = down ? 84 : 77;
      const at = (linear: number) => Math.round((start + linear * spt) * 1e6) / 1e6;
      out.push(...planEvents(at(l), { kind: "on", ch: METRONOME_CHANNEL, note, vel: down ? 110 : 80, strip }, routing));
      out.push(...planEvents(at(l + beat / 8), { kind: "off", ch: METRONOME_CHANNEL, note, strip }, routing));
    }
  }
  for (const ev of curveStateEvents(song, from, routing.stripOf)) out.push(...planEvents(start, ev, routing));
  // FX2: the transitions already sounding there, each from its middle.
  for (const e of transitionsSoundingAt(song, from, Infinity, routing.stripOf).starts) out.push(...planEvents(start, e.ev, routing));
  // A1: the clips already sounding where it starts start there, at the right point of their file.
  for (const c of clipsSoundingAt(song, clipStripOf(song, routing), from).starts) out.push({ t: start, slot: c.strip, data: c.data });
  return out;
}

/** An audio track's strip, when the engine plays it (its clip player is in the strip's slot). */
function clipStripOf(song: Song, routing: PlanRouting): (trackId: string) => number | null {
  return (id) => {
    const t = song.tracks[id];
    if (!t) return null;
    const strip = routing.stripOf(t);
    return routing.where(strip) === "plugin" ? strip : null;
  };
}
