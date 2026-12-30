/**
 * Transport and live input (docs/architecture.md, 7): plays the replica through the synth worklet with
 * a 200 ms lookahead, loops, clicks the metronome, counts in before recording, and sends what the
 * user plays (computer keyboard or MIDI) straight to the synth.
 *
 * P1 (12/12/2026, docs/audio-engine.md, 11): with an engine that has a sequencer, the engine plays
 * its part (plugins, built-in sounds, their transport and automation) on its own clock from the whole
 * song (playback-plan.ts), sent when playback starts and again when the song changes; the cursor
 * follows where the engine says the song is. The window still schedules what is not in the engine:
 * tracks sent to another program by MIDI, and the window's synth.
 *
 * Without a SoundFont (the browser harness) everything runs silently on the same clock, so the
 * transport can still be tested.
 */
import { PPQ, type Song, barAt, barStart, barTicks, beatTicks, bpmAt, secondsBetween, songEnd, tickAfter, tickAtSeconds } from "@fourhands/core";
import type { SynthEvent } from "../shared/messages.js";
import type { AutomationAt, EngineSequencer, SoundOut, TransportAt } from "./router.js";
import { type AutomationResolvers, automationLanes, pointsBetween, targetKey } from "../shared/automation.js";
import type { EngineAutomationTarget, EnginePlayhead } from "../shared/engine.js";
import { type PlanRouting, planSeconds, playbackPlan, playbackStart } from "./playback-plan.js";
import { type LoopRange, METRONOME_CHANNEL, type SoundResolver, type StripResolver, clickEvents, curveResetEvents, curveStateEvents, noteEvents, setupEvents, windowPieces } from "./schedule.js";

const LOOKAHEAD = 0.2;
export const HIDDEN_LOOKAHEAD = 1.2;
const TICK_MS = 25;
/** Start a little in the future so the first events are never late. */
const START_DELAY = 0.08;
/** P1: the least time the engine gets between receiving the song and playing it (the trip, reading it). */
const MIN_ENGINE_START = 0.04;
/**
 * P1: edits while playing reach the engine at most this often (a dragged note is a new song every
 * frame), and never more often than three times what the last one took to build: a long song
 * (24,000 notes: 30 to 80 ms) must leave the window most of its time while a note is dragged.
 */
const PLAN_EVERY_MS = 60;
/**
 * After the last note, with the engine: playback goes on until the reverbs and delays have rung out
 * (the output silent this long), and no longer than TAIL_MAX_S (14/12/2026: Fran heard the tail cut).
 */
const TAIL_QUIET_S = 0.5;
const TAIL_MAX_S = 15;
/** P1: how many bars the transport and the metronome reach past the song, or past the cursor. */
const HORIZON_BARS = 32;

/** What the engine's plans cost in one playback (for the log). */
export interface PlanReport {
  events: number;
  lanes: number;
  /** Building the first plan, in ms. */
  ms: number;
  updates: number;
  /** The slowest plan built for an edit, in ms. */
  updateMsMax: number;
}

export interface PlayOptions {
  /** Bars of metronome before `from` (recording). */
  countIn?: number;
  metronome?: boolean;
  /** Ignore the loop (recording plays straight on). */
  noLoop?: boolean;
}

/** Where live input, an audition or a mix preview plays: a track's MIDI channel and its strip (A2). */
export interface Target {
  ch: number;
  strip: number;
}

export interface LiveNote {
  pitch: number;
  velocity: number;
  /** Song tick where it was played, when the transport is running (else null). */
  tick: number | null;
}

