// Four Hands Engine: the filters and the band splitter the own effects share (Effects.cpp, Curves.cpp).
#pragma once

#include <juce_core/juce_core.h>

#include <array>
#include <cmath>
#include <vector>

namespace fh
{
/** RBJ cookbook biquad, direct form I, per channel. */
struct Biquad
{
    double b0 = 1, b1 = 0, b2 = 0, a1 = 0, a2 = 0;
    double x1[2] {}, x2[2] {}, y1[2] {}, y2[2] {};
    bool active = false;

    void set (double nb0, double nb1, double nb2, double na0, double na1, double na2)
    {
        b0 = nb0 / na0;
        b1 = nb1 / na0;
        b2 = nb2 / na0;
        a1 = na1 / na0;
        a2 = na2 / na0;
    }
    void off() { active = false; }
    void lowCut (double rate, double f)
    {
        const double w = 2 * juce::MathConstants<double>::pi * f / rate, c = std::cos (w), a = std::sin (w) / (2 * 0.7071);
        set ((1 + c) / 2, -(1 + c), (1 + c) / 2, 1 + a, -2 * c, 1 - a);
        active = true;
    }
    void highCut (double rate, double f)
    {
        const double w = 2 * juce::MathConstants<double>::pi * f / rate, c = std::cos (w), a = std::sin (w) / (2 * 0.7071);
        set ((1 - c) / 2, 1 - c, (1 - c) / 2, 1 + a, -2 * c, 1 - a);
        active = true;
    }
    /** `keep`: stays active at 0 dB, so a dynamic band moving through it keeps its state (no click). */
    void bell (double rate, double f, double gainDb, double q, bool keep = false)
    {
        if (std::abs (gainDb) < 0.01 && ! keep)
            return off();
        const double A = std::pow (10.0, gainDb / 40), w = 2 * juce::MathConstants<double>::pi * f / rate, c = std::cos (w), a = std::sin (w) / (2 * q);
        set (1 + a * A, -2 * c, 1 - a * A, 1 + a / A, -2 * c, 1 - a / A);
        active = true;
    }
    void shelf (double rate, double f, double gainDb, bool high, bool keep = false)
    {
        if (std::abs (gainDb) < 0.01 && ! keep)
            return off();
        const double A = std::pow (10.0, gainDb / 40), w = 2 * juce::MathConstants<double>::pi * f / rate, c = std::cos (w), s = std::sin (w);
        const double a = s / 2 * std::sqrt (2.0), k = 2 * std::sqrt (A) * a;
        if (high)
            set (A * ((A + 1) + (A - 1) * c + k), -2 * A * ((A - 1) + (A + 1) * c), A * ((A + 1) + (A - 1) * c - k),
                 (A + 1) - (A - 1) * c + k, 2 * ((A - 1) - (A + 1) * c), (A + 1) - (A - 1) * c - k);
        else
            set (A * ((A + 1) - (A - 1) * c + k), 2 * A * ((A - 1) - (A + 1) * c), A * ((A + 1) - (A - 1) * c - k),
                 (A + 1) + (A - 1) * c + k, -2 * ((A - 1) + (A + 1) * c), (A + 1) + (A - 1) * c - k);
        active = true;
    }
    /** A band-pass with 0 dB at its centre (the dynamic EQ's detector on a bell). */
    void bandPass (double rate, double f, double q)
    {
        const double w = 2 * juce::MathConstants<double>::pi * f / rate, c = std::cos (w), a = std::sin (w) / (2 * q);
        set (a, 0, -a, 1 + a, -2 * c, 1 - a);
        active = true;
    }
    void process (float* data, int ch, int n)
    {
        if (! active)
            return;
        for (int i = 0; i < n; ++i)
        {
            const double x = data[i];
            const double y = b0 * x + b1 * x1[ch] + b2 * x2[ch] - a1 * y1[ch] - a2 * y2[ch];
            x2[ch] = x1[ch];
            x1[ch] = x;
            y2[ch] = y1[ch];
            y1[ch] = y;
            data[i] = (float) y;
        }
    }
};

/**
 * A Linkwitz-Riley crossover of fourth order: two Butterworth sections down, two up. The two halves
 * add back to the input with flat amplitude (an all-pass), which is what lets a multiband compressor
 * at rest sound like nothing.
 */
struct Crossover
{
    std::array<Biquad, 2> low, high;

