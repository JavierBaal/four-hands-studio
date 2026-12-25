/**
 * Drawing a curve (FX4, 25/12/2026; docs/design.md, "The Curves window"): what each gesture does to
 * its points, without the screen. Every function gives a new list, which the core accepts as it is
 * (cleanCurve): in order, inside its range and with at most two points at the same place.
 *
 * A curve repeats: what follows its last point is its first one, one length later (curveAt).
 */
import { CURVE_SHAPES, MAX_CURVE_POINTS, MAX_CURVE_TIMES, curveAt, isBent, isCounted, shapeAmount, type CurvePoint, type CurveShape } from "@fourhands/core";

export type Points = readonly CurvePoint[];

const EPS = 1e-9;
const same = (a: number, b: number) => Math.abs(a - b) < EPS;
const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));
const shapeOf = (p: CurvePoint): CurveShape => p.shape ?? "line";
const at = (points: Points, x: number) => points.filter((p) => same(p.x, x)).length;

/** To the grid of the window: `parts` of the curve. */
export const snapTo = (x: number, parts: number) => clamp(Math.round(x * parts) / parts, 0, 1);

/** A new point; in a stretch that holds, it holds too. Null if there is no room for it. */
export function addPoint(points: Points, x: number, y: number): { points: CurvePoint[]; index: number } | null {
  if (points.length >= MAX_CURVE_POINTS || at(points, x) >= 2) return null;
  const next = points.findIndex((p) => p.x > x);
  const index = next < 0 ? points.length : next;
  const before = points[index - 1] ?? points[points.length - 1];
  const point: CurvePoint = { x, y, ...(before?.shape === "hold" ? { shape: "hold" as const } : {}) };
  return { points: [...points.slice(0, index), point, ...points.slice(index)], index };
}

/** A point elsewhere, between its two neighbours. */
export function movePoint(points: Points, index: number, x: number, y: number): CurvePoint[] {
  const others = points.filter((_, i) => i !== index);
  let to = clamp(x, points[index - 1]?.x ?? 0, points[index + 1]?.x ?? 1);
  if (at(others, to) >= 2) to = points[index]!.x;
  return points.map((p, i) => (i === index ? { ...p, x: to, y } : p));
}

/** One point less; the last one stays (a curve without points is «no curve»). */
export function removePoint(points: Points, index: number): CurvePoint[] {
  return points.length > 1 ? points.filter((_, i) => i !== index) : [...points];
}

/** The way to the next point: another shape, with its usual bend or times. */
export function setShape(points: Points, index: number, shape: CurveShape): CurvePoint[] {
  return points.map((p, i) => {
    if (i !== index) return p;
    const amount = shapeAmount(shape);
    return { x: p.x, y: p.y, ...(shape === "line" ? {} : { shape }), ...(amount === undefined ? {} : { amount }) };
  });
}

/** How much it bends, or how many times. A bend of 0 is a straight line. */
export function setAmount(points: Points, index: number, value: number): CurvePoint[] {
  return points.map((p, i) => {
    if (i !== index) return p;
    if (isCounted(p.shape)) return { ...p, amount: clamp(Math.round(value), 1, MAX_CURVE_TIMES) };
    const amount = clamp(Math.round(value * 10) / 10, -100, 100);
    if (p.shape === undefined || p.shape === "curve") return amount === 0 ? { x: p.x, y: p.y } : { x: p.x, y: p.y, shape: "curve", amount };
    return isBent(p.shape) ? { ...p, amount } : p;
  });
}

/** What the small point of a stretch does when it is dragged `up` pixels from where it was `start`. */
export function bendBy(points: Points, index: number, start: number, up: number): CurvePoint[] {
  const a = points[index]!;
  const b = points[index + 1];
  if (!b) return [...points];
  if (isCounted(a.shape)) return setAmount(points, index, start + up / 12);
  // Upwards always lifts the line, whether it rises or falls.
  return setAmount(points, index, Math.round(start - up * (b.y > a.y ? 1 : -1) * 0.6));
}

/** Where the small point of a stretch is (null: nothing to bend, or no room to show it). */
export function bendPlace(points: Points, index: number): { x: number; y: number } | null {
  const a = points[index];
  const b = points[index + 1];
  if (!a || !b || b.x - a.x < 0.02) return null;
  const shape = shapeOf(a);
  if (shape === "hold" || shape === "sine") return null;
  if (isCounted(shape)) return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
  if (a.y === b.y) return null;
  const x = a.x + (b.x - a.x) * (shape === "s" ? 0.25 : 0.5);
  return { x, y: curveAt(points, x) };
}

/**
 * The pencil: one cell of the grid, flat at `y`. What is on both sides stays as it was, so a cut
 * painted on a ramp leaves the ramp before it and after it.
 */
