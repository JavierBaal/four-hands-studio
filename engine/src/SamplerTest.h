#pragma once
#include <juce_core/juce_core.h>

namespace fh
{
/** The sampler (SA1; docs/audio-engine.md, 23): codes 150 to 159, or 0. */
int samplerSelfTest();
/**
 * Plays a sound with the sampler, without a device, into a 24-bit WAV at 48 kHz. `what`:
 * { file, seconds, controls: { id: value }, notes: [[time, key, duration, velocity]…],
 *   moves: [[time, control, value]…] }, times in seconds.
 */
int samplerRender (const juce::File& what, const juce::File& wav);
} // namespace fh
