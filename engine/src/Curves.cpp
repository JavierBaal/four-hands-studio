// Four Hands Engine: the «Curves» effect (FX3, 24/12/2026; docs/audio-engine.md, 19).
//
// Eight curves move the time, the bits, a distortion, a filter, a noise, the volume, the width and the
// pan of what goes through it, in that order, each on the whole sound or only on some of its bands
// (FX5). The width goes before the pan: after it, closing the width would undo the pan. How
// the sound is read back in time comes from Delay.cpp and PluginProcessor.cpp, Copyright (C)
// tiagolr (Tilr), in TIME-12 1.2.3 (https://github.com/tiagolr/time12), GPL-3.0: the interpolated
// read and the crossfade when the curve jumps. Rewritten for this engine on 24/12/2026; that part
// stays under GPL-3.0 (engine/third_party/tiagolr).
//
// Everything looks a little ahead (kAheadMs): the curve is known, so a gate is open when the hit
// arrives, a drop has dropped, and a repeat fades in before its first sample.
#include "Bands.h"
#include "CurveModules.h"
#include "Curves.h"
#include "Distortion.h"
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

enum { pTimeEvery, pTimeAmount, pTimeBands, pBitsEvery, pBitsAmount, pBitsBands, pBitsRate, pBitsDepth, pDistortionEvery, pDistortionAmount, pDistortionBands, pDistortionType, pDistortionDrive, pDistortionTone, pFilterEvery, pFilterAmount, pFilterBands, pFilterType, pFilterFrom, pFilterTo, pFilterResonance, pFilterDrive, pNoiseEvery, pNoiseAmount, pNoiseBands, pNoiseFrom, pNoiseTo, pNoiseFollows, pVolumeEvery, pVolumeAmount, pVolumeBands, pWidthEvery, pWidthAmount, pWidthBands, pPanEvery, pPanAmount, pPanBands, pCross1, pCross2, pRepeat, pCount };
/** The choices of «… bands» (CURVE_BANDS, packages/core/src/effects.ts): 1 the lows, 2 the mids, 4 the highs. */
constexpr int kBands[] = { 7, 1, 2, 4, 3, 5, 6 };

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
    void prepare (double r, int block) override
    {
        rate = r;
        piece = juce::jmax (32, block);
        for (auto* pair : { &came, &work, &act, &pass })
            for (auto& v : *pair)
                v.assign ((size_t) piece, 0.0f);
        for (auto* v : { &pushes, &mixes })
            v->assign ((size_t) piece, 0.0f);
        for (auto& s : splits)
        {
            s.splitter.prepare (piece);
            s.whole = {};
            s.goes = {};
            s.on = false;
        }
        cross1 = cross2 = 0;
        distortion.prepare (rate, piece);
        distorting = false;
        crush.prepare (rate);
        hiss.prepare (rate);
        widen.prepare (rate);
        ahead = juce::jmax (1, (int) std::lround (kAheadMs / 1000.0 * rate));
        speed = 1.0 - std::exp (-3.0 / ahead);
        if (! set.curves[mTime].empty())
            makeTape (set);
        filled = write = 0;
        fade = 0;
        for (auto& f : filters)
            f.reset();
        for (auto* g : { &timeMix, &drive, &distortionMix, &filterMix, &filterAt, &gain, &bitsMix, &bitsAt, &noiseAt, &widthAt, &panAt })
            *g = {};
        hasLast = false;
        wasPlaying = false;
    }
    bool setParam (const juce::String& id, double v) override { return p.set (id, v); }
    /** With a distortion, what its filters take. Read by the engine right after `makeCurveSet`. */
    int latency() const override { return late.load(); }
    void setClock (const SongClock& c) override { clock = c; }

    std::unique_ptr<CurveSet> makeCurveSet (const std::array<std::vector<CurvePoint>, kCurveModules>& points) const override
    {
        auto next = std::make_unique<CurveSet>();
        late.store (points[mDistortion].empty() ? 0 : Distortion::kLate);
        for (size_t i = 0; i < points.size(); ++i)
            next->curves[i] = Curve (points[i]);
        if (! next->curves[mTime].empty() && set.tape[0].empty())
            makeTape (*next);
        return next;
    }
    void swapCurveSet (CurveSet& next) override
    {
        std::swap (set.curves, next.curves);
        // One that starts now does not go on with what it heard the last time it was here.
        const auto starts = [&] (int m) { return ! set.curves[(size_t) m].empty() && next.curves[(size_t) m].empty(); };
        if (starts (mBits))
            crush.again();
        if (starts (mNoise))
            hiss.again();
        if (starts (mWidth))
            widen.again();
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
        const double step = clock.step > 0 ? clock.step : 120.0 / 60.0 / rate;
        // With the song stopped the curves go on from where it was: what still rings keeps its shape.
        if (clock.playing && ! wasPlaying)
        {
            filled = 0; // the tape starts empty with the song, as in an export
            fade = 0;
            hasLast = false;
            crush.again();
            hiss.again();
            widen.again();
        }
        const double ppq = clock.playing ? clock.ppq : idle;
        wasPlaying = clock.playing;
        idle = ppq + n * step;

        static constexpr int every[] = { pTimeEvery, pBitsEvery, pDistortionEvery, pFilterEvery, pNoiseEvery, pVolumeEvery, pWidthEvery, pPanEvery };
        for (size_t m = 0; m < lengths.size(); ++m)
        {
            // An automated length jumps in one tick; what is read on the way is no length.
            const double v = p[(size_t) every[m]];
            if (std::abs (v - std::round (v)) < 1e-6)
                lengths[m] = kLengths[juce::jlimit (0, kLengthCount - 1, (int) std::lround (v))];
        }
        if (std::all_of (set.curves.begin(), set.curves.end(), [] (const Curve& c) { return c.empty(); }))
            return;
        gatherHits (n);
        const bool watched = watch.load (std::memory_order_relaxed) > 0;
        if (watched)
            watch.fetch_sub (n, std::memory_order_relaxed);
        if (std::abs (p[pCross1] - cross1) > 1e-6 || std::abs (p[pCross2] - cross2) > 1e-6)
        {
            cross1 = p[pCross1];
            cross2 = p[pCross2];
            for (auto& s : splits)
                s.splitter.set (rate, 3, cross1, cross2, 20000.0);
        }

        // Now, and a little ahead: what each moment is of the song, and the note it comes after.
        Moment now { ppq, clock.sample, -1 }, soon { ppq + ahead * step, clock.sample + ahead, -1 };
        for (int at = 0; at < n; at += piece)
            run (L + at, R + at, juce::jmin (piece, n - at), bypass, watched && clock.playing, now, soon, step);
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

    /** What a module does to only some of the bands: each one goes in or past it, gliding. */
    struct Split
    {
        BandSplitter splitter;
        /** 1: the whole sound goes in, unsplit. */
        Glide whole;
        std::array<Glide, 3> goes;
        bool on = false;
    };

    static void advance (Moment& m, double step)
    {
        m.ppq += step;
        ++m.sample;
    }

    /** One piece of sound through the modules, one after another. */
    void run (float* L, float* R, int n, bool bypass, bool shows, Moment& now, Moment& soon, double step)
    {
        std::copy (L, L + n, came[0].begin());
        std::copy (R, R + n, came[1].begin());
        std::copy (L, L + n, work[0].begin());
        std::copy (R, R + n, work[1].begin());
        const bool time = ! set.curves[mTime].empty() && ! set.tape[0].empty();
        if (time)
            through (mTime, pTimeBands, n, [&] (float* const* x) { moveTime (x, n, now, soon, step); });
        if (! set.curves[mBits].empty())
            through (mBits, pBitsBands, n, [&] (float* const* x) { moveBits (x, n, soon, step); });
        if (! set.curves[mDistortion].empty())
            distort (n, soon, step);
        else
            distorting = false;
        if (! set.curves[mFilter].empty())
            through (mFilter, pFilterBands, n, [&] (float* const* x) { moveFilter (x, n, soon, step); });
        // The noise listens to the bands it is told, and comes whole.
        if (! set.curves[mNoise].empty())
            through (mNoise, pNoiseBands, n, [&] (float* const* x) { moveNoise (x, n, soon, step); });
        if (! set.curves[mVolume].empty())
            through (mVolume, pVolumeBands, n, [&] (float* const* x) { moveVolume (x, n, soon, step); });
        if (! set.curves[mWidth].empty())
            through (mWidth, pWidthBands, n, [&] (float* const* x) { moveWidth (x, n, soon, step); });
        if (! set.curves[mPan].empty())
            through (mPan, pPanBands, n, [&] (float* const* x) { movePan (x, n, soon, step); });
        for (int i = 0; i < n; ++i)
        {
            follow (now);
            follow (soon);
            // Off, it goes on following the song, so turning it on again finds it in its place.
            if (! bypass)
            {
                L[i] = work[0][(size_t) i];
                R[i] = work[1][(size_t) i];
            }
            else if (distorting)
            {
                L[i] = i < Distortion::kLate ? before[0][(size_t) i] : came[0][(size_t) (i - Distortion::kLate)];
                R[i] = i < Distortion::kLate ? before[1][(size_t) i] : came[1][(size_t) (i - Distortion::kLate)];
            }
            if (shows)
                show (now, step, juce::jmax (std::abs (came[0][(size_t) i]), std::abs (came[1][(size_t) i])), std::abs (L[i]), std::abs (R[i]), std::abs (L[i] - R[i]) / 2);
            advance (now, step);
            advance (soon, step);
        }
        // Its last samples, for when it is off: as late as the distortion makes it.
        for (size_t c = 0; c < 2; ++c)
        {
            std::array<float, Distortion::kLate> last;
            for (int k = 0; k < Distortion::kLate; ++k)
            {
                const int i = n - Distortion::kLate + k;
                last[(size_t) k] = i >= 0 ? came[c][(size_t) i] : before[c][(size_t) (i + Distortion::kLate)];
            }
            before[c] = last;
        }
    }

    /** Parts `work` into what goes in the module (`act`) and what goes past it. False if all goes in. */
    bool split (int module, int bandsParam, int n)
    {
        auto& s = splits[(size_t) module];
        const int bands = kBands[juce::jlimit (0, 6, (int) std::lround (p[(size_t) bandsParam]))];
        if (bands == 7 && (! s.on || s.whole.value >= 1.0))
        {
            s.on = false;
            return false;
        }
        if (! s.on)
        {
            // From the whole sound to its bands, without a step.
            s.on = true;
            s.whole.value = 1;
            s.whole.fresh = false;
            for (int b = 0; b < 3; ++b)
                s.goes[(size_t) b] = { (bands >> b & 1) != 0 ? 1.0 : 0.0, false };
        }
        for (int c = 0; c < 2; ++c)
            s.splitter.split (work[(size_t) c].data(), c, n);
        for (int i = 0; i < n; ++i)
        {
            const double w = s.whole.to (bands == 7 ? 1.0 : 0.0, speed);
            double g[3];
            for (int b = 0; b < 3; ++b)
                g[b] = s.goes[(size_t) b].to ((bands >> b & 1) != 0 ? 1.0 : 0.0, speed);
            for (int c = 0; c < 2; ++c)
            {
                double a = 0, o = 0;
                for (int b = 0; b < 3; ++b)
                {
                    const double x = s.splitter.band (b, c)[i];
                    a += x * g[b];
                    o += x * (1 - g[b]);
                }
                act[(size_t) c][(size_t) i] = (float) (a + (work[(size_t) c][(size_t) i] - a) * w);
                pass[(size_t) c][(size_t) i] = (float) (o * (1 - w));
            }
        }
        return true;
    }

    /** A module over the bands it is told to act on; the rest comes back untouched. */
    template <typename F>
    void through (int module, int bandsParam, int n, F&& move)
    {
        const bool parted = split (module, bandsParam, n);
        auto& target = parted ? act : work;
        float* x[2] = { target[0].data(), target[1].data() };
        move (x);
        if (parted)
            for (size_t c = 0; c < 2; ++c)
                for (size_t i = 0; i < (size_t) n; ++i)
                    work[c][i] = act[c][i] + pass[c][i];
    }

    void moveTime (float* const* x, int n, Moment now, Moment soon, double step)
    {
        const double amount = p[pTimeAmount] / 100.0;
        for (int i = 0; i < n; ++i)
        {
            follow (now);
            follow (soon);
            double y[2] = { x[0][i], x[1][i] };
            tape (y, now, soon, amount, step);
            x[0][i] = (float) y[0];
            x[1][i] = (float) y[1];
            advance (now, step);
            advance (soon, step);
        }
    }

    void distort (int n, Moment soon, double step)
    {
        if (! distorting)
            distortion.again();
        distorting = true;
        const double amount = p[pDistortionAmount] / 100.0, most = p[pDistortionDrive];
        for (int i = 0; i < n; ++i)
        {
            follow (soon);
            const auto place = placeIn (mDistortion, soon, step);
            mixes[(size_t) i] = (float) distortionMix.to (place.state == Place::none ? 0.0 : amount, speed);
            pushes[(size_t) i] = (float) drive.to (heightAt (mDistortion, place) * most, speed);
            advance (soon, step);
        }
        const bool parted = split (mDistortion, pDistortionBands, n);
        auto& target = parted ? act : work;
        float* x[2] = { target[0].data(), target[1].data() };
        float* rest[2] = { pass[0].data(), pass[1].data() };
        distortion.process (x, parted ? rest : nullptr, pushes.data(), mixes.data(), n, (int) std::lround (p[pDistortionType]), p[pDistortionTone]);
        if (parted)
            for (size_t c = 0; c < 2; ++c)
                std::copy (act[c].begin(), act[c].begin() + n, work[c].begin());
    }

    void moveFilter (float* const* x, int n, Moment soon, double step)
    {
        const double amount = p[pFilterAmount] / 100.0;
        const double from = p[pFilterFrom], reach = std::log (p[pFilterTo] / from), resonance = p[pFilterResonance] / 100.0;
        const auto mode = (Ms20Filter::Mode) juce::jlimit (0, 2, (int) std::lround (p[pFilterType]));
        const double pushed = std::pow (10.0, p[pFilterDrive] / 20.0);
        const double push = kFilterLevel * pushed, back = 1.0 / (kFilterLevel * std::pow (pushed, 0.75));
        for (int i = 0; i < n; ++i)
        {
            follow (soon);
            const auto place = placeIn (mFilter, soon, step);
            const double mix = filterMix.to (place.state == Place::none ? 0.0 : amount, speed);
            const double at = filterAt.to (heightAt (mFilter, place), speed);
            if (mix > 0)
            {
                if (filterStep == 0)
                    for (auto& f : filters)
                        f.set (rate, from * std::exp (reach * at), resonance);
                for (int c = 0; c < 2; ++c)
                    x[c][i] = (float) (x[c][i] + (filters[(size_t) c].process (x[c][i] * push, mode) * back - x[c][i]) * mix);
                filterStep = (filterStep + 1) % Ms20Filter::kRamp;
            }
            else
            {
                for (auto& f : filters)
                    f.reset();
                filterStep = 0;
            }
            advance (soon, step);
        }
    }

    void moveVolume (float* const* x, int n, Moment soon, double step)
    {
        const double amount = p[pVolumeAmount] / 100.0;
        for (int i = 0; i < n; ++i)
        {
            follow (soon);
            const auto place = placeIn (mVolume, soon, step);
            const double g = gain.to (place.state == Place::none ? 1.0 : 1.0 - amount * (1.0 - heightAt (mVolume, place)), speed);
            x[0][i] = (float) (x[0][i] * g);
            x[1][i] = (float) (x[1][i] * g);
            advance (soon, step);
        }
    }

    void moveBits (float* const* x, int n, Moment soon, double step)
    {
        const double amount = p[pBitsAmount] / 100.0, lowest = p[pBitsRate], depth = p[pBitsDepth];
        for (int i = 0; i < n; ++i)
        {
            follow (soon);
            const auto place = placeIn (mBits, soon, step);
            const double mix = bitsMix.to (place.state == Place::none ? 0.0 : amount, speed);
            crush.process (x[0][i], x[1][i], bitsAt.to (heightAt (mBits, place), speed), mix, lowest, depth);
            advance (soon, step);
        }
    }

    void moveNoise (float* const* x, int n, Moment soon, double step)
    {
        const double amount = p[pNoiseAmount] / 100.0;
        const bool eachHit = p[pNoiseFollows] < 0.5;
        hiss.setColour (p[pNoiseFrom], p[pNoiseTo]);
        for (int i = 0; i < n; ++i)
        {
            follow (soon);
            const auto place = placeIn (mNoise, soon, step);
            hiss.process (x[0][i], x[1][i], noiseAt.to (place.state == Place::none ? 0.0 : amount * heightAt (mNoise, place), speed), eachHit);
            advance (soon, step);
        }
    }

    void moveWidth (float* const* x, int n, Moment soon, double step)
    {
        const double amount = p[pWidthAmount] / 100.0;
        for (int i = 0; i < n; ++i)
        {
            follow (soon);
            const auto place = placeIn (mWidth, soon, step);
            widen.process (x[0][i], x[1][i], widthAt.to (place.state == Place::none ? 0.5 : 0.5 + (heightAt (mWidth, place) - 0.5) * amount, speed));
            advance (soon, step);
        }
    }

    /** From side to side with the same power: in the middle, exactly as it came. */
    void movePan (float* const* x, int n, Moment soon, double step)
    {
        const double amount = p[pPanAmount] / 100.0;
        for (int i = 0; i < n; ++i)
        {
            follow (soon);
            const auto place = placeIn (mPan, soon, step);
            const double at = panAt.to (place.state == Place::none ? 0.5 : 0.5 + (heightAt (mPan, place) - 0.5) * amount, speed);
            if (std::abs (at - 0.5) > 1e-9)
            {
                const double a = at * juce::MathConstants<double>::halfPi;
                x[0][i] = (float) (x[0][i] * std::cos (a) * juce::MathConstants<double>::sqrt2);
                x[1][i] = (float) (x[1][i] * std::sin (a) * juce::MathConstants<double>::sqrt2);
            }
            advance (soon, step);
        }
    }

    double heightAt (int module, const Place& place) const
    {
        const auto& c = set.curves[(size_t) module];
        return place.state == Place::done ? c.end() : c.at (place.x);
    }

    /** One sample more of the slice being made; a whole one goes to the ring the window reads. */
    void show (const Moment& m, double step, float in, float left, float right, float sides)
    {
        if (sliced == 0)
        {
            slice = {};
            for (int k = 0; k < (int) kCurveModules; ++k)
                if (! set.curves[(size_t) k].empty())
                    if (const auto place = placeIn (k, m, step); place.state == Place::running)
                        slice.at[(size_t) k] = (float) place.x;
        }
        slice.in = juce::jmax (slice.in, in);
        slice.left = juce::jmax (slice.left, left);
        slice.right = juce::jmax (slice.right, right);
        slice.sides = juce::jmax (slice.sides, sides);
        slice.out = juce::jmax (slice.left, slice.right);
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
    std::array<double, kCurveModules> lengths { -1, -1, -1, -1, -1, 1, -2, -1 };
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
    Glide timeMix, drive, distortionMix, filterMix, filterAt, gain, bitsMix, bitsAt, noiseAt, widthAt, panAt;
    Crush crush;
    Hiss hiss;
    Widen widen;

    /** Room for a piece: what came, what is being made, and what goes in a module and past it. */
    int piece = 512;
    using Pair = std::array<std::vector<float>, 2>;
    Pair came, work, act, pass;
    std::vector<float> pushes, mixes;
    std::array<Split, kCurveModules> splits;
    double cross1 = 0, cross2 = 0;
    Distortion distortion;
    bool distorting = false;
    mutable std::atomic<int> late { 0 };
    std::array<std::array<float, Distortion::kLate>, 2> before {};

    Params<pCount> p { { "timeEvery", "timeAmount", "timeBands", "bitsEvery", "bitsAmount", "bitsBands", "bitsRate", "bitsDepth", "distortionEvery", "distortionAmount", "distortionBands", "distortionType", "distortionDrive", "distortionTone", "filterEvery", "filterAmount", "filterBands", "filterType", "filterFrom", "filterTo", "filterResonance", "filterDrive", "noiseEvery", "noiseAmount", "noiseBands", "noiseFrom", "noiseTo", "noiseFollows", "volumeEvery", "volumeAmount", "volumeBands", "widthEvery", "widthAmount", "widthBands", "panEvery", "panAmount", "panBands", "cross1", "cross2", "repeat" },
                       { 11, 100, 0, 11, 100, 0, 2200, 3, 11, 100, 0, 0, 24, 0, 11, 100, 0, 0, 80, 16000, 20, 0, 12, 70, 6, 1500, 12000, 0, 8, 100, 0, 12, 100, 6, 11, 100, 0, 200, 3000, 0 } };
};
} // namespace

std::unique_ptr<OwnEffect> makeCurves() { return std::make_unique<CurvesFx>(); }

} // namespace fh
