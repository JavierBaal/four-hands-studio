/**
 * A2 (ESTUDIO_PISTAS_AUDIO.md, 15; docs/design.md, «Clip fades and volume»): the three handles of an
 * audio clip in the arrangement, where they are and what dragging them gives. The same numbers
 * draw them (draw.ts) and find them under the mouse (Arrangement.tsx).
 */
import { CLIP_GAIN_MAX, CLIP_GAIN_MIN, type Part, type Song, clipShape, secondsAt, tickAtSeconds } from "@fourhands/core";

export type Grip = "fadeIn" | "fadeOut" | "gain";

/** The part of a clip where its wave is drawn. */
export interface WaveBox {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** A clip's shape in pixels: how wide its fades are, and its volume. */
export interface DrawnShape {
  fadeIn: number;
  fadeOut: number;
  gain: number;
}

/** The handles of a clip with no fades stay this far from its corners, clear of its edges. */
const INSET = 9;

export function drawnShape(song: Song, part: Pick<Part, "start" | "end" | "audio">, pxPerTick: number): DrawnShape {
  const s = clipShape(song, part);
  const from = secondsAt(song, part.start);
  return {
    // By the clock, not by the bars: over a tempo change a second is not always as wide.
    fadeIn: s.fadeIn ? (tickAtSeconds(song, from + s.fadeIn) - part.start) * pxPerTick : 0,
    fadeOut: s.fadeOut ? (part.end - tickAtSeconds(song, from + s.seconds - s.fadeOut)) * pxPerTick : 0,
    gain: s.gain,
  };
}

/** Where a volume is in the box: 0 dB in the middle, the most at the top, the least at the bottom. */
export function gainY(box: WaveBox, gain: number): number {
  const half = box.h / 2 - 3;
  return box.y + box.h / 2 - (gain > 0 ? gain / CLIP_GAIN_MAX : -gain / CLIP_GAIN_MIN) * half;
}

/** Where each handle is; none in a clip too small to take them (the compact arrangement, or far away). */
export function gripSpots(box: WaveBox, shape: DrawnShape): Partial<Record<Grip, { x: number; y: number }>> {
  if (box.h < 16 || box.w < 30) return {};
  const inside = (x: number) => Math.max(box.x + INSET, Math.min(box.x + box.w - INSET, x));
  return {
    fadeIn: { x: inside(box.x + shape.fadeIn), y: box.y + 1 },
    fadeOut: { x: inside(box.x + box.w - shape.fadeOut), y: box.y + 1 },
    ...(box.w >= 60 ? { gain: { x: box.x + box.w / 2, y: gainY(box, shape.gain) } } : {}),
  };
}

/** The handle under the mouse, the nearest if two are. */
export function gripAt(spots: Partial<Record<Grip, { x: number; y: number }>>, mx: number, my: number): Grip | null {
  let best: { grip: Grip; far: number } | null = null;
  for (const grip of ["fadeIn", "fadeOut", "gain"] as const) {
    const at = spots[grip];
    if (!at) continue;
    const dx = Math.abs(mx - at.x);
    const dy = Math.abs(my - at.y);
    if (dx > (grip === "gain" ? 11 : 8) || dy > (grip === "gain" ? 6 : 8)) continue;
    if (!best || dx + dy < best.far) best = { grip, far: dx + dy };
  }
  return best?.grip ?? null;
}

/** The volume after dragging its handle up by `up` pixels: a fifth of a dB each, and with Shift a quarter of that. */
export function draggedGain(from: number, up: number, fine: boolean): number {
  const gain = Math.max(CLIP_GAIN_MIN, Math.min(CLIP_GAIN_MAX, from + up * (fine ? 0.05 : 0.2)));
  return Math.round(gain * 10) / 10 || 0;
}

/** A fade dragged to a song tick: as long as from the clip's edge to there, up to the other fade. */
export function draggedFade(song: Song, part: Pick<Part, "start" | "end" | "audio">, grip: "fadeIn" | "fadeOut", tick: number): number {
  const s = clipShape(song, part);
  const at = secondsAt(song, Math.max(part.start, Math.min(part.end, tick))) - secondsAt(song, part.start);
  const long = grip === "fadeIn" ? at : s.seconds - at;
  return Math.floor(Math.max(0, Math.min(long, s.seconds - (grip === "fadeIn" ? s.fadeOut : s.fadeIn))) * 1000) / 1000;
}
