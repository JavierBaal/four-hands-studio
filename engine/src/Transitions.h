// Four Hands Engine: the transitions instrument (FX2; ESTUDIO_EFECTOS_FX.md, 5; docs/audio-engine.md, 20).
//
// A kit, as a drum kit is: each key is a transition, and a note is as long as the transition, so a
// riser reaches its top exactly where its note ends. It sits in a track's slot as a plugin does, so
// the strip, its effects, automation, export and stems work as with any instrument. Its sound is in
// TransitionDsp.h.
//
// A riser has to know when it will end before it starts, and MIDI does not say. Four Hands tells it
// with the controllers its clip player already uses (ClipPlayer.h), just before the note:
//
//   CC 102..106  a number, seven bits each (most significant first)
//   CC 109       what that number is: 0, the length of the next note in microseconds; 1, how far
//                into it it starts (a playback that begins in the middle of a riser); 2, the song's
//                tonic there, 0 (C) to 11 (B); 3, a quarter note in microseconds. These two hold
//                for the notes that come after
//
// A note without a length (a key pressed by hand) lasts what is usual for its transition, and
// stops when the key is let go.
#pragma once

#include "TransitionDsp.h"

#include <juce_audio_processors/juce_audio_processors.h>

namespace fh
{
class Transitions final : public juce::AudioPluginInstance
{
public:
    /** How a slot asks for it (Link: "load" with this id). */
    static constexpr const char* kIdentifier = "fourhands:transitions";
    static constexpr int kVoices = 12;
    /** -6 dB: the voices reach -1.5 dBFS, far over any other sound of a song at the same fader (measured
        in the first real one, 25/12/2026: a riser 4 dB louder than the drop it announced). */
    static constexpr float kLevel = 0.501187f;
    /** The first key of the kit and how many there are (packages/core/src/transitions.ts has their names). */
    static constexpr int kFirstKey = 36, kKeys = 13;
    enum Field : int { length = 0, from = 1, tonic = 2, quarter = 3 };

    Transitions();

    /** The controllers that say `value` about the next note (tests; the app writes the same bytes). */
    static std::vector<std::array<juce::uint8, 3>> tell (Field field, juce::int64 value);
    int sounding() const;

    // AudioPluginInstance
    const juce::String getName() const override { return "Transitions"; }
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
    /** How far its controls move every transition from its design: -1 to 1, 0 as designed; the tune in semitones. */
    struct Moves
    {
        double brightness = 0, dirt = 0, space = 0, movement = 0, tune = 0;
    };
    struct Playing
    {
        transitions::Voice voice;
        transitions::Settings settings;
        double root = 164.81;
        int key = -1;
        bool down = false;
        juce::uint32 order = 0;
    };

    Moves wanted() const;
    static transitions::Settings moved (transitions::Settings s, const Moves& m);
    void handle (const juce::MidiMessage& m);
    void noteOn (int key, float velocity);
    void render (float* left, float* right, int count);

    juce::AudioParameterFloat* brightness = nullptr;
    juce::AudioParameterFloat* dirt = nullptr;
    juce::AudioParameterFloat* space = nullptr;
    juce::AudioParameterFloat* movement = nullptr;
    juce::AudioParameterFloat* tune = nullptr;
    Moves now;
    std::array<Playing, (size_t) kVoices> voices;
    juce::uint32 order = 0;
    double rate = 48000, beat = 0.5;
    juce::int64 number = 0, nextLength = 0, nextFrom = 0;
    int key = 0;
};
} // namespace fh
