#include "Reference.h"

#include <thread>

namespace fh
{
std::unique_ptr<ReferenceAudio> readReference (const juce::File& file, juce::String& error)
{
    juce::AudioFormatManager formats;
    formats.registerBasicFormats();
    std::unique_ptr<juce::AudioFormatReader> reader { formats.createReaderFor (file) };
    if (reader == nullptr)
    {
        error = file.existsAsFile() ? "Cannot read this file (WAV, AIFF, FLAC, Ogg or MP3)" : "The file is not there";
        return {};
    }
    // Ten minutes at 192 kHz is the most it reads: a reference is a piece of music, not an album.
    const auto length = reader->lengthInSamples;
    if (length <= 0 || reader->sampleRate <= 0 || (double) length / reader->sampleRate > 600.0)
    {
        error = length <= 0 ? "The file is empty" : "The file is longer than ten minutes";
        return {};
    }
    auto out = std::make_unique<ReferenceAudio>();
    out->rate = reader->sampleRate;
    out->audio.setSize (2, (int) length);
    reader->read (&out->audio, 0, (int) length, 0, true, reader->numChannels > 1);
    if (reader->numChannels < 2)
        out->audio.copyFrom (1, 0, out->audio, 0, 0, (int) length);
    return out;
}

Analyzer::Result measureReference (const ReferenceAudio& reference)
{
    Analyzer ear (1, 0);
    ear.prepare (reference.rate);
    ear.ensureTaps ({ 0 });
    // prepare asks for a reset, applied on the ear's thread: until then it would throw away the
    // first blocks (docs/audio-engine.md, 10.2).
    ear.wake();
    for (int waited = 0; ! ear.resetApplied() && waited < 5000; ++waited)
        std::this_thread::sleep_for (std::chrono::milliseconds (1));
    constexpr int block = 512;
    const int total = reference.audio.getNumSamples();
    // The frames' "ppq" counts seconds at 120 BPM: a reference has no bars.
    const double ppqPerSample = 2.0 / reference.rate;
    for (int start = 0; start < total; start += block)
    {
        for (int waited = 0; ear.backlog() > 8 && waited < 2000; ++waited)
            std::this_thread::sleep_for (std::chrono::milliseconds (1));
        const int n = juce::jmin (block, total - start);
        while (! ear.beginBlock (n, start * ppqPerSample, ppqPerSample))
            std::this_thread::sleep_for (std::chrono::milliseconds (1));
        ear.write (0, reference.audio.getReadPointer (0, start), reference.audio.getReadPointer (1, start), n);
        ear.endBlock();
    }
    for (int waited = 0; ear.backlog() > 0 && waited < 5000; ++waited)
        std::this_thread::sleep_for (std::chrono::milliseconds (1));
    std::this_thread::sleep_for (std::chrono::milliseconds (60));
    for (auto& r : ear.results())
        if (r.key == 0)
            return r;
    return {};
}

juce::AudioBuffer<float> resampleReference (const ReferenceAudio& reference, double rate)
{
    const auto& in = reference.audio;
    if (std::abs (rate - reference.rate) < 0.5)
        return in;
    const double ratio = reference.rate / rate;
    const int length = (int) std::floor (in.getNumSamples() / ratio);
    juce::AudioBuffer<float> out (2, juce::jmax (0, length));
    for (int c = 0; c < 2; ++c)
    {
        juce::WindowedSincInterpolator interpolator;
        interpolator.process (ratio, in.getReadPointer (c), out.getWritePointer (c), out.getNumSamples(), in.getNumSamples(), 0);
    }
    return out;
}
} // namespace fh
