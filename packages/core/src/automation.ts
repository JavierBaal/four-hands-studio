/**
 * Mix automation (F2.4, ESTUDIO_AUTOMATIZACION.md; docs/architecture.md, the model): lanes that move
 * a mix parameter over time. A lane is points joined by straight lines; before its first point it
 * holds the first value, after its last, the last. It overrides the static value (the fader, the
 * effect's setting) while it exists.
 *
 * Who owns lanes: a track, a bus or the Master (an "owner", like a chain target). Which parameter: a
 * stable key, so lanes survive renaming, reordering and saving:
 * - `vol`: the fader, in dB (-100 or below is silence, 0 at most, like the fader).
 * - `pan`: the balance, -1 (left) to 1 (right). Not on the Master.
 * - `send:<bus>`: a send's level, in dB.
 * - `fx:<insert>:<param>`: a parameter of one of Four Hands' own effects, in its own units (effects.ts).
 * - `fx:<insert>:#<index>`: a plugin effect's parameter, normalised 0–1.
 * - `inst:#<index>`: the track's instrument plugin's parameter, normalised 0–1.
 *
 * Musical dynamics stay in the score (velocity, CC1, CC11); lanes are for balance and space
 * (ESTUDIO_AUTOMATIZACION.md, 3).
 */
import { CommandError, type Transaction } from "./document.js";
import { OWN_EFFECTS, findInsert, insertName, paramText } from "./effects.js";
import { formatPosition } from "./compact.js";
import { PPQ } from "./time.js";
import { SAMPLER_CONTROLS, isSampler, samplerFromTravel, samplerText } from "./sampler.js";
import { TRANSITIONS_TUNE, isTransitions } from "./transitions.js";
import { type AutomationLane, type AutoPoint, type Insert, type Song, barAt } from "./model.js";

export type { AutomationLane, AutoPoint } from "./model.js";

/** A track id, a bus id ("b3") or "master". */
export type AutomationOwner = string;

/** dB at or below this is silence. */
export const SILENCE_DB = -100;

function check(condition: boolean, message: string): asserts condition {
  if (!condition) throw new CommandError(message);
}

export function isBusOwner(owner: AutomationOwner): boolean {
  return /^b\d+$/.test(owner);
}

export function automationPath(owner: AutomationOwner): string[] {
  if (owner === "master") return ["masterAutomation"];
  return isBusOwner(owner) ? ["buses", owner, "automation"] : ["tracks", owner, "automation"];
}

/** Every lane of an owner (empty if it has none or does not exist). */
export function lanesOf(song: Song, owner: AutomationOwner): Record<string, AutomationLane> {
  if (owner === "master") return song.masterAutomation ?? {};
  if (isBusOwner(owner)) return song.buses?.[owner]?.automation ?? {};
  return song.tracks[owner]?.automation ?? {};
}

/** Every owner that has lanes, in the song's order: tracks, buses, the Master. */
export function automationOwners(song: Song): AutomationOwner[] {
  const out: AutomationOwner[] = [];
  for (const id of song.trackOrder) if (Object.keys(song.tracks[id]?.automation ?? {}).length) out.push(id);
  for (const id of song.busOrder ?? []) if (Object.keys(song.buses?.[id]?.automation ?? {}).length) out.push(id);
  if (Object.keys(song.masterAutomation ?? {}).length) out.push("master");
  return out;
}

// ---------------------------------------------------------------------------
// Keys

export type ParsedLaneKey =
  | { kind: "vol" }
  | { kind: "pan" }
  | { kind: "send"; bus: string }
  | { kind: "own"; insert: string; param: string }
  | { kind: "plugin"; insert: string; index: number }
  | { kind: "instrument"; index: number };