    void set (double rate, double f)
    {
        f = juce::jlimit (10.0, rate * 0.45, f);
        for (auto& b : low)
            b.highCut (rate, f);
        for (auto& b : high)
            b.lowCut (rate, f);
    }
    /** `lo` gets the part under f, `hi` the part over (each n samples, channel ch). `in` may be either. */
    void split (const float* in, float* lo, float* hi, int ch, int n)
    {
        std::copy (in, in + n, hi == in ? lo : hi);
        if (lo != in && hi != in)
            std::copy (in, in + n, lo);
        for (auto& b : low)
            b.process (lo, ch, n);
        for (auto& b : high)
            b.process (hi, ch, n);
    }
};

/** The all-pass of a crossover (its two halves summed), to keep the phase of the bands below it. */
struct AllPass
{
    Crossover x;
    std::vector<float> a, b;
    void prepare (int block)
    {
        a.assign ((size_t) block, 0.0f);
        b.assign ((size_t) block, 0.0f);
    }
    void process (float* data, int ch, int n)
    {
        x.split (data, a.data(), b.data(), ch, n);
        for (int i = 0; i < n; ++i)
            data[i] = a[(size_t) i] + b[(size_t) i];
    }
};

/**
 * Three or four bands from crossovers at f1, f2 (and f3): band 0 under f1, band 1 to f2, band 2
 * to f3 (or above f2), band 3 above f3. The lower bands go through the all-passes of the crossovers
 * above them, so the bands add back to the same all-pass of the input.
 */
class BandSplitter
{
public:
    void prepare (int block)
    {
        size = block;
        for (auto& c : bands)
            for (auto& v : c)
                v.assign ((size_t) block, 0.0f);
        for (auto& a : allpass)
            a.prepare (block);
    }
    void set (double rate, int count, double f1, double f2, double f3)
    {
        bandCount = count;
        cross[0].set (rate, f1);
        cross[1].set (rate, juce::jmax (f2, f1 * 1.2));
        cross[2].set (rate, juce::jmax (f3, juce::jmax (f2, f1 * 1.2) * 1.2));
        allpass[0].x.set (rate, juce::jmax (f2, f1 * 1.2)); // band 0, at f2
        allpass[1].x.set (rate, juce::jmax (f3, juce::jmax (f2, f1 * 1.2) * 1.2)); // band 0, at f3
        allpass[2].x.set (rate, juce::jmax (f3, juce::jmax (f2, f1 * 1.2) * 1.2)); // band 1, at f3
    }
    int count() const { return bandCount; }
    /** Splits channel ch (n ≤ the prepared block) into band(0..count-1, ch). */
    void split (const float* in, int ch, int n)
    {
        auto* b0 = bands[0][(size_t) ch].data();
        auto* b1 = bands[1][(size_t) ch].data();
        auto* b2 = bands[2][(size_t) ch].data();
        auto* b3 = bands[3][(size_t) ch].data();
        cross[0].split (in, b0, b1, ch, n);
        cross[1].split (b1, b1, b2, ch, n);
        allpass[0].process (b0, ch, n);
        if (bandCount == 4)
        {
            cross[2].split (b2, b2, b3, ch, n);
            allpass[1].process (b0, ch, n);
            allpass[2].process (b1, ch, n);
        }
    }
    float* band (int b, int ch) { return bands[(size_t) b][(size_t) ch].data(); }

private:
    int size = 0, bandCount = 3;
    std::array<Crossover, 3> cross;
    std::array<AllPass, 3> allpass;
    std::array<std::array<std::vector<float>, 2>, 4> bands;
};

/** Blocks longer than the prepared size are processed in pieces of it (the engine may send more). */
template <typename F>
void inPieces (float* l, float* r, int n, int piece, F&& f)
{
    for (int at = 0; at < n; at += piece)
        f (l + at, r + at, juce::jmin (piece, n - at));
}
} // namespace fh
