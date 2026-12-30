/**
 * Canvas drawing of the piano roll, the keyboard, the velocity lane and the arrangement lanes
 * (docs/architecture.md, 8), with the colours and sizes of docs/design.md (2.9, 4, 5).
 */
import { type AutoPoint, type Meter, type Note, type Song, type Track, barAt, barStart, barTicks, beatTicks, keyAt, laneValueAt, lanesOf, parseLaneKey, songEnd, trackParts, isAudioTrack, secondsAt, clipSecondAt, type AudioClip, type Part } from "@fourhands/core";
import { scaleMarks, toFraction } from "./automation-edit.js";
import type { ArrangementRow } from "./arrangement-rows.js";
import { staticValue } from "../../shared/automation.js";
import { type NoteNames, isBlack, noteName } from "../music.js";
import { FONT, SIZE, T, velocityOpacity } from "../theme.js";
import { type RollView, endTick, pitchToY, rowH, rowMetrics, tickToX } from "./geometry.js";
import { type NoteDrift, curveY } from "./edit.js";
import { type DrawnShape, type Grip, type WaveBox, drawnShape, gainY, gripSpots } from "./clip-grips.js";

export interface Surface {
  ctx: CanvasRenderingContext2D;
  width: number;
  height: number;
}

/** Resizes a canvas to its CSS box at the device pixel ratio and returns a context in CSS pixels. */
export function prepare(canvas: HTMLCanvasElement): Surface | null {
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;
  const dpr = window.devicePixelRatio || 1;
  const width = canvas.clientWidth;
  const height = canvas.clientHeight;
  if (canvas.width !== Math.round(width * dpr) || canvas.height !== Math.round(height * dpr)) {
    canvas.width = Math.round(width * dpr);
    canvas.height = Math.round(height * dpr);
  }
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, width, height);
  return { ctx, width, height };
}

function roundRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number): void {
  ctx.beginPath();
  ctx.roundRect(x, y, w, h, Math.min(r, w / 2, h / 2));
}

function visibleRows(v: RollView): { top: number; bottom: number } {
  const top = Math.min(127, 127 - Math.floor(v.scrollY / rowH(v)));
  const bottom = Math.max(0, 127 - Math.floor((v.scrollY + v.height) / rowH(v)));
  return { top, bottom };
}

// ---------------------------------------------------------------------------
// Keyboard

/** What the active track's library card says about the keys (05/11/2026). */
export interface KeyboardCard {
  range?: { low: number; high: number };
  keyswitches: ReadonlyArray<{ pitch: number; name: string }>;
}

export function drawKeyboard(s: Surface, v: RollView, names: NoteNames, card?: KeyboardCard): void {
  const { ctx, width } = s;
  const { top, bottom } = visibleRows(v);
  const ROW = rowH(v);
  ctx.font = `${rowMetrics(ROW).font}px ${FONT.sans}`;
  ctx.textBaseline = "middle";
  for (let p = top; p >= bottom; p--) {
    const y = pitchToY(v, p);
    // As in the sketch: black keys are shorter and leave the background showing on their right.
    ctx.fillStyle = isBlack(p) ? T.bgApp : T.keyWhite;
    ctx.fillRect(0, y, width, ROW);
    if (isBlack(p)) {
      ctx.fillStyle = T.keyBlack;
      ctx.fillRect(0, y, width - SIZE.blackKeyGap, ROW);
      ctx.fillStyle = T.keyBlackLine;
      ctx.fillRect(0, y + ROW - 1, width - SIZE.blackKeyGap, 1);
    } else {
      ctx.fillStyle = T.keyWhiteLine;
      ctx.fillRect(0, y + ROW - 1, width, 1);
    }
    const ks = card?.keyswitches.find((k) => k.pitch === p);
    if (p % 12 === 0 && !ks) {
      ctx.fillStyle = T.keyWhiteText;
      ctx.fillText(noteName(p, names), 6, y + ROW / 2);
    }
    if (!card) continue;
    // Library card: keyswitch keys carry their mark and name; keys outside the range dim; a line at each end.
    if (ks) {
      const right = width - (isBlack(p) ? SIZE.blackKeyGap : 0);
      ctx.fillStyle = T.keyswitch;
      ctx.fillRect(right - 6, y + 1, 4, ROW - 2);
      if (ROW >= 10) {
        ctx.fillStyle = isBlack(p) ? T.keyswitchTextOnBlack : T.keyswitchText;
        ctx.fillText(fitText(ctx, ks.name, right - 16), 6, y + ROW / 2);
      }
    } else if (card.range && (p < card.range.low || p > card.range.high)) {
      ctx.fillStyle = T.keyOutOfRange;
      ctx.fillRect(0, y, width, ROW);
    }
    if (card.range && (p === card.range.high || p === card.range.low)) {
      ctx.fillStyle = T.loop;
      ctx.fillRect(0, p === card.range.high ? y : y + ROW - 2, width, 2);
    }
  }
}

/** The text cut with "…" to fit `max` pixels. */
function fitText(ctx: CanvasRenderingContext2D, text: string, max: number): string {
  if (ctx.measureText(text).width <= max) return text;
  let t = text;
  while (t.length > 1 && ctx.measureText(`${t}…`).width > max) t = t.slice(0, -1);
  return `${t}…`;
}

// ---------------------------------------------------------------------------
// Grid, notes and playhead

export interface NotesLayer {
  notes: readonly Note[];
  ghosts: ReadonlyArray<{ note: Note; color: string }>;
  selected: ReadonlySet<string>;
  authorship: boolean;
  /**
   * Colour of the notes with the authorship layer off: the track's own colour (H3.2,
   * 15/10/2026; before, the neutral `--author-off`). Ghosts stay thin and faint, so they still read
   * as the other tracks.
   */
  offColor?: string | undefined;
  /** A frozen track: its notes in grey and faint, whoever wrote them. */
  frozen?: boolean;
  /** Pitch classes to highlight, or null for the piano's white and black rows. */
  scale: ReadonlySet<number> | null;
  names: NoteNames;
  /** A kit whose keys have names (FX2): what a note says inside, instead of its pitch. */
  keyName?: ((pitch: number) => string | undefined) | undefined;
  song: Song;
  /** Time selection band, if any. */
  band: { start: number; end: number } | null;
  playhead: number | null;
  /** Notes added in the last moments (fade-in of the AI's notes), by id → age 0..1. */
  fresh?: ReadonlyMap<string, number>;
  /** Proposal notes (dashed outline), not part of the song. */
  proposal?: readonly Note[];
  /** Notes following the mouse away from their snapped place (which shows as a target outline). */
  drift?: ReadonlyMap<string, NoteDrift> | null;
}

