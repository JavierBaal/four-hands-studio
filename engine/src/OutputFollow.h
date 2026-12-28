// Four Hands Engine: moving to another output when Windows does (docs/audio-engine.md, 15).
#pragma once
#include <juce_audio_devices/juce_audio_devices.h>

namespace fh
{
/**
 * The setup for the output Windows has just switched to: its own block, unless the user chose one.
 * The block of the last output does not go with it: a 48 kHz card asks for 480 samples and a
 * 44.1 kHz one for 441, and with 480 there the card has to come round twice for a block every now
 * and then, 23 ms apart instead of 11 (28/12/2026, in two weeks of the user's log).
 */
inline juce::AudioDeviceManager::AudioDeviceSetup setupForOutput (juce::AudioDeviceManager::AudioDeviceSetup setup, const juce::String& name, double chosenRate, int chosenBuffer)
{
    setup.outputDeviceName = name;
    setup.sampleRate = chosenRate;   // 0: the output's own
    setup.bufferSize = chosenBuffer; // 0: the output's own
    return setup;
}

/** Between two outputs with different blocks (codes 115 and 116). */
int outputFollowSelfTest();
} // namespace fh
