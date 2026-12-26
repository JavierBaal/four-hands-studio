// Four Hands Engine: plugins that cannot be destroyed while the engine lives (docs/audio-engine.md, 3).
//
// The Captain and Pilot plugins of Mixed In Key have their interface in .NET, on a clock of their
// own that goes on asking the plugin where the song is after the plugin is gone. Taken out of a
// track, they read memory that is no longer theirs and bring the whole engine down, at once or some
// seconds later (four of the five times in the user's log, 16 to 26/12/2026). So the
// engine stops using them, closes their window and lets them be: that clock finds what it looks for,
// and what they take goes with the process.
#pragma once
#include <juce_audio_processors/juce_audio_processors.h>

#include <memory>
#include <vector>

namespace fh
{
class KeptPlugins
{
public:
    /** Whether a plugin has to stay once it has been made. */
    static bool mustStay (const juce::AudioPluginInstance& plugin);

    /** Ends with a plugin nobody plays any more: destroyed, or kept if it is one of those. Message thread. */
    void retire (std::unique_ptr<juce::AudioPluginInstance> plugin);

    /** How many are kept since the engine started. */
    int count() const noexcept { return (int) kept.size(); }

private:
    // Never freed, not even with the engine: it goes with its process, and destroying them then would crash it as well.
    std::vector<juce::AudioPluginInstance*> kept;
};

/** Part of --selftest: 0, or 114. */
int keptPluginsSelfTest();
} // namespace fh
