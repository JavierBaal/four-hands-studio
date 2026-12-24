// Four Hands Engine: a hosted plugin's parameter from the text people and the AI write ("-6 dB",
// "1.2 kHz", "On", "0.5"); docs/audio-engine.md, 6.1.
//
// A plugin is asked first, but its answer cannot be taken on trust. ShaperBox 3 says it understood
// any text and answers 0 (24/12/2026), so everything the AI wrote in it ended at zero; others do not
// read text at all, and JUCE then takes "-12 dB" as the value -12. What every plugin does well is
// the way back, showing the text of a value: that is what tells whether an answer is right, and
// where the wanted value is looked for when it is not.
#pragma once
#include <juce_audio_processors/juce_audio_processors.h>

#include <optional>

namespace fh
{
/** The parameter's value (0 to 1) that reads as `text`; none if the plugin has nothing like it. */
std::optional<float> valueForText (const juce::AudioProcessorParameter& param, const juce::String& text);

/** What the parameter reads at its two ends ("-60.0 dB to 0.0 dB"), for whoever wrote something it lacks. */
juce::String rangeText (const juce::AudioProcessorParameter& param);

/** Part of --selftest: 0, or the code of the first check that failed (110 to 112). */
int paramTextSelfTest();
} // namespace fh