export function drawGrid(s: Surface, v: RollView, meter: Meter, scale: ReadonlySet<number> | null): void {
  const { ctx, width } = s;
  const { top, bottom } = visibleRows(v);
  const ROW = rowH(v);
  for (let p = top; p >= bottom; p--) {
    const y = pitchToY(v, p);
    const light = scale ? scale.has(p % 12) : !isBlack(p);
    ctx.fillStyle = light ? T.rowWhite : T.rowBlack;
    ctx.fillRect(0, y, width, ROW);
    if (p % 12 === 0) {
      ctx.fillStyle = T.rowC;
      ctx.fillRect(0, y + ROW - 1, width, 1);
    }
  }
  const beat = beatTicks(meter);
  const bar = barTicks(meter);
  const end = endTick(v);
  const beatPx = beat * v.pxPerTick;
  const first = Math.floor(v.startTick / beat) * beat;
  for (let t = first; t <= end; t += beat) {
    const isBar = t % bar === 0;
    if (!isBar && beatPx < 6) continue;
    ctx.fillStyle = isBar ? T.gridBar : T.gridBeat;
    ctx.fillRect(Math.round(tickToX(v, t)), 0, 1, s.height);
  }
}

function noteFill(note: Note, authorship: boolean, offColor: string = T.authorOff): string {
  if (!authorship) return offColor;
  return note.shapedBy.by === "ai" ? T.authorAi : T.authorUser;
}

export function drawNotes(s: Surface, v: RollView, layer: NotesLayer): void {
  const { ctx, width, height } = s;
  const start = v.startTick;
  const end = endTick(v);
  const beat = beatTicks(layer.song.meter);
  const ROW = rowH(v);
  const M = rowMetrics(ROW);

  if (layer.band) {
    const x0 = tickToX(v, layer.band.start);
    const x1 = tickToX(v, layer.band.end);
    ctx.fillStyle = T.selectBand;
    ctx.fillRect(x0, 0, x1 - x0, height);
    ctx.strokeStyle = T.selectBandLine;
    ctx.setLineDash([3, 3]);
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(Math.round(x0) + 0.5, 0);
    ctx.lineTo(Math.round(x0) + 0.5, height);
    ctx.moveTo(Math.round(x1) - 0.5, 0);
    ctx.lineTo(Math.round(x1) - 0.5, height);
    ctx.stroke();
    ctx.setLineDash([]);
  }

  // Ghosts: other tracks, thin, in their colour.
  for (const { note, color } of layer.ghosts) {
    if (note.start + note.duration < start || note.start > end) continue;
    const y = pitchToY(v, note.pitch);
    if (y < -ROW || y > height) continue;
    ctx.globalAlpha = 0.28;
    ctx.fillStyle = color;
    roundRect(ctx, tickToX(v, note.start), y + (ROW - M.ghost) / 2, Math.max(2, note.duration * v.pxPerTick), M.ghost, 2);
    ctx.fill();
  }
  ctx.globalAlpha = 1;

  ctx.font = `${M.font}px ${FONT.sans}`;
  ctx.textBaseline = "middle";
  // Targets first: where notes following the mouse will land.
  if (layer.drift) {
    ctx.lineWidth = 1;
    for (const note of layer.notes) {
      const d = layer.drift.get(note.id);
      if (!d || (Math.abs(d.left) < 1 && Math.abs(d.right) < 1 && Math.abs(d.dy) < 1)) continue;
      const y = pitchToY(v, note.pitch);
      const x = tickToX(v, note.start);
      const w = Math.max(3, note.duration * v.pxPerTick);
      ctx.globalAlpha = 0.55;
      ctx.strokeStyle = noteFill(note, layer.authorship, layer.offColor);
      roundRect(ctx, x + 0.5, y + 1.5, w - 1, M.note - 1, 3);
      ctx.stroke();
    }
    ctx.globalAlpha = 1;
  }

  for (const note of layer.notes) {
    const d = layer.drift?.get(note.id);
    if (note.start + note.duration < start - (d ? Math.abs(d.left) / v.pxPerTick : 0) || note.start > end + (d ? Math.abs(d.right) / v.pxPerTick : 0)) continue;
    const y = pitchToY(v, note.pitch) + (d?.dy ?? 0);
    if (y < -ROW || y > height) continue;
    const x = tickToX(v, note.start) + (d?.left ?? 0);
    const w = Math.max(3, note.duration * v.pxPerTick + (d ? d.right - d.left : 0));
    const fade = layer.fresh?.get(note.id);
    ctx.globalAlpha = velocityOpacity(note.velocity) * (fade === undefined ? 1 : fade) * (layer.frozen ? 0.45 : 1);
    ctx.fillStyle = layer.frozen ? T.authorOff : noteFill(note, layer.authorship, layer.offColor);
    roundRect(ctx, x, y + 1, w, M.note, 3);
    ctx.fill();
    ctx.globalAlpha = 1;
    if (note.duration >= beat * 1.9 && w >= 24) {
      ctx.save();
      ctx.beginPath();
      ctx.rect(x, y + 1, w - 2, M.note);
      ctx.clip();
      ctx.fillStyle = T.textOnLight;
      ctx.fillText(layer.keyName?.(note.pitch) ?? noteName(note.pitch, layer.names, keyAt(layer.song, note.start)), x + 4, y + 1 + M.note / 2);
      ctx.restore();
    }
    if (layer.selected.has(note.id)) {
      ctx.strokeStyle = T.selectNote;
      ctx.lineWidth = 2;
      roundRect(ctx, x - 1, y, w + 2, M.note + 2, 4);
      ctx.stroke();
    }
  }

  for (const note of layer.proposal ?? []) {
    const y = pitchToY(v, note.pitch);
    const x = tickToX(v, note.start);
    const w = Math.max(3, note.duration * v.pxPerTick);
    ctx.fillStyle = T.proposalFill;
    roundRect(ctx, x, y + 1, w, M.note, 3);
    ctx.fill();
    ctx.strokeStyle = T.proposalLine;
    ctx.lineWidth = 1.5;
    ctx.setLineDash([4, 3]);
    roundRect(ctx, x + 0.75, y + 1.75, w - 1.5, M.note - 1.5, 3);
    ctx.stroke();
    ctx.setLineDash([]);
  }

  if (layer.playhead !== null && layer.playhead >= start && layer.playhead <= end) {
    ctx.globalAlpha = 0.85;
    ctx.fillStyle = T.playhead;
    ctx.fillRect(Math.round(tickToX(v, layer.playhead)) - 1, 0, 2, height);
    ctx.globalAlpha = 1;
  }
  void width;
}

