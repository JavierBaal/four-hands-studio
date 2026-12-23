// Four Hands Engine: an audio file at another tempo or pitch (AudioStretch.h).
#include "AudioStretch.h"

#include <rubberband/RubberBandStretcher.h>

#include <cmath>
#include <map>

namespace fh
{
StretchedAudio stretchAudio (const juce::File& source, const juce::File& target, const std::vector<std::pair<double, double>>& map, double semitones, bool formants,
                             const std::function<bool (double)>& progress)
{
    using RB = RubberBand::RubberBandStretcher;
    StretchedAudio out;
    auto fail = [&out] (const char* why) {
        out.error = why;
        return out;
    };

    if (map.size() < 2 || map.front().first != 0.0 || map.front().second != 0.0)
        return fail ("The tempo map must go from the start of the file to its end");
    for (size_t i = 1; i < map.size(); ++i)
        if (! (map[i].first > map[i - 1].first) || ! (map[i].second > map[i - 1].second))
            return fail ("The tempo map must rise");

    juce::AudioFormatManager formats;
    formats.registerBasicFormats();
    std::unique_ptr<juce::AudioFormatReader> reader (formats.createReaderFor (source));
    if (reader == nullptr || reader->sampleRate <= 0 || reader->lengthInSamples <= 0)
        return fail ("Four Hands cannot read this file as audio");
    const double rate = reader->sampleRate;
    const auto length = reader->lengthInSamples;
    const int channels = (int) juce::jmin (2u, reader->numChannels);
    const auto wanted = (juce::int64) std::llround (map.back().second * rate);
    const double ratio = (double) wanted / (double) length;
    if (ratio < 0.1 || ratio > 10.0)
        return fail ("The tempo is too far from the audio's own");

    int options = RB::OptionProcessOffline | RB::OptionEngineFiner | RB::OptionChannelsTogether;
    if (formants)
        options |= RB::OptionFormantPreserved;
    RB stretcher ((size_t) std::llround (rate), (size_t) channels, options, ratio, std::pow (2.0, semitones / 12.0));
    stretcher.setExpectedInputDuration ((size_t) length);
    std::map<size_t, size_t> frames;
    for (size_t i = 1; i + 1 < map.size(); ++i)
    {
        const auto from = (juce::int64) std::llround (map[i].first * rate);
        const auto to = (juce::int64) std::llround (map[i].second * rate);
        if (from > 0 && from < length && to > 0 && to < wanted)
            frames[(size_t) from] = (size_t) to;
    }
    if (! frames.empty())
        stretcher.setKeyFrameMap (frames);

    target.getParentDirectory().createDirectory();
    juce::TemporaryFile temp (target);
    std::unique_ptr<juce::OutputStream> stream = std::make_unique<juce::FileOutputStream> (temp.getFile());
    auto writer = juce::WavAudioFormat().createWriterFor (stream, juce::AudioFormatWriterOptions{}.withSampleRate (rate).withNumChannels (channels).withBitsPerSample (32));
    if (writer == nullptr)
        return fail ("Four Hands cannot write in the audio folder");

    constexpr int chunk = 4096;
    juce::AudioBuffer<float> in ((int) juce::jmax (1u, reader->numChannels), chunk);
    // The file twice: once for the stretcher to find its hits, once to stretch it. The first is
    // about a tenth of the work.
    constexpr double kStudy = 0.1;
    double said = 0;
    auto goesOn = [&] (double done) {
        if (! progress || done - said < 0.01)
            return true;
        said = done;
        return progress (juce::jmin (1.0, done));
    };
    for (juce::int64 at = 0; at < length; at += chunk)
    {
        const int n = (int) juce::jmin ((juce::int64) chunk, length - at);
        reader->read (&in, 0, n, at, true, true);
        stretcher.study (in.getArrayOfReadPointers(), (size_t) n, at + n >= length);
        if (! goesOn (kStudy * (double) (at + n) / (double) length))
            return fail ("Cancelled");
    }
    juce::AudioBuffer<float> made (channels, 16384);
    juce::int64 written = 0;
    bool full = false;
    auto drain = [&] {
        int ready = 0;
        while ((ready = stretcher.available()) > 0)
        {
            const auto got = (int) stretcher.retrieve (made.getArrayOfWritePointers(), (size_t) juce::jmin (ready, made.getNumSamples()));
            if (got <= 0)
                return;
            const int keep = (int) juce::jmin ((juce::int64) got, wanted - written);
            if (keep > 0 && ! writer->writeFromAudioSampleBuffer (made, 0, keep))
                full = true;
            written += juce::jmax (0, keep);
        }
    };
    for (juce::int64 at = 0; at < length && ! full; at += chunk)
    {
        const int n = (int) juce::jmin ((juce::int64) chunk, length - at);
        reader->read (&in, 0, n, at, true, true);
        // In small steps: the stretcher looks at its map once per step, and what it goes past a
        // point it never recovers. In steps of 4096 it was 20 ms late after eight beats of a ramp;
        // in steps of 256 it stays put over three minutes of them (ESTUDIO_PISTAS_AUDIO.md, 14.4).
        constexpr int step = 256;
        for (int from = 0; from < n; from += step)
        {
            const int count = juce::jmin (step, n - from);
            const float* parts[2] {};
            for (int c = 0; c < channels; ++c)
                parts[c] = in.getReadPointer (c, from);
            stretcher.process (parts, (size_t) count, at + from + count >= length);
            drain();
        }
        if (! goesOn (kStudy + (1.0 - kStudy) * (double) (at + n) / (double) length))
            return fail ("Cancelled");
    }
    // Exactly as long as the map says: the clip's end is where the song expects it.
    made.clear();
    while (! full && written < wanted)
    {
        const int n = (int) juce::jmin ((juce::int64) made.getNumSamples(), wanted - written);
        full = ! writer->writeFromAudioSampleBuffer (made, 0, n);
        written += n;
    }
    writer.reset();   // flushes and closes the file before it takes its name
    if (full)
        return fail ("Four Hands could not finish writing the audio (is the disk full?)");
    if (! temp.overwriteTargetFileWithTemporary())
        return fail ("Four Hands could not put the audio in its folder");
    out.seconds = (double) wanted / rate;
    out.channels = channels;
    return out;
}
} // namespace fh
