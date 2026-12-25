/**
 * Curves (FX3, 24/12/2026; docs/architecture.md, the model): the «Curves» effect moves the time, the
 * bits, a distortion, a filter, a noise, the volume, the width and the pan (FX5) of what goes through
 * it with drawn curves that repeat with the bars. Here they are data and text; the engine makes the sound (engine/src/Curves.cpp).
 *
 * A curve is a list of points. Each has its place inside the curve (`x`, 0 to 1), its height (`y`)
 * and the shape of the way to the next point. How long the curve lasts is a parameter of the effect
 * ("Volume every: 1/4"), so the same drawing works at any length and its length can be automated.
 *
 * As text, the way the AI writes and reads them: "0 0% curve 5, 3/4 100%, 1 100%".
 */
import { CommandError } from "./document.js";

/**
 * FX5: the bands a curve acts on; the rest of the sound goes past it untouched. The engine keeps the
 * same order (engine/src/Curves.cpp, kBands).
 */
export const CURVE_BANDS = [
  { id: "all", es: "Todo", en: "All" },
  { id: "low", es: "Graves", en: "Low" },
  { id: "mid", es: "Medios", en: "Mid" },
  { id: "high", es: "Agudos", en: "High" },
  { id: "low + mid", es: "Graves + medios", en: "Low + mid" },
  { id: "low + high", es: "Graves + agudos", en: "Low + high" },
  { id: "mid + high", es: "Medios + agudos", en: "Mid + high" },
];
/** For each of CURVE_BANDS, whether it takes the lows, the mids and the highs. */
const TAKES = CURVE_BANDS.map((b) => ["low", "mid", "high"].map((x) => b.id === "all" || b.id.split(" + ").includes(x)));
export const bandsOf = (index: number): boolean[] => TAKES[Math.round(index)] ?? TAKES[0]!;
/** The choice that takes just these; none is all of them (a curve that acts nowhere is no use). */
export const bandsIndex = (on: readonly boolean[]): number => Math.max(0, TAKES.findIndex((t) => t.every((x, i) => x === on[i])));

/** "low", "mid, high", "graves y medios", "all": a choice of bands as people write it. */
export function parseBands(text: string): number | null {
  const names: Record<string, number> = { low: 0, lows: 0, graves: 0, grave: 0, mid: 1, mids: 1, medios: 1, medio: 1, high: 2, highs: 2, agudos: 2, agudo: 2 };
  const t = text.trim().toLowerCase();
  if (["all", "todo", "todas", "full"].includes(t)) return 0;
  const on = [false, false, false];
  for (const part of t.split(/\s*(?:,|\+|&|\band\b|\by\b)\s*/).filter(Boolean)) {
    if (!(part in names)) return null;
    on[names[part]!] = true;
  }
  return on.some(Boolean) ? bandsIndex(on) : null;
}

/**
 * What a curve moves, in the order the sound goes through them. The width goes before the pan: after
 * it, closing the width would undo the pan.
 */
export const CURVE_MODULES = ["time", "bits", "distortion", "filter", "noise", "volume", "width", "pan"] as const;
export type CurveModule = (typeof CURVE_MODULES)[number];

/**
 * The way from a point to the next. `curve` and `s` bend by `amount` (−100 to 100: positive starts
 * slow and ends fast); `pulse`, `wave` and `stairs` repeat or step `amount` times on the way.
 */
export const CURVE_SHAPES = ["line", "curve", "s", "sine", "hold", "pulse", "wave", "stairs"] as const;
export type CurveShape = (typeof CURVE_SHAPES)[number];

export interface CurvePoint {
  /** Its place in the curve, 0 to 1. */
  x: number;
  /** Its height: 0 to 1 (the time curve, 0 to 2: how far back it listens, in lengths of the curve). */
  y: number;
  /** Absent: a straight line. */
  shape?: Exclude<CurveShape, "line">;
  /** The bend, or how many times (see CURVE_SHAPES). */
  amount?: number;
}

export type Curves = Partial<Record<CurveModule, CurvePoint[]>>;

export const MAX_CURVE_POINTS = 64;
export const MAX_CURVE_TIMES = 32;
/** The highest value of each curve (1 is 100 %). */
export const CURVE_TOP: Record<CurveModule, number> = { time: 2, bits: 1, distortion: 1, filter: 1, noise: 1, volume: 1, width: 1, pan: 1 };
/** Curves whose middle is the sound as it came: 0 % is all left or mono, 100 % all right or very wide. */
export const isCentred = (module: CurveModule): boolean => module === "pan" || module === "width";