// ---------------------------------------------------------------------------
// Velocity lane

export function drawVelocity(s: Surface, v: RollView, notes: readonly Note[], selected: ReadonlySet<string>, authorship: boolean, offColor?: string): void {
  const { ctx, height } = s;
  const start = v.startTick;
  const end = endTick(v);
  for (const note of notes) {
    if (note.start < start - 1 || note.start > end) continue;
    const h = Math.round((note.velocity / 127) * SIZE.velocityMax);
    const x = tickToX(v, note.start);
    ctx.fillStyle = noteFill(note, authorship, offColor);
    ctx.globalAlpha = selected.size === 0 || selected.has(note.id) ? 1 : 0.45;
    roundRect(ctx, x - SIZE.velocityBar / 2, height - h, SIZE.velocityBar, h, 2);
    ctx.fill();
  }
  ctx.globalAlpha = 1;
}

/** The freehand stroke while it is being drawn: what the bars will follow. */
export function drawStroke(s: Surface, points: readonly { x: number; y: number }[]): void {
  const { ctx } = s;
  if (points.length < 1) return;
  ctx.save();
  ctx.strokeStyle = T.text;
  ctx.globalAlpha = 0.7;
  ctx.lineWidth = 1.5;
  ctx.lineJoin = "round";
  ctx.lineCap = "round";
  ctx.beginPath();
  ctx.moveTo(points[0]!.x, points[0]!.y);
  for (const p of points.slice(1)) ctx.lineTo(p.x, p.y);
  if (points.length === 1) ctx.lineTo(points[0]!.x + 0.1, points[0]!.y);
  ctx.stroke();
  ctx.restore();
}

/** Sustain pedal: each pressed stretch as a band, neutral (the pedal has no author). */
export function drawPedal(s: Surface, v: RollView, spans: readonly { start: number; end: number }[]): void {
  const { ctx, height } = s;
  const top = 16;
  const h = height - 32;
  for (const p of spans) {
    const x0 = tickToX(v, p.start);
    const x1 = tickToX(v, p.end);
    if (x1 < 0 || x0 > s.width) continue;
    ctx.globalAlpha = 0.35;
    ctx.fillStyle = T.authorOff;
    roundRect(ctx, x0, top, Math.max(2, x1 - x0), h, 3);
    ctx.fill();
    ctx.globalAlpha = 1;
    ctx.fillStyle = T.authorOff;
    ctx.fillRect(x0, top, Math.max(2, x1 - x0), 2);
  }
  ctx.globalAlpha = 1;
}

// ---------------------------------------------------------------------------
// Arrangement: every track in miniature over the whole song

export interface ArrangementLayout {
  /** Height of the sections strip above the lanes (the viewport covers it too). */
  stripHeight: number;
  laneHeight: number;
  /** Ticks shown across the width. */
  totalTicks: number;
  /** Tick at the left edge (arrangement zoom; 0 shows from the start). */
  startTick?: number;
  activeTrackId: string | null;
  viewport: { start: number; end: number } | null;
  colors: ReadonlyMap<string, string>;
  /** F2.4: where each track's row starts, and where the rows end (lanes and buses under them). */
  trackY?: ReadonlyMap<string, number>;
  bottom?: number;
  /** Parts selected, dragged, resized or about to be cut (phase 1 of ESTUDIO_EDICION_ARREGLO.md). */
  parts?: PartsView;
  /** A1: a file's waveform (one byte per 10 ms); undefined while it is on its way. */
  peaks?: (file: string) => Uint8Array | null | undefined;
  /** A1: files being prepared: on a track (one after another), or under the tracks (a row each). */
  pending?: { trackId: string | null; tick: number; names: string[]; done: number[]; label: (done: number) => string; newColor: string } | null;
  /** A5a: clips whose notes are being read, and A4a, clips being stretched to the song's tempo: a bar along its foot and how far it is. */
  working?: { partId: string; done: number; label: (done: number) => string }[];
  /** A4a: what a clip that follows the song's tempo says after its name ("106 → 90 BPM"). */
  badge?: (part: Part) => string | null;
}

/** A clip's peaks as it is heard: the file's, or turned round for one that plays it backwards (FX5). */
export function clipPeaks(audio: AudioClip, peaks: Uint8Array | null | undefined): Uint8Array | null | undefined {
  if (!audio.reverse || !peaks) return peaks;
  let back = turnedPeaks.get(peaks);
  if (!back) turnedPeaks.set(peaks, (back = peaks.slice().reverse()));
  return back;
}
const turnedPeaks = new WeakMap<Uint8Array, Uint8Array>();

/**
 * A1: a clip's waveform in a box, from its file's peaks (one byte per 10 ms, square-root scale):
 * `offset` and `seconds` say which stretch of the file the box shows. Mirrored around the middle.
 */
export function drawClipWave(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, color: string, peaks: Uint8Array | null | undefined, offset: number, seconds: number, alpha = 0.85, shape?: DrawnShape): void {
  const level = shapeLevel(shape, w);
  const mid = Math.round(y + h / 2);
  ctx.save();
  ctx.beginPath();
  ctx.rect(x, y, w, h);
  ctx.clip();
  ctx.fillStyle = color;
  ctx.globalAlpha = alpha * 0.5;
  ctx.fillRect(x, mid, w, 1);
  if (peaks && peaks.length && w > 0) {
    ctx.globalAlpha = alpha;
    const per = (seconds * 100) / w;
    const x0 = Math.max(0, Math.floor(-x));
    const x1 = Math.min(Math.ceil(w), x0 + 8192);
    for (let i = x0; i < x1; i++) {
      const a = Math.floor(offset * 100 + i * per);
      const b = Math.max(a + 1, Math.floor(offset * 100 + (i + 1) * per));
      let v = 0;
      for (let k = Math.max(0, a); k < Math.min(peaks.length, b); k++) v = Math.max(v, peaks[k]!);
      const half = Math.min(1, (v / 255) * level(i)) * (h / 2 - 1);
      if (half >= 0.5) ctx.fillRect(x + i, mid - half, 1, half * 2 + 1);
    }
  }
  ctx.restore();
}

