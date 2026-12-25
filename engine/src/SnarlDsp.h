// Four Hands Engine: Snarl's voice, the DSP (ESTUDIO_SINTE.md, 5.2; docs/audio-engine.md, 10.7).
//
// Snarl is Four Hands' own synthesizer, of the line of the 1970s semimodular monosynths: raw
// oscillators that drift, a high-pass and a low-pass of 12 dB/octave whose peak screams and eats
// the low end, two envelopes and a modulation generator. This file is the sound only, without
// JUCE, so the measurements in the selftest run on it as it is (Snarl.h wraps it as an instrument).
//
// Nothing here copies a circuit: the filter follows the published literature on Sallen-Key filters
// with saturation in the loop (V. Zavalishin, The Art of VA Filter Design; W. Pirkle's application
// note on the Korg35 topology; T. Stinchcombe's study of the MS10/MS20 filters), in a zero-delay
// feedback form, at twice the sample rate.
#pragma once

#include <algorithm>
#include <array>
#include <cmath>
#include <cstdint>
#include <vector>

namespace fh::snarl
{
constexpr double kPi = 3.14159265358979323846;

/** tanh by a Padé approximant: close to it up to |x| = 5, and cheap enough to run per sample at 2x. */
inline float fastTanh (float x)
{
    x = std::clamp (x, -5.0f, 5.0f);
    const float x2 = x * x;
    const float a = x * (135135.0f + x2 * (17325.0f + x2 * (378.0f + x2)));
    const float b = 135135.0f + x2 * (62370.0f + x2 * (3150.0f + x2 * 28.0f));
    return std::clamp (a / b, -1.0f, 1.0f);
}

// -------------------------------------------------------------------------------------------------
// Band-limited steps and ramps (BLEP and BLAMP from a windowed sinc)
//
// A naive saw or pulse aliases: its jumps have harmonics far above Nyquist that fold back as
// inharmonic whistles. Each jump is corrected with the difference between a band-limited step and a
// hard one, from a table, and each change of slope (the triangle's corners) with the difference
// between a band-limited ramp and a hard one. The table is a Kaiser-windowed sinc 32 samples wide,
// so the oscillators sound 16 samples late (a third of a millisecond). Measured in the selftest:
// what folds back below 18 kHz stays under -90 dB.

struct BlepTable
{
    static constexpr int kHalf = 16;          // half its width, in samples (the delay)
    static constexpr int kOver = 256;         // points per sample
    static constexpr int kSize = 2 * kHalf * kOver + 1;
    std::vector<float> step, ramp;            // band-limited step and ramp over x in [-kHalf, kHalf]

    BlepTable()
    {
        step.resize ((size_t) kSize);
        ramp.resize ((size_t) kSize);
        // The sinc's cutoff a little above Nyquist: what passes between Nyquist and 1.25 Nyquist
        // folds back above 18 kHz (at 48 kHz), where it is not heard; below, it is cut by 90 dB.
        const double cutoff = 1.0;
        const double beta = 9.0;
        auto bessel0 = [] (double x)
        {
            double sum = 1, term = 1;
            for (int k = 1; k < 40; ++k)
            {
                term *= (x / (2 * k)) * (x / (2 * k));
                sum += term;
            }
            return sum;
        };
        std::vector<double> h ((size_t) kSize);
        for (int i = 0; i < kSize; ++i)
        {
            const double x = (double) i / kOver - kHalf;
            const double s = std::abs (x) < 1e-12 ? 1.0 : std::sin (kPi * cutoff * x) / (kPi * cutoff * x);
            const double w = x / kHalf;
            h[(size_t) i] = cutoff * s * bessel0 (beta * std::sqrt (std::max (0.0, 1 - w * w))) / bessel0 (beta);
        }
        // Integrate (trapezoids) to a band-limited step, normalised to end at exactly 1.
        std::vector<double> integral ((size_t) kSize);
        double acc = 0;
        integral[0] = 0;
        for (int i = 1; i < kSize; ++i)
        {
            acc += 0.5 * (h[(size_t) i - 1] + h[(size_t) i]) / kOver;
            integral[(size_t) i] = acc;
        }
        for (auto& v : integral)
            v /= acc;
        // Kept smooth (the hard step and ramp are taken away when used): a linear interpolation
        // across the jump at 0 would leave an error of up to half the jump (measured: -75 dB).
        double rampAcc = 0;
        for (int i = 0; i < kSize; ++i)
        {
            step[(size_t) i] = (float) integral[(size_t) i];
            if (i > 0)
                rampAcc += 0.5 * (integral[(size_t) i - 1] + integral[(size_t) i]) / kOver;
            ramp[(size_t) i] = (float) rampAcc;
        }
        // The band-limited ramp must end on the hard one: ramp(kHalf) = kHalf.
        const double end = ramp[(size_t) kSize - 1] - kHalf;
        for (int i = 0; i < kSize; ++i)
            ramp[(size_t) i] -= (float) (end * i / (kSize - 1));
    }

