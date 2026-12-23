// Four Hands Engine: the sequencer, the song played on the engine's own clock
// (ESTUDIO_MOTOR_TIEMPO_REAL.md, P1; docs/audio-engine.md, 11).
//
// Before (until 12/12/2026) the window was the sequencer: every 25 ms it worked out the next 200 ms
// with its own clock and sent each note as "in X seconds", through the main process to the engine,
// which placed it at "my position now + X". Whatever the trip took was added to the note, the
// position moved in steps of a block (10 ms), so every batch landed 0 to 10 ms off, and a window
// busy for more than 200 ms made the notes late. Exporting never had that problem: it gets the whole
// song with every note at its sample.
//
// Now Four Hands sends the song (or the loop) as a plan in the song's own seconds, once when it
// plays and again whenever it changes; this thread, inside the engine, places every note, transport
// point and automation point at its exact sample of the engine's clock a little ahead of time, and
// loops by itself. The window only draws where the engine says the song is.
#pragma once

#include "Engine.h"

#include <functional>
#include <map>
#include <set>
#include <memory>
#include <vector>

namespace fh
{
class Sequencer final : private juce::Thread
{
public:
    struct Event
    {
        double t = 0;          // seconds of the plan (the song from its start)
        int slot = 0;
        int strip = -1;        // the built-in sounds' strip (A2), or -1
        juce::uint8 data[3] {};
        int size = 3;
        juce::MidiMessage message() const { return juce::MidiMessage (data, size); }
    };
    struct TransportAt
    {
        double t = 0;
        Engine::TransportPoint point;
    };
    struct Lane
    {
        Engine::AutomationTarget target;
        bool db = false;
        std::vector<std::pair<double, double>> points;   // (t, value), in time order
        double valueAt (double t) const;
    };
    struct Plan
    {
        std::vector<Event> events;       // in time order; a note-off before a note-on at the same time
        std::vector<Event> wrap;         // sent at every start of the loop (the curves as they stand there)
        std::vector<Event> start;        // `play` only: placed once, relative to `from` (the curves there, a count-in before it)
        std::vector<TransportAt> transport;
        std::vector<Lane> lanes;
        double end = 0;                  // where the song ends (without a loop it plays on, silent)
        bool loop = false;
        double loopStart = 0, loopEnd = 0;
    };

    explicit Sequencer (Engine& engine);
    ~Sequencer() override;

    /** A plan from Four Hands' message (`play` or `planUpdate`); null and an error if it is not one. */
    static std::shared_ptr<const Plan> parse (const juce::var& message, juce::String& error);

    /**
     * Plays `plan` from `from` (its seconds), starting `startDelay` seconds after the engine's now.
     * `id` comes back with every playhead, so Four Hands knows which playback it is about.
     */
    void play (std::shared_ptr<const Plan> plan, double from, double startDelay, int id = 0);
    /** The song changed while playing: what is not placed yet comes from the new plan. */
    void update (std::shared_ptr<const Plan> plan);
    /**
     * An audio track's slot got other files while playing (a clip that finished adjusting to the
     * tempo, one added next to another): its player is silent now, and at the next `update` the
     * clips the song has there start again, each at its point of its file.
     */
    void clipsChanged (int slot);
    void stop();
    bool isPlaying() const;
    /** Where the song is (its seconds) at the engine's sample `at`; false when stopped. */
    bool planTimeAt (juce::int64 at, double& t) const;
    /** True when the song (without a loop) is past its end at the engine's sample `at`. */
    bool ended (juce::int64 at) const;

    /** Places everything due before `now` + the lookahead (the thread calls it; tests call it by hand). */
    void feed (juce::int64 now);
    /** Starts its thread (the engine with a device); tests feed by hand instead. */
    void start();
    /** Stops its thread (before what it talks to goes away). */
    void shutdown() { stopThread (2000); }

    /** How far ahead it places (seconds): far enough that nothing waits for it, short enough that an edit sounds soon. */
    double lookahead = 0.2;
    /** Called about 30 times a second while playing, from its thread: (seconds of the song, ended, playback id). */
    std::function<void (double, bool, int)> onPlayhead;

    struct Stats
    {
        int batches = 0;        // feeds that placed something
        double aheadMinMs = 1e9; // the least margin any event had when it was placed
        int placedLate = 0;     // events placed when their sample had already played
    };
    Stats takeStats();

private:
    void run() override;
    juce::int64 absOf (double t) const { return anchorAbs + (juce::int64) std::llround ((t - anchorPlan) * rate); }
    double planAt (juce::int64 abs) const { return anchorPlan + (double) (abs - anchorAbs) / rate; }
    void emit (const Event& e, juce::int64 at, juce::int64 now);
    void seekIndices (double t);
    void restartLanes (juce::int64 at, double t);
    /**
     * After the plan changed: what every audio clip under the song's position should be doing now,
     * against what `old` had told its player. One that is not where it was (moved, cut, undone,
     * added there) starts from its place; one with another volume or other fades takes them.
     */
    void rejoinClips (const Plan& old, juce::int64 now);
    static int keyOf (const Event& e);

    Engine& engine;
    double rate = 48000;
    mutable juce::CriticalSection lock;   // the plan and where it is (never the audio thread)
    std::shared_ptr<const Plan> plan;
    bool playing = false, loopActive = false;
    juce::int64 anchorAbs = 0, fedAbs = 0;
    double anchorPlan = 0;
    int playId = 0;
    /** Earlier anchors (where a loop started again), to say where the song is at a sample already passed. */
    std::vector<std::pair<juce::int64, double>> anchors;
    size_t nextEvent = 0, nextTransport = 0;
    std::vector<size_t> nextPoint;
    /** Notes placed on (slot, channel, key) whose off is not placed yet: an edit must not leave them hanging. */
    std::map<int, int> sounding;
    /** Slots whose files changed since the last plan (clipsChanged). */
    std::set<int> newClips;
    Stats stats;
    double lastReport = 0;
};

} // namespace fh