/** The curve of a clip's fades (core's `fadeLevel`). */
const fadeCurve = (x: number): number => Math.sin((Math.PI / 2) * Math.max(0, Math.min(1, x)));

/** How much taller or shorter the wave is at each pixel of a clip `w` wide: its volume and its fades. */
function shapeLevel(shape: DrawnShape | undefined, w: number): (i: number) => number {
  if (!shape || (!shape.gain && !shape.fadeIn && !shape.fadeOut)) return () => 1;
  const gain = 10 ** (shape.gain / 20);
  return (i) => gain * (shape.fadeIn ? fadeCurve(i / shape.fadeIn) : 1) * (shape.fadeOut ? fadeCurve((w - i) / shape.fadeOut) : 1);
}

/** A2: a clip's fades: the curve, and what it takes away in shade. Clearer in the clip being worked on. */
function drawFades(ctx: CanvasRenderingContext2D, box: WaveBox, shape: DrawnShape, strong: boolean): void {
  const { x, y, w, h } = box;
  ctx.save();
  for (const [long, X] of [[shape.fadeIn, (k: number) => x + k], [shape.fadeOut, (k: number) => x + w - k]] as const) {
    if (long < 1) continue;
    const curve = () => {
      for (let k = 0; k < long; k++) ctx.lineTo(X(k), y + h * (1 - fadeCurve(k / long)));
      ctx.lineTo(X(long), y);
    };
    ctx.beginPath();
    curve();
    ctx.lineTo(X(0), y);
    ctx.closePath();
    ctx.fillStyle = "rgba(20,17,14,.5)";
    ctx.fill();
    ctx.beginPath();
    curve();
    ctx.strokeStyle = T.selectNote;
    ctx.globalAlpha = strong ? 1 : 0.55;
    ctx.lineWidth = strong ? 1.5 : 1;
    ctx.stroke();
    ctx.globalAlpha = 1;
  }
  ctx.restore();
}

/** A2: the handles of the clip under the mouse and of the chosen ones, and what the one being dragged says. */
function drawGrips(ctx: CanvasRenderingContext2D, box: WaveBox, shape: DrawnShape, hot: Grip | null, tip: string | null): void {
  const spots = gripSpots(box, shape);
  ctx.save();
  if (spots.gain && (shape.gain || hot === "gain")) {
    const y = Math.round(gainY(box, shape.gain)) + 0.5;
    ctx.strokeStyle = T.selectNote;
    ctx.globalAlpha = 0.75;
    ctx.setLineDash([4, 3]);
    ctx.beginPath();
    ctx.moveTo(box.x, y);
    ctx.lineTo(box.x + box.w, y);
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.globalAlpha = 1;
  }
  ctx.strokeStyle = "rgba(20,17,14,.9)";
  ctx.lineWidth = 1.5;
  for (const grip of ["gain", "fadeIn", "fadeOut"] as const) {
    const at = spots[grip];
    if (!at) continue;
    if (grip === "gain") roundRect(ctx, at.x - 9, at.y - 3.5, 18, 7, 3.5);
    else {
      ctx.beginPath();
      ctx.arc(at.x, at.y, hot === grip ? 5.5 : 4.5, 0, Math.PI * 2);
    }
    ctx.fillStyle = hot === grip ? T.authorUser : T.selectNote;
    ctx.fill();
    ctx.stroke();
  }
  ctx.restore();
  const at = hot && spots[hot];
  if (at && tip) drawTip(ctx, at.x + 14, box.y + box.h + 4, tip);
}

export function arrangementTotal(song: Song): number {
  const bar = barTicks(song.meter);
  return Math.max(16 * bar, Math.ceil(songEnd(song) / bar) * bar);
}

/** What the arrangement shows of the parts while the user works on them (Arrangement.tsx). */
export interface PartsView {
  selected: ReadonlySet<string>;
  /** Parts being dragged: by how much, and whether Alt copies them. */
  drag: { ids: readonly string[]; ticks: number; tracks: number; copy: boolean } | null;
  /** An edge being dragged. */
  edit: { id: string; start: number; end: number } | null;
  /** Where the scissors would cut. */
  cut: { id: string; at: number } | null;
  /** A2: a clip's handle being dragged: the clip as it would be, and what it says. */
  shape?: { part: Part; grip: Grip; tip: string } | null;
  /** The clip under the mouse, whose handles are shown, and the handle it is on. */
  hover?: { id: string; grip: Grip | null } | null;
  /** «Repeat…» open: which parts, and how far each copy would go (`repeatShifts`). */
  repeat?: { ids: readonly string[]; shifts: readonly number[] } | null;
}

/** Name band at the top of a part (docs/design.md, 7, «Parts»). */
const PART_BAND = 14;

/** Where the wave of a clip goes: its left edge and its width in the row at `y0`. */
export function waveBox(left: number, width: number, y0: number, laneHeight: number): WaveBox {
  return { x: left + 2, y: y0 + 2 + PART_BAND + 2, w: Math.max(1, width - 4), h: laneHeight - 5 - PART_BAND - 4 };
}