export function parseLaneKey(key: string): ParsedLaneKey | null {
  if (key === "vol" || key === "pan") return { kind: key };
  let m = /^send:(b\d+)$/.exec(key);
  if (m) return { kind: "send", bus: m[1]! };
  m = /^fx:(x\d+):#(\d+)$/.exec(key);
  if (m) return { kind: "plugin", insert: m[1]!, index: Number(m[2]) };
  m = /^fx:(x\d+):([A-Za-z][A-Za-z0-9]*)$/.exec(key);
  if (m) return { kind: "own", insert: m[1]!, param: m[2]! };
  m = /^inst:#(\d+)$/.exec(key);
  if (m) return { kind: "instrument", index: Number(m[1]) };
  return null;
}

/** The range a lane's values may take, and whether they are dB. */
export function keyRange(song: Song, key: string): { min: number; max: number; db: boolean } {
  const k = parseLaneKey(key);
  check(k !== null, `Unknown automation parameter: ${key}`);
  switch (k.kind) {
    case "vol":
    case "send":
      return { min: SILENCE_DB, max: 0, db: true };
    case "pan":
      return { min: -1, max: 1, db: false };
    case "plugin":
    case "instrument":
      return { min: 0, max: 1, db: false };
    case "own": {
      const found = findInsert(song, k.insert);
      check(found !== null && found.insert.kind !== "plugin", `Unknown effect: ${k.insert}`);
      const def = OWN_EFFECTS[found.insert.kind as Exclude<Insert["kind"], "plugin">].params.find((p) => p.id === k.param);
      check(def !== undefined, `Unknown parameter of ${found.insert.kind}: ${k.param}`);
      return { min: def.min, max: def.max, db: false };
    }
  }
}

/** Checks that the key's parameter exists on that owner. */
export function checkKey(song: Song, owner: AutomationOwner, key: string): void {
  const k = parseLaneKey(key);
  check(k !== null, `Unknown automation parameter: ${key}`);
  check(owner === "master" || (isBusOwner(owner) ? !!song.buses?.[owner] : !!song.tracks[owner]), `Unknown track or bus: ${owner}`);
  switch (k.kind) {
    case "pan":
      check(owner !== "master", "The Master has no balance to automate");
      break;
    case "send": {
      const sends = owner === "master" ? [] : isBusOwner(owner) ? song.buses![owner]!.sends : song.tracks[owner]!.sends;
      check(!!sends?.some((s) => s.bus === k.bus), `No send to ${song.buses?.[k.bus]?.name ?? k.bus} there`);
      break;
    }
    case "own":
    case "plugin": {
      const found = findInsert(song, k.insert);
      check(found !== null && found.target === owner, `That effect is not on that channel: ${k.insert}`);
      check((found.insert.kind === "plugin") === (k.kind === "plugin"), `Wrong kind of parameter for ${k.insert}`);
      if (k.kind === "own") keyRange(song, key);
      break;
    }
    case "instrument":
      check(!isBusOwner(owner) && owner !== "master" && song.tracks[owner]!.output === "plugin", "Only a track played by a plugin has instrument parameters");
      break;
    default:
      break;
  }
}

// ---------------------------------------------------------------------------
// Values

/** A lane's value at a tick (straight lines between points); `base` when it has none. */
export function laneValueAt(points: readonly AutoPoint[] | undefined, tick: number, base: number): number {
  if (!points || points.length === 0) return base;
  if (tick <= points[0]!.tick) return points[0]!.value;
  const last = points[points.length - 1]!;
  if (tick >= last.tick) return last.value;
  let lo = 0;
  let hi = points.length - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (points[mid]!.tick <= tick) lo = mid;
    else hi = mid;
  }
  const a = points[lo]!;
  const b = points[hi]!;
  return a.value + ((b.value - a.value) * (tick - a.tick)) / (b.tick - a.tick);
}

/** Drops points that sit in the middle of a flat stretch (same value on both sides): they say nothing. */
export function simplify(points: readonly AutoPoint[]): AutoPoint[] {
  const out: AutoPoint[] = [];
  for (let i = 0; i < points.length; i++) {
    const p = points[i]!;
    const prev = out[out.length - 1];
    const next = points[i + 1];
    if (prev && next && prev.value === p.value && next.value === p.value) continue;
    out.push(p);
  }
  return out;
}

