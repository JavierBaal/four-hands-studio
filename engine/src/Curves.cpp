// Four Hands Engine: the «Curves» effect (FX3, 24/12/2026; docs/audio-engine.md, 19).
//
// Three curves move the time, a filter and the volume of what goes through it, in that order. How
// the sound is read back in time comes from Delay.cpp and PluginProcessor.cpp, Copyright (C)
// tiagolr (Tilr), in TIME-12 1.2.3 (https://github.com/tiagolr/time12), GPL-3.0: the interpolated
// read and the crossfade when the curve jumps. Rewritten for this engine on 24/12/2026; that part
// stays under GPL-3.0 (engine/third_party/tiagolr).
//
// Everything looks a little ahead (kAheadMs): the curve is known, so a gate is open when the hit
// arrives, a drop has dropped, and a repeat fades in before its first sample.
#include "Curves.h"
#include "Ms20Filter.h"

namespace fh
{
namespace
{
/** In the order of CURVE_LENGTHS (packages/core/src/curves.ts): quarter notes, or bars if negative. */
constexpr double kLengths[] = { 0.0625, 0.125, 1.0 / 6, 0.25, 1.0 / 3, 0.5, 0.75, 2.0 / 3, 1, 1.5, 2, -1, -2, -4, -8 };
constexpr int kLengthCount = (int) (sizeof (kLengths) / sizeof (kLengths[0]));
constexpr double kAheadMs = 3.0;
/** Twice two bars of 4/4 at 60 BPM. Slower, the time curve reaches this far back and no more. */
constexpr double kTapeSeconds = 16.0;
/** A delay that moves more than this in one sample is a jump: it is crossfaded, not slid over. */
constexpr double kJump = 64.0;
/** The filter's circuit bends what is loud: it works at this level, and «drive» pushes into it. */
constexpr double kFilterLevel = 0.25;

enum { pTimeEvery, pTimeAmount, pFilterEvery, pFilterAmount, pFilterType, pFilterFrom, pFilterTo, pFilterResonance, pFilterDrive, pVolumeEvery, pVolumeAmount, pRepeat, pCount };
enum { mTime, mFilter, mVolume };

/** A value that gets where it is told in a few milliseconds, and exactly. */
struct Glide
{
    double value = 0;
    bool fresh = true;
    double to (double target, double speed)
    {
        if (fresh || std::abs (target - value) < 1e-6)
            value = target;
        else
            value += (target - value) * speed;
        fresh = false;
        return value;
    }
};

class CurvesFx final : public OwnEffect
{
public:
    void prepare (double r, int) override
    {
        rate = r;
        ahead = juce::jmax (1, (int) std::lround (kAheadMs / 1000.0 * rate));
        speed = 1.0 - std::exp (-3.0 / ahead);
        if (! set.curves[mTime].empty())
            makeTape (set);
        filled = write = 0;
        fade = 0;
        for (auto& f : filters)
            f.reset();
        for (auto* g : { &timeMix, &filterMix, &filterAt, &gain })
            *g = {};
        hasLast = false;
        wasPlaying = false;
    }
    bool setParam (const juce::String& id, double v) override { return p.set (id, v); }
    void setClock (const SongClock& c) override { clock = c; }

    std::unique_ptr<CurveSet> makeCurveSet (const std::array<std::vector<CurvePoint>, 3>& points) const override
    {
        auto next = std::make_unique<CurveSet>();
        for (size_t i = 0; i < points.size(); ++i)
            next->curves[i] = Curve (points[i]);
        if (! next->curves[mTime].empty() && set.tape[0].empty())
            makeTape (*next);
        return next;
    }
    void swapCurveSet (CurveSet& next) override
    {
        std::swap (set.curves, next.curves);
        // The tape it has goes on with what it holds; the old one leaves when no curve needs it.
        if (set.curves[mTime].empty() || set.tape[0].empty())
        {
            std::swap (set.tape, next.tape);
            filled = write = 0;
        }
        hasLast = false;
    }