    static const BlepTable& get()
    {
        static const BlepTable table;
        return table;
    }
};

/**
 * Where an oscillator's samples wait the table's delay while later corrections are added to them.
 * An event (a jump `h`, or a change of slope `slope` per sample) that happened `frac` of a sample
 * before the sample being made now spreads over the next 2 * kHalf samples.
 */
class BlepLine
{
public:
    void reset()
    {
        ring.fill (0.0f);
        pos = 0;
    }
    void addStep (double frac, double h) { add (BlepTable::get().step, false, frac, (float) h); }
    void addRamp (double frac, double slope) { add (BlepTable::get().ramp, true, frac, (float) slope); }
    /** The naive sample made now goes in kHalf samples later; returns the sample that is due. */
    float push (float naive)
    {
        ring[(size_t) ((pos + BlepTable::kHalf) & kMask)] += naive;
        const float out = ring[(size_t) pos];
        ring[(size_t) pos] = 0.0f;
        pos = (pos + 1) & kMask;
        return out;
    }

private:
    static constexpr int kLength = 64;
    static constexpr int kMask = kLength - 1;
    void add (const std::vector<float>& table, bool isRamp, double frac, float h)
    {
        // Output sample pos + j holds the residual at x = j - kHalf + frac: the band-limited
        // shape minus the hard one.
        for (int j = 0; j < 2 * BlepTable::kHalf; ++j)
        {
            const double x = j - BlepTable::kHalf + frac;
            const double index = (x + BlepTable::kHalf) * BlepTable::kOver;
            const int i = (int) index;
            if (i + 1 >= BlepTable::kSize)
                break;
            const double t = index - i;
            const double smooth = table[(size_t) i] + t * (table[(size_t) i + 1] - table[(size_t) i]);
            const double hard = x >= 0 ? (isRamp ? x : 1.0) : 0.0;
            ring[(size_t) ((pos + j) & kMask)] += h * (float) (smooth - hard);
        }
    }
    std::array<float, kLength> ring {};
    int pos = 0;
};

// -------------------------------------------------------------------------------------------------
// Oscillators

enum class Wave1 { triangle, saw, pulse, noise };
enum class Wave2 { saw, square, narrow, ring };

/**
 * One oscillator: a phase from 0 to 1 and the events that cross it in a sample. `width` is the
 * pulse's high part (0.5 for a square); the triangle turns at 0.5.
 */
struct Osc
{
    enum class Shape { saw, pulse, triangle };
    double phase = 0;
    BlepLine line;

    void reset (double startPhase)
    {
        phase = startPhase;
        line.reset();
    }

    static double value (Shape s, double p, double width)
    {
        switch (s)
        {
            case Shape::saw: return 2 * p - 1;
            case Shape::pulse: return p < width ? 1.0 : -1.0;
            case Shape::triangle: return p < 0.5 ? 4 * p - 1 : 3 - 4 * p;
        }
        return 0;
    }

