// Four Hands Engine: the distortion of «Curves» (FX5, 25/12/2026; docs/audio-engine.md, 19).
//
// Four ways to bend a wave, pushed by as many dB as the curve says at each sample, from the level the
// sound has by itself: quiet or loud, it gets as dirty, and leaves as loud as it came. It works at four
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
        for (auto* pair : { &wet, &fed })
            for (auto& w : *pair)
                w.assign ((size_t) (block << kOrder), 0.0f);
        own.assign ((size_t) block, 0.0);
        quick = 1 - std::exp (-1 / (0.005 * rate));
        keep = std::exp (-1 / rate);
        slow = 1 - std::exp (-1 / (0.4 * rate));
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
        power = held = came = left = 0;
        tone = {};
        dc = {};
        bite = after = {};
        setBite();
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
            setBite();
        }
        setTone (tone100);
        float* io[4] = { act[0], act[1], pass != nullptr ? pass[0] : nullptr, pass != nullptr ? pass[1] : nullptr };
        auto high = up->processSamplesUp (juce::dsp::AudioBlock<float> (io, pass != nullptr ? 4 : 2, (size_t) n));
        for (size_t c = 0; c < 2; ++c)
        {
            std::copy (high.getChannelPointer (c), high.getChannelPointer (c) + (n << kOrder), fed[c].begin());
            bite.process (fed[c].data(), (int) c, n << kOrder);
        }
        listen (n);
        const int fades = fade;
        for (size_t c = 0; c < 2; ++c)
        {
            const float* x = fed[c].data();
            fade = fades;
            for (int i = 0; i < n; ++i)
            {
                const double db = juce::jlimit (0.0, kMostDb, (double) drive[i]), g = std::pow (10.0, db / 20.0);
                // From its own level to the usual one, bent, and back to its own.
                const double size = own[(size_t) i] / kStart[type], was = own[(size_t) i] / kStart[from];
                const double a = back (type, db) * size, b = fade > 0 ? back (from, db) * was : 0, k = (double) fade / kFade;
                for (int o = i << kOrder; o < (i + 1) << kOrder; ++o)
                {
                    double y = shape (type, g / size * x[o]) * a;
                    if (fade > 0)
                        y += (shape (from, g / was * x[o]) * b - y) * k;
                    wet[c][(size_t) o] = (float) block (y, c);
                }
                if (fade > 0)
                    --fade;
            }
            after.process (wet[c].data(), (int) c, n << kOrder);
        }
        match (high.getChannelPointer (0), high.getChannelPointer (1), n);
        for (size_t c = 0; c < 2; ++c)
        {
            float* x = high.getChannelPointer (c);
            for (auto& t : tone)
                t.process (wet[c].data(), (int) c, n << kOrder);
            const float* rest = pass != nullptr ? high.getChannelPointer (c + 2) : nullptr;
            for (int i = 0; i < n; ++i)
            {
                // At 0 dB it is clean, and over the first ones it comes in.
                const double t = juce::jlimit (0.0, 1.0, drive[i] / 6.0), m = mix[i] * t * t * (3 - 2 * t);
                for (int o = i << kOrder; o < (i + 1) << kOrder; ++o)
                    x[o] = (float) (x[o] + (wet[c][(size_t) o] - x[o]) * m) + (rest != nullptr ? rest[o] : 0.0f);
            }
        }
        juce::dsp::AudioBlock<float> out (io, pass != nullptr ? 4 : 2, (size_t) n);
        up->processSamplesDown (out);
    }

    /**
     * The bend itself, for a wave already pushed. The soft and the hard one are not even: they press
     * one side more than the other, as a tube or a diode does, which adds the octave.
     */
    static double shape (int type, double x)
    {
        switch (type)
        {
            case 1: return juce::jlimit (-1.0, 1.0, x + 0.35);
            case 2: return std::sin (x * juce::MathConstants<double>::halfPi);
            case 3: return std::tanh (std::abs (x));
            default: return std::tanh (x + 0.25);
        }
    }

