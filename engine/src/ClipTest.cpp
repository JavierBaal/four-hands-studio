// Four Hands Engine: the tests of the audio tracks' player (ClipPlayer.h; docs/audio-engine.md, 16).
//
//   --selftest also runs clipSelfTest() (codes 100 to 109); alone, --clip-test.
//   --play-clips <folder> [seconds] [from]: the listening test on a real sound card (ClipTest.h).
#include "ClipTest.h"

#include "AudioImport.h"
#include "AudioStretch.h"
#include "ClipPlayer.h"
#include "Engine.h"
#include "Sequencer.h"

#include <iostream>
#include <thread>

namespace fh
{
namespace
{
constexpr double kRate = 48000.0;
constexpr int kBlock = 480;   // the block Windows gives in shared mode (10 ms)

juce::int64 sampleOf (double t) { return (juce::int64) std::llround (t * kRate); }

/** Writes a 24-bit WAV whose sample `i` of channel `c` is `value (i, c)`. */
bool writeWav (const juce::File& file, double rate, int channels, double seconds, const std::function<float (juce::int64, int)>& value)
{
    file.deleteFile();
    std::unique_ptr<juce::OutputStream> stream = std::make_unique<juce::FileOutputStream> (file);
    auto options = juce::AudioFormatWriterOptions{}.withSampleRate (rate).withNumChannels (channels).withBitsPerSample (24);
    juce::WavAudioFormat format;
    auto writer = format.createWriterFor (stream, options);
    if (writer == nullptr)
        return false;
    const auto length = (juce::int64) std::llround (seconds * rate);
    juce::AudioBuffer<float> chunk (channels, 4096);
    for (juce::int64 at = 0; at < length; at += chunk.getNumSamples())
    {
        const int n = (int) juce::jmin ((juce::int64) chunk.getNumSamples(), length - at);
        for (int c = 0; c < channels; ++c)
            for (int i = 0; i < n; ++i)
                chunk.setSample (c, i, value (at + i, c));
        if (! writer->writeFromAudioSampleBuffer (chunk, 0, n))
            return false;
    }
    return true;
}

/** The events that start clip `clip` of `slot` at song time `t`, `offset` seconds into its file. */
void addStart (std::vector<Sequencer::Event>& to, int slot, double t, int clip, double offset, int voice, const ClipPlayer::Shape& shape = {})
{
    auto messages = ClipPlayer::shapeMessages (shape);
    for (const auto& bytes : ClipPlayer::startMessages (clip, offset, voice))
        messages.push_back (bytes);
    for (const auto& bytes : messages)
    {
        Sequencer::Event e;
        e.t = t;
        e.slot = slot;
        std::copy (bytes.begin(), bytes.end(), e.data);
        to.push_back (e);
    }
}

void addStop (std::vector<Sequencer::Event>& to, int slot, double t, int voice)
{
    Sequencer::Event e;
    e.t = t;
    e.slot = slot;
    const auto bytes = ClipPlayer::stopMessage (voice);
    std::copy (bytes.begin(), bytes.end(), e.data);
    to.push_back (e);
}

std::shared_ptr<Sequencer::Plan> planOf (std::vector<Sequencer::Event> events, double end)
{
    auto p = std::make_shared<Sequencer::Plan>();
    std::stable_sort (events.begin(), events.end(), [] (const auto& a, const auto& b) { return a.t < b.t; });
    p->events = std::move (events);
    p->end = end;
    return p;
}

struct Rig
{
    Engine engine;
    Sequencer seq { engine };
    std::vector<ClipPlayer*> players;
    juce::AudioBuffer<float> out { 2, kBlock };
    std::vector<float> left;   // everything the engine played, from its sample 0

