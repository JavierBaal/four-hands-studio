#include "PluginWindow.h"
#include "LetForward.h"

#include <iostream>

namespace fh
{
int TouchWatch::last (bool mouseDown)
{
    const auto one = loose.exchange (kNone);
    if (one >= 0 && mouseDown)
        touched.store (one);
    return touched.load();
}

void TouchWatch::audioProcessorParameterChanged (juce::AudioProcessor*, int index, float)
{
    if (held.load() > 0)
        return;
    int expected = kNone;
    if (! loose.compare_exchange_strong (expected, index) && expected != index)
        loose.store (kSeveral);
}

void TouchWatch::audioProcessorParameterChangeGestureBegin (juce::AudioProcessor*, int index)
{
    held.fetch_add (1);
    touched.store (index);
}

void TouchWatch::audioProcessorParameterChangeGestureEnd (juce::AudioProcessor*, int)
{
    // A plugin that ends what it never began must not leave this below zero.
    auto now = held.load();
    while (now > 0 && ! held.compare_exchange_weak (now, now - 1)) {}
}

namespace
{
constexpr int kStripHeight = 38;

// The app's colours (docs/design.md, 2).
const juce::Colour kCard { 0xff24211d }, kLine { 0xff35302a }, kControl { 0xff2a2622 }, kHover { 0xff332e29 }, kLineOn { 0xff5a5248 }, kText { 0xffece6dc }, kText2 { 0xffa89f92 };

juce::Font stripFont (bool strong = false)
{
    return juce::Font (juce::FontOptions (14.0f, strong ? juce::Font::bold : juce::Font::plain));
}

int widthOf (const juce::Font& font, const juce::String& text)
{
    return (int) std::ceil (juce::GlyphArrangement::getStringWidth (font, text));
}

class StripButton final : public juce::Button
{
public:
    StripButton() : juce::Button ({}) { setWantsKeyboardFocus (false); }
    void setLabel (const juce::String& label)
    {
        if (getButtonText() == label)
            return;
        setButtonText (label);
        setTitle (label);
    }
    int idealWidth() const { return widthOf (stripFont(), getButtonText()) + 22; }
    bool strong = false;

private:
    void paintButton (juce::Graphics& g, bool over, bool down) override
    {
        const auto r = getLocalBounds().toFloat().reduced (0.5f);
        g.setColour (over || down ? kHover : strong ? kControl : kCard);
        g.fillRoundedRectangle (r, 7.0f);
        g.setColour (strong || over ? kLineOn : kLine);
        g.drawRoundedRectangle (r, 7.0f, 1.0f);
        g.setColour (strong || over ? kText : kText2);
        g.setFont (stripFont());
        g.drawText (getButtonText(), getLocalBounds(), juce::Justification::centred, false);
    }
};

class Strip final : public juce::Component, private juce::Timer
{
public:
    Strip (juce::AudioProcessor& p, juce::String owner, StripInfo& i) : plugin (p), who (std::move (owner)), info (i), watch (p)
    {
        addAndMakeVisible (all);
        addChildComponent (go);
        go.strong = true;
        go.onClick = [this] {
            const bool has = automated();
            if (has)
                letTheAppForward();
            say (has ? "lane" : "automate");
        };
        all.onClick = [this] {
            letTheAppForward();
            say ("all");
        };
        refresh();
        startTimerHz (20);
    }

private:
    bool automated() const
    {
        const auto found = info.automated.find (who);
        return found != info.automated.end() && found->second.count (index) > 0;
    }

    void say (const juce::String& action) const
    {
        if (info.act)
            info.act (action, who, index, name);
    }

    void timerCallback() override
    {
        if (! isShowing())
            return;
        const auto now = watch.last (juce::ModifierKeys::getCurrentModifiersRealtime().isAnyMouseButtonDown());
        if (now != index && now >= 0)
        {
            index = now;
            name = plugin.getParameters()[index] != nullptr ? plugin.getParameters()[index]->getName (64) : juce::String();
            say ("touched");
        }
        refresh();
    }

    void refresh()
    {
        juce::String text;
        if (auto* p = index >= 0 ? plugin.getParameters()[index] : nullptr)
        {
            text = p->getCurrentValueAsText();
            const auto unit = p->getLabel();
            if (unit.isNotEmpty() && ! text.endsWithIgnoreCase (unit))
                text << " " << unit;
        }
        all.setLabel (info.all);
        go.setLabel (automated() ? info.lane : info.automate);
        const auto key = juce::String (index) + "|" + text + "|" + go.getButtonText() + "|" + info.hint;
        if (key == shown)
            return;
        shown = key;
        value = text;
        go.setVisible (index >= 0);
        resized();
        repaint();
    }