function clean(song: Song, key: string, points: readonly AutoPoint[]): AutoPoint[] {
  const { min, max } = keyRange(song, key);
  const byTick = new Map<number, number>();
  for (const p of points) {
    check(Number.isInteger(p.tick) && p.tick >= 0, `Invalid tick: ${p.tick}`);
    check(Number.isFinite(p.value), `Invalid value: ${p.value}`);
    byTick.set(p.tick, Math.max(min, Math.min(max, p.value)));
  }
  return simplify([...byTick.entries()].sort((a, b) => a[0] - b[0]).map(([tick, value]) => ({ tick, value })));
}

// ---------------------------------------------------------------------------
// Commands

/** Replaces a whole lane; no points removes it. `name`: a plugin parameter's name, to read it. */
export function setAutomation(tx: Transaction, owner: AutomationOwner, key: string, points: readonly AutoPoint[], name?: string): void {
  checkKey(tx.song, owner, key);
  const path = [...automationPath(owner), key];
  const before = lanesOf(tx.song, owner)[key];
  const next = clean(tx.song, key, points);
  if (next.length === 0) {
    if (!before) return;
    if (Object.keys(lanesOf(tx.song, owner)).length === 1) tx.remove(automationPath(owner));
    else tx.remove(path);
    return;
  }
  const lane: AutomationLane = { points: next };
  const label = name ?? before?.name;
  if (label) lane.name = label;
  if (JSON.stringify(lane) === JSON.stringify(before)) return;
  if (Object.keys(lanesOf(tx.song, owner)).length === 0) tx.set(automationPath(owner), {});
  tx.set(path, lane);
}

/**
 * Writes one span of a lane, from `from` to `to` (ticks, `to` excluded): one value held across it,
 * a straight line from the first value to the second, or nothing (`[]`: the points inside go). What
 * is outside the span stays as it was: where the span ends, the lane goes back to its old value
 * there. `base`: the parameter's value without automation (the fader, the effect's setting), which
 * a new lane keeps outside the span.
 */
export function writeAutomation(tx: Transaction, owner: AutomationOwner, key: string, from: number, to: number, values: readonly number[], base: number, name?: string): void {
  check(Number.isInteger(from) && Number.isInteger(to) && from >= 0 && to > from, "Invalid span");
  check(values.length <= 2, "A span is one value or a line between two");
  checkKey(tx.song, owner, key);
  const old = lanesOf(tx.song, owner)[key]?.points ?? [];
  const valueAt = (tick: number) => laneValueAt(old, tick, base);
  const points = old.filter((p) => p.tick < from || p.tick >= to);
  if (values.length > 0) {
    const first = values[0]!;
    const last = values[values.length - 1]!;
    // Anchors just outside the span keep what was there: the new line does not lean on old points.
    if (from > 0 && !points.some((p) => p.tick === from - 1)) points.push({ tick: from - 1, value: valueAt(from - 1) });
    if (!points.some((p) => p.tick === to)) points.push({ tick: to, value: valueAt(to) });
    points.push({ tick: from, value: first });
    if (to - 1 > from) points.push({ tick: to - 1, value: last });
  }
  setAutomation(tx, owner, key, points, name);
}

/** Removes every lane whose key matches (an effect or a send that is gone). */
export function dropLanes(tx: Transaction, owner: AutomationOwner, match: (key: string) => boolean): void {
  const lanes = lanesOf(tx.song, owner);
  const keys = Object.keys(lanes).filter(match);
  if (keys.length === 0) return;
  if (keys.length === Object.keys(lanes).length) {
    tx.remove(automationPath(owner));
    return;
  }
  for (const k of keys) tx.remove([...automationPath(owner), k]);
}

/** Moves an effect's lanes with it to another channel. */
export function moveEffectLanes(tx: Transaction, insert: string, from: AutomationOwner, to: AutomationOwner): void {
  if (from === to) return;
  const prefix = `fx:${insert}:`;
  const lanes = Object.entries(lanesOf(tx.song, from)).filter(([k]) => k.startsWith(prefix));
  if (lanes.length === 0) return;
  dropLanes(tx, from, (k) => k.startsWith(prefix));
  if (Object.keys(lanesOf(tx.song, to)).length === 0) tx.set(automationPath(to), {});
  for (const [k, lane] of lanes) tx.set([...automationPath(to), k], lane);
}