export function drawArrangement(s: Surface, song: Song, tracks: readonly Track[], notesByTrack: ReadonlyMap<string, readonly Note[]>, layout: ArrangementLayout): void {
  const { ctx, width } = s;
  const px = width / layout.totalTicks;
  const t0 = layout.startTick ?? 0;
  const X = (tick: number) => (tick - t0) * px;
  const pv = layout.parts;
  const rowOf = new Map(tracks.map((t, i) => [t.id, layout.trackY?.get(t.id) ?? layout.stripHeight + i * layout.laneHeight]));
  const h = layout.laneHeight - 5;
  /** A clip as the handle being dragged would leave it. */
  const shaped = (p: Part): Part => (pv?.shape?.part.id === p.id ? pv.shape.part : p);
  const pitchRange = new Map<string, { lo: number; hi: number }>();
  tracks.forEach((track) => {
    const y0 = rowOf.get(track.id)!;
    if (track.id === layout.activeTrackId) {
      ctx.fillStyle = T.bgCard;
      ctx.fillRect(0, y0, width, layout.laneHeight - 1);
    }
    ctx.fillStyle = T.laneRow;
    ctx.fillRect(0, y0 + layout.laneHeight - 1, width, 1);
    const notes = notesByTrack.get(track.id) ?? [];
    let lo = 127;
    let hi = 0;
    for (const n of notes) {
      lo = Math.min(lo, n.pitch);
      hi = Math.max(hi, n.pitch);
    }
    pitchRange.set(track.id, { lo, hi });
    const color = layout.colors.get(track.id) ?? T.text2;
    // Parts (ESTUDIO_EDICION_ARREGLO.md, phase 1): a frame of the track's colour with its name on
    // top, and the notes in miniature under the name.
    for (const own of trackParts(song, track.id)) {
      const p = shaped(own);
      const edited = pv?.edit?.id === p.id ? pv.edit : p;
      const moving = pv?.drag?.ids.includes(p.id) && !pv.drag.copy && (pv.drag.ticks !== 0 || pv.drag.tracks !== 0);
      const state = moving ? "source" : pv?.selected.has(p.id) ? "selected" : "normal";
      drawPartFrame(ctx, X(edited.start) + 1, y0 + 2, Math.max(2, (edited.end - edited.start) * px - 2), h, partLabel(p, layout), color, state, !!track.frozen);
    }
    // A1: an audio track's parts show their waveform instead of notes.
    if (isAudioTrack(track)) {
      for (const own of trackParts(song, track.id)) {
        const p = shaped(own);
        if (!p.audio) continue;
        const edited = pv?.edit?.id === p.id ? pv.edit : p;
        // While an edge moves, the box shows the stretch of the file it would play.
        const placed = { start: p.start, audio: p.audio };
        const offset = clipSecondAt(song, placed, edited.start);
        const seconds = clipSecondAt(song, placed, edited.end) - offset;
        const box = waveBox(X(edited.start), (edited.end - edited.start) * px, y0, layout.laneHeight);
        const shape = drawnShape(song, { start: edited.start, end: edited.end, audio: p.audio }, px);
        drawClipWave(ctx, box.x, box.y, box.w, box.h, color, clipPeaks(p.audio, layout.peaks?.(p.audio.file)), offset, seconds, 0.85, shape);
        drawFades(ctx, box, shape, pv?.selected.has(p.id) === true);
      }
    }
    // Frozen: what sounds is its audio, so its wave goes in every part and its notes behind it, faint.
    if (track.frozen) {
      const { file, seconds } = track.frozen;
      const peaks = layout.peaks?.(file);
      for (const p of trackParts(song, track.id)) {
        const from = secondsAt(song, p.start);
        const until = Math.min(seconds, secondsAt(song, p.end));
        if (until <= from) continue;
        const box = waveBox(X(p.start), (p.end - p.start) * px, y0, layout.laneHeight);
        drawClipWave(ctx, box.x, box.y, box.w * ((until - from) / (secondsAt(song, p.end) - from)), box.h, color, peaks, from, until - from, 0.7);
      }
      ctx.globalAlpha = 0.3;
    }
    ctx.fillStyle = color;
    const top = y0 + 2 + PART_BAND + 3;
    const inner = h - PART_BAND - 6;
    const range = Math.max(hi - lo, 1);
    for (const n of notes) {
      const y = top + inner * (1 - (n.pitch - lo) / range);
      ctx.fillRect(X(n.start), Math.round(y), Math.max(1.5, n.duration * px - 0.5), 2);
    }
    ctx.globalAlpha = 1;
    // Scissors: where the cut would fall.
    if (pv?.cut && song.parts?.[pv.cut.id]?.trackId === track.id) {
      const cx = Math.round(X(pv.cut.at)) + 0.5;
      ctx.save();
      ctx.strokeStyle = T.selectNote;
      ctx.setLineDash([3, 2]);
      ctx.beginPath();
      ctx.moveTo(cx, y0 + 1);
      ctx.lineTo(cx, y0 + layout.laneHeight - 2);
      ctx.stroke();
      ctx.restore();
      drawTip(ctx, cx + 8, y0 + layout.laneHeight - 24, barLabel(song, pv.cut.at));
    }
  });
  // Parts being dragged: their silhouette where they would land, with their notes.
  const drag = pv?.drag;
  if (drag && (drag.ticks !== 0 || drag.tracks !== 0 || drag.copy)) {
    const order = tracks.map((t) => t.id);
    let tip: { x: number; y: number; text: string } | null = null;
    for (const id of drag.ids) {
      const p = song.parts?.[id];
      if (!p) continue;
      const dest = order[order.indexOf(p.trackId) + drag.tracks];
      const y0 = dest ? rowOf.get(dest) : undefined;
      if (dest === undefined || y0 === undefined) continue;
      const color = layout.colors.get(p.trackId) ?? T.text2;
      const x = X(p.start + drag.ticks) + 1;
      const w = Math.max(2, (p.end - p.start) * px - 2);
      drawPartFrame(ctx, x, y0 + 2, w, h, partLabel(p, layout), color, "ghost");
      const { lo, hi } = pitchRange.get(p.trackId) ?? { lo: 0, hi: 127 };
      if (p.audio) drawClipWave(ctx, x + 1, y0 + 2 + PART_BAND + 2, w - 2, h - PART_BAND - 4, color, clipPeaks(p.audio, layout.peaks?.(p.audio.file)), p.audio.offset, p.audio.seconds, 0.6, drawnShape(song, p, px));
      const range = Math.max(hi - lo, 1);
      const top = y0 + 2 + PART_BAND + 3;
      const inner = h - PART_BAND - 6;
      ctx.fillStyle = color;
      for (const n of notesByTrack.get(p.trackId) ?? []) {
        if (n.start < p.start || n.start >= p.end) continue;
        const y = top + inner * (1 - (n.pitch - lo) / range);
        ctx.fillRect(X(n.start + drag.ticks), Math.round(y), Math.max(1.5, n.duration * px - 0.5), 2);
      }
      if (!tip) {
        const name = song.tracks[dest]?.name ?? "";
        tip = { x: x + w + 6, y: y0 + 18, text: `${drag.copy ? "+ " : ""}${barLabel(song, p.start + drag.ticks)} · ${name}` };
      }
    }
    if (tip) drawTip(ctx, Math.min(tip.x, width - 160), tip.y, tip.text);
  }
  // A2: «Repeat…» open: the copies, where they would go.
  for (const id of pv?.repeat?.ids ?? []) {
    const p = song.parts?.[id];
    const y0 = p && rowOf.get(p.trackId);
    if (!p || y0 === undefined) continue;
    const color = layout.colors.get(p.trackId) ?? T.text2;
    const { lo, hi } = pitchRange.get(p.trackId) ?? { lo: 0, hi: 127 };
    const w = Math.max(2, (p.end - p.start) * px - 2);
    const inner = h - PART_BAND - 6;
    for (const shift of pv!.repeat!.shifts) {
      const x = X(p.start + shift) + 1;
      if (x > width) break;
      if (x + w < 0) continue;
      drawPartFrame(ctx, x, y0 + 2, w, h, partLabel(p, layout), color, "ghost");
      if (p.audio) drawClipWave(ctx, x + 1, y0 + 2 + PART_BAND + 2, w - 2, h - PART_BAND - 4, color, clipPeaks(p.audio, layout.peaks?.(p.audio.file)), p.audio.offset, p.audio.seconds, 0.5, drawnShape(song, p, px));
      ctx.fillStyle = color;
      for (const n of notesByTrack.get(p.trackId) ?? []) {
        if (n.start < p.start || n.start >= p.end) continue;
        ctx.fillRect(X(n.start + shift), Math.round(y0 + 2 + PART_BAND + 3 + inner * (1 - (n.pitch - lo) / Math.max(hi - lo, 1))), Math.max(1.5, n.duration * px - 0.5), 2);
      }
    }
  }
  // A2: the handles go over everything else in the lanes, so what the dragged one says is never covered.
  if (!drag) {
    const handles = new Set([...(pv?.selected ?? []), ...(pv?.hover ? [pv.hover.id] : [])]);
    if (pv?.shape) handles.delete(pv.shape.part.id), handles.add(pv.shape.part.id);
    for (const id of handles) {
      const own = song.parts?.[id];
      const y0 = own && rowOf.get(own.trackId);
      if (!own?.audio || y0 === undefined || pv?.edit?.id === id) continue;
      const p = shaped(own);
      const hot = pv?.shape?.part.id === id ? pv.shape.grip : pv?.hover?.id === id ? pv.hover.grip : null;
      drawGrips(ctx, waveBox(X(p.start), (p.end - p.start) * px, y0, layout.laneHeight), drawnShape(song, p, px), hot, pv?.shape?.part.id === id ? pv.shape.tip : null);
    }
  }
  // A1: files being prepared, where they will go: a frame with the file's name and how far it is.
  const pend = layout.pending;
  if (pend) {
    const target = pend.trackId ? tracks.find((t) => t.id === pend.trackId) : undefined;
    const last = tracks.at(-1);
    const below = (last ? rowOf.get(last.id)! : layout.stripHeight) + layout.laneHeight;
    const bar = barTicks(song.meter);
    pend.names.forEach((name, i) => {
      // The length is not known until the file is read: four bars stand for it.
      const start = target ? pend.tick + i * 4 * bar : pend.tick;
      const y0 = target ? rowOf.get(target.id)! : below + i * layout.laneHeight;
      const color = target ? (layout.colors.get(target.id) ?? T.text2) : pend.newColor;
      const x = X(start) + 1;
      const w = Math.max(2, 4 * bar * px - 2);
      drawPartFrame(ctx, x, y0 + 2, w, h, name, color, "ghost");
      const done = pend.done[i] ?? 0;
      ctx.save();
      ctx.fillStyle = color;
      ctx.fillRect(x + 1, y0 + 2 + h - 3, (w - 2) * done, 2);
      ctx.restore();
      drawTip(ctx, x + 6, y0 + PART_BAND + 6, pend.label(done));
    });
  }
  for (const w of layout.working ?? []) drawWorking(ctx, w, layout, song, X, rowOf, h);
}

