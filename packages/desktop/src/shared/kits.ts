/** The tracks whose keys choose sounds and not pitches (core's `isKit`, but for drums): the names of their keys. */
import { type Track, isSliced, isTransitions } from "@fourhands/core";
import type { Lang } from "./i18n.js";
import { sliceOfKey, slicesKeyboard } from "./sampler.js";
import { transitionName, transitionsKeyboard } from "./transitions.js";

/** Its keyboard in the piano roll; null for the tracks that play notes. */
export function kitKeyboard(track: Track | null | undefined, lang: Lang): ReturnType<typeof transitionsKeyboard> | null {
  return isTransitions(track) ? transitionsKeyboard(lang) : isSliced(track) ? slicesKeyboard(track!.sampler) : null;
}

/** "Riser", "Trozo 3"; undefined where a key has no name of its own. */
export function kitKeyName(track: Track | null | undefined, pitch: number, lang: Lang): string | undefined {
  if (isTransitions(track)) return transitionName(pitch, lang);
  const n = isSliced(track) ? sliceOfKey(track!.sampler, pitch) : undefined;
  return n === undefined ? undefined : `${lang === "es" ? "Trozo" : "Slice"} ${n}`;
}