    explicit Rig (int tracks)
    {
        engine.prepareOffline (kRate, kBlock);
        for (int s = 0; s < tracks; ++s)
        {
            auto p = std::make_unique<ClipPlayer>();
            players.push_back (p.get());
            engine.loadInstance (s, std::move (p));
        }
    }
    /** Runs the engine block by block, the sequencer feeding before each one; `paced`: as a sound card would. */
    void run (double seconds, bool paced = false)
    {
        const int blocks = (int) std::ceil (seconds * kRate / kBlock);
        const auto t0 = juce::Time::getMillisecondCounterHiRes();
        for (int b = 0; b < blocks; ++b)
        {
            seq.feed (engine.currentPosition());
            out.clear();
            engine.renderOffline (out);
            left.insert (left.end(), out.getReadPointer (0), out.getReadPointer (0) + kBlock);
            if (paced)
            {
                const auto due = t0 + (b + 1) * 1000.0 * kBlock / kRate;
                if (const auto wait = due - juce::Time::getMillisecondCounterHiRes(); wait > 0)
                    juce::Thread::sleep ((int) wait);
            }
        }
    }
    float at (juce::int64 sample) const { return sample >= 0 && sample < (juce::int64) left.size() ? left[(size_t) sample] : 0.0f; }
    juce::int64 firstSound (juce::int64 from) const
    {
        for (auto i = juce::jmax ((juce::int64) 0, from); i < (juce::int64) left.size(); ++i)
            if (std::abs (left[(size_t) i]) > 1.0e-4f)
                return i;
        return -1;
    }
};
} // namespace

int clipSelfTest()
{
    std::cout << "Audio tracks (clip player)" << std::endl;
    const auto dir = juce::File::getSpecialLocation (juce::File::tempDirectory).getChildFile ("fh-clip-selftest");
    dir.deleteRecursively();
    dir.createDirectory();
    const int fade = (int) std::lround (ClipPlayer::kFadeSeconds * kRate);

    // The files: a level (to find a start), and ramps (the value says where in the file it is).
    const auto level = dir.getChildFile ("level.wav");
    const auto ramp48 = dir.getChildFile ("ramp48.wav");
    const auto ramp44 = dir.getChildFile ("ramp44-mono.wav");
    const double rampSeconds = 4.0;
    auto rampValue = [] (double fraction) { return 0.1f + 0.8f * (float) fraction; };
    bool written = writeWav (level, kRate, 2, 2.0, [] (juce::int64, int) { return 0.5f; })
                   && writeWav (ramp48, kRate, 2, rampSeconds, [&] (juce::int64 i, int) { return rampValue ((double) i / (rampSeconds * kRate)); })
                   && writeWav (ramp44, 44100.0, 1, rampSeconds, [&] (juce::int64 i, int) { return rampValue ((double) i / (rampSeconds * 44100.0)); });
    if (! written)
    {
        std::cout << "FAIL could not write the test files in " << dir.getFullPathName() << std::endl;
        return 100;
    }
    // Where a ramp is (in its file's seconds) from what the engine played, at the gain it plays at.
    auto whereInRamp = [&] (float played, float gain) { return ((played / gain) - 0.1) / 0.8 * rampSeconds; };

    // 100: a clip starts at its exact sample and ends (with its fade) where its note-off is.
    float gain = 0;
    {
        Rig r (1);
        r.players[0]->setClips ({ level.getFullPathName() });
        r.players[0]->setNonRealtime (true);   // like an export: every sample, however slow the disk
        r.run (0.07);   // the engine has been running a while: the song starts mid-block
        const auto start = r.engine.currentPosition();
        std::vector<Sequencer::Event> ev;
        addStart (ev, 0, 0.3, 0, 0.0, 0);
        addStop (ev, 0, 1.0, 0);
        r.seq.play (planOf (ev, 1.5), 0.0, 0.0);
        r.run (1.3);
        const auto first = r.firstSound (start);
        gain = r.at (start + sampleOf (0.5)) / 0.5f;
        const bool ends = std::abs (r.at (start + sampleOf (1.0) - 1) / gain - 0.5f) < 1.0e-3f
                          && std::abs (r.at (start + sampleOf (1.0) + fade)) < 1.0e-6f;
        std::cout << "  start at sample " << (first - start) << " (expected " << sampleOf (0.3) << "), gain " << gain << ", ends " << (ends ? "yes" : "no") << std::endl;
        if (first != start + sampleOf (0.3) || gain <= 0.0f || ! ends)
        {
            std::cout << "FAIL a clip did not start or end at its sample" << std::endl;
            return 100;
        }
    }

    // 101: the song starts in the middle of a clip of another rate (44.1 kHz, mono): it sounds from
    // the right place in the file, fading in, and follows it at the device's rate.
    {
        Rig r (1);
        r.players[0]->setClips ({ ramp44.getFullPathName() });
        r.players[0]->setNonRealtime (true);
        const auto start = r.engine.currentPosition();
        // The clip starts at 0.5 in the song; the song plays from 1.0: 0.5 s into the file.
        auto plan = planOf ({}, 4.0);
        addStart (plan->start, 0, 1.0, 0, 0.5, 0);
        r.seq.play (plan, 1.0, 0.0);
        r.run (1.2);
        double worst = 0;
        for (const double s : { 0.05, 0.4, 1.0 })
        {
            const auto got = whereInRamp (r.at (start + sampleOf (s)), gain);
            worst = juce::jmax (worst, std::abs (got - (0.5 + s)) * 44100.0);
        }
        const bool fadesIn = std::abs (r.at (start)) < 1.0e-3f && std::abs (r.at (start + fade / 2)) < 0.6f * gain * rampValue (0.5 / rampSeconds);
        std::cout << "  mid-clip start at 44.1 kHz: off by " << juce::String (worst, 2) << " samples of the file, fades in " << (fadesIn ? "yes" : "no") << std::endl;
        if (worst > 3.0 || ! fadesIn)
        {
            std::cout << "FAIL a clip started mid-way did not sound from the right place" << std::endl;
            return 101;
        }
    }

    // 102: the loop starts again, and the clip with it, from where the loop's start falls in the file.
    {
        Rig r (1);
        r.players[0]->setClips ({ ramp48.getFullPathName() });
        r.players[0]->setNonRealtime (true);
        const auto start = r.engine.currentPosition();
        std::vector<Sequencer::Event> ev;
        addStart (ev, 0, 0.5, 0, 0.0, 0);   // the clip from 0.5 to the end of its file (4.5)
        addStop (ev, 0, 2.0, 0);            // the loop's end cuts it
        auto plan = planOf (ev, 6.0);
        plan->loop = true;
        plan->loopStart = 1.0;
        plan->loopEnd = 2.0;
        addStart (plan->wrap, 0, 1.0, 0, 0.5, 0);   // at the loop's start the clip is 0.5 s in
        r.seq.play (plan, 0.0, 0.0);
        r.run (3.3);
        double worst = 0;
        // Before the loop's end (1.5 s into the file), then 0.1 s into each pass again (0.6 s in).
        const std::pair<double, double> checks[] = { { 1.9, 1.4 }, { 2.1, 0.6 }, { 3.1, 0.6 }, { 2.9, 1.4 } };
        for (const auto& [song, file] : checks)
            worst = juce::jmax (worst, std::abs (whereInRamp (r.at (start + sampleOf (song)), gain) - file) * kRate);
        std::cout << "  loop: off by " << juce::String (worst, 2) << " samples on each pass" << std::endl;
        if (worst > 2.0)
        {
            std::cout << "FAIL the clip did not start again with the loop" << std::endl;
            return 102;
        }
    }

    // 103: a file that is not there (moved, deleted) is reported and is silence; nothing breaks.
    {
        Rig r (1);
        const auto failed = r.players[0]->setClips ({ dir.getChildFile ("missing.wav").getFullPathName(), level.getFullPathName() });
        r.players[0]->setNonRealtime (true);
        const auto start = r.engine.currentPosition();
        std::vector<Sequencer::Event> ev;
        addStart (ev, 0, 0.1, 0, 0.0, 0);
        addStart (ev, 0, 0.1, 1, 0.0, 1);
        r.seq.play (planOf (ev, 1.0), 0.0, 0.0);
        r.run (0.5);
        const auto first = r.firstSound (start);
        std::cout << "  missing file reported: " << failed.size() << ", the other plays: " << (first >= 0 ? "yes" : "no") << std::endl;
        if (failed.size() != 1 || first < 0)
        {
            std::cout << "FAIL a missing file was not handled" << std::endl;
            return 103;
        }
    }

    // 104: ten tracks at once, in real time, half of them starting in the middle of their file:
    // nothing comes late from disk, because each start is announced as soon as it is placed.
    {
        // Files longer than what a stream reads ahead from their start (ClipPlayer::kAheadSeconds),
        // and starts beyond it: without the announcement they would come late.
        constexpr int tracks = 10;
        const double seconds = 12.0;
        juce::StringArray files;
        for (int t = 0; t < tracks; ++t)
        {
            const auto f = dir.getChildFile ("stem" + juce::String (t) + ".wav");
            const double hz = 110.0 * (t + 1);
            writeWav (f, kRate, 2, seconds, [hz] (juce::int64 i, int c) { return 0.05f * (float) std::sin (2.0 * juce::MathConstants<double>::pi * hz * (double) i / kRate + c); });
            files.add (f.getFullPathName());
        }
        Rig r (tracks);
        for (int t = 0; t < tracks; ++t)
            r.players[(size_t) t]->setClips ({ files[t] });
        std::vector<Sequencer::Event> ev;
        for (int t = 0; t < tracks; ++t)
            addStart (ev, t, 0.3 + 0.07 * t, 0, (t % 2) ? 7.0 + 0.3 * t : 0.0, 0);
        r.seq.play (planOf (ev, 4.0), 0.0, 0.0);
        r.run (2.5, true);
        juce::int64 missing = 0;
        int starts = 0, late = 0;
        for (auto* p : r.players)
        {
            const auto s = p->takeStats();
            missing += s.missing;
            starts += s.starts;
            late += s.late;
        }
        const auto q = r.seq.takeStats();
        std::cout << "  ten tracks in real time: " << starts << " starts, " << late << " late from disk, " << missing << " samples missing; least margin "
                  << juce::String (q.aheadMinMs, 1) << " ms" << std::endl;
        if (starts != tracks || late != 0 || missing != 0)
        {
            std::cout << "FAIL the clips did not come from disk in time" << std::endl;
            return 104;
        }
    }
    // 105: importing a FLAC file: decoded once to a 24-bit WAV of the same length and rate, and its
    // waveform (one byte per 10 ms) loud where the file is loud and silent where it is silent.
    {
        const auto flac = dir.getChildFile ("source.flac");
        {
            flac.deleteFile();
            std::unique_ptr<juce::OutputStream> stream = std::make_unique<juce::FileOutputStream> (flac);
            auto options = juce::AudioFormatWriterOptions{}.withSampleRate (44100.0).withNumChannels (2).withBitsPerSample (24);
            auto writer = juce::FlacAudioFormat().createWriterFor (stream, options);
            juce::AudioBuffer<float> b (2, 44100);   // 1 s: silence, then 0.5 s at full level
            b.clear();
            for (int i = 22050; i < 44100; ++i)
                b.setSample (1, i, (i % 2) ? 0.99f : -0.99f);
            if (writer == nullptr || ! writer->writeFromAudioSampleBuffer (b, 0, b.getNumSamples()))
            {
                std::cout << "FAIL could not write the FLAC test file" << std::endl;
                return 105;
            }
        }
        const auto wav = dir.getChildFile ("Audio").getChildFile ("x.wav");
        const auto peaks = dir.getChildFile ("Audio").getChildFile ("x.peaks");
        int calls = 0;
        const auto done = importAudio (flac, wav, peaks, [&] (double) { ++calls; return true; });
        juce::AudioFormatManager f;
        f.registerBasicFormats();
        std::unique_ptr<juce::AudioFormatReader> back (f.createReaderFor (wav));
        juce::MemoryBlock bytes;
        peaks.loadFileAsData (bytes);
        const auto* p = static_cast<const juce::uint8*> (bytes.getData());
        const bool shape = bytes.getSize() == 100 && p[10] == 0 && p[49] == 0 && p[60] >= 250 && p[99] >= 250;
        std::cout << "  import FLAC: " << (done.error.isEmpty() ? "ok" : done.error) << ", " << done.seconds << " s at " << done.rate << " Hz, WAV "
                  << (back != nullptr ? juce::String (back->bitsPerSample) + " bit, " + juce::String (back->lengthInSamples) + " samples" : juce::String ("missing"))
                  << ", waveform " << (int) bytes.getSize() << " values " << (shape ? "right" : "wrong") << std::endl;
        if (! done.error.isEmpty() || back == nullptr || back->bitsPerSample != 24 || back->lengthInSamples != 44100 || back->sampleRate != 44100.0 || ! shape || calls == 0)
        {
            std::cout << "FAIL a FLAC file was not prepared as a WAV with its waveform" << std::endl;
            return 105;
        }
    }
    // 106: a clip's file changes while the song plays (it finished adjusting to the tempo): it goes
    // on from where the song is, at its point of the new file, with the next plan; and it still ends.
    {
        Rig r (1);
        r.players[0]->setClips ({ dir.getChildFile ("not-yet.wav").getFullPathName() });
        r.players[0]->setNonRealtime (true);
        const auto start = r.engine.currentPosition();
        std::vector<Sequencer::Event> ev;
        addStart (ev, 0, 0.5, 0, 0.25, 0);
        addStop (ev, 0, 3.0, 0);
        r.seq.play (planOf (ev, 4.0), 0.0, 0.0);
        r.run (1.5);
        const bool silent = r.firstSound (start) < 0;
        r.players[0]->setClips ({ ramp48.getFullPathName() });
        r.seq.clipsChanged (0);
        r.seq.update (planOf (ev, 4.0));
        r.run (2.0);
        // 2.5 in the song is 2.0 after the clip's start, and it starts 0.25 s into its file.
        const auto off = std::abs (whereInRamp (r.at (start + sampleOf (2.5)), gain) - 2.25) * kRate;
        const bool ends = std::abs (r.at (start + sampleOf (3.0) + fade)) < 1.0e-6f;
        std::cout << "  a file that arrives while playing: silent before " << (silent ? "yes" : "no") << ", off by " << juce::String (off, 2) << " samples, ends "
                  << (ends ? "yes" : "no") << std::endl;
        if (! silent || off > 2.0 || ! ends)
        {
            std::cout << "FAIL a clip did not go on when its file changed" << std::endl;
            return 106;
        }
    }

    // 108: a clip's volume and its fades (A2), from its start and from the middle of its way in; and
    // the next clip on the same track, which has none, sounds as always.
    const auto flat = dir.getChildFile ("flat.wav");
    writeWav (flat, kRate, 2, 8.0, [] (juce::int64, int) { return 0.4f; });
    ClipPlayer::Shape shape;
    shape.gain = -600;
    shape.fadeIn = 1000000;
    shape.fadeOut = 2000000;
    shape.length = 4000000;
    const double down = juce::Decibels::decibelsToGain (-6.0);
    {
        auto levelAt = [&] (double t) {   // seconds into the clip, from the definition
            const double in = t < 1.0 ? std::sin (juce::MathConstants<double>::halfPi * t) : 1.0;
            const double out = t > 2.0 ? std::sin (juce::MathConstants<double>::halfPi * (4.0 - t) / 2.0) : 1.0;
            return down * in * out;
        };
        double worst = 0;
        for (const double from : { 0.0, 0.8 })
        {
            Rig r (1);
            r.players[0]->setClips ({ flat.getFullPathName() });
            r.players[0]->setNonRealtime (true);
            const auto start = r.engine.currentPosition();
            std::vector<Sequencer::Event> ev;
            addStart (ev, 0, 0.5, 0, 0.0, 0, shape);
            addStop (ev, 0, 4.5, 0);
            addStart (ev, 0, 4.6, 0, 0.0, 1);
            auto plan = planOf (ev, 6.0);
            if (from > 0)
            {
                auto mid = shape;
                mid.at = (juce::int64) ((from - 0.5) * 1.0e6);
                addStart (plan->start, 0, from, 0, from - 0.5, 0, mid);
            }
            r.seq.play (plan, from, 0.0);
            r.run (5.2 - from);
            for (const double t : { 0.55, 0.85, 1.0, 1.4, 2.0, 3.0, 3.5, 4.0, 4.4, 4.49 })
                if (t > from + 0.01)
                    worst = juce::jmax (worst, std::abs (r.at (start + sampleOf (t - from)) / gain / 0.4 - levelAt (t - 0.5)));
            worst = juce::jmax (worst, std::abs (r.at (start + sampleOf (5.0 - from)) / gain / 0.4 - 1.0));
        }
        std::cout << "  volume and fades: off by " << juce::String (worst, 5) << " at most" << std::endl;
        if (worst > 1.0e-3)
        {
            std::cout << "FAIL a clip's volume or fades are not the ones asked for" << std::endl;
            return 108;
        }
    }
    // 109: the clip under the playhead changes: its volume (it moves there without a click), then it
    // is cut in two just behind (the second half goes on where the first was), then moved later (it
    // sounds from its new place), then moved away (silence). An update that changes nothing is not heard.
    {
        const auto tone = dir.getChildFile ("ramp-long.wav");
        writeWav (tone, kRate, 2, 8.0, [&] (juce::int64 i, int) { return 0.1f + 0.4f * (float) ((double) i / (8.0 * kRate)); });
        auto whereNow = [&] (float played, double at) { return (played / gain / at - 0.1) / 0.4 * 8.0; };
        Rig r (1);
        r.players[0]->setClips ({ tone.getFullPathName() });
        r.players[0]->setNonRealtime (true);
        const auto start = r.engine.currentPosition();
        auto clipAt = [&] (double at, const ClipPlayer::Shape& s) {
            std::vector<Sequencer::Event> ev;
            addStart (ev, 0, at, 0, 0.0, 0, s);
            addStop (ev, 0, at + 8.0, 0);
            return planOf (ev, 10.0);
        };
        r.seq.play (clipAt (0.0, {}), 0.0, 0.0);
        r.run (0.5);
        r.seq.update (clipAt (0.0, {}));
        r.run (0.5);
        const auto unheard = r.players[0]->takeStats().starts;
        ClipPlayer::Shape quiet;
        quiet.gain = -600;
        quiet.length = 8000000;
        r.seq.update (clipAt (0.0, quiet));
        r.run (0.5);
        float jump = 0;
        for (auto i = start + sampleOf (0.1); i < start + sampleOf (1.4); ++i)
            jump = juce::jmax (jump, std::abs (r.at (i + 1) - r.at (i)) / gain);
        const auto afterVolume = whereNow (r.at (start + sampleOf (1.45)), down);
        const auto still = r.players[0]->takeStats().starts;
        {
            // Cut at 1.2, behind the playhead: the first half has ended, the second is another voice.
            std::vector<Sequencer::Event> ev;
            addStart (ev, 0, 0.0, 0, 0.0, 0, quiet);
            addStop (ev, 0, 1.2, 0);
            addStart (ev, 0, 1.2, 0, 1.2, 1, quiet);
            addStop (ev, 0, 8.0, 1);
            r.seq.update (planOf (ev, 10.0));
        }
        r.run (0.5);
        for (auto i = start + sampleOf (1.4); i < start + sampleOf (1.9); ++i)
            jump = juce::jmax (jump, std::abs (r.at (i + 1) - r.at (i)) / gain);
        const auto afterCut = whereNow (r.at (start + sampleOf (1.95)), down);
        r.seq.update (clipAt (1.0, {}));
        r.run (0.5);
        const auto afterMove = whereNow (r.at (start + sampleOf (2.45)), 1.0);
        r.seq.update (clipAt (5.0, {}));
        r.run (0.5);
        const bool gone = std::abs (r.at (start + sampleOf (2.95))) < 1.0e-6f;
        std::cout << "  changes under the playhead: starts again " << (unheard - 1 + still) << " times for nothing, biggest step " << juce::String (jump, 4) << ", at " << juce::String (afterVolume, 3)
                  << ", " << juce::String (afterCut, 3) << " and " << juce::String (afterMove, 3) << " s of the file, gone " << (gone ? "yes" : "no") << std::endl;
        if (unheard != 1 || still != 0 || jump > 0.005f || std::abs (afterVolume - 1.45) > 0.01 || std::abs (afterCut - 1.95) > 0.01 || std::abs (afterMove - 1.45) > 0.01 || ! gone)
        {
            std::cout << "FAIL a clip did not take a change made while it sounded" << std::endl;
            return 109;
        }
    }

    // 107: a file at another tempo (A4): clicks at 90 BPM, taken to 75 BPM and from halfway up
    // a ramp to 120, fall where the map says, and the new file is as long as it says.
    {
        const auto clicks = dir.getChildFile ("clicks.wav");
        const auto fitted = dir.getChildFile ("Ajustados").getChildFile ("clicks.wav");
        constexpr double beat = 60.0 / 90.0;
        constexpr int beats = 16;
        writeWav (clicks, 44100.0, 2, beats * beat, [] (juce::int64 i, int) {
            const double since = std::fmod ((double) i / 44100.0, beat);
            return since < 0.05 ? (float) (0.8 * std::exp (-since * 120.0) * std::sin (2.0 * juce::MathConstants<double>::pi * 1500.0 * since)) : 0.0f;
        });
        auto placed = [] (double b) { return b <= 8 ? b * 60.0 / 75.0 : 8 * 60.0 / 75.0 + 60.0 / 5.625 * std::log ((75.0 + 5.625 * (b - 8)) / 75.0); };
        std::vector<std::pair<double, double>> map;
        for (int half = 0; half <= beats * 2; ++half)
            map.push_back ({ half * 0.5 * beat, placed (half * 0.5) });
        int calls = 0;
        const auto began = juce::Time::getMillisecondCounterHiRes();
        const auto done = stretchAudio (clicks, fitted, map, 0.0, false, [&] (double) { ++calls; return true; });
        const auto took = (juce::Time::getMillisecondCounterHiRes() - began) / 1000.0;
        juce::AudioFormatManager f;
        f.registerBasicFormats();
        std::unique_ptr<juce::AudioFormatReader> back (f.createReaderFor (fitted));
        double worst = 0;
        bool length = false;
        if (back != nullptr)
        {
            length = back->lengthInSamples == (juce::int64) std::llround (placed (beats) * 44100.0);
            juce::AudioBuffer<float> b (2, (int) back->lengthInSamples);
            back->read (&b, 0, b.getNumSamples(), 0, true, true);
            for (int k = 1; k < beats; ++k)
            {
                // The loudest moment near where the click belongs.
                const int want = (int) std::lround (placed (k) * 44100.0);
                int at = want;
                float most = 0;
                for (int i = juce::jmax (0, want - 8820); i < juce::jmin (b.getNumSamples(), want + 8820); ++i)
                    if (const float v = std::abs (b.getSample (0, i)); v > most)
                    {
                        most = v;
                        at = i;
                    }
                worst = juce::jmax (worst, most > 0.1f ? std::abs (at - want) / 44.1 : 1000.0);
            }
        }
        const bool stops = stretchAudio (clicks, dir.getChildFile ("Ajustados").getChildFile ("no.wav"), map, 0.0, false, [] (double) { return false; }).error == "Cancelled"
                           && ! dir.getChildFile ("Ajustados").getChildFile ("no.wav").exists();
        std::cout << "  stretched: " << (done.error.isEmpty() ? "ok" : done.error) << ", clicks off by " << juce::String (worst, 1) << " ms at most, " << juce::String (beats * beat, 1)
                  << " s of audio in " << juce::String (took, 1) << " s, cancels " << (stops ? "yes" : "no") << std::endl;
        if (! done.error.isEmpty() || ! length || worst > 10.0 || calls == 0 || ! stops)
        {
            std::cout << "FAIL a file was not taken to another tempo" << std::endl;
            return 107;
        }
    }
    dir.deleteRecursively();
    return 0;
}

int playClips (const juce::File& folder, double seconds, double from)
{
    juce::Array<juce::File> files;
    for (const auto& entry : juce::RangedDirectoryIterator (folder, false, "*.wav;*.mp3;*.flac;*.aif;*.aiff;*.ogg", juce::File::findFiles))
        files.add (entry.getFile());
    files.sort();
    if (files.isEmpty())
    {
        std::cout << "FAIL no audio files in " << folder.getFullPathName() << std::endl;
        return 2;
    }
    files.removeRange (kSlots, files.size());
    Engine engine;
    if (const auto problem = engine.openDevice(); problem.isNotEmpty())
    {
        std::cout << "FAIL the sound card: " << problem << std::endl;
        return 3;
    }
    engine.setProtection (60);   // the app's default (PROTECTION_LEVELS.medium)
    std::cout << "Sound card: " << engine.deviceText() << std::endl;
    std::vector<ClipPlayer*> players;
    juce::AudioFormatManager formats;
    formats.registerBasicFormats();
    double longest = 0;
    std::vector<Sequencer::Event> starts;
    for (int i = 0; i < files.size(); ++i)
    {
        auto p = std::make_unique<ClipPlayer>();
        if (const auto failed = p->setClips ({ files[i].getFullPathName() }); ! failed.isEmpty())
        {
            std::cout << "  cannot read " << files[i].getFileName() << std::endl;
            continue;
        }
        if (auto r = std::unique_ptr<juce::AudioFormatReader> (formats.createReaderFor (files[i])))
            longest = juce::jmax (longest, (double) r->lengthInSamples / r->sampleRate);
        const int slot = (int) players.size();
        players.push_back (p.get());
        engine.loadInstance (slot, std::move (p));
        std::cout << "  track " << (slot + 1) << ": " << files[i].getFileName() << std::endl;
    }
    if (players.empty())
        return 4;
    // Asked to start past the end of every file: from their middle instead, so there is something to hear.
    if (from > 0 && from >= longest - 1.0)
    {
        from = std::floor (longest / 2.0);
        std::cout << "  the files are shorter: starting at " << juce::String (juce::roundToInt (from)) << " s instead" << std::endl;
    }
    seconds = juce::jmin (seconds, juce::jmax (1.0, longest - from));
    // Every file from the song's start; playing from `from`, they start that far in.
    for (int slot = 0; slot < (int) players.size(); ++slot)
        addStart (starts, slot, from, 0, from, 0);
    auto plan = std::make_shared<Sequencer::Plan>();
    plan->start = starts;
    plan->end = from + seconds;
    Sequencer seq (engine);
    seq.start();
    engine.takeStats();
    std::cout << "Playing " << players.size() << " tracks for " << juce::String (juce::roundToInt (seconds)) << " s from " << juce::String (from, 1) << " s" << std::endl;
    seq.play (plan, from, 0.3);
    juce::int64 missing = 0;
    int late = 0, overruns = 0, xruns = 0;
    double maxLoad = 0;
    for (int s = 0; s < (int) std::ceil (seconds + 0.5); ++s)
    {
        juce::Thread::sleep (1000);
        juce::int64 m = 0;
        int l = 0;
        for (auto* p : players)
        {
            const auto st = p->takeStats();
            m += st.missing;
            l += st.late;
        }
        const auto st = engine.takeStats();
        missing += m;
        late += l;
        overruns += st.overruns;
        xruns += juce::jmax (0, st.xruns);
        maxLoad = juce::jmax (maxLoad, st.maxLoad);
        std::cout << "  " << (s + 1) << " s: load " << juce::String (juce::roundToInt (st.maxLoad * 100.0)) << "%, late from disk " << l << ", samples missing " << m << ", blocks cut " << st.overruns << std::endl;
    }
    seq.stop();
    engine.panic();
    juce::Thread::sleep (100);
    seq.shutdown();
    std::cout << (missing == 0 && late == 0 && overruns == 0 ? "OK" : "PROBLEMS") << ": " << players.size() << " tracks, late from disk " << late << ", samples missing " << missing
              << ", blocks cut " << overruns << ", dropouts the driver counted " << xruns << ", worst load " << juce::String (juce::roundToInt (maxLoad * 100.0)) << "%" << std::endl;
    return missing == 0 && late == 0 && overruns == 0 ? 0 : 1;
}
} // namespace fh