    /**
     * Moves the phase over the part [t0, t1] of the sample (0 is the last sample, 1 the one being
     * made) and corrects every jump and corner on the way. Returns the time of the last wrap, or -1.
     */
    double advance (Shape s, double dt, double width, double t0, double t1)
    {
        double t = t0, wrapAt = -1;
        const double turn = s == Shape::triangle ? 0.5 : width;
        const bool hasTurn = s != Shape::saw;
        for (int guard = 0; guard < 8; ++guard)
        {
            const double toTurn = hasTurn && phase < turn ? (turn - phase) / dt : 1e30;
            const double toWrap = (1.0 - phase) / dt;
            const double next = std::min (toTurn, toWrap);
            if (t + next > t1)
            {
                phase += dt * (t1 - t);
                break;
            }
            t += next;
            const double frac = 1.0 - t;
            if (toTurn <= toWrap)
            {
                phase = turn;
                if (s == Shape::pulse)
                    line.addStep (frac, -2.0);
                else
                    line.addRamp (frac, -8.0 * dt);
            }
            else
            {
                phase = 0;
                wrapAt = t;
                if (s == Shape::saw)
                    line.addStep (frac, -2.0);
                else if (s == Shape::pulse)
                    line.addStep (frac, 2.0);
                else
                    line.addRamp (frac, 8.0 * dt);
            }
        }
        return wrapAt;
    }

    /** Hard sync: the phase goes back to 0 at time `t` of this sample. */
    void syncAt (Shape s, double width, double t)
    {
        const double before = value (s, phase, width);
        const double after = value (s, 0.0, width);
        if (std::abs (after - before) > 1e-9)
            line.addStep (1.0 - t, after - before);
        phase = 0;
    }
};

/** White noise from a xorshift generator, and pink from it (P. Kellet's filter, 'economy' version). */
struct Noise
{
    uint32_t state = 0x9e3779b9u;
    float b0 = 0, b1 = 0, b2 = 0;
    void seed (uint32_t s) { state = s != 0 ? s : 1u; }
    float white()
    {
        state ^= state << 13;
        state ^= state >> 17;
        state ^= state << 5;
        return (float) ((double) state / 2147483648.0 - 1.0);
    }
    float pink()
    {
        const float w = white();
        b0 = 0.99765f * b0 + w * 0.0990460f;
        b1 = 0.96300f * b1 + w * 0.2965164f;
        b2 = 0.57000f * b2 + w * 1.0526913f;
        return (b0 + b1 + b2 + w * 0.1848f) * 0.25f;
    }
};

// -------------------------------------------------------------------------------------------------
// The filter: two 12 dB/octave Sallen-Key sections, high-pass and low-pass, with the peak's
// feedback saturated in the loop. One-pole stages in the trapezoidal (TPT) form, the loop solved
// without a unit delay, then the saturation on the loop's input: at a high peak it limits the
// feedback, so the filter screams and self-oscillates without blowing up, and the pass band falls
// (the low end gets eaten), as the hardware does.

struct OnePole
{
    float s = 0;
    /** Low-pass with G = g / (1 + g); returns the output and updates the state. */
    float lowpass (float x, float G)
    {
        const float v = (x - s) * G;
        const float y = v + s;
        s = y + v;
        return y;
    }
    float highpass (float x, float G) { return x - lowpass (x, G); }
};

struct SallenKey
{
    OnePole a, b, c;
    void reset() { a.s = b.s = c.s = 0; }

    /**
     * `g` = tan(pi fc / fs), `k` the loop gain (0 to about 2.2; it self-oscillates from 2),
     * `nonlinear` saturates the loop (character) or not (clean).
     */
    float lowpass (float x, float g, float k, bool nonlinear)
    {
        const float G = g / (1 + g);
        const float y1 = a.lowpass (x * passLoss (k), G);
        // The loop's states, seen from its input (Zavalishin, ch. 5; Pirkle's Korg35 note).
        const float betaB = (k - k * G) / (1 + g);
        const float betaC = -1.0f / (1 + g);
        const float s35 = b.s * betaB + c.s * betaC;
        const float alpha0 = 1.0f / (1 - k * G + k * G * G);
        float u = alpha0 * (y1 + s35);
        if (nonlinear)
            u = saturate (u);
        const float out = b.lowpass (u, G);
        c.highpass (k * out, G);
        return out;
    }