const BENT = (s: CurveShape) => s === "curve" || s === "s";
const COUNTED = (s: CurveShape) => s === "pulse" || s === "wave" || s === "stairs";
/** What a shape takes when the amount is not written. */
const DEFAULT_AMOUNT: Partial<Record<CurveShape, number>> = { curve: 30, s: 30, pulse: 4, wave: 4, stairs: 4 };

export class CurveError extends CommandError {}

/**
 * How long a curve lasts, shortest first. `beats` in quarter notes; `bars` in bars of the song. The
 * engine keeps the same list in the same order (engine/src/Curves.cpp, kLengths).
 */
export const CURVE_LENGTHS: ReadonlyArray<{ id: string; beats?: number; bars?: number; es: string; en: string }> = [
  { id: "1/64", beats: 0.0625, es: "Semifusa", en: "1/64" },
  { id: "1/32", beats: 0.125, es: "Fusa", en: "1/32" },
  { id: "1/16T", beats: 1 / 6, es: "Tresillo de semicorchea", en: "1/16 triplet" },
  { id: "1/16", beats: 0.25, es: "Semicorchea", en: "1/16" },
  { id: "1/8T", beats: 1 / 3, es: "Tresillo de corchea", en: "1/8 triplet" },
  { id: "1/8", beats: 0.5, es: "Corchea", en: "1/8" },
  { id: "1/8D", beats: 0.75, es: "Corchea con puntillo", en: "1/8 dotted" },
  { id: "1/4T", beats: 2 / 3, es: "Tresillo de negra", en: "1/4 triplet" },
  { id: "1/4", beats: 1, es: "Negra", en: "1/4" },
  { id: "1/4D", beats: 1.5, es: "Negra con puntillo", en: "1/4 dotted" },
  { id: "1/2", beats: 2, es: "Blanca", en: "1/2" },
  { id: "1b", bars: 1, es: "1 compás", en: "1 bar" },
  { id: "2b", bars: 2, es: "2 compases", en: "2 bars" },
  { id: "4b", bars: 4, es: "4 compases", en: "4 bars" },
  { id: "8b", bars: 8, es: "8 compases", en: "8 bars" },
];
/** The time curve listens back up to twice its length: two bars at most. */
export const TIME_LENGTHS = CURVE_LENGTHS.slice(0, CURVE_LENGTHS.findIndex((l) => l.id === "2b") + 1);
export const curveLength = (id: string) => CURVE_LENGTHS.findIndex((l) => l.id === id);

// ---------------------------------------------------------------------------
// Ready-made shapes, by name

const steps = (n: number): CurvePoint[] => Array.from({ length: n }, (_, i) => ({ x: i / n, y: i / n, shape: "hold" as const }));

/** `n` hits, each louder than the last and dying away before the next. */
const risingHits = (n: number): CurvePoint[] => Array.from({ length: n }, (_, i): CurvePoint[] => [{ x: i / n, y: (i + 1) / n, shape: "curve", amount: -9 }, { x: (i + 1) / n, y: 0 }]).flat();

