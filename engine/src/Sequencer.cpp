// Four Hands Engine: the sequencer (Sequencer.h; docs/audio-engine.md, 11).
#include "Sequencer.h"
#include "ClipPlayer.h"

#include <algorithm>
#include <cmath>

namespace fh
{
namespace
{
bool parseTarget (const juce::var& t, Engine::AutomationTarget& target)
{
    using K = Engine::AutomationTarget;
    const auto kind = t["kind"].toString();
    if (kind == "gain") target.kind = K::gain;
    else if (kind == "pan") target.kind = K::pan;
    else if (kind == "send") target.kind = K::send;
    else if (kind == "busGain") target.kind = K::busGain;
    else if (kind == "busPan") target.kind = K::busPan;
    else if (kind == "busSend") target.kind = K::busSend;
    else if (kind == "master") target.kind = K::master;
    else if (kind == "param") target.kind = K::param;
    else return false;
    target.index = t.hasProperty ("strip") ? (int) t["strip"] : t.hasProperty ("bus") ? (int) t["bus"] : t.hasProperty ("slot") ? (int) t["slot"] : 0;
    target.to = t.hasProperty ("to") ? (int) t["to"] : 0;
    target.id = t["id"].toString();
    target.name = t["name"].toString();
    target.paramIndex = t.hasProperty ("index") ? (int) t["index"] : -1;
    return true;
}

bool parseEvent (const juce::var& e, Sequencer::Event& out)
{
    const auto* bytes = e["data"].getArray();
    if (bytes == nullptr || bytes->isEmpty())
        return false;
    out.t = (double) e["t"];
    out.slot = (int) e["slot"];
    out.strip = e.hasProperty ("ch") ? (int) e["ch"] : -1;
    out.size = juce::jlimit (1, 3, bytes->size());
    for (int i = 0; i < out.size; ++i)
        out.data[i] = (juce::uint8) (int) (*bytes)[i];
    return true;
}

bool isNoteOn (const Sequencer::Event& e) { return (e.data[0] & 0xf0) == 0x90 && e.size > 2 && e.data[2] > 0; }
bool isNoteOff (const Sequencer::Event& e) { return (e.data[0] & 0xf0) == 0x80 || ((e.data[0] & 0xf0) == 0x90 && e.size > 2 && e.data[2] == 0); }
} // namespace

double Sequencer::Lane::valueAt (double t) const
{
    if (points.empty())
        return 0;
    if (t <= points.front().first)
        return points.front().second;
    if (t >= points.back().first)
        return points.back().second;
    const auto it = std::lower_bound (points.begin(), points.end(), t, [] (const auto& p, double x) { return p.first < x; });
    const auto& b = *it;
    const auto& a = *(it - 1);
    const double f = b.first > a.first ? (t - a.first) / (b.first - a.first) : 1.0;
    // Gains move in dB, as the engine's lanes do (docs/audio-engine.md, 10.4).
    if (db && a.second > 0 && b.second > 0)
        return a.second * std::pow (b.second / a.second, f);
    return a.second + (b.second - a.second) * f;
}

std::shared_ptr<const Sequencer::Plan> Sequencer::parse (const juce::var& m, juce::String& error)
{
    auto plan = std::make_shared<Plan>();
    if (auto* list = m["events"].getArray())
    {
        plan->events.reserve ((size_t) list->size());
        for (const auto& e : *list)
        {
            Event ev;
            if (parseEvent (e, ev))
                plan->events.push_back (ev);
        }
    }
    // In time order, keeping the order they came in at the same time (a note-off before the next note-on).
    std::stable_sort (plan->events.begin(), plan->events.end(), [] (const Event& a, const Event& b) { return a.t < b.t; });
    if (auto* list = m["wrap"].getArray())
        for (const auto& e : *list)
        {
            Event ev;
            if (parseEvent (e, ev))
                plan->wrap.push_back (ev);
        }
    if (auto* list = m["start"].getArray())
    {
        for (const auto& e : *list)
        {
            Event ev;
            if (parseEvent (e, ev))
                plan->start.push_back (ev);
        }
        std::stable_sort (plan->start.begin(), plan->start.end(), [] (const Event& a, const Event& b) { return a.t < b.t; });
    }
    if (auto* list = m["transport"].getArray())
        for (const auto& p : *list)
        {
            TransportAt at;
            at.t = (double) p["t"];
            at.point.playing = p.hasProperty ("playing") ? (bool) p["playing"] : true;
            at.point.ppq = (double) p["ppq"];
            at.point.bpm = juce::jlimit (10.0, 1000.0, (double) p["bpm"]);
            at.point.num = juce::jmax (1, (int) p["num"]);
            at.point.den = juce::jmax (1, (int) p["den"]);
            at.point.bar = (double) p["bar"];
            plan->transport.push_back (at);
        }
    std::stable_sort (plan->transport.begin(), plan->transport.end(), [] (const auto& a, const auto& b) { return a.t < b.t; });
    if (auto* list = m["lanes"].getArray())
        for (const auto& l : *list)
        {
            Lane lane;
            if (! parseTarget (l["target"], lane.target))
                continue;
            lane.db = (bool) l["db"];
            if (auto* ps = l["points"].getArray())
                for (const auto& p : *ps)
                    lane.points.push_back ({ (double) p["t"], (double) p["value"] });
            std::stable_sort (lane.points.begin(), lane.points.end(), [] (const auto& a, const auto& b) { return a.first < b.first; });
            if (! lane.points.empty())
                plan->lanes.push_back (std::move (lane));
        }
    plan->end = (double) m["end"];
    if (const auto& loop = m["loop"]; loop.isObject())
    {
        plan->loopStart = (double) loop["start"];
        plan->loopEnd = (double) loop["end"];
        plan->loop = plan->loopEnd > plan->loopStart + 0.001;
        if (! plan->loop)
        {
            error = "The loop is empty";
            return nullptr;
        }
    }
    return plan;
}

Sequencer::Sequencer (Engine& e) : juce::Thread ("Four Hands sequencer"), engine (e) {}

Sequencer::~Sequencer()
{
    stopThread (2000);
}

void Sequencer::start()
{
    // Above the message thread and the loaders, below the audio callback: it only has to keep
    // `lookahead` ahead, but a busy machine must not starve it.
    startThread (juce::Thread::Priority::highest);
}

void Sequencer::run()
{
    while (! threadShouldExit())
    {
        const auto now = engine.currentPosition();
        feed (now);
        const double ms = juce::Time::getMillisecondCounterHiRes();
        if (ms - lastReport >= 33.0)
        {
            lastReport = ms;
            double t = 0;
            const bool on = planTimeAt (now, t);
            const bool end = ended (now);
            int id = 0;
            {
                const juce::ScopedLock sl (lock);
                id = playId;
            }
            if (on && onPlayhead)
                onPlayhead (t, end, id);
        }
        wait (2);
    }
}

int Sequencer::keyOf (const Event& e)
{
    const int channel = e.strip >= 0 ? e.strip : (e.data[0] & 0x0f);
    return (e.slot * 1024 + channel) * 128 + (e.size > 1 ? e.data[1] : 0);
}

void Sequencer::seekIndices (double t)
{
    const auto& p = *plan;
    nextEvent = (size_t) (std::lower_bound (p.events.begin(), p.events.end(), t, [] (const Event& e, double x) { return e.t < x; }) - p.events.begin());
    nextTransport = (size_t) (std::lower_bound (p.transport.begin(), p.transport.end(), t, [] (const TransportAt& e, double x) { return e.t < x; }) - p.transport.begin());
    nextPoint.assign (p.lanes.size(), 0);
    for (size_t i = 0; i < p.lanes.size(); ++i)
    {
        const auto& pts = p.lanes[i].points;
        nextPoint[i] = (size_t) (std::lower_bound (pts.begin(), pts.end(), t, [] (const auto& q, double x) { return q.first < x; }) - pts.begin());
    }
}

void Sequencer::restartLanes (juce::int64 at, double t)
{
    // Every lane starts again where the song is: its value there, then its points as they come.
    for (const auto& lane : plan->lanes)
        engine.automateAt (lane.target, lane.db, { { at, lane.valueAt (t) } }, true, at);
}

void Sequencer::play (std::shared_ptr<const Plan> next, double from, double startDelay, int id)
{
    const juce::ScopedLock sl (lock);
    rate = engine.getSampleRate();
    playId = id;
    plan = std::move (next);
    sounding.clear();
    newClips.clear();
    anchors.clear();
    anchorAbs = engine.currentPosition() + (juce::int64) std::llround (juce::jmax (0.0, startDelay) * rate);
    anchorPlan = from;
    fedAbs = anchorAbs;
    loopActive = plan->loop && from < plan->loopEnd;
    seekIndices (from);
    restartLanes (anchorAbs, from);
    anchors.push_back ({ anchorAbs, anchorPlan });
    // What the start needs before the song: the curves as they stand at `from`, and a count-in
    // (startDelay includes it, so its clicks have their samples before the anchor).
    const auto now = engine.currentPosition();
    for (const auto& e : plan->start)
        emit (e, juce::jmax (now, absOf (e.t)), now);
    playing = true;
}

void Sequencer::update (std::shared_ptr<const Plan> next)
{
    const juce::ScopedLock sl (lock);
    if (! playing)
    {
        plan = std::move (next);
        return;
    }
    const double fedPlan = planAt (fedAbs);
    const auto now = engine.currentPosition();
    // Lanes the song no longer has go; the others start again from what is placed (an edit glides).
    for (const auto& old : plan->lanes)
        if (std::none_of (next->lanes.begin(), next->lanes.end(), [&] (const Lane& l) { return l.target == old.target; }))
            engine.clearAutomation (old.target);
    const auto before = std::move (plan);
    plan = std::move (next);
    // A loop drawn behind where it plays does not catch it (as before, player.ts).
    loopActive = plan->loop && fedPlan < plan->loopEnd;
    seekIndices (fedPlan);
    restartLanes (fedAbs, fedPlan);
    // A note already placed on whose off the new plan does not bring (deleted, or moved) ends now.
    for (auto& [key, count] : sounding)
    {
        if (count <= 0)
            continue;
        bool offComes = false;
        for (size_t i = nextEvent; i < plan->events.size(); ++i)
        {
            const auto& e = plan->events[i];
            if ((isNoteOn (e) || isNoteOff (e)) && keyOf (e) == key)
            {
                offComes = isNoteOff (e);
                break;
            }
        }
        if (! offComes)
        {
            const int slot = key / (1024 * 128);
            const int channel = (key / 128) % 1024;
            const int note = key % 128;
            const bool builtin = slot == kSoundsSlot;
            for (int n = 0; n < count; ++n)
                engine.scheduleAt (juce::jmax (fedAbs, now), slot, juce::MidiMessage::noteOff (builtin ? 1 : channel + 1, note), builtin ? channel : -1);
            count = 0;
        }
    }
    rejoinClips (*before, now);
}

void Sequencer::clipsChanged (int slot)
{
    const juce::ScopedLock sl (lock);
    if (playing)
        newClips.insert (slot);
}

namespace
{
/** What a voice of a clip player was last told: a start (its file, its place in it, its shape), or an end (`start` null). */
struct Said
{
    const Sequencer::Event* start = nullptr;
    int clip = 0;
    juce::int64 micros = 0;
    ClipPlayer::Shape shape;
};

/** What `plan` tells every clip player's voices before `t`, by slot * 128 + voice. */
std::map<int, Said> saidBefore (const Sequencer::Plan& plan, double t, const std::function<bool (int)>& isClips)
{
    std::map<int, Said> out;
    std::map<int, ClipPlayer::Latch> latches;
    for (const auto& e : plan.events)
    {
        if (e.t >= t)
            break;
        if (! isClips (e.slot) || (e.data[0] & 0x0f) != 0) // on channel 1 only (ClipPlayer::forClips)
            continue;
        const int key = e.slot * 128 + e.data[1];
        if ((e.data[0] & 0xf0) == 0xb0)
            latches[e.slot].apply (e.data[1], e.data[2]);
        else if (isNoteOn (e))
        {
            auto& latch = latches[e.slot];
            out[key] = { &e, latch.clip, latch.micros, latch.takeShape() };
        }
        else if (isNoteOff (e))
            out[key] = {};
    }
    return out;
}
} // namespace

void Sequencer::rejoinClips (const Plan& old, juce::int64 now)
{
    const double t = planAt (fedAbs);
    std::map<int, bool> known;
    auto isClips = [&] (int slot) {
        const auto it = known.find (slot);
        return it != known.end() ? it->second : (known[slot] = engine.clipPlayer (slot) != nullptr);
    };
    const auto before = saidBefore (old, t, isClips);
    const auto after = saidBefore (*plan, t, isClips);
    auto since = [t] (const Said& s) { return (juce::int64) std::llround ((t - s.start->t) * 1.0e6); };
    auto send = [&] (int slot, const std::vector<std::array<juce::uint8, 3>>& messages) {
        for (const auto& bytes : messages)
        {
            Event e;
            e.t = t;
            e.slot = slot;
            std::copy (bytes.begin(), bytes.end(), e.data);
            emit (e, juce::jmax (fedAbs, now), now);
        }
    };
    constexpr juce::int64 kSame = 500;   // microseconds: closer than this it is where it was
    for (const auto& [key, said] : after)
    {
        // One that ends in the new plan: `update` ends it.
        if (said.start == nullptr)
            continue;
        const int slot = key / 128, voice = key % 128;
        const bool silenced = newClips.count (slot) > 0;   // its voices ended with its old files
        const auto it = before.find (key);
        const Said* was = ! silenced && it != before.end() && it->second.start != nullptr ? &it->second : nullptr;
        const auto micros = said.micros + since (said);
        auto shape = said.shape;
        shape.at += since (said);
        if (was != nullptr && was->clip == said.clip && std::abs (was->micros + since (*was) - micros) < kSame)
        {
            const bool same = shape.soundsAs (was->shape) && (shape.plain() || std::abs (was->shape.at + since (*was) - shape.at) < kSame);
            if (! same)
                send (slot, ClipPlayer::reshapeMessages (shape, voice));
            continue;
        }
        if (silenced)
            sounding[keyOf (*said.start)] = 0;
        else if (was != nullptr)
            send (slot, std::vector<std::array<juce::uint8, 3>> { ClipPlayer::stopMessage (voice) });
        send (slot, ClipPlayer::shapeMessages (shape));
        send (slot, ClipPlayer::startMessages (said.clip, (double) micros / 1.0e6, voice));
    }
    newClips.clear();
}

void Sequencer::stop()
{
    const juce::ScopedLock sl (lock);
    playing = false;
    newClips.clear();
    sounding.clear();
    anchors.clear();
}

bool Sequencer::isPlaying() const
{
    const juce::ScopedLock sl (lock);
    return playing;
}

bool Sequencer::ended (juce::int64 at) const
{
    const juce::ScopedLock sl (lock);
    double t = 0;
    return playing && plan != nullptr && ! loopActive && planTimeAt (at, t) && t > plan->end;
}

bool Sequencer::planTimeAt (juce::int64 at, double& t) const
{
    const juce::ScopedLock sl (lock);
    if (! playing || anchors.empty())
        return false;
    // The latest anchor at or before `at` (a loop placed ahead may not have started yet).
    auto a = anchors.front();
    for (const auto& b : anchors)
        if (b.first <= at)
            a = b;
    t = a.second + (double) (at - a.first) / rate;
    return true;
}

void Sequencer::emit (const Event& e, juce::int64 at, juce::int64 now)
{
    engine.scheduleAt (at, e.slot, e.message(), e.strip);
    stats.aheadMinMs = juce::jmin (stats.aheadMinMs, (double) (at - now) * 1000.0 / rate);
    if (at < now)
        stats.placedLate++;
    if (isNoteOn (e))
        sounding[keyOf (e)]++;
    else if (isNoteOff (e))
        if (auto it = sounding.find (keyOf (e)); it != sounding.end() && it->second > 0)
            it->second--;
}

void Sequencer::feed (juce::int64 now)
{
    const juce::ScopedLock sl (lock);
    if (! playing || plan == nullptr)
        return;
    // P2: the engine works up to its protection ahead of the device; the plan stays that much further ahead.
    const auto horizon = now + (juce::int64) std::llround ((lookahead + engine.protectionSeconds()) * rate);
    if (fedAbs >= horizon)
        return;
    stats.batches++;
    const auto& p = *plan;
    for (int guard = 0; fedAbs < horizon && guard < 256; ++guard)
    {
        auto segEnd = horizon;
        bool wrap = false;
        if (loopActive)
            if (const auto le = absOf (p.loopEnd); le <= segEnd)
            {
                segEnd = juce::jmax (fedAbs, le);
                wrap = true;
            }
        // Up to the end of this piece: before it, or (at the loop's end) at it too, so the notes the
        // loop cuts there stop before it starts again.
        const double tEnd = wrap ? p.loopEnd : planAt (segEnd);
        auto due = [&] (double t) { return wrap ? t <= tEnd : t < tEnd; };
        while (nextEvent < p.events.size() && due (p.events[nextEvent].t))
        {
            const auto& e = p.events[nextEvent++];
            // A note that starts right where the loop ends belongs after it: never played there,
            // or it would sound on with nothing to end it.
            if (wrap && e.t >= p.loopEnd && isNoteOn (e))
                continue;
            emit (e, absOf (e.t), now);
        }
        while (nextTransport < p.transport.size() && p.transport[nextTransport].t < tEnd)
        {
            const auto& tp = p.transport[nextTransport++];
            engine.scheduleTransportAt (absOf (tp.t), tp.point);
        }
        // Each lane: its points up to here, and the next one after, so the line between them is
        // already there when the playhead gets to it.
        for (size_t i = 0; i < p.lanes.size(); ++i)
        {
            const auto& lane = p.lanes[i];
            std::vector<std::pair<juce::int64, double>> pts;
            while (nextPoint[i] < lane.points.size() && lane.points[nextPoint[i]].first < tEnd)
            {
                const auto& q = lane.points[nextPoint[i]++];
                pts.push_back ({ absOf (q.first), q.second });
            }
            if (nextPoint[i] < lane.points.size())
            {
                const auto& q = lane.points[nextPoint[i]];
                if (! loopActive || q.first <= p.loopEnd)
                    pts.push_back ({ absOf (q.first), q.second });
            }
            if (! pts.empty())
                engine.automateAt (lane.target, lane.db, pts, false, 0);
        }
        fedAbs = segEnd;
        if (wrap)
        {
            // The loop starts again at this very sample: the curves as they stand at its start,
            // the plugins' transport jumps, every lane takes its value there.
            for (size_t i = 0; i < p.lanes.size(); ++i)
            {
                const auto& lane = p.lanes[i];
                engine.automateAt (lane.target, lane.db, { { segEnd - 1, lane.valueAt (p.loopEnd) }, { segEnd, lane.valueAt (p.loopStart) } }, false, 0);
            }
            anchorAbs = segEnd;
            anchorPlan = p.loopStart;
            anchors.push_back ({ anchorAbs, anchorPlan });
            // Only the anchors still to come and the one sounding now are needed.
            while (anchors.size() > 2 && anchors[1].first <= now)
                anchors.erase (anchors.begin());
            seekIndices (p.loopStart);
            for (const auto& e : p.wrap)
                emit (e, anchorAbs, now);
        }
    }
}

Sequencer::Stats Sequencer::takeStats()
{
    const juce::ScopedLock sl (lock);
    auto out = stats;
    stats = {};
    return out;
}

} // namespace fh