    void resized() override
    {
        auto r = getLocalBounds().withTrimmedRight (8).withSizeKeepingCentre (getWidth() - 8, 28).withX (0);
        // A narrow plugin keeps what matters: the button that automates, then the list.
        const bool roomForAll = ! go.isVisible() || getWidth() >= go.idealWidth() + all.idealWidth() + 150;
        all.setVisible (roomForAll);
        if (roomForAll)
        {
            all.setBounds (r.removeFromRight (all.idealWidth()));
            r.removeFromRight (8);
        }
        if (go.isVisible())
        {
            go.setBounds (r.removeFromRight (go.idealWidth()));
            r.removeFromRight (8);
        }
        words = r.withTrimmedLeft (12);
    }

    void paint (juce::Graphics& g) override
    {
        g.fillAll (kCard);
        g.setColour (kLine);
        g.fillRect (0, getHeight() - 1, getWidth(), 1);
        auto r = words;
        const auto put = [&] (const juce::String& text, juce::Colour colour, bool strong) {
            const auto font = stripFont (strong);
            g.setFont (font);
            g.setColour (colour);
            g.drawText (text, r, juce::Justification::centredLeft, true);
            r.removeFromLeft (juce::jmin (r.getWidth(), widthOf (font, text)));
        };
        if (index < 0)
            return put (info.hint, kText2, false);
        put (info.moved + " ", kText2, false);
        put (name, kText, true);
        if (value.isNotEmpty())
            put (juce::String::fromUTF8 ("  \xc2\xb7  ") + value, kText2, false);
    }

    juce::AudioProcessor& plugin;
    const juce::String who;
    StripInfo& info;
    TouchWatch watch;
    StripButton go, all;
    int index = -1;
    juce::String name, value, shown;
    juce::Rectangle<int> words;
};

/**
 * The strip over the plugin's editor. Either may change the size: the user drags the window, or the
 * plugin asks for another one (and may refuse the one it is given), so what the editor ends up with
 * is always what counts.
 */
class Content final : public juce::Component, private juce::ComponentListener
{
public:
    Content (std::unique_ptr<juce::Component> s, juce::AudioProcessorEditor* e) : strip (std::move (s)), editor (e)
    {
        if (strip != nullptr)
            addAndMakeVisible (*strip);
        addAndMakeVisible (*editor);
        editor->addComponentListener (this);
        follow();
    }
    ~Content() override
    {
        editor->removeComponentListener (this);
    }

private:
    int top() const { return strip != nullptr ? kStripHeight : 0; }

    void follow()
    {
        setSize (editor->getWidth(), editor->getHeight() + top());
        // The same size as before does not call resized().
        place();
    }

    void place()
    {
        if (strip != nullptr)
            strip->setBounds (0, 0, getWidth(), kStripHeight);
        editor->setTopLeftPosition (0, top());
    }

    void resized() override
    {
        if (busy)
            return;
        {
            const juce::ScopedValueSetter<bool> once (busy, true);
            editor->setBounds (0, top(), getWidth(), juce::jmax (1, getHeight() - top()));
        }
        place();
        if (editor->getWidth() != getWidth() || editor->getHeight() + top() != getHeight())
        {
            const juce::ScopedValueSetter<bool> once (busy, true);
            follow();
        }
    }

    void componentMovedOrResized (juce::Component&, bool, bool wasResized) override
    {
        if (busy || ! wasResized)
            return;
        const juce::ScopedValueSetter<bool> once (busy, true);
        follow();
    }

    std::unique_ptr<juce::Component> strip;
    std::unique_ptr<juce::AudioProcessorEditor> editor;
    bool busy = false;
};

class PluginWindow final : public juce::DocumentWindow
{
public:
    PluginWindow (juce::AudioProcessor& plugin, juce::AudioProcessorEditor* editor, const juce::String& who, StripInfo& info)
        : DocumentWindow (plugin.getName(), juce::Colour (0xff1b1916), DocumentWindow::closeButton | DocumentWindow::minimiseButton)
    {
        setUsingNativeTitleBar (true);
        const bool stretches = editor->isResizable();
        setContentOwned (new Content (info.on ? std::make_unique<Strip> (plugin, who, info) : nullptr, editor), true);
        setResizable (stretches, false);
        centreWithSize (getWidth(), getHeight());
        setAlwaysOnTop (false);
    }