/** Curves with a name, to start from: they are written as points, which can be changed afterwards. */
export const CURVE_PRESETS: ReadonlyArray<{ module: CurveModule; name: string; es: string; what: string; points: CurvePoint[] }> = [
  { module: "volume", name: "pump", es: "bombeo", what: "drops on the beat and comes back", points: [{ x: 0, y: 0, shape: "curve", amount: 5 }, { x: 0.75, y: 1 }, { x: 1, y: 1 }] },
  { module: "volume", name: "gate", es: "puerta", what: "sounds the first half, silent the second", points: [{ x: 0, y: 1, shape: "hold" }, { x: 0.5, y: 0, shape: "hold" }] },
  { module: "volume", name: "rise", es: "sube", what: "from silence up", points: [{ x: 0, y: 0 }, { x: 1, y: 1 }] },
  { module: "volume", name: "fall", es: "baja", what: "down to silence", points: [{ x: 0, y: 1 }, { x: 1, y: 0 }] },
  { module: "bits", name: "hit", es: "golpe", what: "broken on the beat, clean before the next", points: [{ x: 0, y: 1, shape: "curve", amount: -9 }, { x: 1, y: 0 }] },
  { module: "bits", name: "break down", es: "se rompe", what: "more and more broken", points: [{ x: 0, y: 0 }, { x: 1, y: 1 }] },
  { module: "bits", name: "on and off", es: "alterna", what: "broken the first half, clean the second", points: [{ x: 0, y: 1, shape: "hold" }, { x: 0.5, y: 0, shape: "hold" }] },
  { module: "bits", name: "steady", es: "fija", what: "always all of it", points: [{ x: 0, y: 1, shape: "hold" }] },
  { module: "noise", name: "breath", es: "soplo", what: "a puff on the beat", points: [{ x: 0, y: 1, shape: "curve", amount: -9 }, { x: 1, y: 0 }] },
  { module: "noise", name: "rise", es: "sube", what: "from nothing up", points: [{ x: 0, y: 0 }, { x: 1, y: 1 }] },
  { module: "noise", name: "rising hits", es: "sube a golpes", what: "eight puffs, each louder", points: risingHits(8) },
  { module: "noise", name: "steady", es: "fija", what: "always all of it", points: [{ x: 0, y: 1, shape: "hold" }] },
  { module: "width", name: "open", es: "se abre", what: "from mono to very wide", points: [{ x: 0, y: 0, shape: "sine" }, { x: 0.75, y: 1, shape: "hold" }] },
  { module: "width", name: "close", es: "se cierra", what: "from very wide to mono", points: [{ x: 0, y: 1 }, { x: 1, y: 0 }] },
  { module: "width", name: "breathe", es: "respira", what: "opens and comes back to how it was", points: [{ x: 0, y: 0.5, shape: "sine" }, { x: 0.5, y: 1, shape: "sine" }, { x: 1, y: 0.5 }] },
  { module: "width", name: "wide", es: "ancha", what: "always very wide", points: [{ x: 0, y: 1, shape: "hold" }] },
  { module: "pan", name: "sway", es: "paseo", what: "left, right and back", points: [{ x: 0, y: 0, shape: "sine" }, { x: 0.5, y: 1, shape: "sine" }, { x: 1, y: 0 }] },
  { module: "pan", name: "side to side", es: "lado a lado", what: "right the first half, left the second", points: [{ x: 0, y: 1, shape: "hold" }, { x: 0.5, y: 0, shape: "hold" }] },
  { module: "pan", name: "cross", es: "cruza", what: "from left to right", points: [{ x: 0, y: 0 }, { x: 1, y: 1 }] },
  { module: "pan", name: "drift away", es: "se va a un lado", what: "from the centre to the right", points: [{ x: 0, y: 0.5 }, { x: 1, y: 1 }] },
  { module: "distortion", name: "hit", es: "golpe", what: "dirty on the beat, clean before the next", points: [{ x: 0, y: 1, shape: "curve", amount: -9 }, { x: 1, y: 0 }] },
  { module: "distortion", name: "rise", es: "sube", what: "dirtier and dirtier", points: [{ x: 0, y: 0 }, { x: 1, y: 1 }] },
  { module: "distortion", name: "on and off", es: "alterna", what: "dirty the first half, clean the second", points: [{ x: 0, y: 1, shape: "hold" }, { x: 0.5, y: 0, shape: "hold" }] },
  { module: "distortion", name: "steady", es: "fija", what: "always all of it", points: [{ x: 0, y: 1, shape: "hold" }] },
  { module: "filter", name: "open", es: "se abre", what: "from closed to open", points: [{ x: 0, y: 0 }, { x: 1, y: 1 }] },
  { module: "filter", name: "close", es: "se cierra", what: "from open to closed", points: [{ x: 0, y: 1 }, { x: 1, y: 0 }] },
  { module: "filter", name: "open and close", es: "se abre y se cierra", what: "opens and closes again", points: [{ x: 0, y: 0, shape: "sine" }, { x: 0.5, y: 1, shape: "sine" }, { x: 1, y: 0 }] },
  { module: "time", name: "tape stop", es: "frenada de cinta", what: "slows down to a stop", points: [{ x: 0, y: 0, shape: "curve", amount: 14 }, { x: 1, y: 0.5 }] },
  { module: "time", name: "half-time", es: "media velocidad", what: "half the speed, an octave down", points: [{ x: 0, y: 0 }, { x: 1, y: 0.5 }] },
  { module: "time", name: "reverse", es: "al revés", what: "what has just sounded, backwards", points: [{ x: 0, y: 0 }, { x: 1, y: 2 }] },
];

// ---------------------------------------------------------------------------
// Reading a curve at any place (to draw it; the engine has its own, engine/src/Curve.h)

