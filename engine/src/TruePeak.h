// Four Hands Engine: the samples between samples (ITU-R BS.1770 true peak, 4x oversampling).
//
// Shared by the analyzer (the true peak it measures on the master) and the limiter (MA1,
// ESTUDIO_EFECTOS_MASTER.md, 4.1: its ceiling is a true peak), so what the limiter holds is what the
// meter reads.
#pragma once

#include <juce_core/juce_core.h>

#include <array>
#include <cmath>

namespace fh
{
/**
 * 4x oversampling for the true peak: the value at 5 + phase / 4 samples into a window of 12
 * (windowed sinc, each phase normalised to unity at DC). Phase 0 is the sample itself.
 */
inline const std::array<std::array<float, 12>, 4>& truePeakTaps()
{
    static const auto taps = [] {
        constexpr double pi = juce::MathConstants<double>::pi;
        std::array<std::array<float, 12>, 4> t {};
        for (int phase = 0; phase < 4; ++phase)
        {
            double sum = 0;
            for (int k = 0; k < 12; ++k)
            {
                const double x = 5.0 + phase / 4.0 - k;
                const double sinc = std::abs (x) < 1e-9 ? 1.0 : std::sin (pi * x) / (pi * x);
                const double w = 0.5 + 0.5 * std::cos (pi * (k - 5.5) / 6.5);
                t[(size_t) phase][(size_t) k] = (float) (sinc * w);
                sum += sinc * w;
            }
            for (auto& v : t[(size_t) phase])
                v = (float) (v / sum);
        }
        return t;
    }();
    return taps;
}
} // namespace fh