const partLabel = (p: Part, layout: ArrangementLayout): string => {
  const badge = layout.badge?.(p);
  return badge ? `${p.name}  ·  ${badge}` : p.name;
};

function drawWorking(ctx: CanvasRenderingContext2D, w: NonNullable<ArrangementLayout["working"]>[number], layout: ArrangementLayout, song: Song, X: (tick: number) => number, rowOf: Map<string, number>, h: number): void {
  const part = song.parts?.[w.partId];
  if (!part) return;
  const y0 = rowOf.get(part.trackId);
  if (y0 === undefined) return;
  const color = layout.colors.get(part.trackId) ?? T.text2;
  const x = X(part.start) + 1;
  const width = Math.max(2, X(part.end) - X(part.start) - 2);
  ctx.save();
  ctx.fillStyle = color;
  ctx.fillRect(x + 1, y0 + 2 + h - 3, (width - 2) * w.done, 2);
  ctx.restore();
  drawTip(ctx, x + 6, y0 + PART_BAND + 6, w.label(w.done));
}

/** Where a part would land, as bar.beat (the same in both languages, like the position in the top bar). */
function barLabel(song: Song, tick: number): string {
  return `${barAt(song.meter, tick)}.${Math.floor((tick - barStart(song.meter, barAt(song.meter, tick))) / beatTicks(song.meter)) + 1}`;
}

/**
 * The piano roll's view of the parts (16/12/2026): a line in `--line-on` where each part of the
 * track starts and ends, and its name in a small label at the top (docs/design.md, 7, «Parts»).
 */