/** How much of the way to the next point is done (0 to 1) when `t` of the distance is. */
export function curveEase(shape: CurveShape, amount: number, t: number): number {
  const power = 1.1 ** (Math.abs(amount) / 2);
  const bend = (u: number) => (amount >= 0 ? u ** power : 1 - (1 - u) ** power);
  switch (shape) {
    case "line":
      return t;
    case "curve":
      return bend(t);
    case "s":
      return t < 0.5 ? bend(2 * t) / 2 : 1 - bend(2 - 2 * t) / 2;
    case "sine":
      return (1 - Math.cos(Math.PI * t)) / 2;
    case "hold":
      return 0;
    case "pulse":
      return (t * amount) % 1 < 0.5 ? 0 : 1;
    case "wave":
      return (1 - Math.cos(Math.PI * t * (2 * amount - 1))) / 2;
    case "stairs":
      return amount < 2 ? 0 : Math.min(Math.floor(t * amount), amount - 1) / (amount - 1);
  }
}

/**
 * The height of a curve at `x`. A curve repeats, so after its last point comes the first again and
 * before the first, the last. Where two points share a place it jumps: there it gives the value
 * after the jump, or with `before` the one it comes from.
 */
export function curveAt(points: readonly CurvePoint[], x: number, before = false): number {
  const n = points.length;
  if (n === 0) return 0;
  let i = n - 1;
  while (i >= 0 && (before ? points[i]!.x >= x : points[i]!.x > x)) i--;
  const a = points[i < 0 ? n - 1 : i]!;
  const b = points[(i + 1) % n]!;
  const from = i < 0 ? a.x - 1 : a.x;
  const to = i === n - 1 ? b.x + 1 : b.x;
  if (to <= from) return before ? b.y : a.y;
  return a.y + curveEase(a.shape ?? "line", a.amount ?? 0, (x - from) / (to - from)) * (b.y - a.y);
}

/** What a shape takes when it is chosen: its usual bend or times (none for the others). */
export const shapeAmount = (shape: CurveShape): number | undefined => DEFAULT_AMOUNT[shape];
export const isBent = (shape: CurveShape | undefined) => shape !== undefined && BENT(shape);
export const isCounted = (shape: CurveShape | undefined) => shape !== undefined && COUNTED(shape);

/** The curves with a name of a module, as a menu shows them (the repeats of the time curve too). */
export function curvePresets(module: CurveModule, lang: "es" | "en"): Array<{ name: string; points: CurvePoint[] }> {
  const named = CURVE_PRESETS.filter((p) => p.module === module).map((p) => ({ name: lang === "es" ? p.es : p.name, points: structuredClone(p.points) }));
  return module === "time" ? [...named, ...[4, 8].map((n) => ({ name: `${lang === "es" ? "repetición" : "repeat"} ${n}`, points: steps(n) }))] : named;
}

// ---------------------------------------------------------------------------
// Checking

/** The points as the song keeps them: inside their range, in order, without what says nothing. */
export function cleanCurve(module: CurveModule, points: readonly CurvePoint[]): CurvePoint[] {
  const fail = (why: string): never => {
    throw new CurveError(`The ${module} curve ${why}`);
  };
  if (points.length > MAX_CURVE_POINTS) fail(`has ${points.length} points: ${MAX_CURVE_POINTS} at most`);
  const out: CurvePoint[] = [];
  for (const p of points) {
    if (!(p.x >= 0 && p.x <= 1)) fail(`has a point at ${p.x}: they go from 0 (its start) to 1 (its end)`);
    if (!(p.y >= 0 && p.y <= CURVE_TOP[module])) fail(`has a value of ${pct(p.y)}: it goes from 0% to ${pct(CURVE_TOP[module])}`);
    const last = out[out.length - 1];
    if (last && p.x < last.x) fail("has its points out of order");
    if (out.length > 1 && out[out.length - 2]!.x === p.x) fail(`has three points at ${curvePlace(p.x)}: two make a jump`);
    const next: CurvePoint = { x: p.x, y: p.y };
    if (p.shape) {
      if (!CURVE_SHAPES.includes(p.shape)) fail(`has an unknown shape: ${String(p.shape)}`);
      next.shape = p.shape;
      if (BENT(p.shape) || COUNTED(p.shape)) {
        const amount = p.amount ?? DEFAULT_AMOUNT[p.shape]!;
        if (BENT(p.shape) && !(Number.isFinite(amount) && Math.abs(amount) <= 100)) fail(`bends ${amount}: from -100 to 100`);
        if (COUNTED(p.shape) && !(Number.isInteger(amount) && amount >= 1 && amount <= MAX_CURVE_TIMES)) fail(`has '${p.shape} ${amount}': a whole number from 1 to ${MAX_CURVE_TIMES}`);
        next.amount = amount;
      }
    }
    out.push(next);
  }
  return out;
}

// ---------------------------------------------------------------------------
// Text

const pct = (y: number) => `${Number((y * 100).toFixed(2))}%`;

