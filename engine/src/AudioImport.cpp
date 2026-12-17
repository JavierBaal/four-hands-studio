// Four Hands Engine: preparing an audio file for an audio track (AudioImport.h).
#include "AudioImport.h"

#include <vector>

namespace fh
{
ImportedAudio importAudio (const juce::File& source, const juce::File& wav, const juce::File& peaks, const std::function<bool (double)>& progress)
{
    ImportedAudio out;
    juce::AudioFormatManager formats;
    formats.registerBasicFormats();
    std::unique_ptr<juce::AudioFormatReader> reader (formats.createReaderFor (source));
    if (reader == nullptr)
    {
        out.error = "Four Hands cannot read this file as audio";
        return out;
    }
    if (reader->sampleRate <= 0 || reader->lengthInSamples <= 0)
    {
        out.error = "The file has no audio";
        return out;
    }
    out.rate = reader->sampleRate;
    out.channels = (int) juce::jmin (2u, reader->numChannels);
    out.seconds = (double) reader->lengthInSamples / reader->sampleRate;

    std::unique_ptr<juce::AudioFormatWriter> writer;
    juce::TemporaryFile wavTemp (wav);
    if (wav != juce::File())
    {
        wav.getParentDirectory().createDirectory();
        std::unique_ptr<juce::OutputStream> stream = std::make_unique<juce::FileOutputStream> (wavTemp.getFile());
        auto options = juce::AudioFormatWriterOptions{}.withSampleRate (out.rate).withNumChannels (out.channels).withBitsPerSample (24);
        writer = juce::WavAudioFormat().createWriterFor (stream, options);
        if (writer == nullptr)
        {
            out.error = "Four Hands cannot write in the audio folder";
            return out;
        }
    }

    // The waveform: the loudest sample in every 10 ms, of both channels.
    const auto window = juce::jmax ((juce::int64) 1, (juce::int64) std::llround (out.rate * kPeakSeconds));
    std::vector<juce::uint8> bytes;
    bytes.reserve ((size_t) (reader->lengthInSamples / window + 2));
    float loudest = 0.0f;
    juce::int64 inWindow = 0;

    constexpr int chunk = 65536;
    juce::AudioBuffer<float> buffer ((int) juce::jmax (1u, reader->numChannels), chunk);
    for (juce::int64 at = 0; at < reader->lengthInSamples; at += chunk)
    {
        const int n = (int) juce::jmin ((juce::int64) chunk, reader->lengthInSamples - at);
        reader->read (&buffer, 0, n, at, true, true);
        if (writer != nullptr && ! writer->writeFromAudioSampleBuffer (buffer, 0, n))
        {
            out.error = "Four Hands could not finish writing the audio (is the disk full?)";
            return out;
        }
        for (int i = 0; i < n; ++i)
        {
            for (int c = 0; c < out.channels; ++c)
                loudest = juce::jmax (loudest, std::abs (buffer.getSample (c, i)));
            if (++inWindow == window)
            {
                const auto v = (juce::uint8) juce::jlimit (0, 255, (int) std::lround (std::sqrt (juce::jmin (1.0f, loudest)) * 255.0f));
                bytes.push_back (v);
                loudest = 0.0f;
                inWindow = 0;
            }
        }
        if (progress && ! progress ((double) (at + n) / (double) reader->lengthInSamples))
        {
            out.error = "Cancelled";
            return out;
        }
    }
    if (inWindow > 0)
    {
        const auto v = (juce::uint8) juce::jlimit (0, 255, (int) std::lround (std::sqrt (juce::jmin (1.0f, loudest)) * 255.0f));
        bytes.push_back (v);
    }
    if (writer != nullptr)
    {
        writer.reset();   // flushes and closes the file before it takes its name
        if (! wavTemp.overwriteTargetFileWithTemporary())
        {
            out.error = "Four Hands could not put the audio in its folder";
            return out;
        }
    }
    peaks.getParentDirectory().createDirectory();
    if (! peaks.replaceWithData (bytes.data(), bytes.size()))
        out.error = "Four Hands could not save the waveform";
    return out;
}
} // namespace fh
