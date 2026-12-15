// Four Hands Engine: tests of the tracks on several cores (P3; AudioWorkers.h; docs/audio-engine.md, 12).
//
//   --selftest also runs parallelSelfTest() (codes 90 to 92); alone, --parallel-test.
//   --parallel-bench [tracks] [microseconds per block]: how long a block takes on 1 core and on all.
#include <algorithm>
#include "ParallelTest.h"

#include "Engine.h"

#include <iostream>
#include <mutex>
#include <set>
#include <thread>

namespace fh
{
namespace
{
constexpr double kRate = 48000.0;
constexpr int kBlock = 480;

/**
 * A plain synth (a sawtooth per note, its own phase) that writes down which threads played it and
 * can burn time on each block, as a heavy Kontakt instrument would, without changing its sound.
 */
class Saw final : public juce::AudioPluginInstance
{
public:
    explicit Saw (double burnMicroseconds = 0) : AudioPluginInstance (BusesProperties().withOutput ("Out", juce::AudioChannelSet::stereo(), true)), burn (burnMicroseconds) {}
    const juce::String getName() const override { return "Saw"; }
    void fillInPluginDescription (juce::PluginDescription& d) const override { d.name = "Saw"; d.isInstrument = true; }
    void prepareToPlay (double, int) override {}
    void releaseResources() override {}
    void processBlock (juce::AudioBuffer<float>& buffer, juce::MidiBuffer& midi) override
    {
        {
            const std::lock_guard<std::mutex> g (threadsLock);
            threads.insert (std::this_thread::get_id());
        }
        const double burnNow = burn + (blocks++ == slowBlock ? slowMicroseconds : 0.0);
        if (burnNow > 0)
        {
            const auto until = juce::Time::getHighResolutionTicks() + juce::Time::secondsToHighResolutionTicks (burnNow * 1e-6);
            double x = 0;
            while (juce::Time::getHighResolutionTicks() < until)
                for (int i = 0; i < 64; ++i)
                    x += std::sin ((double) i);
            sink = x;
        }
        auto* L = buffer.getWritePointer (0);
        auto* R = buffer.getWritePointer (buffer.getNumChannels() > 1 ? 1 : 0);
        int from = 0;
        const auto render = [&] (int to) {
            for (int i = from; i < to; ++i)
            {
                const float v = gate ? (float) (2.0 * phase - 1.0) * 0.2f : 0.0f;
                phase += step;
                phase -= std::floor (phase);
                L[i] = v;
                R[i] = v * 0.8f;
            }
            from = to;
        };
        for (const auto m : midi)
        {
            render (m.samplePosition);
            const auto msg = m.getMessage();
            if (msg.isNoteOn())
            {
                gate = true;
                step = juce::MidiMessage::getMidiNoteInHertz (msg.getNoteNumber()) / kRate;
            }
            else if (msg.isNoteOff() || msg.isAllNotesOff())
                gate = false;
        }
        render (buffer.getNumSamples());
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

    std::set<std::thread::id> threads;
    std::mutex threadsLock;
    /** One slow block (as a plugin's bad block): which, and how long it takes. */
    int slowBlock = -1;
    double slowMicroseconds = 0;

private:
    int blocks = 0;
    double burn = 0, phase = 0, step = 0;
    bool gate = false;
    volatile double sink = 0;
};

struct Song
{
    Engine engine;
    std::vector<Saw*> saws;

