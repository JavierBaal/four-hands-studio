// Four Hands Engine: does every plugin, and every automation line, know where in the song the sound
// that reaches it is? (docs/audio-engine.md, 14.) Codes 117 and 118; alone, --song-place-test.
//
// A click on beat 4 goes through a track, a bus and the master, with another track whose instrument
// says it is 222 ms late (the user's songs with ShaperBox), so everything waits for it. A probe in
// each place writes down which beat the host said it was when the click came by.
#include "SongPlaceTest.h"
#include "Engine.h"

#include <cmath>
#include <iostream>

namespace fh
{
namespace
{
constexpr double kRate = 48000.0;
constexpr int kBlock = 480;
constexpr double kBpm = 120.0;

struct Probe : juce::AudioPluginInstance
{
    struct Knob : HostedParameter
    {
        juce::String getParameterID() const override { return "level"; }
        float getValue() const override { return value; }
        void setValue (float v) override { value = v; }
        float getDefaultValue() const override { return 0; }
        juce::String getName (int) const override { return "Level"; }
        juce::String getLabel() const override { return {}; }
        float getValueForText (const juce::String& t) const override { return t.getFloatValue(); }
        float value = 0;
    };
    /** `click`: an instrument, one sample per note-on. If not, an effect that `lag`s for real, as it says. */
    Probe (bool click_, int says, int lag) : AudioPluginInstance (click_ ? BusesProperties().withOutput ("Out", juce::AudioChannelSet::stereo(), true)
                                                                       : BusesProperties().withInput ("In", juce::AudioChannelSet::stereo(), true).withOutput ("Out", juce::AudioChannelSet::stereo(), true)),
                                             click (click_), line ((size_t) juce::jmax (1, lag), 0.0f), lags (lag)
    {
        setLatencySamples (says);
        auto k = std::make_unique<Knob>();
        level = k.get();
        addHostedParameter (std::move (k));
    }
    const juce::String getName() const override { return "Probe"; }
    void fillInPluginDescription (juce::PluginDescription& d) const override { d.name = "Probe"; d.isInstrument = click; }
    void prepareToPlay (double, int) override {}
    void releaseResources() override {}
    void processBlock (juce::AudioBuffer<float>& b, juce::MidiBuffer& midi) override
    {
        if (click)
        {
            b.clear();
            for (const auto m : midi)
                if (m.getMessage().isNoteOn())
                    for (int c = 0; c < b.getNumChannels(); ++c)
                        b.setSample (c, m.samplePosition, 1.0f);
            return;
        }
        const auto here = getPlayHead() != nullptr ? getPlayHead()->getPosition() : juce::Optional<juce::AudioPlayHead::PositionInfo>();
        for (int i = 0; i < b.getNumSamples(); ++i)
        {
            const float in = b.getSample (0, i);
            if (in > 0.01f && beat < 0 && here.hasValue())
            {
                beat = here->getPpqPosition().orFallback (-1) + i * kBpm / 60.0 / kRate;
                // The bar is the one its block starts in, which may be the one before the click's.
                const double first = here->getPpqPosition().orFallback (-1), start = here->getPpqPositionOfLastBarStart().orFallback (-1);
                bar = start <= first + 1e-9 && first < start + 4.0 && std::abs (std::remainder (start, 4.0)) < 1e-9;
                seconds = here->getTimeInSeconds().orFallback (-1) + i / kRate;
                knob = level->value;
                heard = in;
            }
            float out = in;
            if (lags > 0)
            {
                out = line[(size_t) at];
                line[(size_t) at] = in;
                at = (at + 1) % lags;
            }
            for (int c = 0; c < b.getNumChannels(); ++c)
                b.setSample (c, i, out);
        }
    }
    using AudioPluginInstance::processBlock;
    double getTailLengthSeconds() const override { return 0; }
    bool acceptsMidi() const override { return click; }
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

