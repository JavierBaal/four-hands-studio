/**
 * From the grouper's answers to tracks, each with its instrument (A5b, step 4; dettato's
 * `grouper/decode.py`): in every window the notes that sound alike are put together, the groups
 * are followed from window to window and then joined across the recording, groups too small to
 * trust go to the one they resemble, and each group is named by all of its notes at once.
 */
import { argmax, clamp, erf, lowerBound } from "./numbers.js";
import { centrality, SCALARS, type Answers, type NoteFeatures, type Table } from "./grouper.js";
import { credit, INSTRUMENTS } from "./instruments.js";

/** How different two notes of a window may be and still go together… */
const NEAR = 0.1;
/** …and two groups of the whole recording. */
const NEAR_GROUPS = 0.4;
/** How much the instrument odds count beside the place. */
const KINDS_WEIGHT = 0.5;
/** Notes a group needs to stand on its own. */
const MIN_NOTES = 30;
const PASSES = 2;
/** A group with less than this share of the notes has to be clearly another instrument to stay. */
const SMALL_SHARE = 0.25;
const SMALL_DISTANCE = 0.3;
/** In a very long recording only this many groups join freely. */
const FREE_GROUPS = 600;
/** Two notes of a pitch this close in one track are one note. */
const SAME_NOTE = 0.03;

/** A layer of the small network that names a track. */
export interface Layer {
  rows: number;
  columns: number;
  /** Row by row. */
  weights: Float32Array;
  bias: Float32Array;
}

export interface InstrumentTrack {
  /** Place in `INSTRUMENTS`. */
  instrument: number;
  notes: Array<{ pitch: number; start: number; end: number; velocity: number }>;
}

/** The rows of a table, each scaled to length one. */
function units(t: Table): Table {
  const data = Float64Array.from(t.data);
  for (let i = 0; i < data.length; i += t.width) {
    let s = 0;
    for (let k = 0; k < t.width; k++) s += data[i + k]! ** 2;
    s = Math.max(Math.sqrt(s), 1e-9);
    for (let k = 0; k < t.width; k++) data[i + k] = data[i + k]! / s;
  }
  return { width: t.width, data };
}

function dot(a: Table, i: number, b: Table, j: number): number {
  let s = 0;
  for (let k = 0, x = i * a.width, y = j * b.width; k < a.width; k++) s += a.data[x + k]! * b.data[y + k]!;
  return s;
}

/** The sum (or mean) of the rows of each group. */
function gather(t: Table, groups: ArrayLike<number>, count: number, mean = false): Table {
  const data = new Float64Array(count * t.width);
  const size = new Float64Array(count);
  for (let i = 0; i < groups.length; i++) {
    const g = groups[i]!;
    size[g] = size[g]! + 1;
    for (let k = 0; k < t.width; k++) data[g * t.width + k] = data[g * t.width + k]! + t.data[i * t.width + k]!;
  }
  if (mean) for (let g = 0; g < count; g++) for (let k = 0; k < t.width; k++) data[g * t.width + k] = data[g * t.width + k]! / Math.max(size[g]!, 1);
  return { width: t.width, data };
}

/** Group numbers from 0 without gaps, in their order. */
function compact(groups: ArrayLike<number>): { of: number[]; count: number } {
  const ids = [...new Set(Array.from(groups))].sort((a, b) => a - b);
  const at = new Map(ids.map((id, i) => [id, i]));
  return { of: Array.from(groups, (g) => at.get(g)!), count: ids.length };
}

const sizes = (groups: ArrayLike<number>, count: number): number[] => {
  const out = new Array<number>(count).fill(0);
  for (let i = 0; i < groups.length; i++) out[groups[i]!]!++;
  return out;
};

/**
 * Joins the two nearest groups, again and again, until the nearest are farther than `limit`; the
 * distance between two groups is the mean one between their members. Each group remembers its
 * nearest, so a join only looks again where it has to. Gives a group per item.
 */
