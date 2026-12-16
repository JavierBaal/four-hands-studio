/**
 * SKETCH ONLY (branch bocetos-partes, ESTUDIO_EDICION_ARREGLO.md): how parts would look in the
 * arrangement and the piano roll, drawn over the blocks of today. `?parts=<json>` in the harness.
 * Not merged: the real parts live in the core (Track.parts) in phase 1.
 */
import { type Note, type Song, type Track, barAt, barStart, orderedSections } from "@fourhands/core";
import { FONT, T } from "../theme.js";

export interface PartsSketch {
  /** Selected part: [track index, part index]. */
  sel?: [number, number];
  /** A part dragged to another track (`to`, track index) and `dx` bars later. */
  drag?: { from: [number, number]; to: number; dx: number; copy?: boolean };
  /** The scissors over a part, at a bar (1-based); `done` draws it already split. */
  split?: { at: [number, number]; bar: number; done?: boolean };
  /** Part edges in the piano roll. */
  roll?: boolean;
  /** Scissors tool chosen in the toolbar. */
  scissors?: boolean;
}

export function partsSketch(): PartsSketch | null {
  try {
    const p = new URLSearchParams(location.search).get("parts");
    return p ? (JSON.parse(p) as PartsSketch) : null;
  } catch {
    return null;
  }
}

export interface SketchPart {
  start: number;
  end: number;
  name: string;
}

/** Parts as the migration would derive them: one per section where the track plays. */
export function sketchParts(song: Song, track: Track, notes: readonly Note[], sk: PartsSketch | null, ti: number): SketchPart[] {
  if (notes.length === 0) return [];
  const sections = orderedSections(song);
  let parts: SketchPart[];
  if (sections.length === 0) {
    const first = barStart(song.meter, barAt(song.meter, notes[0]!.start));
    const lastNote = notes.reduce((m, n) => Math.max(m, n.start + n.duration), 0);
    parts = [{ start: first, end: barStart(song.meter, barAt(song.meter, Math.max(0, lastNote - 1)) + 1), name: track.name }];
  } else {
    parts = [];
    for (const sec of sections) {
      const a = barStart(song.meter, sec.startBar);
      const b = barStart(song.meter, sec.endBar + 1);
      if (notes.some((n) => n.start < b && n.start + n.duration > a)) parts.push({ start: a, end: b, name: sec.name });
    }
  }
  if (sk?.split?.done && sk.split.at[0] === ti) {
    const i = sk.split.at[1];
    const p = parts[i];
    if (p) {
      const cut = barStart(song.meter, sk.split.bar);
      parts.splice(i, 1, { ...p, end: cut }, { ...p, start: cut });
    }
  }
  return parts;
}

function round(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number): void {
  ctx.beginPath();
  ctx.roundRect(x, y, w, h, r);
}

const BAND = 14;

/** One part: frame, name band and its notes in miniature under the band. */
export function drawPart(
  ctx: CanvasRenderingContext2D,
  p: { x: number; w: number; y0: number; h: number; name: string; color: string },
  notes: readonly Note[],
  range: { lo: number; hi: number; X: (t: number) => number; from: number; to: number; shift?: number },
  state: "normal" | "selected" | "source" | "ghost",
): void {
  const { x, w, y0, h, color } = p;
  ctx.save();
  if (state === "source") ctx.globalAlpha = 0.35;
  // Body.
  ctx.fillStyle = color;
  ctx.globalAlpha *= state === "selected" ? 0.3 : state === "ghost" ? 0.26 : 0.16;
  round(ctx, x, y0, w, h, 3);
  ctx.fill();
  ctx.globalAlpha = state === "source" ? 0.35 : 1;
  // Name band.
  ctx.save();
  round(ctx, x, y0, w, h, 3);
  ctx.clip();
  ctx.fillStyle = color;
  ctx.globalAlpha *= state === "selected" ? 0.55 : 0.32;
  ctx.fillRect(x, y0, w, BAND);
  ctx.restore();
  ctx.globalAlpha = state === "source" ? 0.35 : 1;
  // Frame.
  ctx.lineWidth = state === "selected" || state === "ghost" ? 1.5 : 1;
  ctx.strokeStyle = state === "selected" || state === "ghost" ? T.text : color;
  if (state === "ghost") ctx.setLineDash([4, 3]);
  if (state === "normal" || state === "source") ctx.globalAlpha *= 0.6;
  round(ctx, x + 0.5, y0 + 0.5, w - 1, h - 1, 3);
  ctx.stroke();
  ctx.setLineDash([]);
  ctx.globalAlpha = state === "source" ? 0.35 : 1;
  // Name.
  if (w > 26) {
    ctx.save();
    ctx.beginPath();
    ctx.rect(x + 5, y0, w - 8, BAND);
    ctx.clip();
    ctx.fillStyle = state === "selected" || state === "ghost" ? T.text : "rgba(236,230,220,.82)";
    ctx.font = `600 10.5px ${FONT.sans}`;
    ctx.textBaseline = "middle";
    ctx.fillText(p.name, x + 6, y0 + BAND / 2 + 0.5);
    ctx.restore();
  }
  // Notes under the band.
  ctx.fillStyle = color;
  if (state === "ghost") ctx.globalAlpha = 0.9;
  const top = y0 + BAND + 4;
  const inner = h - BAND - 8;
  const span = Math.max(range.hi - range.lo, 1);
  for (const n of notes) {
    if (n.start < range.from || n.start >= range.to) continue;
    const nx = range.X(n.start + (range.shift ?? 0));
    const y = top + inner * (1 - (n.pitch - range.lo) / span);
    ctx.fillRect(nx, Math.round(y), Math.max(1.5, range.X(n.start + n.duration) - range.X(n.start) - 0.5), 2);
  }
  ctx.restore();
}

/** A small label next to what is being dragged (mono, on the menu colour). */
export function drawTip(ctx: CanvasRenderingContext2D, x: number, y: number, text: string): void {
  ctx.save();
  ctx.font = `11px ${FONT.mono}`;
  const w = ctx.measureText(text).width + 14;
  ctx.fillStyle = T.bgMenu;
  ctx.strokeStyle = T.lineStrong;
  round(ctx, x, y, w, 20, 5);
  ctx.fill();
  ctx.stroke();
  ctx.fillStyle = T.text;
  ctx.textBaseline = "middle";
  ctx.fillText(text, x + 7, y + 10.5);
  ctx.restore();
}
