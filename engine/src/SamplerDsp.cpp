// Four Hands Engine: the sampler, its sound. See SamplerDsp.h.
#include "SamplerDsp.h"

#include <algorithm>
#include <array>
#include <cmath>

namespace fh::sampler
{
namespace
{
constexpr double kPi = 3.14159265358979323846;

double bessel0 (double x)
{
    double sum = 1, term = 1;
    for (int k = 1; k < 40; ++k)
        sum += term *= (x / (2 * k)) * (x / (2 * k));
    return sum;
}
double kaiser (double x, double beta) { return std::abs (x) >= 1 ? 0 : bessel0 (beta * std::sqrt (1 - x * x)) / bessel0 (beta); }
double sinc (double x) { return std::abs (x) < 1e-9 ? 1 : std::sin (kPi * x) / (kPi * x); }

/** Half of a windowed sinc. At a whole place and the sound's own speed it is the sample itself, untouched. */
struct Kernel
{
    static constexpr int kHalf = 8, kPoints = 512;
    std::array<float, (size_t) (kHalf * kPoints + 2)> value {};
    Kernel()
    {
        for (int i = 0; i <= kHalf * kPoints; ++i)
        {
            const double x = (double) i / kPoints;
            value[(size_t) i] = (float) (sinc (x) * kaiser (x / kHalf, 8.0));
        }
    }
    float operator() (double x) const
    {
        const double p = std::abs (x) * kPoints;
        const int i = (int) p;
        if (i >= kHalf * kPoints)
            return 0;
        const float t = (float) (p - i);
        return value[(size_t) i] + t * (value[(size_t) i + 1] - value[(size_t) i]);
    }
};
const Kernel& kernel()
{
    static const Kernel k;
    return k;
}

/** Every other sample, once what does not fit at half the rate is gone. A sample keeps its place: i becomes i / 2. */
std::vector<float> half (const std::vector<float>& x)
{
    constexpr int kReach = 47;
    static const auto taps = [] {
        std::array<double, (size_t) kReach + 1> h {};
        double sum = 0;
        for (int i = 0; i <= kReach; ++i)
        {
            h[(size_t) i] = 0.5 * sinc (0.5 * i) * kaiser ((double) i / (kReach + 1), 8.0);
            sum += i == 0 ? h[0] : 2 * h[(size_t) i];
        }
        for (auto& v : h)
            v /= sum;
        return h;
    }();
    const int n = (int) x.size();
    std::vector<float> out ((size_t) ((n + 1) / 2));
    for (int i = 0; i < (int) out.size(); ++i)
    {
        const int c = 2 * i;
        double sum = taps[0] * x[(size_t) c];
        for (int k = 1; k <= kReach; ++k)
            sum += taps[(size_t) k] * ((c - k >= 0 ? x[(size_t) (c - k)] : 0.0f) + (c + k < n ? x[(size_t) (c + k)] : 0.0f));
        out[(size_t) i] = (float) sum;
    }
    return out;
}
double smooth (double x) { return x <= 0 ? 0 : x >= 1 ? 1 : x * x * (3 - 2 * x); }
} // namespace

// ------------------------------------------------------------------------------------------------- the sound

Sound::Sound (std::vector<float> left, std::vector<float> right, double r) : sampleRate (r)
{
    right.resize (left.size());
    levels.push_back ({ std::move (left), std::move (right) });
    while ((int) levels.size() < kLevels)
        levels.push_back ({ half (levels.back().l), half (levels.back().r) });
    kernel(); // its table is made here, never while playing
}

void Sound::read (double at, double speed, float& left, float& right) const
{
    int level = 0;
    while (speed >= 2 && level + 1 < kLevels)
    {
        speed *= 0.5;
        at *= 0.5;
        ++level;
    }
    const auto& from = levels[(size_t) level];
    const auto& k = kernel();
    const double wide = std::max (1.0, speed), narrow = 1 / wide, reach = Kernel::kHalf * wide;
    const int first = std::max (0, (int) std::ceil (at - reach)), last = std::min ((int) from.l.size() - 1, (int) std::floor (at + reach));
    float l = 0, r = 0;
    for (int i = first; i <= last; ++i)
    {
        const float h = k ((i - at) * narrow);
        l += h * from.l[(size_t) i];
        r += h * from.r[(size_t) i];
    }
    left = l * (float) narrow;
    right = r * (float) narrow;
}

// ------------------------------------------------------------------------------------------------- the filter

Tone Tone::at (double hz, double rate)
{
    Tone t;
    t.g = (float) std::tan (kPi * std::clamp (hz, 20.0, 0.45 * rate) / rate);
    // It leaves little by little at the top, so that open means untouched.
    t.wet = (float) std::clamp ((20000 - hz) / 4000, 0.0, 1.0);
    return t;
}

// ------------------------------------------------------------------------------------------------- one note

void Voice::start (std::shared_ptr<const Sound> s, const Settings& c, int key, float g, double sampleRate)
{
    sound = std::move (s);
    done = sound == nullptr || sound->length() < 2;
    if (done)
        return;
    mode = c.mode;
    backwards = c.reverse;
    rate = sampleRate;
    gain = g;
    keySemitones = mode == Mode::slices ? 0 : key - c.root;
    const double n = sound->length();
    double a = std::clamp (std::min (c.start, c.end), 0.0, 1.0), b = std::clamp (std::max (c.start, c.end), 0.0, 1.0);
    // Counted as it is heard: backwards, the end of what was chosen comes first, and slice 1 with it.
    if (backwards)
    {
        const double old = a;
        a = 1 - b;
        b = 1 - old;
    }
    if (mode == Mode::slices)
    {
        const int count = std::clamp (c.slices, 2, 16);
        if (key < 0 || key >= count)
        {
            done = true;
            return;
        }
        const double each = (b - a) / count;
        a += key * each;
        b = a + each;
    }
    from = std::floor (a * n);
    to = std::clamp (std::ceil (b * n), from + 2, std::max (from + 2, n));
    at = from;
    rise = fall = cutStep = 0;
    hold = cutLeft = 1;
    riseStep = 1 / (std::max (0.002, c.attack) * rate);
    // What does not end in silence by itself is faded, never cut: 12 ms, less if it is very short.
    fadeOut = 0.012 * rate;
    s1[0] = s1[1] = s2[0] = s2[1] = 0;
    crossed = 1;
    sinceJump = 0;
    if (mode == Mode::loop)
    {
        takeWindow (c.position, c.size);
        at = window;
    }
}

double Voice::place (double position) const
{
    const double n = sound->length(), most = n - 1.4 * length;
    const double p = position * n;
    return std::clamp (backwards ? n - length - p : p, 0.0, std::max (0.0, most));
}

void Voice::takeWindow (double position, double size)
{
    // There has to be sound after the window for its end to melt into its start.
    length = std::clamp (size * sound->rate(), 32.0, std::max (32.0, sound->length() / 1.4));
    window = place (position);
}

/** Goes on from another place while the reading in use fades. Near it (`search` samples), it picks where both sounds
    are most alike, so that a held note goes round without a step; and as alike as they are, so much louder they
    would be together, which is taken away. */
void Voice::jump (double target, double over, double search)
{
    leaving = at;
    crossing = std::max (8.0, over);
    crossed = 0;
    sinceJump = 0;
    const int last = sound->length() - 1;
    const auto heard = [&] (double p) {
        const int i = (int) std::lround (p);
        return sound->mono (backwards ? last - i : i);
    };
    const auto compare = [&] (double p, int points) {
        double both = 0, a = 1e-12, b = 1e-12;
        const double step = crossing / points;
        for (int i = 0; i < points; ++i)
        {
            const double x = heard (leaving + i * step), y = heard (p + i * step);
            both += x * y;
            a += x * x;
            b += y * y;
        }
        return both / std::sqrt (a * b);
    };
    double best = target, most = -2;
    const auto look = [&] (double p) {
        if (p < 0)
            return;
        const double c = compare (p, 128);
        if (c > most)
        {
            most = c;
            best = p;
        }
    };
    const double coarse = std::max (1.0, search / 40);
    for (double d = 0; d <= search; d += coarse)
    {
        look (target + d);
        if (d > 0)
            look (target - d);
    }
    if (coarse > 1)
    {
        const double middle = best;
        for (double d = -coarse; d <= coarse; d += std::max (1.0, coarse / 6))
            look (middle + d);
    }
    at = best;
    alike = std::clamp (compare (best, 512), -0.6, 1.0);
}

void Voice::finish()
{
    done = true;
    sound.reset(); // whoever plays it holds it too: it is not freed here
}

void Voice::letGo (double seconds)
{
    if (fall <= 0)
        fall = std::exp (-6.9088 / (std::max (0.005, seconds) * rate));
}

void Voice::cut()
{
    if (cutStep <= 0)
        cutStep = 1 / (0.005 * rate);
}

void Voice::add (float* left, float* right, int n, double semitones, const Tone& tone, double position, double size)
{
    if (done)
        return;
    const double speed = sound->rate() / rate * std::pow (2.0, (keySemitones + semitones) / 12);
    const int last = sound->length() - 1;
    const auto read = [&] (double p, float& l, float& r) { sound->read (backwards ? last - p : p, speed, l, r); };
    const float k = 1.25f, a1 = 1 / (1 + tone.g * (tone.g + k));
    const double shortest = std::min (fadeOut, 0.4 * (to - from) / speed);

    if (mode == Mode::loop && crossed >= 1)
    {
        // Its window moved: it goes there without waiting for the turn to end, at most ten times a second.
        const double before = length, old = window, inside = at - window;
        takeWindow (position, size);
        if (sinceJump < 0.1 * rate || (std::abs (window - old) < 0.002 * sound->rate() && std::abs (length - before) < 0.02 * before))
        {
            length = before;
            window = old;
        }
        else
            jump (window + std::min (inside, 0.5 * length), std::min (0.4 * length, 0.05 * sound->rate()), 0);
    }

    for (int i = 0; i < n; ++i)
    {
        float l, r;
        double level = 1;
        if (mode == Mode::loop)
        {
            if (crossed >= 1 && at - window >= length)
            {
                const double over = at - window - length;
                takeWindow (position, size);
                jump (window + over, 0.4 * length, std::min (0.006 * sound->rate(), 0.05 * length));
            }
            read (at, l, r);
            if (crossed < 1)
            {
                float gl, gr;
                read (leaving, gl, gr);
                const double in = std::sin (crossed * kPi / 2), out = std::cos (crossed * kPi / 2), all = 1 / std::sqrt (1 + 2 * alike * in * out);
                l = (float) (all * (in * l + out * gl));
                r = (float) (all * (in * r + out * gr));
                leaving += speed;
                crossed += speed / crossing;
            }
            sinceJump += 1;
        }
        else
        {
            const double rest = (to - at) / speed;
            if (rest <= 0)
                return finish();
            level = smooth (rest / shortest);
            read (at, l, r);
        }
        at += speed;

        float* const io[2] = { &l, &r };
        for (int c = 0; c < 2; ++c)
        {
            // A state variable filter in Zavalishin's form: it can be moved at any speed.
            const float x = *io[c], v3 = x - s2[c], v1 = a1 * (s1[c] + tone.g * v3), v2 = s2[c] + tone.g * v1;
            s1[c] = 2 * v1 - s1[c];
            s2[c] = 2 * v2 - s2[c];
            *io[c] = x + tone.wet * (v2 - x);
        }

        if (rise < 1)
            level *= smooth (rise += riseStep);
        if (fall > 0)
        {
            // Aimed a little under zero, so that it gets there when it says.
            hold = hold * fall - (1 - fall) * 0.001;
            level *= std::max (0.0, hold);
        }
        if (cutStep > 0)
        {
            cutLeft -= cutStep;
            level *= std::max (0.0, cutLeft);
        }
        left[i] += (float) level * gain * l;
        right[i] += (float) level * gain * r;
        if (hold <= 0 || cutLeft <= 0)
            return finish();
    }
}
} // namespace fh::sampler
