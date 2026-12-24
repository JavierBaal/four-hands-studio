// Four Hands Engine: the filter of the «Curves» effect (FX3, 24/12/2026).
//
// An MS-20 style filter, low-pass, band-pass or high-pass. From MS20.cpp, Copyright 2025 tilr, in
// FILT-R (https://github.com/tiagolr/filtr), AGPL-3.0, itself based on the Yutani bass filters of
// Joep Vanlier (Saike), MIT (https://github.com/JoepVanlier/JSFX). Their licences are in
// engine/third_party/tiagolr. Modified on 24/12/2026: one class for the three modes with its own
// tables, the cutoff ramps over a fixed number of samples, and the high-pass solver uses the
// cutoff in its derivative, as the other two do, and its steps are kept to what the circuit can move.
#pragma once

#include <algorithm>
#include <array>
#include <cmath>

namespace fh
{
class Ms20Filter
{
public:
    enum Mode { low, high, band };
    /** The cutoff and resonance move in straight lines this long. */
    static constexpr int kRamp = 8;

    void reset()
    {
        y1 = y2 = d1 = d2 = 0;
        fresh = true;
    }

    /** Where it goes over the next kRamp samples. `resonance` 0 to 1. */
    void set (double rate, double hz, double resonance)
    {
        // It runs twice per sample (process), so 20 kHz stays far from where the solver struggles.
        const double ratio = std::clamp (hz / (2.0 * rate), 10.0 / rate, 0.25);
        const double g = std::tan (kPi * ratio), r = 1.96 * std::clamp (resonance, 0.0, 1.0);
        if (fresh)
        {
            h = g;
            k = r;
            fresh = false;
        }
        hStep = (g - h) / kRamp;
        kStep = (r - k) / kRamp;
    }

    double process (double x, Mode mode)
    {
        h += hStep;
        k += kStep;
        step (x, mode);
        return step (x, mode);
    }

private:
    double step (double x, Mode mode)
    {
        // The three are one circuit fed at different places.
        const double res = mode == high ? k * 0.9 : k;
        const double in1 = mode == low ? x : mode == band ? -x : 0.0;
        const double in2 = mode == low ? 0.0 : mode == band ? x : -x;
        const double fed = mode == high ? x : 0.0;
        const double held = clip (res * (d2 + fed));
        const double term1 = tanhOf (in1 - d1 - held), term2 = tanhOf (in2 + d1 - d2 + held);
        for (int i = 0; i < 6; ++i)
        {
            const double back = res * (y2 + fed), clipped = clip (back), slope = std::abs (back) > 1.0 ? 0.0 : 1.0;
            const double t1 = tanhOf (in1 - y1 - clipped), t2 = tanhOf (in2 + y1 - y2 + clipped);
            const double s1 = h * (t1 * t1 - 1.0), s2 = h * (t2 * t2 - 1.0);
            const double f1 = y1 - d1 - h * (term1 + t1), f2 = y2 - d2 - h * (term2 + t2);
            const double a = 1.0 - s1, b = -res * s1 * slope, c = s2, d = (res * slope - 1.0) * s2 + 1.0;
            const double norm = 1.0 / (a * d - b * c);
            // In one sample each stage moves at most this much (a tanh goes from -1 to 1): a step beyond
            // it is the solver getting lost, which with a lot of resonance made it shout.
            y1 = std::clamp (y1 - (d * f1 - b * f2) * norm, d1 + h * (term1 - 1.0), d1 + h * (term1 + 1.0));
            y2 = std::clamp (y2 - (a * f2 - c * f1) * norm, d2 + h * (term2 - 1.0), d2 + h * (term2 + 1.0));
            if (std::abs (f1) + std::abs (f2) < 1e-8)
                break;
        }
        d1 = y1;
        d2 = y2;
        return mode == high ? y2 + x : y2;
    }

    static constexpr double kPi = 3.14159265358979323846;
    static double clip (double v) { return std::clamp (v, -1.0, 1.0); }
    static double tanhOf (double x)
    {
        static const auto table = [] {
            std::array<double, kTable + 2> t {};
            for (int i = 0; i < kTable + 2; ++i)
                t[(size_t) i] = std::tanh (-kSpan + 2 * kSpan * i / kTable);
            return t;
        }();
        const double at = (std::clamp (x, -kSpan, kSpan) + kSpan) * (kTable / (2 * kSpan));
        const int i = (int) at;
        return table[(size_t) i] + (at - i) * (table[(size_t) i + 1] - table[(size_t) i]);
    }
    static constexpr int kTable = 4096;
    static constexpr double kSpan = 6.0;

    double h = 0, k = 0, hStep = 0, kStep = 0;
    double y1 = 0, y2 = 0, d1 = 0, d2 = 0;
    bool fresh = true;
};

} // namespace fh
