// Four Hands Engine: the sequencer's tests (Sequencer.h; docs/audio-engine.md, 11).
//
//   --selftest also runs sequencerSelfTest() (codes 80 to 86); alone, --sequencer-test.
#include "SequencerTest.h"

#include "Engine.h"
#include "Sequencer.h"

#include <iostream>

namespace fh
{
namespace
{
constexpr double kRate = 48000.0;
constexpr int kBlock = 480;   // the block Windows gives in shared mode (10 ms)

/** An instrument that only writes down at which sample of the engine every message reached it. */
class Probe final : public juce::AudioPluginInstance
{
public:
    struct Heard
    {
        juce::int64 at;
        juce::MidiMessage message;
    };
    std::vector<Heard> heard;
    juce::int64 done = 0;

    Probe() : AudioPluginInstance (BusesProperties().withOutput ("Out", juce::AudioChannelSet::stereo(), true)) {}
    const juce::String getName() const override { return "Probe"; }
    void fillInPluginDescription (juce::PluginDescription& d) const override { d.name = "Probe"; d.isInstrument = true; }
    void prepareToPlay (double, int) override {}
    void releaseResources() override {}
    void processBlock (juce::AudioBuffer<float>& buffer, juce::MidiBuffer& midi) override
    {
        for (const auto m : midi)
            heard.push_back ({ done + m.samplePosition, m.getMessage() });
        done += buffer.getNumSamples();
        buffer.clear();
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

    std::vector<juce::int64> ons (int note) const
    {
        std::vector<juce::int64> out;
        for (const auto& h : heard)
            if (h.message.isNoteOn() && h.message.getNoteNumber() == note)
                out.push_back (h.at);
        return out;
    }
    int count (bool on) const
    {
        int n = 0;
        for (const auto& h : heard)
            n += (on ? h.message.isNoteOn() : h.message.isNoteOff()) ? 1 : 0;
        return n;
    }
};

struct Rig
{
    Engine engine;
    Sequencer seq { engine };
    Probe* probe = nullptr;
    juce::AudioBuffer<float> out { 2, kBlock };

