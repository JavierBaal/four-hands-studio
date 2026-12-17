// Four Hands Engine: preparing an audio file for an audio track (ESTUDIO_PISTAS_AUDIO.md, 3.3;
// docs/audio-engine.md, 17).
#pragma once
#include <juce_audio_formats/juce_audio_formats.h>

#include <functional>

namespace fh
{
struct ImportedAudio
{
    juce::String error;    // empty: it went well
    double rate = 0;
    int channels = 0;
    double seconds = 0;
};

/** One value of the waveform for every this many seconds (the arrangement draws from it). */
constexpr double kPeakSeconds = 0.01;

/**
 * Reads `source` (WAV, AIFF, FLAC, Ogg or MP3). When `wav` is given, writes it there as a 24-bit
 * WAV (one or two channels, at its own rate), so a compressed file is decoded once and then read
 * and searched at once (the engine's test, PRUEBA_AUDIO_MOTOR.md). Always writes `peaks`: one byte
 * per 10 ms, the loudest sample of both channels there (0 to 255, on a square-root scale so the
 * quiet parts still show). `progress` (0 to 1) is called now and then; returning false stops it.
 */
ImportedAudio importAudio (const juce::File& source, const juce::File& wav, const juce::File& peaks, const std::function<bool (double)>& progress);
} // namespace fh
