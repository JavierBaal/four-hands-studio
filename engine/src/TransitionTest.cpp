// Four Hands Engine: tests of the transitions' sound (FX1) and of the instrument that plays
// them (FX2; docs/audio-engine.md, 20). Codes 130 to 139, part of --selftest; alone, --transitions-test.
#include "TransitionTest.h"
#include "Engine.h"
#include "Sequencer.h"
#include "Transitions.h"

#include <iostream>
#include <string>

namespace fh
{
namespace
{
using namespace transitions;
constexpr double kRate = 48000;
constexpr Kind kAll[] = { Kind::riser, Kind::downlifter, Kind::sweep, Kind::whoosh, Kind::impact, Kind::subDrop, Kind::splash };
const char* const kNames[] = { "riser", "downlifter", "sweep", "whoosh", "impact", "sub drop", "splash" };

struct Sound
{
    std::vector<float> l, r;
    double db (double from, double to) const
    {
        double sum = 0;
        const auto a = (size_t) (from * kRate), b = std::min (l.size(), (size_t) (to * kRate));
        for (size_t i = a; i < b; ++i)
            sum += 0.5 * ((double) l[i] * l[i] + (double) r[i] * r[i]);
        return 10 * std::log10 (sum / (double) std::max<size_t> (1, b - a) + 1e-14);
    }
    double peak() const
    {
        float most = 0;
        for (size_t i = 0; i < l.size(); ++i)
            most = std::max ({ most, std::abs (l[i]), std::abs (r[i]) });
        return most;
    }
    /** How bright it is: crossings of zero per second. */
    double crossings (double from, double to) const
    {
        int n = 0;
        for (size_t i = (size_t) (from * kRate) + 1; i < std::min (l.size(), (size_t) (to * kRate)); ++i)
            n += (l[i - 1] < 0) != (l[i] < 0);
        return n / (to - from) / 2;
    }
};

Note noteOf (Kind kind)
{
    Note n;
    n.kind = kind;
    n.settings = defaultsFor (kind);
    n.beat = 0.5;
    n.seconds = kind == Kind::whoosh ? 1 : kind == Kind::impact || kind == Kind::subDrop || kind == Kind::splash ? 2 : 4;
    return n;
}

Sound play (const Note& n, int block = 480)
{
    Voice v;
    v.start (n, kRate);
    Sound s;
    s.l.resize ((size_t) (v.length() * kRate));
    s.r.resize (s.l.size());
    for (size_t i = 0; i < s.l.size(); i += (size_t) block)
        v.process (s.l.data() + i, s.r.data() + i, (int) std::min ((size_t) block, s.l.size() - i));
    return s;
}

/** The instrument in a slot of the engine, played as Four Hands plays it: events in seconds. */
struct Kit
{
    Engine engine;
    Transitions* kit = nullptr;
    explicit Kit (int block = 480)
    {
        engine.prepareOffline (kRate, block);
        auto made = std::make_unique<Transitions>();
        kit = made.get();
        engine.loadInstance (0, std::move (made));
    }
    void on (double t, int key, double seconds, double from = 0, int velocity = 127, int tonic = -1)
    {
        const auto at = (juce::int64) std::llround (t * kRate);
        const auto say = [&] (Transitions::Field f, juce::int64 v) {
            for (const auto& b : Transitions::tell (f, v))
                engine.scheduleAt (at, 0, juce::MidiMessage (b[0], b[1], b[2]));
        };
        if (seconds > 0)
            say (Transitions::length, std::llround (seconds * 1e6));
        if (from > 0)
            say (Transitions::from, std::llround (from * 1e6));
        if (tonic >= 0)
            say (Transitions::tonic, tonic);
        engine.scheduleAt (at, 0, juce::MidiMessage::noteOn (1, key, (juce::uint8) velocity));
    }
    void off (double t, int key) { engine.scheduleAt ((juce::int64) std::llround (t * kRate), 0, juce::MidiMessage::noteOff (1, key)); }
    Sound play (double seconds)
    {
        Sound s;
        const int n = (int) (seconds * kRate);
        juce::AudioBuffer<float> out (2, n);
        out.clear();
        engine.renderOffline (out);
        s.l.assign (out.getReadPointer (0), out.getReadPointer (0) + n);
        s.r.assign (out.getReadPointer (1), out.getReadPointer (1) + n);
        return s;
    }
};
} // namespace

int transitionsSelfTest()
{
    auto fail = [] (int code, const std::string& why) {
        std::cout << "FAIL transitions: " << why << std::endl;
        return code;
    };

    // Each one: loud, never over the top, silent when it says, the same twice and in other blocks.
    for (size_t k = 0; k < 7; ++k)
    {
        const auto n = noteOf (kAll[k]);
        const auto a = play (n), b = play (n, 77);
        const double length = (double) a.l.size() / kRate, end = a.db (length - 0.02, length);
        double apart = 0, loudest = -200;
        for (size_t i = 0; i < a.l.size(); ++i)
            apart = std::max (apart, (double) std::abs (a.l[i] - b.l[i]));
        for (double t = 0; t + 0.1 <= length; t += 0.05)
            loudest = std::max (loudest, a.db (t, t + 0.1));
        std::cout << "transitions, " << kNames[k] << ": " << length << " s, peak " << 20 * std::log10 (a.peak()) << " dB, loudest " << loudest << " dB, ends at " << end << " dB; other blocks differ by " << apart << std::endl;
        if (a.peak() > 0.85 || loudest < -16 || end > -55 || apart > 0)
            return fail (130, std::string (kNames[k]) + ", its level or its end");
    }

    // They go where they say: the riser up to its last instant, the others down, there and back.
    {
        const auto up = play (noteOf (Kind::riser)), down = play (noteOf (Kind::downlifter)), sweep = play (noteOf (Kind::sweep));
        const double u1 = up.crossings (0.2, 0.6), u2 = up.crossings (3.5, 3.99), d1 = down.crossings (0, 0.4), d2 = down.crossings (3, 3.6), s1 = sweep.crossings (0.4, 0.8), s2 = sweep.crossings (2, 2.4), s3 = sweep.crossings (3.4, 3.8);
        const double cut = up.db (3.9, 3.995) - up.db (4.15, 4.25);
        std::cout << "transitions, brightness: riser " << u1 << " to " << u2 << " Hz, downlifter " << d1 << " to " << d2 << ", sweep " << s1 << ", " << s2 << ", " << s3 << "; a riser is " << cut << " dB lower 0.2 s after its end" << std::endl;
        if (u2 < 4 * u1 || d1 < 4 * d2 || s2 < 2 * s1 || s2 < 2 * s3 || up.db (3.9, 3.99) - up.db (0.2, 0.6) < 15 || cut < 12)
            return fail (131, "where they go");
    }

    // The sub drop falls onto the song's note, and so does the impact.
    {
        auto n = noteOf (Kind::subDrop);
        n.root = 185.0; // F#3: it must land on 46.25 Hz
        const double start = play (n).crossings (0, 0.15), landed = play (n).crossings (1.0, 1.8);
        n = noteOf (Kind::impact);
        n.root = 185.0;
        n.settings.space = 0;
        n.settings.brightness = 0;
        const double blow = play (n).crossings (0.9, 1.4);
        std::cout << "transitions, tuned to 46.25 Hz: the sub drop starts at " << start << " and lands on " << landed << ", the impact stays on " << blow << std::endl;
        if (std::abs (landed - 46.25) > 1.5 || start < 65 || std::abs (blow - 46.25) > 4)
            return fail (132, "its note");
    }

    // The rhythm is counted from the end: the last step is cut just before the hit.
    {
        auto n = noteOf (Kind::riser);
        n.settings.pulse = Pulse::accelerating;
        n.settings.space = 0;
        const auto s = play (n);
        // The last beat goes in 1/32: each step (62.5 ms) opens loud and closes.
        double open = 0, shut = 0;
        for (int i = 0; i < 8; ++i)
        {
            const double t = 3.5 + i * 0.0625;
            open += s.db (t + 0.003, t + 0.015) / 8;
            shut += s.db (t + 0.048, t + 0.061) / 8;
        }
        std::cout << "transitions, its rhythm: each 1/32 of the last beat falls " << open - shut << " dB" << std::endl;
        if (open - shut < 8)
            return fail (133, "its rhythm");
    }

    // The lows stay in the middle, and in mono nothing goes missing.
    {
        double most = 0;
        for (const auto kind : kAll)
        {
            const auto s = play (noteOf (kind));
            double both = 0, mono = 0;
            for (size_t i = 0; i < s.l.size(); ++i)
            {
                both += 0.5 * ((double) s.l[i] * s.l[i] + (double) s.r[i] * s.r[i]);
                mono += 0.25 * ((double) s.l[i] + s.r[i]) * ((double) s.l[i] + s.r[i]);
            }
            most = std::max (most, 10 * std::log10 (both / mono));
        }
        std::cout << "transitions, in mono: " << most << " dB lost at most" << std::endl;
        if (most > 2.5)
            return fail (134, "in mono");
    }

    // At its limits: every setting at its ends, very short and long, at other rates.
    {
        bool sane = true;
        for (const auto kind : kAll)
            for (int bits = 0; bits < 16; ++bits)
                {
                    const double rate = (bits ^ (bits >> 1)) & 1 ? 96000.0 : 44100.0;
                    auto n = noteOf (kind);
                    auto& s = n.settings;
                    s.tone = bits & 1;
                    s.peak = s.dirt = (bits & 2) != 0;
                    s.space = s.movement = s.brightness = (bits & 4) != 0;
                    s.from = (bits & 8) != 0 ? 20 : 20000;
                    s.to = (bits & 8) != 0 ? 20000 : 20;
                    s.semitones = 36;
                    s.shape = (bits & 8) != 0 ? 1 : -1;
                    s.tail = 0.3;
                    s.pulse = Pulse::accelerating;
                    n.seconds = (bits & 1) != 0 ? 0.03 : 0.7;
                    Voice v;
                    v.start (n, rate);
                    std::vector<float> l ((size_t) (v.length() * rate)), r (l.size());
                    v.process (l.data(), r.data(), (int) l.size());
                    for (size_t i = 0; i < l.size(); ++i)
                        sane = sane && std::isfinite (l[i]) && std::isfinite (r[i]) && std::abs (l[i]) <= 1 && std::abs (r[i]) <= 1;
                }
        std::cout << "transitions, at their limits: " << (sane ? "sane" : "NOT sane") << std::endl;
        if (! sane)
            return fail (135, "at its limits");
    }

    // FX2, the instrument. A riser knows how long its note is: it tops at its end, whatever it lasts,
    // and one that starts in the middle goes on from there.
    {
        bool well = true;
        for (const double seconds : { 1.5, 4.0 })
        {
            Kit whole, half;
            whole.on (0, 41, seconds);
            whole.off (seconds, 41);
            half.on (0, 41, seconds, seconds / 2);
            half.off (seconds / 2, 41);
            const auto a = whole.play (seconds + 3), b = half.play (seconds / 2 + 3);
            const double top = a.db (seconds - 0.2, seconds), early = a.db (0.1, 0.3), late = b.db (seconds / 2 - 0.2, seconds / 2), mid = a.db (seconds / 2 + 0.05, seconds / 2 + 0.3) - b.db (0.05, 0.3);
            std::cout << "transitions, a riser of " << seconds << " s: " << early << " dB to " << top << "; from its middle it tops at " << late << ", and there it is " << mid << " dB apart; 1.5 s after, " << a.db (seconds + 1.5, seconds + 1.7) << std::endl;
            well = well && top - early > 12 && std::abs (top - late) < 1.5 && std::abs (mid) < 2.5 && a.db (seconds + 1.5, seconds + 1.7) < -60 && whole.kit->sounding() == 0;
        }
        if (! well)
            return fail (136, "the length of its note");
        // At full velocity it leaves room for the rest of the song.
        Kit loud;
        loud.on (0, 36, 2);
        const double peak = 20 * std::log10 (loud.play (1).peak());
        std::cout << "transitions, an impact at full velocity comes out at " << peak << " dBFS" << std::endl;
        if (peak > -7 || peak < -11)
            return fail (136, "its level");
    }

    // And in a loop drawn over its second half, played by the sequencer as Four Hands asks: every
    // pass climbs as the first one, and stops at the loop's end.
    {
        Kit kit;
        Sequencer seq (kit.engine);
        auto plan = std::make_shared<Sequencer::Plan>();
        const auto put = [] (std::vector<Sequencer::Event>& to, double t, juce::uint8 a, juce::uint8 b, juce::uint8 c) {
            Sequencer::Event e;
            e.t = t;
            e.data[0] = a;
            e.data[1] = b;
            e.data[2] = c;
            to.push_back (e);
        };
        const auto lift = [&] (std::vector<Sequencer::Event>& to, double t, double from) {
            for (const auto& b : Transitions::tell (Transitions::length, 4000000))
                put (to, t, b[0], b[1], b[2]);
            if (from > 0)
                for (const auto& b : Transitions::tell (Transitions::from, std::llround (from * 1e6)))
                    put (to, t, b[0], b[1], b[2]);
            put (to, t, 0x90, 41, 110);
        };
        lift (plan->events, 0, 0);
        put (plan->events, 4, 0x80, 41, 0);
        lift (plan->wrap, 2, 2);
        lift (plan->start, 2, 2);
        plan->loop = true;
        plan->loopStart = 2;
        plan->loopEnd = 4;
        plan->end = 6;
        seq.play (plan, 2, 0);
        Sound s;
        juce::AudioBuffer<float> out (2, 480);
        for (int b = 0; b < 600; ++b)
        {
            seq.feed (kit.engine.currentPosition());
            out.clear();
            kit.engine.renderOffline (out);
            s.l.insert (s.l.end(), out.getReadPointer (0), out.getReadPointer (0) + 480);
            s.r.insert (s.r.end(), out.getReadPointer (1), out.getReadPointer (1) + 480);
        }
        double apart = 0;
        for (int pass = 1; pass < 3; ++pass)
            for (const double t : { 0.7, 1.2, 1.8 })
                apart = std::max (apart, std::abs (s.db (pass * 2 + t, pass * 2 + t + 0.15) - s.db (t, t + 0.15)));
        const double climb = s.db (1.8, 1.99) - s.db (0.05, 0.2);
        std::cout << "transitions, a loop over the second half of a riser: it climbs " << climb << " dB, each pass within " << apart << " dB of the first" << std::endl;
        if (climb < 6 || apart > 1.5)
            return fail (136, "in a loop");
    }

    // Backwards, a hit grows until the end of its note and stops there; one already past is not heard
    // again from its middle, and one backwards is.
    {
        Kit up, past, middle;
        up.on (0, 37, 2);
        up.off (2, 37);
        past.on (0, 36, 2, 1);
        middle.on (0, 39, 2, 1);
        const auto a = up.play (3), b = past.play (1), c = middle.play (1);
        std::cout << "transitions, an impact backwards: " << a.db (0.2, 0.4) << " dB, " << a.db (1.8, 1.98) << " at its end, " << a.db (2.1, 2.3) << " after; from the middle, an impact " << b.db (0, 0.5) << " dB, a splash backwards " << c.db (0.5, 1) << std::endl;
        if (a.db (1.8, 1.98) - a.db (0.2, 0.4) < 12 || a.db (2.1, 2.3) > -70 || b.db (0, 0.5) > -100 || c.db (0.5, 1) < -40)
            return fail (137, "backwards");
    }

    // The tonic the song says, the key let go before its time, the stop, and never more than its voices.
    {
        Kit tuned, letGo, hit, stop, many;
        tuned.on (0, 38, 2, 0, 127, 6); // F#: 46.25 Hz
        const double landed = tuned.play (2).crossings (1.0, 1.8);
        letGo.on (0, 41, 0);
        letGo.off (4, 41);
        const auto a = letGo.play (7);
        const int left = letGo.kit->sounding();
        hit.on (0, 36, 0.2);
        hit.off (0.2, 36);
        const auto b = hit.play (2);
        stop.on (0, 40, 4);
        const auto c = stop.play (0.5);
        stop.engine.panic();
        const auto d = stop.play (1);
        for (int i = 0; i < 30; ++i)
            many.on (0.01 * i, 36 + i % 13, 4);
        const auto e = many.play (1);
        std::cout << "transitions, played: F# lands on " << landed << " Hz; let go at 4 s, " << a.db (3.8, 4) << " dB before and " << a.db (6.2, 6.6) << " two seconds after (" << left << " voices left); a short impact still rings at " << b.db (0.4, 0.6) << " dB; stopped, from " << c.db (0.3, 0.5) << " to " << d.db (0.2, 0.4) << "; thirty at once keep " << many.kit->sounding() << " voices, peak " << e.peak() << std::endl;
        if (std::abs (landed - 46.25) > 1.5 || a.db (3.8, 4) < -40 || a.db (6.2, 6.6) > -60 || left != 0 || b.db (0.4, 0.6) < -45 || c.db (0.3, 0.5) < -50 || d.db (0.2, 0.4) > -90 || many.kit->sounding() > Transitions::kVoices)
            return fail (138, "how it is played");
    }

    // Its controls: half way, exactly as designed; brighter, brighter; kept with the song.
    {
        const auto at = [] (const char* name, float value) {
            auto k = std::make_unique<Kit>();
            for (auto* p : k->kit->getParameters())
                if (p->getName (40) == name)
                    p->setValue (value);
            k->kit->prepareToPlay (kRate, 480); // as if it had been there from before
            return k;
        };
        const auto bright = [] (Kit& k) {
            k.on (0, 40, 2);
            return k.play (1).crossings (0.05, 0.5);
        };
        auto low = at ("Brightness", 0), middle = at ("Brightness", 0.5f), high = at ("Brightness", 1);
        juce::MemoryBlock state;
        high->kit->getStateInformation (state);
        const double a = bright (*low), b = bright (*middle), c = bright (*high);
        Transitions other;
        other.setStateInformation (state.getData(), (int) state.getSize());
        std::cout << "transitions, brightness of a splash at 0, 50 and 100 %: " << a << ", " << b << ", " << c << " Hz; kept as " << other.getParameters()[0]->getCurrentValueAsText() << std::endl;
        if (a > 0.85 * b || c < 1.1 * b || other.getParameters()[0]->getCurrentValueAsText() != "100 %")
            return fail (139, "its controls");
    }
    return 0;
}
} // namespace fh
