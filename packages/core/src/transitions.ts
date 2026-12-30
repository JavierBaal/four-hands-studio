/**
 * The transitions instrument (FX2; docs/audio-engine.md, 20): Four Hands' own, played by the engine
 * from a track's slot as a plugin is. It is a kit: each key is a transition (riser, impact, sub
 * drop…) and a note lasts what the transition lasts. So its pitches are not notes of the music:
 * whoever reads harmony, register or range skips them, as it skips drums.
 */
import { isSliced } from "./sampler-track.js";
import type { Track } from "./model.js";

/** What a track's `plugin` says for it (the engine makes it from this id: engine/src/Transitions.h). */
export const TRANSITIONS_PLUGIN = { id: "fourhands:transitions", name: "Transitions" } as const;

/** Which of its parameters is Tune, in semitones from -12 to 12; the others are percentages. */
export const TRANSITIONS_TUNE = 4;

export function isTransitions(track: Pick<Track, "output" | "plugin"> | null | undefined): boolean {
  return track?.output === "plugin" && track.plugin?.id === TRANSITIONS_PLUGIN.id;
}

/** A track whose keys choose sounds and not pitches: drums, the transitions, or a sampler in slices. */
export function isKit(track: Pick<Track, "channel" | "output" | "plugin" | "sampler"> | null | undefined): boolean {
  return track?.channel === 9 || isTransitions(track) || isSliced(track);
}