export function joinNearest(distances: Float64Array, weight: ArrayLike<number>, limit: number): number[] {
  const n = weight.length;
  const d = distances;
  const size = Float64Array.from(weight);
  const alive = new Uint8Array(n).fill(1);
  const near = new Int32Array(n).fill(-1);
  const label = Array.from({ length: n }, (_, i) => i);
  const look = (i: number) => {
    let best = -1;
    for (let j = 0; j < n; j++) if (j !== i && alive[j] && (best < 0 || d[i * n + j]! < d[i * n + best]!)) best = j;
    near[i] = best;
  };
  for (let i = 0; i < n; i++) look(i);
  for (;;) {
    let i = -1;
    for (let k = 0; k < n; k++) if (alive[k] && near[k]! >= 0 && (i < 0 || d[k * n + near[k]!]! < d[i * n + near[i]!]!)) i = k;
    if (i < 0) break;
    let j = near[i]!;
    if (!(d[i * n + j]! <= limit)) break;
    if (j < i) [i, j] = [j, i];
    const si = size[i]!;
    const sj = size[j]!;
    for (let k = 0; k < n; k++) {
      if (!alive[k] || k === i || k === j) continue;
      const v = (si * d[i * n + k]! + sj * d[j * n + k]!) / (si + sj);
      d[i * n + k] = v;
      d[k * n + i] = v;
    }
    size[i] = si + sj;
    alive[j] = 0;
    for (let k = 0; k < n; k++) if (label[k] === j) label[k] = i;
    look(i);
    for (let k = 0; k < n; k++) {
      if (!alive[k] || k === i) continue;
      if (near[k] === i || near[k] === j) look(k);
      else if (d[k * n + i]! < d[k * n + near[k]!]!) near[k] = i;
    }
  }
  return label;
}

/** The pairing of rows with columns that adds up to the most (the Hungarian method). -1: unpaired. */
export function bestPairs(gain: number[][]): number[] {
  const rows = gain.length;
  const columns = gain[0]?.length ?? 0;
  const n = Math.max(rows, columns);
  const cost = (i: number, j: number) => -(gain[i]?.[j] ?? 0);
  const u = new Array<number>(n + 1).fill(0);
  const v = new Array<number>(n + 1).fill(0);
  const match = new Array<number>(n + 1).fill(0);
  const way = new Array<number>(n + 1).fill(0);
  for (let i = 1; i <= n; i++) {
    match[0] = i;
    let j0 = 0;
    const min = new Array<number>(n + 1).fill(Infinity);
    const used = new Array<boolean>(n + 1).fill(false);
    do {
      used[j0] = true;
      const i0 = match[j0]!;
      let delta = Infinity;
      let j1 = 0;
      for (let j = 1; j <= n; j++) {
        if (used[j]) continue;
        const c = cost(i0 - 1, j - 1) - u[i0]! - v[j]!;
        if (c < min[j]!) {
          min[j] = c;
          way[j] = j0;
        }
        if (min[j]! < delta) {
          delta = min[j]!;
          j1 = j;
        }
      }
      for (let j = 0; j <= n; j++) {
        if (used[j]) {
          u[match[j]!] = u[match[j]!]! + delta;
          v[j] = v[j]! - delta;
        } else min[j] = min[j]! - delta;
      }
      j0 = j1;
    } while (match[j0] !== 0);
    do {
      const j1 = way[j0]!;
      match[j0] = match[j1]!;
      j0 = j1;
    } while (j0 !== 0);
  }
  const out = new Array<number>(rows).fill(-1);
  for (let j = 1; j <= columns; j++) if (match[j]! >= 1 && match[j]! <= rows) out[match[j]! - 1] = j - 1;
  return out;
}

/** The distances between the rows, by place and by instrument odds. */
function distancesOf(place: Table, kinds: Table): Float64Array {
  const n = place.data.length / place.width;
  const d = new Float64Array(n * n);
  for (let i = 0; i < n; i++) {
    for (let j = i + 1; j < n; j++) {
      const v = Math.max(0, 1 - dot(place, i, place, j) + KINDS_WEIGHT * (1 - dot(kinds, i, kinds, j)));
      d[i * n + j] = v;
      d[j * n + i] = v;
    }
  }
  return d;
}