    void process (float* L, float* R, int n, bool bypass) override
    {
        const bool time = ! set.curves[mTime].empty() && ! set.tape[0].empty();
        const bool filter = ! set.curves[mFilter].empty(), volume = ! set.curves[mVolume].empty();
        const double step = clock.step > 0 ? clock.step : 120.0 / 60.0 / rate;
        // With the song stopped the curves go on from where it was: what still rings keeps its shape.
        if (clock.playing && ! wasPlaying)
        {
            filled = 0; // the tape starts empty with the song, as in an export
            fade = 0;
            hasLast = false;
        }
        const double ppq = clock.playing ? clock.ppq : idle;
        wasPlaying = clock.playing;
        idle = ppq + n * step;

        static constexpr int every[] = { pTimeEvery, pFilterEvery, pVolumeEvery };
        for (size_t m = 0; m < lengths.size(); ++m)
        {
            // An automated length jumps in one tick; what is read on the way is no length.
            const double v = p[(size_t) every[m]];
            if (std::abs (v - std::round (v)) < 1e-6)
                lengths[m] = kLengths[juce::jlimit (0, kLengthCount - 1, (int) std::lround (v))];
        }
        if (! time && ! filter && ! volume)
            return;
        gatherHits (n);
        const bool watched = watch.load (std::memory_order_relaxed) > 0;
        if (watched)
            watch.fetch_sub (n, std::memory_order_relaxed);

        const double timeAmount = p[pTimeAmount] / 100.0, filterAmount = p[pFilterAmount] / 100.0, volumeAmount = p[pVolumeAmount] / 100.0;
        const double from = p[pFilterFrom], reach = std::log (p[pFilterTo] / from), resonance = p[pFilterResonance] / 100.0;
        const auto mode = (Ms20Filter::Mode) juce::jlimit (0, 2, (int) std::lround (p[pFilterType]));
        const double drive = std::pow (10.0, p[pFilterDrive] / 20.0);
        const double push = kFilterLevel * drive, back = 1.0 / (kFilterLevel * std::pow (drive, 0.75));

        // Now, and a little ahead: what each moment is of the song, and the note it comes after.
        Moment now { ppq, clock.sample, -1 }, soon { ppq + ahead * step, clock.sample + ahead, -1 };
        for (int i = 0; i < n; ++i)
        {
            follow (now);
            follow (soon);
            double x[2] = { L[i], R[i] };
            const double came = juce::jmax (std::abs (x[0]), std::abs (x[1]));
            if (time)
                tape (x, now, soon, timeAmount, step);
            if (filter)
            {
                const auto place = placeIn (mFilter, soon, step);
                const double mix = filterMix.to (place.state == Place::none ? 0.0 : filterAmount, speed);
                const double at = filterAt.to (heightAt (mFilter, place), speed);
                if (mix > 0)
                {
                    if (filterStep == 0)
                        for (auto& f : filters)
                            f.set (rate, from * std::exp (reach * at), resonance);
                    for (int c = 0; c < 2; ++c)
                        x[c] += (filters[(size_t) c].process (x[c] * push, mode) * back - x[c]) * mix;
                    filterStep = (filterStep + 1) % Ms20Filter::kRamp;
                }
                else
                {
                    for (auto& f : filters)
                        f.reset();
                    filterStep = 0;
                }
            }
            if (volume)
            {
                const auto place = placeIn (mVolume, soon, step);
                const double g = gain.to (place.state == Place::none ? 1.0 : 1.0 - volumeAmount * (1.0 - heightAt (mVolume, place)), speed);
                x[0] *= g;
                x[1] *= g;
            }
            // Off, it goes on following the song, so turning it on again finds it in its place.
            if (! bypass)
            {
                L[i] = (float) x[0];
                R[i] = (float) x[1];
            }
            if (watched && clock.playing)
                show (now, step, came, juce::jmax (std::abs (L[i]), std::abs (R[i])));
            for (auto* m : { &now, &soon })
            {
                m->ppq += step;
                ++m->sample;
            }
        }
    }