    bool click;
    std::vector<float> line;
    int lags, at = 0;
    Knob* level = nullptr;
    bool bar = false;
    double beat = -1, seconds = -1, knob = -1, heard = -1;
};
} // namespace

int songPlaceSelfTest()
{
    std::cout << "Where in the song each effect thinks it is (a click on beat 4, 222 ms of plugins)" << std::endl;
    constexpr int late = 10656; // 222 ms
    constexpr int lag = 1000;   // an effect before the second probe of the track, and one in the bus
    Engine engine;
    engine.setAudioWorkers (0);
    engine.prepareOffline (kRate, kBlock);
    std::map<juce::String, Probe*> probes;
    engine.makePlugin = [&] (const juce::String& id) {
        const int l = id.startsWith ("lag") ? lag : 0;
        auto p = std::make_unique<Probe> (false, l, l);
        probes[id] = p.get();
        return p;
    };
    engine.loadInstance (0, std::make_unique<Probe> (true, 0, 0));
    engine.loadInstance (1, std::make_unique<Probe> (true, late, 0)); // silent: only its latency counts
    const auto fx = [] (std::initializer_list<const char*> ids) {
        std::vector<Engine::InsertSpec> out;
        for (auto* id : ids)
        {
            Engine::InsertSpec s;
            s.id = id;
            s.kind = "plugin";
            s.pluginId = id;
            out.push_back (s);
        }
        return out;
    };
    Engine::Route toBus;
    toBus.out = 0;
    engine.setRouting ({ { 0, toBus } }, { { 0, Engine::Route {} } }, { 0 }, -1);
    engine.setChain (0, fx ({ "track", "lag1", "track, after another" }));
    engine.setChain (Engine::kBusChain, fx ({ "bus", "lag2", "bus, after another" }));
    engine.setChain (Engine::kMasterChain, fx ({ "master" }));

    // From beat 2 (a second before the click), at 120. Every line goes up with the song: 0 on beat 2, 1 on beat 6.
    engine.scheduleTransport (0, { true, 2.0, kBpm, 4, 4, 0.0 });
    engine.schedule (0, 1.0, juce::MidiMessage::noteOn (1, 60, (juce::uint8) 100));
    using T = Engine::AutomationTarget;
    const auto ramp = [&] (T t) { engine.automate (t, false, { { 0.0, 0.0 }, { 2.0, 1.0 } }, false); };
    for (const auto& [id, p] : probes)
    {
        T t;
        t.kind = T::param;
        t.id = id;
        t.paramIndex = 0;
        ramp (t);
    }
    for (auto kind : { T::gain, T::busGain, T::master })
    {
        T t;
        t.kind = kind;
        ramp (t);
    }
    juce::AudioBuffer<float> out (2, (int) kRate * 2);
    out.clear();
    engine.renderOffline (out);

    bool places = true, lines = true;
    for (auto* id : { "track", "track, after another", "bus", "bus, after another", "master" })
    {
        const auto& p = *probes[id];
        const double ms = (p.beat - 4.0) * 60000.0 / kBpm;
        const double knobMs = (p.knob - 0.5) * 2000.0;
        std::cout << "  " << juce::String (id).paddedRight (' ', 22) << " tempo " << juce::String (ms, 2) << " ms off, " << (p.bar ? "its bar" : "another bar") << "; its automated knob " << juce::String (knobMs, 1) << " ms off" << std::endl;
        places = places && std::abs (ms) < 0.05 && p.bar && std::abs (p.seconds - 2.0) < 1e-4;
        lines = lines && std::abs (knobMs) <= 10.5; // a plugin's knob moves once a block
    }
    // The click meets each fader half way up: 0.5, 0.25 and 0.125.
    const double fader = probes["bus"]->heard, bus = probes["master"]->heard / juce::jmax (1e-9, fader), master = out.getMagnitude (0, 0, out.getNumSamples()) / juce::jmax (1e-9, probes["master"]->heard);
    std::cout << "  automated volume: track " << juce::String ((fader - 0.5) * 2000.0, 1) << ", bus " << juce::String ((bus - 0.5) * 2000.0, 1) << ", master " << juce::String ((master - 0.5) * 2000.0, 1) << " ms off" << std::endl;
    for (double f : { fader, bus, master })
        lines = lines && std::abs (f - 0.5) < 0.0005;
    if (! places)
    {
        std::cout << "FAIL a plugin is told another place in the song than its sound's" << std::endl;
        return 117;
    }
    if (! lines)
    {
        std::cout << "FAIL an automation line does not fall on the sound" << std::endl;
        return 118;
    }
    return 0;
}
} // namespace fh
