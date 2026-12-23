// Four Hands Engine: an audio file at another tempo or pitch (ESTUDIO_PISTAS_AUDIO.md, 14; phase A4;
// docs/audio-engine.md, 18). Done once to a file of its own with Rubber Band 4 (GPL-2.0-or-later),
// its "finer" engine, offline: the clip player then plays that file like any other.
#pragma once
#include <juce_audio_formats/juce_audio_formats.h>

#include <functional>
#include <utility>
#include <vector>

namespace fh
{
struct StretchedAudio
{
    juce::String error;    // empty: it went well
    double seconds = 0;    // how long the new file is
    int channels = 0;
};

/**
 * Writes `source` to `target` (a 32-bit float WAV at its own rate: a stretched peak may pass 0 dBFS)
 * so that each moment of `map` falls where it says: pairs (seconds in the source, seconds in the
 * target), rising in both, from the file's start to its end. Between two of them the speed is
 * constant, so a tempo ramp needs one every half beat or so (3.4 ms at most off a 75 to 120 BPM
 * ramp; ESTUDIO_PISTAS_AUDIO.md, 14.1).
 *
 * `semitones` moves the pitch; `formants` keeps a voice's own colour while it moves. `progress`
 * (0 to 1) is called now and then; returning false stops it and leaves nothing behind.
 */
StretchedAudio stretchAudio (const juce::File& source, const juce::File& target, const std::vector<std::pair<double, double>>& map, double semitones, bool formants,
                             const std::function<bool (double)>& progress);
} // namespace fh
