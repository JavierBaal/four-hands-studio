#include "Effects.h"
#include "GsEffects.h"
#include "TruePeak.h"

#include <cmath>

namespace fh
{
namespace
{
constexpr double kPi = juce::MathConstants<double>::pi;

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
        const double w = 2 * kPi * f / rate, c = std::cos (w), a = std::sin (w) / (2 * 0.7071);
        set ((1 + c) / 2, -(1 + c), (1 + c) / 2, 1 + a, -2 * c, 1 - a);
        active = true;
    }
    void highCut (double rate, double f)
    {
        const double w = 2 * kPi * f / rate, c = std::cos (w), a = std::sin (w) / (2 * 0.7071);
        set ((1 - c) / 2, 1 - c, (1 - c) / 2, 1 + a, -2 * c, 1 - a);
        active = true;
    }
    /** `keep`: stays active at 0 dB, so a dynamic band moving through it keeps its state (no click). */
    void bell (double rate, double f, double gainDb, double q, bool keep = false)
    {
        if (std::abs (gainDb) < 0.01 && ! keep)
            return off();
        const double A = std::pow (10.0, gainDb / 40), w = 2 * kPi * f / rate, c = std::cos (w), a = std::sin (w) / (2 * q);
        set (1 + a * A, -2 * c, 1 - a * A, 1 + a / A, -2 * c, 1 - a / A);
        active = true;
    }
    void shelf (double rate, double f, double gainDb, bool high, bool keep = false)
    {
        if (std::abs (gainDb) < 0.01 && ! keep)
            return off();
        const double A = std::pow (10.0, gainDb / 40), w = 2 * kPi * f / rate, c = std::cos (w), s = std::sin (w);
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
        const double w = 2 * kPi * f / rate, c = std::cos (w), a = std::sin (w) / (2 * q);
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

/** Parameters by name, set from any thread; `dirty` says the audio thread must read them again. */
template <size_t N>
struct Params
{
    std::array<const char*, N> names;
    std::array<std::atomic<double>, N> values;
    std::atomic<bool> dirty { true };

    Params (std::array<const char*, N> n, std::array<double, N> defaults) : names (n)
    {
        for (size_t i = 0; i < N; ++i)
            values[i].store (defaults[i]);
    }
    bool set (const juce::String& id, double v)
    {
        for (size_t i = 0; i < N; ++i)
            if (id == names[i])
            {
                values[i].store (v);
                dirty.store (true);
                return true;
            }
        return false;
    }
    double operator[] (size_t i) const { return values[i].load(); }
};

// --- EQ: low cut, low shelf, two bells, high shelf, high cut --------------------------------------

class Eq final : public OwnEffect
{
public:
    void prepare (double r, int) override
    {
        rate = r;
        for (auto& d : dyn)
            d.reset();
        p.dirty.store (true);
    }
    bool setParam (const juce::String& id, double v) override { return p.set (id, v); }
    void setKey (const float* k) override { key = k; }
    float dynamicGain (const juce::String& band) const override
    {
        for (size_t b = 0; b < 4; ++b)
            if (band == kDynNames[b])
                return dyn[b].now.load();
        return 0.0f;
    }
    std::vector<std::pair<float, float>> takeBandStats() override
    {
        std::vector<std::pair<float, float>> out;
        for (auto& d : dyn)
        {
            const double blocks = juce::jmax (1.0, (double) d.statBlocks.exchange (0));
            out.push_back ({ (float) (d.statSum.exchange (0) / blocks), d.statMost.exchange (0) });
        }
        return out;
    }
    void process (float* l, float* r, int n, bool bypass) override
    {
        if (bypass)
        {
            for (auto& d : dyn)
                d.now.store (0);
            return;
        }
        const float* k = key;
        key = nullptr;
        if (p.dirty.exchange (false))
            update();
        if (! anyDynamic)
        {
            for (auto& b : bands)
            {
                b.process (l, 0, n);
                b.process (r, 1, n);
            }
            return;
        }
        // ESTUDIO_DINAMICAS.md, 4.1: in steps of 32 samples, each dynamic band listens to its own
        // frequency in what comes in, moves its gain towards its range, and the bands are set again.
        for (int at = 0; at < n; at += kStep)
        {
            const int m = juce::jmin (kStep, n - at);
            for (size_t b = 0; b < 4; ++b)
                if (dyn[b].on)
                    listen (b, l + at, r + at, m, k != nullptr ? k + at : nullptr);
            for (auto& b : bands)
            {
                b.process (l + at, 0, m);
                b.process (r + at, 1, m);
            }
        }
    }

private:
    static constexpr int kStep = 32;
    static constexpr const char* kDynNames[4] = { "low", "lowMid", "highMid", "high" };
    // Where each dynamic band's parameters start (after the 14 static ones, 9 per band).
    static constexpr int kDyn = 14, kPer = 9;

    struct Dynamic
    {
        bool on = false, autoMode = true, free = false;
        double range = -6, threshold = -24, attack = 0, release = 0;
        double power = 0, typical = -60, gain = 0, levelCoeff = 0, typicalCoeff = 0;
        int heard = 0;
        std::array<Biquad, 2> detector; // band: one band-pass, low- or high-pass; free: a high-pass and a low-pass
        std::array<float, kStep> tl {}, tr {};
        std::atomic<float> now { 0 };
        std::atomic<double> statSum { 0 };
        std::atomic<float> statMost { 0 };
        std::atomic<long long> statBlocks { 0 };
        void reset()
        {
            power = 0;
            typical = -60;
            heard = 0;
            gain = 0;
            for (auto& d : detector)
                for (int c = 0; c < 2; ++c)
                    d.x1[c] = d.x2[c] = d.y1[c] = d.y2[c] = 0;
        }
    };

    /** The band's static gain plus where its dynamics have taken it, on its biquad. */
    void setBand (size_t b)
    {
        const double nyq = rate * 0.49;
        const double g = dyn[b].on ? dyn[b].gain : 0.0;
        const bool keep = dyn[b].on;
        switch (b)
        {
            case 0: bands[1].shelf (rate, juce::jmin (p[2], nyq), p[3] + g, false, keep); break;
            case 1: bands[2].bell (rate, juce::jmin (p[4], nyq), p[5] + g, p[6], keep); break;
            case 2: bands[3].bell (rate, juce::jmin (p[7], nyq), p[8] + g, p[9], keep); break;
            default: bands[4].shelf (rate, juce::jmin (p[10], nyq), p[11] + g, true, keep); break;
        }
    }
    void update()
    {
        const double nyq = rate * 0.49;
        if (p[0] >= 0.5) bands[0].lowCut (rate, juce::jmin (p[1], nyq)); else bands[0].off();
        if (p[12] >= 0.5) bands[5].highCut (rate, juce::jmin (p[13], nyq)); else bands[5].off();
        anyDynamic = false;
        const double freq[4] = { p[2], p[4], p[7], p[10] };
        const double q[4] = { 0.7071, p[6], p[9], 0.7071 };
        for (size_t b = 0; b < 4; ++b)
        {
            auto& d = dyn[b];
            const size_t o = kDyn + b * kPer;
            const bool wasOn = d.on;
            d.on = p[o] >= 0.5;
            d.range = p[o + 1];
            d.autoMode = p[o + 2] >= 0.5;
            d.threshold = p[o + 3];
            d.free = p[o + 6] >= 0.5;
            const double f = juce::jmin (freq[b], nyq);
            // Automatic times follow the frequency: slower for the lows, whose cycles are long.
            const double attackMs = d.autoMode ? juce::jlimit (2.0, 30.0, 3000.0 / f) : p[o + 4];
            const double releaseMs = d.autoMode ? juce::jlimit (60.0, 400.0, 40000.0 / f) : p[o + 5];
            d.attack = std::exp (-1.0 / (juce::jmax (0.1, attackMs) * 0.001 * rate / kStep));
            d.release = std::exp (-1.0 / (juce::jmax (1.0, releaseMs) * 0.001 * rate / kStep));
            d.levelCoeff = std::exp (-1.0 / (0.005 * rate)); // 5 ms of level
            d.typicalCoeff = std::exp (-1.0 / (3.0 * rate / kStep)); // 3 s of the band's usual level
            if (d.free)
            {
                d.detector[0].lowCut (rate, juce::jmin (p[o + 7], nyq));
                d.detector[1].highCut (rate, juce::jmin (juce::jmax (p[o + 8], p[o + 7]), nyq));
            }
            else
            {
                if (b == 0) d.detector[0].highCut (rate, f);
                else if (b == 3) d.detector[0].lowCut (rate, f);
                else d.detector[0].bandPass (rate, f, juce::jmax (0.3, q[b]));
                d.detector[1].off();
            }
            if (! d.on)
            {
                d.gain = 0;
                d.now.store (0);
            }
            else if (! wasOn)
                d.reset();
            anyDynamic = anyDynamic || d.on;
        }
        for (size_t b = 0; b < 4; ++b)
            setBand (b);
    }
    /** One step of a dynamic band: its level, how far over its threshold, and its gain. */
    void listen (size_t b, const float* l, const float* r, int m, const float* k)
    {
        auto& d = dyn[b];
        if (k != nullptr)
        {
            // DI3: listening to another track's notes. The key is how loud they are now (0–1): with
            // «Auto», any note acts (threshold −40 dB), louder ones more; by hand, its own threshold.
            double most = 0;
            for (int i = 0; i < m; ++i)
                most = juce::jmax (most, (double) k[i]);
            follow (b, 20 * std::log10 (juce::jmax (most, 1e-6)), d.autoMode ? -40.0 : d.threshold);
            return;
        }
        std::copy (l, l + m, d.tl.begin());
        std::copy (r, r + m, d.tr.begin());
        for (auto& f : d.detector)
        {
            f.process (d.tl.data(), 0, m);
            f.process (d.tr.data(), 1, m);
        }
        for (int i = 0; i < m; ++i)
        {
            const double x = juce::jmax (std::abs ((double) d.tl[(size_t) i]), std::abs ((double) d.tr[(size_t) i]));
            d.power = d.levelCoeff * d.power + (1 - d.levelCoeff) * x * x;
        }
        const double level = 10 * std::log10 (juce::jmax (d.power, 1e-12)) + 3; // a sine's peak
        // «Auto»: the threshold is the band's usual level (3 s, only while it sounds) and 3 dB over it.
        // The first 20 ms of sound set it at once (the level settles in them); then it follows slowly.
        if (level > -70)
        {
            d.typical = d.heard < 30 ? level : d.typicalCoeff * d.typical + (1 - d.typicalCoeff) * level;
            ++d.heard;
        }
        follow (b, level, d.autoMode ? d.typical + 3 : d.threshold);
    }
    /** Moves a dynamic band's gain towards what its level over its threshold asks, and sets it. */
    void follow (size_t b, double level, double threshold)
    {
        auto& d = dyn[b];
        // 2:1 over the threshold, with a 6 dB knee, up to the range (a cut, or a boost if positive).
        const double over = level - threshold;
        double amount = 0;
        if (over > 3)
            amount = over * 0.5;
        else if (over > -3)
            amount = std::pow (over + 3, 2) / 24;
        const double target = d.range < 0 ? -juce::jmin (amount, -d.range) : juce::jmin (amount, d.range);
        const double c = std::abs (target) > std::abs (d.gain) ? d.attack : d.release;
        d.gain = c * d.gain + (1 - c) * target;
        d.now.store ((float) d.gain);
        if (level > -70)
        {
            d.statSum.store (d.statSum.load() + d.gain);
            if (std::abs (d.gain) > std::abs (d.statMost.load()))
                d.statMost.store ((float) d.gain);
            ++d.statBlocks;
        }
        setBand (b);
    }

    double rate = 48000;
    bool anyDynamic = false;
    const float* key = nullptr;
    std::array<Biquad, 6> bands;
    std::array<Dynamic, 4> dyn;
    Params<kDyn + 4 * kPer> p { { "lowCut", "lowCutFreq", "lowFreq", "lowGain", "lowMidFreq", "lowMidGain", "lowMidQ", "highMidFreq", "highMidGain", "highMidQ", "highFreq", "highGain", "highCut", "highCutFreq",
                                  "lowDyn", "lowRange", "lowAuto", "lowThreshold", "lowAttack", "lowRelease", "lowFree", "lowTrigLow", "lowTrigHigh",
                                  "lowMidDyn", "lowMidRange", "lowMidAuto", "lowMidThreshold", "lowMidAttack", "lowMidRelease", "lowMidFree", "lowMidTrigLow", "lowMidTrigHigh",
                                  "highMidDyn", "highMidRange", "highMidAuto", "highMidThreshold", "highMidAttack", "highMidRelease", "highMidFree", "highMidTrigLow", "highMidTrigHigh",
                                  "highDyn", "highRange", "highAuto", "highThreshold", "highAttack", "highRelease", "highFree", "highTrigLow", "highTrigHigh" },
                                { 0, 80, 120, 0, 400, 0, 1, 2500, 0, 1, 8000, 0, 0, 16000,
                                  0, -6, 1, -24, 10, 150, 0, 100, 8000,
                                  0, -6, 1, -24, 10, 150, 0, 100, 8000,
                                  0, -6, 1, -24, 10, 150, 0, 100, 8000,
                                  0, -6, 1, -24, 10, 150, 0, 100, 8000 } };
};

// --- Compressor: feed-forward, stereo-linked, soft knee ------------------------------------------
//
// DI2 (ESTUDIO_DINAMICAS.md, 4.3): a peak or RMS detector, a cap on the reduction (range), a hold
// before it lets go, and a parallel mix. DI3 (4.2): its detector can listen to a key the engine
// gives it (the notes of another track) instead of its own input.

class Compressor final : public OwnEffect
{
public:
    void prepare (double r, int) override
    {
        rate = r;
        p.dirty.store (true);
    }
    bool setParam (const juce::String& id, double v) override { return p.set (id, v); }
    float reduction() const override { return lastReduction.load(); }
    void setKey (const float* k) override { key = k; }
    std::vector<std::pair<float, float>> takeBandStats() override
    {
        const double blocks = juce::jmax (1.0, (double) statBlocks.exchange (0));
        return { { (float) (statSum.exchange (0) / blocks), statMost.exchange (0) } };
    }
    void process (float* l, float* r, int n, bool bypass) override
    {
        const float* k = key;
        key = nullptr;
        if (bypass)
        {
            env = 0;
            lastReduction.store (0);
            return;
        }
        if (p.dirty.exchange (false))
        {
            threshold = p[0];
            ratio = juce::jmax (1.0, p[1]);
            attack = std::exp (-1.0 / (juce::jmax (0.05, p[2]) * 0.001 * rate));
            release = std::exp (-1.0 / (juce::jmax (1.0, p[3]) * 0.001 * rate));
            knee = juce::jmax (0.0, p[4]);
            makeup = p[5];
            mix = juce::jlimit (0.0, 1.0, p[6] / 100);
            range = juce::jmax (0.0, p[7]);
            holdSamples = (int) std::lround (juce::jmax (0.0, p[8]) * 0.001 * rate);
            rms = p[9] >= 0.5;
            rmsCoeff = std::exp (-1.0 / (0.01 * rate)); // 10 ms
        }
        double most = 0;
        bool sounding = false;
        for (int i = 0; i < n; ++i)
        {
            // What it listens to: the key (another track's notes), or its own input.
            const double x = k != nullptr ? (double) k[i] : juce::jmax (std::abs ((double) l[i]), std::abs ((double) r[i]));
            double in;
            if (rms && k == nullptr)
            {
                power = rmsCoeff * power + (1 - rmsCoeff) * x * x;
                in = 10 * std::log10 (juce::jmax (power, 1e-18)) + 3; // a sine's peak
            }
            else
                in = 20 * std::log10 (juce::jmax (x, 1e-9));
            sounding = sounding || in > -70;
            double out = in;
            const double over = in - threshold;
            if (knee > 0 && 2 * std::abs (over) <= knee)
                out = in + (1 / ratio - 1) * std::pow (over + knee / 2, 2) / (2 * knee);
            else if (over > 0)
                out = threshold + over / ratio;
            const double gr = juce::jmax (out - in, -range); // 0 or below, never past the range
            if (gr < env)
            {
                env = attack * env + (1 - attack) * gr;
                held = holdSamples;
            }
            else if (held > 0)
                --held; // the hold: it keeps what it reached before letting go
            else
                env = release * env + (1 - release) * gr;
            most = juce::jmin (most, env);
            const double wet = std::pow (10.0, (env + makeup) / 20);
            const auto g = (float) (1 - mix + mix * wet);
            l[i] *= g;
            r[i] *= g;
        }
        lastReduction.store ((float) -most);
        if (sounding)
        {
            statSum.store (statSum.load() - most);
            if (-most > statMost.load())
                statMost.store ((float) -most);
            ++statBlocks;
        }
    }

private:
    double rate = 48000, threshold = -18, ratio = 3, attack = 0, release = 0, knee = 6, makeup = 0, env = 0;
    double mix = 1, range = 48, power = 0, rmsCoeff = 0.99;
    int holdSamples = 0, held = 0;
    bool rms = false;
    const float* key = nullptr;
    std::atomic<float> lastReduction { 0 };
    std::atomic<double> statSum { 0 };
    std::atomic<float> statMost { 0 };
    std::atomic<long long> statBlocks { 0 };
    Params<10> p { { "threshold", "ratio", "attack", "release", "knee", "makeup", "mix", "range", "hold", "detector" }, { -18, 3, 10, 120, 6, 0, 100, 48, 0, 0 } };
};

// --- Limiter: true-peak ceiling (MA1, ESTUDIO_EFECTOS_MASTER.md, 4.1) ---------------------------
//
// What it must keep under the ceiling is what the master's meter reads: the true peak, the samples
// between samples at 4x (TruePeak.h). Each sample's need (ceiling / its true peak, both channels) is
// known six samples late; the lowest need over the next 5 ms is held (with the release letting it
// rise), and that is averaged over 5 ms. Every gain that reaches a peak then comes from windows that
// all contain it, so the peak is never over: no clip is needed (a clip would make new peaks between
// samples). The sound is delayed by the look-ahead plus those six samples; the engine compensates it.

/** Sliding minimum over the last `size` values (a monotonic queue in a ring). */
class SlidingMin
{
public:
    void reset (int n)
    {
        size = n;
        values.assign ((size_t) n + 1, 1.0);
        index.assign ((size_t) n + 1, 0);
        head = tail = 0;
        count = 0;
    }
    double push (double v)
    {
        const int cap = (int) values.size();
        while (tail != head && values[(size_t) ((tail - 1 + cap) % cap)] >= v)
            tail = (tail - 1 + cap) % cap;
        values[(size_t) tail] = v;
        index[(size_t) tail] = count;
        tail = (tail + 1) % cap;
        while (index[(size_t) head] <= count - size)
            head = (head + 1) % cap;
        ++count;
        return values[(size_t) head];
    }

private:
    std::vector<double> values;
    std::vector<long long> index;
    int size = 1, head = 0, tail = 0;
    long long count = 0;
};

class Limiter final : public OwnEffect
{
public:
    static constexpr int kDetect = 6; // the true peak of a sample is known six samples later

    void prepare (double r, int) override
    {
        rate = r;
        look = juce::jmax (8, (int) std::lround (0.005 * rate));
        delayLength = look + kDetect - 1;
        for (auto& d : delay)
            d.assign ((size_t) delayLength, 0.0f);
        for (auto& h : history)
            h.fill (0.0f);
        historyPos = 0;
        pos = 0;
        lastSegment = 0;
        minimum.reset (look);
        box.assign ((size_t) look, 1.0);
        boxPos = 0;
        boxSum = look;
        released = 1;
        p.dirty.store (true);
    }
    int latency() const override { return delayLength; }
    float reduction() const override { return lastReduction.load(); }
    bool setParam (const juce::String& id, double v) override { return p.set (id, v); }
    void process (float* l, float* r, int n, bool bypass) override
    {
        if (p.dirty.exchange (false))
        {
            gain = std::pow (10.0, p[0] / 20);
            ceiling = std::pow (10.0, p[1] / 20);
            releaseCoeff = std::exp (-1.0 / (juce::jmax (1.0, p[2]) * 0.001 * rate));
        }
        const auto& tp = truePeakTaps();
        double least = 1;
        for (int i = 0; i < n; ++i)
        {
            const double g = bypass ? 1.0 : gain;
            const float xl = (float) (l[i] * g), xr = (float) (r[i] * g);
            // The true peak of the segment that starts six samples back (phase 0 is that sample).
            history[0][(size_t) historyPos] = xl;
            history[1][(size_t) historyPos] = xr;
            historyPos = (historyPos + 1) % 12;
            double segment = 0;
            for (int c = 0; c < 2; ++c)
                for (int phase = 0; phase < 4; ++phase)
                {
                    double acc = 0;
                    for (int k = 0; k < 12; ++k)
                        acc += history[(size_t) c][(size_t) ((historyPos + k) % 12)] * tp[(size_t) phase][(size_t) k];
                    segment = juce::jmax (segment, std::abs (acc));
                }
            // A sample is touched by the segments on both sides of it.
            const double peak = juce::jmax (segment, lastSegment);
            lastSegment = segment;
            const double need = peak > ceiling ? ceiling / peak : 1.0;
            // Hold the lowest need of the window; let it rise by the release, never above that.
            const double held = minimum.push (need);
            released = held < released ? held : held + (released - held) * releaseCoeff;
            boxSum += released - box[(size_t) boxPos];
            box[(size_t) boxPos] = released;
            boxPos = (boxPos + 1) % look;
            const double env = juce::jmin (1.0, boxSum / look);
            least = juce::jmin (least, env);

            const float dl = delay[0][(size_t) pos], dr = delay[1][(size_t) pos];
            delay[0][(size_t) pos] = xl;
            delay[1][(size_t) pos] = xr;
            pos = (pos + 1) % delayLength;
            if (bypass)
            {
                // Off: only the delay, so the track stays in time.
                l[i] = dl;
                r[i] = dr;
                continue;
            }
            l[i] = (float) (dl * env);
            r[i] = (float) (dr * env);
        }
        // The running sum drifts by rounding over hours: recompute it once per block.
        boxSum = 0;
        for (auto v : box)
            boxSum += v;
        lastReduction.store ((float) (-20 * std::log10 (juce::jmax (least, 1e-6))));
    }

private:
    double rate = 48000, gain = 1, ceiling = 0.891, releaseCoeff = 0, lastSegment = 0, released = 1, boxSum = 0;
    int look = 240, delayLength = 245, pos = 0, historyPos = 0, boxPos = 0;
    std::array<std::vector<float>, 2> delay;
    std::array<std::array<float, 12>, 2> history {};
    SlidingMin minimum;
    std::vector<double> box;
    std::atomic<float> lastReduction { 0 };
    Params<3> p { { "gain", "ceiling", "release" }, { 0, -1, 50 } };
};

// --- Reverb (F2.2 part D): the GS reverb of the built-in sounds, as an effect ------------------

/**
 * The sound in goes to the GS reverb as its mono send did: (L + R) / 2, with the level that makes
 * a send at 100 % as wet as a built-in sound's CC91 at 127 (measured 03/11/2026, 10^(5.1/20)).
 * At its defaults (mix 100 %, time 50, tone 100, no pre-delay) it is that reverb exactly.
 */
class ReverbFx final : public OwnEffect
{
public:
    static constexpr double kSendMatch = 1.8;

    void prepare (double r, int block) override
    {
        rate = r;
        reverb = std::make_unique<gs::Reverb> (rate);
        const auto n = (size_t) juce::jmax (block, 64);
        mono.assign (n, 0.0f);
        wetL.assign (n, 0.0f);
        wetR.assign (n, 0.0f);
        p.dirty.store (true);
    }
    bool setParam (const juce::String& id, double v) override { return p.set (id, v); }
    void process (float* l, float* r, int n, bool bypass) override
    {
        if (reverb == nullptr)
            return;
        if (p.dirty.exchange (false))
        {
            mix = juce::jlimit (0.0, 1.0, p[0] / 100.0);
            const int time = juce::jlimit (0, 127, (int) std::lround (p[1] * 1.28));
            const int preLowpass = juce::jlimit (0, 7, (int) std::lround ((100.0 - p[2]) / 100.0 * 7.0));
            reverb->configure (64, preLowpass, time, p[3] * 0.001 * rate);
        }
        const int chunk = (int) mono.size();
        for (int done = 0; done < n; done += chunk)
        {
            const int m = juce::jmin (chunk, n - done);
            float* L = l + done;
            float* R = r + done;
            for (int i = 0; i < m; ++i)
                mono[(size_t) i] = (float) ((L[i] + R[i]) * 0.5 * kSendMatch);
            std::fill (wetL.begin(), wetL.begin() + m, 0.0f);
            std::fill (wetR.begin(), wetR.begin() + m, 0.0f);
            // Bypassed it keeps running (its tail is ready when it comes back) but is not heard.
            reverb->process (mono.data(), wetL.data(), wetR.data(), 0, m);
            if (bypass)
                continue;
            const auto dry = (float) (1.0 - mix), wet = (float) mix;
            for (int i = 0; i < m; ++i)
            {
                L[i] = L[i] * dry + wetL[(size_t) i] * wet;
                R[i] = R[i] * dry + wetR[(size_t) i] * wet;
            }
        }
    }

private:
    Params<4> p { { "mix", "time", "tone", "preDelay" }, { 100.0, 50.0, 100.0, 0.0 } };
    double rate = 48000, mix = 1;
    std::unique_ptr<gs::Reverb> reverb;
    std::vector<float> mono, wetL, wetR;
};

// --- Delay (04/11/2026) -----------------------------------------------------------------------

/** Quarter notes of each note value, in the order of the song's `note` parameter (core NOTE_VALUES). */
constexpr double kNoteBeats[] = { 0.125, 1.0 / 6, 0.25, 0.375, 1.0 / 3, 0.5, 0.75, 2.0 / 3, 1.0, 1.5, 2.0, 3.0, 4.0 };

/**
 * A stereo delay. Its time is a note value at the song's tempo (sync) or milliseconds; the repeats
 * go through a low and a high cut (they darken, as on tape) and, in ping-pong, from side to side.
 * The time glides when it changes (a tempo change, a new value), without clicks.
 */
class Delay final : public OwnEffect
{
public:
    static constexpr double kMaxSeconds = 4.0;

    void prepare (double r, int) override
    {
        rate = r;
        size = (int) std::ceil (kMaxSeconds * rate) + 4;
        for (auto& b : line)
            b.assign ((size_t) size, 0.0f);
        write = 0;
        current = -1;
        lpL = lpR = hpL = hpR = hpInL = hpInR = 0;
        p.dirty.store (true);
    }
    bool setParam (const juce::String& id, double v) override { return p.set (id, v); }
    void setTempo (double b) override { bpm.store (b > 0 ? b : 120.0); }
    void process (float* l, float* r, int n, bool bypass) override
    {
        if (size == 0)
            return;
        if (p.dirty.exchange (false))
        {
            feedback = juce::jlimit (0.0, 0.95, p[3] / 100.0);
            mix = juce::jlimit (0.0, 1.0, p[4] / 100.0);
            // One-pole filters in the feedback loop.
            hpCoeff = std::exp (-2.0 * kPi * juce::jlimit (20.0, 2000.0, p[5]) / rate);
            lpCoeff = std::exp (-2.0 * kPi * juce::jlimit (1000.0, 20000.0, p[6]) / rate);
            pingPong = p[7] >= 0.5;
        }
        const bool sync = p[0] >= 0.5;
        const int noteIndex = juce::jlimit (0, (int) std::size (kNoteBeats) - 1, (int) std::lround (p[1]));
        const double seconds = sync ? kNoteBeats[noteIndex] * 60.0 / bpm.load() : juce::jlimit (1.0, 2000.0, p[2]) / 1000.0;
        const double target = juce::jlimit (1.0, (double) size - 3, seconds * rate);
        if (current < 0)
            current = target;
        // About 50 ms to glide to a new time.
        const double glide = 1.0 - std::exp (-1.0 / (0.05 * rate));
        for (int i = 0; i < n; ++i)
        {
            current += (target - current) * glide;
            const double readPos = write - current;
            const double rp = readPos < 0 ? readPos + size : readPos;
            const int i0 = (int) rp;
            const double frac = rp - i0;
            const int i1 = (i0 + 1) % size;
            const double dl = line[0][(size_t) i0] + (line[0][(size_t) i1] - line[0][(size_t) i0]) * frac;
            const double dr = line[1][(size_t) i0] + (line[1][(size_t) i1] - line[1][(size_t) i0]) * frac;
            // The repeats, darkened: high-pass, then low-pass.
            const double fl = filter (dl, hpInL, hpL, lpL);
            const double fr = filter (dr, hpInR, hpR, lpR);
            const double inL = l[i], inR = r[i];
            if (pingPong)
            {
                // The sound starts on the left; each repeat crosses to the other side.
                line[0][(size_t) write] = (float) ((inL + inR) * 0.5 + fr * feedback);
                line[1][(size_t) write] = (float) (fl * feedback);
            }
            else
            {
                line[0][(size_t) write] = (float) (inL + fl * feedback);
                line[1][(size_t) write] = (float) (inR + fr * feedback);
            }
            write = (write + 1) % size;
            if (bypass)
                continue;
            // Every repeat goes through the cuts, the first one too.
            l[i] = (float) (inL * (1.0 - mix) + fl * mix);
            r[i] = (float) (inR * (1.0 - mix) + fr * mix);
        }
    }

private:
    double filter (double x, double& hpIn, double& hp, double& lp) const
    {
        // High-pass (one pole): what changes; low-pass (one pole): smooths the top.
        hp = hpCoeff * (hp + x - hpIn);
        hpIn = x;
        lp = hp + (lp - hp) * lpCoeff;
        return lp;
    }

    Params<8> p { { "sync", "note", "time", "feedback", "mix", "lowCut", "highCut", "pingPong" }, { 1.0, 8.0, 375.0, 35.0, 100.0, 150.0, 6000.0, 0.0 } };
    std::atomic<double> bpm { 120.0 };
    double rate = 48000, feedback = 0.35, mix = 1, hpCoeff = 0, lpCoeff = 0, current = -1;
    bool pingPong = false;
    std::array<std::vector<float>, 2> line;
    int size = 0, write = 0;
    double lpL = 0, lpR = 0, hpL = 0, hpR = 0, hpInL = 0, hpInR = 0;
};
} // namespace

// --- Mastering effects (ESTUDIO_EFECTOS_MASTER.md, 4.2 to 4.4) -----------------------------------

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

// MA2: the multiband compressor. Each band: a feed-forward compressor, stereo-linked peak detector,
// 6 dB soft knee, its own gain; solo and bypass per band; an output gain.
class Multiband final : public OwnEffect
{
public:
    void prepare (double r, int block) override
    {
        rate = r;
        piece = juce::jmax (32, block);
        splitter.prepare (piece);
        for (auto& e : env)
            e = 0;
        p.dirty.store (true);
    }
    bool setParam (const juce::String& id, double v) override { return p.set (id, v); }
    float reduction() const override
    {
        float most = 0;
        for (auto& b : reductions)
            most = juce::jmax (most, b.load());
        return most;
    }
    float bandReduction (int band) const override { return juce::isPositiveAndBelow (band, 4) ? reductions[(size_t) band].load() : 0.0f; }
    std::vector<std::pair<float, float>> takeBandStats() override
    {
        // The audio thread adds a block at a time; reading and starting again is near enough.
        std::vector<std::pair<float, float>> out;
        const int count = bandsNow.load();
        const double blocks = juce::jmax (1.0, (double) statBlocks.exchange (0));
        for (int b = 0; b < count; ++b)
            out.push_back ({ (float) (statSum[(size_t) b].exchange (0) / blocks), statMax[(size_t) b].exchange (0) });
        return out;
    }
    void process (float* l, float* r, int n, bool bypass) override
    {
        if (bypass)
        {
            for (auto& b : reductions)
                b.store (0);
            return;
        }
        if (p.dirty.exchange (false))
            update();
        inPieces (l, r, n, piece, [this] (float* pl, float* pr, int m) { run (pl, pr, m); });
    }

private:
    // Names: band4, cross1..3, then per band threshold, ratio, attack, release, gain, solo, off, then output.
    static constexpr int kPer = 7;
    struct Band
    {
        double threshold = -12, ratio = 1.5, attack = 0, release = 0, gain = 1;
        bool solo = false, off = false;
    };
    void update()
    {
        const int count = p[0] >= 0.5 ? 4 : 3;
        splitter.set (rate, count, p[1], p[2], p[3]);
        anySolo = false;
        for (int b = 0; b < 4; ++b)
        {
            const size_t o = 4 + (size_t) b * kPer;
            auto& x = band[(size_t) b];
            x.threshold = p[o];
            x.ratio = juce::jmax (1.0, p[o + 1]);
            x.attack = std::exp (-1.0 / (juce::jmax (0.05, p[o + 2]) * 0.001 * rate));
            x.release = std::exp (-1.0 / (juce::jmax (1.0, p[o + 3]) * 0.001 * rate));
            x.gain = std::pow (10.0, p[o + 4] / 20);
            x.solo = p[o + 5] >= 0.5 && b < count;
            x.off = p[o + 6] >= 0.5;
            anySolo = anySolo || x.solo;
        }
        output = std::pow (10.0, p[4 + 4 * kPer] / 20);
    }
    void run (float* l, float* r, int n)
    {
        // Only blocks with sound count for the statistics (silence between songs reduces nothing).
        float loudest = 0;
        for (int i = 0; i < n; ++i)
            loudest = juce::jmax (loudest, std::abs (l[i]), std::abs (r[i]));
        sounding = loudest > 1e-3f;
        splitter.split (l, 0, n);
        splitter.split (r, 1, n);
        std::fill (l, l + n, 0.0f);
        std::fill (r, r + n, 0.0f);
        const int count = splitter.count();
        for (int b = 0; b < 4; ++b)
        {
            if (b >= count)
            {
                reductions[(size_t) b].store (0);
                continue;
            }
            auto& x = band[(size_t) b];
            const float* bl = splitter.band (b, 0);
            const float* br = splitter.band (b, 1);
            const bool heard = ! anySolo || x.solo;
            double most = 0;
            for (int i = 0; i < n; ++i)
            {
                double g = 1;
                if (! x.off)
                {
                    const double peak = juce::jmax (std::abs ((double) bl[i]), std::abs ((double) br[i]));
                    const double in = 20 * std::log10 (juce::jmax (peak, 1e-9));
                    const double over = in - x.threshold;
                    double out = in;
                    if (2 * std::abs (over) <= kKnee)
                        out = in + (1 / x.ratio - 1) * std::pow (over + kKnee / 2, 2) / (2 * kKnee);
                    else if (over > 0)
                        out = x.threshold + over / x.ratio;
                    const double gr = out - in;
                    auto& e = env[(size_t) b];
                    const double c = gr < e ? x.attack : x.release;
                    e = c * e + (1 - c) * gr;
                    most = juce::jmin (most, e);
                    g = std::pow (10.0, e / 20) * x.gain;
                }
                if (heard)
                {
                    l[i] += (float) (bl[i] * g * output);
                    r[i] += (float) (br[i] * g * output);
                }
            }
            reductions[(size_t) b].store ((float) -most);
            if (sounding)
            {
                statSum[(size_t) b].store (statSum[(size_t) b].load() - most);
                if (-most > statMax[(size_t) b].load())
                    statMax[(size_t) b].store ((float) -most);
            }
        }
        bandsNow.store (count);
        if (sounding)
            ++statBlocks;
    }

