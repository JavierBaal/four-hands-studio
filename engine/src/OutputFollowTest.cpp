// Self-test of OutputFollow.h with two made-up outputs, as the ones in the user's log.
#include "OutputFollow.h"

#include <iostream>

namespace fh
{
namespace
{
struct MadeUpOutput : juce::AudioIODevice
{
    MadeUpOutput (const juce::String& name, double r, int b) : AudioIODevice (name, "Made up"), rate (r), own (b) {}
    juce::StringArray getOutputChannelNames() override { return { "L", "R" }; }
    juce::StringArray getInputChannelNames() override { return {}; }
    juce::Array<double> getAvailableSampleRates() override { return { rate }; }
    juce::Array<int> getAvailableBufferSizes() override { return { 441, 480, 1024 }; }
    int getDefaultBufferSize() override { return own; }
    juce::String open (const juce::BigInteger&, const juce::BigInteger& out, double, int buffer) override
    {
        channels = out;
        now = buffer;
        opened = true;
        return {};
    }
    void close() override { opened = false; }
    bool isOpen() override { return opened; }
    void start (juce::AudioIODeviceCallback* c) override
    {
        playing = c;
        if (c != nullptr)
            c->audioDeviceAboutToStart (this);
    }
    void stop() override
    {
        if (auto* c = std::exchange (playing, nullptr))
            c->audioDeviceStopped();
    }
    bool isPlaying() override { return playing != nullptr; }
    juce::String getLastError() override { return {}; }
    int getCurrentBufferSizeSamples() override { return now; }
    double getCurrentSampleRate() override { return rate; }
    int getCurrentBitDepth() override { return 16; }
    juce::BigInteger getActiveOutputChannels() const override { return channels; }
    juce::BigInteger getActiveInputChannels() const override { return {}; }
    int getOutputLatencyInSamples() override { return 0; }
    int getInputLatencyInSamples() override { return 0; }

    double rate;
    int own, now = 0;
    bool opened = false;
    juce::BigInteger channels;
    juce::AudioIODeviceCallback* playing = nullptr;
};

struct MadeUpType : juce::AudioIODeviceType
{
    MadeUpType() : AudioIODeviceType ("Made up") {}
    void scanForDevices() override {}
    juce::StringArray getDeviceNames (bool inputs) const override { return inputs ? juce::StringArray() : juce::StringArray { "TV", "Headphones" }; }
    int getDefaultDeviceIndex (bool) const override { return 0; }
    int getIndexOfDevice (juce::AudioIODevice* d, bool) const override { return d == nullptr ? -1 : getDeviceNames (false).indexOf (d->getName()); }
    bool hasSeparateInputsAndOutputs() const override { return false; }
    juce::AudioIODevice* createDevice (const juce::String& out, const juce::String&) override
    {
        return out == "TV" ? new MadeUpOutput (out, 48000.0, 480) : new MadeUpOutput (out, 44100.0, 441);
    }
};
} // namespace

int outputFollowSelfTest()
{
    juce::AudioDeviceManager manager;
    manager.addAudioDeviceType (std::make_unique<MadeUpType>());
    manager.setCurrentAudioDeviceType ("Made up", true);
    const auto go = [&] (const juce::String& name, int chosen) {
        const auto error = manager.setAudioDeviceSetup (setupForOutput (manager.getAudioDeviceSetup(), name, 0, chosen), true);
        auto* d = manager.getCurrentAudioDevice();
        return error.isNotEmpty() || d == nullptr || d->getName() != name ? -1 : d->getCurrentBufferSizeSamples();
    };
    const int tv = go ("TV", 0), phones = go ("Headphones", 0), back = go ("TV", 0);
    std::cout << "following the output: blocks of " << tv << ", " << phones << " and " << back << std::endl;
    if (tv != 480 || phones != 441 || back != 480)
        return 115;
    // The one the user chose goes along.
    if (go ("Headphones", 1024) != 1024)
        return 116;
    return 0;
}
} // namespace fh