export class Player {
  playing = false;
  metronome = false;
  /** Song tick where playback started (the cursor). */
  startTick = 0;
  version = 0;
  /** Called with every note played live, on and off (recording listens here). */
  onLive: ((kind: "on" | "off", note: LiveNote) => void) | null = null;
  onLiveCc: ((cc: number, value: number, tick: number | null) => void) | null = null;
  onStop: (() => void) | null = null;
  /** Playback started (F2.2: the engine's levels start counting again). */
  onStart: (() => void) | null = null;
  /** Audio time when the song starts sounding (linear tick 0), after the count-in. */
  private startTime = 0;
  /** Seconds per tick during the count-in: the tempo where playback starts. */
  private countSpt = 0;
  private countInTicks = 0;
  private done = 0;
  private doneSong = 0;
  /** The loop in force: the song's loop region (shared context), read again every 25 ms. */
  private loop: LoopRange | null = null;
  private noLoop = false;
  /**
   * Where the playhead mapping starts: song tick `anchorSong` at linear tick `anchorLinear`, which
   * sounds at audio time `anchorTime`. From there, time follows the song's tempo map (H4) along
   * the loop. The anchor moves forward at every window, so the walks stay short.
   */
  private anchorLinear = 0;
  private anchorSong = 0;
  private anchorTime = 0;
  private timer: ReturnType<typeof setInterval> | null = null;
  /** The next piece starts somewhere new (playback start, loop back): the plugins get a point there. */
  private transportJump = false;
  /**
   * How far ahead the notes go out. Longer while the window is hidden (minimised): a second safety
   * net if the system still slows its timers down (03/11/2026: stutters after Alt+Tab).
   */
  lookahead = LOOKAHEAD;
  private listeners = new Set<() => void>();
  private held = new Map<number, { to: Target; pitch: number; at: number }>();
  private setupDone = false;
  /** Send where the curves stand before the next piece: playback just started or jumped. */
  private needCurveState = true;
  /** Which bank and preset each track plays with (set by the audio layer). */
  soundFor: SoundResolver = () => null;
  /** A2: each track's strip in the engine, and the metronome's (set by the audio layer). */
  stripOf: StripResolver = (t) => t.channel;
  metronomeStrip = (): number => METRONOME_CHANNEL;
  /**
   * F2.4: where each lane goes in the engine (set by the audio layer; null: no engine, no
   * automation). The lanes the engine has, by target, so a lane that is gone is cleared.
   */
  automationResolvers: (() => AutomationResolvers | null) | null = null;
  private lanesSent = new Map<string, EngineAutomationTarget>();
  /** The next points start the lanes afresh (playback starting, the loop going back). */
  private automationJump = true;
  /** P1: the engine's sequencer plays this playback (null: the window schedules everything). */
  private seq: EngineSequencer | null = null;
  private playId = 0;
  /** Song second and tick where the engine's playback starts (after any count-in). */
  private planFrom = 0;
  private planFromTick = 0;
  /** The engine joined a playback already going (an engine that started late): no count-in of its own. */
  private planJoined = false;
  /** The loop the engine plays, in seconds, while it applies (not when drawn behind the song). */
  private planLoop: { start: number; end: number } | null = null;
  private head: EnginePlayhead | null = null;
  /** The engine's song has gone back to the loop's start at least once. */
  private wrapped = false;
  /** What the plan in the engine was built from; a change sends a new one. */
  private planKey: unknown[] = [];
  private planDirty = false;
  private planSentAt = 0;
  private planEveryMs = PLAN_EVERY_MS;
  /** What the engine's plans cost in this playback (null: the engine had none). */
  planReport: PlanReport | null = null;

  constructor(
    private readonly song: () => Song,
    private engine: SoundOut | null = null,
  ) {}

  setEngine(engine: SoundOut): void {
    this.engine = engine;
    this.setupDone = false;
    this.setup();
  }