    /**
     * The dual of the low-pass: high-pass stages where it has low-pass ones and the peak fed back
     * through a low-pass, so it falls at 12 dB/octave with the peak closed and its loop has the
     * same gain at the cutoff (it self-oscillates at the same peak).
     */
    float highpass (float x, float g, float k, bool nonlinear)
    {
        const float G = g / (1 + g);
        const float d = 1.0f / (1 + g);
        const float y1 = a.highpass (x * passLoss (k), G);
        const float s35 = b.s * (-G * k * d) + c.s * d;
        const float alpha0 = 1.0f / (1 - k * G * d);
        float u = alpha0 * (y1 + s35);
        if (nonlinear)
            u = saturate (u);
        const float out = b.highpass (u, G);
        c.lowpass (k * out, G);
        return out;
    }

    /**
     * The pass band gives way as the peak rises (-5 dB at the top): the low end of a screaming
     * low-pass thins out, as on the hardware. The saturation alone hardly did it (measured on
     * 11/12/2026: -1 dB), and lowering the diodes' threshold choked the resonance as well.
     */
    static float passLoss (float k) { return 1.0f / (1.0f + 0.36f * k); }

    /**
     * The diodes in the loop: soft, and a little asymmetric (a pair that does not match), so a
     * screaming peak also has even harmonics.
     */
    static float saturate (float u) { return fastTanh (u + 0.08f) - 0.0798298f; }
};

// -------------------------------------------------------------------------------------------------
// Oversampling by two, for the filter and the drive: a half-band FIR (Kaiser), linear phase.
// Passes 20 kHz flat at 48 kHz and cuts what the saturation makes above it by 90 dB.

struct HalfBand
{
    static constexpr int kTaps = 71;           // odd; the centre tap is 0.5, every other tap is 0
    static constexpr int kCentre = kTaps / 2;
    std::array<float, kTaps> h {};
    HalfBand()
    {
        const double beta = 8.6;
        auto bessel0 = [] (double x)
        {
            double sum = 1, term = 1;
            for (int k = 1; k < 40; ++k)
            {
                term *= (x / (2 * k)) * (x / (2 * k));
                sum += term;
            }
            return sum;
        };
        double sum = 0;
        for (int i = 0; i < kTaps; ++i)
        {
            const int n = i - kCentre;
            const double s = n == 0 ? 0.5 : std::sin (kPi * n / 2.0) / (kPi * n);
            const double w = (double) n / kCentre;
            h[(size_t) i] = (float) (s * bessel0 (beta * std::sqrt (std::max (0.0, 1 - w * w))) / bessel0 (beta));
            sum += h[(size_t) i];
        }
        for (auto& v : h)
            v = (float) (v / sum);
    }
    static const HalfBand& get()
    {
        static const HalfBand band;
        return band;
    }
};

/** Up by two (one sample in, two out) and down by two (two in, one out), each with its history. */
struct Oversampler
{
    static constexpr int kLength = 128;        // a power of two above the taps
    std::array<float, kLength> up {}, down {};
    int upPos = 0, downPos = 0;

    void reset()
    {
        up.fill (0);
        down.fill (0);
        upPos = downPos = 0;
    }

    void upsample (float x, float& out0, float& out1)
    {
        const auto& t = HalfBand::get().h;
        // Zero-stuffed input x, 0, x, 0…: the even outputs see the odd taps and the odd ones the
        // centre tap only (times two, to keep the gain).
        up[(size_t) upPos] = x;
        float a = 0;
        for (int i = 1; i < HalfBand::kTaps; i += 2)
            a += t[(size_t) i] * up[(size_t) ((upPos - i / 2) & (kLength - 1))];
        out0 = 2 * a;
        out1 = 2 * t[(size_t) HalfBand::kCentre] * up[(size_t) ((upPos - HalfBand::kCentre / 2) & (kLength - 1))];
        upPos = (upPos + 1) & (kLength - 1);
    }

