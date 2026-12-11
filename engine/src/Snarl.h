// Four Hands Engine: Snarl, Four Hands' own synthesizer (ESTUDIO_SINTE.md; docs/audio-engine.md, 10.7).
//
// An instrument of the engine, in a track's slot like a plugin (so automation, Con / Sin, export,
// stems and analyze_mix reach it as they reach Kontakt). Its controls have musical names and units
// ("Low-pass cutoff", 800 Hz) because the AI designs sounds with them, and its sound is readable
// text (JSON with those same names). The sound itself is in SnarlDsp.h.
//
// SY1 (11/12/2026): the voice. Its named connections (SY2), its window (SY3) and the AI's tools
// (SY4) come next.
#pragma once

#include "SnarlDsp.h"

#include <juce_audio_processors/juce_audio_processors.h>

#include <array>
#include <memory>
#include <vector>

namespace fh
{
namespace snarl
{
class Param;
/** A control: its id (for code), its name (what the AI and the sound file use) and its unit. */
struct ParamSpec
{
    const char* id;
    const char* name;
    enum class Unit { percent, hertz, seconds, decibels, cents, semitones, octaves, count, choice } unit;
    float min, max, def;
    /** Hz and seconds are spread on a logarithmic scale; the rest, linear. */
    bool logarithmic = false;
    std::vector<const char*> choices {};
};

/** Every control of Snarl, in the order they are listed (to the AI, in the sound file, to automation). */
const std::vector<ParamSpec>& params();
int paramIndex (const char* id);

/** A control's value as text, with its unit: "800 Hz", "2.5 kHz", "12 ms", "+7 cents", "Saw". */
juce::String formatValue (const ParamSpec& p, float value);
/** The value a text means, in the control's unit ("2.5 kHz", "800", "-6 dB", "saw"). False if it means nothing. */
bool parseValue (const ParamSpec& p, const juce::String& text, float& value);

enum P : int
{
    osc1Wave, osc1Range, osc1PulseWidth,
    osc2Wave, osc2Range, osc2Pitch, osc2Fine, osc2Sync,
    osc1Level, osc2Level, noiseLevel, noiseColor, drive,
    hpCutoff, hpPeak, lpCutoff, lpPeak, filterRouting, filterMode,
    hpEnv, lpEnv, hpLfo, lpLfo, hpKeyTrack, lpKeyTrack,
    pitchEnv, pitchLfo, pitchModTarget, pwLfo,
    e1Delay, e1Attack, e1Release,
    e2Hold, e2Attack, e2Decay, e2Sustain, e2Release,
    lfoWave, lfoShape, lfoRate, lfoSync,
    voiceMode, voices, unisonVoices, unisonDetune, unisonSpread, glide, legato, bendRange, drift,
    velocity, level,
    count
};
} // namespace snarl

class Snarl final : public juce::AudioPluginInstance
{
public:
    static constexpr int kMaxVoices = 8;
    /** How a slot asks for it (Link: "load" with this id). */
    static constexpr const char* kIdentifier = "fourhands:snarl";

    Snarl();
    ~Snarl() override;

    /** Sets a control in its own unit (800 for 800 Hz; a choice by its index). False if no such id or name. */
    bool setParam (const juce::String& idOrName, float value);
    /** Sets a control from text ("800 Hz", "Saw"). Returns its text after, or empty if it did not take. */
    juce::String setParamText (const juce::String& idOrName, const juce::String& text);
    float getParam (int index) const;
    /** The sound as readable JSON: {"instrument": "Snarl", "version": 1, "sound": {"Low-pass cutoff": 800, …}}. */
    juce::String soundJson() const;
    /** Loads a sound from that JSON (missing controls go back to their default). False if it is not one. */
    bool loadSoundJson (const juce::String& json);
    /** Voices sounding now (tests). */
    int activeVoices() const;

    // AudioProcessor
    const juce::String getName() const override { return "Snarl"; }
    void fillInPluginDescription (juce::PluginDescription& d) const override;
    void prepareToPlay (double sampleRate, int maximumBlockSize) override;
    void releaseResources() override {}
    void processBlock (juce::AudioBuffer<float>& buffer, juce::MidiBuffer& midi) override;
    using AudioPluginInstance::processBlock;
    double getTailLengthSeconds() const override { return 2.0; }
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

    struct Voice;

private:
    struct Smoothed
    {
        float hpLog = 0, lpLog = 0, hpPeak = 0, lpPeak = 0, l1 = 0, l2 = 0, ln = 0, drive = 0, width = 0.5f, gain = 1;
    };

    void handle (const juce::MidiMessage& m);
    void noteOn (int note, float velocity);
    void noteOff (int note);
    void allOff (bool hard);
    void startVoice (Voice& v, int note, float velocity, bool retrigger, double detune, float pan, float gain);
    Voice* freeVoice();
    void renderVoices (float* left, float* right, int start, int n);
    void advanceLfo (int n);
    void updateSmoothed (int n);
    void monoTo (int note, bool retrigger);

    std::array<snarl::Param*, snarl::P::count> param {};
    std::vector<std::unique_ptr<Voice>> voices;
    double rate = 48000;

    // Keys
    std::vector<int> held;               // the keys down, oldest first (mono and unison)
    std::array<bool, 128> sustained {};  // released while the pedal was down
    bool pedal = false;
    float bend = 0;                      // -1 to 1
    int lastNote = -1;
    juce::uint32 age = 0;

    // The modulation generator, one for every voice (as on the hardware), per sample of a sub-block.
    double lfoPhase = 0;
    float lfoHeld = 0;
    std::array<float, 64> lfoValue {};
    snarl::Noise lfoNoise;

    Smoothed now, before;
    bool smoothedStarted = false;
    float dcLeft = 0, dcRight = 0;
    juce::uint32 seed = 1;
};

} // namespace fh