    std::array<std::atomic<double>, 4> statSum {};
    std::array<std::atomic<float>, 4> statMax {};
    std::atomic<long long> statBlocks { 0 };
    std::atomic<int> bandsNow { 3 };
    bool sounding = false;

    static constexpr double kKnee = 6;
    double rate = 48000, output = 1;
    int piece = 512;
    bool anySolo = false;
    BandSplitter splitter;
    std::array<Band, 4> band;
    std::array<double, 4> env {};
    std::array<std::atomic<float>, 4> reductions {};
    Params<4 + 4 * kPer + 1> p { { "band4", "cross1", "cross2", "cross3",
                                   "threshold1", "ratio1", "attack1", "release1", "gain1", "solo1", "off1",
                                   "threshold2", "ratio2", "attack2", "release2", "gain2", "solo2", "off2",
                                   "threshold3", "ratio3", "attack3", "release3", "gain3", "solo3", "off3",
                                   "threshold4", "ratio4", "attack4", "release4", "gain4", "solo4", "off4", "output" },
                                 { 0, 200, 3000, 9000,
                                   -12, 1.5, 30, 250, 0, 0, 0,
                                   -12, 1.5, 15, 150, 0, 0, 0,
                                   -12, 1.5, 5, 100, 0, 0, 0,
                                   -12, 1.5, 5, 100, 0, 0, 0, 0 } };
};

// MA3: stereo width. Mid and side in three bands (0 % mono, 100 % as it comes, 200 % twice the
// side); with «Mono below», what is under that frequency goes to the centre.
class Width final : public OwnEffect
{
public:
    void prepare (double r, int block) override
    {
        rate = r;
        piece = juce::jmax (32, block);
        splitter.prepare (piece);
        for (auto& v : low)
            v.assign ((size_t) piece, 0.0f);
        for (auto& v : high)
            v.assign ((size_t) piece, 0.0f);
        p.dirty.store (true);
    }
    bool setParam (const juce::String& id, double v) override { return p.set (id, v); }
    void process (float* l, float* r, int n, bool bypass) override
    {
        if (bypass)
            return;
        if (p.dirty.exchange (false))
        {
            splitter.set (rate, 3, p[0], p[1], p[1] * 2);
            for (int b = 0; b < 3; ++b)
                width[(size_t) b] = juce::jlimit (0.0, 2.0, p[2 + (size_t) b] / 100);
            mono = p[5] >= 0.5;
            monoCross.set (rate, p[6]);
        }
        inPieces (l, r, n, piece, [this] (float* pl, float* pr, int m) { run (pl, pr, m); });
    }

private:
    void run (float* l, float* r, int n)
    {
        splitter.split (l, 0, n);
        splitter.split (r, 1, n);
        for (int i = 0; i < n; ++i)
        {
            double ol = 0, orr = 0;
            for (int b = 0; b < 3; ++b)
            {
                const double bl = splitter.band (b, 0)[i], br = splitter.band (b, 1)[i];
                const double mid = (bl + br) * 0.5, side = (bl - br) * 0.5 * width[(size_t) b];
                ol += mid + side;
                orr += mid - side;
            }
            l[i] = (float) ol;
            r[i] = (float) orr;
        }
        if (! mono)
            return;
        // The lows to the centre: split again, keep only the mid of the part below.
        monoCross.split (l, low[0].data(), high[0].data(), 0, n);
        monoCross.split (r, low[1].data(), high[1].data(), 1, n);
        for (int i = 0; i < n; ++i)
        {
            const float m = (low[0][(size_t) i] + low[1][(size_t) i]) * 0.5f;
            l[i] = m + high[0][(size_t) i];
            r[i] = m + high[1][(size_t) i];
        }
    }