    /** `tracks` saws, each with an equaliser, a compressor, saturation and, on every other, a reverb. */
    Song (int workers, int tracks, double burnMicroseconds = 0)
    {
        engine.setAudioWorkers (workers);
        engine.prepareOffline (kRate, kBlock);
        for (int s = 0; s < tracks; ++s)
        {
            auto saw = std::make_unique<Saw> (burnMicroseconds);
            saws.push_back (saw.get());
            engine.loadInstance (s, std::move (saw));
            std::vector<Engine::InsertSpec> chain;
            chain.push_back ({ "eq" + juce::String (s), "eq", {}, false, { { "High-mid gain", 3.0 } } });
            chain.push_back ({ "comp" + juce::String (s), "compressor", {}, false, { { "Threshold", -24.0 }, { "Ratio", 4.0 } } });
            chain.push_back ({ "sat" + juce::String (s), "saturation", {}, false, {} });
            if (s % 2 == 0)
                chain.push_back ({ "rev" + juce::String (s), "reverb", {}, false, {} });
            engine.setChain (s, chain);
            // A melody per track, different on each, notes on and off inside blocks.
            for (int k = 0; k < 16; ++k)
            {
                const auto at = (juce::int64) (k * 2999 + s * 137);
                engine.scheduleAt (at, s, juce::MidiMessage::noteOn (1, 48 + ((s * 7 + k * 5) % 36), (juce::uint8) 100), -1);
                engine.scheduleAt (at + 2400 + s * 11, s, juce::MidiMessage::noteOff (1, 48 + ((s * 7 + k * 5) % 36)), -1);
            }
        }
        // Buses, two levels deep: the tracks to buses 0, 1 and 2 with a send to 2; 0 and 1 into 3;
        // 2 and 3 to the master. Each bus with its effects; the master's own too, as Fran's mastering.
        std::vector<std::pair<int, Engine::Route>> stripRoutes;
        for (int s = 0; s < tracks; ++s)
        {
            Engine::Route r;
            r.out = s % 3;
            r.sends.push_back ({ 2, 0.3f, false });
            stripRoutes.emplace_back (s, r);
        }
        Engine::Route toThree;
        toThree.out = 3;
        engine.setRouting (stripRoutes, { { 0, toThree }, { 1, toThree }, { 2, Engine::Route {} }, { 3, Engine::Route {} } }, { 0, 1, 2, 3 }, -1);
        engine.setChain (Engine::kBusChain + 0, { { "b0eq", "eq", {}, false, {} }, { "b0c", "compressor", {}, false, { { "Threshold", -20.0 } } } });
        engine.setChain (Engine::kBusChain + 1, { { "b1sat", "saturation", {}, false, {} }, { "b1c", "compressor", {}, false, {} } });
        engine.setChain (Engine::kBusChain + 2, { { "b2rev", "reverb", {}, false, {} } });
        engine.setChain (Engine::kBusChain + 3, { { "b3lim", "limiter", {}, false, {} } });
        engine.setChain (-1, { { "meq", "eq", {}, false, {} }, { "mlim", "limiter", {}, false, {} } });
    }