  get hasSound(): boolean {
    return this.engine !== null;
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

  private now(): number {
    return this.engine ? this.engine.ctx.currentTime : performance.now() / 1000;
  }

  /** Sends programs, volume and pan. Called before playing and whenever tracks change. */
  setup(): void {
    if (!this.engine) return;
    for (const ev of setupEvents(this.song(), this.soundFor, this.stripOf, this.metronomeStrip())) this.engine.now(ev);
    // Stopped, the plugins still get the song's tempo and where the cursor is (synced LFOs, delays).
    if (!this.playing) {
      const song = this.song();
      const tick = Math.max(0, song.context.cursor);
      this.engine.transport?.([{ ...this.transportAt(song, tick, this.now()), playing: false }]);
      this.automationAt(tick);
    }
    this.setupDone = true;
  }

  // -------------------------------------------------------------------------
  // Transport

  play(from: number, options: PlayOptions = {}): void {
    this.stopTimer();
    if (!this.setupDone) this.setup();
    const song = this.song();
    this.noLoop = !!options.noLoop;
    this.loop = this.currentLoop();
    if (this.loop && (from < this.loop.start || from >= this.loop.end) && !options.countIn) from = this.loop.start;
    this.startTick = from;
    this.countInTicks = Math.round((options.countIn ?? 0) * barTicks(song.meter));
    this.metronome = options.metronome ?? this.metronome;
    this.countSpt = 60 / (PPQ * bpmAt(song, from));
    const countInSeconds = this.countInTicks * this.countSpt;
    // P1: the engine is heard `shift` after the window; when that would leave it too little time to
    // get the song, both start a little later, together.
    const seq = this.engine?.sequencer?.() ?? null;
    const extra = seq ? Math.max(0, MIN_ENGINE_START - (START_DELAY + seq.shift())) : 0;
    this.startTime = this.now() + START_DELAY + extra + countInSeconds;
    this.done = -this.countInTicks;
    this.doneSong = from;
    this.anchorLinear = 0;
    this.anchorSong = from;
    this.anchorTime = this.startTime;
    this.playing = true;
    this.seq = null;
    this.head = null;
    this.wrapped = false;
    this.planReport = null;
    if (seq) this.startPlan(seq, from, START_DELAY + extra + seq.shift() + countInSeconds, this.countInTicks, false);
    this.onStart?.();
    this.needCurveState = true;
    this.transportJump = true;
    this.automationJump = true;
    this.schedule();
    this.timer = setInterval(() => this.schedule(), TICK_MS);
    this.changed();
  }

  stop(): void {
    if (!this.playing) return;
    this.stopTimer();
    // The plugins hear it stop where it stopped (read before `playing` goes false: then there is no position).
    const tick = Math.max(0, Math.round(this.position() ?? 0));
    this.playing = false;
    // P1: the engine stops its own playback (and silences itself) before the window says anything.
    this.seq?.stop();
    this.seq = null;
    this.head = null;
    this.engine?.transport?.([{ ...this.transportAt(this.song(), tick, this.now()), playing: false }]);
    this.engine?.panic();
    if (this.engine) for (const ev of curveResetEvents(this.song(), this.stripOf)) this.engine.now(ev);
    // The engine froze its lanes where they were; they stay there, as the song is there.
    this.automationAt(tick);
    this.held.clear();
    this.changed();
    this.onStop?.();
  }

  /**
   * Stopped (F2.4): every lane at its value where the song is, and lanes that are gone cleared, so
   * the engine never keeps automation the song no longer has. Called with the setup and on stop.
   */
  private automationAt(tick: number): void {
    const resolvers = this.automationResolvers?.() ?? null;
    if (!resolvers || !this.engine) return;
    const lanes = automationLanes(this.song(), resolvers);
    const now = this.now();
    this.sendAutomation(
      lanes.map((l) => ({ target: l.target, db: l.db, reset: true, points: [{ time: now, value: pointsBetween(l, tick, tick)[0]!.value }] })),
      lanes.map((l) => l.target),
    );
  }

  private sendAutomation(lanes: AutomationAt[], current: EngineAutomationTarget[]): void {
    const keep = new Set(current.map(targetKey));
    const out = [...lanes];
    for (const [key, target] of this.lanesSent) if (!keep.has(key)) out.push({ target, clear: true });
    this.lanesSent = new Map(current.map((t) => [targetKey(t), t]));
    if (out.length) this.engine?.automation?.(out);
  }

  /** Stopped: the engine's lanes follow the song as it is now, at the cursor. Playing, the next window does it. */
  syncAutomation(): void {
    if (!this.playing) this.automationAt(Math.max(0, this.song().context.cursor));
  }

  /** The engine restarted, or the routing changed: it has no lanes now. */
  forgetAutomation(): void {
    this.lanesSent.clear();
  }

  private stopTimer(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  /** The transport at a song tick, heard at `time`. */
  private transportAt(song: Song, tick: number, time: number): TransportAt {
    const bar = barStart(song.meter, barAt(song.meter, tick));
    return { time, playing: true, ppq: tick / PPQ, bpm: bpmAt(song, tick), num: song.meter.numerator, den: song.meter.denominator, bar: bar / PPQ };
  }

  /** Linear ticks since playback started (negative during the count-in). */
  private elapsed(): number {
    return this.linearAt(this.now());
  }

  /** Audio time of a linear tick: the count-in at the starting tempo, then the tempo map along the loop. */
  private timeAt(linear: number): number {
    if (linear < 0) return this.startTime + linear * this.countSpt;
    const song = this.song();
    const ahead = linear - this.anchorLinear;
    if (ahead < 0) return this.anchorTime - secondsBetween(song, Math.max(0, this.anchorSong + ahead), this.anchorSong);
    let t = this.anchorTime;
    for (const piece of windowPieces(this.anchorSong, ahead, this.loop)) t += secondsBetween(song, piece.from, piece.to);
    return t;
  }

  /** The linear tick sounding at an audio time (the inverse of `timeAt`). */
  private linearAt(time: number): number {
    if (time < this.startTime) return (time - this.startTime) / this.countSpt;
    const song = this.song();
    let left = time - this.anchorTime;
    let pos = this.anchorSong;
    let linear = this.anchorLinear;
    if (left < 0) return linear - (pos - tickAfter(song, pos, left));
    const loop = this.loop;
    while (loop && pos < loop.end) {
      const room = secondsBetween(song, pos, loop.end);
      if (left < room) break;
      left -= room;
      linear += loop.end - pos;
      pos = loop.start;
    }
    return linear + (tickAfter(song, pos, left) - pos);
  }

  /** Song tick under the playhead, or null when stopped. During the count-in, the start tick. */
  position(): number | null {
    if (!this.playing) return null;
    const heard = this.engineHeard();
    if (heard) return heard.tick;
    return this.songTickAt(this.elapsed());
  }

  /** Beats left before the take starts, during the count-in; otherwise 0. */
  countInBeatsLeft(): number {
    if (!this.playing) return 0;
    const linear = this.engineHeard()?.linear ?? this.elapsed();
    return linear < 0 ? Math.ceil(-linear / beatTicks(this.song().meter)) : 0;
  }

  /** True while counting in. */
  countingIn(): boolean {
    return this.playing && (this.engineHeard()?.linear ?? this.elapsed()) < 0;
  }

  // -------------------------------------------------------------------------
  // P1: the engine plays its part on its own clock (docs/audio-engine.md, 11)

  /** Where the engine's song is (main process → window, about 30 times a second). */
  enginePlayhead(p: EnginePlayhead): void {
    if (!this.playing || !this.seq || p.id !== this.playId) return;
    if (this.head && p.t < this.head.t - 0.001) this.wrapped = true;
    this.head = p;
  }

  /** True while the engine's sequencer plays this playback. */
  get planned(): boolean {
    return this.seq !== null;
  }

  /**
   * The song second heard now, from the engine's last report moved on by the system clock (the
   * same clock on both sides), less the engine's way to the speakers. Null before its first report.
   */
  private heardSeconds(): number | null {
    const head = this.head;
    if (!this.seq || !head) return null;
    // Never far past the last report: if they stop, the cursor waits instead of running on.
    const since = Math.min(0.25, Math.max(0, (Date.now() - head.epoch) / 1000));
    let s = head.t + since - this.seq.latency();
    const loop = this.planLoop;
    if (loop && loop.end > loop.start && (this.wrapped || head.t >= loop.start)) {
      const length = loop.end - loop.start;
      if (s >= loop.end) s = loop.start + ((s - loop.end) % length);
      // Just gone back to the start in the engine, still heard before the end.
      else if (s < loop.start && this.wrapped) s = loop.end - ((loop.start - s) % length);
    }
    return s;
  }

  /** The heard position from the engine: linear ticks (negative before the start) and song tick. */
  private engineHeard(): { linear: number; tick: number } | null {
    const s = this.heardSeconds();
    if (s === null) return null;
    if (s < this.planFrom) return this.planJoined ? null : { linear: (s - this.planFrom) / this.countSpt, tick: this.startTick };
    return { linear: 0, tick: Math.max(0, tickAtSeconds(this.song(), s)) };
  }

  private planRouting(seq: EngineSequencer): PlanRouting {
    return { stripOf: this.stripOf, where: (strip) => seq.where(strip), metronomeStrip: this.metronomeStrip(), automation: this.automationResolvers?.() ?? null };
  }

  /** How far the plan reaches: in steps of HORIZON_BARS, so it changes only when the song or the cursor gets near its end. */
  private horizonFor(song: Song, tick: number): number {
    const span = HORIZON_BARS * barTicks(song.meter);
    return (Math.floor(Math.max(songEnd(song), tick) / span) + 2) * span;
  }

  /**
   * What a plan is built from, compared by identity: the song's parts (never its context: the
   * selection and the cursor do not change what sounds), the loop, the metronome, how far it goes,
   * where each track sounds and the automation's targets.
   */
  private planKeyFor(song: Song, seq: EngineSequencer, horizon: number): unknown[] {
    const key: unknown[] = [];
    for (const [k, v] of Object.entries(song)) if (k !== "context") key.push(k, v);
    key.push(this.loop?.start, this.loop?.end, this.metronome, horizon, this.metronomeStrip(), seq.where(this.metronomeStrip()));
    key.push(seq.clips?.() ?? 0);
    for (const id of song.trackOrder) {
      const track = song.tracks[id];
      if (!track) continue;
      const strip = this.stripOf(track);
      key.push(strip, seq.where(strip));
    }
    const resolvers = this.automationResolvers?.() ?? null;
    key.push(resolvers ? JSON.stringify(automationLanes(song, resolvers).map((l) => l.target)) : null);
    return key;
  }

  private planLoopAt(song: Song, tick: number): { start: number; end: number } | null {
    const loop = this.loop;
    return loop && tick < loop.end ? { start: planSeconds(song, loop.start), end: planSeconds(song, loop.end) } : null;
  }

  /** Gives the engine the song and where and when to start it. */
  private startPlan(seq: EngineSequencer, from: number, startDelay: number, countIn: number, joined: boolean): void {
    const song = this.song();
    const began = performance.now();
    const routing = this.planRouting(seq);
    const horizon = this.horizonFor(song, from);
    const plan = playbackPlan(song, routing, { loop: this.loop, metronome: this.metronome, from, horizon });
    this.playId++;
    this.planFrom = planSeconds(song, from);
    this.planFromTick = from;
    this.planJoined = joined;
    this.planLoop = this.planLoopAt(song, from);
    seq.play({ ...plan, from: this.planFrom, startDelay: Math.max(0.01, startDelay), id: this.playId, start: playbackStart(song, routing, from, countIn) });
    this.seq = seq;
    this.head = null;
    this.wrapped = false;
    this.planKey = this.planKeyFor(song, seq, horizon);
    this.planDirty = false;
    this.planSentAt = performance.now();
    this.planEveryMs = Math.max(PLAN_EVERY_MS, 3 * (this.planSentAt - began));
    this.planReport = { events: plan.events.length, lanes: plan.lanes.length, ms: Math.round((this.planSentAt - began) * 10) / 10, updates: 0, updateMsMax: 0 };
  }

  /**
   * Every window tick while playing: a song that changed goes to the engine again (at most every
   * PLAN_EVERY_MS); an engine that appears while playing joins where the window's batches end, so
   * nothing is played twice or missed; one that goes away leaves the window alone.
   */
  private followEngine(song: Song): void {
    const seq = this.engine?.sequencer?.() ?? null;
    if (!seq) {
      this.seq = null;
      this.head = null;
      return;
    }
    if (!this.seq) {
      // During a count-in the window has it; the engine joins at the song.
      if (this.done < 0) return;
      const at = this.timeAt(this.done);
      this.startPlan(seq, Math.round(this.doneSong), at - this.now() + seq.shift(), 0, true);
      return;
    }
    this.seq = seq;
    const now = performance.now();
    const horizon = this.horizonFor(song, Math.max(this.planFromTick, this.position() ?? 0));
    const key = this.planKeyFor(song, seq, horizon);
    if (key.length !== this.planKey.length || key.some((v, i) => !Object.is(v, this.planKey[i]))) {
      this.planKey = key;
      this.planDirty = true;
    }
    if (!this.planDirty || now - this.planSentAt < this.planEveryMs) return;
    const plan = playbackPlan(song, this.planRouting(seq), { loop: this.loop, metronome: this.metronome, from: this.planFromTick, horizon });
    seq.update(plan);
    this.planLoop = this.planLoopAt(song, this.position() ?? this.planFromTick);
    this.planDirty = false;
    this.planSentAt = performance.now();
    this.planEveryMs = Math.max(PLAN_EVERY_MS, 3 * (this.planSentAt - now));
    if (this.planReport) {
      this.planReport.updates++;
      this.planReport.updateMsMax = Math.max(this.planReport.updateMsMax, Math.round((this.planSentAt - now) * 10) / 10);
    }
  }

  /** The song's loop region, unless this playback ignores it (recording). */
  private currentLoop(): LoopRange | null {
    const loop = this.song().context.loop;
    return !this.noLoop && loop && loop.end > loop.start ? { start: loop.start, end: loop.end } : null;
  }

  private songTickAt(linear: number): number {
    if (linear < 0) return this.startTick;
    const s = this.anchorSong + (linear - this.anchorLinear);
    const loop = this.loop;
    if (!loop || this.anchorSong >= loop.end || s < loop.end) return s;
    return loop.start + ((s - loop.end) % (loop.end - loop.start));
  }

  /** The loop was drawn, moved or removed while playing: it applies from now on. */
  private followLoop(): void {
    const next = this.currentLoop();
    const same = next === this.loop || (next && this.loop && next.start === this.loop.start && next.end === this.loop.end);
    if (same) return;
    const linear = Math.max(0, this.elapsed());
    const doneAt = Math.max(0, this.done);
    const posNow = this.songTickAt(linear);
    const timeNow = this.timeAt(linear);
    this.anchorSong = posNow;
    this.anchorLinear = linear;
    this.anchorTime = timeNow;
    this.loop = next;
    // Recompute where the already scheduled window ends under the new loop.
    this.doneSong = this.songTickAt(doneAt);
  }

  private schedule(): void {
    const song = this.song();
    if (this.done >= 0) this.followLoop();
    this.followEngine(song);
    const horizon = this.linearAt(this.now() + this.lookahead);
    if (horizon <= this.done) return;
    const events: { time: number; ev: SynthEvent }[] = [];
    const transport: TransportAt[] = [];
    const automation: AutomationAt[] = [];
    const resolvers = this.automationResolvers?.() ?? null;
    const lanes = resolvers ? automationLanes(song, resolvers) : [];
    const at = (linear: number) => this.timeAt(linear);

    // Count-in: clicks only, before the song starts (linear ticks from -countIn to 0).
    if (this.done < 0) {
      const to = Math.min(0, horizon);
      const beat = beatTicks(song.meter);
      const bar = barTicks(song.meter);
      for (let l = Math.ceil(this.done / beat) * beat; l < to; l += beat) {
        const down = (l + this.countInTicks) % bar === 0;
        const note = down ? 84 : 77;
        const strip = this.metronomeStrip();
        events.push({ time: at(l), ev: { kind: "on", ch: METRONOME_CHANNEL, note, vel: down ? 110 : 80, strip } });
        events.push({ time: at(l + beat / 8), ev: { kind: "off", ch: METRONOME_CHANNEL, note, strip } });
      }
      this.done = to;
    }
    if (horizon > this.done) {
      const length = horizon - this.done;
      for (const piece of windowPieces(this.doneSong, length, this.loop)) {
        const base = this.done + piece.offset - piece.from;
        if (this.needCurveState) {
          // Just before the piece, so the points at its very first tick still win.
          for (const ev of curveStateEvents(song, piece.from, this.stripOf)) events.push({ time: at(base + piece.from) - 0.001, ev });
          this.needCurveState = false;
        }
        for (const e of noteEvents(song, piece.from, piece.to, this.loop?.end, this.stripOf)) events.push({ time: at(base + e.tick), ev: e.ev });
        // F2.4: each lane's points in the piece, with its value at both ends (shared/automation.ts).
        if (piece.to > piece.from)
          for (const lane of lanes)
            automation.push({
              target: lane.target,
              db: lane.db,
              ...(this.automationJump ? { reset: true } : {}),
              points: pointsBetween(lane, piece.from, piece.to).map((p) => ({ time: at(base + p.tick), value: p.value })),
            });
        if (piece.to > piece.from) this.automationJump = false;
        // The plugins' transport (F2.2, 04/11/2026): where the piece starts (playback start, loop
        // back) and every quarter note in it, so a plugin knows it plays, at which tempo and where.
        let firstBeat = Math.ceil(piece.from / PPQ) * PPQ;
        if (this.transportJump && piece.to > piece.from) {
          transport.push(this.transportAt(song, piece.from, at(base + piece.from)));
          this.transportJump = false;
          if (firstBeat === piece.from) firstBeat += PPQ;
        }
        for (let tick = firstBeat; tick < piece.to; tick += PPQ) transport.push(this.transportAt(song, tick, at(base + tick)));
        if (this.metronome) for (const e of clickEvents(song, piece.from, piece.to, this.metronomeStrip())) events.push({ time: at(base + e.tick), ev: e.ev });
        this.doneSong = this.loop && piece.to >= this.loop.end ? this.loop.start : piece.to;
        if (this.loop && piece.to >= this.loop.end) {
          this.needCurveState = true;
          this.transportJump = true;
          this.automationJump = true;
        }
      }
      this.done = horizon;
    }
    this.engine?.sched(events);
    if (transport.length) this.engine?.transport?.(transport);
    if (resolvers) this.sendAutomation(automation, lanes.map((l) => l.target));
    // Move the anchor up to the scheduled point: what comes next is measured from there.
    if (this.done > this.anchorLinear) {
      const time = this.timeAt(this.done);
      this.anchorSong = this.songTickAt(this.done);
      this.anchorLinear = this.done;
      this.anchorTime = time;
    }

    // Without a loop, stop one bar after the last note (unless recording, which keeps going); with
    // the engine, once the tail has rung out.
    if (!this.loop && !this.metronome) {
      const end = songEnd(song) + barTicks(song.meter);
      const pos = this.position();
      if (pos !== null && pos > end && this.tailDone(song, end)) this.stop();
    }
  }

  /** Whether the song has rung out past `end` (always, without the engine's sequencer: as before). */
  private tailDone(song: Song, end: number): boolean {
    const head = this.head;
    const heard = this.heardSeconds();
    if (!this.seq || !head || heard === null) return true;
    return (head.quiet ?? Infinity) >= TAIL_QUIET_S || heard > planSeconds(song, end) + TAIL_MAX_S;
  }

  // -------------------------------------------------------------------------
  // Live input: plays right away on the active track's channel

  liveOn(pitch: number, velocity: number, to: Target | number, inputTime?: number, source: "keyboard" | "midi" = "keyboard"): void {
    if (this.held.has(pitch)) this.liveOff(pitch);
    const t = target(to);
    this.held.set(pitch, { to: t, pitch, at: performance.now() });
    this.engine?.now({ kind: "on", ch: t.ch, note: pitch, vel: velocity, strip: t.strip }, inputTime, source);
    this.onLive?.("on", { pitch, velocity, tick: this.liveTick() });
  }

  /** The notes played by hand that are down now, and since when (performance.now). */
  heldPitches(): ReadonlyMap<number, number> {
    return new Map([...this.held.values()].map((h) => [h.pitch, h.at]));
  }

  liveOff(pitch: number): void {
    const h = this.held.get(pitch);
    if (!h) return;
    this.held.delete(pitch);
    this.engine?.now({ kind: "off", ch: h.to.ch, note: pitch, strip: h.to.strip });
    this.onLive?.("off", { pitch, velocity: 0, tick: this.liveTick() });
  }

  /** Volume and pan heard at once while a fader moves, before the song has the new value (H3.2). */
  previewMix(to: Target | number, volume: number, pan: number): void {
    const { ch, strip } = target(to);
    this.engine?.now({ kind: "cc", ch, cc: 7, value: Math.round(Math.max(0, Math.min(1, volume)) * 127), strip });
    this.engine?.now({ kind: "cc", ch, cc: 10, value: Math.round(64 + Math.max(-1, Math.min(1, pan)) * 63), strip });
  }

  liveCc(cc: number, value: number, to: Target | number): void {
    const { ch, strip } = target(to);
    this.engine?.now({ kind: "cc", ch, cc, value, strip });
    this.onLiveCc?.(cc, value, this.liveTick());
  }

  /**
   * Song tick of something played now. Uses the time the sound will actually leave, minus the
   * output latency, so a recorded note lands where the player heard it.
   */
  private liveTick(): number | null {
    if (!this.playing) return null;
    // P1: with the engine, what it says is heard now.
    const heard = this.engineHeard();
    const linear = heard?.linear ?? this.elapsed();
    // A note played just before the count-in ends lands just before the start (an anticipation).
    if (linear < 0) return this.startTick + linear >= 0 && linear > -this.countInTicks / 2 ? Math.round(this.startTick + linear) : null;
    return Math.round(heard ? heard.tick : this.songTickAt(linear));
  }

  /** A short preview of a note (clicking a note, creating one, the side keyboard). Not recorded. */
  audition(pitch: number, velocity: number, to: Target | number, ms = 350, before: readonly (readonly [cc: number, value: number])[] = []): void {
    if (!this.engine) return;
    const { ch, strip } = target(to);
    for (const [cc, value] of before) this.engine.now({ kind: "cc", ch, cc, value, strip });
    this.engine.now({ kind: "on", ch, note: pitch, vel: velocity, strip });
    setTimeout(() => this.engine?.now({ kind: "off", ch, note: pitch, strip }), ms);
  }
}

/** A bare number: a channel that is also its strip (as before A2). */
function target(to: Target | number): Target {
  return typeof to === "number" ? { ch: to, strip: to } : to;
}
