#pragma once
// The reference track (F2.4, second part; docs/audio-engine.md, 10.3): a file the user compares
// the mix with. Read whole, measured by the AI's ear as the Master is, and played outside the mix.

#include <juce_audio_formats/juce_audio_formats.h>

#include "Analyzer.h"

namespace fh
{
struct ReferenceAudio
{
    juce::AudioBuffer<float> audio; // stereo (a mono file is copied to both sides)
    double rate = 0;
};

/** Reads a WAV, AIFF, FLAC, Ogg or MP3 file whole. Any thread. */
std::unique_ptr<ReferenceAudio> readReference (const juce::File& file, juce::String& error);

/** Its measurements, as the Master's: loudness, range, true peak, bands and stereo per second. */
Analyzer::Result measureReference (const ReferenceAudio& reference);

/** The same audio at `rate` (the sound card's), to play it. */
juce::AudioBuffer<float> resampleReference (const ReferenceAudio& reference, double rate);
} // namespace fh