    std::vector<float> render (int blocks)
    {
        std::vector<float> out;
        juce::AudioBuffer<float> buffer (2, kBlock);
        for (int b = 0; b < blocks; ++b)
        {
            buffer.clear();
            engine.renderOffline (buffer);
            out.insert (out.end(), buffer.getReadPointer (0), buffer.getReadPointer (0) + kBlock);
            out.insert (out.end(), buffer.getReadPointer (1), buffer.getReadPointer (1) + kBlock);
        }
        return out;
    }
};

double msPerBlock (int workers, int tracks, double burn, int blocks)
{
    Song song (workers, tracks, burn);
    juce::AudioBuffer<float> buffer (2, kBlock);
    song.engine.renderOffline (buffer);
    const auto t0 = juce::Time::getMillisecondCounterHiRes();
    for (int b = 0; b < blocks; ++b)
        song.engine.renderOffline (buffer);
    return (juce::Time::getMillisecondCounterHiRes() - t0) / blocks;
}
} // namespace

int parallelSelfTest()
{
    std::cout << "Tracks on several cores (P3)" << std::endl;
    const int cores = juce::SystemStats::getNumCpus();

    // 90: the same song sounds the same, to the bit, on one thread and on four.
    std::vector<float> alone, shared;
    {
        Song song (0, 12);
        alone = song.render (200);
    }
    std::set<std::thread::id> threads;
    {
        Song song (3, 12);
        shared = song.render (200);
        for (auto* s : song.saws)
            threads.insert (s->threads.begin(), s->threads.end());
    }
    float loudest = 0;
    for (float v : alone)
        loudest = juce::jmax (loudest, std::abs (v));
    const bool same = alone == shared;
    std::cout << "  12 tracks with effects and 4 buses on two levels, 2 s: the same to the bit on 1 thread and on 4 " << (same ? "yes" : "no") << " (peak " << juce::String (loudest, 3) << ")" << std::endl;
    if (! same || loudest < 0.01f)
    {
        std::cout << "FAIL the tracks do not sound the same on several threads" << std::endl;
        return 90;
    }

    // 91: the instruments did run on more than one thread.
    std::cout << "  instruments played on " << (int) threads.size() << " threads" << std::endl;
    if (threads.size() < 2)
    {
        std::cout << "FAIL the tracks never left the device's thread" << std::endl;
        return 91;
    }

    // 92: heavy instruments (0.6 ms a block each, 8 of them: 4.8 ms of a 10 ms block on one core).
    const double one = msPerBlock (0, 8, 600, 100), many = msPerBlock (juce::jmax (1, cores - 1), 8, 600, 100);
    std::cout << "  8 heavy tracks: " << juce::String (one, 2) << " ms a block on 1 core, " << juce::String (many, 2) << " ms on " << cores << " (" << juce::String (one / many, 1)
              << "x)" << std::endl;
    if (cores >= 2 && many > one * 0.8)
    {
        std::cout << "FAIL several cores are not faster" << std::endl;
        return 92;
    }
    return 0;
}

namespace
{
/** The device asking for blocks: `blocks` of them, every 10 ms (real time) or as soon as the buffer is full. */
std::vector<float> device (Engine& engine, int blocks, bool realTime)
{
    std::vector<float> out;
    juce::AudioBuffer<float> buffer (2, kBlock);
    juce::AudioIODeviceCallbackContext context;
    auto next = juce::Time::getMillisecondCounterHiRes();
    for (int b = 0; b < blocks; ++b)
    {
        if (realTime)
        {
            next += 1000.0 * kBlock / kRate;
            while (juce::Time::getMillisecondCounterHiRes() < next)
                juce::Thread::sleep (1);
        }
        else
            juce::Thread::sleep (12);
        buffer.clear();
        engine.audioDeviceIOCallbackWithContext (nullptr, 0, buffer.getArrayOfWritePointers(), 2, kBlock, context);
        out.insert (out.end(), buffer.getReadPointer (0), buffer.getReadPointer (0) + kBlock);
    }
    return out;
}
} // namespace

int protectionSelfTest()
{
    std::cout << "Protection against dropouts (P2)" << std::endl;
    // 93: with 60 ms of protection the song is the same, after that much silence.
    std::vector<float> plain, ahead;
    {
        Song song (0, 4);
        plain = device (song.engine, 60, false);
    }
    {
        Song song (0, 4);
        song.engine.setProtection (60.0);
        ahead = device (song.engine, 60, false);
        const double latency = song.engine.latencySeconds();
        const int silence = (int) std::lround (0.060 * kRate);
        bool same = true;
        for (size_t i = 0; i < plain.size() - (size_t) silence; ++i)
            same = same && ahead[i + (size_t) silence] == plain[i];
        for (int i = 0; i < silence; ++i)
            same = same && ahead[(size_t) i] == 0.0f;
        std::cout << "  60 ms ahead: the same song after 60 ms of silence " << (same ? "yes" : "no") << ", latency " << juce::String (latency * 1000.0, 1) << " ms" << std::endl;
        if (! same || latency < 0.060)
        {
            std::cout << "FAIL the song through the protection's buffer" << std::endl;
            return 93;
        }
    }
    // 94: a block that takes 35 ms (three and a half times its budget) cuts the sound without
    // protection, and not with 60 ms.
    const auto slowRun = [] (double protection) {
        Song song (0, 2);
        song.saws[0]->slowBlock = 40;
        song.saws[0]->slowMicroseconds = 35000;
        song.engine.setProtection (protection);
        device (song.engine, 100, true);
        return song.engine.takeStats();
    };
    const auto without = slowRun (0), with = slowRun (60);
    std::cout << "  a 35 ms block: cuts without protection " << without.overruns << ", with 60 ms " << with.overruns << " (absorbed " << with.absorbed << ", least ahead "
              << juce::String (with.minAheadMs, 1) << " ms)" << std::endl;
    if (without.overruns < 1 || with.overruns != 0 || with.absorbed < 1)
    {
        std::cout << "FAIL the protection did not absorb a slow block" << std::endl;
        return 94;
    }
    // 95: an export while the protection works (the protection's thread keeps out of it), then off
    // again: the device's thread works as before.
    {
        Song song (0, 2);
        song.engine.setProtection (60);
        device (song.engine, 10, false);
        if (const auto e = song.engine.beginExport (48000.0); e.isNotEmpty())
        {
            std::cout << "FAIL beginExport with protection: " << e << std::endl;
            return 95;
        }
        Engine::ExportSpec spec;
        spec.file = juce::File::createTempFile (".wav");
        spec.seconds = 1.0;
        spec.maxTail = 0.5;
        const auto exported = song.engine.renderExport (spec, nullptr);
        song.engine.endExport();
        // The export ends with every note off: a new one must sound through the protection.
        song.engine.schedule (0, 0.0, juce::MidiMessage::noteOn (1, 60, (juce::uint8) 100));
        const auto after = device (song.engine, 20, false);
        const bool sounds = std::any_of (after.end() - kBlock * 5, after.end(), [] (float v) { return std::abs (v) > 1e-4f; });
        std::cout << "  an export with the protection on: " << (exported.error.isEmpty() ? "ok" : exported.error) << ", then plays again " << (sounds ? "yes" : "no") << std::endl;
        spec.file.deleteFile();
        if (exported.error.isNotEmpty() || ! sounds)
        {
            std::cout << "FAIL an export with the protection on" << std::endl;
            return 95;
        }
        song.engine.setProtection (0);
        device (song.engine, 5, false);
        // P4: the plugins' latency stays (that song's effects have some); the protection's goes.
        if (song.engine.latencySeconds() - song.engine.pluginLatencySeconds() > 0.001)
        {
            std::cout << "FAIL the protection does not turn off" << std::endl;
            return 95;
        }
        std::cout << "  turned off: latency back to " << juce::String ((song.engine.latencySeconds() - song.engine.pluginLatencySeconds()) * 1000.0, 1) << " ms besides the plugins'" << std::endl;
    }
    return 0;
}

int latencySelfTest()
{
    std::cout << "Latencies kept up to date (P4)" << std::endl;
    Engine engine;
    engine.setAudioWorkers (0);
    engine.prepareOffline (kRate, kBlock);
    int told = 0;
    double toldPlugins = -1;
    engine.onLatencyChanged = [&] (double, double plugins, int) { ++told; toldPlugins = plugins; };
    engine.loadInstance (0, std::make_unique<Saw>());
    auto slow = std::make_unique<Saw>();
    auto* slowSaw = slow.get();
    slowSaw->setLatencySamples (100);
    // When does track 0's note come out? (Track 1 plays nothing: only its latency counts.)
    const auto onset = [&engine] {
        // Silence first, long enough to empty the delay lines.
        engine.schedule (0, 0.0, juce::MidiMessage::noteOff (1, 60));
        juce::AudioBuffer<float> out (2, 4096);
        out.clear();
        engine.renderOffline (out);
        engine.schedule (0, 0.0, juce::MidiMessage::noteOn (1, 60, (juce::uint8) 100));
        out.clear();
        engine.renderOffline (out);
        for (int i = 0; i < out.getNumSamples(); ++i)
            if (std::abs (out.getSample (0, i)) > 1e-4f)
                return i;
        return -1;
    };
    const int before = onset();
    // 96: an instrument's own latency lines the other tracks up with it, and Four Hands hears of it.
    engine.loadInstance (1, std::move (slow));
    const int withInstrument = onset();
    std::cout << "  an instrument 100 samples late: track 0 starts at " << withInstrument << " (was " << before << "), plugins "
              << juce::String (engine.pluginLatency()) << " samples, told " << told << std::endl;
    if (before != 0 || withInstrument != 100 || engine.stripOwnLatency (1) != 100 || engine.pluginLatency() != 100 || told != 1
        || std::abs (toldPlugins - 100 / kRate) > 1e-9)
    {
        std::cout << "FAIL an instrument's latency" << std::endl;
        return 96;
    }
    // 97: the plugin changes its latency while it plays (a preset, oversampling): read again.
    slowSaw->setLatencySamples (300);
    const bool changed = engine.checkLatencies();
    const int after = onset();
    std::cout << "  it changes to 300: noticed " << (changed ? "yes" : "no") << ", track 0 starts at " << after << ", told " << told << std::endl;
    if (! changed || after != 300 || engine.compensation() != 300 || told != 2 || engine.checkLatencies())
    {
        std::cout << "FAIL a latency that changes" << std::endl;
        return 97;
    }
    // 98: without it, nothing waits.
    engine.unload (1);
    const int gone = onset();
    std::cout << "  removed: track 0 starts at " << gone << ", plugins " << engine.pluginLatency() << " samples" << std::endl;
    if (gone != 0 || engine.pluginLatency() != 0 || told != 3)
    {
        std::cout << "FAIL the latency stays after the instrument went" << std::endl;
        return 98;
    }
    return 0;
}

int parallelBench (int tracks, double burnMicroseconds)
{
    const int cores = juce::SystemStats::getNumCpus();
    std::cout << "Tracks: " << tracks << ", each " << burnMicroseconds << " us a block; cores " << cores << ", physical " << juce::SystemStats::getNumPhysicalCpus() << std::endl;
    for (int w : { 0, 1, 3, 7, 15 })
    {
        if (w > 0 && w >= cores)
            break;
        std::cout << "  " << (w + 1) << " threads: " << juce::String (msPerBlock (w, tracks, burnMicroseconds, 200), 2) << " ms a block (budget 10 ms)" << std::endl;
    }
    return 0;
}
} // namespace fh