    double rate = 48000;
    int piece = 512;
    bool mono = false;
    std::array<double, 3> width { 1, 1, 1 };
    BandSplitter splitter;
    Crossover monoCross;
    std::array<std::vector<float>, 2> low, high;
    Params<7> p { { "cross1", "cross2", "widthLow", "widthMid", "widthHigh", "monoBelow", "monoFreq" }, { 200, 4000, 100, 100, 100, 0, 120 } };
};

// MA4: saturation. Tape: tanh, symmetric. Tube: a harder positive half (even harmonics), with the DC
// it makes taken out. Oversampled 4x (2x let a seventh harmonic fold back at -41 dB) so no false
// highs fold down; tone tilts around 800 Hz after
// it; mix against the dry sound in time; «Auto gain» keeps the level of what came in.
class Saturation final : public OwnEffect
{
public:
    void prepare (double r, int block) override
    {
        rate = r;
        piece = juce::jmax (32, block);
        oversampling = std::make_unique<juce::dsp::Oversampling<float>> (2, 2, juce::dsp::Oversampling<float>::filterHalfBandFIREquiripple, true, true);
        oversampling->initProcessing ((size_t) piece);
        lag = (int) std::lround (oversampling->getLatencyInSamples());
        for (auto& d : dry)
            d.assign ((size_t) juce::jmax (1, lag), 0.0f);
        for (auto& v : input)
            v.assign ((size_t) piece, 0.0f);
        dryPos = 0;
        dc = { 0, 0 };
        dcIn = { 0, 0 };
        levelIn = levelOut = 1e-6;
        p.dirty.store (true);
    }
    int latency() const override { return lag; }
    bool setParam (const juce::String& id, double v) override { return p.set (id, v); }
    void process (float* l, float* r, int n, bool bypass) override
    {
        if (p.dirty.exchange (false))
        {
            tube = p[0] >= 0.5;
            drive = std::pow (10.0, p[1] / 20);
            const double tilt = juce::jlimit (-100.0, 100.0, p[2]) / 100 * 6;
            tone[0].shelf (rate, 800, -tilt, false);
            tone[1].shelf (rate, 800, tilt, true);
            mix = juce::jlimit (0.0, 1.0, p[3] / 100);
            output = std::pow (10.0, p[4] / 20);
            autoGain = p[5] >= 0.5;
            levelCoeff = std::exp (-1.0 / (0.3 * rate));
            dcCoeff = std::exp (-2 * kPi * 10 / (2 * rate));
        }
        inPieces (l, r, n, piece, [this, bypass] (float* pl, float* pr, int m) { run (pl, pr, m, bypass); });
    }

private:
    double shape (double x) const
    {
        const double t = drive * x;
        if (! tube)
            return std::tanh (t);
        return t >= 0 ? std::tanh (1.25 * t) / 1.25 : std::tanh (0.8 * t) / 0.8;
    }
    void run (float* l, float* r, int n, bool bypass)
    {
        // Keep what came in: the dry sound, delayed as much as the oversampling delays the wet one.
        for (int c = 0; c < 2; ++c)
            std::copy (c == 0 ? l : r, (c == 0 ? l : r) + n, input[(size_t) c].begin());
        if (! bypass)
        {
            float* io[2] = { l, r };
            juce::dsp::AudioBlock<float> block (io, 2, (size_t) n);
            auto up = oversampling->processSamplesUp (block);
            for (size_t c = 0; c < 2; ++c)
            {
                auto* x = up.getChannelPointer (c);
                for (size_t i = 0; i < up.getNumSamples(); ++i)
                {
                    double y = shape (x[i]);
                    if (tube)
                    {
                        // Out with the DC the asymmetric half leaves (a 10 Hz high-pass).
                        const double hp = y - dcIn[c] + dcCoeff * dc[c];
                        dcIn[c] = y;
                        dc[c] = hp;
                        y = hp;
                    }
                    x[i] = (float) y;
                }
            }
            oversampling->processSamplesDown (block);
            for (int c = 0; c < 2; ++c)
                for (auto& t : tone)
                    t.process (c == 0 ? l : r, c, n);
        }
        for (int i = 0; i < n; ++i)
        {
            float dl = input[0][(size_t) i], dr = input[1][(size_t) i];
            if (lag > 0)
            {
                std::swap (dl, dry[0][(size_t) dryPos]);
                std::swap (dr, dry[1][(size_t) dryPos]);
                dryPos = (dryPos + 1) % lag;
            }
            if (bypass)
            {
                // Off: only the delay, so the track stays in time.
                l[i] = dl;
                r[i] = dr;
                continue;
            }
            const double wl = l[i], wr = r[i];
            double g = 1;
            if (autoGain)
            {
                levelIn = levelCoeff * levelIn + (1 - levelCoeff) * ((double) dl * dl + (double) dr * dr);
                levelOut = levelCoeff * levelOut + (1 - levelCoeff) * (wl * wl + wr * wr);
                g = juce::jlimit (0.06, 4.0, std::sqrt ((levelIn + 1e-12) / (levelOut + 1e-12)));
            }
            l[i] = (float) ((dl * (1 - mix) + wl * g * mix) * output);
            r[i] = (float) ((dr * (1 - mix) + wr * g * mix) * output);
        }
    }