export function paintCell(points: Points, parts: number, cell: number, y: number): { points: CurvePoint[]; index: number } | null {
  const a = cell / parts;
  const b = (cell + 1) / parts;
  const next: CurvePoint[] = points.filter((p) => p.x < a - EPS || p.x >= b - EPS).map((p) => ({ ...p }));
  const carries = (x: number): CurvePoint => {
    const source = [...points].reverse().find((p) => p.x <= x + EPS) ?? points[points.length - 1]!;
    return { x, y: curveAt(points, x), ...(source.shape === "hold" ? { shape: "hold" as const } : {}) };
  };
  // After it: the value it had there. At the end of the curve, that is where it starts again.
  const end = cell + 1 === parts ? (at(next, 1) ? null : 0) : b;
  if (end !== null && !at(next, end) && !(end === 0 && cell === 0)) next.push(carries(end));
  // Before it: the way that came to this cell still ends where it did.
  const came = curveAt(points, cell === 0 ? 1 : a, true);
  const lead = [...points].reverse().find((p) => p.x < (cell === 0 ? 1 : a) - EPS) ?? points[points.length - 1]!;
  const held = shapeOf(lead) === "hold" && (cell === 0 || lead.x < a);
  if (!held && !same(came, y) && !at(next, cell === 0 ? 1 : a)) next.push({ x: cell === 0 ? 1 : a, y: came });
  next.push({ x: a, y, shape: "hold" });
  // In order; at the same place, the painted one goes last (it was pushed last, and the sort is stable).
  next.sort((p, q) => (same(p.x, q.x) ? 0 : p.x - q.x));
  if (next.length > MAX_CURVE_POINTS) return null;
  return { points: next, index: next.map((p) => same(p.x, a)).lastIndexOf(true) };
}

/** Upside down. */
export const flipVertical = (points: Points, top: number): CurvePoint[] => points.map((p) => ({ ...p, y: top - p.y }));

/** Backwards. */
export function flipHorizontal(points: Points): CurvePoint[] {
  const n = points.length;
  // A curve that starts at 0 and has no point at its end meets itself at 0: it stays there.
  const seam = points[0]!.x === 0 && points[n - 1]!.x !== 1;
  const length = (i: number) => (points[(i + 1) % n]!.x + (i === n - 1 ? 1 : 0)) - points[i]!.x;
  const starts: CurvePoint[] = [];
  const rest: CurvePoint[] = [];
  for (let i = n - 1; i >= 0; i--) {
    const p = points[i]!;
    const x = p.x === 0 && seam ? 0 : 1 - p.x;
    const into = p.x === 0 && seam ? starts : rest;
    const j = (i - 1 + n) % n;
    const came = length(j) > 0 ? shapeOf(points[j]!) : "line";
    if (came === "hold") {
      // What held until this point now starts here; a way that ends here still ends where it did.
      if (length(i) > 0 && shapeOf(p) !== "hold" && p.y !== points[j]!.y) into.push({ x, y: p.y });
      into.push({ x, y: points[j]!.y, shape: "hold" });
    } else {
      const amount = points[j]!.amount;
      into.push({ x, y: p.y, ...(came === "line" ? {} : { shape: came }), ...(came === "line" || amount === undefined ? {} : { amount: came === "curve" ? -amount : amount }) });
    }
  }
  const out = [...starts, ...rest];
  // What holds until the end needs no point there.
  const end = out[out.length - 1]!;
  const last = out[out.length - 2];
  if (last?.shape === "hold" && end.x === 1 && end.y === last.y) out.pop();
  return out;
}

/** The same drawing twice in the same time. Null if it does not fit. */
export function twice(points: Points): CurvePoint[] | null {
  const left = points.map((p) => ({ ...p, x: p.x / 2 }));
  const right = points.map((p) => ({ ...p, x: p.x / 2 + 0.5 }));
  const middle = [...left.filter((p) => p.x === 0.5), ...right.filter((p) => p.x === 0.5)];
  const first = middle[0];
  const last = middle[middle.length - 1];
  const joint = !first || !last ? [] : first === last || first.y === last.y ? [last] : [{ x: first.x, y: first.y }, last];
  const out = [...left.filter((p) => p.x < 0.5), ...joint, ...right.filter((p) => p.x > 0.5)];
  return out.length > MAX_CURVE_POINTS ? null : out;
}

/** What someone types for a place: "3/8", "0,25" or "25 %". Null if it is not one. */
export function parsePlace(text: string): number | null {
  const t = text.trim().replace(",", ".");
  const m = /^(\d*\.?\d+)\s*(?:\/\s*(\d*\.?\d+)|(%))?$/.exec(t);
  if (!m) return null;
  const v = m[2] ? Number(m[1]) / Number(m[2]) : m[3] ? Number(m[1]) / 100 : Number(m[1]);
  return Number.isFinite(v) && v >= 0 && v <= 1 ? v : null;
}

export const SHAPES = CURVE_SHAPES;