/**
 * Moves a whole lane up or down (ESTUDIO_AUTOMATIZACION.md, A6): moving the fader of an automated
 * volume or send shifts its curve, in one undo step. It stops when the curve's highest point
 * reaches the top of the range, so the shape is never squashed (the council's amendment,
 * 09/12/2026). Silence stays silence. Returns the shift applied, which may be less than asked.
 */
export function shiftAutomation(tx: Transaction, owner: AutomationOwner, key: string, delta: number): number {
  check(Number.isFinite(delta), `Invalid shift: ${delta}`);
  const lane = lanesOf(tx.song, owner)[key];
  check(!!lane, `No automation of ${key} there`);
  const { db, max } = keyRange(tx.song, key);
  const sounding = lane.points.filter((p) => !(db && p.value <= SILENCE_DB));
  const top = sounding.length ? Math.max(...sounding.map((p) => p.value)) : max;
  const applied = Math.min(delta, max - top);
  if (applied === 0) return 0;
  setAutomation(
    tx,
    owner,
    key,
    lane.points.map((p) => ({ tick: p.tick, value: db && p.value <= SILENCE_DB ? p.value : p.value + applied })),
  );
  return applied;
}

// ---------------------------------------------------------------------------
// Reading (for people and for the AI)

/** What a lane moves, as people say it: "vol", "pan", "send Reverb", "EQ graves: High cut freq". */
export function laneLabel(song: Song, owner: AutomationOwner, key: string, lang: "es" | "en" = "en"): string {
  const k = parseLaneKey(key);
  if (!k) return key;
  const lane = lanesOf(song, owner)[key];
  switch (k.kind) {
    case "vol":
    case "pan":
      return k.kind;
    case "send":
      return `send ${song.buses?.[k.bus]?.name ?? k.bus}`;
    case "instrument":
      return `instrument: ${lane?.name ?? `parameter ${k.index}`}`;
    case "own":
    case "plugin": {
      const found = findInsert(song, k.insert);
      const fx = found ? insertName(found.insert, lang) : k.insert;
      if (k.kind === "plugin") return `${fx}: ${lane?.name ?? `parameter ${k.index}`}`;
      const def = found && found.insert.kind !== "plugin" ? OWN_EFFECTS[found.insert.kind].params.find((p) => p.id === k.param) : undefined;
      return `${fx}: ${def?.name ?? k.param}`;
    }
  }
}

/** A lane's value as people read it: "−12 dB", "−∞", "L30", "2,5 kHz", "0.42". */
export function laneValueText(song: Song, key: string, value: number, lang: "es" | "en" = "en", owner?: AutomationOwner): string {
  const k = parseLaneKey(key);
  const dec = (v: number, d: number) => (lang === "es" ? v.toFixed(d).replace(".", ",") : v.toFixed(d));
  if (!k) return String(value);
  switch (k.kind) {
    case "vol":
    case "send":
      return value <= SILENCE_DB ? "−∞" : `${value < -0.05 ? "−" : ""}${dec(Math.abs(value), 1)} dB`;
    case "pan": {
      const p = Math.round(value * 100);
      return p === 0 ? "C" : p < 0 ? `L${-p}` : `R${p}`;
    }
    case "own": {
      const found = findInsert(song, k.insert);
      const def = found && found.insert.kind !== "plugin" ? OWN_EFFECTS[found.insert.kind].params.find((p) => p.id === k.param) : undefined;
      return def ? paramText(def, value, lang) : String(value);
    }
    case "instrument":
      if (owner !== undefined && isSampler(song.tracks[owner])) {
        const c = SAMPLER_CONTROLS[k.index];
        return c ? samplerText(c.id, samplerFromTravel(c.id, value), lang) : dec(value, 2);
      }
      // Four Hands' own instrument says its values as it reads them: "50 %", "+3.0 st".
      if (owner !== undefined && isTransitions(song.tracks[owner])) {
        const st = value * 24 - 12;
        return k.index === TRANSITIONS_TUNE ? `${st > 0.05 ? "+" : st < -0.05 ? "−" : ""}${dec(Math.abs(st), 1)} st` : `${Math.round(value * 100)} %`;
      }
      return dec(value, 2);
    default:
      return dec(value, 2);
  }
}

