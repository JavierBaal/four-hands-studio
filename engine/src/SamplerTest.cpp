// Four Hands Engine: tests of the sampler (SA1; docs/audio-engine.md, 23). Codes 150 to 159, part
// of --selftest; alone, --sampler-test. And --sampler-render, to hear it without the app.
#include "SamplerTest.h"
#include "Engine.h"
#include "Sampler.h"

#include <iostream>
#include <string>

namespace fh
{
namespace
{
using sampler::Sound;
constexpr double kRate = 48000, kTurn = 2 * juce::MathConstants<double>::pi;

struct Heard
{
    std::vector<float> l, r;
    double db (double from, double to) const
    {
        double sum = 0;
        const auto a = (size_t) (from * kRate), b = std::min (l.size(), (size_t) (to * kRate));
        for (size_t i = a; i < b; ++i)
            sum += 0.5 * ((double) l[i] * l[i] + (double) r[i] * r[i]);
        return 10 * std::log10 (sum / (double) std::max<size_t> (1, b - a) + 1e-14);
    }
    /** The biggest step from a sample to the next: a click is one. */
    double step (double from = 0, double to = 1e9) const
    {
        double most = 0;
        for (size_t i = (size_t) (from * kRate) + 1; i < l.size() && (double) i < to * kRate; ++i)
            most = std::max (most, (double) std::abs (l[i] - l[i - 1]));
        return most;
    }
    /** How much of one frequency there is (its amplitude) from a moment on, through a window. */
    double amount (double hz, double from, double seconds) const
    {
        double re = 0, im = 0, all = 0;
        const auto a = (size_t) (from * kRate), n = (size_t) (seconds * kRate);
        for (size_t i = 0; i < n && a + i < l.size(); ++i)
        {
            const double w = 0.42 - 0.5 * std::cos (kTurn * (double) i / (double) n) + 0.08 * std::cos (2 * kTurn * (double) i / (double) n), p = kTurn * hz * (double) i / kRate;
            re += w * l[a + i] * std::cos (p);
            im += w * l[a + i] * std::sin (p);
            all += w;
        }
        return 2 * std::hypot (re, im) / all;
    }
    /** The frequency near `hz` it has most of. */
    double pitch (double hz, double from, double seconds) const
    {
        double best = hz, wide = hz * 0.02;
        for (int turn = 0; turn < 12; ++turn, wide /= 3)
        {
            double most = -1;
            const double middle = best;
            for (int i = -4; i <= 4; ++i)
                if (const double x = middle + wide * i / 4, a = amount (x, from, seconds); a > most)
                {
                    most = a;
                    best = x;
                }
        }
        return best;
    }
};

std::shared_ptr<const Sound> made (double seconds, const std::function<double (double)>& wave, double rate = kRate)
{
    std::vector<float> x ((size_t) (seconds * rate));
    for (size_t i = 0; i < x.size(); ++i)
        x[i] = (float) wave ((double) i / rate);
    auto other = x;
    return std::make_shared<const Sound> (std::move (x), std::move (other), rate);
}
std::shared_ptr<const Sound> sine (double hz, double seconds, double rate = kRate)
{
    return made (seconds, [hz] (double t) { return 0.5 * std::sin (kTurn * hz * t); }, rate);
}
std::shared_ptr<const Sound> noise (double seconds)
{
    juce::Random random (7);
    return made (seconds, [&random] (double) { return random.nextDouble() * 0.6 - 0.3; });
}

/** The instrument in a slot of the engine, played as Four Hands plays it: events in seconds. */
struct Played
{
    Engine engine;
    Sampler* it = nullptr;
    explicit Played (std::shared_ptr<const Sound> sound, std::initializer_list<std::pair<const char*, double>> controls = {}, int block = 480)
    {
        engine.prepareOffline (kRate, block);
        auto fresh = std::make_unique<Sampler>();
        it = fresh.get();
        for (const auto& c : controls)
            it->set (c.first, c.second);
        if (sound != nullptr)
            it->setSound (std::move (sound), {});
        engine.loadInstance (0, std::move (fresh));
    }
    void say (double t, const juce::MidiMessage& m) { engine.scheduleAt (engine.currentPosition() + (juce::int64) std::llround (t * kRate), 0, m); }
    void note (double t, int key, double seconds, int velocity = 127)
    {
        say (t, juce::MidiMessage::noteOn (1, key, (juce::uint8) velocity));
        say (t + seconds, juce::MidiMessage::noteOff (1, key));
    }
    Heard play (double seconds)
    {
        Heard h;
        const int n = (int) (seconds * kRate);
        juce::AudioBuffer<float> out (2, n);
        out.clear();
        engine.renderOffline (out);
        h.l.assign (out.getReadPointer (0), out.getReadPointer (0) + n);
        h.r.assign (out.getReadPointer (1), out.getReadPointer (1) + n);
        return h;
    }
};
double apart (const Heard& a, const Heard& b)
{
    double most = 0;
    for (size_t i = 0; i < std::min (a.l.size(), b.l.size()); ++i)
        most = std::max ({ most, (double) std::abs (a.l[i] - b.l[i]), (double) std::abs (a.r[i] - b.r[i]) });
    return most;
}
double loud (double amplitude) { return 20 * std::log10 (amplitude + 1e-12); }
bool writeWav (const juce::File& file, const Heard& h)
{
    file.deleteFile();
    std::unique_ptr<juce::OutputStream> stream = std::make_unique<juce::FileOutputStream> (file);
    auto writer = juce::WavAudioFormat().createWriterFor (stream, juce::AudioFormatWriterOptions{}.withSampleRate (kRate).withNumChannels (2).withBitsPerSample (24));
    const float* both[] = { h.l.data(), h.r.data() };
    return writer != nullptr && writer->writeFromFloatArrays (both, 2, (int) h.l.size());
}
} // namespace

int samplerSelfTest()
{
    auto fail = [] (int code, const std::string& why) {
        std::cout << "FAIL sampler: " << why << std::endl;
        return code;
    };

    // At its own key it is the file, sample by sample.
    {
        const auto sound = noise (1);
        Played p (sound);
        p.note (0, 60, 2);
        const auto h = p.play (1.2);
        double most = 0;
        for (int i = 200; i < 47000; ++i)
            most = std::max (most, (double) std::abs (h.l[(size_t) i] - sound->mono (i)));
        std::cout << "sampler, at its own key it is " << loud (most) << " dB from the file; past its end, " << h.db (1.05, 1.2) << " dB" << std::endl;
        if (most > 1e-6 || h.db (1.05, 1.2) > -100)
            return fail (150, "at its own key it is not the file");
    }

    // In tune, clean, and shorter as it goes up, whatever the file's rate; what does not fit does not fold back.
    {
        double cents = 0, dirt = -200;
        bool ends = true;
        for (const double fileRate : { 44100.0, 48000.0, 96000.0 })
            for (const int up : { -24, -7, 1, 12, 13, 19, 31 })
            {
                Played p (sine (330, 3, fileRate));
                p.note (0, 60 + up, 20);
                const double to = 330 * std::pow (2.0, up / 12.0), length = 3 / std::pow (2.0, up / 12.0), look = std::min (0.4, length * 0.7);
                const auto h = p.play (length + 0.2);
                cents = std::max (cents, std::abs (1200 * std::log2 (h.pitch (to, 0.05, look) / to)));
                for (const double other : { 0.5, 1.5, 2.0, 2.5, 3.0, 5.0, 7.3, 11.1 })
                    if (std::abs (other - 1) * to * look > 12 && other * to < 23000)
                        dirt = std::max (dirt, loud (h.amount (other * to, 0.05, look) / h.amount (to, 0.05, look)));
ends = ends && h.db (length - 0.03, length - 0.013) > -20 && h.db (length + 0.002, length + 0.1) < -100;
            }
        Played high (sine (9000, 2));
        high.note (0, 84, 1); // two octaves up: 36 kHz, which does not exist here
        const double folded = high.play (0.4).db (0.05, 0.35);
        std::cout << "sampler, from 2 octaves down to 2.6 up: " << cents << " cents off at most, " << dirt << " dB of anything else; what goes past the top is heard at " << folded << " dB" << std::endl;
        if (cents > 0.5 || dirt > -75 || ! ends || folded > -75)
            return fail (151, "its tuning");
    }

    // Nothing clicks: cut anywhere, let go, stopped or its place taken. A bare cut would step 0.3 or more.
    {
        const auto tone = sine (220, 3);
        double most = 0;
        for (const double from : { 0.0, 13.7, 41.3 })
            for (const bool back : { false, true })
                for (const double kind : { 0.0, 1.0 })
                {
                    Played p (tone, { { "start", from }, { "end", from + 27.9 }, { "mode", kind }, { "reverse", back }, { "release", 20 } });
                    for (int i = 0; i < 8; ++i)
                        p.note (0.2 * i, kind > 0 ? 48 + i : 60, i % 2 == 0 ? 0.07 : 0.19);
                    most = std::max (most, p.play (2).step());
                }
        Played same (tone, { { "mode", 1 } }), stop (tone), many (tone);
        for (int i = 0; i < 9; ++i)
            same.note (0.05 * i, 50, 1);
        stop.note (0, 60, 2);
        auto a = stop.play (0.3);
        stop.engine.panic();
        const auto b = stop.play (0.3);
        a.l.insert (a.l.end(), b.l.begin(), b.l.end());
        for (int i = 0; i < 40; ++i)
            many.note (0.011 * i, 60, 3, 1);
        const double again = same.play (1).step(), stopped = a.step(), taken = many.play (0.8).step() / std::pow (10.0, -18 * (126.0 / 127) / 20);
        std::cout << "sampler, the biggest step: " << most << " cut anywhere, " << again << " the same slice again, " << stopped << " stopped (" << b.db (0.1, 0.3) << " dB left), " << taken << " with its place taken" << std::endl;
        if (most > 0.035 || again > 0.035 || stopped > 0.035 || taken > 0.035 || b.db (0.1, 0.3) > -100)
            return fail (152, "it clicks");
    }

    // Slices: equal, in order, one per key from C3, at the same height; the others are silent. Backwards, the last comes first.
    {
        const auto stairs = made (2, [] (double t) { return 0.4 * std::sin (kTurn * 200 * (1 + (int) (t * 4)) * t); }); // 200, 400… 1600 Hz
        bool well = true;
        for (const bool back : { false, true })
            for (int k = -1; k <= 8; ++k)
            {
                Played p (stairs, { { "mode", 1 }, { "slices", 8 }, { "reverse", back } });
                p.note (0, 48 + k, 1);
                const auto h = p.play (0.5);
                const bool there = k >= 0 && k < 8;
                const double hz = 200 * (1 + (back ? 7 - k : k));
                well = well && (there ? h.amount (hz, 0.02, 0.2) > 0.35 && h.db (0.26, 0.5) < -100 : h.db (0, 0.5) < -100);
            }
        std::cout << "sampler, slices: " << (well ? "each on its key" : "NOT each on its key") << std::endl;
        if (! well)
            return fail (153, "its slices");
    }

    // The loop holds for as long as the key: level, in tune, without clicks, also while its window is moved.
    {
        double uneven = 0, clicks = 0;
        for (const double ms : { 30.0, 97.0, 250.0, 1300.0 })
            for (const int up : { -5, 0, 9 })
                for (const bool back : { false, true })
                {
                    Played p (sine (220, 3), { { "mode", 2 }, { "size", ms }, { "reverse", back } });
                    p.note (0, 60 + up, 4);
                    const auto h = p.play (5);
                    for (double t = 0.1; t < 3.9; t += 0.02)
                        uneven = std::max (uneven, std::abs (h.db (t, t + 0.02) + 9.03));
                    clicks = std::max (clicks, h.step() / std::pow (2.0, std::max (0, up) / 12.0));
                    if (h.db (4.4, 5) > -100)
                        return fail (154, "the loop goes on after its key");
                }
        // Noise has nothing to line up with: its joins must neither dip nor swell.
        double low = 0, high = -200;
        Played rough (noise (3), { { "mode", 2 } });
        rough.note (0, 60, 5);
        const auto h = rough.play (5);
        for (double t = 0.1; t < 4.9; t += 0.02)
        {
            low = std::min (low, h.db (t, t + 0.02));
            high = std::max (high, h.db (t, t + 0.02));
        }
        const double usual = h.db (0.1, 4.9);
        // Moved along the sound while it is held, it gets there.
        Played moving (made (4, [] (double t) { return 0.4 * std::sin (kTurn * (200 * t + 50 * t * t)); }), { { "mode", 2 }, { "position", 5 } });
        moving.note (0, 60, 5);
        double moved = 0;
        for (int i = 0; i < 40; ++i)
        {
            moving.it->set ("position", 5 + 2 * i);
            moved = std::max (moved, moving.play (0.05).step());
        }
        const auto there = moving.play (0.5);
        const double hz = 200 + 100 * (0.83 * 4 + 0.125);
        double most = 0, at = 0;
        for (double f = 300; f < 700; f += 5)
            if (const double x = there.amount (f, 0.05, 0.2); x > most)
            {
                most = x;
                at = f;
            }
        std::cout << "sampler, the loop: a held note stays within " << uneven << " dB, steps of " << clicks << "; noise between " << low - usual << " and +" << high - usual << " dB; moved, steps of " << moved << ", and it ends on " << at << " Hz for " << hz << std::endl;
        if (uneven > 1 || clicks > 0.035 || low - usual < -2.5 || high - usual > 2.5 || moved > 0.05 || std::abs (at - hz) > 30)
            return fail (154, "its loop");
    }

    // Backwards, it is the file from its end.
    {
        const auto sound = noise (1);
        Played p (sound, { { "reverse", 1 } });
        p.note (0, 60, 2);
        const auto h = p.play (1);
        double most = 0;
        for (int i = 200; i < 47000; ++i)
            most = std::max (most, (double) std::abs (h.l[(size_t) i] - sound->mono (47999 - i)));
        std::cout << "sampler, backwards it is " << loud (most) << " dB from the file turned round" << std::endl;
        if (most > 1e-6)
            return fail (155, "backwards");
    }

    // Never more than its voices, the last ones asked for; none left behind; the pedal holds them.
    {
        Played many (sine (220, 3)), pedal (sine (220, 3));
        for (int i = 0; i < 40; ++i)
            many.note (0.01 * i, 40 + i, 0.5);
        many.play (0.45);
        const int most = many.it->sounding();
        many.play (2);
        const int left = many.it->sounding();
        pedal.say (0, juce::MidiMessage::controllerEvent (1, 64, 127));
        pedal.note (0.1, 60, 0.2);
        pedal.say (1, juce::MidiMessage::controllerEvent (1, 64, 0));
        const auto h = pedal.play (2);
        std::cout << "sampler, forty keys keep " << most << " voices and then " << left << "; with the pedal, " << h.db (0.8, 1) << " dB, and " << h.db (1.4, 2) << " without" << std::endl;
        if (most != Sampler::kVoices || left != 0 || h.db (0.8, 1) < -12 || h.db (1.4, 2) > -100)
            return fail (156, "its voices");
    }

    // The same every time and in blocks of any size: what is exported is what was heard.
    {
        double most = 0;
        for (const double kind : { 0.0, 1.0, 2.0 })
        {
            Heard first;
            for (const int block : { 480, 480, 77, 1024 })
            {
                Played p (noise (2), { { "mode", kind }, { "filter", 3000 }, { "tune", 3.3 }, { "size", 80 } }, block);
                for (int i = 0; i < 12; ++i)
                    p.note (0.137 * i, 48 + i, 0.3, 30 + 8 * i);
                const auto h = p.play (2.5);
                if (first.l.empty())
                    first = h;
                most = std::max (most, apart (first, h));
            }
        }
        std::cout << "sampler, other blocks differ by " << most << std::endl;
        if (most > 1e-6)
            return fail (157, "not the same twice");
    }

    // Its filter, its volume, the velocity, and an attack as long as it says.
    {
        const auto level = [] (double hz, std::initializer_list<std::pair<const char*, double>> c, int velocity = 127) {
            Played p (sine (hz, 2), c);
            p.note (0, 60, 2, velocity);
            return p.play (1).db (0.3, 0.9) + 9.03;
        };
        const double open = level (15000, {}), shut = level (5000, { { "filter", 500 } }), under = level (100, { { "filter", 500 } }), up = level (220, { { "volume", 6 } }), soft = level (220, {}, 1);
        Played slow (sine (220, 3), { { "attack", 1000 } });
        slow.note (0, 60, 3);
        const auto h = slow.play (1.5);
        std::cout << "sampler, open it takes " << open << " dB at 15 kHz; at 500 Hz, " << shut << " at 5 kHz and " << under << " at 100 Hz; +6 dB gives " << up << "; the softest, " << soft << "; an attack of 1 s is at " << h.db (0.49, 0.51) + 9.03 << " dB half way" << std::endl;
        if (std::abs (open) > 0.05 || shut > -35 || std::abs (under) > 1 || std::abs (up - 6) > 0.05 || std::abs (soft + 17.9) > 0.3 || std::abs (h.db (0.45, 0.55) + 9.03 + 6) > 1 || std::abs (h.db (1.1, 1.4) + 9.03) > 0.1)
            return fail (158, "its controls");
    }

    // Kept and brought back with its sound; a file that is not one is said; another sound does not click.
    {
        juce::TemporaryFile wav (".wav"), text (".wav");
        Heard h;
        const auto tone = sine (330, 1);
        for (int i = 0; i < tone->length(); ++i)
            h.l.push_back (tone->mono (i));
        h.r = h.l;
        writeWav (wav.getFile(), h);
        text.getFile().replaceWithText ("this is not audio");
        juce::String why, whyNot, fine;
        const auto broken = Sampler::read (text.getFile(), why), missing = Sampler::read (text.getFile().getSiblingFile ("fh-no-such-file.wav"), whyNot);
        Sampler one, two;
        one.set ("tune", -5);
        one.set ("mode", 2);
        one.setSound (Sampler::read (wav.getFile(), fine), wav.getFile());
        juce::MemoryBlock state;
        one.getStateInformation (state);
        two.setStateInformation (state.getData(), (int) state.getSize());
        Played p (sine (220, 3));
        p.note (0, 60, 3);
        auto a = p.play (0.5);
        p.it->setSound (sine (500, 3), {});
        p.note (0.2, 60, 1);
        const auto b = p.play (0.5);
        a.l.insert (a.l.end(), b.l.begin(), b.l.end());
        const bool kept = two.file() == wav.getFile() && two.getParameters()[0]->getCurrentValueAsText() == "-5.0 st" && two.getParameters()[11]->getCurrentValueAsText() == "Loop";
        Played empty (nullptr);
        empty.note (0, 60, 1);
        std::cout << "sampler, " << (kept ? "kept" : "NOT kept") << "; a text file: \"" << why << "\", none: \"" << whyNot << "\"; another sound while it plays: steps of " << a.step() << ", then " << b.pitch (500, 0.25, 0.2) << " Hz" << std::endl;
        if (! kept || broken != nullptr || missing != nullptr || why.isEmpty() || whyNot.isEmpty() || a.step() > 0.04 || std::abs (b.pitch (500, 0.25, 0.2) - 500) > 1 || empty.play (0.5).db (0, 0.5) > -100)
            return fail (159, "keeping it, or its files");
    }

    // What it costs, to know (no limit: it depends on the computer).
    for (const double kind : { 0.0, 2.0 })
    {
        Played p (noise (20), { { "mode", kind } });
        for (int i = 0; i < Sampler::kVoices; ++i)
            p.note (0, 55 + i, 9);
        const auto began = juce::Time::getMillisecondCounterHiRes();
        p.play (4);
        std::cout << "sampler, sixteen notes at once" << (kind > 0 ? " in a loop" : "") << " take " << (juce::Time::getMillisecondCounterHiRes() - began) / 40 << " % of a core" << std::endl;
    }
    return 0;
}

int samplerRender (const juce::File& what, const juce::File& wav)
{
    const auto m = juce::JSON::parse (what);
    juce::String why;
    auto sound = Sampler::read (juce::File (m["file"].toString()), why);
    if (sound == nullptr)
    {
        std::cout << "FAIL " << why << std::endl;
        return 1;
    }
    Played p (std::move (sound));
    if (auto* controls = m["controls"].getDynamicObject())
        for (const auto& c : controls->getProperties())
            if (! p.it->set (c.name.toString(), (double) c.value))
                std::cout << "There is no control " << c.name.toString() << std::endl;
    if (auto* notes = m["notes"].getArray())
        for (const auto& n : *notes)
            p.note ((double) n[0], (int) n[1], (double) n[2], (int) n[3]);
    Heard all;
    const double seconds = (double) m["seconds"], block = 480 / kRate;
    int next = 0;
    const auto* moves = m["moves"].getArray();
    for (int b = 0; b * block < seconds; ++b)
    {
        while (moves != nullptr && next < moves->size() && (double) (*moves)[next][0] <= b * block)
        {
            p.it->set ((*moves)[next][1].toString(), (double) (*moves)[next][2]);
            ++next;
        }
        const auto h = p.play (block);
        all.l.insert (all.l.end(), h.l.begin(), h.l.end());
        all.r.insert (all.r.end(), h.r.begin(), h.r.end());
    }
    return writeWav (wav, all) ? 0 : 1;
}
} // namespace fh