    void closeButtonPressed() override { setVisible (false); }
};
} // namespace

std::unique_ptr<juce::DocumentWindow> makePluginWindow (juce::AudioProcessor& plugin, juce::AudioProcessorEditor* editor, const juce::String& who, StripInfo& info)
{
    return std::make_unique<PluginWindow> (plugin, editor, who, info);
}

// -----------------------------------------------------------------------------

namespace
{
struct MadeUpPlugin final : juce::AudioProcessor
{
    MadeUpPlugin()
    {
        for (int i = 0; i < 4; ++i)
            addParameter (new juce::AudioParameterFloat ({ "p" + juce::String (i), 1 }, "P" + juce::String (i), 0.0f, 1.0f, 0.5f));
    }
    const juce::String getName() const override { return "Made up"; }
    void prepareToPlay (double, int) override {}
    void releaseResources() override {}
    void processBlock (juce::AudioBuffer<float>&, juce::MidiBuffer&) override {}
    double getTailLengthSeconds() const override { return 0; }
    bool acceptsMidi() const override { return false; }
    bool producesMidi() const override { return false; }
    juce::AudioProcessorEditor* createEditor() override;
    bool hasEditor() const override { return true; }
    int getNumPrograms() override { return 1; }
    int getCurrentProgram() override { return 0; }
    void setCurrentProgram (int) override {}
    const juce::String getProgramName (int) override { return {}; }
    void changeProgramName (int, const juce::String&) override {}
    void getStateInformation (juce::MemoryBlock&) override {}
    void setStateInformation (const void*, int) override {}
};

/** An editor that only takes widths in steps of 100, as the plugins that keep their proportions. */
struct Stubborn final : juce::AudioProcessorEditor
{
    explicit Stubborn (MadeUpPlugin& p) : AudioProcessorEditor (p)
    {
        setResizable (true, false);
        setSize (400, 200);
    }
    // What JUCE's own hosting of a VST3 does: the plugin forgets its editor.
    ~Stubborn() override { processor.editorBeingDeleted (this); }
    void resized() override
    {
        const auto w = juce::jmax (100, getWidth() / 100 * 100);
        if (w != getWidth() || getHeight() != w / 2)
            setSize (w, w / 2);
    }
};

juce::AudioProcessorEditor* MadeUpPlugin::createEditor() { return new Stubborn (*this); }

int failed (const char* what)
{
    std::cout << "FAIL plugin window: " << what << std::endl;
    return 119;
}
} // namespace

int pluginWindowSelfTest()
{
    MadeUpPlugin plugin;
    const auto& params = plugin.getParameters();
    {
        TouchWatch watch (plugin);
        if (watch.last (true) != -1)
            return failed ("something moved before anyone touched it");
        // Automation and the AI: values set without telling the host.
        params[0]->setValue (0.9f);
        if (watch.last (true) != -1)
            return failed ("automation was taken for the user's hand");
        params[2]->beginChangeGesture();
        params[2]->setValueNotifyingHost (0.7f);
        params[2]->endChangeGesture();
        if (watch.last (false) != 2)
            return failed ("a gesture was not seen");
        // Without a gesture: one control with the mouse down is the user's; without it, or several at once, is not.
        params[1]->setValueNotifyingHost (0.2f);
        if (watch.last (false) != 2)
            return failed ("a change with no hand on the mouse counted");
        params[1]->setValueNotifyingHost (0.3f);
        if (watch.last (true) != 1)
            return failed ("a control that says no gestures was not seen");
        for (auto* p : params)
            p->setValueNotifyingHost (0.1f);
        if (watch.last (true) != 1)
            return failed ("a preset was taken for a control");
        // Ending what never began does not leave the next gesture unseen.
        params[3]->beginChangeGesture();
        params[3]->endChangeGesture();
        if (watch.last (false) != 3)
            return failed ("a second gesture was not seen");
    }
    // The window's size follows the plugin's, with the strip and without it.
    for (const bool on : { false, true })
    {
        StripInfo info;
        info.on = on;
        info.hint = "Move a control to automate it";
        info.all = "See all";
        const int extra = on ? kStripHeight : 0;
        auto window = makePluginWindow (plugin, plugin.createEditorIfNeeded(), "x1", info);
        auto* content = window->getContentComponent();
        auto* editor = plugin.getActiveEditor();
        const auto fits = [&] (int w) { return editor->getWidth() == w && editor->getHeight() == w / 2 && editor->getY() == extra && content->getWidth() == w && content->getHeight() == w / 2 + extra; };
        if (! fits (400))
            return failed ("the window does not open at the plugin's size");
        editor->setSize (600, 300);
        if (! fits (600))
            return failed ("the window does not follow the plugin");
        content->setSize (530, 400);
        if (! fits (500))
            return failed ("the plugin's own size does not win over the one dragged");
    }
    std::cout << "ok plugin window: the last control moved, and its size with the strip" << std::endl;
    return 0;
}
} // namespace fh