    std::vector<CurveSlice> takeCurveSlices() override
    {
        // Two seconds without being asked and it stops: the window closed.
        if (watch.exchange ((int) (2 * rate)) <= 0)
            taken = shown.load (std::memory_order_acquire);
        const auto until = shown.load (std::memory_order_acquire);
        taken = juce::jmax (taken, until - (juce::int64) slices.size() / 2);
        std::vector<CurveSlice> out;
        for (; taken < until; ++taken)
            out.push_back (slices[(size_t) (taken % (juce::int64) slices.size())]);
        return out;
    }

private:
    /** A moment of the song, in quarter notes and in the engine's clock, and its note among `hits`. */
    struct Moment
    {
        double ppq = 0;
        juce::int64 sample = 0;
        int hit = -1;
    };
    /** Where a curve is: no note has started it yet, running at `x`, or drawn to its end. */
    struct Place
    {
        enum State { none, running, done } state = running;
        double x = 0;
    };

    double heightAt (int module, const Place& place) const
    {
        const auto& c = set.curves[(size_t) module];
        return place.state == Place::done ? c.end() : c.at (place.x);
    }

    /** One sample more of the slice being made; a whole one goes to the ring the window reads. */
    void show (const Moment& m, double step, double in, double out)
    {
        if (sliced == 0)
        {
            slice = {};
            for (int k = 0; k < 3; ++k)
                if (! set.curves[(size_t) k].empty())
                    if (const auto place = placeIn (k, m, step); place.state == Place::running)
                        slice.at[(size_t) k] = (float) place.x;
        }
        slice.in = juce::jmax (slice.in, (float) in);
        slice.out = juce::jmax (slice.out, (float) out);
        if (++sliced < CurveSlice::kSamples)
            return;
        sliced = 0;
        const auto n = shown.load (std::memory_order_relaxed);
        slices[(size_t) (n % (juce::int64) slices.size())] = slice;
        shown.store (n + 1, std::memory_order_release);
    }

    /** How long a curve lasts, in quarter notes. */
    double beats (int module) const
    {
        const double l = lengths[(size_t) module];
        return l < 0 ? -l * clock.bar : l;
    }

    Place placeIn (int module, const Moment& m, double step) const
    {
        const double length = beats (module);
        // What is left of `v` after whole turns; a hair under a whole one (rounding) is a whole one.
        auto turn = [] (double v, double by) { return juce::jmax (0.0, v - by * std::floor (v / by + 1e-9)); };
        if (clock.onsets == nullptr)
        {
            // Inside the bar it starts again with each bar; longer, it goes with the song: always on the grid.
            const double v = length < clock.bar ? turn (turn (m.ppq, clock.bar), length) : turn (m.ppq, length);
            return { Place::running, juce::jmin (v / length, 1.0) };
        }
        if (m.hit < 0)
            return { Place::none, 0 };
        const double since = (double) (m.sample - hits[(size_t) m.hit]) * step;
        if (since >= length && p[pRepeat] < 0.5)
            return { Place::done, 1 };
        return { Place::running, juce::jmin (turn (since, length) / length, 1.0) };
    }

    /** The notes that matter for this block: the last one before it and those until its end and a little more. */
    void gatherHits (int n)
    {
        hitCount = 0;
        if (clock.onsets == nullptr)
            return;
        const auto& o = *clock.onsets;
        const auto last = clock.sample + n + ahead;
        // Back from the newest, then turned round.
        for (juce::int64 k = o.count - 1; k >= std::max<juce::int64> (0, o.count - Onsets::kSize) && hitCount < (int) hits.size(); --k)
        {
            const auto& note = o.ring[(size_t) (k % Onsets::kSize)];
            if (note.at > last || (clock.pitch >= 0 && note.pitch != clock.pitch))
                continue;
            hits[(size_t) hitCount++] = note.at;
            if (note.at <= clock.sample)
                break;
        }
        std::reverse (hits.begin(), hits.begin() + hitCount);
    }
    void follow (Moment& m) const
    {
        while (m.hit + 1 < hitCount && hits[(size_t) (m.hit + 1)] <= m.sample)
            ++m.hit;
    }

    // --- Time: a tape that is always recording, read further back or nearer ---------------------

    void makeTape (CurveSet& s) const
    {
        for (auto& t : s.tape)
            t.assign ((size_t) (kTapeSeconds * rate) + 8, 0.0f);
    }