/** The groups of each window, followed from one to the next by the notes they share. */
function followed(a: Answers, onsets: ArrayLike<number>): number[] {
  const n = onsets.length;
  const group = new Array<number>(n).fill(-1);
  const owner = new Array<number>(n).fill(-1);
  const best = new Array<number>(n).fill(-1);
  let next = 0;
  for (const w of a.windows) {
    const here = compact(joinNearest(distancesOf(w.place, units(w.kinds)), new Array(w.notes.length).fill(1), NEAR));
    const named = new Array<number>(here.count).fill(-1);
    const before = [...new Set(w.notes.map((id) => owner[id]!).filter((g) => g >= 0))].sort((x, y) => x - y);
    if (before.length > 0) {
      const shared = Array.from({ length: here.count }, () => new Array<number>(before.length).fill(0));
      w.notes.forEach((id, i) => {
        if (owner[id]! >= 0) shared[here.of[i]!]![lowerBound(before, owner[id]!)]!++;
      });
      bestPairs(shared).forEach((c, r) => {
        if (c >= 0 && shared[r]![c]! > 0) named[r] = before[c]!;
      });
    }
    for (let g = 0; g < here.count; g++) if (named[g]! < 0) named[g] = next++;
    w.notes.forEach((id, i) => {
      const g = named[here.of[i]!]!;
      owner[id] = g;
      const c = centrality(onsets[id]!, w.start);
      if (c > best[id]!) {
        best[id] = c;
        group[id] = g;
      }
    });
  }
  return group;
}

/** The recording's groups joined with each other. */
function joined(groups: number[], place: Table, kinds: Table): number[] {
  const { of, count } = compact(groups);
  if (count < 2) return of;
  const size = sizes(of, count);
  const d = distancesOf(gather(place, of, count, true), gather(kinds, of, count, true));
  if (count > FREE_GROUPS) {
    const small = size
      .map((s, i) => [s, i] as const)
      .sort((x, y) => y[0] - x[0])
      .slice(FREE_GROUPS);
    for (const [, i] of small) for (let j = 0; j < count; j++) d[i * count + j] = d[j * count + i] = Infinity;
  }
  const label = joinNearest(d, size, NEAR_GROUPS);
  return of.map((g) => label[g]!);
}

/** Small groups go, note by note, to the larger one each note is nearest to, unless they are clearly something else. */
function withoutStrays(groups: number[], place: Table): number[] {
  const n = groups.length;
  let of = groups;
  for (;;) {
    const now = compact(of);
    of = now.of;
    if (now.count < 2) return of;
    const size = sizes(of, now.count);
    const centre = gather(place, of, now.count, true);
    const direction = units(centre);
    let moved = false;
    for (const t of size.map((_, i) => i).sort((a, b) => size[a]! - size[b]!)) {
      const share = size[t]! / n;
      if (share >= SMALL_SHARE) break;
      const larger = size.flatMap((s, i) => (s > size[t]! ? [i] : []));
      const limit = SMALL_DISTANCE * (1 - share / SMALL_SHARE);
      if (!larger.some((b) => 1 - dot(centre, b, centre, t) < limit)) continue;
      of = of.map((g, i) => (g === t ? larger[argmax(larger.map((b) => dot(place, i, direction, b)))]! : g));
      moved = true;
      break;
    }
    if (!moved) return of;
  }
}

/** A group's register and how much it plays at once: what the naming network reads beside its notes' states. */
function register(notes: Array<{ on: number; off: number; pitch: number }>): number[] {
  const p = notes.map((n) => n.pitch / 64 - 1);
  const n = p.length;
  const mean = p.reduce((s, x) => s + x, 0) / n;
  const spread = Math.sqrt(p.reduce((s, x) => s + (x - mean) ** 2, 0) / n);
  let together = 0;
  if (n <= 3000) {
    for (const a of notes) if (notes.reduce((c, b) => c + (Math.min(a.off, b.off) > Math.max(a.on, b.on) + 0.03 ? 1 : 0), 0) > 1.5) together++;
  }
  return [mean, spread, p.reduce((a, b) => Math.min(a, b)), p.reduce((a, b) => Math.max(a, b)), Math.log1p(n) / 5, together / n];
}