export function drawPartEdges(s: Surface, v: RollView, parts: readonly { start: number; end: number; name: string }[], color: string): void {
  const { ctx, width, height } = s;
  ctx.save();
  ctx.font = `600 11px ${FONT.sans}`;
  ctx.textBaseline = "middle";
  for (const p of parts) {
    const xa = Math.round(tickToX(v, p.start)) + 0.5;
    const xb = Math.round(tickToX(v, p.end)) - 0.5;
    if (xb < 0 || xa > width) continue;
    ctx.strokeStyle = T.lineOn;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(xa, 0);
    ctx.lineTo(xa, height);
    ctx.moveTo(xb, 0);
    ctx.lineTo(xb, height);
    ctx.stroke();
    const lx = Math.max(xa + 3, 3);
    const lw = Math.min(ctx.measureText(p.name).width + 12, Math.max(0, xb - lx - 3));
    if (lw < 24) continue;
    ctx.fillStyle = T.bgCard;
    ctx.strokeStyle = color;
    roundRect(ctx, lx, 4, lw, 18, 4);
    ctx.fill();
    ctx.stroke();
    ctx.save();
    ctx.beginPath();
    ctx.rect(lx, 4, lw - 4, 18);
    ctx.clip();
    ctx.fillStyle = T.text2;
    ctx.fillText(p.name, lx + 6, 13.5);
    ctx.restore();
  }
  ctx.restore();
}

/** A part: body, name band, frame and name (docs/design.md, 7, «Parts»). */
function drawPartFrame(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, name: string, color: string, state: "normal" | "selected" | "source" | "ghost", frozen = false): void {
  ctx.save();
  const base = state === "source" ? 0.35 : 1;
  ctx.globalAlpha = base * (state === "selected" ? 0.3 : state === "ghost" ? 0.26 : frozen ? 0.07 : 0.16);
  ctx.fillStyle = color;
  roundRect(ctx, x, y, w, h, 3);
  ctx.fill();
  ctx.save();
  ctx.clip();
  ctx.globalAlpha = base * (state === "selected" ? 0.55 : 0.32);
  ctx.fillRect(x, y, w, PART_BAND);
  ctx.restore();
  const strong = state === "selected" || state === "ghost";
  ctx.globalAlpha = strong ? 1 : base * 0.6;
  ctx.lineWidth = strong ? 1.5 : 1;
  ctx.strokeStyle = strong ? T.selectNote : color;
  if (state === "ghost" || frozen) ctx.setLineDash([4, 3]);
  roundRect(ctx, x + 0.5, y + 0.5, w - 1, h - 1, 3);
  ctx.stroke();
  ctx.setLineDash([]);
  if (w > 26) {
    ctx.beginPath();
    ctx.rect(x + 5, y, w - 8, PART_BAND);
    ctx.clip();
    ctx.globalAlpha = state === "source" ? 0.4 : 1;
    ctx.fillStyle = strong ? T.text : "rgba(236,230,220,.82)";
    ctx.font = `600 10.5px ${FONT.sans}`;
    ctx.textBaseline = "middle";
    ctx.fillText(name, x + 6, y + PART_BAND / 2 + 0.5);
  }
  ctx.restore();
}

/** A small label next to what is being dragged or cut: mono, on the menu's colour. */
function drawTip(ctx: CanvasRenderingContext2D, x: number, y: number, text: string): void {
  ctx.save();
  ctx.font = `11px ${FONT.mono}`;
  const w = ctx.measureText(text).width + 14;
  ctx.fillStyle = T.bgMenu;
  ctx.strokeStyle = T.lineStrong;
  roundRect(ctx, x, y, w, 20, 5);
  ctx.fill();
  ctx.stroke();
  ctx.fillStyle = T.text;
  ctx.textBaseline = "middle";
  ctx.fillText(text, x + 7, y + 10.5);
  ctx.restore();
}

/**
 * The frame of what the piano roll shows, over the arrangement. Drawn last, after the automation
 * rows, so their opaque bands do not cut it (09/12/2026).
 */
export function drawArrangementViewport(
  s: Surface,
  layout: { totalTicks: number; startTick?: number; viewport: { start: number; end: number } | null; height: number },
): void {
  const { ctx, width } = s;
  const px = width / layout.totalTicks;
  const t0 = layout.startTick ?? 0;
  const X = (tick: number) => (tick - t0) * px;
  if (layout.viewport && X(layout.viewport.end) > 0 && X(layout.viewport.start) < width) {
    const x0 = Math.max(0, X(layout.viewport.start));
    const x1 = Math.min(width, X(layout.viewport.end));
    const h = layout.height;
    ctx.fillStyle = T.viewportFill;
    roundRect(ctx, x0, 0, x1 - x0, h, 3);
    ctx.fill();
    ctx.strokeStyle = T.viewport;
    ctx.lineWidth = 1.5;
    roundRect(ctx, x0 + 0.75, 0.75, x1 - x0 - 1.5, h - 1.5, 3);
    ctx.stroke();
  }
}

/**
 * Expression or modulation curve (H4): a step line (each value holds until the next point) over a
 * soft fill, neutral like the pedal (curves have no author). Without points, a dashed line at the
 * value the track plays with.
 */
export function drawCurve(s: Surface, v: RollView, points: readonly { tick: number; value: number }[], defaultValue: number): void {
  const { ctx, width, height } = s;
  const y = (value: number) => Math.round(curveY(value, height)) + 0.5;
  ctx.save();
  ctx.strokeStyle = T.authorOff;
  ctx.fillStyle = T.authorOff;
  if (!points.length) {
    ctx.globalAlpha = 0.5;
    ctx.setLineDash([3, 4]);
    ctx.beginPath();
    ctx.moveTo(0, y(defaultValue));
    ctx.lineTo(width, y(defaultValue));
    ctx.stroke();
    ctx.restore();
    return;
  }
  // From the left edge with the value in force there, then each point.
  let value = defaultValue;
  for (const p of points) {
    if (p.tick > v.startTick) break;
    value = p.value;
  }
  const path: [number, number][] = [[0, y(value)]];
  for (const p of points) {
    const x = tickToX(v, p.tick);
    if (x < 0) continue;
    if (x > width) break;
    path.push([x, path.at(-1)![1]], [x, y(p.value)]);
  }
  path.push([width, path.at(-1)![1]]);
  ctx.globalAlpha = 0.16;
  ctx.beginPath();
  ctx.moveTo(0, height);
  for (const [px, py] of path) ctx.lineTo(px, py);
  ctx.lineTo(width, height);
  ctx.closePath();
  ctx.fill();
  ctx.globalAlpha = 0.9;
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  path.forEach(([px, py], i) => (i ? ctx.lineTo(px, py) : ctx.moveTo(px, py)));
  ctx.stroke();
  // The points themselves, when there is room to see them.
  // A dot where the curve starts or turns; inside a ramp the points are too close to tell apart.
  ctx.globalAlpha = 1;
  points.forEach((p, i) => {
    const x = tickToX(v, p.tick);
    if (x < 0 || x > width) return;
    const prev = points[i - 1];
    const next = points[i + 1];
    const near = (q: { tick: number } | undefined) => q !== undefined && Math.abs(tickToX(v, q.tick) - x) < 12;
    if (near(prev) && near(next)) return;
    ctx.beginPath();
    ctx.arc(x, y(p.value), 2.5, 0, Math.PI * 2);
    ctx.fill();
  });
  ctx.restore();
}

