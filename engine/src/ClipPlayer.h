// Four Hands Engine: the player of an audio track's clips (ESTUDIO_PISTAS_AUDIO.md, the engine's
// test before phase A1; docs/audio-engine.md, 16).
//
// An audio track's source is not an instrument but its clips. The player sits in the track's slot
// as if it were an instrument, so everything after the source works as it already does: the strip
// and its effects, the cores (P3), the protection (P2), the latencies (P4), export and stems. And
// the sequencer places a clip's start and end exactly as it places a note (P1), at its sample, also
// when the song starts in the middle of a clip (the plan's `start` events) or the loop starts again
// (`wrap`), because they travel as three-byte MIDI messages:
//
//   CC 102..106  the offset in the file, in microseconds, seven bits each (most significant first)
//   CC 107, 108  which clip of the track (14 bits)
//   note-on      starts it on voice `note` at that offset; note-off ends that voice (a 5 ms fade)
//   CC 120, 123  every voice ends
//
// Files are read from disk while they play, never held whole in memory (ten four-minute stems would
// take more than 700 MB): every clip has two streams (BufferingAudioReader, a few seconds ahead on
// a shared reading thread), and a start is announced to its stream as soon as the sequencer places
// it, 0.2 s and the protection ahead, so the audio is waiting when the start comes. In real time a
// sample that has not arrived is silence and is counted; offline (export) the player waits for it.
#pragma once
#include <juce_audio_formats/juce_audio_formats.h>
#include <juce_audio_processors/juce_audio_processors.h>

#include <array>
#include <atomic>
#include <memory>
#include <vector>

namespace fh
{
class ClipPlayer final : public juce::AudioPluginInstance, private juce::TimeSliceClient
{
public:
    ClipPlayer();
    ~ClipPlayer() override;

    /** The track's clips, by index (message thread). Returns the files it could not open. */
    juce::StringArray setClips (const juce::StringArray& paths);
    int numClips() const;

    /** The sequencer placed `message` for this player (its thread, under the engine's lock): announce starts. */
    void scheduled (const juce::MidiMessage& message);

    /** The three-byte messages that start clip `clip` at `offsetSeconds` into its file on `voice`. */
    static std::vector<std::array<juce::uint8, 3>> startMessages (int clip, double offsetSeconds, int voice);
    static std::array<juce::uint8, 3> stopMessage (int voice);

    /** What the controllers of a start say so far: which file, and where in it. */
    struct Latch
    {
        juce::int64 micros = 0;
        int clip = 0;
        void apply (int cc, int value);
    };

    struct Stats
    {
        juce::int64 missing = 0;   // samples that had not arrived from disk in time (heard as silence)
        int starts = 0;            // voices started
        int late = 0;              // starts that had not arrived from disk in time
    };
    Stats takeStats();

    /** How far ahead each stream reads (seconds). */
    static constexpr double kAheadSeconds = 3.0;
    /** The fade at a voice's end, and at a start that is not the file's own start (clicks). */
    static constexpr double kFadeSeconds = 0.005;

    // AudioPluginInstance
    const juce::String getName() const override { return "Four Hands Audio"; }
    void fillInPluginDescription (juce::PluginDescription& d) const override;
    void prepareToPlay (double rate, int block) override;
    void releaseResources() override {}
    void processBlock (juce::AudioBuffer<float>& buffer, juce::MidiBuffer& midi) override;
    using AudioPluginInstance::processBlock;
    double getTailLengthSeconds() const override { return 0; }
    bool acceptsMidi() const override { return true; }
    bool producesMidi() const override { return false; }
    juce::AudioProcessorEditor* createEditor() override { return nullptr; }
    bool hasEditor() const override { return false; }
    int getNumPrograms() override { return 1; }
    int getCurrentProgram() override { return 0; }
    void setCurrentProgram (int) override {}
    const juce::String getProgramName (int) override { return {}; }
    void changeProgramName (int, const juce::String&) override {}
    void getStateInformation (juce::MemoryBlock&) override {}
    void setStateInformation (const void*, int) override {}

private:
    struct Stream
    {
        std::unique_ptr<juce::BufferingAudioReader> reader;
        std::atomic<bool> busy { false };   // a voice is reading it
    };
    struct Clip
    {
        juce::String path;
        double rate = 0;
        juce::int64 length = 0;
        int channels = 0;
        std::array<std::unique_ptr<Stream>, 2> streams;
        std::atomic<int> primed { 0 };      // the stream the next start will use
    };
    struct Clips
    {
        std::vector<std::unique_ptr<Clip>> list;
    };
    struct Voice
    {
        bool on = false;
        Clip* clip = nullptr;
        Stream* stream = nullptr;
        double pos = 0;                     // in the file's samples
        int fadeIn = 0, fadeInLeft = 0;     // samples
        int fadeOutLeft = -1;               // -1: not ending
        bool first = true;                  // its first read (a start late from disk)
        std::unique_ptr<juce::Interpolators::Lagrange> resample[2];
    };
    struct Prime
    {
        std::shared_ptr<Clips> owner;       // keeps the clip alive until the reading thread is done
        Clip* clip = nullptr;
        Stream* stream = nullptr;
        juce::int64 sample = 0;
    };

    int useTimeSlice() override;
    void render (Voice& v, juce::AudioBuffer<float>& out, int from, int count);
    void startVoice (int voice, int clip, juce::int64 micros);
    void endAll();

    // The clips, swapped whole by setClips. The audio thread holds `swap` for its whole block;
    // `scheduled` is called under the engine's lock, when no block is running (Engine::process).
    std::shared_ptr<Clips> clips;
    juce::SpinLock swap;
    std::array<Voice, 128> voices;
    Latch audioLatch, schedLatch;
    juce::AbstractFifo primeFifo { 256 };
    std::array<Prime, 256> primes;
    juce::AudioBuffer<float> input, output;
    double rate = 48000;
    int fade = 240;
    std::atomic<juce::int64> missing { 0 };
    std::atomic<int> starts { 0 }, late { 0 };
    std::shared_ptr<juce::TimeSliceThread> io;
};
} // namespace fh