/** A place as people count it: "3/16" when it is a small fraction, else "0.3725". */
export function curvePlace(x: number): string {
  if (x === 0 || x === 1) return String(x);
  for (let d = 2; d <= 96; d++) {
    const n = Math.round(x * d);
    if (n > 0 && n < d && Math.abs(x - n / d) < 1e-9) return `${n}/${d}`;
  }
  return String(Number(x.toFixed(6)));
}

const samePoints = (a: readonly CurvePoint[], b: readonly CurvePoint[]) => JSON.stringify(a) === JSON.stringify(b);

/** A curve as text: "0 0% curve 5, 3/4 100%, 1 100%". */
export function curvePointsText(points: readonly CurvePoint[]): string {
  return points.map((p) => [curvePlace(p.x), pct(p.y), ...(p.shape ? [p.shape] : []), ...(p.amount !== undefined ? [String(p.amount)] : [])].join(" ")).join(", ");
}

/** The name of a ready-made curve it still is, or null. */
export function curvePreset(module: CurveModule, points: readonly CurvePoint[], lang: "es" | "en" = "en"): string | null {
  const known = CURVE_PRESETS.find((p) => p.module === module && samePoints(p.points, points));
  if (known) return lang === "es" ? known.es : known.name;
  if (module === "time" && points.length >= 2 && samePoints(points, steps(points.length))) return `${lang === "es" ? "repetición" : "repeat"} ${points.length}`;
  return null;
}

/** What the AI can write for a curve besides points. */
export function presetNames(module: CurveModule): string {
  return [...CURVE_PRESETS.filter((p) => p.module === module).map((p) => `'${p.name}' (${p.what})`), ...(module === "time" ? ["'repeat 4' (its first quarter, four times)"] : [])].join(", ");
}

const fraction = (text: string): number => {
  const m = /^(\d+(?:\.\d+)?)(?:\/(\d+(?:\.\d+)?)|(%))?$/.exec(text);
  return !m ? NaN : m[2] ? Number(m[1]) / Number(m[2]) : m[3] ? Number(m[1]) / 100 : Number(m[1]);
};

/**
 * Reads a curve: a ready-made one by its name, or points separated by commas, "place value shape":
 * the place inside the curve ("0", "3/16", "0.25", "25%"), the value in %, and the shape of the way
 * to the next point ("line" if left out). "none" is no curve: an empty list.
 */
export function parseCurve(module: CurveModule, text: string): CurvePoint[] {
  const t = text.trim().toLowerCase().replace(/\s+/g, " ").replace(/^["']|["']$/g, "");
  if (["none", "off", "no", "clear"].includes(t)) return [];
  const known = CURVE_PRESETS.find((p) => p.module === module && (p.name === t || p.es === t));
  if (known) return structuredClone(known.points);
  const repeat = /^(?:repeat|repetición) (\d+)$/.exec(t);
  if (repeat && module === "time") {
    const n = Number(repeat[1]);
    if (n < 2 || n > MAX_CURVE_TIMES) throw new CurveError(`'repeat ${n}': from 2 to ${MAX_CURVE_TIMES} times`);
    return steps(n);
  }
  const points = t.split(",").map((part): CurvePoint => {
    const bad = (): never => {
      throw new CurveError(`'${part.trim()}' is not a point of the ${module} curve. Points go 'place value shape' (e.g. '0 0% curve 5, 3/4 100%, 1 100%'), or use a ready-made one: ${presetNames(module)}`);
    };
    const m = /^(\S+) (\d+(?:\.\d+)?) ?%?(?: ([a-z]+)(?: ?(-?\d+(?:\.\d+)?))?)?$/.exec(part.trim());
    if (!m) return bad();
    const x = fraction(m[1]!);
    if (!Number.isFinite(x)) return bad();
    const point: CurvePoint = { x, y: Number(m[2]) / 100 };
    const shape = m[3] as CurveShape | undefined;
    if (shape !== undefined && !CURVE_SHAPES.includes(shape)) throw new CurveError(`'${shape}' is not a shape: ${CURVE_SHAPES.join(", ")}`);
    if (shape && shape !== "line") {
      point.shape = shape;
      if (m[4] !== undefined && (BENT(shape) || COUNTED(shape))) point.amount = Number(m[4]);
    }
    return point;
  });
  return cleanCurve(module, points);
}

/** A curve for the engine: rows of [x, y, shape (its place in CURVE_SHAPES), amount]. */
export function curveRows(points: readonly CurvePoint[]): number[][] {
  return points.map((p) => [p.x, p.y, CURVE_SHAPES.indexOf(p.shape ?? "line"), p.amount ?? 0]);
}
