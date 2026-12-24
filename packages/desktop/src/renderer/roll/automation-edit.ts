/**
 * Editing automation lanes in the arrangement (F2.4, AU3; ESTUDIO_AUTOMATIZACION.md, 5.5): the pure
 * part. Where a value sits in its lane and back, the scale drawn when a lane is tall, snapping, which
 * point the mouse is on, and what a pencil stroke or an eraser stroke leaves. The component turns
 * each gesture into one command (one undo step).
 */
import { type AutoPoint, PPQ, SILENCE_DB, type Song, findInsert, laneValueText, paramDefs, paramText, parseLaneKey, simplify } from "@fourhands/core";

const clamp01 = (x: number) => Math.max(0, Math.min(1, x));

/** How high a value sits in its lane, 0–1, as its control shows it (the fader's curve for dB). */
export function toFraction(song: Song, key: string): (v: number) => number {
  const k = parseLaneKey(key);
  if (!k) return () => 0.5;
  switch (k.kind) {
    case "vol":
    case "send":
      return (v) => (v <= SILENCE_DB ? 0 : clamp01(Math.pow(10, v / 40)));
    case "pan":
      return (v) => clamp01((v + 1) / 2);
    case "own": {
      const def = ownDef(song, k.insert, k.param);
      if (!def) return () => 0.5;
      if (def.log && def.min > 0) return (v) => clamp01(Math.log(Math.max(def.min, v) / def.min) / Math.log(def.max / def.min));
      return (v) => clamp01((v - def.min) / (def.max - def.min));
    }
    default:
      return (v) => clamp01(v);
  }
}

/** The inverse: the value at a height of the lane (0 bottom, 1 top). */
export function fromFraction(song: Song, key: string): (f: number) => number {
  const k = parseLaneKey(key);
  if (!k) return (f) => f;
  switch (k.kind) {
    case "vol":
    case "send":
      return (f) => (f <= 0.001 ? SILENCE_DB : Math.max(SILENCE_DB, Math.min(0, 40 * Math.log10(clamp01(f)))));
    case "pan":
      return (f) => clamp01(f) * 2 - 1;
    case "own": {
      const def = ownDef(song, k.insert, k.param);
      if (!def) return (f) => f;
      if (def.log && def.min > 0) return (f) => def.min * Math.pow(def.max / def.min, clamp01(f));
      return (f) => def.min + clamp01(f) * (def.max - def.min);
    }
    default:
      return (f) => clamp01(f);
  }
}

function ownDef(song: Song, insert: string, param: string) {
  const found = findInsert(song, insert);
  return found && found.insert.kind !== "plugin" ? paramDefs(found.insert.kind).find((d) => d.id === param) : undefined;
}

/** Lines of the scale of a tall lane: the value and its label (Fran, 09/12/2026). */
export function scaleMarks(song: Song, key: string, lang: "es" | "en", owner?: string): Array<{ value: number; label: string }> {
  const k = parseLaneKey(key);
  if (!k) return [];
  switch (k.kind) {
    case "vol":
    case "send":
      return [0, -6, -12, -24].map((v) => ({ value: v, label: v === 0 ? "0 dB" : `−${-v}` }));
    case "pan":
      return [
        { value: 1, label: "R" },
        { value: 0, label: "C" },
        { value: -1, label: "L" },
      ];
    case "own": {
      const def = ownDef(song, k.insert, k.param);
      if (!def) return [];
      const mid = fromFraction(song, key)(0.5);
      return [def.max, mid, def.min].map((v) => ({ value: v, label: paramText(def, v, lang) }));
    }
    default:
      return [1, 0.5, 0].map((v) => ({ value: v, label: laneValueText(song, key, v, lang, owner) }));
  }
}

/** A tick on the grid of the arrangement (a sixteenth), or free with Alt. */
export function snapTick(tick: number, free: boolean): number {
  if (free) return Math.max(0, Math.round(tick));
  const step = PPQ / 4;
  return Math.max(0, Math.round(tick / step) * step);
}

/** The point under the mouse (within `radius` pixels), by index; -1 if none. */
export function pointAt(points: readonly AutoPoint[], x: (tick: number) => number, y: (v: number) => number, mx: number, my: number, radius = 6): number {
  let best = -1;
  let bestD = radius * radius;
  points.forEach((p, i) => {
    const d = (x(p.tick) - mx) ** 2 + (y(p.value) - my) ** 2;
    if (d <= bestD) {
      bestD = d;
      best = i;
    }
  });
  return best;
}

/**
 * A pencil stroke: the lane's points outside the stroke stay, the stroke's replace what was
 * under it. The stroke is the samples the mouse went through (one per sixteenth), or, with Shift, a
 * straight line from where it started to where it ended.
 */
export function drawStroke(points: readonly AutoPoint[], stroke: readonly AutoPoint[]): AutoPoint[] {
  if (stroke.length === 0) return [...points];
  const ticks = stroke.map((p) => p.tick);
  const from = Math.min(...ticks);
  const to = Math.max(...ticks);
  const byTick = new Map<number, number>();
  for (const p of points) if (p.tick < from || p.tick > to) byTick.set(p.tick, p.value);
  for (const p of stroke) byTick.set(p.tick, p.value);
  return simplify([...byTick.entries()].sort((a, b) => a[0] - b[0]).map(([tick, value]) => ({ tick, value })));
}

/** An eraser stroke from one tick to another: the points between them go. */
export function eraseBetween(points: readonly AutoPoint[], a: number, b: number): AutoPoint[] {
  const lo = Math.min(a, b);
  const hi = Math.max(a, b);
  return points.filter((p) => p.tick < lo || p.tick > hi);
}

/** A point moved to a new place, kept between its neighbours (a lane never folds back on itself). */
export function movePoint(points: readonly AutoPoint[], index: number, tick: number, value: number): AutoPoint[] {
  const prev = points[index - 1];
  const next = points[index + 1];
  const t = Math.max(prev ? prev.tick + 1 : 0, Math.min(next ? next.tick - 1 : Number.MAX_SAFE_INTEGER, tick));
  return points.map((p, i) => (i === index ? { tick: t, value } : p));
}

/** A point added where the user clicked (replacing one on that very tick). */
export function addPoint(points: readonly AutoPoint[], tick: number, value: number): { points: AutoPoint[]; index: number } {
  const out = points.filter((p) => p.tick !== tick);
  out.push({ tick, value });
  out.sort((a, b) => a.tick - b.tick);
  return { points: out, index: out.findIndex((p) => p.tick === tick) };
}
