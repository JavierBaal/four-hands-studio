// Four Hands Engine: the bits, the noise and the width of «Curves» (FX5, second part, 25/12/2026;
// docs/audio-engine.md, 19). Fran chose how they sound by ear, from prototypes on his own song.
//
// Each takes how far its curve is at every sample. None of them is late.
#pragma once

#include "Bands.h"

#include <algorithm>

namespace fh
{
/**
 * How loud a sound is by itself, both sides together: its power over a moment, held for a while.
 * What is counted from it does as much to a quiet sound as to a loud one.
 */
class Follower
{
public:
    void set (double rate, double over, double held)
    {
        quick = 1 - std::exp (-1 / (over * rate));
        keep = std::exp (-1 / (held * rate));
    }
    void again() { power = top = 0; }
    /** `struck`: a peak out of nowhere counts at once, so a hit after a silence is not taken for a loud one. */
    double next (double l, double r, bool struck)
    {
        power += ((l * l + r * r) / 2 - power) * quick;
        top = juce::jmax (power, top * keep, struck ? 0.2 * juce::jmax (l * l, r * r) : 0.0);
        return std::sqrt (top);
    }

private:
    double quick = 0, keep = 0, power = 0, top = 0;
};

/**
 * Fewer samples and fewer steps, as an old console or sampler: at the top of the curve, `lowest` Hz
 * and `depth` bits; on the way, in between. The steps are counted from the sound's own level, and it
 * leaves as loud as it came. Its folded frequencies are the sound of it: nothing filters them.
 */
class Crush
{
public:
    void prepare (double r)
    {
        rate = r;
        level.set (rate, 0.005, 1.0);
        slow = 1 - std::exp (-1 / (0.4 * rate));
        again();
    }
    void again()
    {
        level.again();
        phase = 1;
        held = {};
        came = left = 0;
        rest = 0;
    }
    void process (float& l, float& r, double at, double amount, double lowest, double depth)
    {
        // Two powers are dear for every sample, and nothing here moves that fast.
        if (--rest < 0)
        {
            rest = 7;
            pace = std::pow (juce::jmin (1.0, lowest / rate), at);
            steps = std::pow (2.0, 14.0 - (15.0 - depth) * at);
        }
        phase += pace;
        if (phase >= 1)
        {
            phase -= std::floor (phase);
            held = { l, r };
        }
        // Twelve decibels over its level: where the peaks of most sounds are.
        const double whole = 4 * juce::jmax (1e-5, level.next (l, r, true));
        double y[2];
        for (size_t c = 0; c < 2; ++c)
            y[c] = std::round (held[c] / whole * steps) / steps * whole;
        came += ((double) l * l + (double) r * r - came) * slow;
        left += (y[0] * y[0] + y[1] * y[1] - left) * slow;
        const double gain = juce::jlimit (0.5, 2.0, std::sqrt ((came + 1e-12) / (left + 1e-12)));
        // Clean at the bottom, exactly; it comes in over the first twelfth of the curve.
        const double m = juce::jmin (1.0, at * 12) * amount;
        if (m <= 0)
            return;
        l = (float) (l + (y[0] * gain - l) * m);
        r = (float) (r + (y[1] * gain - r) * m);
    }

private:
    double rate = 48000, slow = 0, phase = 1, pace = 1, steps = 16384, came = 0, left = 0;
    int rest = 0;
    std::array<double, 2> held {};
    Follower level;
};

/**
 * Noise that goes with the sound: between two frequencies, as loud as the sound is (with each hit,
 * or its level over a moment), times the curve. Where the sound is silent, so is it.
 */
class Hiss
{
public:
    void prepare (double r)
    {
        rate = r;
        hits.set (rate, 0.005, 0.06);
        general.set (rate, 0.4, 1.0);
        from = to = 0;
        low = high = {};
        again();
    }
    /** With the song, from the same place: an export and what was heard are the same noise. */
    void again()
    {
        seed = 0x2545f491;
        hits.again();
        general.again();
        for (auto* f : { &low, &high })
            for (int c = 0; c < 2; ++c)
                f->x1[c] = f->x2[c] = f->y1[c] = f->y2[c] = 0;
    }
    void setColour (double lowest, double highest)
    {
        highest = juce::jmax (highest, lowest * 1.2);
        if (std::abs (lowest - from) < 1e-6 && std::abs (highest - to) < 1e-6)
            return;
        from = lowest;
        to = highest;
        low.lowCut (rate, juce::jmin (from, 0.45 * rate));
        high.highCut (rate, juce::jmin (to, 0.45 * rate));
        // What the two filters leave of a flat noise, so any colour is as loud.
        double sum = 0;
        constexpr int k = 256;
        for (int i = 0; i < k; ++i)
            sum += power (low, (i + 0.5) / k) * power (high, (i + 0.5) / k);
        even = 1 / std::sqrt (juce::jmax (1e-6, sum / k) / 3);
    }
    void process (float& l, float& r, double amount, bool eachHit)
    {
        const double a = hits.next (l, r, false), b = general.next (l, r, false);
        float n[2] = { flat(), flat() };
        for (int c = 0; c < 2; ++c)
        {
            low.process (n + c, c, 1);
            high.process (n + c, c, 1);
        }
        const double g = kMost * even * amount * (eachHit ? a : b);
        l = (float) (l + n[0] * g);
        r = (float) (r + n[1] * g);
    }

private:
    /** At the top, half as loud again as the sound. */
    static constexpr double kMost = 1.5;
    float flat()
    {
        seed ^= seed << 13;
        seed ^= seed >> 17;
        seed ^= seed << 5;
        return (float) (seed * (2.0 / 4294967296.0) - 1.0);
    }
    /** How much of a frequency (1: half the rate) a filter lets through, squared. */
    static double power (const Biquad& f, double at)
    {
        const double w = juce::MathConstants<double>::pi * at, c1 = std::cos (w), s1 = std::sin (w), c2 = std::cos (2 * w), s2 = std::sin (2 * w);
        const double nr = f.b0 + f.b1 * c1 + f.b2 * c2, ni = f.b1 * s1 + f.b2 * s2, dr = 1 + f.a1 * c1 + f.a2 * c2, di = f.a1 * s1 + f.a2 * s2;
        return (nr * nr + ni * ni) / (dr * dr + di * di);
    }
    double rate = 48000, from = 0, to = 0, even = 1;
    juce::uint32 seed = 1;
    Follower hits, general;
    Biquad low, high;
};

/**
 * The width: at 0 the two sides are one, at 0.5 as they came, over it wider. Most sounds of a song
 * are almost mono, and making the sides louder does nothing where there are none: over the middle
 * new ones are made, a blur of the centre added to one side and taken from the other. In mono they
 * cancel out and the sound is what it was. What of them is like the centre is taken away: it would
 * pull the sound to one side (the first prototype leaned 2 dB to the left).
 */
class Widen
{
public:
    void prepare (double r)
    {
        rate = r;
        static constexpr double ms[] = { 7.1, 11.7, 17.3, 23.9 }, gains[] = { 0.62, -0.58, 0.55, -0.5 };
        for (size_t k = 0; k < stages.size(); ++k)
        {
            stages[k].in.assign ((size_t) juce::jmax (1L, std::lround (ms[k] * rate / 1000)), 0.0);
            stages[k].out = stages[k].in;
            stages[k].gain = gains[k];
        }
        light.lowCut (rate, 180);
        slow = 1 - std::exp (-1 / (0.15 * rate));
        again();
    }
    void again()
    {
        for (auto& s : stages)
        {
            std::fill (s.in.begin(), s.in.end(), 0.0);
            std::fill (s.out.begin(), s.out.end(), 0.0);
            s.at = 0;
        }
        light.x1[0] = light.x2[0] = light.y1[0] = light.y2[0] = 0;
        alike = whole = 0;
    }
    void process (float& l, float& r, double at)
    {
        const double centre = ((double) l + r) / 2, side = ((double) l - r) / 2;
        double x = centre;
        for (auto& s : stages)
        {
            const double was = s.in[s.at], y = -s.gain * x + was + s.gain * s.out[s.at];
            s.in[s.at] = x;
            s.out[s.at] = y;
            s.at = s.at + 1 >= s.in.size() ? 0 : s.at + 1;
            x = y;
        }
        float blur = (float) x;
        light.process (&blur, 0, 1);
        whole += (centre * centre - whole) * slow;
        alike += (centre * blur - alike) * slow;
        const double added = blur - juce::jlimit (-1.0, 1.0, alike / (whole + 1e-9)) * centre;
        // In the middle, exactly as it came.
        if (std::abs (at - 0.5) < 1e-9)
            return;
        const double s = side * juce::jmin (1.0, at * 2) + added * juce::jmax (0.0, at * 2 - 1);
        l = (float) (centre + s);
        r = (float) (centre - s);
    }

private:
    /** An all-pass: every frequency as loud, each at its own time. */
    struct Stage
    {
        std::vector<double> in, out;
        size_t at = 0;
        double gain = 0;
    };
    double rate = 48000, slow = 0, alike = 0, whole = 0;
    std::array<Stage, 4> stages;
    Biquad light;
};
} // namespace fh
