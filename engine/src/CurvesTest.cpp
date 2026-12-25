// Four Hands Engine: tests of the «Curves» effect (FX3; docs/audio-engine.md, 19). Codes 120 to 129,
// and 140 to 146 (FX5: the distortion, the bands, the bits, the noise, the width and the pan),
// part of --selftest; alone, --curves-test.
#include "Bands.h"
#include "Curves.h"
#include "Engine.h"

#include <iostream>

namespace fh
{
namespace
{
constexpr double kRate = 48000.0;
/** At 120 BPM: a quarter note, a bar of 4/4, and the look-ahead, in samples. */
constexpr int kBeat = 24000, kBar = 96000, kAhead = 144;
using Points = std::array<std::vector<CurvePoint>, kCurveModules>;
using Signal = std::vector<float>;

struct Setup
{
    Points points;
    std::vector<std::pair<juce::String, double>> params;
    const Onsets* onsets = nullptr;
    int pitch = -1;
    int block = 480;
    /** Changes a parameter from a sample on, as automation does. */
    std::vector<std::tuple<int, juce::String, double>> moves;
};

/** Both sides through the effect, from the start of the song at 120 BPM. */
std::pair<Signal, Signal> throughBoth (const Signal& in, const Signal& right, const Setup& s)
{
    auto fx = makeCurves();
    fx->prepare (kRate, 512);
    for (const auto& [k, v] : s.params)
        fx->setParam (k, v);
    auto set = fx->makeCurveSet (s.points);
    fx->swapCurveSet (*set);
    Signal l = in, r = right;
    const int size = (int) in.size();
    for (int i = 0; i < size;)
    {
        int n = juce::jmin (s.block, size - i);
        for (const auto& [at, k, v] : s.moves)
        {
            if (at == i)
                fx->setParam (k, v);
            else if (at > i && at < i + n)
                n = at - i;
        }
        fx->setClock ({ true, (double) i / kBeat, 1.0 / kBeat, 4.0, i, s.onsets, s.pitch });
        fx->process (l.data() + i, r.data() + i, n, false);
        i += n;
    }
    return { l, r };
}
/** The left side of `in`, the same on both. */
Signal through (const Signal& in, const Setup& s) { return throughBoth (in, in, s).first; }

Signal noise (int n)
{
    juce::Random random (7);
    Signal x ((size_t) n);
    for (auto& v : x)
        v = random.nextFloat() - 0.5f;
    return x;
}
Signal sine (int n, double hz)
{
    Signal x ((size_t) n);
    for (int i = 0; i < n; ++i)
        x[(size_t) i] = 0.5f * (float) std::sin (juce::MathConstants<double>::twoPi * hz * i / kRate);
    return x;
}
double rmsDb (const Signal& x, int from, int to)
{
    double sum = 0;
    for (int i = from; i < to; ++i)
        sum += (double) x[(size_t) i] * x[(size_t) i];
    return 10 * std::log10 (sum / (to - from) + 1e-20);
}
double furthest (const Signal& a, int fromA, const Signal& b, int fromB, int n)
{
    double most = 0;
    for (int i = 0; i < n; ++i)
        most = juce::jmax (most, std::abs ((double) a[(size_t) (fromA + i)] - b[(size_t) (fromB + i)]));
    return most;
}

/** How loud one frequency is in a stretch, in dB (whole turns of it fit). */
double toneDb (const Signal& x, int from, int n, double hz)
{
    double re = 0, im = 0;
    for (int i = 0; i < n; ++i)
    {
        const double a = juce::MathConstants<double>::twoPi * hz * i / kRate;
        re += x[(size_t) (from + i)] * std::cos (a);
        im += x[(size_t) (from + i)] * std::sin (a);
    }
    return 20 * std::log10 (2 * std::sqrt (re * re + im * im) / n + 1e-12);
}
double steepest (const Signal& x, int from, int to)
{
    double most = 0;
    for (int i = from + 1; i < to; ++i)
        most = juce::jmax (most, std::abs ((double) x[(size_t) i] - x[(size_t) i - 1]));
    return most;
}

const std::vector<CurvePoint> kGate { { 0, 1, CurveShape::hold, 0 }, { 0.5, 0, CurveShape::hold, 0 } };
const std::vector<CurvePoint> kRepeat4 { { 0, 0, CurveShape::hold, 0 }, { 0.25, 0.25, CurveShape::hold, 0 }, { 0.5, 0.5, CurveShape::hold, 0 }, { 0.75, 0.75, CurveShape::hold, 0 } };

/** An instrument that always sounds the same (0.5), as late as it says. */
class Steady final : public juce::AudioPluginInstance
{
public:
    explicit Steady (int latency) : AudioPluginInstance (BusesProperties().withOutput ("Out", juce::AudioChannelSet::stereo(), true)) { setLatencySamples (latency); }
    const juce::String getName() const override { return "Steady"; }
    void fillInPluginDescription (juce::PluginDescription& d) const override { d.name = "Steady"; d.isInstrument = true; }
    void prepareToPlay (double, int) override {}
    void releaseResources() override {}
    void processBlock (juce::AudioBuffer<float>& b, juce::MidiBuffer&) override
    {
        for (int c = 0; c < b.getNumChannels(); ++c)
            juce::FloatVectorOperations::fill (b.getWritePointer (c), 0.5f, b.getNumSamples());
    }
    using AudioPluginInstance::processBlock;
    double getTailLengthSeconds() const override { return 0; }
    bool acceptsMidi() const override { return true; }
    bool producesMidi() const override { return false; }
    juce::AudioProcessorEditor* createEditor() override { return nullptr; }
    bool hasEditor() const override { return false; }
    int getNumPrograms() override { return 1; }
    int getCurrentProgram() override { return 0; }
    void setCurrentProgram (int) override {}
    const juce::String getProgramName (int) override { return {}; }
    void changeProgramName (int, const juce::String&) override {}
    void getStateInformation (juce::MemoryBlock&) override {}
    void setStateInformation (const void*, int) override {}
};

/** Where the first drop under half of the level it had is, from `from` on. */
int dropAfter (const juce::AudioBuffer<float>& b, int from)
{
    const float half = std::abs (b.getSample (0, from)) / 2;
    for (int i = from; i < b.getNumSamples(); ++i)
        if (std::abs (b.getSample (0, i)) < half)
            return i;
    return -1;
}
} // namespace

int curvesSelfTest()
{
    auto fail = [] (int code, const juce::String& why) {
        std::cout << "FAIL curves: " << why << std::endl;
        return code;
    };

    // The drawing itself: its points, its shapes, its jumps and its seam.
    {
        const auto draw = [] (std::initializer_list<CurvePoint> points) { return Curve (std::vector<CurvePoint> (points)); };
        const auto ramp = draw ({ { 0, 0 }, { 1, 1 } }), one = draw ({ { 0.5, 0.3 } }), seam = draw ({ { 0.25, 0 }, { 0.75, 1 } });
        const auto bent = draw ({ { 0, 0, CurveShape::curve, 40 }, { 1, 1 } }), fast = draw ({ { 0, 0, CurveShape::curve, -40 }, { 1, 1 } }), s = draw ({ { 0, 0, CurveShape::s, 30 }, { 1, 1 } });
        const auto stairs = draw ({ { 0, 0, CurveShape::stairs, 5 }, { 1, 1 } }), pulse = draw ({ { 0, 0.2, CurveShape::pulse, 4 }, { 1, 0.8 } }), wave = draw ({ { 0, 0, CurveShape::wave, 2 }, { 1, 1 } });
        const Curve gate (kGate);
        auto same = [] (double a, double b) { return std::abs (a - b) < 1e-6; };
        const bool ok = same (ramp.at (0.3), 0.3) && same (ramp.end(), 1) && same (gate.at (0.4999), 1) && same (gate.at (0.5), 0) && same (gate.end(), 0) && same (one.at (0), 0.3) && same (one.at (0.9), 0.3)
                        && bent.at (0.5) < 0.05 && same (bent.at (0.5) + fast.at (0.5), 1) && same (s.at (0.5), 0.5) && same (s.at (0.2) + s.at (0.8), 1) && s.at (0.2) < 0.1
                        && same (stairs.at (0.1), 0) && same (stairs.at (0.5), 0.5) && same (stairs.at (0.95), 1) && same (pulse.at (0.05), 0.2) && same (pulse.at (0.2), 0.8) && same (wave.at (1.0 / 3), 1) && same (wave.at (2.0 / 3), 0)
                        && same (seam.at (0), 0.5) && same (seam.at (0.125), 0.25) && same (seam.at (0.875), 0.75);
        if (! ok)
            return fail (120, "the drawing");
    }

    const auto in = noise (4 * kBar);

    // Volume: a gate every eighth. Open when the hit arrives, shut when it closes, on every one, and
    // the same whatever the size of the blocks (an export and the playback).
    {
        Setup s;
        s.points[mVolume] = kGate;
        s.params = { { "volumeEvery", 5 } };
        const auto out = through (in, s);
        double opened = 0, shut = -200;
        for (int k = 1; k < 32; ++k)
        {
            const int at = k * kBeat / 2;
            opened = juce::jmax (opened, std::abs (rmsDb (out, at, at + 200) - rmsDb (in, at, at + 200)));
            shut = juce::jmax (shut, rmsDb (out, at + kBeat / 4 + 200, at + kBeat / 2 - kAhead));
        }
        s.block = 77;
        const auto otherBlocks = through (in, s);
        const double apart = furthest (out, 0, otherBlocks, 0, (int) in.size());
        std::cout << "curves, gate at 1/8: open within " << opened << " dB from its first sample, shut at " << shut << " dB; other block sizes differ by " << apart << std::endl;
        if (opened > 0.5 || shut > -60 || apart > 1e-6)
            return fail (121, "the gate");
    }

    // Its amount and its length are automated: nothing at 0 %, and from 1/8 to 1/16 on the grid.
    {
        Setup s;
        s.points[mVolume] = kGate;
        s.params = { { "volumeEvery", 5 }, { "volumeAmount", 0 } };
        s.moves = { { kBar, "volumeAmount", 50 }, { 2 * kBar, "volumeAmount", 100 }, { 3 * kBar, "volumeEvery", 4.3 }, { 3 * kBar + 32, "volumeEvery", 3 } };
        const auto out = through (in, s);
        const double untouched = furthest (out, 0, in, 0, kBar);
        const double halved = rmsDb (out, kBar + kBeat / 4 + 400, kBar + kBeat / 2 - 400) - rmsDb (in, kBar + kBeat / 4 + 400, kBar + kBeat / 2 - 400);
        const double sixteenth = rmsDb (out, 3 * kBar + kBeat / 4 + 10, 3 * kBar + kBeat / 4 + 2800) - rmsDb (in, 3 * kBar + kBeat / 4 + 10, 3 * kBar + kBeat / 4 + 2800);
        const double between = rmsDb (out, 3 * kBar + kBeat / 8 + 300, 3 * kBar + kBeat / 4 - 200);
        std::cout << "curves, automated: at 0 % differs by " << untouched << ", at 50 % " << halved << " dB, then a gate at 1/16 " << sixteenth << " dB and " << between << " dB" << std::endl;
        if (untouched > 0 || std::abs (halved + 6.02) > 0.1 || std::abs (sixteenth) > 0.1 || between > -60)
            return fail (122, "the automation");
    }

    // Time: the first quarter four times, half speed, backwards, a tape that stops; and untouched
    // wherever the curve is at 0 or its amount is.
    {
        Setup s;
        s.points[mTime] = kRepeat4;
        const auto four = through (in, s);
        double repeats = furthest (four, kBar, in, kBar, kBeat - kAhead);
        for (int k = 1; k < 4; ++k)
            repeats = juce::jmax (repeats, furthest (four, kBar + k * kBeat, in, kBar, kBeat - kAhead));

        const auto tone = sine (4 * kBar, 200);
        s.points[mTime] = { { 0, 0 }, { 1, 0.5 } };
        const auto half = through (tone, s);
        double slow = 0;
        for (int i = 1000; i < kBar - 1000; ++i)
            slow = juce::jmax (slow, std::abs (half[(size_t) (kBar + i)] - 0.5 * std::sin (juce::MathConstants<double>::twoPi * 200 * (kBar + i / 2.0) / kRate)));

        s.points[mTime] = { { 0, 0 }, { 1, 2 } };
        const auto back = through (in, s);
        double reversed = 0;
        for (int i = 1000; i < kBar - 1000; ++i)
            reversed = juce::jmax (reversed, std::abs ((double) back[(size_t) (2 * kBar + i)] - in[(size_t) (2 * kBar - i)]));

        s.points[mTime] = { { 0, 0, CurveShape::curve, 14 }, { 1, 0.5 } };
        s.params = { { "timeAmount", 0 } };
        s.moves = { { 2 * kBar, "timeAmount", 100 }, { 3 * kBar, "timeAmount", 0 } };
        const auto stop = through (tone, s);
        auto crossings = [&] (int from, int to) {
            int n = 0;
            for (int i = from + 1; i < to; ++i)
                n += (stop[(size_t) i - 1] < 0) != (stop[(size_t) i] < 0);
            return n;
        };
        const int first = crossings (2 * kBar, 2 * kBar + 9600), last = crossings (3 * kBar - 9600, 3 * kBar - kAhead);
        const double outside = juce::jmax (furthest (stop, 0, tone, 0, 2 * kBar), furthest (stop, 3 * kBar + 1000, tone, 3 * kBar + 1000, kBar - 1000));
        std::cout << "curves, time: repeats differ by " << repeats << ", half speed by " << slow << ", backwards by " << reversed << "; the tape stop goes from " << first << " to " << last
                  << " crossings, and outside it the sound differs by " << outside << std::endl;
        if (repeats > 1e-6 || slow > 0.002 || reversed > 1e-6 || first < 70 || last > 12 || outside > 0)
            return fail (123, "the time");
    }

    // No clicks: a low tone cut, repeated and swept never jumps more than a soft edge does.
    {
        const auto tone = sine (4 * kBar, 110);
        const double plain = 0.5 * juce::MathConstants<double>::twoPi * 110 / kRate;
        auto jump = [&] (const Setup& s) {
            const auto out = through (tone, s);
            double most = 0;
            for (size_t i = 1; i < out.size(); ++i)
                most = juce::jmax (most, std::abs ((double) out[i] - out[i - 1]));
            return most;
        };
        Setup gate, repeat, tape;
        gate.points[mVolume] = kGate;
        gate.params = { { "volumeEvery", 1 } };
        repeat.points[mTime] = kRepeat4;
        repeat.params = { { "timeEvery", 7 } };
        tape.points[mTime] = { { 0, 0 }, { 1, 0.5 } };
        tape.params = { { "timeEvery", 8 } };
        const double a = jump (gate), b = jump (repeat), c = jump (tape);
        std::cout << "curves, largest step of a 110 Hz tone (" << plain << " by itself): gate " << a << ", repeats " << b << ", half speed " << c << std::endl;
        if (juce::jmax (a, b, c) > 0.03)
            return fail (124, "a click");
    }

    // The filter: shut it takes the highs away, open it leaves the sound nearly as it was, and at its
    // limits it neither blows up nor stops.
    {
        Setup s;
        s.points[mFilter] = { { 0, 0, CurveShape::hold, 0 }, { 0.5, 1, CurveShape::hold, 0 } };
        const auto high = sine (2 * kBar, 3000), low = sine (2 * kBar, 60);
        const auto h = through (high, s), l = through (low, s);
        const double shut = rmsDb (h, kBar + 2000, kBar + kBar / 2 - 2000) - rmsDb (high, 0, kBar), open = rmsDb (h, kBar + kBar / 2 + 2000, 2 * kBar - 2000) - rmsDb (high, 0, kBar);
        const double openLow = rmsDb (l, kBar + kBar / 2 + 2000, 2 * kBar - 2000) - rmsDb (low, 0, kBar);
        s.params = { { "filterType", 1 }, { "filterFrom", 16000 }, { "filterTo", 20 } };
        const double highPass = rmsDb (through (high, s), kBar + kBar / 2 + 2000, 2 * kBar - 2000) - rmsDb (high, 0, kBar);
        const double highPassShut = rmsDb (through (low, s), kBar + 2000, kBar + kBar / 2 - 2000) - rmsDb (low, 0, kBar);
        bool sane = true;
        for (int type = 0; type < 3; ++type)
            for (double drive : { 0.0, 24.0 })
                for (double resonance : { 0.0, 100.0 })
                {
                    Setup hard;
                    hard.points[mFilter] = { { 0, 0, CurveShape::wave, 16 }, { 1, 1 } };
                    hard.params = { { "filterType", type }, { "filterFrom", 20 }, { "filterTo", 20000 }, { "filterDrive", drive }, { "filterResonance", resonance }, { "filterEvery", 8 } };
                    auto loud = in;
                    for (auto& v : loud)
                        v *= 4.0f;
                    for (float v : through (loud, hard))
                        sane = sane && std::isfinite (v) && std::abs (v) < 12.0f;
                }
        std::cout << "curves, filter: 3 kHz shut " << shut << " dB and open " << open << " dB, 60 Hz open " << openLow << " dB; high-pass " << highPass << " dB open, 60 Hz shut " << highPassShut << " dB; "
                  << (sane ? "sane" : "NOT sane") << " at its limits" << std::endl;
        if (shut > -40 || std::abs (open) > 1.5 || std::abs (openLow) > 1.5 || std::abs (highPass) > 1.5 || highPassShut > -30 || ! sane)
            return fail (125, "the filter");
    }

    // With notes: untouched until the first, then drawn once from each, only for the pitch asked.
    {
        Onsets notes;
        notes.add ({ kBeat + 1234, 36 });
        notes.add ({ kBeat + 5000, 38 });
        notes.add ({ 3 * kBeat + 777, 36 });
        Setup s;
        s.points[mVolume] = { { 0, 0 }, { 1, 1 } };
        s.params = { { "volumeEvery", 8 } };
        s.onsets = &notes;
        s.pitch = 36;
        const Signal ones ((size_t) kBar * 2, 1.0f);
        const auto once = through (ones, s);
        const double before = furthest (once, 0, ones, 0, kBeat + 1234 - kAhead), at = once[kBeat + 1234], half = once[kBeat + 1234 + kBeat / 2], done = furthest (once, 2 * kBeat + 1600, ones, 0, kBeat - 1200);
        const double again = once[3 * kBeat + 777];
        s.params.push_back ({ "repeat", 1 });
        const double repeating = through (ones, s)[2 * kBeat + 1234];
        std::cout << "curves, notes: " << before << " before the first, " << at << " on it, " << half << " halfway, " << done << " from whole when it is drawn, " << again << " on the next; repeating " << repeating << std::endl;
        if (before > 0 || at > 0.06 || std::abs (half - 0.5) > 0.02 || done > 0.01 || again > 0.06 || repeating > 0.06)
            return fail (126, "the notes");
    }

    // In the engine: wherever it is (after a late instrument, after a limiter, on a bus, on the
    // master), its edges fall on the song. A second, later track makes the first one wait.
    for (int where = 0; where < 4; ++where)
    {
        Engine engine;
        engine.prepareOffline (kRate, 480);
        engine.loadInstance (0, std::make_unique<Steady> (1000));
        engine.loadInstance (1, std::make_unique<Steady> (3000));
        engine.setMix (1, 0.0, 0.0);
        engine.setMix (0, 1.0, 0.0);
        engine.setMasterGain (1.0);
        Engine::Route toBus;
        toBus.out = 0;
        engine.setRouting ({ { 0, toBus } }, { { 0, Engine::Route {} } }, { 0 }, -1);
        const Engine::InsertSpec limiter { "x1", "limiter", "", false, {} };
        Engine::InsertSpec curves { "x2", "curves", "", false, { { "volumeEvery", 8 } } };
        curves.curves[mVolume] = kGate;
        using Links = std::vector<Engine::InsertSpec>;
        const Links both { limiter, curves };
        engine.setChain (0, where == 0 ? Links { curves } : where == 1 ? both : Links { limiter });
        engine.setChain (Engine::kBusChain, where == 2 ? both : Links {});
        if (where == 3)
            engine.setChain (-1, both);
        engine.scheduleTransport (0.0, { true, 0.0, 120.0, 4, 4, 0.0 });
        juce::AudioBuffer<float> b (2, kBar);
        b.clear();
        engine.renderOffline (b);
        // The gate shuts at half of each beat; it reaches the output as late as everything does.
        const int expected = 2 * kBeat + kBeat / 2 + engine.pluginLatency(), found = dropAfter (b, 2 * kBeat + engine.pluginLatency() + 1000);
        std::cout << "curves, in the engine (" << (where == 0 ? "after a late instrument" : where == 1 ? "after a limiter" : where == 2 ? "on a bus" : "on the master") << "): shuts at " << found - expected << " samples from its place" << std::endl;
        if (found < 0 || found > expected || found < expected - kAhead)
            return fail (127, "its place in the song");
    }

    // And with the notes of another track, on the late strip: the beat of the kick, not the clock's.
    {
        Engine engine;
        engine.prepareOffline (kRate, 480);
        engine.loadInstance (0, std::make_unique<Steady> (1000));
        engine.loadInstance (1, std::make_unique<Steady> (0));
        engine.setMix (0, 1.0, 0.0);
        engine.setMix (1, 0.0, 0.0);
        Engine::InsertSpec curves { "x2", "curves", "", false, { { "volumeEvery", 8 } } };
        curves.curves[mVolume] = { { 0, 0, CurveShape::hold, 0 }, { 0.5, 1, CurveShape::hold, 0 } };
        curves.keyStrip = 1;
        curves.keyNote = 36;
        engine.setChain (0, { curves });
        engine.scheduleTransport (0.0, { true, 0.0, 120.0, 4, 4, 0.0 });
        engine.scheduleAt (20000, 1, juce::MidiMessage::noteOn (1, 40, (juce::uint8) 100));
        engine.scheduleAt (30011, 1, juce::MidiMessage::noteOn (1, 36, (juce::uint8) 100));
        juce::AudioBuffer<float> b (2, kBar);
        b.clear();
        engine.renderOffline (b);
        const int found = dropAfter (b, 15000), expected = 30011 + engine.pluginLatency();
        std::cout << "curves, in the engine with a kick: drops " << found - expected << " samples from it" << std::endl;
        if (found < 0 || found > expected || found < expected - kAhead)
            return fail (128, "the kick");
    }

    // FX4: the picture behind the curve: a gate every beat, seen where it is shut and where it is
    // open; and nothing is kept until someone looks.
    {
        Engine engine;
        engine.prepareOffline (kRate, 480);
        engine.loadInstance (0, std::make_unique<Steady> (0));
        engine.setMix (0, 1.0, 0.0);
        Engine::InsertSpec curves { "x2", "curves", "", false, { { "volumeEvery", 8 } } };
        curves.curves[mVolume] = { { 0, 1, CurveShape::hold, 0 }, { 0.5, 0, CurveShape::hold, 0 } };
        engine.setChain (0, { curves });
        engine.scheduleTransport (0.0, { true, 0.0, 120.0, 4, 4, 0.0 });
        juce::AudioBuffer<float> b (2, kBar / 2);
        b.clear();
        engine.renderOffline (b);
        const auto before = engine.insertCurveSlices ("x2").size();
        b.clear();
        engine.renderOffline (b);
        const auto seen = engine.insertCurveSlices ("x2");
        int wrong = 0, open = 0, shut = 0;
        for (const auto& s : seen)
        {
            const float x = s.at[mVolume];
            if (s.in < 0.1f || s.at[mTime] >= 0 || s.at[mDistortion] >= 0 || s.at[mFilter] >= 0)
                ++wrong;
            else if (x > 0.05f && x < 0.44f)
                ++(s.out > 0.9f * s.in ? open : wrong);
            else if (x > 0.52f && x < 0.93f)
                ++(s.out < 0.02f * s.in ? shut : wrong);
        }
        std::cout << "curves, its picture: " << before << " moments before anyone looks, " << seen.size() << " after; " << open << " open, " << shut << " shut, " << wrong << " wrong" << std::endl;
        if (before != 0 || seen.size() < (size_t) (kBar / 2 / CurveSlice::kSamples) - 2 || wrong > 0 || open < 100 || shut < 100)
            return fail (129, "the picture behind the curve");
    }

    // FX5, the distortion: clean at the bottom of its curve, as loud as it came at the top, and the
    // same with any block size.
    {
        Setup s;
        s.points[mDistortion] = { { 0, 0, CurveShape::hold, 0 }, { 0.5, 1, CurveShape::hold, 0 } };
        double flattest = 0, worst = 0, dirt = -200, folded = -200, least = 1e9, clean = 0;
        for (const double hz : { 50.0, 1000.0, 10000.0, 16000.0 })
        {
            const auto x = sine (kBar, hz), y = through (x, s);
            flattest = juce::jmax (flattest, std::abs (toneDb (y, 9600, 24000, hz) - toneDb (x, 9600, 24000, hz)));
        }
        const double turn = juce::MathConstants<double>::twoPi * 100 / kRate;
        const auto low = sine (kBar, 100), after = through (low, s);
        // How late it leaves (the filters of the four times rate), read off a slow tone.
        double re = 0, im = 0;
        for (int i = 9600; i < 33600; ++i)
        {
            re += after[(size_t) i] * std::sin (turn * i);
            im -= after[(size_t) i] * std::cos (turn * i);
        }
        const double late = std::atan2 (im, re) / turn;
        for (int type = 0; type < 4; ++type)
        {
            s.params = { { "distortionType", type }, { "distortionDrive", 24 } };
            juce::Random random (3);
            Signal usual ((size_t) kBar);
            for (auto& v : usual)
                v = (float) (std::sqrt (-2 * std::log (1.0 - random.nextDouble())) * std::cos (juce::MathConstants<double>::twoPi * random.nextDouble()));
            // As music, most of it low: under 1 kHz, at -18 dBFS.
            Biquad dull;
            dull.highCut (kRate, 1000);
            dull.process (usual.data(), 0, kBar);
            const float to = (float) std::pow (10.0, (20 * std::log10 (0.125) - rmsDb (usual, 0, kBar)) / 20);
            for (auto& v : usual)
                v *= to;
            const auto y = through (usual, s);
            worst = juce::jmax (worst, std::abs (rmsDb (y, 60000, 90000) - rmsDb (usual, 60000, 90000)));
            const auto tone = sine (kBar, 1000), bent = through (tone, s);
            dirt = juce::jmax (dirt, toneDb (bent, 9600, 24000, 3000), toneDb (bent, 9600, 24000, 2000));
            clean = juce::jmax (clean, std::abs (toneDb (bent, 9600, 24000, 1000) - toneDb (tone, 9600, 24000, 1000)));
            least = juce::jmin (least, juce::jmax (toneDb (bent, 60000, 24000, 3000), toneDb (bent, 60000, 24000, 2000)));
            auto other = s;
            other.block = 131;
            if (furthest (y, 0, through (usual, other), 0, kBar) > 1e-6)
                return fail (140, "the distortion with other blocks");
        }
        // Quiet or loud, a tone or a hit after silence: as loud as it came, and as dirty.
        double off = 0, least3 = 0, most3 = -200, attack = 0;
        for (int type = 0; type < 4; ++type)
            for (const double drive : { 12.0, 24.0, 36.0 })
                for (const double db : { -60.0, -40.0, -18.0, -3.0 })
                {
                    auto t = s;
                    t.points[mDistortion] = { { 0, 1, CurveShape::hold, 0 } };
                    t.params = { { "distortionType", type }, { "distortionDrive", drive } };
                    auto x = sine (kBar, 500);
                    const double whole = toneDb (x, 0, 48000, 500);
                    for (auto& v : x)
                        v *= (float) std::pow (10.0, (db + 20 * std::log10 (std::sqrt (2.0)) - whole) / 20);
                    const auto y = through (x, t);
                    off = juce::jmax (off, std::abs (rmsDb (y, 48000, 96000) - rmsDb (x, 48000, 96000)));
                    if (type == 0 && drive > 20 && drive < 30)
                    {
                        const double third = toneDb (y, 48000, 24000, 1500) - toneDb (y, 48000, 24000, 500);
                        least3 = juce::jmin (least3, third);
                        most3 = juce::jmax (most3, third);
                    }
                    Signal hit (x.size(), 0.0f);
                    for (int i = 24000; i < 26400; ++i)
                        hit[(size_t) i] = x[(size_t) i];
                    const auto struck = through (hit, t);
                    if (type != 3)
                        attack = juce::jmin (attack, rmsDb (struck, 24004, 24100) - rmsDb (hit, 24000, 24096));
                }
        std::cout << "curves, distortion: from -60 to -3 dBFS, " << off << " dB at most from the level it came with, third harmonic from " << least3 << " to " << most3 << " dB; the attack of a hit loses " << -attack << " dB at most" << std::endl;
const auto deep = sine (kBar, 45);        auto t = s;
        t.points[mDistortion] = { { 0, 1, CurveShape::hold, 0 } };
        t.params = { { "distortionDrive", 24 } };
        const double sub = rmsDb (through (deep, t), 48000, 96000) - rmsDb (deep, 48000, 96000);
        std::cout << "curves, distortion: 45 Hz leaves " << sub << " dB from the level it came with" << std::endl;
        // Every 6 dB of push is heard: how much there is that did not come in, against what did.
        std::array<double, 7> dirty {};
        std::cout << "curves, distortion: what it adds at each push, dB:";
        for (int k = 1; k < 7; ++k)
        {
            t.params = { { "distortionDrive", 6.0 * k } };
            const auto y = through (sine (kBar, 100), t);
            double sum = 0;
            for (int h = 2; h < 20; ++h)
                sum += std::pow (10.0, toneDb (y, 48000, 48000, 100.0 * h) / 10);
            dirty[(size_t) k] = 10 * std::log10 (sum) - toneDb (y, 48000, 48000, 100);
            std::cout << " " << 6 * k << ": " << dirty[(size_t) k];
        }
        std::cout << std::endl;
        if (dirty[1] < -35 || dirty[2] < -20 || dirty[3] < dirty[2] || dirty[4] < dirty[3])
            return fail (142, "how much it distorts");
        // A synth bass is already full of harmonics: at the same level, it must still change up there.
        Signal saw ((size_t) kBar, 0.0f);
        for (int h = 1; h < 60; ++h)
            for (int i = 0; i < kBar; ++i)
                saw[(size_t) i] += (float) (0.05 / std::pow (h, 1.4) * std::sin (juce::MathConstants<double>::twoPi * 60 * h * i / kRate));
        const auto above = [] (const Signal& x)
        {
            double sum = 0;
            for (int h = 17; h < 60; ++h)
                sum += std::pow (10.0, toneDb (x, 48000, 48000, 60.0 * h) / 10);
            return 10 * std::log10 (sum);
        };
        std::array<double, 4> more {};
        for (int type = 0; type < 4; ++type)
        {
            t.params = { { "distortionType", type }, { "distortionDrive", 24 } };
            more[(size_t) type] = above (through (saw, t)) - above (saw);
        }
        std::cout << "curves, distortion: a synth bass gets over 1 kHz " << more[0] << " dB (soft), " << more[1] << " (hard), " << more[2] << " (fold), " << more[3] << " (rectify)" << std::endl;
        if (more[0] < 2 || more[1] < 4 || more[2] < 4 || more[3] < 4)
            return fail (142, "a distortion that is not heard");
        if (off > 2 || most3 - least3 > 1 || attack < -6 || std::abs (sub) > 1)
            return fail (142, "the distortion at other levels");
        // What folds back under 20 kHz from 5 kHz pushed 24 dB: nothing should be at 1, 2, 3 kHz.
        s.params = { { "distortionDrive", 24 } };
        const auto high = through (sine (kBar, 5000), s);
        for (const double hz : { 1000.0, 2000.0, 3000.0, 4000.0, 7000.0, 9000.0 })
            folded = juce::jmax (folded, toneDb (high, 60000, 24000, hz));
        // Off, it leaves as late as it says, and exactly as it came.
        {
            auto fx = makeCurves();
            fx->prepare (kRate, 512);
            auto set = fx->makeCurveSet (s.points);
            fx->swapCurveSet (*set);
            Signal l = in, r = in;
            for (int i = 0; i + 131 <= 48000; i += 131)
                fx->process (l.data() + i, r.data() + i, 131, true);
            if (fx->latency() != 4 || furthest (l, 1004, in, 1000, 40000) > 0 || std::abs (late - fx->latency()) > 0.5)
                return fail (140, "the distortion turned off");
        }
        std::cout << "curves, distortion: clean within " << flattest << " dB to 16 kHz, " << late << " samples late; at the top " << worst << " dB from the level it came with, harmonics over " << least << " dB against " << dirt << " dB when clean, folded " << folded << " dB" << std::endl;
        if (flattest > 0.2 || clean > 0.1 || worst > 1.0 || dirt > -90 || least < -30 || folded > -60)
            return fail (140, "the distortion");
    }

    // FX5, the bands: they add back to what came, a module leaves alone what it is not told to
    // touch, and turning one on or off makes no step.
    {
        double flattest = 0;
        Setup s;
        s.points[mVolume] = kGate;
        s.params = { { "volumeEvery", 11 }, { "volumeAmount", 0 }, { "volumeBands", 1 } };
        for (const double hz : { 50.0, 200.0, 800.0, 3000.0, 12000.0 })
        {
            const auto x = sine (kBar, hz);
            flattest = juce::jmax (flattest, std::abs (toneDb (through (x, s), 48000, 24000, hz) - toneDb (x, 48000, 24000, hz)));
        }
        s.params[1].second = 100;
        const double shut = toneDb (through (sine (kBar, 50), s), 60000, 24000, 50) - toneDb (sine (kBar, 50), 60000, 24000, 50);
        const double mid = toneDb (through (sine (kBar, 1000), s), 60000, 24000, 1000) - toneDb (sine (kBar, 1000), 60000, 24000, 1000);
        Setup d;
        d.points[mDistortion] = { { 0, 1, CurveShape::hold, 0 } };
        d.params = { { "distortionBands", 3 } };
        const auto lows = through (sine (kBar, 100), d), highs = through (sine (kBar, 6000), d);
        const double under = toneDb (lows, 60000, 24000, 300) - toneDb (lows, 60000, 24000, 100), over = toneDb (highs, 60000, 24000, 18000) - toneDb (highs, 60000, 24000, 6000);
        Setup t;
        t.points[mVolume] = { { 0, 0.2, CurveShape::hold, 0 } };
        t.moves = { { 30000, "volumeBands", 1 }, { 50000, "volumeBands", 5 }, { 70000, "volumeBands", 0 } };
        const auto tone = sine (kBar, 110);
        const double step = steepest (through (tone, t), 20000, kBar), itself = steepest (tone, 0, kBar);
        std::cout << "curves, bands: together within " << flattest << " dB; the lows shut " << shut << " dB, the mids " << mid << " dB; only the highs distorted: 300 Hz " << under << " dB, 18 kHz " << over << " dB; largest step turning them " << step << " (" << itself << " by itself)" << std::endl;
        if (flattest > 0.1 || shut > -40 || std::abs (mid) > 0.3 || under > -60 || over < -30 || step > 3 * itself)
            return fail (141, "the bands");

        // What all eight cost with their bands apart.
        Setup all;
        const std::vector<CurvePoint> ramp { { 0, 0 }, { 1, 1 } };
        all.points = { kRepeat4, ramp, d.points[mDistortion], ramp, ramp, kGate, ramp, ramp };
        all.params = { { "timeBands", 4 }, { "bitsBands", 3 }, { "distortionBands", 6 }, { "filterBands", 5 }, { "volumeBands", 1 }, { "panBands", 6 } };
        const auto began = juce::Time::getMillisecondCounterHiRes();
        through (in, all);
        std::cout << "curves, all eight in bands: " << (juce::Time::getMillisecondCounterHiRes() - began) / (4000.0 * kBar / kRate) * 100 << " % of a core" << std::endl;
    }

    const auto usualLow = [] (int seed) {
        juce::Random random (seed);
        Signal x ((size_t) kBar * 2);
        for (auto& v : x)
            v = random.nextFloat() - 0.5f;
        Biquad dull;
        dull.highCut (kRate, 2000);
        dull.process (x.data(), 0, (int) x.size());
        return x;
    };
    const auto mixed = [] (const Signal& a, const Signal& b, float ka, float kb) {
        Signal x (a.size());
        for (size_t i = 0; i < x.size(); ++i)
            x[i] = a[i] * ka + b[i] * kb;
        return x;
    };
    const int size2 = kBar * 2;

    // FX5, the bits: exactly as it came at the bottom of its curve, broken at the top at any level,
    // and as loud.
    {
        Setup s;
        s.points[mBits] = { { 0, 0, CurveShape::hold, 0 }, { 0.5, 1, CurveShape::hold, 0 } };
        const auto x = usualLow (5);
        const auto y = through (x, s);
        const double clean = furthest (y, 0, x, 0, kBar / 2 - kAhead);
        double off = 0, least = 100, most = -100;
        Setup top;
        top.points[mBits] = { { 0, 1, CurveShape::hold, 0 } };
        for (const double db : { -60.0, -40.0, -18.0, 0.0 })
        {
            const auto quiet = mixed (x, x, (float) std::pow (10.0, db / 20), 0);
            const auto z = through (quiet, top);
            off = juce::jmax (off, std::abs (rmsDb (z, kBar, size2) - rmsDb (quiet, kBar, size2)));
            const double broken = rmsDb (mixed (z, quiet, 1, -1), kBar, size2) - rmsDb (quiet, kBar, size2);
            least = juce::jmin (least, broken);
            most = juce::jmax (most, broken);
        }
        auto other = s;
        other.block = 131;
        const double apart = furthest (y, 0, through (x, other), 0, size2);
        const Signal nothing ((size_t) kBar, 0.0f);
        const double silent = steepest (through (nothing, top), 0, kBar);
        std::cout << "curves, bits: clean differs by " << clean << "; at the top it changes " << least << " to " << most << " dB of the sound, " << off << " dB at most from its level; other blocks " << apart << ", silence " << silent << std::endl;
        if (clean > 0 || off > 0.5 || least < -8 || most - least > 1 || apart > 1e-6 || silent > 0)
            return fail (143, "the bits");
    }

    // FX5, the noise: as loud as the sound says at any level, of the colour asked, silent with
    // silence, gone soon after a hit, and the same every time.
    {
        Setup s;
        s.points[mNoise] = { { 0, 0, CurveShape::hold, 0 }, { 0.5, 1, CurveShape::hold, 0 } };
        s.params = { { "noiseBands", 0 }, { "noiseAmount", 100 } };
        const auto x = usualLow (6);
        const auto [l, r] = throughBoth (x, x, s);
        const double clean = furthest (l, 0, x, 0, kBar / 2 - kAhead);
        double off = 0, below = -200, apart = 0;
        for (const double db : { -50.0, -18.0, 0.0 })
            for (const double follows : { 0.0, 1.0 })
                for (const double from : { 300.0, 1500.0, 6000.0 })
                {
                    Setup top;
                    top.points[mNoise] = { { 0, 1, CurveShape::hold, 0 } };
                    top.params = { { "noiseBands", 0 }, { "noiseAmount", 100 }, { "noiseFollows", follows }, { "noiseFrom", from } };
                    const auto tone = mixed (sine (size2, 100), x, (float) std::pow (10.0, db / 20), 0);
                    const auto [tl, tr] = throughBoth (tone, tone, top);
                    const auto hiss = mixed (tl, tone, 1, -1), hissRight = mixed (tr, tone, 1, -1);
                    // At the top, 3.5 dB over the sound (its level is counted a little high between hits).
                    off = juce::jmax (off, std::abs (rmsDb (hiss, kBar, size2) - rmsDb (tone, kBar, size2) - 3.5));
                    double both = 0;
                    for (int i = kBar; i < size2; ++i)
                        both += (double) hiss[(size_t) i] * hissRight[(size_t) i];
                    apart = juce::jmax (apart, std::abs (both / kBar) / std::pow (10.0, rmsDb (hiss, kBar, size2) / 10));
                    Biquad under;
                    under.highCut (kRate, 100);
                    auto low = hiss;
                    under.process (low.data(), 0, size2);
                    if (from > 1000)
                        below = juce::jmax (below, rmsDb (low, kBar, size2) - rmsDb (hiss, kBar, size2));
                }
        const Signal nothing ((size_t) kBar, 0.0f);
        Setup top;
        top.points[mNoise] = { { 0, 1, CurveShape::hold, 0 } };
        const double silent = steepest (through (nothing, top), 0, kBar);
        Signal hit ((size_t) kBar, 0.0f);
        for (int i = 24000; i < 26400; ++i)
            hit[(size_t) i] = 0.5f * (float) std::sin (0.2 * i);
        const auto struck = through (hit, top);
        const double during = rmsDb (struck, 24000, 26400), later = rmsDb (struck, 24000 + 24000, 24000 + 26400);
        auto other = s;
        other.block = 131;
        const double again = furthest (l, 0, through (x, other), 0, size2);
        std::cout << "curves, noise: clean differs by " << clean << "; at the top within " << off << " dB of where the sound puts it, " << below << " dB of it under 100 Hz, the sides alike " << apart << "; silence " << silent << "; half a second after a hit, " << later - during << " dB; other blocks " << again << std::endl;
        if (clean > 0 || off > 1 || below > -30 || apart > 0.1 || silent > 0 || later - during > -30 || again > 1e-6)
            return fail (144, "the noise");
    }

    // FX5, the width: one sound at the bottom, as it came in the middle, wide at the top, even
    // between the sides, and in mono always what it was.
    {
        Setup s;
        s.points[mWidth] = { { 0, 0, CurveShape::hold, 0 }, { 0.25, 0.5, CurveShape::hold, 0 }, { 0.5, 1, CurveShape::hold, 0 } };
        s.params = { { "widthEvery", 12 }, { "widthBands", 0 } };
        const auto a = usualLow (8), b = mixed (a, usualLow (9), 0.8f, 0.6f);
        const auto [l, r] = throughBoth (a, b, s);
        const auto side = mixed (l, r, 0.5f, -0.5f), centre = mixed (l, r, 0.5f, 0.5f);
        const double one = furthest (l, 1000, r, 1000, kBar / 2 - 2000), same = juce::jmax (furthest (l, kBar / 2 + 1000, a, kBar / 2 + 1000, kBar / 2 - 2000), furthest (r, kBar / 2 + 1000, b, kBar / 2 + 1000, kBar / 2 - 2000));
        const double mono = furthest (centre, 0, mixed (a, b, 0.5f, 0.5f), 0, size2);
        // A chord, the same on both sides: what leans most, as each note goes its own way.
        double lean = 0, wide = 100;
        Setup top;
        top.points[mWidth] = { { 0, 1, CurveShape::hold, 0 } };
        for (const double root : { 185.0, 220.0, 246.9, 293.7, 440.0 })
            for (const double third : { 1.2, 1.26 })
            {
                const auto chord = mixed (mixed (sine (size2, root), sine (size2, root * third), 0.5f, 0.5f), sine (size2, root * 1.5), 1, 0.4f);
                const auto [cl, cr] = throughBoth (chord, chord, top);
                lean = juce::jmax (lean, std::abs (rmsDb (cl, kBar, size2) - rmsDb (cr, kBar, size2)));
                wide = juce::jmin (wide, rmsDb (mixed (cl, cr, 0.5f, -0.5f), kBar, size2) - rmsDb (mixed (cl, cr, 0.5f, 0.5f), kBar, size2));
            }
        auto other = s;
        other.block = 131;
        const double apart = furthest (l, 0, throughBoth (a, b, other).first, 0, size2);
        std::cout << "curves, width: at the bottom the sides differ by " << one << ", in the middle it differs by " << same << ", in mono by " << mono << "; at the top the sides are " << rmsDb (side, kBar + 2000, size2) - rmsDb (centre, kBar + 2000, size2) << " dB from the centre, " << wide << " in the narrowest chord; it leans " << lean << " dB at most; other blocks " << apart << std::endl;
        if (one > 1e-6 || same > 0 || mono > 1e-6 || wide < -10 || lean > 1.0 || apart > 1e-6)
            return fail (145, "the width");
    }

    // FX5, the pan: all of it on one side, on the other, and in the middle exactly as it came;
    // always the same power, and no step.
    {
        Setup s;
        s.points[mPan] = { { 0, 0, CurveShape::hold, 0 }, { 0.25, 1, CurveShape::hold, 0 }, { 0.5, 0.5, CurveShape::hold, 0 }, { 0.75, 0.25, CurveShape::hold, 0 } };
        const auto x = usualLow (10);
        const auto [l, r] = throughBoth (x, x, s);
        const int q = kBar / 4;
        const double left = rmsDb (r, 1000, q - 1000), right = rmsDb (l, q + 1000, 2 * q - 1000), middle = juce::jmax (furthest (l, 2 * q + 1000, x, 2 * q + 1000, q - 2000), furthest (r, 2 * q + 1000, x, 2 * q + 1000, q - 2000));
        double power = 0;
        for (int k = 0; k < 4; ++k)
        {
            const int from = k * q + 1000, to = (k + 1) * q - 1000;
            const double now = 10 * std::log10 ((std::pow (10.0, rmsDb (l, from, to) / 10) + std::pow (10.0, rmsDb (r, from, to) / 10)) / 2);
            power = juce::jmax (power, std::abs (now - rmsDb (x, from, to)));
        }
        const auto tone = sine (size2, 110);
        const double step = steepest (through (tone, s), 1000, size2);
        std::cout << "curves, pan: the other side at " << juce::jmax (left, right) << " dB, the middle differs by " << middle << ", its power by " << power << " dB; largest step " << step << std::endl;
        if (left > -100 || right > -100 || middle > 0 || power > 0.01 || step > 0.03)
            return fail (146, "the pan");
    }
    return 0;
}
} // namespace fh
