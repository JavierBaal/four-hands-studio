// Four Hands Engine: a sample heard before it goes into the song (docs/audio-engine.md, 22).
#include "PreviewTest.h"
#include "Engine.h"

#include <cmath>
#include <complex>
#include <iostream>
#include <numeric>
#include <thread>

namespace fh
{
namespace
{
constexpr double kRate = 48000.0;
constexpr int kBlock = 480;

juce::File writeWav (const juce::File& file, const juce::AudioBuffer<float>& audio, double rate)
{
    file.deleteFile();
    std::unique_ptr<juce::OutputStream> stream = std::make_unique<juce::FileOutputStream> (file);
    auto writer = juce::WavAudioFormat().createWriterFor (stream, juce::AudioFormatWriterOptions{}.withSampleRate (rate).withNumChannels (audio.getNumChannels()).withBitsPerSample (24));
    writer->writeFromAudioSampleBuffer (audio, 0, audio.getNumSamples());
    return file;
}

/** A song at `bpm` from beat `from`, in real time or as fast as it goes. */
struct Song
{
    Engine engine;
    std::vector<float> left;
    juce::AudioBuffer<float> block { 2, kBlock };
    double began = 0;
    int blocks = 0;
    double most = 0;                    // the longest block, in ms
    explicit Song (double bpm, double from = 0, bool playing = true)
    {
        engine.setAudioWorkers (0);
        engine.prepareOffline (kRate, kBlock);
        goTo (bpm, from, playing);
        began = juce::Time::getMillisecondCounterHiRes();
    }
    void goTo (double bpm, double from, bool playing = true)
    {
        engine.scheduleTransport (0, { playing, from, bpm, 4, 4, 4.0 * std::floor (from / 4.0) });
    }
    void run (int samples, bool live)
    {
        for (int done = 0; done < samples; done += kBlock)
        {
            block.clear();
            const auto t = juce::Time::getMillisecondCounterHiRes();
            engine.renderOffline (block);
            most = juce::jmax (most, juce::Time::getMillisecondCounterHiRes() - t);
            left.insert (left.end(), block.getReadPointer (0), block.getReadPointer (0) + kBlock);
            ++blocks;
            if (live)
                while (juce::Time::getMillisecondCounterHiRes() - began < blocks * 1000.0 * kBlock / kRate)
                    std::this_thread::sleep_for (std::chrono::microseconds (500));
        }
    }
};

/** Where each hit starts: the first sample over a third of the loudest one, 100 ms apart at least. */
std::vector<int> hits (const std::vector<float>& x)
{
    float peak = 0;
    for (const float v : x)
        peak = juce::jmax (peak, std::abs (v));
    std::vector<int> out;
    for (int i = 0; i < (int) x.size(); ++i)
        if (std::abs (x[(size_t) i]) > peak / 3 && (out.empty() || i - out.back() > 4800))
            out.push_back (i);
    return out;
}

/** How much of a frequency there is (Goertzel). */
double toneAt (const float* x, int n, double hz)
{
    std::complex<double> sum = 0;
    for (int i = 0; i < n; ++i)
        sum += (double) x[i] * std::polar (0.5 - 0.5 * std::cos (2 * juce::MathConstants<double>::pi * i / n), -2 * juce::MathConstants<double>::pi * hz * i / kRate);
    return std::abs (sum) * 4.0 / n;
}
} // namespace

int previewSelfTest()
{
    std::cout << "A sample over the song" << std::endl;
    const auto dir = juce::File::getSpecialLocation (juce::File::tempDirectory).getChildFile ("fh-preview-selftest");
    dir.deleteRecursively();
    dir.createDirectory();
    // Two bars at 100 BPM and 44.1 kHz: a hit on every beat, the first one an octave up to tell it apart.
    const double fileRate = 44100, beat = fileRate * 0.6;
    juce::AudioBuffer<float> drums (1, (int) (8 * beat));
    drums.clear();
    for (int b = 0; b < 8; ++b)
        for (int i = 0; i < 6000; ++i)
            drums.setSample (0, (int) (b * beat) + i, 0.6f * std::exp (-i / 900.0f) * std::sin (i * (b == 0 ? 0.24f : 0.12f) + 1.4f));
    const auto loop = writeWav (dir.getChildFile ("loop_100.wav"), drums, fileRate);
    // And eight seconds of a steady chord-like tone, whole periods in the loop.
    juce::AudioBuffer<float> tone (2, (int) (kRate * 4.8));
    for (int i = 0; i < tone.getNumSamples(); ++i)
        for (int c = 0; c < 2; ++c)
            tone.setSample (c, i, 0.3f * (float) std::sin (2 * juce::MathConstants<double>::pi * 220.0 * i / kRate));
    const auto pad = writeWav (dir.getChildFile ("pad_100.wav"), tone, kRate);

    auto request = [&] (const juce::File& f) {
        Preview::Request r;
        r.id = "t";
        r.file = f;
        r.bpm = 100;
        r.beats = 8;
        r.loop = true;
        r.songBpm = 120;
        return r;
    };
    std::atomic<int> answers { 0 };
    Preview::Said last;
    auto listen = [&] (Engine& e) {
        e.preview().onReady = [&] (const Preview::Said& s) { if (s.error.isNotEmpty()) last = s; };
        e.preview().onWhole = [&] (const Preview::Said& s) { last = s; answers.fetch_add (1); };
    };
    auto untilAnswered = [&] (Song& s, int count) {
        for (int i = 0; answers.load() < count && i < 2000; ++i)
            s.run (kBlock, true);
        return answers.load() >= count;
    };
    /** How far the hits are from the song's beats at 120 BPM, in ms: the worst. */
    auto offBeat = [&] (const std::vector<float>& x, int from, double firstBeat, double bpm, int& count) {
        double worst = 0;
        count = 0;
        for (const int h : hits (x))
        {
            if (h < from)
                continue;
            const double b = firstBeat + h / kRate * bpm / 60.0;
            worst = juce::jmax (worst, std::abs (b - std::round (b)) * 60000.0 / bpm);
            ++count;
        }
        return worst;
    };

    // 121: asked for in the middle of a bar, it comes in soon, in its place, at the song's tempo.
    {
        Song s (120, 8.0);
        listen (s.engine);
        s.run ((int) (kRate * 0.7), true);
        s.engine.preview().play (request (loop));
        const int askedAt = (int) s.left.size();
        if (! untilAnswered (s, 1) || last.error.isNotEmpty())
        {
            std::cout << "FAIL no sample: " << last.error << std::endl;
            return 121;
        }
        s.run ((int) (kRate * 9), true);
        int first = askedAt;
        while (first < (int) s.left.size() && s.left[(size_t) first] == 0.0f)
            ++first;
        int count = 0;
        const double off = offBeat (s.left, askedAt + (int) kRate, 8.0, 120, count);
        std::cout << "  can be heard after " << last.ms << " ms (first sound " << juce::String ((first - askedAt) * 1000.0 / kRate, 0) << " ms after the click); made " << juce::String (last.speed, 1)
                  << " times faster than it plays; " << count << " hits, " << juce::String (off, 2) << " ms off the beat at most; longest block " << juce::String (s.most, 2) << " ms" << std::endl;
        // The first beat of the loop (the higher hit) falls on the first beat of a bar.
        int wrong = 0;
        for (const int h : hits (s.left))
        {
            if (h < askedAt + (int) kRate || h + 1200 > (int) s.left.size())
                continue;
            const auto b = (int) std::lround (8.0 + h / kRate * 2.0);
            const bool high = toneAt (&s.left[(size_t) h], 1200, 0.24 * fileRate / 6.283185) > toneAt (&s.left[(size_t) h], 1200, 0.12 * fileRate / 6.283185);
            wrong += high != ((b - 8) % 8 == 0);
        }
        if (count < 14 || off > 6.0 || wrong > 0 || last.ms > 1500)
        {
            std::cout << "FAIL a loop out of its place (" << wrong << " hits in another beat)" << std::endl;
            return 121;
        }
    }
    // 122: in tune, and joined without a click: a tone three semitones up through three passes of the loop.
    for (const bool quick : { false, true })
    {
        answers = 0;
        Song s (120, 0);
        listen (s.engine);
        s.engine.preview().quicker = quick;
        auto r = request (pad);
        r.semitones = 3;
        s.engine.preview().play (r);
        if (! untilAnswered (s, 1))
            return 122;
        const auto from = s.left.size();
        s.run ((int) (kRate * 12.2), false);
        const double hz = 220.0 * std::pow (2.0, 3.0 / 12.0);
        const float* x = s.left.data() + from;
        const int n = (int) (s.left.size() - from);
        double level = toneAt (x, 24000, hz), before = toneAt (x, 24000, 220.0), dip = 1.0e9, click = 0;
        for (int i = 0; i + 4800 < n; i += 960)
            dip = juce::jmin (dip, std::sqrt (2.0 * std::inner_product (x + i, x + i + 4800, x + i, 0.0) / 4800.0));
        // A pure tone's second difference is tiny; a click's is not.
        const double curve = 0.3 * std::pow (2 * juce::MathConstants<double>::pi * hz / kRate, 2);
        for (int i = 1; i + 1 < n; ++i)
            click = juce::jmax (click, std::abs ((double) x[i - 1] - 2.0 * x[i] + x[i + 1]) / curve);
        std::cout << "  " << (quick ? "quicker" : "finer") << " engine: a tone up 3 semitones at " << juce::String (level, 3) << " (0.3), " << juce::String (before, 4) << " left at the old pitch, "
                  << juce::String (dip, 3) << " at its lowest, corners " << juce::String (click, 1) << "; " << juce::String (last.ms, 0) << " ms, " << juce::String (last.speed, 1) << " times" << std::endl;
        if (! quick && (level < 0.24 || before > 0.02 || dip < 0.24 || click > 12))
        {
            std::cout << "FAIL a sample out of tune, or its loop badly joined" << std::endl;
            return 122;
        }
    }
    // 123: the song jumps and changes its tempo: the loop goes with it.
    {
        answers = 0;
        Song s (120, 0);
        listen (s.engine);
        s.engine.preview().play (request (loop));
        if (! untilAnswered (s, 1))
            return 123;
        s.run (kBlock * 100, true);
        s.goTo (120, 17.5);
        const int jumped = (int) s.left.size();
        s.run ((int) (kRate * 4), true);
        int count = 0, slowed = 0;
        const double off = offBeat (std::vector<float> (s.left.begin() + jumped, s.left.end()), 4800, 17.5, 120, count);
        s.goTo (90, 32);
        const int slower = (int) s.left.size();
        s.run ((int) (kRate * 9), true);
        const double after = offBeat (std::vector<float> (s.left.begin() + slower, s.left.end()), (int) (kRate * 2.5), 32, 90, slowed);
        std::cout << "  after a jump " << juce::String (off, 2) << " ms off (" << count << " hits); at 90 BPM " << juce::String (after, 2) << " ms (" << slowed << " hits)" << std::endl;
        if (count < 6 || off > 6 || slowed < 7 || after > 6)
        {
            std::cout << "FAIL a loop does not follow the song" << std::endl;
            return 123;
        }
    }
    // 124: the song stopped: a hit sounds once, as it is in the file, from its first sample; stopped, silence.
    {
        answers = 0;
        juce::AudioBuffer<float> hit (1, 9600);
        for (int i = 0; i < 9600; ++i)
            hit.setSample (0, i, 0.5f * std::exp (-i / 2000.0f));
        const auto one = writeWav (dir.getChildFile ("hit.wav"), hit, kRate);
        Song s (120, 0, false);
        listen (s.engine);
        Preview::Request r;
        r.id = "hit";
        r.file = one;
        s.engine.preview().play (r);
        s.run ((int) kRate, true);
        const auto h = hits (s.left);
        const bool once = h.size() == 1;
        double worst = once ? 0 : 1;
        for (int i = 0; once && i < 9600; ++i)
            worst = juce::jmax (worst, (double) std::abs (s.left[(size_t) (h[0] + i)] - hit.getSample (0, i)));
        auto l = request (loop);
        s.engine.preview().play (l);
        for (int i = 0; answers.load() < 2 && i < 2000; ++i)
            s.run (kBlock, true);
        s.run ((int) (kRate * 0.5), true);
        s.engine.preview().stop();
        s.run ((int) (kRate * 0.1), true);
        const auto quiet = s.left.size();
        s.run ((int) (kRate * 0.8), true);
        float rest = 0;
        for (size_t i = quiet; i < s.left.size(); ++i)
            rest = juce::jmax (rest, std::abs (s.left[i]));
        std::cout << "  a single hit " << h.size() << " time(s), off by " << worst << "; stopped: " << rest << std::endl;
        if (! once || worst > 1.0e-4 || rest > 0)
        {
            std::cout << "FAIL a sample alone" << std::endl;
            return 124;
        }
    }
    // 125: from one to another, quickly: the last one asked for is the one that stays; a missing file says so.
    {
        answers = 0;
        Song s (120, 0);
        listen (s.engine);
        double longest = 0;
        for (int i = 0; i < 12; ++i)
        {
            auto r = request (i % 2 ? pad : loop);
            r.id = juce::String (i);
            s.engine.preview().play (r);
            s.run (kBlock * 12, true);
        }
        for (int i = 0; last.id != "11" && i < 1000; ++i)
            s.run (kBlock, true);
        longest = s.most;
        const auto id = last.id;
        auto r = request (dir.getChildFile ("not there.wav"));
        r.id = "gone";
        s.engine.preview().play (r);
        for (int i = 0; last.id != "gone" && i < 1000; ++i)
            s.run (kBlock, true);
        std::cout << "  twelve in 1.4 s: the last heard is " << id << ", longest block " << juce::String (longest, 2) << " ms; a missing file: " << last.error << std::endl;
        if (id != "11" || last.error.isEmpty() || longest > 9.0)
        {
            std::cout << "FAIL going from one sample to another" << std::endl;
            return 125;
        }
    }
    // 126: at the next bar, from its start, in a loop or not; the one before goes on until then; all of
    // it as late as the song, whose master has a limiter that looks ahead (Fran, 30/12/2026).
    {
        for (const bool looped : { true, false })
        {
            answers = 0;
            Song s (100, 8.0);
            Engine::InsertSpec limiter;
            limiter.id = "lim";
            limiter.kind = "limiter";
            s.engine.setChain (-1, { limiter });
            const double late = s.engine.pluginLatencySeconds();
            listen (s.engine);
            auto r = request (loop);
            r.grid = 4;
            r.loop = looped;
            r.beats = looped ? 8 : 0;
            r.songBpm = 100;
            r.semitones = 1;
            s.run ((int) (kRate * 0.7), true);
            const int askedAt = (int) s.left.size();
            s.engine.preview().play (r);
            if (! untilAnswered (s, 1))
                return 126;
            // Another one, half a bar into the second time round: the first is heard up to the bar.
            const int second = (int) (kRate * (2.4 * 4 + 1.0 + late)); // beat 24 + 1.67
            s.run (second - (int) s.left.size(), true);
            auto other = r;
            other.id = "other";
            other.semitones = 0;
            s.engine.preview().play (other);
            if (! untilAnswered (s, 2))
                return 126;
            s.run ((int) (kRate * 7), true);
            const auto all = hits (s.left);
            double worst = 0;
            int early = 0, firstBeat = -1, around = 0;
            for (const int h : all)
            {
                const double b = 8.0 + (h / kRate - late) * 100.0 / 60.0;
                worst = juce::jmax (worst, std::abs (b - std::round (b)) * 600.0);
                if (firstBeat < 0)
                    firstBeat = (int) std::lround (b);
                early += h < askedAt;
                around += b > 25.8 && b < 27.5;
            }
            std::cout << "  " << (looped ? "in a loop" : "once") << ": first hit on beat " << firstBeat << " (asked for on 9.2), " << all.size() << " hits, " << juce::String (worst, 2) << " ms off at most, "
                      << juce::String (late * 1000, 1) << " ms of plugins; the one before, until the bar: " << around << " hits" << std::endl;
            if (late <= 0 || early > 0 || firstBeat != 12 || worst > 6 || (looped ? all.size() < 22 || around != 2 : all.size() != 16))
            {
                std::cout << "FAIL a sample does not wait for its bar" << std::endl;
                return 126;
            }
        }
    }
    dir.deleteRecursively();
    return 0;
}
} // namespace fh