    Rig()
    {
        engine.prepareOffline (kRate, kBlock);
        auto p = std::make_unique<Probe>();
        probe = p.get();
        engine.loadInstance (0, std::move (p));
    }
    /** Runs the engine block by block, the sequencer feeding before each one (as its thread does). */
    void run (double seconds)
    {
        const int blocks = (int) std::ceil (seconds * kRate / kBlock);
        for (int b = 0; b < blocks; ++b)
        {
            seq.feed (engine.currentPosition());
            out.clear();
            engine.renderOffline (out);
        }
    }
};

Sequencer::Event note (double t, int key, bool on)
{
    Sequencer::Event e;
    e.t = t;
    e.slot = 0;
    e.data[0] = (juce::uint8) (on ? 0x90 : 0x80);
    e.data[1] = (juce::uint8) key;
    e.data[2] = (juce::uint8) (on ? 100 : 0);
    return e;
}

std::shared_ptr<const Sequencer::Plan> planOf (std::vector<Sequencer::Event> events, double end, double loopStart = 0, double loopEnd = 0)
{
    auto p = std::make_shared<Sequencer::Plan>();
    std::stable_sort (events.begin(), events.end(), [] (const auto& a, const auto& b) { return a.t < b.t; });
    p->events = std::move (events);
    p->end = end;
    p->loop = loopEnd > loopStart;
    p->loopStart = loopStart;
    p->loopEnd = loopEnd;
    return p;
}

juce::int64 sampleOf (double t) { return (juce::int64) std::llround (t * kRate); }
} // namespace

int sequencerSelfTest()
{
    std::cout << "Sequencer (P1)" << std::endl;

    // 80: every note at its exact sample, whatever the block size and however far ahead it is placed.
    {
        Rig r;
        r.run (0.07);   // the engine has been running a while: the song starts mid-block
        const auto start = r.engine.currentPosition();
        const double times[] = { 0.1, 0.35, 1.2345678, 2.0 };
        std::vector<Sequencer::Event> ev;
        for (int i = 0; i < 4; ++i)
        {
            ev.push_back (note (times[i], 60 + i, true));
            ev.push_back (note (times[i] + 0.05, 60 + i, false));
        }
        r.seq.play (planOf (ev, 3.0), 0.0, 0.0);
        r.run (2.5);
        int wrong = 0;
        for (int i = 0; i < 4; ++i)
        {
            const auto got = r.probe->ons (60 + i);
            if (got.size() != 1 || got[0] != start + sampleOf (times[i]))
                ++wrong;
        }
        const auto stats = r.seq.takeStats();
        std::cout << "  exact samples: " << (4 - wrong) << " of 4; least margin " << juce::String (stats.aheadMinMs, 1) << " ms, placed late " << stats.placedLate << std::endl;
        if (wrong != 0 || stats.placedLate != 0)
        {
            std::cout << "FAIL the sequencer did not place the notes at their samples" << std::endl;
            return 80;
        }
    }

    // 81: the loop starts again at its exact sample, and the note it cuts ends before it starts again.
    {
        Rig r;
        const auto start = r.engine.currentPosition();
        // The loop 0.5 to 1.0: a note at its start cut at its end, another at 0.6 to 0.9.
        // A note right at the loop's end (72) belongs after it: it must never sound.
        r.seq.play (planOf ({ note (0.5, 50, true), note (1.0, 50, false), note (0.6, 70, true), note (0.9, 70, false), note (1.0, 72, true), note (1.1, 72, false) }, 4.0, 0.5, 1.0),
                    0.5, 0.0);
        r.run (2.2);
        const auto first = r.probe->ons (50), second = r.probe->ons (70);
        bool exact = first.size() >= 4 && second.size() >= 4;
        for (size_t i = 0; exact && i < 4; ++i)
            exact = first[i] == start + (juce::int64) i * sampleOf (0.5) && second[i] == start + sampleOf (0.1) + (juce::int64) i * sampleOf (0.5);
        // At each restart the off of the cut note comes before the new on, at the same sample.
        bool order = true;
        for (size_t i = 1; i + 1 < r.probe->heard.size(); ++i)
        {
            const auto& h = r.probe->heard[i];
            if (h.message.isNoteOn() && h.message.getNoteNumber() == 50 && i > 0)
            {
                const auto& before = r.probe->heard[i - 1];
                order = order && before.message.isNoteOff() && before.message.getNoteNumber() == 50 && before.at == h.at;
            }
        }
        double t = 0;
        r.seq.planTimeAt (r.engine.currentPosition(), t);
        const auto atEnd = r.probe->ons (72).size();
        std::cout << "  loop: " << first.size() << " passes, exact " << (exact ? "yes" : "no") << ", off before on " << (order ? "yes" : "no") << ", song now at "
                  << juce::String (t, 3) << " s, notes at its end played " << (int) atEnd << std::endl;
        if (! exact || ! order || t < 0.5 || t > 1.0 || atEnd != 0)
        {
            std::cout << "FAIL the sequencer's loop" << std::endl;
            return 81;
        }
    }

    // 82: an edit while it plays: what is not placed yet comes from the new song; a note already
    // placed whose off the new song does not have ends there, so nothing hangs.
    {
        Rig r;
        const auto start = r.engine.currentPosition();
        r.seq.play (planOf ({ note (0.2, 40, true), note (1.5, 40, false), note (1.2, 41, true), note (1.3, 41, false) }, 3.0), 0.0, 0.0);
        r.run (0.5);
        // The new song: note 40 deleted, 41 moved to 1.0, a new one at 1.4.
        r.seq.update (planOf ({ note (1.0, 41, true), note (1.1, 41, false), note (1.4, 42, true), note (1.45, 42, false) }, 3.0));
        r.run (2.0);
        const auto ons41 = r.probe->ons (41), ons42 = r.probe->ons (42);
        const int on = r.probe->count (true), off = r.probe->count (false);
        juce::int64 offAt = -1;
        for (const auto& h : r.probe->heard)
            if (h.message.isNoteOff() && h.message.getNoteNumber() == 40)
                offAt = h.at;
        std::cout << "  edit: ons " << on << ", offs " << off << ", the deleted note ended after " << juce::String ((double) (offAt - start) / kRate, 3) << " s" << std::endl;
        if (ons41.size() != 1 || ons41[0] != start + sampleOf (1.0) || ons42.size() != 1 || ons42[0] != start + sampleOf (1.4) || on != off || offAt < 0
            || offAt > start + sampleOf (0.5 + r.seq.lookahead + 0.02))
        {
            std::cout << "FAIL an edit while playing" << std::endl;
            return 82;
        }
    }

    // 83: the engine now counts as late what really is: an event placed at a sample already played.
    {
        Rig r;
        r.run (0.1);
        r.engine.takeStats();
        r.engine.scheduleAt (r.engine.currentPosition() - 100, 0, juce::MidiMessage::noteOn (1, 60, 0.5f));
        r.run (0.02);
        const auto s = r.engine.takeStats();
        std::cout << "  late counted: " << s.late << std::endl;
        if (s.late != 1)
        {
            std::cout << "FAIL a late event is not counted" << std::endl;
            return 83;
        }
    }

    // 84: automation follows the song's seconds, and at the loop's start takes its value there.
    {
        Rig r;
        auto p = std::make_shared<Sequencer::Plan>();
        Sequencer::Lane lane;
        lane.target.kind = Engine::AutomationTarget::pan;
        lane.target.index = 0;
        lane.points = { { 0.0, -1.0 }, { 1.0, 1.0 } };
        p->lanes.push_back (lane);
        p->end = 2;
        p->loop = true;
        p->loopStart = 0.0;
        p->loopEnd = 1.0;
        r.seq.play (p, 0.0, 0.0);
        r.run (0.75);
        double t = 0;
        r.seq.planTimeAt (r.engine.currentPosition(), t);
        const double mid = r.engine.automationValue (lane.target);
        r.run (0.3);   // past the loop's end: back near the start
        r.seq.planTimeAt (r.engine.currentPosition(), t);
        const double again = r.engine.automationValue (lane.target);
        const double expectAgain = -1.0 + 2.0 * t;
        std::cout << "  automation: at 0.75 s " << juce::String (mid, 3) << ", after the loop restarted (" << juce::String (t, 3) << " s) " << juce::String (again, 3) << std::endl;
        if (std::abs (mid - 0.5) > 0.03 || std::abs (again - expectAgain) > 0.03)
        {
            std::cout << "FAIL automation under the sequencer" << std::endl;
            return 84;
        }
    }

    // 85: it says where the song is, and that it ended (no loop).
    {
        Rig r;
        r.seq.play (planOf ({ note (0.1, 60, true), note (0.2, 60, false) }, 0.5), 0.25, 0.0);
        r.run (0.2);
        double t = 0;
        const bool playing = r.seq.planTimeAt (r.engine.currentPosition(), t);
        const bool endedEarly = r.seq.ended (r.engine.currentPosition());
        r.run (0.4);
        const bool endedLater = r.seq.ended (r.engine.currentPosition());
        std::cout << "  playhead: " << juce::String (t, 3) << " s (from 0.25), ended " << (endedLater ? "yes" : "no") << std::endl;
        if (! playing || std::abs (t - 0.45) > 0.011 || endedEarly || ! endedLater || r.probe->count (true) != 0)
        {
            std::cout << "FAIL the sequencer's playhead" << std::endl;
            return 85;
        }
        r.seq.stop();
        if (r.seq.planTimeAt (r.engine.currentPosition(), t))
        {
            std::cout << "FAIL the sequencer still plays after stop" << std::endl;
            return 85;
        }
    }

    // 86: what the start needs (the curves at `from`, a count-in before it) at its samples, before
    // the song's first note; the playhead says the count-in is before `from`.
    {
        Rig r;
        const auto start = r.engine.currentPosition();
        auto p = std::make_shared<Sequencer::Plan> (*planOf ({ note (2.0, 60, true), note (2.1, 60, false) }, 3.0));
        Sequencer::Event cc;
        cc.t = 2.0;
        cc.data[0] = 0xb0;
        cc.data[1] = 11;
        cc.data[2] = 90;
        p->start = { note (1.5, 84, true), note (1.55, 84, false), note (1.75, 77, true), note (1.8, 77, false), cc };
        // From 2.0 with a count-in of 0.5 s: the song's start is heard 0.6 s from now.
        r.seq.play (p, 2.0, 0.6, 7);
        r.run (0.05);
        double t = 0;
        r.seq.planTimeAt (r.engine.currentPosition(), t);
        r.run (1.0);
        const auto clicks = r.probe->ons (84), second = r.probe->ons (77), song = r.probe->ons (60);
        juce::int64 ccAt = -1;
        for (const auto& h : r.probe->heard)
            if (h.message.isController() && h.message.getControllerNumber() == 11)
                ccAt = h.at;
        // The curve comes before the first note, at the same sample.
        size_t ccIndex = 0, noteIndex = 0;
        for (size_t i = 0; i < r.probe->heard.size(); ++i)
        {
            if (r.probe->heard[i].message.isController())
                ccIndex = i;
            if (r.probe->heard[i].message.isNoteOn() && r.probe->heard[i].message.getNoteNumber() == 60)
                noteIndex = i;
        }
        const bool exact = clicks.size() == 1 && clicks[0] == start + sampleOf (0.1) && second.size() == 1 && second[0] == start + sampleOf (0.35)
                           && song.size() == 1 && song[0] == start + sampleOf (0.6) && ccAt == start + sampleOf (0.6) && ccIndex < noteIndex;
        std::cout << "  start: count-in and curves at their samples " << (exact ? "yes" : "no") << ", playhead in the count-in " << juce::String (t, 3) << " s" << std::endl;
        if (! exact || t > 1.6 || t < 1.4)
        {
            std::cout << "FAIL the sequencer's start" << std::endl;
            return 86;
        }
    }
    return 0;
}

} // namespace fh