    float downsample (float x0, float x1)
    {
        const auto& t = HalfBand::get().h;
        down[(size_t) downPos] = x0;
        down[(size_t) ((downPos + 1) & (kLength - 1))] = x1;
        const int newest = (downPos + 1) & (kLength - 1);
        float y = 0;
        for (int i = 0; i < HalfBand::kTaps; ++i)
            if (i == HalfBand::kCentre || (i & 1) == 1)
                y += t[(size_t) i] * down[(size_t) ((newest - i) & (kLength - 1))];
        downPos = (downPos + 2) & (kLength - 1);
        return y;
    }
};

// -------------------------------------------------------------------------------------------------
// Envelopes, analogue-shaped: the attack charges towards a little above the top (so it bends like a
// capacitor charging through a resistor), decay and release fall exponentially. A time is how long
// the attack takes to reach the top, or a fall to come within -60 dB of where it goes.

inline double fallCoefficient (double seconds, double rate)
{
    return 1.0 - std::exp (-6.9078 / std::max (1.0, seconds * rate));
}
inline double attackCoefficient (double seconds, double rate)
{
    // From 0 to 1 towards 1.3 takes ln(1.3 / 0.3) time constants.
    return 1.0 - std::exp (-1.4663 / std::max (1.0, seconds * rate));
}

/** E1: delay, attack, release; it stays at the top while the key is down. */
struct Env1
{
    enum class Stage { idle, delay, attack, top, release } stage = Stage::idle;
    double level = 0, delayLeft = 0;
    void gateOn (double delaySamples)
    {
        delayLeft = delaySamples;
        stage = delaySamples > 0 ? Stage::delay : Stage::attack;
    }
    void gateOff()
    {
        if (stage != Stage::idle)
            stage = Stage::release;
    }
    double next (double attackC, double releaseC)
    {
        switch (stage)
        {
            case Stage::delay:
                if (--delayLeft <= 0)
                    stage = Stage::attack;
                break;
            case Stage::attack:
                level += (1.3 - level) * attackC;
                if (level >= 1)
                {
                    level = 1;
                    stage = Stage::top;
                }
                break;
            case Stage::top: break;
            case Stage::release:
                level -= level * releaseC;
                if (level < 1e-5)
                {
                    level = 0;
                    stage = Stage::idle;
                }
                break;
            case Stage::idle: break;
        }
        return level;
    }
};

/** E2: hold (the key stays down that much longer), attack, decay, sustain, release. */
struct Env2
{
    enum class Stage { idle, attack, decay, sustain, release } stage = Stage::idle;
    double level = 0, holdLeft = 0;
    bool keyDown = false;
    void gateOn()
    {
        keyDown = true;
        holdLeft = 0;
        stage = Stage::attack;
    }
    void gateOff (double holdSamples)
    {
        keyDown = false;
        holdLeft = holdSamples;
    }
    bool active() const { return stage != Stage::idle; }
    double next (double attackC, double decayC, double sustain, double releaseC)
    {
        if (! keyDown && stage != Stage::release && stage != Stage::idle)
        {
            if (holdLeft > 0)
                --holdLeft;
            else
                stage = Stage::release;
        }
        switch (stage)
        {
            case Stage::attack:
                level += (1.3 - level) * attackC;
                if (level >= 1)
                {
                    level = 1;
                    stage = Stage::decay;
                }
                break;
            case Stage::decay:
                level += (sustain - level) * decayC;
                if (std::abs (level - sustain) < 1e-5)
                    stage = Stage::sustain;
                break;
            case Stage::sustain: level = sustain; break;
            case Stage::release:
                level -= level * releaseC;
                if (level < 1e-5)
                {
                    level = 0;
                    stage = Stage::idle;
                }
                break;
            case Stage::idle: break;
        }
        return level;
    }
};

/**
 * A slow, irregular wander from -1 to 1, for the drift: a new random target every so often (the
 * period itself varies), reached through two gentle low-passes, so it never steps.
 */
struct Wander
{
    Noise noise;
    double a = 0, b = 0, target = 0, coef = 0, rate = 48000, hz = 0.3;
    double left = 0;
    void prepare (double sampleRate, double frequency, uint32_t seed)
    {
        rate = sampleRate;
        hz = frequency;
        coef = 1.0 - std::exp (-2 * kPi * hz * 1.5 / rate);
        noise.seed (seed);
        target = noise.white();
        a = b = target;
        left = 0;
    }
    double next()
    {
        if (--left <= 0)
        {
            target = noise.white();
            left = rate / hz * (0.5 + 0.5 * (noise.white() + 1));
        }
        a += (target - a) * coef;
        b += (a - b) * coef;
        return b;
    }
};

} // namespace fh::snarl