    double delayAt (const Moment& m, double step) const
    {
        const auto place = placeIn (mTime, m, step);
        // Drawn once and done (or not started): the song as it is.
        if (place.state != Place::running)
            return 0;
        return juce::jlimit (0.0, (double) set.tape[0].size() - 8, heightAt (mTime, place) * beats (mTime) / step);
    }

    /** The tape `delay` samples back from the one just recorded; silence before it started. */
    double read (int c, double delay) const
    {
        if (delay + 3 >= (double) filled)
            return 0;
        const auto& b = set.tape[(size_t) c];
        const int size = (int) b.size();
        const int whole = (int) delay;
        const double f = 1.0 - (delay - whole); // from the older sample to the newer
        auto at = [&] (int back) {
            int i = write - back;
            return (double) b[(size_t) (i < 0 ? i + size : i)];
        };
        if (delay <= whole)
            return at (whole);
        // The two around it, and one more on each side for a curve through the four (not next to
        // the recording head: there is nothing after it yet).
        const double x1 = at (whole + 1), x2 = at (whole);
        if (whole < 1)
            return x1 + f * (x2 - x1);
        const double x0 = at (whole + 2), x3 = at (whole - 1);
        const double a3 = (f * f - 1.0) / 6.0, a2 = (f + 1.0) * 0.5;
        return (a2 - 1.0 - a3) * f * x0 + ((a3 * 3.0 - f) * f + 1.0) * x1 + (a2 - a3 * 3.0) * f * x2 + a3 * f * x3;
    }

    void tape (double* x, const Moment& now, const Moment& soon, double amount, double step)
    {
        const int size = (int) set.tape[0].size();
        write = write + 1 >= size ? 0 : write + 1;
        for (size_t c = 0; c < 2; ++c)
            set.tape[c][(size_t) write] = (float) x[c];
        filled = juce::jmin (filled + 1, size);

        const double ahead1 = delayAt (soon, step);
        if (hasLast && std::abs (ahead1 - lastDelay) > kJump)
        {
            // It jumps in a moment: where it lands starts to be heard now, and is alone when it gets there.
            fade = ahead;
            landing = ahead1;
        }
        lastDelay = ahead1;
        hasLast = true;
        const double mix = timeMix.to (amount, speed);
        const double in = fade > 0 ? 0.5 + 0.5 * std::cos (juce::MathConstants<double>::pi * fade / ahead) : 0.0;
        if (fade > 0)
            --fade;
        if (mix <= 0)
            return;
        const double delay = delayAt (now, step);
        for (int c = 0; c < 2; ++c)
        {
            double y = read (c, delay);
            if (in > 0)
                y += (read (c, landing) - y) * in;
            x[c] += (y - x[c]) * mix;
        }
    }

    double rate = 48000.0, speed = 0.02;
    int ahead = 144;
    SongClock clock;
    CurveSet set;
    /** Of each curve, as kLengths has them. */
    std::array<double, 3> lengths { -1, -1, 1 };
    std::array<juce::int64, 64> hits {};
    int hitCount = 0;
    /** Where the song was when it stopped. */
    double idle = 0;
    bool wasPlaying = false;

    int write = 0, filled = 0, fade = 0;
    double lastDelay = 0, landing = 0;
    bool hasLast = false;

    /** FX4: written by the audio thread, read by the window; about ten seconds. */
    std::array<CurveSlice, 8192> slices {};
    std::atomic<juce::int64> shown { 0 };
    juce::int64 taken = 0;
    std::atomic<int> watch { 0 };
    CurveSlice slice;
    int sliced = 0;

    std::array<Ms20Filter, 2> filters;
    int filterStep = 0;
    Glide timeMix, filterMix, filterAt, gain;

    Params<pCount> p { { "timeEvery", "timeAmount", "filterEvery", "filterAmount", "filterType", "filterFrom", "filterTo", "filterResonance", "filterDrive", "volumeEvery", "volumeAmount", "repeat" },
                       { 11, 100, 11, 100, 0, 80, 16000, 20, 0, 8, 100, 0 } };
};
} // namespace

std::unique_ptr<OwnEffect> makeCurves() { return std::make_unique<CurvesFx>(); }

} // namespace fh
