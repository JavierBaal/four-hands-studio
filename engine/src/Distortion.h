// Four Hands Engine: the distortion of «Curves» (FX5, 25/12/2026; docs/audio-engine.md, 19).
//
// Four ways to bend a wave, pushed by as many dB as the curve says at each sample. It works at four
// times the rate, and what is not to be distorted goes through the same up and down, so mixing one
// with the other cancels nothing.
#pragma once

#include "Bands.h"

#include <juce_dsp/juce_dsp.h>

namespace fh
{
class Distortion
{
public:
    /** In the order of the effect's choices: soft, hard, fold, rectify. */
    static constexpr int kTypes = 4;
    static constexpr double kMostDb = 36.0;
    /** How late the sound leaves, in samples (4.4 for the lows; the filters are not even). */
    static constexpr int kLate = 4;

    void prepare (double r, int block)
    {
        rate = r;
        up = std::make_unique<juce::dsp::Oversampling<float>> (4, kOrder, juce::dsp::Oversampling<float>::filterHalfBandPolyphaseIIR, true, false);
        up->initProcessing ((size_t) block);
        wet.assign ((size_t) (block << kOrder), 0.0f);
        level();
        again();
    }
    /** From silence, on the audio thread: nothing of what went through it before. */
    void again()
    {
        up->reset();
        from = type;
        fade = 0;
        tilt = 1e9;
        tone = {};
        dc = {};
    }

    /**
     * `act` is distorted in place, stereo: `drive` dB of push and how much of it is heard (`mix`),
     * one per sample. `pass`, if there is any, is added untouched.
     */
    void process (float* const* act, float* const* pass, const float* drive, const float* mix, int n, int newType, double tone100)
    {
        newType = juce::jlimit (0, kTypes - 1, newType);
        if (newType != type)
        {
            from = type;
            type = newType;
            fade = kFade;
        }
        setTone (tone100);
        float* io[4] = { act[0], act[1], pass != nullptr ? pass[0] : nullptr, pass != nullptr ? pass[1] : nullptr };
        auto high = up->processSamplesUp (juce::dsp::AudioBlock<float> (io, pass != nullptr ? 4 : 2, (size_t) n));
        const int fades = fade;
        for (size_t c = 0; c < 2; ++c)
        {
            float* x = high.getChannelPointer (c);
            fade = fades;
            for (int i = 0; i < n; ++i)
            {
                const double db = juce::jlimit (0.0, kMostDb, (double) drive[i]), g = std::pow (10.0, db / 20.0);
                const double a = back (type, db), b = fade > 0 ? back (from, db) : 0, k = (double) fade / kFade;
                for (int o = i << kOrder; o < (i + 1) << kOrder; ++o)
                {
                    double y = shape (type, g * x[o]) * a;
                    if (fade > 0)
                        y += (shape (from, g * x[o]) * b - y) * k;
                    wet[(size_t) o] = (float) block (y, c);
                }
                if (fade > 0)
                    --fade;
            }
            for (auto& t : tone)
                t.process (wet.data(), (int) c, n << kOrder);
            const float* rest = pass != nullptr ? high.getChannelPointer (c + 2) : nullptr;
            for (int i = 0; i < n; ++i)
            {
                // At 0 dB it is clean, and over the first ones it comes in.
                const double t = juce::jlimit (0.0, 1.0, drive[i] / 6.0), m = mix[i] * t * t * (3 - 2 * t);
                for (int o = i << kOrder; o < (i + 1) << kOrder; ++o)
                    x[o] = (float) (x[o] + (wet[(size_t) o] - x[o]) * m) + (rest != nullptr ? rest[o] : 0.0f);
            }
        }
        juce::dsp::AudioBlock<float> out (io, pass != nullptr ? 4 : 2, (size_t) n);
        up->processSamplesDown (out);
    }

    /** The bend itself, for a wave already pushed. */
    static double shape (int type, double x)
    {
        switch (type)
        {
            case 1: return juce::jlimit (-1.0, 1.0, x);
            case 2: return std::sin (x * juce::MathConstants<double>::halfPi);
            case 3: return std::tanh (std::abs (x));
            default: return std::tanh (x);
        }
    }

private:
    static constexpr int kOrder = 2, kFade = 256;
    /** What a track usually is at (-18 dBFS): a sound of this level leaves as loud as it came. */
    static constexpr double kUsual = 0.125;

    /** How much louder or softer each bend leaves a usual sound, every dB of push. */
    void level()
    {
        for (int k = 0; k < kTypes; ++k)
            for (int db = 0; db <= (int) kMostDb; ++db)
            {
                const double g = std::pow (10.0, db / 20.0);
                // A normal spread of values, as music has: its mean, and how far it goes from it.
                double sum = 0, mean = 0, square = 0;
                for (int i = -600; i <= 600; ++i)
                {
                    const double z = i / 100.0, w = std::exp (-z * z / 2), y = shape (k, g * kUsual * z);
                    sum += w;
                    mean += w * y;
                    square += w * y * y;
                }
                backs[(size_t) k][(size_t) db] = kUsual / std::sqrt (square / sum - (mean / sum) * (mean / sum));
            }
    }
    double back (int k, double db) const
    {
        const int i = juce::jmin ((int) db, (int) kMostDb - 1);
        const auto& b = backs[(size_t) k];
        return b[(size_t) i] + (b[(size_t) i + 1] - b[(size_t) i]) * (db - i);
    }

    /** Out with what the rectifier adds at 0 Hz (a 10 Hz high-pass). */
    double block (double y, size_t c)
    {
        auto& d = dc[c];
        const double hp = y - d.in + d.keep * d.out;
        d.in = y;
        d.out = hp;
        return hp;
    }

    /** Tilts around 800 Hz, 6 dB each side at its ends, as the saturation does. */
    void setTone (double t)
    {
        if (std::abs (t - tilt) < 1e-9)
            return;
        tilt = t;
        const double db = juce::jlimit (-100.0, 100.0, t) / 100 * 6, fast = rate * (1 << kOrder);
        tone[0].shelf (fast, 800, -db, false, true);
        tone[1].shelf (fast, 800, db, true, true);
        for (auto& d : dc)
            d.keep = std::exp (-juce::MathConstants<double>::twoPi * 10 / fast);
    }

    struct Dc
    {
        double in = 0, out = 0, keep = 0;
    };
    double rate = 48000;
    std::unique_ptr<juce::dsp::Oversampling<float>> up;
    std::vector<float> wet;
    std::array<std::array<double, (size_t) kMostDb + 1>, kTypes> backs {};
    std::array<Biquad, 2> tone;
    std::array<Dc, 2> dc;
    double tilt = 1e9;
    int type = 0, from = 0, fade = 0;
};
} // namespace fh
