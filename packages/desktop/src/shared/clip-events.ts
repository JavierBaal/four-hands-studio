/**
 * A1 (ESTUDIO_PISTAS_AUDIO.md; docs/audio-engine.md, 16): an audio track's clips as the engine's
 * clip player hears them. Each start and end is a three-byte MIDI message the sequencer places at
 * its sample, as it places notes (engine/src/ClipPlayer.h): CC 102–106 the offset in the file in
 * microseconds (seven bits each), CC 107–108 which file of the track, a note-on starts it on a
 * voice, a note-off ends that voice. A clip that follows the song's tempo plays its stretched copy
 * (clip-fit.ts), and the offsets are in that copy.
 *
 * A2: a clip with a volume or fades says so before its start (`clipShapeBytes`): five values, each
 * in the same five controllers as the offset and named by CC 109 after them. Without them the
 * messages are the ones of always.
 */
import { type ClipShape, type Part, type Song, clipShape, clipSoundingSecond, isAudioTrack, secondsAt, trackParts } from "@fourhands/core";
import { clipPlays } from "./clip-fit.js";

/** The files an audio track plays, in the order the engine numbers them (by name: stable). */
export function clipFiles(song: Song, trackId: string): string[] {
  const files = new Set<string>();
  for (const p of trackParts(song, trackId)) if (p.audio) files.add(clipPlays(song, p).file);
  return [...files].sort();
}

/** Up to 35 bits, seven in each of CC 102 to 106, the most significant first. */
function numberBytes(value: number): number[][] {
  return Array.from({ length: 5 }, (_, i) => [0xb0, 102 + i, Math.floor(value / 2 ** (7 * (4 - i))) & 0x7f]);
}
const micros = (seconds: number): number => Math.max(0, Math.round(seconds * 1e6));

/**
 * A clip's volume and fades for the start that comes next, `at` seconds into the clip
 * (ClipPlayer::shapeMessages): so a start in the middle of a fade goes on from where it is.
 */
export function clipShapeBytes(shape: ClipShape, at: number): number[][] {
  if (!shape.gain && !shape.fadeIn && !shape.fadeOut) return [];
  // The volume in hundredths of a dB, from -100 dB up: never negative.
  const values = [Math.round(shape.gain * 100) + 10000, micros(shape.fadeIn), micros(shape.fadeOut), micros(shape.seconds), micros(at)];
  return values.flatMap((value, field) => [...numberBytes(value), [0xb0, 109, field]]);
}

/** The messages that start file `clip` at `offset` seconds on `voice` (ClipPlayer::startMessages). */
export function clipStartBytes(clip: number, offset: number, voice: number): number[][] {
  const out = numberBytes(micros(offset));
  out.push([0xb0, 107, (clip >> 7) & 0x7f], [0xb0, 108, clip & 0x7f], [0x90, voice & 0x7f, 127]);
  return out;
}

export function clipStopBytes(voice: number): number[] {
  return [0x80, voice & 0x7f, 0];
}

/** A clip event at a song tick (or at a moment `t` in seconds, for the starts in the middle). */
export interface ClipEvent {
  tick: number;
  strip: number;
  data: number[];
}

interface ClipInfo {
  part: Part;
  strip: number;
  clip: number;
  voice: number;
}

/** Every clip of the song's audio tracks, with its strip, its file's number and its voice. */
function clipsOf(song: Song, stripOf: (trackId: string) => number | null): ClipInfo[] {
  const out: ClipInfo[] = [];
  for (const id of song.trackOrder) {
    const track = song.tracks[id];
    if (!isAudioTrack(track)) continue;
    const strip = stripOf(id);
    if (strip === null) continue;
    const files = clipFiles(song, id);
    trackParts(song, id).forEach((part, i) => {
      if (part.audio) out.push({ part, strip, clip: files.indexOf(clipPlays(song, part).file), voice: i % 128 });
    });
  }
  return out;
}

/** Everything that starts a clip at a song tick, its own start or inside it. */
function startAt(song: Song, c: ClipInfo, tick: number): number[][] {
  const into = secondsAt(song, tick) - secondsAt(song, c.part.start);
  return [...clipShapeBytes(clipShape(song, c.part), into), ...clipStartBytes(c.clip, clipSoundingSecond(song, c.part, tick), c.voice)];
}

/**
 * The clips' starts and ends between `from` and `to` (ticks), as notes are: a clip that starts
 * there plays from its start; one that reaches `cutAt` ends there (a loop's end, an export's end).
 * `frozenCutAt`: the same for frozen tracks, whose audio has the ring of their last notes in it.
 */
export function clipEvents(song: Song, stripOf: (trackId: string) => number | null, from: number, to: number, cutAt = Infinity, frozenCutAt = cutAt): ClipEvent[] {
  const out: ClipEvent[] = [];
  for (const c of clipsOf(song, stripOf)) {
    if (c.part.start < from || c.part.start >= to) continue;
    for (const data of startAt(song, c, c.part.start)) out.push({ tick: c.part.start, strip: c.strip, data });
    out.push({ tick: Math.min(c.part.end, song.tracks[c.part.trackId]?.frozen ? frozenCutAt : cutAt), strip: c.strip, data: clipStopBytes(c.voice) });
  }
  return out;
}

/**
 * The clips already sounding at `tick` (a playback that starts there, or the loop starting again):
 * each starts there, at the right point of its file. Their ends come with `clipEvents`... except
 * for these, whose start was before: their end is given here, cut at `cutAt`.
 */
export function clipsSoundingAt(song: Song, stripOf: (trackId: string) => number | null, tick: number, cutAt = Infinity, frozenCutAt = cutAt): { starts: ClipEvent[]; ends: ClipEvent[] } {
  const starts: ClipEvent[] = [];
  const ends: ClipEvent[] = [];
  for (const c of clipsOf(song, stripOf)) {
    if (!(c.part.start < tick && tick < c.part.end)) continue;
    for (const data of startAt(song, c, tick)) starts.push({ tick, strip: c.strip, data });
    ends.push({ tick: Math.min(c.part.end, song.tracks[c.part.trackId]?.frozen ? frozenCutAt : cutAt), strip: c.strip, data: clipStopBytes(c.voice) });
  }
  return { starts, ends };
}
