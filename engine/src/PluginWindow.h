// Four Hands Engine: a plugin's own window, with a strip over it that says which control the user
// has just moved and automates it (docs/audio-engine.md, 3.1; approved by the user on 30/12/2026).
//
// The strip belongs to the engine because the window does: the app cannot draw in it. The engine
// only says what happened; the lanes are the app's.
#pragma once
#include <juce_audio_processors/juce_audio_processors.h>
#include <juce_gui_basics/juce_gui_basics.h>

#include <atomic>
#include <functional>
#include <map>
#include <memory>
#include <set>

namespace fh
{
/** What the app tells the strips: their texts, in its language, and what already has a lane. Message thread. */
struct StripInfo
{
    /** False until the app sends the texts: an app that knows nothing of strips gets windows without them. */
    bool on = false;
    juce::String hint, moved, automate, lane, all;
    /** By plugin ("x7", an effect; "#3", the instrument of strip 3): the parameters with a lane. */
    std::map<juce::String, std::set<int>> automated;
    /** `action`: "touched", "automate", "lane" or "all". `index`: -1 when nothing has been moved. */
    std::function<void (const juce::String& action, const juce::String& who, int index, const juce::String& name)> act;
};

/**
 * Which parameter the user moved last in a plugin's window. Only what the plugin says by itself
 * counts: automation and the AI set values without telling the host, so they are never taken for
 * the user's hand. Plugins may call it from any thread, the audio one too: nothing here waits.
 */
class TouchWatch final : private juce::AudioProcessorListener
{
public:
    explicit TouchWatch (juce::AudioProcessor& p) : plugin (p) { plugin.addListener (this); }
    ~TouchWatch() override { plugin.removeListener (this); }

    /** The last one moved, or -1. `mouseDown`: for the plugins that do not say when a gesture begins. */
    int last (bool mouseDown);

private:
    void audioProcessorParameterChanged (juce::AudioProcessor*, int index, float) override;
    void audioProcessorChanged (juce::AudioProcessor*, const ChangeDetails&) override {}
    void audioProcessorParameterChangeGestureBegin (juce::AudioProcessor*, int index) override;
    void audioProcessorParameterChangeGestureEnd (juce::AudioProcessor*, int index) override;

    static constexpr int kNone = -1, kSeveral = -2;
    juce::AudioProcessor& plugin;
    std::atomic<int> touched { kNone };
    std::atomic<int> held { 0 };
    /** Changed outside any gesture since the last look: one, none or several (a preset, not a hand). */
    std::atomic<int> loose { kNone };
};

/** The window. Closing it hides it; the plugin keeps sounding. */
std::unique_ptr<juce::DocumentWindow> makePluginWindow (juce::AudioProcessor& plugin, juce::AudioProcessorEditor* editor, const juce::String& who, StripInfo& info);

/** Part of --selftest: 0, or 119. */
int pluginWindowSelfTest();
} // namespace fh
