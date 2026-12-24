// Four Hands Engine: tests of the transitions' sound (FX1; docs/audio-engine.md, 20). Codes 130 to
// 135, part of --selftest; alone, --transitions-test.
#include "TransitionTest.h"
#include "TransitionDsp.h"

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
    return 0;
}
} // namespace fh