/** The instrument of a group: half by its notes' own odds, half by the naming network over all of them. */
function nameOf(ids: number[], a: Answers, notes: Array<{ on: number; off: number; pitch: number }>, naming: readonly Layer[]): number {
  const K = INSTRUMENTS.length;
  const odds = new Array<number>(K).fill(0);
  const width = a.state.width;
  const state = new Array<number>(width).fill(0);
  for (const i of ids) {
    for (let k = 0; k < K; k++) odds[k]! += a.kinds.data[i * K + k]!;
    for (let k = 0; k < width; k++) state[k]! += a.state.data[i * width + k]! / ids.length;
  }
  const total = odds.reduce((s, x) => s + x, 0);
  let x = [...state, ...register(ids.map((i) => ({ on: notes[i]!.on, off: Math.max(notes[i]!.off, notes[i]!.on + 0.02), pitch: notes[i]!.pitch })))];
  naming.forEach((layer, li) => {
    const y = Array.from(layer.bias);
    for (let r = 0; r < layer.rows; r++) for (let c = 0; c < layer.columns; c++) y[r]! += layer.weights[r * layer.columns + c]! * x[c]!;
    x = li < naming.length - 1 ? y.map((v) => 0.5 * v * (1 + erf(v / Math.SQRT2))) : y;
  });
  const top = Math.max(...x);
  const norm = Math.log(x.reduce((s, v) => s + Math.exp(v - top), 0));
  const score = x.map((v, k) => 0.5 * (v - top - norm) + 0.5 * Math.log(Math.max(odds[k]! / total, 1e-9)));
  const high = Math.max(...score);
  const p = score.map((s) => Math.exp(s - high));
  return argmax(INSTRUMENTS.map((_, i) => p.reduce((s, q, j) => s + q * credit(i, j), 0)));
}

/** The tracks, the one with most notes first. Times are `f`'s times `ratio`. */
export function instrumentTracks(f: NoteFeatures, a: Answers, naming: readonly Layer[], ratio: number): InstrumentTrack[] {
  if (f.count === 0) return [];
  const notes = Array.from({ length: f.count }, (_, i) => {
    const [on, off, pitch, voice, first, second] = f.scalars.subarray(i * SCALARS, i * SCALARS + 6) as unknown as [number, number, number, number, number, number];
    return { on, off, pitch, conf: voice > 0.5 ? second : first };
  });
  const place = a.place;
  const kinds = units(a.kinds);
  const start = compact(joined(followed(a, notes.map((n) => n.on)), place, kinds));
  let of = start.of;
  const count = start.count;
  let size = sizes(of, count);
  // Every note to the group it is nearest to, among those with enough notes.
  for (let pass = 0; pass < PASSES; pass++) {
    const big = size.flatMap((s, g) => (s >= MIN_NOTES ? [g] : []));
    if (big.length < 2) break;
    const p = units(gather(place, of, count));
    const k = units(gather(a.kinds, of, count));
    of = of.map((_, i) => big[argmax(big.map((g) => dot(place, i, p, g) + KINDS_WEIGHT * dot(kinds, i, k, g)))]!);
    size = sizes(of, count);
  }
  // What is still too small goes with the group of the most similar instruments.
  let big = size.flatMap((s, g) => (s >= MIN_NOTES ? [g] : []));
  if (big.length === 0) big = [argmax(size)];
  const odds = units(gather(a.kinds, of, count));
  const goes = size.map((s, g) => (s === 0 || big.includes(g) ? g : big[argmax(big.map((b) => dot(odds, b, odds, g)))]!));
  of = withoutStrays(of.map((g) => goes[g]!), place);

  const byName = new Map<number, number[]>();
  for (const g of [...new Set(of)].sort((x, y) => x - y)) {
    const ids = of.flatMap((x, i) => (x === g ? [i] : []));
    const k = nameOf(ids, a, notes, naming);
    byName.set(k, [...(byName.get(k) ?? []), ...ids]);
  }
  return [...byName]
    .sort((x, y) => y[1].length - x[1].length)
    .map(([instrument, ids]) => {
      const sorted = ids.map((i) => notes[i]!).map((n) => ({ ...n, on: n.on * ratio, off: n.off * ratio }));
      sorted.sort((x, y) => x.pitch - y.pitch || x.on - y.on);
      const kept: typeof sorted = [];
      for (const n of sorted) {
        const last = kept[kept.length - 1];
        if (last && last.pitch === n.pitch && n.on - last.on <= SAME_NOTE) continue;
        kept.push(n);
      }
      kept.sort((x, y) => x.on - y.on);
      return { instrument, notes: kept.map((n) => ({ pitch: n.pitch, start: n.on, end: Math.max(n.off, n.on + 0.02), velocity: Math.trunc(clamp(20 + 107 * n.conf, 1, 127)) })) };
    });
}
