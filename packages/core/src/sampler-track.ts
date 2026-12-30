/** Which tracks are a sampler: apart, so `isKit` and the commands can ask without depending on sampler.ts. */
import type { Track } from "./model.js";

/** What a track's `plugin` says for it (the engine makes it from this id: engine/src/Sampler.h). */
export const SAMPLER_PLUGIN = { id: "fourhands:sampler", name: "Sampler" } as const;
/** The key of the first slice (C3); the rest follow, one per semitone. */
export const SAMPLER_FIRST_SLICE = 48;

export function isSampler(track: Pick<Track, "output" | "plugin"> | null | undefined): boolean {
  return track?.output === "plugin" && track.plugin?.id === SAMPLER_PLUGIN.id;
}
/** Its keys are slices of the sound, not notes. */
export function isSliced(track: Pick<Track, "output" | "plugin" | "sampler"> | null | undefined): boolean {
  return isSampler(track) && track?.sampler?.mode === "slices";
}