    double rate = 48000, drive = 2, mix = 1, output = 1, levelCoeff = 0.99, dcCoeff = 0.999, levelIn = 1e-6, levelOut = 1e-6;
    bool tube = false, autoGain = true;
    int piece = 512, lag = 0, dryPos = 0;
    std::unique_ptr<juce::dsp::Oversampling<float>> oversampling;
    std::array<Biquad, 2> tone;
    std::array<std::vector<float>, 2> dry, input;
    std::array<double, 2> dc {}, dcIn {};
    Params<6> p { { "character", "drive", "tone", "mix", "output", "autoGain" }, { 0, 6, 0, 100, 0, 1 } };
};

std::unique_ptr<OwnEffect> makeOwnEffect (const juce::String& kind)
{
    if (kind == "eq")
        return std::make_unique<Eq>();
    if (kind == "compressor")
        return std::make_unique<Compressor>();
    if (kind == "limiter")
        return std::make_unique<Limiter>();
    if (kind == "reverb")
        return std::make_unique<ReverbFx>();
    if (kind == "delay")
        return std::make_unique<Delay>();
    if (kind == "multiband")
        return std::make_unique<Multiband>();
    if (kind == "width")
        return std::make_unique<Width>();
    if (kind == "saturation")
        return std::make_unique<Saturation>();
    return nullptr;
}

int Insert::latency() const
{
    if (own != nullptr)
        return own->latency();
    if (plugin != nullptr)
        return plugin->getLatencySamples();
    return 0;
}

void DelayLine::setSize (int samples)
{
    if (samples + 1 <= length)
        return;
    length = samples + 1;
    for (auto& b : buffers)
        b.assign ((size_t) length, 0.0f);
    write = 0;
}

void DelayLine::process (float* const* channels, int numChannels, int n, int delay)
{
    if (delay <= 0 || length == 0)
        return;
    delay = juce::jmin (delay, length - 1);
    int w = write;
    for (int i = 0; i < n; ++i)
    {
        int rd = w - delay;
        if (rd < 0)
            rd += length;
        for (int c = 0; c < numChannels && c < 3; ++c)
        {
            auto& b = buffers[(size_t) c];
            const float in = channels[c][i];
            channels[c][i] = b[(size_t) rd];
            b[(size_t) w] = in;
        }
        if (++w >= length)
            w = 0;
    }
    write = w;
}

} // namespace fh
