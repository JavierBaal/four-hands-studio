// Four Hands Engine: the transitions instrument, its sound (FX1). See TransitionDsp.h.
#include "TransitionDsp.h"

namespace fh::transitions
{
using snarl::fastTanh;
using snarl::kPi;

namespace
{
/** From 0 to 1, bent: positive waits and then hurries, negative the other way round. */
double bent (double p, double shape)
{
    p = std::clamp (p, 0.0, 1.0);
    const double k = shape * 5;
    return std::abs (k) < 1e-3 ? p : std::expm1 (k * p) / std::expm1 (k);
}
double between (double a, double b, double p) { return a * std::pow (b / a, p); }
double fromDb (double db) { return std::pow (10.0, db / 20); }
/** Untouched up to 0.6, then bends, and never gets to 1. */
float ceiling (float x)
{
    const float a = std::abs (x);
    return a <= 0.6f ? x : std::copysign (0.6f + 0.38f * fastTanh ((a - 0.6f) / 0.38f), x);
}
/** The song's note where a sub is felt and still heard: from C#1 (35 Hz) to C2 (65 Hz). */
double lowest (double hz)
{
    while (hz > 69)
        hz /= 2;
    return hz;
}
/** 0 to 1 and back over the first and last moments, so nothing starts or ends with a click. */
double edges (double t, double seconds, double in, double out)
{
    const double a = std::clamp (t / in, 0.0, 1.0), b = std::clamp ((seconds - t) / out, 0.0, 1.0);
    return (0.5 - 0.5 * std::cos (kPi * a)) * (0.5 - 0.5 * std::cos (kPi * b));
}
float gOf (double hz, double rate) { return (float) std::tan (kPi * std::clamp (hz, 10.0, rate * 0.45) / rate); }
float bigG (double hz, double rate)
{
    const float g = gOf (hz, rate);
    return g / (1 + g);
}
} // namespace

Settings defaultsFor (Kind kind)
{
    Settings s;
    switch (kind)
    {
        case Kind::riser:
            s.space = 0.35;
            break;
        case Kind::downlifter:
            s.from = 13000;
            s.to = 180;
            s.shape = -0.25;
            s.semitones = -12;
            s.space = 0.45;
            s.tail = 3;
            break;
        case Kind::sweep:
            s.from = 220;
            s.to = 9000;
            s.peak = 0.45;
            s.movement = 0.4;
            s.space = 0.3;
            break;
        case Kind::whoosh:
            s.from = 260;
            s.to = 4200;
            s.peak = 0.3;
            s.movement = 1;
            s.space = 0.22;
            s.tail = 1.4;
            break;
        case Kind::impact:
            s.dirt = 0.45;
            s.space = 0.5;
            s.tail = 4.5;
            break;
        case Kind::subDrop:
            s.semitones = -14;
            s.dirt = 0.3;
            s.space = 0;
            break;
        case Kind::splash:
            s.brightness = 0.6;
            s.space = 0.3;
            s.tail = 2.6;
            break;
    }
    return s;
}

// -------------------------------------------------------------------------------------------------
// The room

float Room::Allpass::process (float x, float g)
{
    float& slot = buffer[(size_t) pos];
    const float late = slot;
    const float in = x - g * late;
    slot = in;
    pos = pos + 1 == (int) buffer.size() ? 0 : pos + 1;
    return late + g * in;
}

void Room::prepare (double rate, double seconds, double damping, double lowCut)
{
    // Lengths that share no factor, so their echoes never pile up on the same beat.
    static constexpr double ms[8] = { 31.7, 37.3, 43.9, 50.3, 58.1, 66.7, 75.1, 84.7 };
    static constexpr double first[2][4] = { { 4.7, 7.9, 12.1, 18.7 }, { 5.3, 8.9, 13.3, 17.3 } };
    for (size_t i = 0; i < 8; ++i)
    {
        const int size = (int) (ms[i] * 0.001 * rate);
        lines[i].assign ((size_t) size + 64, 0.0f);
        pos[i] = 0;
        gain[i] = (float) std::pow (10.0, -3.0 * ms[i] * 0.001 / std::max (0.1, seconds));
        low[i] = 0;
        wobble[i] = (double) i / 8;
        wobbleStep[i] = (0.23 + 0.07 * (double) i) / rate;
    }
    for (size_t side = 0; side < 2; ++side)
        for (size_t i = 0; i < 4; ++i)
        {
            diffusers[side][i].buffer.assign ((size_t) (first[side][i] * 0.001 * rate), 0.0f);
            diffusers[side][i].pos = 0;
        }
    damp = (float) std::clamp (damping, 0.0, 0.95);
    cutG = bigG (lowCut, rate);
    cut = {};
}

void Room::process (float inL, float inR, float& outL, float& outR)
{
    float in[2] = { cut[0].highpass (inL, cutG), cut[1].highpass (inR, cutG) };
    for (size_t side = 0; side < 2; ++side)
        for (auto& d : diffusers[side])
            in[side] = d.process (in[side], 0.62f);
    std::array<float, 8> out {};
    float sum = 0;
    for (size_t i = 0; i < 8; ++i)
    {
        // Each delay breathes by a few samples: without it, a long tail rings like a tube.
        wobble[i] += wobbleStep[i];
        wobble[i] -= std::floor (wobble[i]);
        const double back = (double) lines[i].size() - 40 + 12 * std::sin (2 * kPi * wobble[i]);
        double at = pos[i] - back;
        if (at < 0)
            at += (double) lines[i].size();
        const int a = (int) at, b = a + 1 == (int) lines[i].size() ? 0 : a + 1;
        const float f = (float) (at - a);
        const float x = lines[i][(size_t) a] * (1 - f) + lines[i][(size_t) b] * f;
        low[i] = x * (1 - damp) + low[i] * damp;
        out[i] = low[i] * gain[i];
        sum += out[i];
    }
    sum *= 0.25f; // the Householder matrix: every delay feeds all the others, and nothing is lost
    for (size_t i = 0; i < 8; ++i)
    {
        lines[i][(size_t) pos[i]] = out[i] - sum + in[i & 1] * 0.5f;
        pos[i] = pos[i] + 1 == (int) lines[i].size() ? 0 : pos[i] + 1;
    }
    outL = (out[0] - out[2] + out[4] - out[6]) * 1.5f;
    outR = (out[1] - out[3] + out[5] - out[7]) * 1.5f;
}

// -------------------------------------------------------------------------------------------------
// The parts of a voice

void Voice::Filter::set (double lowHz, double highHz, double rate)
{
    lowG = gOf (lowHz, 2 * rate);
    highG = gOf (highHz, 2 * rate);
}

float Voice::Filter::process (int side, float x, float peak, float drive)
{
    float two[2];
    const auto s = (size_t) side;
    over[s].upsample (x * drive, two[0], two[1]);
    for (float& v : two)
        v = high[s].highpass (low[s].lowpass (v, (float) lowG, peak, true), (float) highG, 0.2f, false);
    return over[s].downsample (two[0], two[1]);
}

void Voice::Saws::reset (snarl::Noise& noise)
{
    for (auto& o : osc)
        o.reset (0.5 + 0.5 * noise.white());
}

Voice::Pair Voice::Saws::next (double hz, double rate, double detune)
{
    // An octave, its fifth and the note itself: a chord with no third fits any chord of the key.
    static constexpr double cents[7] = { 0, -9, 11, -19, 23, -31, 34 };
    static constexpr double pans[7] = { 0, -0.5, 0.5, 0.8, -0.8, -1, 1 };
    Pair out;
    for (size_t i = 0; i < osc.size(); ++i)
    {
        const size_t k = i % 7;
        const double octave = i < 7 ? 1.0 : (k % 2 == 0 ? 2.0 : 1.4983);
        const double f = hz * octave * std::pow (2.0, cents[k] * detune / 1200);
        auto& o = osc[i];
        o.advance (snarl::Osc::Shape::saw, std::min (0.45, f / rate), 0.5, 0, 1);
        const float x = o.line.push ((float) snarl::Osc::value (snarl::Osc::Shape::saw, o.phase, 0.5)) * (i < 7 ? 1.0f : 0.55f);
        out.l += x * (float) std::sqrt (0.5 - 0.5 * pans[k]);
        out.r += x * (float) std::sqrt (0.5 + 0.5 * pans[k]);
    }
    out.l *= 0.17f;
    out.r *= 0.17f;
    return out;
}

void Voice::Flange::prepare (double rate)
{
    for (auto& b : buffer)
        b.assign ((size_t) (0.02 * rate) + 4, 0.0f);
    pos = 0;
}

Voice::Pair Voice::Flange::process (Pair x, double delay, float amount)
{
    const int size = (int) buffer[0].size();
    buffer[0][(size_t) pos] = x.l;
    buffer[1][(size_t) pos] = x.r;
    double from = pos - std::clamp (delay, 1.0, size - 3.0);
    if (from < 0)
        from += size;
    const int a = (int) from, b = a + 1 == size ? 0 : a + 1;
    const float f = (float) (from - a);
    const Pair late { buffer[0][(size_t) a] * (1 - f) + buffer[0][(size_t) b] * f, buffer[1][(size_t) a] * (1 - f) + buffer[1][(size_t) b] * f };
    pos = pos + 1 == size ? 0 : pos + 1;
    return { x.l + late.l * amount, x.r + late.r * amount };
}

void Voice::prepare (double sampleRate)
{
    modes.reserve (300);
    Note silent;
    silent.velocity = 0;
    start (silent, sampleRate);
    done = true;
}

void Voice::release (bool tailToo)
{
    dryFall = std::min (dryFall, (float) std::exp (-1 / (0.012 * rate)));
    if (tailToo)
        allFall = dryFall;
    if (letGo < 0)
        letGo = (double) at / rate;
}

void Voice::shape (const Settings& settings, double root)
{
    const double tail = note.settings.tail;
    note.settings = settings;
    note.settings.tail = tail;
    note.root = root;
}

void Voice::start (const Note& n, double sampleRate)
{
    note = n;
    rate = sampleRate;
    at = (long long) (std::max (0.0, n.from) * rate);
    dry = dryFall = all = allFall = 1;
    opening = at > 0 ? 0.0f : 1.0f;
    letGo = -1;
    done = false;
    left.seed (n.seed * 2654435761u + 1);
    right.seed (n.seed * 2246822519u + 2);
    spare.seed (n.seed * 3266489917u + 3);
    noiseFilter = {};
    toneFilter = {};
    saws.reset (spare);
    flange.prepare (rate);
    phase = 0;
    gate = 1;
    poles = {};
    const bool hits = n.kind == Kind::impact || n.kind == Kind::splash;
    room.prepare (rate, n.settings.tail, 0.55 - 0.45 * (hits ? n.settings.brightness : 0.6), hits ? 170 : 220);

    modes.clear();
    if (n.kind == Kind::splash)
    {
        // A thin plate: many ways of ringing, closer together the higher they are, none of them in
        // tune with the others. The high ones die first.
        for (int i = 0; i < 300; ++i)
        {
            const double p = 0.5 + 0.5 * spare.white();
            const double hz = between (420 + 700 * n.settings.brightness, 16500, std::pow (p, 0.42));
            const double seconds = between (4.6, 1.1, std::clamp ((hz - 400) / 15000, 0.0, 1.0));
            const double tilt = std::exp (-std::pow (std::log2 (hz / (3400 + 5600 * n.settings.brightness)) / 1.7, 2));
            Mode m;
            const double angle = kPi * spare.white(), w = 2 * kPi * hz / rate;
            m.re = std::cos (angle);
            m.im = std::sin (angle);
            m.cosine = std::cos (w);
            m.sine = std::sin (w);
            m.level = (float) ((0.6 + 0.4 * std::abs (spare.white())) * tilt * 0.05);
            const double fall = std::pow (10.0, -3.0 / (seconds * rate));
            // Backwards, it grows from what would be left of it by then.
            const double before = n.reversed ? note.seconds * rate - (double) at : (double) at;
            m.level *= (float) std::pow (fall, std::max (0.0, before));
            m.fall = (float) (n.reversed ? 1 / fall : fall);
            m.pan = spare.white();
            modes.push_back (m);
        }
    }
}

double Voice::length() const
{
    const double ring = note.settings.space > 0 ? note.settings.tail : 0.02;
    if (note.reversed)
        return note.seconds + 0.02;
    if (note.kind == Kind::impact)
        return std::max (note.seconds, 1.6) + ring;
    if (note.kind == Kind::splash)
        return 3.2 + 0.5 * ring;
    return note.seconds + ring;
}

/** How open the rhythmic cut is now, 0 to 1: each step opens at once and closes as a plucked string. */
double Voice::cutUp (double t) const
{
    if (note.settings.pulse == Pulse::none)
        return 1;
    // Counted back from the end, so the last step always lands on the hit that comes after.
    const double leftBeats = (note.seconds - t) / note.beat, beats = note.seconds / note.beat;
    double step = note.settings.pulse == Pulse::eighth ? 0.5 : 0.25;
    if (note.settings.pulse == Pulse::accelerating)
        step = leftBeats > beats / 2 ? 0.5 : leftBeats > beats / 4 ? 0.25 : 0.125;
    const double into = std::ceil (leftBeats / step - 1e-9) - leftBeats / step; // 0 to 1 inside the step
    return std::exp (-3.2 * into);
}

Voice::Pair Voice::lift (double t)
{
    const auto& s = note.settings;
    const double p = std::clamp (t / note.seconds, 0.0, 1.0);
    const bool down = note.kind == Kind::downlifter, there = note.kind == Kind::sweep || note.kind == Kind::whoosh;
    // Where it is on its way: riser and downlifter go; sweep and whoosh go and come back, with the
    // top a little after the middle, as something that passes by.
    const double top = note.kind == Kind::whoosh ? 0.62 : 0.55;
    const double hill = p < top ? 0.5 - 0.5 * std::cos (kPi * p / top) : 0.5 + 0.5 * std::cos (kPi * (p - top) / (1 - top));
    const double way = there ? hill : bent (p, s.shape * 0.5);
    const double hz = between (s.from, s.to, way);
    // What is left underneath: a riser thins out as it climbs, so the low end is free for the drop.
    const double high = there ? between (90, 260, way) : down ? 60 : between (90, 650, bent (p, 0.3));

    double level;
    if (there)
        level = std::pow (hill, note.kind == Kind::whoosh ? 1.7 : 1.3);
    else if (down)
        level = fromDb (-34 * bent (p, 0.12));
    else
        level = fromDb (-26 * (1 - bent (p, -0.08)));
    level *= edges (t, note.seconds, down ? 0.004 : 0.03, there || down ? 0.05 : 0.006);

    const float peak = (float) (0.3 + 1.55 * s.peak * (down ? 1 - 0.5 * p : there ? 0.6 + 0.4 * way : 0.5 + 0.5 * p));
    const float drive = (float) (1.0 + 2.5 * s.dirt);

    // Noise: darker at the bottom, whiter at the top, different on each side.
    const float white = (float) (0.25 + 0.6 * (there ? way : down ? 1 - p : p));
    noiseFilter.set (hz, high, rate);
    Pair n;
    for (int side = 0; side < 2; ++side)
    {
        auto& source = side == 0 ? left : right;
        const float x = source.pink() * (1 - white) * 1.5f + source.white() * white * 0.55f;
        (side == 0 ? n.l : n.r) = noiseFilter.process (side, x, peak, drive);
    }
    // It opens to the sides as it grows.
    const float side = (float) (there ? 0.6 : 0.2 + 0.55 * (down ? 1 - 0.4 * p : p));
    const float mid = (n.l + n.r) * 0.5f, away = (n.l - n.r) * 0.5f * side;
    n = { mid + away, mid - away };
    // Something going past whistles: the comb closes at the top and opens again.
    if (there || s.movement > 0)
        n = flange.process (n, rate * (there ? 0.0005 + 0.006 * (1 - way) : 0.001 + 0.004 * (1 - p)), (float) ((there ? 0.65 : 0.3) * (0.5 + 0.5 * s.movement)));

    Pair out { n.l * (float) (1 - 0.7 * s.tone), n.r * (float) (1 - 0.7 * s.tone) };
    if (s.tone > 0)
    {
        const double go = down ? bent (p, -0.1) : bent (p, 0.25);
        const double note1 = note.root * (down ? 2 : 1) * std::pow (2.0, s.semitones * go / 12);
        const Pair w = saws.next (note1, rate, 0.7 + 0.6 * p);
        toneFilter.set (std::max (note1 * 1.5, hz * 0.8), high * 0.7, rate);
        const float a = (float) s.tone * 1.25f;
        out.l += toneFilter.process (0, w.l, peak * 0.6f, drive) * a;
        out.r += toneFilter.process (1, w.r, peak * 0.6f, drive) * a;
    }

    // The rhythm: barely there at first, cutting to the bottom at the end.
    if (s.pulse != Pulse::none)
    {
        gate += (cutUp (t) - gate) * (1 - std::exp (-1 / (0.0015 * rate)));
        const double depth = down ? 0.9 - 0.4 * p : 0.35 + 0.6 * p;
        level *= 1 - depth * (1 - gate);
    }

    // From side to side: a whoosh crosses once; the others sway, faster as they climb.
    const double sway = note.kind == Kind::whoosh ? -std::cos (kPi * std::pow (p, 0.9)) : std::sin (2 * kPi * (0.5 * p + 1.5 * p * p) * std::max (1.0, note.seconds / note.beat / 8));
    const double pan = std::clamp ((s.leftwards ? -sway : sway) * s.movement * (note.kind == Kind::whoosh ? 0.85 : 0.6), -1.0, 1.0);
    // Loud where it has to be: pushed into a soft ceiling, it stays in front of a full mix.
    const double gain = level * 5.2 * (1 + 0.6 * s.dirt) * (s.pulse == Pulse::none ? 1.0 : 2.1);
    out.l = fastTanh ((float) (out.l * gain * std::cos (kPi / 4 * (1 + pan)) * 1.4142)) * 0.8f;
    out.r = fastTanh ((float) (out.r * gain * std::sin (kPi / 4 * (1 + pan)) * 1.4142)) * 0.8f;
    return out;
}

Voice::Pair Voice::hit (double t)
{
    const auto& s = note.settings;
    // The blow: falls from the low mids to the song's lowest note in a tenth of a second, and stays.
    const double low = lowest (note.root);
    const double hz = low + (170 - low) * std::exp (-t / 0.028) + 55 * std::exp (-t / 0.16);
    phase += hz / rate;
    phase -= std::floor (phase);
    const double body = std::min (1.0, t / 0.0015) * (0.75 * std::exp (-t / 0.42) + 0.45 * std::exp (-t / 0.07));
    const float blow = fastTanh ((float) (std::sin (2 * kPi * phase) * body * (1.3 + 2.6 * s.dirt))) * 0.85f;

    // The crash of it: noise that shuts at once, driven hard.
    noiseFilter.set (between (2500 + 13000 * s.brightness, 260, 1 - std::exp (-t / 0.24)), 70, rate);
    const float burst = (float) (std::min (1.0, t / 0.0008) * (std::exp (-t / 0.055) + 0.4 * std::exp (-t / 0.34)));
    Pair n;
    n.l = fastTanh (noiseFilter.process (0, left.pink() * 1.1f + left.white() * 0.7f, 0.5f, 1.6f + 3 * (float) s.dirt) * burst * 2.4f);
    n.r = fastTanh (noiseFilter.process (1, right.pink() * 1.1f + right.white() * 0.7f, 0.5f, 1.6f + 3 * (float) s.dirt) * burst * 2.4f);

    // And its very first instant, that says where it is.
    const float click = (float) std::exp (-t / 0.0035);
    const float g = bigG (2200, rate);
    n.l += poles[0].highpass (spare.white(), g) * click * (float) (0.25 + 0.5 * s.brightness);
    n.r += poles[1].highpass (spare.white(), g) * click * (float) (0.25 + 0.5 * s.brightness);
    // Together, under one ceiling: the blow makes room for the crash instead of adding to it.
    return { fastTanh ((blow * 0.95f + n.l * 0.78f) * 1.15f) * 0.82f, fastTanh ((blow * 0.95f + n.r * 0.78f) * 1.15f) * 0.82f };
}

Voice::Pair Voice::drop (double t)
{
    const auto& s = note.settings;
    const double low = lowest (note.root);
    // It falls onto the song's note, fast at first; then it lets go.
    const double high = low * std::pow (2.0, -s.semitones / 12);
    const double fall = std::exp (-t / (note.seconds * 0.17));
    phase += (low + (high - low) * fall) / rate;
    phase -= std::floor (phase);
    const double level = edges (t, note.seconds, 0.006, note.seconds * 0.55) * (0.85 + 0.25 * fall);
    // A touch of its harmonics, so that a small speaker says it too.
    const double x = std::sin (2 * kPi * phase);
    const double push = 1.0 + 3.0 * s.dirt * (0.4 + 0.6 * fall);
    const float y = (float) ((fastTanh ((float) (x * push + 0.12 * s.dirt)) - 0.12 * s.dirt * 0.6) / fastTanh ((float) push) * level * 0.86);
    return { y, y };
}

Voice::Pair Voice::metal (double t)
{
    const auto& s = note.settings;
    // Struck, a plate takes a moment to fill with highs.
    const float bloom = (float) (1 - 0.75 * std::exp (-t / 0.012));
    Pair out;
    for (auto& m : modes)
    {
        const double re = m.re * m.cosine - m.im * m.sine;
        m.im = m.re * m.sine + m.im * m.cosine;
        m.re = re;
        const float x = (float) m.im * m.level * bloom;
        m.level *= m.fall;
        out.l += x * (1 - 0.7f * m.pan);
        out.r += x * (1 + 0.7f * m.pan);
    }
    const double start = std::min (1.0, t / 0.001);
    const float air = (float) (start * (0.6 * std::exp (-t / 0.05) + 0.42 * std::exp (-t / 0.4) + 0.22 * std::exp (-t / 1.1)));
    noiseFilter.set (between (17000, 5000 + 6000 * s.brightness, 1 - std::exp (-t / 0.9)), 1800 + 2600 * s.brightness, rate);
    out.l += noiseFilter.process (0, left.white(), 0.3f, 1.0f) * air;
    out.r += noiseFilter.process (1, right.white(), 0.3f, 1.0f) * air;
    const float push = (float) (1 + 2 * s.dirt);
    return { fastTanh (out.l * push) * 0.8f, fastTanh (out.r * push) * 0.8f };
}

/** The room of a hit, backwards: what it would have left, coming in out of nowhere. */
Voice::Pair Voice::before (double t)
{
    const auto& s = note.settings;
    const bool plate = note.kind == Kind::splash;
    const double level = std::pow (10.0, -3 * t / std::max (0.1, s.tail)) * s.space * (plate ? 0.40 : 9.0) * (1 - std::exp (-t / 0.08));
    toneFilter.set (between ((plate ? 9000 : 3000) + 6000 * s.brightness, plate ? 3000 : 600, 1 - std::exp (-t / ((plate ? 0.35 : 0.12) * s.tail))), plate ? 1500 : 110, rate);
    return { toneFilter.process (0, left.pink() * 0.8f + left.white() * 0.25f, 0.2f, 1.0f) * (float) level, toneFilter.process (1, right.pink() * 0.8f + right.white() * 0.25f, 0.2f, 1.0f) * (float) level };
}

void Voice::process (float* outL, float* outR, int n)
{
    const auto& s = note.settings;
    const float loud = (float) fromDb (-1.5 - 18 * (1 - std::clamp (note.velocity, 0.0, 1.0)));
    const float wet = (float) (s.space * (note.kind == Kind::impact ? 1.25 : note.kind == Kind::splash ? 0.7 : 0.9));
    const float sideG = bigG (150, rate);
    const double ends = letGo < 0 ? length() : std::min (length(), letGo + 0.1 + (note.reversed || s.space <= 0 ? 0 : s.tail));
    const float opens = (float) (1 / (0.005 * rate));
    for (int i = 0; i < n; ++i, ++at)
    {
        const double t = (double) at / rate;
        if (done)
        {
            outL[i] = outR[i] = 0;
            continue;
        }
        Pair x;
        if (note.reversed)
        {
            // The same moments, the other way round, up to the instant of the hit.
            const double back = note.seconds - t;
            if (back > 0)
            {
                const auto hitting = note.kind == Kind::splash ? metal (back) : back < 4 ? hit (back) : Pair {};
                const auto room1 = before (back);
                const float in = (float) edges (t, note.seconds, 0.02, 0.003);
                x = { (hitting.l + room1.l) * in, (hitting.r + room1.r) * in };
            }
        }
        else if (note.kind == Kind::splash)
            x = metal (t);
        else if (note.kind == Kind::impact)
            x = t < 4 ? hit (t) : Pair {};
        else if (t < note.seconds)
            x = note.kind == Kind::subDrop ? drop (t) : lift (t);
        dry *= dryFall;
        all *= allFall;
        // Started in the middle, it comes in over 5 ms: no click.
        opening = std::min (1.0f, opening + opens);
        x = { x.l * dry, x.r * dry };
        Pair y = x;
        if (wet > 0 && ! note.reversed)
        {
            Pair r;
            room.process (x.l, x.r, r.l, r.r);
            // A riser leaves the room to the drop: its tail falls away as soon as it ends.
            const double after = t - (letGo < 0 ? note.seconds : letGo);
            const float stay = note.kind == Kind::riser && after > 0 ? (float) std::exp (-after / 0.35) : 1.0f;
            y.l += r.l * wet * stay;
            y.r += r.r * wet * stay;
        }
        // The lows in the middle, always: a club's bass is one speaker.
        const float mid = (y.l + y.r) * 0.5f, side = poles[2].highpass (poles[3].highpass ((y.l - y.r) * 0.5f, sideG), sideG);
        y = { mid + side, mid - side };
        // The last ceiling: the dry sound and its room never clip together.
        outL[i] = ceiling (y.l) * loud * all * opening;
        outR[i] = ceiling (y.r) * loud * all * opening;
        if (t >= ends || all < 1e-4f)
            done = true;
    }
}

} // namespace fh::transitions
