// Four Hands Engine: the sampler, the instrument (SA1; docs/audio-engine.md, 23).
//
// It sits in a track's slot as a plugin does (like Transitions.h), so the strip, its effects, sends,
// automation, freezing, export and stems work as with any instrument. Its sound is in SamplerDsp.h.
#pragma once

#include "SamplerDsp.h"

#include <juce_audio_formats/juce_audio_formats.h>
#include <juce_audio_processors/juce_audio_processors.h>

namespace fh
{
class Sampler final : public juce::AudioPluginInstance
{
public:
    /** How a slot asks for it (Link: "load" with this id, or "sampler"). */
    static constexpr const char* kIdentifier = "fourhands:sampler";
    static constexpr int kVoices = 16;
    /** The key of the first slice (C3). */
    static constexpr int kFirstSlice = 48;
    static constexpr double kMostSeconds = 60;

    Sampler();

    /** Reads a file (its first minute). Not on the audio thread; null and why, if it cannot. */
    static std::shared_ptr<const sampler::Sound> read (const juce::File& file, juce::String& error);
    /** Message thread: plays this one from now on; what was sounding of the one before fades. */
    void setSound (std::shared_ptr<const sampler::Sound> sound, const juce::File& file);
    juce::File file() const { return path; }
    /** A control by its id, in its own units (Sampler.cpp has them); false if there is none. */
    bool set (const juce::String& id, double value);
    int sounding() const;

    // AudioPluginInstance
    const juce::String getName() const override { return "Sampler"; }
    void fillInPluginDescription (juce::PluginDescription& d) const override;
    void prepareToPlay (double rate, int block) override;
    void releaseResources() override {}
    void processBlock (juce::AudioBuffer<float>& buffer, juce::MidiBuffer& midi) override;
    using AudioPluginInstance::processBlock;
    double getTailLengthSeconds() const override { return 5.0; }
    bool acceptsMidi() const override { return true; }
    bool producesMidi() const override { return false; }
    juce::AudioProcessorEditor* createEditor() override { return nullptr; }
    bool hasEditor() const override { return false; }
    int getNumPrograms() override { return 1; }
    int getCurrentProgram() override { return 0; }
    void setCurrentProgram (int) override {}
    const juce::String getProgramName (int) override { return {}; }
    void changeProgramName (int, const juce::String&) override {}
    void getStateInformation (juce::MemoryBlock& data) override;
    void setStateInformation (const void* data, int size) override;

private:
    enum Control { tune, filter, position, size, volume, attack, release, start, end, slices, root, mode, reverse, kControls };
    struct Playing
    {
        sampler::Voice voice;
        int key = -1;
        /** Its key is down; and up, but held by the pedal. */
        bool down = false, pedalled = false;
        juce::uint32 order = 0;
    };

    double value (Control c) const { return (double) controls[(size_t) c]->get(); }
    void handle (const juce::MidiMessage& m);
    void noteOn (int key, float velocity);
    void letGo (Playing& p);
    void render (float* left, float* right, int count);
    void settle();

    std::array<juce::AudioParameterFloat*, (size_t) kControls> controls {};
    /** Some more than can be heard at once: the ones whose place was taken end their 5 ms there. */
    std::array<Playing, (size_t) kVoices + 8> voices;
    juce::uint32 order = 0;
    double rate = 48000, bend = 0, expression = 1;
    /** Where the controls that move while a note sounds are, on their way to where they are wanted. */
    double nowTune = 0, nowFilter = 0, nowGain = 1;
    bool pedal = false;

    juce::SpinLock soundLock; // held only to swap or copy the pointer
    std::shared_ptr<const sampler::Sound> sound;
    /** The ones before, until no voice uses them: they are never freed by the audio thread. */
    std::vector<std::shared_ptr<const sampler::Sound>> older;
    std::atomic<bool> changed { false };
    juce::File path;
};
} // namespace fh