/**
 * A lane as text, between two ticks: its points, with the two points of a jump (one tick apart)
 * written as one ("25.1 −4 → −3 dB"); between the points, straight lines.
 */
export function laneText(song: Song, owner: AutomationOwner, key: string, from = 0, to = Infinity, lang: "es" | "en" = "en"): string {
  const points = lanesOf(song, owner)[key]?.points ?? [];
  const val = (v: number) => laneValueText(song, key, v, lang, owner);
  // The last tick of a span (where writeAutomation ends a line) reads "before 25.1", not "24.4+959/960".
  const where = (tick: number) => ((tick + 1) % (PPQ / 8) === 0 && tick % (PPQ / 8) !== 0 ? `before ${formatPosition(song.meter, tick + 1)}` : formatPosition(song.meter, tick));
  const out: string[] = [];
  for (let i = 0; i < points.length; i++) {
    const p = points[i]!;
    const next = points[i + 1];
    if (next && next.tick - p.tick <= 1) {
      if (next.tick >= from && next.tick < to) out.push(`${formatPosition(song.meter, next.tick)} ${val(p.value)} → ${val(next.value)}`);
      i++;
      continue;
    }
    if (p.tick >= from && p.tick < to) out.push(`${where(p.tick)} ${val(p.value)}`);
  }
  return out.join(", ");
}

/** Which bars a lane moves in (from its first change to its last): "17–32", or "" if flat. */
export function laneBars(song: Song, owner: AutomationOwner, key: string): { start: number; end: number } | null {
  const points = lanesOf(song, owner)[key]?.points ?? [];
  if (points.length < 2) return null;
  let start = -1;
  let end = -1;
  for (let i = 1; i < points.length; i++)
    if (points[i]!.value !== points[i - 1]!.value) {
      // A jump (one tick) happens at its second point; a line, from its first.
      const jump = points[i]!.tick - points[i - 1]!.tick <= 1;
      if (start < 0) start = jump ? points[i]!.tick : points[i - 1]!.tick;
      end = points[i]!.tick;
    }
  return start < 0 ? null : { start, end };
}

/** What changed in an owner's lanes: "+ vol, ~ send Reverb, − EQ: High cut freq". "" if nothing. */
export function automationChanges(before: Song, after: Song, owner: AutomationOwner): string {
  const a = lanesOf(before, owner);
  const b = lanesOf(after, owner);
  const d: string[] = [];
  for (const key of Object.keys(b)) {
    if (!a[key]) d.push(`+ ${laneLabel(after, owner, key)}`);
    else if (JSON.stringify(a[key]) !== JSON.stringify(b[key])) d.push(`~ ${laneLabel(after, owner, key)}`);
  }
  for (const key of Object.keys(a)) if (!b[key]) d.push(`− ${laneLabel(before, owner, key)}`);
  return d.join(", ");
}

/** An owner's lanes in a line: "vol c. 17–32, send Reverb c. 25–40, pan (flat)". "" without lanes. */
export function automationSummary(song: Song, owner: AutomationOwner): string {
  return Object.keys(lanesOf(song, owner))
    .map((key) => {
      const span = laneBars(song, owner, key);
      if (!span) return `${laneLabel(song, owner, key)} (flat)`;
      const a = barAt(song.meter, span.start);
      const b = barAt(song.meter, Math.max(span.start, span.end - 1));
      return `${laneLabel(song, owner, key)} c. ${a === b ? a : `${a}–${b}`}`;
    })
    .join(", ");
}