private:
    static constexpr int kOrder = 2, kFade = 256;
    /**
     * The level any sound is brought to before it is pushed (`listen`), for each bend: near where it
     * starts to bend, so every dB of push from the first is heard. At -18 dBFS, as it was at first,
     * the lower half of the push did nothing (Fran, 25/12/2026).
     */
    static constexpr double kStart[] = { 0.4, 0.4, 0.25, 0.4 };

    /**
     * The bite of the soft and the hard bend (Fran chose it by ear, 25/12/2026): over 600 Hz they are
     * pushed harder. A synth bass is already full of harmonics, and bent evenly, at the same level,
     * it hardly changed. The other two change enough by themselves.
     */
    void setBite()
    {
        static constexpr double harder[] = { 10, 14, 0, 0 }, back[] = { -3, 0, 0, 0 };
        bite.shelf (rate * (1 << kOrder), 600, harder[type], true, true);
        after.shelf (rate * (1 << kOrder), 600, back[type], true, true);
    }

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
                    const double z = i / 100.0, w = std::exp (-z * z / 2), y = shape (k, g * kStart[k] * z);
                    sum += w;
                    mean += w * y;
                    square += w * y * y;
                }
                backs[(size_t) k][(size_t) db] = kStart[k] / std::sqrt (square / sum - (mean / sum) * (mean / sum));
            }
    }
    double back (int k, double db) const
    {
        const int i = juce::jmin ((int) db, (int) kMostDb - 1);
        const auto& b = backs[(size_t) k];
        return b[(size_t) i] + (b[(size_t) i + 1] - b[(size_t) i]) * (db - i);
    }

    /**
     * How loud the sound is by itself, sample by sample: its power over 5 ms, held for about a
     * second, so the same push dirties a quiet pad as much as a loud bass, and the louder notes of a
     * phrase more than the soft ones. A peak out of nowhere counts at once: a hit after a silence
     * keeps its attack. Both sides together, so the image stays where it was.
     */
    void listen (int n)
    {
        for (int i = 0; i < n; ++i)
        {
            double sum = 0, peak = 0;
            for (int o = i << kOrder; o < (i + 1) << kOrder; ++o)
            {
                const double l = (double) fed[0][(size_t) o] * fed[0][(size_t) o], r = (double) fed[1][(size_t) o] * fed[1][(size_t) o];
                sum += l + r;
                peak = juce::jmax (peak, l, r);
            }
            power += (sum / (2 << kOrder) - power) * quick;
            held = juce::jmax (power, held * keep, 0.2 * peak);
            own[(size_t) i] = juce::jmax (1e-5, std::sqrt (held));
        }
    }

    /**
     * What the table of each bend misses, as a noisy sound is not a tone: what came and what is left
     * of it, both over 0.4 s, are kept even. Slow, so the moves of the curve are not undone.
     */
    void match (const float* l, const float* r, int n)
    {
        for (int i = 0; i < n; ++i)
        {
            double a = 0, b = 0;
            for (int o = i << kOrder; o < (i + 1) << kOrder; ++o)
            {
                a += (double) l[o] * l[o] + (double) r[o] * r[o];
                b += (double) wet[0][(size_t) o] * wet[0][(size_t) o] + (double) wet[1][(size_t) o] * wet[1][(size_t) o];
            }
            came += (a - came) * slow;
            left += (b - left) * slow;
            const float gain = (float) juce::jlimit (0.1, 10.0, std::sqrt ((came + 1e-12) / (left + 1e-12)));
            for (int o = i << kOrder; o < (i + 1) << kOrder; ++o)
            {
                wet[0][(size_t) o] *= gain;
                wet[1][(size_t) o] *= gain;
            }
        }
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
    std::array<std::vector<float>, 2> wet, fed;
    Biquad bite, after;
    std::array<std::array<double, (size_t) kMostDb + 1>, kTypes> backs {};
    std::array<Biquad, 2> tone;
    std::array<Dc, 2> dc;
    std::vector<double> own;
    double power = 0, held = 0, quick = 0, keep = 0, came = 0, left = 0, slow = 0;
    double tilt = 1e9;
    int type = 0, from = 0, fade = 0;
};
} // namespace fh
