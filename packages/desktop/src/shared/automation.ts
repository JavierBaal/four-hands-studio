/**
 * Mix automation to the engine (F2.4, ESTUDIO_AUTOMATIZACION.md; docs/audio-engine.md, 10.4): which
 * engine target each lane of the song moves, its value without automation, and its points between
 * two song ticks. Playback (audio/player.ts) sends them window by window with the notes; an export
 * or a measure (audio/export-plan.ts) sends them all at once. Both go through here, so they agree.
 */
import { type AutoPoint, type AutomationOwner, type Song, SAMPLER_CONTROLS, SILENCE_DB, isSampler, samplerToTravel, samplerValue, findInsert, isTransitions, laneValueAt, lanesOf, parseLaneKey, paramDefs } from "@fourhands/core";
import type { EngineAutomationTarget } from "./engine.js";
import { volumeToDb } from "./mix.js";

export interface AutomationLaneRef {
  owner: AutomationOwner;
  key: string;
  target: EngineAutomationTarget;
  db: boolean;
  /** The parameter's value without automation (the fader, the effect's setting), in the lane's units. */
  base: number;
  points: readonly AutoPoint[];
}

export interface AutomationResolvers {
  /** A track's engine strip; null for a track that does not sound in the engine (sent out by MIDI). */
  stripOf: (trackId: string) => number | null;
  /** A bus's engine index (-1: none). */
  busIndex: (id: string) => number;
}

/** dB of a 0–1 fader or send level, with silence at SILENCE_DB. */
function levelDb(level: number): number {
  return level <= 0 ? SILENCE_DB : Math.max(SILENCE_DB, 20 * Math.log10(level));
}
function faderDb(volume: number): number {
  const db = volumeToDb(volume);
  return db === -Infinity ? SILENCE_DB : db;
}

/** Every lane of the song the engine can play, with its target. */
export function automationLanes(song: Song, r: AutomationResolvers): AutomationLaneRef[] {
  const out: AutomationLaneRef[] = [];
  const owners: AutomationOwner[] = [...song.trackOrder, ...(song.busOrder ?? []), "master"];
  for (const owner of owners) {
    const lanes = lanesOf(song, owner);
    for (const [key, lane] of Object.entries(lanes)) {
      if (lane.points.length === 0) continue;
      const ref = laneRef(song, owner, key, r);
      if (ref) out.push({ ...ref, owner, key, points: lane.points });
    }
  }
  return out;
}

function laneRef(song: Song, owner: AutomationOwner, key: string, r: AutomationResolvers): Omit<AutomationLaneRef, "owner" | "key" | "points"> | null {
  const k = parseLaneKey(key);
  if (!k) return null;
  const first = lanesOf(song, owner)[key]?.points[0]?.value ?? 0;
  if (owner === "master") {
    if (k.kind === "vol") return { target: { kind: "master" }, db: true, base: faderDb(song.masterVolume ?? 1) };
    return paramRef(song, k, first);
  }
  const bus = song.buses?.[owner];
  if (bus) {
    const index = r.busIndex(owner);
    if (index < 0) return null;
    switch (k.kind) {
      case "vol":
        return { target: { kind: "busGain", bus: index }, db: true, base: faderDb(bus.volume) };
      case "pan":
        return { target: { kind: "busPan", bus: index }, db: false, base: bus.pan };
      case "send": {
        const to = r.busIndex(k.bus);
        const send = bus.sends?.find((s) => s.bus === k.bus);
        return to < 0 || !send ? null : { target: { kind: "busSend", bus: index, to }, db: true, base: levelDb(send.level) };
      }
      default:
        return paramRef(song, k, first);
    }
  }
  const track = song.tracks[owner];
  if (!track) return null;
  const strip = r.stripOf(owner);
  if (strip === null || track.output === "external") return null;
  switch (k.kind) {
    case "vol":
      return { target: { kind: "gain", strip }, db: true, base: faderDb(track.volume) };
    case "pan":
      // Built-in sounds pan inside the synth (CC10); with a lane the strip does it and the synth
      // stays centred (audio/schedule.ts), so the balance sounds the same for every kind of track.
      return { target: { kind: "pan", strip }, db: false, base: track.pan };
    case "send": {
      const to = r.busIndex(k.bus);
      const send = track.sends?.find((s) => s.bus === k.bus);
      return to < 0 || !send ? null : { target: { kind: "send", strip, to }, db: true, base: levelDb(send.level) };
    }
    case "instrument":
      return track.output === "plugin" ? { target: { kind: "param", slot: strip, index: k.index }, db: false, base: first } : null;
    default:
      return paramRef(song, k, first);
  }
}

function paramRef(song: Song, k: NonNullable<ReturnType<typeof parseLaneKey>>, first: number): Omit<AutomationLaneRef, "owner" | "key" | "points"> | null {
  if (k.kind !== "own" && k.kind !== "plugin") return null;
  const found = findInsert(song, k.insert);
  if (!found) return null;
  if (k.kind === "plugin") return { target: { kind: "param", id: k.insert, index: k.index }, db: false, base: found.insert.pluginParams?.[String(k.index)] ?? first };
  const def = paramDefs(found.insert.kind).find((p) => p.id === k.param);
  if (!def) return null;
  return { target: { kind: "param", id: k.insert, name: k.param }, db: false, base: found.insert.params?.[k.param] ?? def.default };
}

/**
 * A lane's points from `from` to `to` (ticks): its value at both ends and every point between, so
 * the engine draws the same lines between them, whatever the window.
 */
export function pointsBetween(lane: Pick<AutomationLaneRef, "points" | "base">, from: number, to: number): AutoPoint[] {
  const out: AutoPoint[] = [{ tick: from, value: laneValueAt(lane.points, from, lane.base) }];
  for (const p of lane.points) if (p.tick > from && p.tick < to) out.push(p);
  if (to > from) out.push({ tick: to, value: laneValueAt(lane.points, to, lane.base) });
  return out;
}

/** A stable text for a target, to know which lanes the engine has. */
export function targetKey(target: EngineAutomationTarget): string {
  return JSON.stringify(target);
}

/** Which lanes the song has and their points, to notice any change cheaply. */
export function automationSignature(song: Song): string {
  const parts: string[] = [];
  for (const owner of [...song.trackOrder, ...(song.busOrder ?? []), "master"]) {
    const lanes = lanesOf(song, owner);
    for (const key of Object.keys(lanes)) parts.push(`${owner}/${key}:${JSON.stringify(lanes[key]!.points)}`);
  }
  return parts.join("|");
}

/**
 * A parameter's value without automation, in its lane's units: what a new lane keeps outside the
 * bars it writes (the fader in dB, the balance, a send in dB, an effect's setting).
 */
export function staticValue(song: Song, owner: AutomationOwner, key: string): number {
  const track = song.tracks[owner];
  // FX2: Four Hands' transitions are as designed half way.
  if (isTransitions(track) && parseLaneKey(key)?.kind === "instrument") return 0.5;
  const k = parseLaneKey(key);
  if (k?.kind === "instrument" && isSampler(track) && SAMPLER_CONTROLS[k.index]) {
    const { id } = SAMPLER_CONTROLS[k.index]!;
    return samplerToTravel(id, samplerValue(track!.sampler, id));
  }
  const ref = laneRef(song, owner, key, { stripOf: () => 0, busIndex: () => 0 });
  if (ref) return ref.base;
  return track && key === "vol" ? faderDb(track.volume) : track && key === "pan" ? track.pan : 0;
}
