#include "KeptPlugins.h"
#include "Engine.h"

#include <iostream>

namespace fh
{
bool KeptPlugins::mustStay (const juce::AudioPluginInstance& plugin)
{
    return plugin.getPluginDescription().manufacturerName.trim().equalsIgnoreCase ("Mixed In Key");
}

void KeptPlugins::retire (std::unique_ptr<juce::AudioPluginInstance> plugin)
{
    if (plugin == nullptr || ! mustStay (*plugin))
        return;
    // The transport goes before they do when the engine closes.
    plugin->setPlayHead (nullptr);
    kept.push_back (plugin.release());
}

namespace
{
/** An instrument that says who makes it, and tells when it is destroyed. */
class Signed final : public juce::AudioPluginInstance
{
public:
    Signed (juce::String maker, int& destroyed) : by (std::move (maker)), gone (destroyed) {}
    ~Signed() override { ++gone; }

    void fillInPluginDescription (juce::PluginDescription& d) const override
    {
        d.name = getName();
        d.manufacturerName = by;
        d.isInstrument = true;
    }
    const juce::String getName() const override { return "Signed"; }
    void prepareToPlay (double, int) override {}
    void releaseResources() override {}
    void processBlock (juce::AudioBuffer<float>& b, juce::MidiBuffer&) override { b.clear(); }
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
    const juce::String by;
    int& gone;
};
} // namespace

int keptPluginsSelfTest()
{
    // Static: the ones that stay outlive this test.
    static int others = 0, staying = 0;
    bool ok = true;
    {
        Engine engine;
        engine.loadInstance (0, std::make_unique<Signed> ("Someone Else", others));
        engine.loadInstance (0, std::make_unique<Signed> ("Mixed In Key", staying));
        ok = ok && others == 1 && engine.keptPlugins() == 0;
        // Replaced by another, and taken out.
        engine.loadInstance (0, std::make_unique<Signed> ("Mixed In Key", staying));
        engine.unload (0);
        ok = ok && staying == 0 && engine.keptPlugins() == 2 && engine.nameOf (0).isEmpty();
        // Still in a track when the engine closes.
        engine.loadInstance (1, std::make_unique<Signed> ("Mixed In Key", staying));
        engine.loadInstance (2, std::make_unique<Signed> ("Someone Else", others));
    }
    ok = ok && staying == 0 && others == 2;
    std::cout << "plugins that cannot be destroyed: " << (ok ? "kept" : "FAIL") << std::endl;
    return ok ? 0 : 114;
}
} // namespace fh
