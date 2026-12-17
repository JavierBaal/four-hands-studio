/**
 * SKETCH ONLY (branch bocetos-audio, ESTUDIO_PISTAS_AUDIO.md, before phase A1): how audio tracks
 * would look, drawn over today's tracks and parts. `?audio=<json>` in the harness. Not merged:
 * the real audio tracks get their own type in the core in A1.
 */
import { type Song, barStart, barTicks } from "@fourhands/core";
import { FONT, T } from "../theme.js";

export interface AudioSketch {
  /** Names of the tracks drawn as audio tracks. */
  tracks: string[];
  /** Waveform of each part, by part name: its kind (shape) and a seed. */
  kinds?: Record<string, "voice" | "pad" | "loop" | "stem">;
  /** Which file a part plays and which part of it (0..1), by part name: halves of a split share a file. */
  src?: Record<string, { file: string; from: number; to: number }>;
  /** An edge being dragged: the part (by name) and the audio left out after or before it, in bars. */
  trim?: { part: string; after?: number; before?: number; label?: string };
  /** Files dragged over the arrangement: onto a track (by name) or below the tracks (null). */
  drop?: { track: string | null; bar: number; files: { name: string; bars: number; kind: "voice" | "pad" | "loop" | "stem" }[] };
  /** Parts still being prepared (converted to WAV, waveform), by name: how far (0..1). */
  preparing?: Record<string, number>;
  /** The piano roll's panel with an audio track active. */
  roll?: boolean;
}

export function audioSketch(): AudioSketch | null {
  try {
    const p = new URLSearchParams(location.search).get("audio");
    return p ? (JSON.parse(p) as AudioSketch) : null;
  } catch {
    return null;
  }
}

export function isAudioTrack(sk: AudioSketch | null, name: string): boolean {
  return !!sk && sk.tracks.includes(name);
}

function hash(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return h >>> 0;
}

/** A made-up but believable envelope (0..1) at `u` (0..1 of the file) for a kind of audio. */
function envelope(kind: string, seed: number, u: number, beats: number): number {
  const r = (k: number) => {
    const x = Math.sin((k + seed % 997) * 12.9898) * 43758.5453;
    return x - Math.floor(x);
  };
  const jitter = 0.75 + 0.25 * r(Math.floor(u * 900));
  if (kind === "pad") return (0.35 + 0.35 * Math.sin(u * Math.PI) + 0.1 * Math.sin(u * 23 + seed)) * (0.9 + 0.1 * jitter);
  if (kind === "loop") {
    const b = (u * beats) % 1;
    return (b < 0.08 ? 1 - b * 6 : 0.35 * Math.exp(-b * 3)) * jitter + 0.05;
  }
  if (kind === "stem") return (0.45 + 0.3 * Math.sin(u * 7 + seed) * Math.sin(u * 31)) * jitter;
  // A voice: phrases of uneven length with breaths between them, syllables inside, and the grain of a voice.
  const phrases = 7;
  const phrase = Math.floor(u * phrases);
  const inPhrase = (u * phrases) % 1;
  const end = 0.7 + 0.25 * r(phrase + 31);
  if (inPhrase > end || r(phrase + 50) < 0.1) return 0.015 * jitter;
  const t = inPhrase / end;
  const syllables = 5 + Math.floor(r(phrase) * 6);
  const k = t * syllables;
  const s = Math.floor(k);
  const ph = k - s;
  const syll = Math.pow(Math.sin(Math.PI * Math.min(1, ph * 1.15)), 0.6) * (0.55 + 0.45 * r(phrase * 13 + s));
  const shape = Math.min(1, t * 8) * (t > 0.85 ? 1 - (t - 0.85) / 0.15 * 0.6 : 1);
  const grain = 0.7 + 0.3 * Math.abs(Math.sin(u * 4200 + seed)) * r(Math.floor(u * 3000) + 3);
  return (0.08 + 0.85 * syll) * shape * grain * (0.7 + 0.3 * r(phrase + 7));
}

/** The waveform of a clip in a box: mirrored peaks in the track's colour. `from`/`to` (0..1) are the part of the file shown. */
export function drawWave(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, color: string, kind: string, name: string, from = 0, to = 1, alpha = 0.85): void {
  const seed = hash(name);
  const mid = y + h / 2;
  ctx.save();
  ctx.beginPath();
  ctx.rect(x, y, w, h);
  ctx.clip();
  ctx.globalAlpha = alpha;
  ctx.fillStyle = color;
  const beats = 64;
  for (let i = 0; i < w; i += 1) {
    const u = from + ((to - from) * i) / Math.max(1, w);
    const a = Math.max(0.02, envelope(kind, seed, u, beats)) * (h / 2 - 1);
    ctx.fillRect(x + i, mid - a, 1, a * 2);
  }
  ctx.globalAlpha = alpha * 0.5;
  ctx.fillRect(x, mid - 0.5, w, 1);
  ctx.restore();
}

/** A part's frame as the arrangement draws it (docs/design.md, 7, «Parts»), for the sketch's ghosts. */
export function drawGhostClip(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, color: string, name: string, kind: string): void {
  ctx.save();
  ctx.globalAlpha = 0.26;
  ctx.fillStyle = color;
  ctx.fillRect(x, y, w, h);
  ctx.globalAlpha = 1;
  ctx.setLineDash([4, 3]);
  ctx.strokeStyle = T.selectNote;
  ctx.lineWidth = 1.5;
  ctx.strokeRect(x + 0.5, y + 0.5, w - 1, h - 1);
  ctx.setLineDash([]);
  ctx.fillStyle = T.text;
  ctx.font = `600 10.5px ${FONT.sans}`;
  ctx.textBaseline = "middle";
  ctx.save();
  ctx.beginPath();
  ctx.rect(x + 5, y, w - 8, 14);
  ctx.clip();
  ctx.fillText(name, x + 6, y + 7.5);
  ctx.restore();
  ctx.restore();
  drawWave(ctx, x + 1, y + 17, w - 2, h - 20, color, kind, name, 0, 1, 0.55);
}

/** A tip like the arrangement's (mono, on the menu's colour). */
export function sketchTip(ctx: CanvasRenderingContext2D, x: number, y: number, text: string): void {
  ctx.save();
  ctx.font = `11px ${FONT.mono}`;
  const w = ctx.measureText(text).width + 14;
  ctx.fillStyle = T.bgMenu;
  ctx.strokeStyle = T.lineStrong;
  ctx.fillRect(x, y, w, 20);
  ctx.strokeRect(x + 0.5, y + 0.5, w - 1, 19);
  ctx.fillStyle = T.text;
  ctx.textBaseline = "middle";
  ctx.fillText(text, x + 7, y + 10.5);
  ctx.restore();
}

/** Ticks of `bars` bars (1-based bar positions go through barStart). */
export function barsToTicks(song: Song, bars: number): number {
  return Math.round(bars * barTicks(song.meter));
}
export function barTick(song: Song, bar: number): number {
  const whole = Math.floor(bar);
  return barStart(song.meter, whole) + Math.round((bar - whole) * barTicks(song.meter));
}
