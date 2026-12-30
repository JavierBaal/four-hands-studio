// Four Hands Engine: a frozen track sounds as it did (docs/audio-engine.md, 21). Code 120.
//
// An instrument that is late and as loud as twice full scale, muted and with its fader down, is
// rendered before its fader, with its effect and without it; then the clip player takes its slot
// with that file, and what comes out has to be the same samples at the same moment.
#include "FreezeTest.h"
#include "ClipPlayer.h"
#include "Engine.h"

#include <cmath>
#include <iostream>

namespace fh
{
namespace
{
constexpr double kRate = 48000.0;
constexpr int kBlock = 480;

/** Each note is a click of level 2 followed by a tail; everything `late` samples late, as it says. */
struct LateClick : juce::AudioPluginInstance
{
    explicit LateClick (int late_) : AudioPluginInstance (BusesProperties().withOutput ("Out", juce::AudioChannelSet::stereo(), true)), late (late_), line ((size_t) juce::jmax (1, late_), 0.0f)
    {
        setLatencySamples (late);
    }
    const juce::String getName() const override { return "Late click"; }
    void fillInPluginDescription (juce::PluginDescription& d) const override { d.name = "Late click"; d.isInstrument = true; }
    void prepareToPlay (double, int) override {}
    void releaseResources() override {}
    void processBlock (juce::AudioBuffer<float>& b, juce::MidiBuffer& midi) override
    {
        auto it = midi.begin();
        for (int i = 0; i < b.getNumSamples(); ++i)
        {
            for (; it != midi.end() && (*it).samplePosition == i; ++it)
                if ((*it).getMessage().isNoteOn())
                    level = 2.0f;
            float out = level;
            level *= 0.9995f;
            if (late > 0)
            {
                std::swap (out, line[(size_t) at]);
                at = (at + 1) % late;
            }
            b.setSample (0, i, out);
            b.setSample (1, i, -0.5f * out);
        }
    }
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

    int late, at = 0;
    std::vector<float> line;
    float level = 0;
};
} // namespace

int freezeSelfTest()
{
    std::cout << "A frozen track against the track itself (an instrument 1000 samples late, at +6 dBFS)" << std::endl;
    const auto dir = juce::File::getSpecialLocation (juce::File::tempDirectory).getChildFile ("fh-freeze-selftest");
    dir.deleteRecursively();
    dir.createDirectory();
    const Engine::InsertSpec limiter { "x1", "limiter", "", false, { { "gain", 0 }, { "ceiling", -6 } } };

    // The mix of a second and a half: the track, or the file it was frozen to in its slot. Track 1 is
    // twice as late, so everything waits for it. `keys`: its notes come too, for whoever listens.
    auto mix = [&] (const juce::File& frozen, bool effects, bool keys) {
        Engine engine;
        engine.setAudioWorkers (0);
        engine.prepareOffline (kRate, kBlock);
        engine.setRouting ({ { 0, Engine::Route {} } }, {}, {}, -1);
        engine.loadInstance (1, std::make_unique<LateClick> (2000));
        if (effects)
            engine.setChain (0, { limiter });
        engine.setMix (0, 0.5, 0.0, true);
        if (frozen == juce::File())
            engine.loadInstance (0, std::make_unique<LateClick> (1000));
        else
        {
            auto player = std::make_unique<ClipPlayer>();
            player->setClips ({ frozen.getFullPathName() });
            player->setNonRealtime (true);
            engine.loadInstance (0, std::move (player));
            for (const auto& m : ClipPlayer::startMessages (0, 0.0, 0))
                engine.schedule (0, 0.0, juce::MidiMessage (m[0], m[1], m[2]));
        }
        if (frozen == juce::File() || keys)
            for (const double t : { 0.25, 0.7 })
                engine.schedule (0, t, juce::MidiMessage::noteOn (frozen == juce::File() ? 1 : 16, 60, (juce::uint8) 100));
        juce::AudioBuffer<float> out (2, (int) kRate * 3 / 2);
        out.clear();
        engine.renderOffline (out);
        // What everything waits for is not the same with the track frozen (its effect may be in the file).
        const int wait = engine.compensation();
        juce::AudioBuffer<float> song (2, out.getNumSamples() - 4000);
        for (int c = 0; c < 2; ++c)
            song.copyFrom (c, 0, out, c, wait, song.getNumSamples());
        return song;
    };

    // Frozen: muted and with its fader down, which must not matter; both ways in one pass.
    juce::File with = dir.getChildFile ("with.wav"), without = dir.getChildFile ("without.wav");
    double seconds = 0;
    {
        Engine engine;
        engine.setAudioWorkers (0);
        engine.prepareOffline (kRate, kBlock);
        engine.setRouting ({ { 0, Engine::Route {} } }, {}, {}, -1);
        engine.loadInstance (0, std::make_unique<LateClick> (1000));
        engine.loadInstance (1, std::make_unique<LateClick> (2000));
        engine.setChain (0, { limiter });
        engine.setMix (0, 0.0, 0.0, false);
        engine.beginExport (kRate);
        for (const double t : { 0.25, 0.7 })
            engine.schedule (0, t, juce::MidiMessage::noteOn (1, 60, (juce::uint8) 100));
        Engine::ExportSpec spec;
        spec.stems = { { with, Engine::StemSpec::strip, 0 }, { without, Engine::StemSpec::source, 0 } };
        spec.seconds = 1.0;
        spec.bits = 32;
        const auto result = engine.renderExport (spec, nullptr);
        engine.endExport();
        if (result.error.isNotEmpty() || ! with.existsAsFile() || ! without.existsAsFile())
        {
            std::cout << "FAIL the track was not rendered: " << result.error << std::endl;
            return 120;
        }
        seconds = result.seconds;
    }
    auto worst = [] (const juce::AudioBuffer<float>& a, const juce::AudioBuffer<float>& b) {
        float most = 0;
        for (int c = 0; c < 2; ++c)
            for (int i = 0; i < a.getNumSamples(); ++i)
                most = juce::jmax (most, std::abs (a.getSample (c, i) - b.getSample (c, i)));
        return most;
    };
    const auto itself = mix ({}, true, false);
    const auto peak = itself.getMagnitude (0, itself.getNumSamples());
    const auto inside = worst (itself, mix (with, false, false));
    const auto outside = worst (itself, mix (without, true, false));
    const auto listened = worst (itself, mix (with, false, true));
    const auto dry = worst (mix ({}, false, false), mix (without, false, false));
    std::cout << "  peak " << peak << "; off by " << inside << " with its effect inside, " << outside << " with it outside, " << dry << " without effects, " << listened
              << " with its notes there for another track; rendered " << juce::String (seconds, 2) << " s" << std::endl;
    dir.deleteRecursively();
    // The tail goes on until it is silent (0.9995 a sample: about half a second after the end), whatever the fader says.
    if (peak < 0.1f || inside > 1.0e-5f || outside > 1.0e-5f || listened > 1.0e-5f || dry > 1.0e-5f || seconds < 1.3 || seconds > 3.0)
    {
        std::cout << "FAIL a frozen track does not sound as the track" << std::endl;
        return 120;
    }
    return 0;
}
} // namespace fh
