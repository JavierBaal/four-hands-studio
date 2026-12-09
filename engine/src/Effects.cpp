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
    void bell (double rate, double f, double gainDb, double q)
    {
        if (std::abs (gainDb) < 0.01)
            return off();
        const double A = std::pow (10.0, gainDb / 40), w = 2 * kPi * f / rate, c = std::cos (w), a = std::sin (w) / (2 * q);
        set (1 + a * A, -2 * c, 1 - a * A, 1 + a / A, -2 * c, 1 - a / A);
        active = true;
    }
    void shelf (double rate, double f, double gainDb, bool high)
    {
        if (std::abs (gainDb) < 0.01)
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
        p.dirty.store (true);
    }
    bool setParam (const juce::String& id, double v) override { return p.set (id, v); }
    void process (float* l, float* r, int n, bool bypass) override
    {
        if (bypass)
            return;
        if (p.dirty.exchange (false))
            update();
        for (auto& b : bands)
        {
            b.process (l, 0, n);
            b.process (r, 1, n);
        }
    }

private:
    void update()
    {
        const double nyq = rate * 0.49;
        if (p[0] >= 0.5) bands[0].lowCut (rate, juce::jmin (p[1], nyq)); else bands[0].off();
        bands[1].shelf (rate, juce::jmin (p[2], nyq), p[3], false);
        bands[2].bell (rate, juce::jmin (p[4], nyq), p[5], p[6]);
        bands[3].bell (rate, juce::jmin (p[7], nyq), p[8], p[9]);
        bands[4].shelf (rate, juce::jmin (p[10], nyq), p[11], true);
        if (p[12] >= 0.5) bands[5].highCut (rate, juce::jmin (p[13], nyq)); else bands[5].off();
    }
    double rate = 48000;
    std::array<Biquad, 6> bands;
    Params<14> p { { "lowCut", "lowCutFreq", "lowFreq", "lowGain", "lowMidFreq", "lowMidGain", "lowMidQ", "highMidFreq", "highMidGain", "highMidQ", "highFreq", "highGain", "highCut", "highCutFreq" },
                   { 0, 80, 120, 0, 400, 0, 1, 2500, 0, 1, 8000, 0, 0, 16000 } };
};

// --- Compressor: feed-forward, stereo-linked peak detector, soft knee -----------------------------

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
    void process (float* l, float* r, int n, bool bypass) override
    {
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
        }
        double most = 0;
        for (int i = 0; i < n; ++i)
        {
            const double x = juce::jmax (std::abs ((double) l[i]), std::abs ((double) r[i]));
            const double in = 20 * std::log10 (juce::jmax (x, 1e-9));
            double out = in;
            const double over = in - threshold;
            if (knee > 0 && 2 * std::abs (over) <= knee)
                out = in + (1 / ratio - 1) * std::pow (over + knee / 2, 2) / (2 * knee);
            else if (over > 0)
                out = threshold + over / ratio;
            const double gr = out - in; // 0 or below
            const double c = gr < env ? attack : release;
            env = c * env + (1 - c) * gr;
            most = juce::jmin (most, env);
            const auto g = (float) std::pow (10.0, (env + makeup) / 20);
            l[i] *= g;
            r[i] *= g;
        }
        lastReduction.store ((float) -most);
    }

private:
    double rate = 48000, threshold = -18, ratio = 3, attack = 0, release = 0, knee = 6, makeup = 0, env = 0;
    std::atomic<float> lastReduction { 0 };
    Params<6> p { { "threshold", "ratio", "attack", "release", "knee", "makeup" }, { -18, 3, 10, 120, 6, 0 } };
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