/**
 * Automation rows of the arrangement (F2.4, AU3; ESTUDIO_AUTOMATIZACION.md, 5.5): each lane as a
 * line in the colour of its track or bus (the Master's neutral) over a faint fill, with its points;
 * bus rows and the "Buses" header as quiet bands. Values go up the row as the control would show
 * them: volume and sends like the fader, the balance from left (bottom) to right (top), an effect's
 * parameter on its own scale (log for frequencies and times).
 */
export function drawAutomationRows(
  s: Surface,
  song: Song,
  rows: readonly ArrangementRow[],
  layout: {
    totalTicks: number;
    startTick?: number;
    colors: ReadonlyMap<string, string>;
    cursor: number;
    lang: "es" | "en";
    /** A gesture in progress: these points stand for the lane's until it is committed. */
    preview?: { owner: string; key: string; points: readonly AutoPoint[] } | null;
    /** The point chosen with the arrow (Supr deletes it). */
    selected?: { owner: string; key: string; index: number } | null;
  },
): void {
  const { ctx, width } = s;
  const px = width / layout.totalTicks;
  const t0 = layout.startTick ?? 0;
  const X = (tick: number) => (tick - t0) * px;
  for (const row of rows) {
    if (row.kind === "track") continue;
    if (row.kind === "add") {
      ctx.fillStyle = T.bgApp;
      ctx.fillRect(0, row.y, width, row.h);
      ctx.fillStyle = T.lineSoft;
      ctx.fillRect(0, row.y + row.h - 1, width, 1);
      continue;
    }
    if (row.kind === "buses") {
      ctx.fillStyle = T.bgPanel;
      ctx.fillRect(0, row.y, width, row.h);
      ctx.fillStyle = T.line;
      ctx.fillRect(0, row.y, width, 1);
      continue;
    }
    if (row.kind === "bus") {
      ctx.fillStyle = T.laneRow;
      ctx.fillRect(0, row.y + row.h - 1, width, 1);
      continue;
    }
    // A lane: its band, a centre line for the balance, the line and its points.
    const top = row.y + 4;
    const h = row.h - 9;
    ctx.fillStyle = T.bgApp;
    ctx.fillRect(0, row.y, width, row.h);
    ctx.fillStyle = T.lineSoft;
    ctx.fillRect(0, row.y + row.h - 1, width, 1);
    const key = parseLaneKey(row.key);
    if (key?.kind === "pan") {
      ctx.fillStyle = T.lineSoft;
      ctx.fillRect(0, Math.round(top + h / 2), width, 1);
    }
    const lane = lanesOf(song, row.owner)[row.key];
    if (!lane) continue;
    const mine = layout.preview && layout.preview.owner === row.owner && layout.preview.key === row.key;
    const points = mine ? layout.preview!.points : lane.points;
    const base = staticValue(song, row.owner, row.key);
    const frac = toFraction(song, row.key);
    const Y = (v: number) => top + h * (1 - frac(v));
    // A tall lane shows its scale (Fran, 09/12/2026): faint lines and their values on the right.
    if (row.h >= 60) {
      ctx.font = `10px ${FONT.mono}`;
      ctx.textAlign = "right";
      ctx.textBaseline = "middle";
      for (const m of scaleMarks(song, row.key, layout.lang, row.owner)) {
        const y = Math.round(Y(m.value)) + 0.5;
        ctx.fillStyle = T.lineSoft;
        ctx.fillRect(0, y, width, 1);
        ctx.fillStyle = T.text2;
        ctx.fillText(m.label, width - 4, Math.max(top + 5, Math.min(top + h - 5, y - 6)));
      }
      ctx.textAlign = "left";
    }
    const end = t0 + layout.totalTicks;
    const pts: Array<[number, number]> = [[0, Y(laneValueAt(points, t0, base))]];
    for (const p of points) if (p.tick > t0 && p.tick < end) pts.push([X(p.tick), Y(p.value)]);
    pts.push([width, Y(laneValueAt(points, end, base))]);
    const color = row.owner === "master" ? T.authorOff : (layout.colors.get(row.owner) ?? T.authorOff);
    ctx.beginPath();
    ctx.moveTo(pts[0]![0], pts[0]![1]);
    for (const [x, y] of pts) ctx.lineTo(x, y);
    ctx.lineTo(width, row.y + row.h - 1);
    ctx.lineTo(0, row.y + row.h - 1);
    ctx.closePath();
    ctx.globalAlpha = 0.12;
    ctx.fillStyle = color;
    ctx.fill();
    ctx.globalAlpha = 1;
    ctx.beginPath();
    ctx.moveTo(pts[0]![0], pts[0]![1]);
    for (const [x, y] of pts) ctx.lineTo(x, y);
    ctx.strokeStyle = color;
    ctx.lineWidth = 1.5;
    ctx.stroke();
    // Points: one dot per change (the two points of a jump, one tick apart, are one dot).
    ctx.fillStyle = color;
    let lastX = -10;
    const sel = layout.selected && layout.selected.owner === row.owner && layout.selected.key === row.key ? layout.selected.index : -1;
    points.forEach((p, i) => {
      if (p.tick < t0 || p.tick > end) return;
      const x = X(p.tick);
      if (x - lastX < 3 && i !== sel) return;
      lastX = x;
      ctx.beginPath();
      ctx.arc(x, Y(p.value), i === sel ? 3.5 : 2.5, 0, Math.PI * 2);
      ctx.fill();
      if (i === sel) {
        // The chosen point: the selected note's ring (docs/design.md, 2.8).
        ctx.strokeStyle = T.selectNote;
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.arc(x, Y(p.value), 6, 0, Math.PI * 2);
        ctx.stroke();
      }
    });
  }
}
