// Four Hands Engine: entry point.
//
//   FourHandsEngine --port 0 --token <t> --cache <file>   normal use: Four Hands starts it
//   FourHandsEngine --selftest <folder with VST3>          loads the first instrument, plays a note, exports
//                                                          offline and checks it sounds (exit code)
//   FourHandsEngine --render <bank> <song.mid> <out.wav>   plays a MIDI file with the built-in sounds
//                                                          offline, to compare them with the app's
//   FourHandsEngine --bench <folder with VST3> [strips] [seconds] [loop.wav]
//                                                          the load test (09/11/2026): many plugin tracks
//                                                          with effects, in real time, with a thread that
//                                                          talks to the engine like the app; prints where
//                                                          the time goes
//
// On start it prints "FH_ENGINE_READY <port>" so Four Hands knows where to connect. It quits when
// Four Hands goes (connection lost) or never comes (30 s): it must not outlive the app.
#include "CrashDump.h"
#include "Engine.h"
#include "Link.h"
#include "PreviewTest.h"
#include "SoundFontSynth.h"
#include "Effects.h"
#include "SequencerTest.h"
#include "ClipTest.h"
#include "Curves.h"
#include "TransitionTest.h"
#include "SamplerTest.h"
#include "KeptPlugins.h"
#include "PluginWindow.h"
#include "OutputFollow.h"
#include "SongPlaceTest.h"
#include "FreezeTest.h"
#include "ParamText.h"
#include "ParallelTest.h"
#include "TruePeak.h"

#include <cmath>
#include <iostream>
#include <thread>

namespace
{
juce::String argAfter (const juce::StringArray& args, const juce::String& name)
{
    const auto i = args.indexOf (name);
    return i >= 0 && i + 1 < args.size() ? args[i + 1].unquoted() : juce::String();
}

/** The true peak of a channel (TruePeak.h), as the master's meter reads it. */
float truePeakOf (const juce::AudioBuffer<float>& b, int channel, int start, int length)
{
    const auto& tp = fh::truePeakTaps();
    const float* x = b.getReadPointer (channel);
    float most = 0;
    for (int i = start + 11; i < start + length; ++i)
        for (int phase = 0; phase < 4; ++phase)
        {
            float acc = 0;
            for (int k = 0; k < 12; ++k)
                acc += x[i - 11 + k] * tp[(size_t) phase][(size_t) k];
            most = juce::jmax (most, std::abs (acc));
        }
    return most;
}

/** The S2 self test without a device: scan, load, play C4 for half a second, measure. */
int selfTest (const juce::String& folder)
{
    fh::Engine engine;
    const auto pedal = juce::File::getSpecialLocation (juce::File::tempDirectory).getChildFile ("fh-engine-selftest-scan.txt");
    engine.scan (juce::FileSearchPath (folder), pedal, [] (const juce::String& f, float) { std::cout << "scanning " << f << std::endl; });
    juce::PluginDescription chosen;
    bool found = false;
    for (const auto& d : engine.known().getTypes())
    {
        std::cout << "found " << d.name << " (" << d.pluginFormatName << (d.isInstrument ? ", instrument" : "") << ")" << std::endl;
        if (d.isInstrument && ! found)
        {
            chosen = d;
            found = true;
        }
    }
    if (! found)
    {
        std::cout << "FAIL no instrument found" << std::endl;
        return 2;
    }
    engine.prepareOffline (48000.0, 512);
    const auto problem = engine.load (0, chosen);
    if (problem.isNotEmpty())
    {
        std::cout << "FAIL load: " << problem << std::endl;
        return 3;
    }
    engine.schedule (0, 0.0, juce::MidiMessage::noteOn (1, 60, (juce::uint8) 100));
    engine.schedule (0, 0.5, juce::MidiMessage::noteOff (1, 60));
    juce::AudioBuffer<float> out (2, 48000);
    out.clear();
    engine.renderOffline (out);
    const auto during = out.getRMSLevel (0, 4800, 9600);
    const auto after = out.getRMSLevel (0, 40000, 4800);
    std::cout << "rms during " << during << " after " << after << std::endl;
    const auto state = engine.state (0);
    std::cout << "state " << (int) state.getSize() << " bytes" << std::endl;
    if (during < 0.001f)
    {
        std::cout << "FAIL silent" << std::endl;
        return 4;
    }
    if (after > during * 0.5f)
    {
        std::cout << "FAIL the note did not stop" << std::endl;
        return 5;
    }
    // F2.2: the plugin's strip. Half the fader halves the sound (dry); a reverb send leaves a tail.
    // Parte D: the send goes to bus 0, which has Four Hands' Reverb (the «Reverb» bus).
    auto sendToReverb = [&engine] (double level) {
        engine.setChain (fh::Engine::kBusChain, { fh::Engine::InsertSpec { "xr", "reverb", "", false, {} } });
        fh::Engine::Route strip;
        if (level > 0)
            strip.sends.push_back ({ 0, (float) level, false });
        engine.setRouting ({ { 0, strip } }, { { 0, fh::Engine::Route {} } }, { 0 }, 0);
    };
    auto play = [&engine, &sendToReverb] (double gain, double reverb) {
        engine.setMix (0, gain, 0.0);
        sendToReverb (reverb);
        engine.schedule (0, 0.0, juce::MidiMessage::noteOn (1, 60, (juce::uint8) 100));
        engine.schedule (0, 0.5, juce::MidiMessage::noteOff (1, 60));
        juce::AudioBuffer<float> b (2, 48000);
        b.clear();
        engine.renderOffline (b);
        return b;
    };
    const auto dry = play (0.5, 0.0);
    const auto half = dry.getRMSLevel (0, 4800, 9600);
    const auto wet = play (1.0, 1.0);
    const auto tail = wet.getRMSLevel (0, 40000, 4800);
    std::cout << "strip: rms at half fader " << half << " (" << half / during << " of full), reverb tail " << tail << std::endl;
    if (std::abs (half / during - 0.5f) > 0.08f)
    {
        std::cout << "FAIL the fader" << std::endl;
        return 6;
    }
    if (tail < 1e-5f)
    {
        std::cout << "FAIL no reverb from the send" << std::endl;
        return 7;
    }
    // F2.2 part B: a strip that goes off is silent at once, in the middle of a note (its plugin's
    // own tail stops; what it already sent to the Reverb bus rings out there, as in the DAWs).
    {
        engine.setMix (0, 1.0, 0.0, true);
        engine.schedule (0, 0.0, juce::MidiMessage::noteOn (1, 60, (juce::uint8) 100));
        engine.schedule (0, 1.0, juce::MidiMessage::noteOff (1, 60));
        juce::AudioBuffer<float> a (2, 14400), b (2, 14400);
        a.clear();
        b.clear();
        engine.renderOffline (a);
        engine.setMix (0, 1.0, 0.0, false);
        engine.takeMeters (false); // count from here on
        engine.renderOffline (b);
        const auto offStrip = engine.takeMeters (false)[0].peak;
        engine.setMix (0, 1.0, 0.0, true);
        juce::AudioBuffer<float> rest (2, 48000);
        engine.renderOffline (rest);
        const auto on = a.getRMSLevel (0, 4800, 4800);
        // The strip itself: the master may still carry the Reverb bus's tail of the tests before.
        std::cout << "strip off: rms on " << on << ", strip peak while off " << offStrip << std::endl;
        if (on < 0.001f || offStrip > 1e-9)
        {
            std::cout << "FAIL a strip that goes off keeps sounding" << std::endl;
            return 10;
        }
    }
    // The master fader: half the gain, half the sound.
    {
        engine.setMasterGain (0.5);
        const auto m = play (1.0, 0.0);
        engine.setMasterGain (1.0);
        const auto ratio = m.getRMSLevel (0, 4800, 9600) / during;
        std::cout << "master at half: " << ratio << " of full" << std::endl;
        if (std::abs (ratio - 0.5f) > 0.08f)
        {
            std::cout << "FAIL the master fader" << std::endl;
            return 11;
        }
    }
    // F2.4, automation (docs/audio-engine.md, 10.4): lanes move the fader, the balance, a send, the
    // master, a plugin's parameter and an own effect's, and sound the same whatever the block size.
    {
        using T = fh::Engine::AutomationTarget;
        T gainT;
        gainT.kind = T::gain;
        auto held = [&engine] (double seconds) {
            engine.schedule (0, 0.0, juce::MidiMessage::noteOn (1, 60, (juce::uint8) 100));
            engine.schedule (0, seconds, juce::MidiMessage::noteOff (1, 60));
            juce::AudioBuffer<float> b (2, (int) (seconds * 48000) + 48000);
            b.clear();
            engine.renderOffline (b);
            return b;
        };
        auto rmsAt = [] (const juce::AudioBuffer<float>& b, int ch, double second) {
            return b.getRMSLevel (ch, (int) (second * 48000) - 1200, 2400);
        };
        engine.setMix (0, 1.0, 0.0);
        sendToReverb (0.0);
        // A fade in from -24 dB to 0 dB over one second, in a straight line in dB.
        auto fadeIn = [&] {
            // What the reverb tests before left in the Reverb bus dies away first: the two runs compare clean.
            juce::AudioBuffer<float> quiet (2, 192000);
            engine.renderOffline (quiet);
            engine.automate (gainT, true, { { 0.0, -24.0 }, { 1.0, 0.0 } }, true);
            return held (1.0);
        };
        const auto fade = fadeIn();
        const auto quarter = rmsAt (fade, 0, 0.25) / during, middle = rmsAt (fade, 0, 0.5) / during, late = rmsAt (fade, 0, 0.9) / during;
        engine.panic();
        const auto frozen = engine.automationValue (gainT);
        std::cout << "automation: fade at 0.25 s " << quarter << " (-18 dB is 0.126), at 0.5 s " << middle << " (-12 dB is 0.251), at 0.9 s "
                  << late << " (-2.4 dB is 0.759), held after stop " << frozen << " dB" << std::endl;
        if (std::abs (quarter - 0.126f) > 0.02f || std::abs (middle - 0.251f) > 0.03f || std::abs (late - 0.759f) > 0.06f)
        {
            std::cout << "FAIL the gain lane" << std::endl;
            return 54;
        }
        if (std::abs (frozen) > 0.01)
        {
            std::cout << "FAIL a lane does not keep its value after a stop" << std::endl;
            return 55;
        }
        // The same fade with blocks of 128: the same samples (the lines step every 32 samples of the song).
        engine.prepareOffline (48000.0, 128);
        const auto small = fadeIn();
        engine.prepareOffline (48000.0, 512);
        float worst = 0;
        for (int i = 0; i < fade.getNumSamples(); ++i)
            worst = juce::jmax (worst, std::abs (fade.getSample (0, i) - small.getSample (0, i)));
        std::cout << "automation: largest difference between blocks of 512 and 128 " << worst << std::endl;
        if (worst > 1e-5f)
        {
            std::cout << "FAIL the automation depends on the block size" << std::endl;
            return 56;
        }
        engine.clearAutomation (gainT);
        // A cursor jump (reset): the lane starts from where it is, not from the old points.
        engine.automate (gainT, true, { { 0.0, -6.0 } }, true);
        engine.automate (gainT, true, { { 0.0, -12.0 } }, true);
        const auto jumped = engine.automationValue (gainT);
        engine.clearAutomation (gainT);

        // Balance all the way left; then the master at -6 dB.
        T panT;
        panT.kind = T::pan;
        engine.automate (panT, false, { { 0.0, -1.0 } }, true);
        const auto left = held (0.5);
        engine.clearAutomation (panT);
        const auto rightSide = rmsAt (left, 1, 0.25), leftSide = rmsAt (left, 0, 0.25);
        T masterT;
        masterT.kind = T::master;
        engine.automate (masterT, true, { { 0.0, -6.0206 } }, true);
        const auto masterHalf = rmsAt (held (0.5), 0, 0.25) / during;
        engine.clearAutomation (masterT);
        // The instrument's own "Gain" (the test synth's parameter 0), from 1 to 0 over a second.
        T pluginT;
        pluginT.kind = T::param;
        pluginT.index = 0;
        pluginT.paramIndex = 0;
        engine.automate (pluginT, false, { { 0.0, 1.0 }, { 1.0, 0.0 } }, true);
        const auto pluginFade = held (1.0);
        engine.clearAutomation (pluginT);
        bool ok = false;
        engine.setParameter ({}, 0, 0, 1.0f, {}, ok);
        const auto pluginMiddle = rmsAt (pluginFade, 0, 0.5) / during;
        // A real VST3 that shows its values but answers 0 to any text, as ShaperBox 3 does (ParamText.h).
        for (const auto& p : engine.parameters ({}, 0))
        {
            const bool level = p.name == "Deaf Level";
            if (p.name != "Deaf Mix" && ! level)
                continue;
            bool took = false, refused = true;
            float set = -1;
            const auto shown = engine.setParameter ({}, 0, p.index, 0, level ? "-12 dB" : "0.50", took, &set);
            const auto lane = engine.parameterValueFor ({}, 0, p.index, level ? "-30" : "25 %");
            const auto range = engine.setParameter ({}, 0, p.index, 0, level ? "20 dB" : "Saw", refused);
            const auto kept = engine.parameters ({}, 0)[(size_t) p.index].value;
            std::cout << "plugin that cannot read text: " << p.name << " reads " << shown << " (" << set << "), for automation " << lane << ", refused with \"" << range << "\"" << std::endl;
            if (! took || std::abs (set - (level ? 0.8f : 0.5f)) > 0.002f || std::abs (lane - (level ? 0.5f : 0.25f)) > 0.002f || refused || std::abs (kept - set) > 1e-6f)
            {
                std::cout << "FAIL a value by text in a plugin that cannot read it" << std::endl;
                return 113;
            }
        }
        std::cout << "automation: after a jump " << jumped << " dB, balance left L " << leftSide << " R " << rightSide << ", master -6 dB " << masterHalf
                  << ", plugin parameter at half way " << pluginMiddle << std::endl;
        if (std::abs (jumped + 12.0) > 0.01 || rightSide > 1e-4f || leftSide < 0.001f || std::abs (masterHalf - 0.5f) > 0.06f || std::abs (pluginMiddle - 0.5f) > 0.08f)
        {
            std::cout << "FAIL the pan, master or plugin lane" << std::endl;
            return 57;
        }
        // An own effect: the limiter (12 dB in) with its ceiling from 0 dB down to -12 dB; the end never passes 0.251.
        {
            using Spec = fh::Engine::InsertSpec;
            engine.setChain (0, { Spec { "xa", "limiter", "", false, { { "gain", 12 }, { "ceiling", 0 } } } });
            T ceilT;
            ceilT.kind = T::param;
            ceilT.id = "xa";
            ceilT.name = "ceiling";
            engine.automate (ceilT, false, { { 0.0, 0.0 }, { 0.5, -12.0 } }, true);
            const auto b = held (1.0);
            engine.clearAutomation (ceilT);
            engine.setChain (0, {});
            const auto start = b.getMagnitude (0, 2400, 2400), end = b.getMagnitude (0, 36000, 9600);
            std::cout << "automation: limiter ceiling, peak at the start " << start << ", at the end " << end << " (ceiling 0.251)" << std::endl;
            if (end > 0.2512f + 1e-3f || start < 0.3f)
            {
                std::cout << "FAIL the own effect's lane" << std::endl;
                return 58;
            }
        }
        // A send closed by its lane leaves no reverb; open, it does.
        {
            sendToReverb (1.0);
            T sendT;
            sendT.kind = T::send;
            sendT.to = 0;
            auto tailWith = [&] (double db) {
                juce::AudioBuffer<float> quiet (2, 96000);
                engine.renderOffline (quiet); // what earlier tests left in the reverb dies away
                engine.automate (sendT, true, { { 0.0, db } }, true);
                const auto b = held (0.5);
                // From 0.8 s: the synth's own release (0.1 s) is over, only the reverb is left.
                return b.getRMSLevel (0, 38400, 4800);
            };
            const auto closed = tailWith (-100.0), open = tailWith (0.0);
            engine.clearAutomation (sendT);
            sendToReverb (0.0);
            std::cout << "automation: reverb tail with the send closed " << closed << ", open " << open << std::endl;
            if (closed > 1e-6f || open < 1e-5f)
            {
                std::cout << "FAIL the send's lane" << std::endl;
                return 59;
            }
        }
        if (engine.automationLanes() != 0)
        {
            std::cout << "FAIL lanes left behind" << std::endl;
            return 60;
        }
    }
    // F2.2 part C: insert effects on strip 0.
    {
        using Spec = fh::Engine::InsertSpec;
        auto rmsWith = [&] (std::vector<Spec> chain) {
            engine.setChain (0, chain);
            const auto b = play (1.0, 0.0);
            return b.getRMSLevel (0, 4800, 9600);
        };
        const auto plain = rmsWith ({});
        // A high cut at 200 Hz takes most of a synth's energy away; bypassed, nothing changes.
        Spec eq { "x1", "eq", "", false, { { "highCut", 1 }, { "highCutFreq", 200 } } };
        const auto cut = rmsWith ({ eq });
        eq.bypass = true;
        const auto eqOff = rmsWith ({ eq });
        // A compressor at -40 dB, 10:1, lowers it; the limiter keeps every sample under -12 dB.
        Spec comp { "x2", "compressor", "", false, { { "threshold", -40 }, { "ratio", 10 }, { "attack", 1 }, { "knee", 0 } } };
        const auto squeezed = rmsWith ({ comp });
        engine.setChain (0, { Spec { "x3", "limiter", "", false, { { "gain", 12 }, { "ceiling", -12 } } } });
        const auto lim = play (1.0, 0.0);
        const auto peak = juce::jmax (lim.getMagnitude (0, 0, lim.getNumSamples()), truePeakOf (lim, 0, 0, lim.getNumSamples()));
        std::cout << "effects: plain " << plain << ", high cut " << cut << ", eq off " << eqOff << ", compressed " << squeezed
                  << ", limiter peak " << peak << " (ceiling 0.251), latency " << engine.chainLatency (0) << ", compensation " << engine.compensation() << std::endl;
        if (cut > plain * 0.6f || std::abs (eqOff / plain - 1.0f) > 0.02f)
        {
            std::cout << "FAIL the EQ" << std::endl;
            return 12;
        }
        if (squeezed > plain * 0.6f)
        {
            std::cout << "FAIL the compressor" << std::endl;
            return 13;
        }
        if (peak > 0.2512f + 1e-4f || engine.chainLatency (0) != 245 || engine.compensation() != 245)
        {
            std::cout << "FAIL the limiter" << std::endl;
            return 14;
        }
        // DI3 (ESTUDIO_DINAMICAS.md, 4.2): a compressor on strip 0 listening to the notes of strip 5.
        // It lowers strip 0 (up to its range, 6 dB) only while strip 5 has a note, and starts a
        // little before it (10 ms ahead): the score is known.
        {
            Spec ducker { "x9", "compressor", "", false, { { "threshold", -30 }, { "ratio", 10 }, { "attack", 1 }, { "release", 20 }, { "range", 6 } } };
            ducker.keyStrip = 5;
            engine.setChain (0, { ducker });
            engine.setMix (0, 1.0, 0.0);
            engine.schedule (0, 0.0, juce::MidiMessage::noteOn (1, 60, (juce::uint8) 100));
            engine.schedule (0, 1.0, juce::MidiMessage::noteOff (1, 60));
            engine.schedule (5, 0.5, juce::MidiMessage::noteOn (1, 72, (juce::uint8) 100));
            engine.schedule (5, 0.8, juce::MidiMessage::noteOff (1, 72));
            juce::AudioBuffer<float> b (2, 48000);
            b.clear();
            engine.renderOffline (b);
            const float before = b.getRMSLevel (0, 14400, 4800), during = b.getRMSLevel (0, 28800, 4800), after = b.getRMSLevel (0, 43200, 2400);
            const float justBefore = b.getRMSLevel (0, 23800, 160); // 4 to 1 ms before the note
            const auto db = [] (float x, float y) { return 20 * std::log10 (x / y); };
            std::cout << "notes key: before " << db (before, before) << " dB, while the key note plays " << db (during, before) << " dB, after it " << db (after, before)
                      << " dB, just before it " << db (justBefore, before) << " dB" << std::endl;
            // The consejo (10/12/2026): the key follows the expression too. One long note on strip 5
            // whose CC11 rises from 40 to 127: strip 0 steps aside more as it grows.
            Spec swell { "x10", "compressor", "", false, { { "threshold", -20 }, { "ratio", 2 }, { "attack", 1 }, { "release", 20 } } };
            swell.keyStrip = 5;
            engine.setChain (0, { swell });
            engine.schedule (5, 0.0, juce::MidiMessage::controllerEvent (1, 11, 40));
            engine.schedule (0, 0.0, juce::MidiMessage::noteOn (1, 60, (juce::uint8) 100));
            engine.schedule (0, 1.0, juce::MidiMessage::noteOff (1, 60));
            engine.schedule (5, 0.05, juce::MidiMessage::noteOn (1, 72, (juce::uint8) 100));
            engine.schedule (5, 0.5, juce::MidiMessage::controllerEvent (1, 11, 127));
            engine.schedule (5, 0.95, juce::MidiMessage::noteOff (1, 72));
            juce::AudioBuffer<float> c (2, 48000);
            c.clear();
            engine.renderOffline (c);
            const float soft = c.getRMSLevel (0, 14400, 4800), loud = c.getRMSLevel (0, 33600, 4800);
            // The same, with velocity alone (the expression left out): nothing moves at the swell.
            swell.keyFlags = 1;
            engine.setChain (0, { swell });
            engine.schedule (5, 0.0, juce::MidiMessage::controllerEvent (1, 11, 40));
            engine.schedule (0, 0.0, juce::MidiMessage::noteOn (1, 60, (juce::uint8) 100));
            engine.schedule (0, 1.0, juce::MidiMessage::noteOff (1, 60));
            engine.schedule (5, 0.05, juce::MidiMessage::noteOn (1, 72, (juce::uint8) 100));
            engine.schedule (5, 0.5, juce::MidiMessage::controllerEvent (1, 11, 127));
            engine.schedule (5, 0.95, juce::MidiMessage::noteOff (1, 72));
            juce::AudioBuffer<float> v (2, 48000);
            v.clear();
            engine.renderOffline (v);
            const float vSoft = v.getRMSLevel (0, 14400, 4800), vLoud = v.getRMSLevel (0, 33600, 4800);
            engine.schedule (5, 0.0, juce::MidiMessage::controllerEvent (1, 11, 127));
            std::cout << "notes key with expression: at CC11 40 then 127, strip 0 goes " << db (loud, soft) << " dB further down; by velocity alone " << db (vLoud, vSoft) << " dB" << std::endl;
            engine.setChain (0, { Spec { "x3", "limiter", "", false, { { "gain", 12 }, { "ceiling", -12 } } } });
            if (std::abs (db (during, before) + 6) > 1 || db (after, before) < -1.5 || db (justBefore, before) > -1.5 || db (loud, soft) > -3 || std::abs (db (vLoud, vSoft)) > 0.5)
            {
                std::cout << "FAIL the notes key" << std::endl;
                return 68;
            }
        }
        // MA1 (ESTUDIO_EFECTOS_MASTER.md, 4.1): a ceiling in true peak. A sine at a quarter of the
        // rate, 45 degrees off, has its samples at 0.85 and its peaks between them at 1.2: a limiter
        // by samples lets it through untouched; this one brings the true peak to the ceiling.
        {
            auto limiter = fh::makeOwnEffect ("limiter");
            limiter->prepare (48000.0, 512);
            limiter->setParam ("ceiling", -1.0);
            juce::AudioBuffer<float> sine (2, 48000);
            for (int i = 0; i < sine.getNumSamples(); ++i)
                for (int c = 0; c < 2; ++c)
                    sine.setSample (c, i, 1.2f * (float) std::sin (juce::MathConstants<double>::halfPi * i + juce::MathConstants<double>::pi / 4));
            const float samplesIn = sine.getMagnitude (0, 0, 48000), trueIn = truePeakOf (sine, 0, 0, 48000);
            for (int at = 0; at < sine.getNumSamples(); at += 512)
            {
                const int n = juce::jmin (512, sine.getNumSamples() - at);
                limiter->process (sine.getWritePointer (0, at), sine.getWritePointer (1, at), n, false);
            }
            const float trueOut = truePeakOf (sine, 0, 4800, 43200);
            const float ceiling = std::pow (10.0f, -1.0f / 20);
            std::cout << "true-peak limiter: in samples " << samplesIn << ", true peak " << trueIn << "; out true peak " << trueOut << " (ceiling " << ceiling << ")" << std::endl;
            if (trueOut > ceiling * 1.003f || trueOut < ceiling * 0.97f || trueIn < 1.15f)
            {
                std::cout << "FAIL the true-peak limiter" << std::endl;
                return 62;
            }
        }
        // MA2 to MA4 (ESTUDIO_EFECTOS_MASTER.md, 7): the mastering effects, outside the engine.
        {
            constexpr double pi = juce::MathConstants<double>::pi;
            // Runs an effect over a stereo buffer in blocks of 512.
            auto run = [] (fh::OwnEffect& fx, juce::AudioBuffer<float>& b) {
                for (int at = 0; at < b.getNumSamples(); at += 512)
                {
                    const int n = juce::jmin (512, b.getNumSamples() - at);
                    fx.process (b.getWritePointer (0, at), b.getWritePointer (1, at), n, false);
                }
            };
            // Amplitude of a frequency in a channel (Goertzel over [start, start + length)).
            auto level = [pi] (const juce::AudioBuffer<float>& b, int ch, double f, int start, int length) {
                const double w = 2 * pi * f / 48000, k = 2 * std::cos (w);
                double s1 = 0, s2 = 0;
                const float* x = b.getReadPointer (ch);
                for (int i = start; i < start + length; ++i)
                {
                    const double s0 = x[i] + k * s1 - s2;
                    s2 = s1;
                    s1 = s0;
                }
                return std::sqrt (s1 * s1 + s2 * s2 - k * s1 * s2) * 2 / length;
            };
            auto sines = [pi] (std::initializer_list<std::pair<double, double>> parts, int length, double sidePhase = 0) {
                juce::AudioBuffer<float> b (2, length);
                for (int i = 0; i < length; ++i)
                {
                    double l = 0, r = 0;
                    for (auto [f, a] : parts)
                    {
                        l += a * std::sin (2 * pi * f * i / 48000);
                        r += a * std::sin (2 * pi * f * i / 48000 + sidePhase);
                    }
                    b.setSample (0, i, (float) l);
                    b.setSample (1, i, (float) r);
                }
                return b;
            };
            // MA2 at rest (signal far under the thresholds): the bands add back to the input, flat.
            double worstFlat = 0;
            for (int bands : { 3, 4 })
            {
                auto mb = fh::makeOwnEffect ("multiband");
                mb->prepare (48000.0, 512);
                mb->setParam ("band4", bands == 4 ? 1 : 0);
                auto impulse = juce::AudioBuffer<float> (2, 16384);
                impulse.clear();
                impulse.setSample (0, 0, 0.01f);
                impulse.setSample (1, 0, 0.01f);
                run (*mb, impulse);
                for (double f : { 40.0, 100.0, 200.0, 700.0, 3000.0, 6000.0, 9000.0, 15000.0 })
                {
                    double re = 0, im = 0;
                    for (int i = 0; i < 16384; ++i)
                    {
                        re += impulse.getSample (0, i) * std::cos (2 * pi * f * i / 48000);
                        im -= impulse.getSample (0, i) * std::sin (2 * pi * f * i / 48000);
                    }
                    worstFlat = juce::jmax (worstFlat, std::abs (20 * std::log10 (std::sqrt (re * re + im * im) / 0.01)));
                }
            }
            // MA2 at work: a loud 60 Hz under a 5 kHz; the low band presses, the high one does not.
            auto mb = fh::makeOwnEffect ("multiband");
            mb->prepare (48000.0, 512);
            mb->setParam ("threshold1", -30);
            mb->setParam ("ratio1", 4);
            auto pressed = sines ({ { 60, 0.5 }, { 5000, 0.05 } }, 48000);
            run (*mb, pressed);
            const double lowAfter = level (pressed, 0, 60, 24000, 24000), highAfter = level (pressed, 0, 5000, 24000, 24000);
            const float lowGr = mb->bandReduction (0), highGr = mb->bandReduction (2);
            const auto stats = mb->takeBandStats();
            const bool statsOk = stats.size() == 3 && stats[0].first > 10 && stats[0].second >= stats[0].first && stats[2].second < 0.1f && mb->takeBandStats()[0].second == 0;
            // Solo on the mid band: the 60 Hz is gone.
            auto mbSolo = fh::makeOwnEffect ("multiband");
            mbSolo->prepare (48000.0, 512);
            mbSolo->setParam ("solo2", 1);
            auto soloed = sines ({ { 60, 0.5 }, { 1000, 0.1 } }, 48000);
            run (*mbSolo, soloed);
            const double soloLow = level (soloed, 0, 60, 24000, 24000), soloMid = level (soloed, 0, 1000, 24000, 24000);
            std::cout << "multiband: at rest within " << worstFlat << " dB; 60 Hz " << lowAfter << " (in 0.5, band 1 reduces " << lowGr << " dB), 5 kHz " << highAfter
                      << " (in 0.05, band 3 reduces " << highGr << " dB); solo on the mids: 60 Hz " << soloLow << ", 1 kHz " << soloMid << std::endl;
            std::cout << "multiband statistics: low band mean " << (stats.empty() ? -1.0f : stats[0].first) << " dB, most " << (stats.empty() ? -1.0f : stats[0].second) << " dB" << std::endl;
            if (! statsOk || worstFlat > 0.05 || lowGr < 6 || highGr > 0.1f || std::abs (highAfter - 0.05) > 0.003 || soloLow > 0.01 || std::abs (soloMid - 0.1) > 0.01)
            {
                std::cout << "FAIL the multiband" << std::endl;
                return 63;
            }
            // MA3: width 0 % is mono exactly; «Mono below» 120 Hz takes the side out of 50 Hz, not 2 kHz.
            auto wd = fh::makeOwnEffect ("width");
            wd->prepare (48000.0, 512);
            for (auto k : { "widthLow", "widthMid", "widthHigh" })
                wd->setParam (k, 0);
            auto wide = sines ({ { 80, 0.3 }, { 1000, 0.3 }, { 8000, 0.3 } }, 24000, pi / 2);
            run (*wd, wide);
            float monoDiff = 0;
            for (int i = 0; i < 24000; ++i)
                monoDiff = juce::jmax (monoDiff, std::abs (wide.getSample (0, i) - wide.getSample (1, i)));
            auto wm = fh::makeOwnEffect ("width");
            wm->prepare (48000.0, 512);
            wm->setParam ("monoBelow", 1);
            auto sides = sines ({ { 50, 0.3 }, { 2000, 0.3 } }, 48000, pi);
            run (*wm, sides);
            juce::AudioBuffer<float> side (2, 48000);
            for (int i = 0; i < 48000; ++i)
            {
                side.setSample (0, i, (sides.getSample (0, i) - sides.getSample (1, i)) * 0.5f);
                side.setSample (1, i, 0);
            }
            const double side50 = level (side, 0, 50, 24000, 24000), side2k = level (side, 0, 2000, 24000, 24000);
            std::cout << "width: 0 % leaves L - R at most " << monoDiff << "; mono below 120 Hz: side at 50 Hz " << side50 << ", at 2 kHz " << side2k << " (in 0.3)" << std::endl;
            if (monoDiff > 1e-5f || side50 > 0.03 || std::abs (side2k - 0.3) > 0.01)
            {
                std::cout << "FAIL the stereo width" << std::endl;
                return 64;
            }
            // MA4: tape at 12 dB of drive keeps the level (auto gain) and folds nothing back: a 15 kHz
            // sine makes no 3 kHz (its third harmonic folded once) nor 9 kHz (its seventh twice).
            auto sat = fh::makeOwnEffect ("saturation");
            sat->prepare (48000.0, 512);
            sat->setParam ("drive", 12);
            auto tone = sines ({ { 1000, 0.5 } }, 48000);
            const float rmsIn = tone.getRMSLevel (0, 24000, 24000);
            run (*sat, tone);
            const float rmsOut = tone.getRMSLevel (0, 24000, 24000);
            const double third = level (tone, 0, 3000, 24000, 24000) / level (tone, 0, 1000, 24000, 24000);
            auto high = fh::makeOwnEffect ("saturation");
            high->prepare (48000.0, 512);
            high->setParam ("drive", 12);
            auto air = sines ({ { 15000, 0.5 } }, 48000);
            run (*high, air);
            const double ref = level (air, 0, 15000, 24000, 24000);
            const double alias3 = level (air, 0, 3000, 24000, 24000) / ref, alias9 = level (air, 0, 9000, 24000, 24000) / ref;
            auto tubeFx = fh::makeOwnEffect ("saturation");
            tubeFx->prepare (48000.0, 512);
            tubeFx->setParam ("character", 1);
            tubeFx->setParam ("drive", 12);
            auto warm = sines ({ { 1000, 0.5 } }, 48000);
            run (*tubeFx, warm);
            const double second = level (warm, 0, 2000, 24000, 24000) / level (warm, 0, 1000, 24000, 24000);
            const double dcLeft = warm.getSample (0, 0) * 0 + [&] { double m = 0; for (int i = 24000; i < 48000; ++i) m += warm.getSample (0, i); return m / 24000; }();
            std::cout << "saturation: level " << 20 * std::log10 (rmsOut / rmsIn) << " dB with auto gain, tape third harmonic " << 20 * std::log10 (third)
                      << " dB; 15 kHz folds to 3 kHz at " << 20 * std::log10 (alias3 + 1e-12) << " dB, to 9 kHz at " << 20 * std::log10 (alias9 + 1e-12)
                      << " dB; tube second harmonic " << 20 * std::log10 (second) << " dB, DC " << dcLeft << "; latency " << sat->latency() << std::endl;
            if (std::abs (20 * std::log10 (rmsOut / rmsIn)) > 0.5 || third < 0.01 || alias3 > 0.003 || alias9 > 0.003 || second < 0.01 || std::abs (dcLeft) > 0.002)
            {
                std::cout << "FAIL the saturation" << std::endl;
                return 65;
            }
            // DI1 (ESTUDIO_DINAMICAS.md, 4.1): a dynamic band acts only when its frequency is over the
            // threshold, up to its range, and leaves the rest of the spectrum alone.
            auto dynEq = [&] (double low400, std::initializer_list<std::pair<const char*, double>> set) {
                auto eq = fh::makeOwnEffect ("eq");
                eq->prepare (48000.0, 512);
                eq->setParam ("lowMidFreq", 400);
                eq->setParam ("lowMidDyn", 1);
                for (auto [k, v] : set)
                    eq->setParam (k, v);
                auto b = sines ({ { 400, low400 }, { 5000, 0.05 } }, 48000);
                run (*eq, b);
                return std::make_tuple (20 * std::log10 (level (b, 0, 400, 24000, 24000) / low400), 20 * std::log10 (level (b, 0, 5000, 24000, 24000) / 0.05),
                                        eq->dynamicGain ("lowMid"), eq->takeBandStats());
            };
            const auto [quietCut, quietHigh, quietGain, quietStats] = dynEq (0.01, { { "lowMidAuto", 0 }, { "lowMidThreshold", -30 }, { "lowMidRange", -6 } });
            const auto [loudCut, loudHigh, loudGain, loudStats] = dynEq (0.5, { { "lowMidAuto", 0 }, { "lowMidThreshold", -30 }, { "lowMidRange", -6 } });
            const auto [boost, boostHigh, boostGain, boostStats] = dynEq (0.5, { { "lowMidAuto", 0 }, { "lowMidThreshold", -30 }, { "lowMidRange", 4 } });
            // «Auto»: a steady tone is its own usual level, so it is left alone…
            const auto [steady, steadyHigh, steadyGain, steadyStats] = dynEq (0.25, {});
            // …but a jump of 12 dB after three seconds is cut.
            auto autoEq = fh::makeOwnEffect ("eq");
            autoEq->prepare (48000.0, 512);
            autoEq->setParam ("lowMidFreq", 400);
            autoEq->setParam ("lowMidDyn", 1);
            auto jump = sines ({ { 400, 0.1 } }, 48000 * 4);
            for (int i = 48000 * 3; i < 48000 * 4; ++i)
                for (int c = 0; c < 2; ++c)
                    jump.setSample (c, i, jump.getSample (c, i) * 4.0f);
            run (*autoEq, jump);
            const float jumpGain = autoEq->dynamicGain ("lowMid");
            std::cout << "dynamic EQ: under the threshold 400 Hz " << quietCut << " dB (gain " << quietGain << "); over it " << loudCut << " dB (gain " << loudGain << ", 5 kHz " << loudHigh
                      << " dB); with +4 range " << boost << " dB; auto, steady " << steady << " dB, after a 12 dB jump " << jumpGain << " dB; mean " << (loudStats.size() > 1 ? loudStats[1].first : 99.0f)
                      << ", most " << (loudStats.size() > 1 ? loudStats[1].second : 99.0f) << std::endl;
            if (std::abs (quietCut) > 0.1 || std::abs (loudCut + 6) > 0.3 || std::abs (loudHigh) > 0.1 || std::abs (boost - 4) > 0.3 || std::abs (steady) > 0.5 || jumpGain > -2
                || loudStats.size() != 4 || loudStats[1].second > -5.5f)
            {
                std::cout << "FAIL the dynamic EQ" << std::endl;
                return 66;
            }
            // DI2 (4.3): the compressor's mix, range, hold and RMS detector.
            auto comp = [&] (std::initializer_list<std::pair<const char*, double>> set, double amp) {
                auto c = fh::makeOwnEffect ("compressor");
                c->prepare (48000.0, 512);
                c->setParam ("threshold", -30);
                c->setParam ("ratio", 10);
                for (auto [k, v] : set)
                    c->setParam (k, v);
                auto b = sines ({ { 1000, amp } }, 48000);
                run (*c, b);
                return std::make_pair (20 * std::log10 (level (b, 0, 1000, 24000, 24000) / amp), c->reduction());
            };
            const auto [full, fullGr] = comp ({}, 0.5);
            const auto [dry, dryGr] = comp ({ { "mix", 0 } }, 0.5);
            const auto [half, halfGr] = comp ({ { "mix", 50 } }, 0.5);
            const auto [capped, cappedGr] = comp ({ { "range", 3 } }, 0.5);
            const auto [rmsCut, rmsGr] = comp ({ { "detector", 1 } }, 0.5);
            // Hold: after a burst stops, the reduction stays for the hold before it is released.
            auto holdTest = [&] (double holdMs) {
                auto c = fh::makeOwnEffect ("compressor");
                c->prepare (48000.0, 512);
                c->setParam ("threshold", -30);
                c->setParam ("ratio", 10);
                c->setParam ("release", 20);
                c->setParam ("hold", holdMs);
                auto b = sines ({ { 1000, 0.5 } }, 24000);
                for (int i = 12000; i < 24000; ++i)
                    for (int ch = 0; ch < 2; ++ch)
                        b.setSample (ch, i, b.getSample (ch, i) * 0.01f);
                for (int at = 0; at < 12000 + 4800; at += 480)
                    c->process (b.getWritePointer (0, at), b.getWritePointer (1, at), 480, false);
                return c->reduction(); // the last block: 90 to 100 ms after the burst
            };
            const float heldGr = holdTest (300), letGoGr = holdTest (0);
            std::cout << "compressor: 10:1 at -30 dB on -6 dB: " << full << " dB; mix 0 % " << dry << " dB, 50 % " << half << " dB; range 3 dB " << capped << " dB; RMS " << rmsCut
                      << " dB; 100 ms after a burst, with 300 ms of hold " << heldGr << " dB reduced, without " << letGoGr << " dB" << std::endl;
            if (full > -15 || std::abs (dry) > 0.01 || half < -6.1 || half > -5 || std::abs (capped + 3) > 0.2 || rmsCut > -15 || heldGr < 15 || letGoGr > 1)
            {
                std::cout << "FAIL the compressor" << std::endl;
                return 67;
            }
        }
        // Compensation: strip 1 has no effects, so it waits the limiter's 245 samples (5 ms and the six of its true-peak detection, less one). A note on
        // each strip at the same time starts at the same sample on both.
        engine.load (1, chosen);
        auto onset = [&] (int strip) {
            engine.setMix (0, 1.0, 0.0, strip == 0);
            engine.setMix (1, 1.0, 0.0, strip == 1);
            engine.schedule (strip, 0.0, juce::MidiMessage::noteOn (1, 60, (juce::uint8) 100));
            engine.schedule (strip, 0.2, juce::MidiMessage::noteOff (1, 60));
            juce::AudioBuffer<float> b (2, 24000);
            b.clear();
            engine.renderOffline (b);
            juce::AudioBuffer<float> rest (2, 48000);
            engine.renderOffline (rest);
            for (int i = 0; i < b.getNumSamples(); ++i)
                if (std::abs (b.getSample (0, i)) > 1e-4f)
                    return i;
            return -1;
        };
        engine.setChain (0, { Spec { "x3", "limiter", "", false, { { "gain", 0 }, { "ceiling", 0 } } } });
        const int a = onset (0), c = onset (1);
        std::cout << "compensation: onset with limiter " << a << ", without " << c << std::endl;
        if (a < 0 || c < 0 || std::abs (a - c) > 1)
        {
            std::cout << "FAIL the compensation" << std::endl;
            return 15;
        }
        // Back as before: no effects, no compensation, both strips on.
        engine.setChain (0, {});
        engine.setMix (0, 1.0, 0.0, true);
        engine.setMix (1, 1.0, 0.0, true);
        engine.unload (1);
        if (engine.compensation() != 0)
        {
            std::cout << "FAIL the compensation stays after the effects went" << std::endl;
            return 16;
        }
    }
    // F2.2 part D: buses.
    {
        using Spec = fh::Engine::InsertSpec;
        using Route = fh::Engine::Route;
        // Four Hands' Reverb at its defaults is the GS reverb exactly (what a send at 100 % gave).
        {
            const auto fx = fh::makeOwnEffect ("reverb");
            fx->prepare (48000.0, 512);
            fh::gs::Reverb gs (48000.0);
            juce::Random random (7);
            std::vector<float> in (48000), l (48000, 0.0f), r (48000, 0.0f), gl (48000, 0.0f), gr (48000, 0.0f);
            for (int i = 0; i < 2400; ++i)
                in[(size_t) i] = random.nextFloat() * 0.5f - 0.25f;
            for (int i = 0; i < 48000; ++i)
                l[(size_t) i] = r[(size_t) i] = in[(size_t) i] / 1.8f;
            for (int i = 0; i < 48000; i += 512)
            {
                const int n = juce::jmin (512, 48000 - i);
                fx->process (l.data() + i, r.data() + i, n, false);
                gs.process (in.data() + i, gl.data() + i, gr.data() + i, 0, n);
            }
            float worst = 0, energy = 0;
            for (int i = 0; i < 48000; ++i)
            {
                worst = juce::jmax (worst, std::abs (l[(size_t) i] - gl[(size_t) i]), std::abs (r[(size_t) i] - gr[(size_t) i]));
                energy = juce::jmax (energy, std::abs (gl[(size_t) i]));
            }
            std::cout << "reverb effect: largest difference with the GS reverb " << worst << " (peak " << energy << ")" << std::endl;
            if (energy < 1e-3f || worst > 1e-5f)
            {
                std::cout << "FAIL the Reverb effect is not the GS reverb" << std::endl;
                return 30;
            }
        }
        // The delay (04/11/2026): a quarter note at 120 BPM is 24000 samples; at 100 BPM, 28800;
        // 100 ms without sync, 4800. In ping-pong the first repeat is on the left, the next on the right.
        {
            auto echoes = [] (std::vector<std::pair<juce::String, double>> params, double bpm) {
                const auto fx = fh::makeOwnEffect ("delay");
                fx->prepare (48000.0, 512);
                for (const auto& [k, v] : params)
                    fx->setParam (k, v);
                std::vector<float> l (72000, 0.0f), r (72000, 0.0f);
                l[0] = r[0] = 1.0f;
                for (int i = 0; i < 72000; i += 512)
                {
                    fx->setTempo (bpm);
                    fx->process (l.data() + i, r.data() + i, juce::jmin (512, 72000 - i), false);
                }
                return std::make_pair (l, r);
            };
            auto peakAt = [] (const std::vector<float>& x, int from, int to) {
                int at = from;
                for (int i = from; i < to; ++i)
                    if (std::abs (x[(size_t) i]) > std::abs (x[(size_t) at]))
                        at = i;
                return std::make_pair (at, std::abs (x[(size_t) at]));
            };
            const auto [l120, r120] = echoes ({}, 120.0);
            const auto first = peakAt (l120, 1000, 36000), second = peakAt (l120, 36000, 60000);
            const auto [l100, r100] = echoes ({}, 100.0);
            const auto slower = peakAt (l100, 1000, 36000);
            const auto [lms, rms100] = echoes ({ { "sync", 0 }, { "time", 100 } }, 120.0);
            const auto fast = peakAt (lms, 100, 9000);
            const auto [lpp, rpp] = echoes ({ { "pingPong", 1 } }, 120.0);
            const auto ppFirstL = peakAt (lpp, 1000, 36000), ppFirstR = peakAt (rpp, 1000, 36000), ppSecondR = peakAt (rpp, 36000, 60000);
            std::cout << "delay: 1/4 at 120 BPM " << first.first << " (" << first.second << "), next " << second.first << " (" << second.second << "), at 100 BPM " << slower.first
                      << ", 100 ms " << fast.first << ", ping-pong left " << ppFirstL.second << " right " << ppFirstR.second << " then right " << ppSecondR.first << std::endl;
            if (std::abs (first.first - 24000) > 3 || std::abs (second.first - 48000) > 6 || second.second >= first.second || std::abs (slower.first - 28800) > 3 || std::abs (fast.first - 4800) > 3)
            {
                std::cout << "FAIL the delay's time" << std::endl;
                return 34;
            }
            if (ppFirstR.second > ppFirstL.second * 0.01f || std::abs (ppSecondR.first - 48000) > 6)
            {
                std::cout << "FAIL the delay's ping-pong" << std::endl;
                return 35;
            }
        }
        auto rms = [&] (double stripGain) {
            engine.setMix (0, stripGain, 0.0);
            const auto b = [&] {
                engine.schedule (0, 0.0, juce::MidiMessage::noteOn (1, 60, (juce::uint8) 100));
                engine.schedule (0, 0.5, juce::MidiMessage::noteOff (1, 60));
                juce::AudioBuffer<float> x (2, 48000);
                x.clear();
                engine.renderOffline (x);
                return x;
            }();
            return b.getRMSLevel (0, 4800, 9600);
        };
        engine.setChain (fh::Engine::kBusChain, {});
        // Strip 0 → bus 1 → bus 0 → master; bus 0 at half.
        Route strip, bus1, bus0;
        strip.out = 1;
        bus1.out = 0;
        engine.setRouting ({ { 0, strip } }, { { 0, bus0 }, { 1, bus1 } }, { 1, 0 }, -1);
        const auto through = rms (1.0);
        engine.setBusMix (0, 0.5, 0.0);
        const auto halfBus = rms (1.0);
        engine.setBusMix (0, 1.0, 0.0, false);
        const auto busOff = rms (1.0);
        engine.setBusMix (0, 1.0, 0.0);
        const auto busLevels = engine.takeBusMeters (false);
        // A send before the fader still sounds with the fader down; one after it does not.
        Route pre, post;
        pre.sends.push_back ({ 1, 1.0f, true });
        post.sends.push_back ({ 1, 1.0f, false });
        engine.setRouting ({ { 0, pre } }, { { 0, bus0 }, { 1, bus1 } }, { 1, 0 }, -1);
        const auto preSend = rms (0.0);
        engine.setRouting ({ { 0, post } }, { { 0, bus0 }, { 1, bus1 } }, { 1, 0 }, -1);
        const auto postSend = rms (0.0);
        std::cout << "buses: through two buses " << through << " (direct " << during << "), bus at half " << halfBus << ", bus off " << busOff
                  << ", pre send with the fader down " << preSend << ", post send " << postSend << ", buses metered " << busLevels.size() << std::endl;
        if (std::abs (through / during - 1.0f) > 0.02f || std::abs (halfBus / through - 0.5f) > 0.05f || busOff > 1e-6f)
        {
            std::cout << "FAIL the buses" << std::endl;
            return 31;
        }
        if (std::abs (preSend / through - 1.0f) > 0.02f || postSend > 1e-6f || busLevels.size() != 2)
        {
            std::cout << "FAIL the sends" << std::endl;
            return 32;
        }
        // Compensation through a bus: bus 0 has the limiter (245 samples); strip 0 goes through it,
        // strip 1 straight to the master. Both start at the same sample.
        engine.load (1, chosen);
        engine.setChain (fh::Engine::kBusChain, { Spec { "x9", "limiter", "", false, { { "gain", 0 }, { "ceiling", 0 } } } });
        Route via;
        via.out = 0;
        engine.setRouting ({ { 0, via } }, { { 0, Route {} } }, { 0 }, -1);
        auto onset = [&] (int s) {
            engine.setMix (0, 1.0, 0.0, s == 0);
            engine.setMix (1, 1.0, 0.0, s == 1);
            engine.schedule (s, 0.0, juce::MidiMessage::noteOn (1, 60, (juce::uint8) 100));
            engine.schedule (s, 0.2, juce::MidiMessage::noteOff (1, 60));
            juce::AudioBuffer<float> b (2, 24000);
            b.clear();
            engine.renderOffline (b);
            juce::AudioBuffer<float> rest (2, 48000);
            engine.renderOffline (rest);
            for (int i = 0; i < b.getNumSamples(); ++i)
                if (std::abs (b.getSample (0, i)) > 1e-4f)
                    return i;
            return -1;
        };
        const int viaBus = onset (0), direct = onset (1);
        std::cout << "bus compensation: through the limiter's bus " << viaBus << ", straight " << direct << std::endl;
        if (viaBus < 0 || direct < 0 || std::abs (viaBus - direct) > 1)
        {
            std::cout << "FAIL the compensation through a bus" << std::endl;
            return 33;
        }
        engine.setChain (fh::Engine::kBusChain, {});
        engine.setRouting ({}, {}, {}, -1);
        engine.setMix (0, 1.0, 0.0, true);
        engine.setMix (1, 1.0, 0.0, true);
        engine.unload (1);
    }
    // F2.3 (04/11/2026), the AI's ear: a 1 kHz sine at -20 dBFS on both sides is -20 LUFS (BS.1770),
    // its energy is in the mids; a sine at a quarter of the rate, 45° off, peaks 3 dB over its samples.
    {
        fh::Analyzer a (4, 3);
        a.prepare (48000.0);
        a.ensureTaps ({ 0, 3 });
        juce::Thread::sleep (100);
        std::vector<float> sine (480), quarter (480);
        for (int block = 0; block < 1000; ++block) // 10 s, at 120 BPM (a quarter note every half second)
        {
            for (int i = 0; i < 480; ++i)
            {
                const double t = (block * 480 + i) / 48000.0;
                sine[(size_t) i] = (float) (0.1 * std::sin (2 * juce::MathConstants<double>::pi * 1000.0 * t));
                quarter[(size_t) i] = (float) (0.5 * std::sin (juce::MathConstants<double>::halfPi * (block * 480 + i) + juce::MathConstants<double>::pi / 4));
            }
            while (! a.beginBlock (480, block * 480 * 2.0 / 48000.0, 2.0 / 48000.0))
                juce::Thread::sleep (5);
            a.write (0, sine.data(), sine.data(), 480);
            a.write (3, quarter.data(), quarter.data(), 480);
            a.endBlock();
        }
        juce::Thread::sleep (600);
        const auto res = a.results();
        const fh::Analyzer::Result* s0 = nullptr;
        const fh::Analyzer::Result* m = nullptr;
        for (const auto& r : res)
            (r.key == 0 ? s0 : m) = &r;
        if (s0 == nullptr || m == nullptr || s0->frames.size() < 9)
        {
            std::cout << "FAIL the analysis measured nothing" << std::endl;
            return 40;
        }
        const auto& f = s0->frames[5];
        int loudest = 0;
        for (int b = 1; b < fh::kBands; ++b)
            if (f.bands[(size_t) b] > f.bands[(size_t) loudest])
                loudest = b;
        const double tp = 20 * std::log10 (m->truePeak), sp = 20 * std::log10 (m->peak);
        std::cout << "analysis: sine " << s0->integrated << " LUFS (range " << s0->range << "), " << s0->frames.size() << " frames, frame 5 at ppq " << f.ppq
                  << " loudest band " << loudest << "; quarter-rate sine peak " << sp << " dBFS, true peak " << tp << " dBTP, gaps " << a.gaps() << std::endl;
        if (std::abs (s0->integrated + 20.0) > 0.3 || loudest != 3 || std::abs (f.ppq - 10.0) > 0.01)
        {
            std::cout << "FAIL the loudness, the bands or the position" << std::endl;
            return 41;
        }
        if (std::abs (tp - 20 * std::log10 (0.5)) > 0.3 || std::abs (sp - tp + 3.0) > 0.3)
        {
            std::cout << "FAIL the true peak" << std::endl;
            return 42;
        }
    }
    // F2.2 (04/11/2026): the plugins read where the song is. Playing from beat 4 at 120 BPM, half
    // a second later it is at beat 5; stopped, it says so.
    {
        if (! engine.pluginHasTransport (0))
        {
            std::cout << "FAIL the plugin does not read the engine's transport" << std::endl;
            return 17;
        }
        engine.scheduleTransport (0.0, { true, 4.0, 120.0, 4, 4, 4.0 });
        juce::AudioBuffer<float> b (2, 24000);
        engine.renderOffline (b);
        const auto now = engine.transportNow();
        const double ppq = now.getPpqPosition().orFallback (-1);
        std::cout << "transport: playing " << now.getIsPlaying() << ", ppq " << ppq << ", bpm " << now.getBpm().orFallback (0) << std::endl;
        if (! now.getIsPlaying() || std::abs (ppq - 5.0) > 0.02 || std::abs (now.getBpm().orFallback (0) - 120.0) > 1e-9)
        {
            std::cout << "FAIL the transport" << std::endl;
            return 18;
        }
        engine.scheduleTransport (0.0, { false, 5.0, 120.0, 4, 4, 4.0 });
        engine.renderOffline (b);
        if (engine.transportNow().getIsPlaying())
        {
            std::cout << "FAIL the transport does not stop" << std::endl;
            return 19;
        }
    }
    // F2.3: the engine measures what plays while the transport plays, and stops when it stops.
    {
        engine.resetLevels();
        juce::Thread::sleep (100);
        engine.scheduleTransport (0.0, { true, 0.0, 120.0, 4, 4, 0.0 });
        for (int k = 0; k < 6; ++k)
        {
            engine.schedule (0, k * 0.5, juce::MidiMessage::noteOn (1, 60, (juce::uint8) 100));
            engine.schedule (0, k * 0.5 + 0.4, juce::MidiMessage::noteOff (1, 60));
        }
        juce::AudioBuffer<float> b (2, 480);
        for (int i = 0; i < 300; ++i) // 3 s, in blocks like a device's, not much faster than one
        {
            engine.renderOffline (b);
            juce::Thread::sleep (2);
        }
        engine.scheduleTransport (0.0, { false, 6.0, 120.0, 4, 4, 4.0 });
        engine.renderOffline (b);
        juce::Thread::sleep (500);
        int frames = 0;
        double loud = -100, masterLoud = -100, lastPpq = -1;
        for (const auto& r : engine.analysis())
        {
            if (r.key == 0)
            {
                frames = (int) r.frames.size();
                loud = r.integrated;
                if (! r.frames.empty())
                    lastPpq = r.frames.back().ppq;
            }
            if (r.key == fh::Engine::kMasterChain)
                masterLoud = r.integrated;
        }
        std::cout << "engine analysis: strip 0 " << frames << " frames, " << loud << " LUFS, last frame at ppq " << lastPpq << "; master " << masterLoud << " LUFS, gaps " << engine.analysisGaps() << std::endl;
        if (frames < 2 || loud < -60 || masterLoud < -60 || std::abs (lastPpq - 4.0) > 0.05 || engine.analysisGaps() > 0)
        {
            std::cout << "FAIL the engine's analysis" << std::endl;
            return 43;
        }
    }
    // A2: a strip far past the 16 MIDI channels plays the same as the first one.
    engine.unload (0);
    if (const auto again = engine.load (300, chosen); again.isNotEmpty())
    {
        std::cout << "FAIL load on strip 300: " << again << std::endl;
        return 8;
    }
    engine.schedule (300, 0.0, juce::MidiMessage::noteOn (1, 60, (juce::uint8) 100));
    engine.schedule (300, 0.5, juce::MidiMessage::noteOff (1, 60));
    juce::AudioBuffer<float> high (2, 48000);
    high.clear();
    engine.renderOffline (high);
    const auto far = high.getRMSLevel (0, 4800, 9600);
    std::cout << "strip 300: rms " << far << " (" << far / during << " of strip 0), strips in use " << engine.stripsInUse() << std::endl;
    if (std::abs (far / during - 1.0f) > 0.08f)
    {
        std::cout << "FAIL strip 300" << std::endl;
        return 9;
    }

    // 09/11/2026: the stop silences a plugin on the channel it was played on (panic only goes to the
    // channels each plugin was sent something on).
    engine.panic();
    high.clear();
    engine.renderOffline (high);
    engine.schedule (300, 0.0, juce::MidiMessage::noteOn (3, 64, (juce::uint8) 100));
    high.clear();
    engine.renderOffline (high);
    const auto held = high.getRMSLevel (0, 24000, 4800);
    engine.panic();
    high.clear();
    engine.renderOffline (high);
    const auto stopped = high.getRMSLevel (0, 24000, 4800);
    std::cout << "panic on channel 3: held " << held << " after " << stopped << std::endl;
    if (held < 0.001f || stopped > held * 0.05f)
    {
        std::cout << "FAIL panic did not silence channel 3" << std::endl;
        return 36;
    }

    // F2.4: export. Two notes to a WAV file at 48 kHz / 24 bit, then at 44.1 kHz / 16 bit, read back.
    const auto exportDir = juce::File::getSpecialLocation (juce::File::tempDirectory).getChildFile ("fh-engine-selftest-export");
    exportDir.deleteRecursively();
    exportDir.createDirectory();
    juce::AudioFormatManager formats;
    formats.registerBasicFormats();
    const std::pair<double, int> exports[] = { { 48000.0, 24 }, { 44100.0, 16 } };
    for (const auto& [rate, bits] : exports)
    {
        if (const auto e = engine.beginExport (rate); e.isNotEmpty())
        {
            std::cout << "FAIL beginExport: " << e << std::endl;
            return 40;
        }
        engine.scheduleTransport (0.0, { true, 0.0, 120.0, 4, 4, 0.0 });
        engine.schedule (300, 0.0, juce::MidiMessage::noteOn (1, 60, (juce::uint8) 100));
        engine.schedule (300, 1.0, juce::MidiMessage::noteOff (1, 60));
        engine.schedule (300, 1.0, juce::MidiMessage::noteOn (1, 67, (juce::uint8) 100));
        engine.schedule (300, 1.9, juce::MidiMessage::noteOff (1, 67));
        fh::Engine::ExportSpec spec;
        spec.file = exportDir.getChildFile ("export-" + juce::String (bits) + ".wav");
        spec.seconds = 2.0;
        spec.maxTail = 3.0;
        spec.bits = bits;
        spec.title = "Selftest";
        spec.artist = "Four Hands";
        int reports = 0;
        const auto result = engine.renderExport (spec, [&reports] (double) { ++reports; });
        double lufs = -100;
        for (const auto& r : engine.analysis())
            if (r.key == fh::Engine::kMasterChain)
                lufs = r.integrated;
        engine.endExport();
        if (result.error.isNotEmpty() || result.cancelled)
        {
            std::cout << "FAIL export: " << result.error << (result.cancelled ? " (cancelled)" : "") << std::endl;
            return 41;
        }
        std::unique_ptr<juce::AudioFormatReader> reader (formats.createReaderFor (spec.file));
        if (reader == nullptr)
        {
            std::cout << "FAIL export: cannot read " << spec.file.getFullPathName() << std::endl;
            return 42;
        }
        const auto length = (double) reader->lengthInSamples / reader->sampleRate;
        juce::AudioBuffer<float> got (2, (int) reader->lengthInSamples);
        reader->read (&got, 0, (int) reader->lengthInSamples, 0, true, true);
        const auto playing = got.getRMSLevel (0, (int) (0.2 * rate), (int) (0.6 * rate));
        const auto last = got.getMagnitude (0, got.getNumSamples() - (int) (0.1 * rate), (int) (0.1 * rate));
        const auto title = reader->metadataValues.getValue (juce::WavAudioFormat::riffInfoTitle, "");
        std::cout << "export " << rate << " Hz " << bits << " bit: " << length << " s, rms " << playing << ", end " << last << ", title '" << title
                  << "', " << reports << " progress reports, " << lufs << " LUFS" << std::endl;
        if (reader->sampleRate != rate || (int) reader->bitsPerSample != bits || reader->numChannels != 2)
        {
            std::cout << "FAIL export format: " << reader->sampleRate << " Hz, " << (int) reader->bitsPerSample << " bit, " << (int) reader->numChannels << " channels" << std::endl;
            return 43;
        }
        // The song's 2 s, then the tail until half a second of silence (the test instrument stops at once).
        if (length < 2.0 || length > 3.2 || playing < 0.001f || last > 0.001f)
        {
            std::cout << "FAIL export content" << std::endl;
            return 44;
        }
        if (title != "Selftest" || reports < 4 || lufs < -70.0 || spec.file.getSiblingFile (spec.file.getFileName() + ".part").exists())
        {
            std::cout << "FAIL export metadata, progress, loudness or leftovers" << std::endl;
            return 45;
        }
    }

    // A cancelled export leaves no file, and the engine plays again at its own rate.
    {
        engine.beginExport (48000.0);
        engine.schedule (300, 0.0, juce::MidiMessage::noteOn (1, 60, (juce::uint8) 100));
        fh::Engine::ExportSpec spec;
        spec.file = exportDir.getChildFile ("cancelled.wav");
        spec.seconds = 30.0;
        engine.cancelExport();
        const auto result = engine.renderExport (spec, nullptr);
        engine.endExport();
        engine.panic();
        juce::AudioBuffer<float> again (2, 24000);
        again.clear();
        engine.renderOffline (again);
        engine.schedule (300, 0.0, juce::MidiMessage::noteOn (1, 60, (juce::uint8) 100));
        engine.schedule (300, 0.3, juce::MidiMessage::noteOff (1, 60));
        again.clear();
        engine.renderOffline (again);
        const auto rmsAfter = again.getRMSLevel (0, 2400, 9600);
        std::cout << "export cancelled: " << (result.cancelled ? "yes" : "no") << ", file " << (spec.file.exists() ? "left" : "none") << ", then plays at "
                  << engine.getSampleRate() << " Hz with rms " << rmsAfter << std::endl;
        if (! result.cancelled || spec.file.exists() || spec.file.getSiblingFile ("cancelled.wav.part").exists() || engine.exporting()
            || engine.getSampleRate() != 48000.0 || rmsAfter < 0.001f)
        {
            std::cout << "FAIL export cancel" << std::endl;
            return 46;
        }
    }
    // A long song arrives whole before the export: 3 minutes of sixteenths (5,760 events, given
    // in reverse order) render in order and in a reasonable time.
    {
        engine.beginExport (48000.0);
        int events = 0;
        for (int i = 4 * 720 - 1; i >= 0; --i)
        {
            const double t = i * 0.0625;
            const int pitch = 48 + (i % 4) * 4 + (i / 64) % 12;
            engine.schedule (300, t + 0.05, juce::MidiMessage::noteOff (1, pitch));
            engine.schedule (300, t, juce::MidiMessage::noteOn (1, pitch, (juce::uint8) 80));
            events += 2;
        }
        fh::Engine::ExportSpec spec;
        spec.file = exportDir.getChildFile ("long.wav");
        spec.seconds = 180.0;
        spec.maxTail = 2.0;
        const auto started = juce::Time::getMillisecondCounterHiRes();
        const auto result = engine.renderExport (spec, nullptr);
        const auto took = (juce::Time::getMillisecondCounterHiRes() - started) / 1000.0;
        engine.endExport();
        std::unique_ptr<juce::AudioFormatReader> reader (formats.createReaderFor (spec.file));
        float middle = 0, end = 1;
        if (reader != nullptr)
        {
            juce::AudioBuffer<float> b (2, 48000);
            reader->read (&b, 0, 48000, 90 * 48000, true, true);
            middle = b.getRMSLevel (0, 0, 48000);
            const auto length = (int) reader->lengthInSamples;
            reader->read (&b, 0, 4800, length - 4800, true, true);
            end = b.getMagnitude (0, 0, 4800);
        }
        std::cout << "long export: " << events << " events, " << result.seconds << " s in " << took << " s, rms at 1:30 " << middle << ", end " << end << std::endl;
        if (result.error.isNotEmpty() || reader == nullptr || result.seconds < 180.0 || middle < 0.01f || end > 0.001f || took > 60.0)
        {
            std::cout << "FAIL long export" << std::endl;
            return 47;
        }
    }
    // F2.4, second part (04/12/2026): stems in the same pass as the mix. Strip 300 goes to bus 0,
    // whose limiter adds 245 samples of latency; strip 1 goes to the master with a send to bus 1
    // (a reverb); strip 2 is muted. The stems that reach the master must add up to the mix, read
    // back from the files; a stem that never sounds leaves no file.
    {
        using Spec = fh::Engine::InsertSpec;
        using Route = fh::Engine::Route;
        engine.load (1, chosen);
        engine.load (2, chosen);
        engine.setChain (fh::Engine::kBusChain, { Spec { "x20", "limiter", "", false, { { "gain", 0 }, { "ceiling", 0 } } } });
        engine.setChain (fh::Engine::kBusChain + 1, { Spec { "x21", "reverb", "", false, {} } });
        Route toBus;
        toBus.out = 0;
        Route withSend;
        withSend.sends.push_back ({ 1, 0.5f, false });
        engine.setRouting ({ { 300, toBus }, { 1, withSend } }, { { 0, Route {} }, { 1, Route {} } }, { 0, 1 }, -1);
        engine.setMix (300, 0.5, -0.3, true);
        engine.setMix (1, 0.5, 0.4, true);
        engine.setMix (2, 1.0, 0.0, false);

        auto read = [&formats] (const juce::File& f) {
            juce::AudioBuffer<float> b;
            if (std::unique_ptr<juce::AudioFormatReader> reader { formats.createReaderFor (f) })
            {
                b.setSize (2, (int) reader->lengthInSamples);
                reader->read (&b, 0, (int) reader->lengthInSamples, 0, true, true);
            }
            return b;
        };
        auto render = [&] (const juce::String& name, std::vector<fh::Engine::StemSpec> stems, bool withMix) {
            engine.beginExport (48000.0);
            engine.scheduleTransport (0.0, { true, 0.0, 120.0, 4, 4, 0.0 });
            engine.schedule (300, 0.0, juce::MidiMessage::noteOn (1, 60, (juce::uint8) 100));
            engine.schedule (300, 0.8, juce::MidiMessage::noteOff (1, 60));
            engine.schedule (1, 0.3, juce::MidiMessage::noteOn (1, 67, (juce::uint8) 100));
            engine.schedule (1, 1.2, juce::MidiMessage::noteOff (1, 67));
            engine.schedule (2, 0.1, juce::MidiMessage::noteOn (1, 72, (juce::uint8) 100));
            engine.schedule (2, 0.9, juce::MidiMessage::noteOff (1, 72));
            fh::Engine::ExportSpec spec;
            if (withMix)
                spec.file = exportDir.getChildFile (name + " mix.wav");
            for (auto& st : stems)
                st.file = exportDir.getChildFile (name + " " + juce::String ((int) st.kind) + "-" + juce::String (st.index) + ".wav");
            spec.stems = stems;
            spec.seconds = 1.5;
            spec.maxTail = 4.0;
            spec.bits = 24;
            auto result = engine.renderExport (spec, nullptr);
            engine.endExport();
            return std::make_pair (spec, result);
        };
        // Largest difference between the mix and the sum of the stems that were written.
        auto sumDifference = [&] (const fh::Engine::ExportSpec& spec, const fh::Engine::ExportResult& result) {
            auto mix = read (spec.file);
            juce::AudioBuffer<float> sum (2, mix.getNumSamples());
            sum.clear();
            int written = 0;
            for (const auto& st : result.stems)
                if (! st.silent)
                {
                    auto b = read (st.file);
                    if (b.getNumSamples() != mix.getNumSamples())
                        return 1.0f;
                    ++written;
                    for (int c = 0; c < 2; ++c)
                        sum.addFrom (c, 0, b, c, 0, b.getNumSamples());
                }
            float worst = written > 0 ? 0.0f : 1.0f;
            for (int c = 0; c < 2; ++c)
                for (int i = 0; i < mix.getNumSamples(); ++i)
                    worst = juce::jmax (worst, std::abs (mix.getSample (c, i) - sum.getSample (c, i)));
            return worst;
        };

        using K = fh::Engine::StemSpec;
        const auto [sumSpec, sumResult] = render ("sum", { K { {}, K::bus, 0 }, K { {}, K::bus, 1 }, K { {}, K::track, 1 }, K { {}, K::track, 2 } }, true);
        const auto sumFiles = sumDifference (sumSpec, sumResult);
        const bool mutedSkipped = sumResult.stems.size() == 4 && sumResult.stems[3].silent && ! sumResult.stems[3].file.exists()
                                  && ! sumResult.stems[0].silent && sumResult.stems[0].file.exists() && ! sumResult.stems[2].silent;
        // The bus's stem starts where the mix does (the first note is strip 300's, through the bus).
        auto onsetOf = [] (const juce::AudioBuffer<float>& b) {
            for (int i = 0; i < b.getNumSamples(); ++i)
                if (std::abs (b.getSample (0, i)) > 1e-4f)
                    return i;
            return -1;
        };
        const int onset = onsetOf (read (sumSpec.stems[0].file)), mixOnset = onsetOf (read (sumSpec.file));
        std::cout << "stems (what reaches the master): residual " << sumResult.sumResidual << ", files against the mix " << sumFiles
                  << ", muted strip " << (mutedSkipped ? "left out" : "WRONG") << ", bus 0 starts at sample " << onset << " (the mix at " << mixOnset << ")" << std::endl;
        if (sumResult.error.isNotEmpty() || sumResult.sumResidual < 0 || sumResult.sumResidual > 1e-5 || sumFiles > 2e-4f || ! mutedSkipped || onset < 0 || std::abs (onset - mixOnset) > 1)
        {
            std::cout << "FAIL stems that add up to the mix " << sumResult.error << std::endl;
            return 48;
        }

        // Tracks: strip 300 before its bus (the bus's limiter does nothing at this level, so the
        // sum still holds and checks that a track's stem lines up through a bus with latency).
        const auto [trackSpec, trackResult] = render ("tracks", { K { {}, K::track, 300 }, K { {}, K::track, 1 }, K { {}, K::bus, 1 } }, true);
        const auto trackFiles = sumDifference (trackSpec, trackResult);
        std::cout << "stems (tracks and the reverb bus): residual " << trackResult.sumResidual << ", files against the mix " << trackFiles << std::endl;
        if (trackResult.error.isNotEmpty() || trackResult.sumResidual > 1e-4 || trackFiles > 2e-4f)
        {
            std::cout << "FAIL track stems" << std::endl;
            return 49;
        }

        // Stems alone (no mix), and a cancelled export with stems leaves nothing.
        const auto [aloneSpec, aloneResult] = render ("alone", { K { {}, K::track, 1 } }, false);
        engine.beginExport (48000.0);
        engine.schedule (1, 0.0, juce::MidiMessage::noteOn (1, 60, (juce::uint8) 100));
        fh::Engine::ExportSpec cancelled;
        cancelled.stems = { K { exportDir.getChildFile ("cancelled stem.wav"), K::track, 1 } };
        cancelled.seconds = 30.0;
        engine.cancelExport();
        const auto cancelResult = engine.renderExport (cancelled, nullptr);
        engine.endExport();
        const bool aloneOk = aloneResult.error.isEmpty() && aloneResult.stems.size() == 1 && aloneResult.stems[0].file.exists();
        const bool cancelOk = cancelResult.cancelled && ! cancelled.stems[0].file.exists() && ! cancelled.stems[0].file.getSiblingFile ("cancelled stem.wav.part").exists();
        std::cout << "stems alone: " << (aloneOk ? "written" : "WRONG") << ", cancelled: " << (cancelOk ? "nothing left" : "WRONG") << std::endl;
        if (! aloneOk || ! cancelOk)
        {
            std::cout << "FAIL stems alone or cancelled" << std::endl;
            return 50;
        }
        engine.setChain (fh::Engine::kBusChain, {});
        engine.setChain (fh::Engine::kBusChain + 1, {});
        engine.setRouting ({}, {}, {}, -1);
        engine.setMix (300, 1.0, 0.0, true);
        engine.setMix (1, 1.0, 0.0, true);
        engine.setMix (2, 1.0, 0.0, true);
        engine.unload (1);
        engine.unload (2);
    }
    // F2.4, second part (08/12/2026): measuring without playing. A render with no file gives the
    // same loudness as an export of the same song, and what sounds before `measureFrom` is not
    // measured: a loud note in the preparation leaves the measurement of a quiet one alone.
    {
        auto measure = [&] (bool loud, bool quiet, double from, bool measureOnly) {
            engine.beginExport (48000.0);
            engine.scheduleTransport (0.0, { true, 0.0, 120.0, 4, 4, 0.0 });
            if (loud)
            {
                engine.schedule (300, 0.0, juce::MidiMessage::noteOn (1, 60, (juce::uint8) 127));
                engine.schedule (300, 0.5, juce::MidiMessage::noteOff (1, 60));
            }
            if (quiet)
            {
                engine.schedule (300, 2.0, juce::MidiMessage::noteOn (1, 64, (juce::uint8) 40));
                engine.schedule (300, 3.0, juce::MidiMessage::noteOff (1, 64));
            }
            fh::Engine::ExportSpec spec;
            if (! measureOnly)
                spec.file = exportDir.getChildFile ("measure reference.wav");
            spec.measureOnly = measureOnly;
            spec.measureFrom = from;
            spec.seconds = 3.2;
            spec.maxTail = 2.0;
            const auto result = engine.renderExport (spec, nullptr);
            double lufs = -100;
            for (const auto& r : engine.analysis())
                if (r.key == fh::Engine::kMasterChain)
                    lufs = r.integrated;
            engine.endExport();
            return std::make_pair (result, lufs);
        };
        const auto before = exportDir.findChildFiles (juce::File::findFiles, false).size();
        const auto [measured, measuredLufs] = measure (true, true, 0.0, true);
        const bool noFile = exportDir.findChildFiles (juce::File::findFiles, false).size() == before;
        const auto [exported, exportedLufs] = measure (true, true, 0.0, false);
        const auto [prepared, preparedLufs] = measure (true, true, 1.5, true);
        const auto [alone, aloneLufs] = measure (false, true, 0.0, true);
        std::cout << "measure without playing: " << measuredLufs << " LUFS (export " << exportedLufs << "), " << (noFile ? "no file" : "WROTE A FILE")
                  << "; from 1.5 s " << preparedLufs << " LUFS (the quiet note alone " << aloneLufs << ")" << std::endl;
        if (measured.error.isNotEmpty() || ! noFile || std::abs (measuredLufs - exportedLufs) > 0.05 || measuredLufs < -70
            || std::abs (preparedLufs - aloneLufs) > 0.5 || preparedLufs > measuredLufs - 3.0)
        {
            std::cout << "FAIL measuring without playing " << measured.error << std::endl;
            return 51;
        }

        // Automation in an export (docs/audio-engine.md, 10.4): the same fade exported and played
        // gives the same curve (here, how much quieter it is half way than at the end).
        {
            fh::Engine::AutomationTarget fadeT;
            fadeT.index = 300;
            auto shape = [] (const juce::AudioBuffer<float>& b) {
                return b.getRMSLevel (0, 24000 - 1200, 2400) / b.getRMSLevel (0, 45600 - 1200, 2400);
            };
            engine.beginExport (48000.0);
            engine.automate (fadeT, true, { { 0.0, -24.0 }, { 1.0, 0.0 } }, true);
            engine.schedule (300, 0.0, juce::MidiMessage::noteOn (1, 60, (juce::uint8) 100));
            engine.schedule (300, 1.0, juce::MidiMessage::noteOff (1, 60));
            fh::Engine::ExportSpec spec;
            spec.file = exportDir.getChildFile ("automation.wav");
            spec.seconds = 1.0;
            spec.maxTail = 0.5;
            const auto result = engine.renderExport (spec, nullptr);
            engine.endExport();
            std::unique_ptr<juce::AudioFormatReader> reader (formats.createReaderFor (spec.file));
            juce::AudioBuffer<float> exported (2, 48000);
            exported.clear();
            if (reader != nullptr)
                reader->read (&exported, 0, juce::jmin (48000, (int) reader->lengthInSamples), 0, true, true);
            juce::AudioBuffer<float> quiet (2, 96000);
            engine.renderOffline (quiet);
            engine.automate (fadeT, true, { { 0.0, -24.0 }, { 1.0, 0.0 } }, true);
            engine.schedule (300, 0.0, juce::MidiMessage::noteOn (1, 60, (juce::uint8) 100));
            engine.schedule (300, 1.0, juce::MidiMessage::noteOff (1, 60));
            juce::AudioBuffer<float> played (2, 48000);
            played.clear();
            engine.renderOffline (played);
            engine.clearAutomation (fadeT);
            const auto e = shape (exported), p = shape (played);
            std::cout << "automation exported: half way against the end " << e << ", played " << p << " (10.8 dB is 0.288)" << std::endl;
            if (result.error.isNotEmpty() || reader == nullptr || std::abs (e - 0.288f) > 0.01f || std::abs (e - p) > 0.005f)
            {
                std::cout << "FAIL the automation in an export " << result.error << std::endl;
                return 61;
            }
        }

        // F2.4, second part (09/12/2026): the reference track. An export of our own, measured as a
        // reference, gives the export's loudness; played in A/B it is the file at its gain, it does
        // not move while the song is stopped, and switching back gives the mix again.
        juce::String problem;
        const auto refFile = exportDir.getChildFile ("measure reference.wav");
        auto audio = fh::readReference (refFile, problem);
        if (audio == nullptr)
        {
            std::cout << "FAIL reading the reference " << problem << std::endl;
            return 52;
        }
        const auto refMeasured = fh::measureReference (*audio);
        const juce::AudioBuffer<float> original (audio->audio);
        engine.setReference (std::move (audio));
        engine.listenToReference (true, 0.5f);
        engine.scheduleTransport (0.0, { true, 0.0, 120.0, 4, 4, 0.0 });
        juce::AudioBuffer<float> heard (2, 24000);
        heard.clear();
        engine.renderOffline (heard);
        auto worst = [&] (const juce::AudioBuffer<float>& got, int from) {
            float w = 0;
            for (int c = 0; c < 2; ++c)
                for (int i = 0; i < got.getNumSamples(); ++i)
                    w = juce::jmax (w, std::abs (got.getSample (c, i) - 0.5f * original.getSample (c, from + i)));
            return w;
        };
        const float played = worst (heard, 0);
        engine.scheduleTransport (0.0, { false, 0.0, 120.0, 4, 4, 0.0 });
        juce::AudioBuffer<float> stopped (2, 4800);
        stopped.clear();
        engine.renderOffline (stopped);
        engine.scheduleTransport (0.0, { true, 0.0, 120.0, 4, 4, 0.0 });
        juce::AudioBuffer<float> again (2, 4800);
        again.clear();
        engine.renderOffline (again);
        const float resumed = worst (again, 24000);
        engine.listenToReference (false, 1.0f);
        juce::AudioBuffer<float> mix (2, 4800);
        mix.clear();
        engine.renderOffline (mix);
        engine.scheduleTransport (0.0, { false, 0.0, 120.0, 4, 4, 0.0 });
        engine.setReference (nullptr);
        std::cout << "reference: " << refMeasured.integrated << " LUFS (its export " << exportedLufs << "), played at half " << played << ", stopped " << stopped.getMagnitude (0, 4800)
                  << ", resumed " << resumed << ", back to the mix " << mix.getMagnitude (0, 4800) << std::endl;
        if (std::abs (refMeasured.integrated - exportedLufs) > 0.1 || played > 1e-4f || stopped.getMagnitude (0, 4800) > 0.0f || resumed > 1e-4f || mix.getMagnitude (0, 4800) > 1e-4f)
        {
            std::cout << "FAIL the reference track" << std::endl;
            return 53;
        }
    }
    exportDir.deleteRecursively();

    if (const auto seq = fh::sequencerSelfTest(); seq != 0)
        return seq;
    if (const auto par = fh::parallelSelfTest(); par != 0)
        return par;
    if (const auto pro = fh::protectionSelfTest(); pro != 0)
        return pro;
    if (const auto lat = fh::latencySelfTest(); lat != 0)
        return lat;
    if (const auto out = fh::outputFollowSelfTest(); out != 0)
        return out;
    if (const auto freeze = fh::freezeSelfTest(); freeze != 0)
        return freeze;
    if (const auto preview = fh::previewSelfTest(); preview != 0)
        return preview;
    if (const auto place = fh::songPlaceSelfTest(); place != 0)
        return place;
    if (const auto clips = fh::clipSelfTest(); clips != 0)
        return clips;
    if (const auto text = fh::paramTextSelfTest(); text != 0)
        return text;
    if (const auto kept = fh::keptPluginsSelfTest(); kept != 0)
        return kept;
    if (const auto window = fh::pluginWindowSelfTest(); window != 0)
        return window;
    if (const auto curves = fh::curvesSelfTest(); curves != 0)
        return curves;
    if (const auto transitions = fh::transitionsSelfTest(); transitions != 0)
        return transitions;
    if (const auto sampler = fh::samplerSelfTest(); sampler != 0)
        return sampler;

    std::cout << "OK" << std::endl;
    return 0;
}
/**
 * The built-in sounds without a device: a MIDI file through their slot, written as a 24-bit WAV.
 * Optional `extra` banks go at offsets 60, 66… (as the app adds them).
 */
int renderSong (const juce::String& bankPath, const juce::String& midiPath, const juce::String& wavPath, const juce::StringArray& extra)
{
    fh::Engine engine;
    const double rate = 48000.0;
    engine.prepareOffline (rate, 512);
    engine.sounds();
    int presets = 0;
    auto problem = engine.loadSoundBank (0, juce::File (bankPath), presets);
    if (problem.isNotEmpty())
    {
        std::cout << "FAIL bank: " << problem << std::endl;
        return 2;
    }
    std::cout << "bank " << presets << " presets" << std::endl;
    for (int i = 0; i < extra.size(); ++i)
    {
        problem = engine.loadSoundBank (fh::SoundFontSynth::kFirstOffset + i * fh::SoundFontSynth::kOffsetStep, juce::File (extra[i]), presets);
        if (problem.isNotEmpty())
        {
            std::cout << "FAIL bank: " << problem << std::endl;
            return 2;
        }
    }

    juce::MidiFile file;
    juce::FileInputStream in ((juce::File (midiPath)));
    if (! in.openedOk() || ! file.readFrom (in))
    {
        std::cout << "FAIL midi" << std::endl;
        return 3;
    }
    file.convertTimestampTicksToSeconds();
    juce::MidiMessageSequence all;
    for (int t = 0; t < file.getNumTracks(); ++t)
        all.addSequence (*file.getTrack (t), 0.0);
    all.updateMatchedPairs();
    double end = 0.0;
    const int quantize = juce::SystemStats::getEnvironmentVariable ("FH_RENDER_BLOCK", "0").getIntValue();
    // FH_RENDER_SEND=1: every strip sends this much to the Reverb bus, as a plugin track does (tests).
    const auto send = juce::SystemStats::getEnvironmentVariable ("FH_RENDER_SEND", "0").getDoubleValue();
    // FH_RENDER_STRIP=n (A2): MIDI channel c plays on strip n + c instead of on its own channel (tests:
    // the strip must not change the sound).
    const int stripBase = juce::SystemStats::getEnvironmentVariable ("FH_RENDER_STRIP", "-1").getIntValue();
    // FH_RENDER_ROUTED=1: with Four Hands' routing and no buses (a new song since part D): it must
    // sound as without routing (tests: the bank's own reverb stays).
    if (juce::SystemStats::getEnvironmentVariable ("FH_RENDER_ROUTED", "0") == "1")
        engine.setRouting ({}, {}, {}, -1);
    if (send > 0)
    {
        // Parte D: every strip sends to bus 0, which has the Reverb, as Four Hands' «Reverb» bus.
        engine.setChain (fh::Engine::kBusChain, { fh::Engine::InsertSpec { "xr", "reverb", "", false, {} } });
        std::vector<std::pair<int, fh::Engine::Route>> strips;
        for (int ch = 0; ch < 16; ++ch)
        {
            fh::Engine::Route r;
            r.sends.push_back ({ 0, (float) send, false });
            strips.push_back ({ stripBase >= 0 ? stripBase + ch : ch, r });
        }
        engine.setRouting (strips, { { 0, fh::Engine::Route {} } }, { 0 }, 0);
    }
    // FH_RENDER_STEMS=<folder> (F2.4, second part): with Four Hands' routing, exports one stem per
    // MIDI channel plus the built-in sounds' own reverb and chorus, and says whether they add up to
    // what entered the master (tests: the built-in sounds' stem).
    const auto stemsFolder = juce::SystemStats::getEnvironmentVariable ("FH_RENDER_STEMS", "");
    if (stemsFolder.isNotEmpty())
    {
        if (send <= 0)
            engine.setRouting ({}, {}, {}, -1);
        engine.beginExport (rate);
        engine.scheduleTransport (0.0, { true, 0.0, 120.0, 4, 4, 0.0 });
        for (const auto* e : all)
            if (! e->message.isMetaEvent())
            {
                engine.schedule (fh::kSoundsSlot, e->message.getTimeStamp(), e->message, e->message.getChannel() - 1);
                end = juce::jmax (end, e->message.getTimeStamp());
            }
        fh::Engine::ExportSpec spec;
        spec.file = juce::File (wavPath);
        for (int ch = 0; ch < 16; ++ch)
            spec.stems.push_back ({ juce::File (stemsFolder).getChildFile ("ch" + juce::String (ch + 1) + ".wav"), fh::Engine::StemSpec::track, ch });
        spec.stems.push_back ({ juce::File (stemsFolder).getChildFile ("built-in.wav"), fh::Engine::StemSpec::builtIn, 0 });
        if (send > 0)
            spec.stems.push_back ({ juce::File (stemsFolder).getChildFile ("reverb-bus.wav"), fh::Engine::StemSpec::bus, 0 });
        spec.seconds = end;
        spec.maxTail = 6.0;
        const auto result = engine.renderExport (spec, nullptr);
        engine.endExport();
        int written = 0;
        for (const auto& st : result.stems)
            written += st.silent ? 0 : 1;
        std::cout << "stems: " << written << " of " << result.stems.size() << " written, built-in " << (result.stems[16].silent ? "silent" : "written") << " (peak " << result.stems[16].peak
                  << "), residual " << result.sumResidual << ", " << result.seconds << " s " << result.error << std::endl;
        return result.error.isEmpty() && result.sumResidual >= 0 && result.sumResidual < 1e-5 ? 0 : 9;
    }
    for (const auto* e : all)
    {
        if (e->message.isMetaEvent())
            continue;
        // FH_RENDER_BLOCK=128: events at the start of their 128-sample block, as SpessaSynth's own
        // sequencer plays a file (to compare the two sample by sample).
        auto t = e->message.getTimeStamp();
        if (quantize > 0)
            t = std::ceil (t * rate / quantize - 1e-9) * quantize / rate;
        engine.schedule (fh::kSoundsSlot, t, e->message, stripBase >= 0 ? stripBase + e->message.getChannel() - 1 : -1);
        end = juce::jmax (end, e->message.getTimeStamp());
    }
    juce::AudioBuffer<float> out (2, (int) ((end + 3.0) * rate));
    out.clear();
    // FH_RENDER_ANALYSIS=bpm (F2.3): the transport plays at that tempo and the AI's ear measures it;
    // rendered in pieces not much faster than real time, so the analysis keeps up.
    const auto analysisBpm = juce::SystemStats::getEnvironmentVariable ("FH_RENDER_ANALYSIS", "0").getDoubleValue();
    if (analysisBpm > 0)
    {
        engine.resetLevels();
        juce::Thread::sleep (100);
        engine.scheduleTransport (0.0, { true, 0.0, analysisBpm, 4, 4, 0.0 });
        for (int done = 0; done < out.getNumSamples(); done += 4800)
        {
            const int n = juce::jmin (4800, out.getNumSamples() - done);
            juce::AudioBuffer<float> piece (out.getArrayOfWritePointers(), 2, done, n);
            engine.renderOffline (piece);
            juce::Thread::sleep (8);
        }
        juce::Thread::sleep (800);
        for (const auto& r : engine.analysis())
        {
            std::array<double, fh::kBands> bands {};
            int active = 0;
            for (const auto& f : r.frames)
                if (f.loudness > -50)
                {
                    ++active;
                    for (int b = 0; b < fh::kBands; ++b)
                        bands[(size_t) b] += std::pow (10.0, f.bands[(size_t) b] / 10.0);
                }
            std::cout << "analysis key " << r.key << ": " << r.integrated << " LUFS, range " << r.range << ", true peak " << 20 * std::log10 (juce::jmax (1e-9, r.truePeak)) << ", frames " << r.frames.size() << ", bands";
            for (double b : bands)
                std::cout << " " << (active ? std::round (10 * std::log10 (b / active + 1e-12) * 10) / 10 : -120.0);
            std::cout << std::endl;
        }
        std::cout << "analysis gaps " << engine.analysisGaps() << std::endl;
    }
    else
        engine.renderOffline (out);
    std::cout << "rms " << out.getRMSLevel (0, 0, out.getNumSamples()) << " peak " << out.getMagnitude (0, out.getNumSamples()) << std::endl;

    juce::File wav (wavPath);
    wav.deleteFile();
    juce::WavAudioFormat format;
    std::unique_ptr<juce::AudioFormatWriter> writer (format.createWriterFor (new juce::FileOutputStream (wav), rate, 2, 24, {}, 0));
    if (writer == nullptr)
    {
        std::cout << "FAIL wav" << std::endl;
        return 4;
    }
    writer->writeFromAudioSampleBuffer (out, 0, out.getNumSamples());
    std::cout << "OK" << std::endl;
    return 0;
}
} // namespace

/**
 * The load test (09/11/2026): `strips` instances of the instrument, each with an EQ, a compressor
 * and a reverb, chords and a CC11 curve on all of them, blocks of 512 at 48 kHz paced in real time,
 * and a second thread doing what the app does while it plays (notes 200 ms ahead, meters, faders).
 */
/** With `sample` (a loop at 100 BPM), another preview of it is asked for every two seconds (docs/audio-engine.md, 22). */
static int bench (const juce::String& folder, int strips, double seconds, const juce::String& sample)
{
    fh::Engine engine;
    const auto pedal = juce::File::getSpecialLocation (juce::File::tempDirectory).getChildFile ("fh-engine-bench-scan.txt");
    engine.scan (juce::FileSearchPath (folder), pedal, [] (const juce::String&, float) {});
    juce::PluginDescription chosen;
    bool found = false;
    for (const auto& d : engine.known().getTypes())
        if (d.isInstrument && ! found)
            chosen = d, found = true;
    if (! found)
    {
        std::cout << "FAIL no instrument found" << std::endl;
        return 2;
    }
    constexpr double rate = 48000.0;
    constexpr int block = 512;
    engine.prepareOffline (rate, block);
    for (int s = 0; s < strips; ++s)
    {
        if (const auto problem = engine.load (s, chosen); problem.isNotEmpty())
        {
            std::cout << "FAIL load " << problem << std::endl;
            return 3;
        }
        std::vector<fh::Engine::InsertSpec> chain (3);
        chain[0].id = "eq" + juce::String (s), chain[0].kind = "eq";
        chain[1].id = "comp" + juce::String (s), chain[1].kind = "compressor";
        chain[2].id = "rev" + juce::String (s), chain[2].kind = "reverb";
        engine.setChain (s, chain);
        engine.setMix (s, 0.3, 0.0);
    }
    std::atomic<bool> running { true };
    const auto t0 = juce::Time::getMillisecondCounterHiRes();
    // The app: every 20 ms, what falls in the next 200 ms that it has not sent; meters at 30 Hz; a fader.
    std::thread app ([&] {
        double sentUntil = 0; // seconds of song
        int tick = 0;
        while (running.load())
        {
            const double now = (juce::Time::getMillisecondCounterHiRes() - t0) / 1000.0;
            const double until = now + 0.2;
            for (double t = std::ceil (sentUntil * 100.0) / 100.0; t < until; t += 0.01)
            {
                const int step = (int) std::llround (t * 100.0);
                for (int s = 0; s < strips; ++s)
                {
                    const int ch = 1 + s % 16;
                    if (step % 25 == 0)
                        for (int n = 0; n < 4; ++n)
                        {
                            engine.schedule (s, t - now, juce::MidiMessage::noteOn (ch, 48 + 7 * n + s % 5, (juce::uint8) 90), s);
                            engine.schedule (s, t + 0.24 - now, juce::MidiMessage::noteOff (ch, 48 + 7 * n + s % 5), s);
                        }
                    engine.schedule (s, t - now, juce::MidiMessage::controllerEvent (ch, 11, 64 + (step + s) % 64), s);
                }
            }
            sentUntil = until;
            if (tick % 2 == 0)
            {
                engine.takeMeters (false);
                engine.takeBusMeters (false);
            }
            if (tick % 5 == 0)
                engine.setMix (tick % strips, 0.3, 0.0);
            ++tick;
            std::this_thread::sleep_for (std::chrono::milliseconds (20));
        }
    });
    std::atomic<int> previews { 0 };
    std::atomic<double> slowest { 0 }, slowestSpeed { 1.0e9 };
    engine.preview().onReady = [&] (const fh::Preview::Said& said) {
        previews.fetch_add (1);
        slowest.store (juce::jmax (slowest.load(), said.ms));
    };
    engine.preview().onWhole = [&] (const fh::Preview::Said& said) {
        slowestSpeed.store (juce::jmin (slowestSpeed.load(), said.speed));
    };
    engine.scheduleTransport (0, { true, 0, 120, 4, 4, 0 });
    // FH_BENCH_PROTECTION: the protection against dropouts, in ms, as the app has it (60).
    engine.setProtection (juce::SystemStats::getEnvironmentVariable ("FH_BENCH_PROTECTION", "0").getDoubleValue());
    juce::AudioBuffer<float> out (2, block);
    const double budgetMs = 1000.0 * block / rate;
    const int blocks = (int) (seconds * rate / block);
    double next = juce::Time::getMillisecondCounterHiRes();
    std::vector<double> loads;
    fh::Engine::Stats total;
    for (int b = 0; b < blocks; ++b)
    {
        std::array<float*, 2> ptrs { out.getWritePointer (0), out.getWritePointer (1) };
        engine.audioDeviceIOCallbackWithContext (nullptr, 0, ptrs.data(), 2, block, {});
        if (sample.isNotEmpty() && b % 188 == 47)
        {
            fh::Preview::Request ask;
            ask.id = juce::String (b);
            ask.file = juce::File (sample);
            ask.bpm = 100;
            ask.beats = 16;
            ask.semitones = 1 + (b / 188) % 5;
            ask.loop = true;
            engine.preview().play (ask);
        }
        next += budgetMs;
        const double wait = next - juce::Time::getMillisecondCounterHiRes();
        if (wait > 0)
            juce::Thread::sleep ((int) wait);
        if ((b + 1) % 94 == 0) // about a second, as the app asks
        {
            const auto s = engine.takeStats();
            total.blocks += s.blocks;
            total.sumLoad += s.sumLoad;
            total.maxLoad = juce::jmax (total.maxLoad, s.maxLoad);
            total.overruns += s.overruns;
            total.waitSum += s.waitSum, total.waitMax = juce::jmax (total.waitMax, s.waitMax);
            total.soundsSum += s.soundsSum;
            total.mixSum += s.mixSum, total.mixMax = juce::jmax (total.mixMax, s.mixMax);
            total.analysisSum += s.analysisSum;
            for (int i = 0; i < strips; ++i)
                total.stripSum[(size_t) i] += s.stripSum[(size_t) i], total.stripMax[(size_t) i] = juce::jmax (total.stripMax[(size_t) i], s.stripMax[(size_t) i]);
        }
    }
    running = false;
    app.join();
    if (total.blocks == 0)
        return 4;
    if (sample.isNotEmpty())
        std::cout << "BENCH previews " << previews.load() << ", heard at the latest after " << slowest.load() << " ms, made at least " << slowestSpeed.load() << " times faster than they play" << std::endl;
    double stripsMs = 0, worstStrip = 0;
    for (int i = 0; i < strips; ++i)
        stripsMs += total.stripSum[(size_t) i], worstStrip = juce::jmax (worstStrip, total.stripMax[(size_t) i]);
    const auto per = [&] (double sum) { return sum / (double) total.blocks / budgetMs; };
    std::cout << "BENCH strips " << strips << " blocks " << total.blocks << " budget " << budgetMs << " ms" << std::endl;
    std::cout << "BENCH load avg " << total.sumLoad / (double) total.blocks << " max " << total.maxLoad << " overruns " << total.overruns << std::endl;
    std::cout << "BENCH tracks avg " << per (stripsMs) << " (one track " << per (stripsMs) / strips << ", worst block of one " << worstStrip / budgetMs << ")" << std::endl;
    std::cout << "BENCH wait avg " << per (total.waitSum) << " max " << total.waitMax / budgetMs << " | mix avg " << per (total.mixSum) << " max " << total.mixMax / budgetMs
              << " | analysis avg " << per (total.analysisSum) << std::endl;
    return 0;
}

class EngineApp final : public juce::JUCEApplication, private juce::Timer
{
    juce::String crashDumpPath; // must outlive the handler: the app lives as long as the process

public:
    const juce::String getApplicationName() override { return JUCE_APPLICATION_NAME_STRING; }
    const juce::String getApplicationVersion() override { return JUCE_APPLICATION_VERSION_STRING; }
    bool moreThanOneInstanceAllowed() override { return true; }

    void initialise (const juce::String& commandLine) override
    {
        const auto args = juce::StringArray::fromTokens (commandLine, true);
        if (args.contains ("--render"))
        {
            const auto i = args.indexOf ("--render");
            juce::StringArray extra;
            for (int k = i + 4; k < args.size(); ++k)
                extra.add (args[k].unquoted());
            setApplicationReturnValue (renderSong (args[i + 1].unquoted(), args[i + 2].unquoted(), args[i + 3].unquoted(), extra));
            quit();
            return;
        }
        // --measure-reference <file>: what the AI's ear measures in a reference (F2.4, second part).
        if (args.contains ("--measure-reference"))
        {
            juce::String problem;
            auto audio = fh::readReference (juce::File (args[args.indexOf ("--measure-reference") + 1].unquoted()), problem);
            if (audio == nullptr)
            {
                std::cout << "FAIL " << problem << std::endl;
                setApplicationReturnValue (1);
            }
            else
            {
                const auto r = fh::measureReference (*audio);
                std::cout << audio->audio.getNumSamples() / audio->rate << " s at " << audio->rate << " Hz: " << r.integrated << " LUFS, range " << r.range << " LU, true peak "
                          << juce::Decibels::gainToDecibels (r.truePeak) << " dBTP, " << r.frames.size() << " frames" << std::endl;
                setApplicationReturnValue (0);
            }
            quit();
            return;
        }
        if (args.contains ("--bench"))
        {
            const auto i = args.indexOf ("--bench");
            const int strips = juce::jlimit (1, 256, args[i + 2].getIntValue() > 0 ? args[i + 2].getIntValue() : 20);
            const double seconds = args[i + 3].getDoubleValue() > 0 ? args[i + 3].getDoubleValue() : 10.0;
            setApplicationReturnValue (bench (args[i + 1].unquoted(), strips, seconds, i + 4 < args.size() ? args[i + 4].unquoted() : juce::String()));
            quit();
            return;
        }
        if (args.contains ("--parallel-test"))
        {
            auto code = fh::parallelSelfTest();
            if (code == 0)
                code = fh::protectionSelfTest();
            if (code == 0)
                code = fh::latencySelfTest();
            if (code == 0)
                code = fh::outputFollowSelfTest();
            std::cout << (code == 0 ? "OK" : "FAIL") << std::endl;
            setApplicationReturnValue (code);
            quit();
            return;
        }
        if (const int i = args.indexOf ("--parallel-bench"); i >= 0)
        {
            const int tracks = i + 1 < args.size() ? args[i + 1].unquoted().getIntValue() : 16;
            const double burn = i + 2 < args.size() ? args[i + 2].unquoted().getDoubleValue() : 500.0;
            setApplicationReturnValue (fh::parallelBench (tracks > 0 ? tracks : 16, burn > 0 ? burn : 500.0));
            quit();
            return;
        }
        if (args.contains ("--preview-test"))
        {
            const auto code = fh::previewSelfTest();
            std::cout << (code == 0 ? "OK" : "FAIL") << std::endl;
            setApplicationReturnValue (code);
            quit();
            return;
        }
        if (args.contains ("--song-place-test"))
        {
            const auto code = fh::songPlaceSelfTest();
            std::cout << (code == 0 ? "OK" : "FAIL") << std::endl;
            setApplicationReturnValue (code);
            quit();
            return;
        }
        // --sampler-render <what.json> <out.wav>: a sound played by the sampler, without a device (SamplerTest.h).
        if (const int i = args.indexOf ("--sampler-render"); i >= 0)
        {
            setApplicationReturnValue (fh::samplerRender (juce::File (args[i + 1].unquoted()), juce::File (args[i + 2].unquoted())));
            quit();
            return;
        }
        if (args.contains ("--sampler-test"))
        {
            const auto code = fh::samplerSelfTest();
            std::cout << (code == 0 ? "OK" : "FAIL") << std::endl;
            setApplicationReturnValue (code);
            quit();
            return;
        }
        if (args.contains ("--transitions-test"))
        {
            const auto code = fh::transitionsSelfTest();
            std::cout << (code == 0 ? "OK" : "FAIL") << std::endl;
            setApplicationReturnValue (code);
            quit();
            return;
        }
        if (args.contains ("--curves-test"))
        {
            const auto code = fh::curvesSelfTest();
            std::cout << (code == 0 ? "OK" : "FAIL") << std::endl;
            setApplicationReturnValue (code);
            quit();
            return;
        }
        if (args.contains ("--clip-test"))
        {
            const auto code = fh::clipSelfTest();
            std::cout << (code == 0 ? "OK" : "FAIL") << std::endl;
            setApplicationReturnValue (code);
            quit();
            return;
        }
        if (const int i = args.indexOf ("--play-clips"); i >= 0)
        {
            const double seconds = i + 2 < args.size() ? args[i + 2].unquoted().getDoubleValue() : 0.0;
            const double from = i + 3 < args.size() ? args[i + 3].unquoted().getDoubleValue() : 0.0;
            setApplicationReturnValue (fh::playClips (juce::File (args[i + 1].unquoted()), seconds > 0 ? seconds : 60.0, juce::jmax (0.0, from)));
            quit();
            return;
        }
        if (args.contains ("--sequencer-test"))
        {
            const auto code = fh::sequencerSelfTest();
            std::cout << (code == 0 ? "OK" : "FAIL") << std::endl;
            setApplicationReturnValue (code);
            quit();
            return;
        }
        if (args.contains ("--selftest"))
        {
            const auto code = selfTest (argAfter (args, "--selftest"));
            setApplicationReturnValue (code);
            quit();
            return;
        }
        // A crash leaves engine-crash.dmp next to the cache (the app reads it at the next start).
        if (const auto cacheFile = argAfter (args, "--cache"); cacheFile.isNotEmpty())
            crashDumpPath = juce::File (cacheFile).getSiblingFile ("engine-crash.dmp").getFullPathName();
        fh::installCrashDump (crashDumpPath.toWideCharPointer());
        engine = std::make_unique<fh::Engine>();
        const auto deviceError = engine->openDevice();
        if (deviceError.isNotEmpty())
            std::cout << "FH_ENGINE_DEVICE_ERROR " << deviceError << std::endl;
        auto cache = juce::File (argAfter (args, "--cache"));
        link = std::make_unique<fh::Link> (*engine, argAfter (args, "--token"), cache);
        const auto port = argAfter (args, "--port").getIntValue();
        if (! link->beginWaitingForSocket (port, "127.0.0.1"))
        {
            std::cout << "FH_ENGINE_ERROR cannot listen" << std::endl;
            setApplicationReturnValue (1);
            quit();
            return;
        }
        std::cout << "FH_ENGINE_READY " << link->getBoundPort() << std::endl;
        // Windows changes its output (the TV, the headphones): the engine goes with it and says so.
        engine->followDefaultOutput ([this] (const juce::String& device, double latency) {
            auto* o = new juce::DynamicObject();
            o->setProperty ("type", "event");
            o->setProperty ("event", "deviceChanged");
            o->setProperty ("device", device);
            o->setProperty ("latency", latency);
            o->setProperty ("deviceError", engine->deviceError());
            link->notify (juce::var (o));
        });
        // P4 (docs/audio-engine.md, 14): a plugin changed its latency; the tracks are lined up again
        // and Four Hands moves its cursor, its metronome and its recording with it.
        engine->onLatencyChanged = [this] (double latency, double plugins, int slowest) {
            auto* o = new juce::DynamicObject();
            o->setProperty ("type", "event");
            o->setProperty ("event", "latencyChanged");
            o->setProperty ("latency", latency);
            o->setProperty ("plugins", plugins);
            o->setProperty ("slowest", slowest);
            link->notify (juce::var (o));
        };
        startedAt = juce::Time::getMillisecondCounter();
        startTimer (1000);
    }

    void shutdown() override
    {
        stopTimer();
        link.reset();
        engine.reset();
    }

    void systemRequestedQuit() override { quit(); }
    void anotherInstanceStarted (const juce::String&) override {}

private:
    void timerCallback() override
    {
        // Four Hands went away, or never came: the engine goes too.
        if (link->everConnected() ? ! link->hasConnection() : juce::Time::getMillisecondCounter() - startedAt > 30000)
            quit();
    }

    std::unique_ptr<fh::Engine> engine;
    std::unique_ptr<fh::Link> link;
    juce::uint32 startedAt = 0;
};

START_JUCE_APPLICATION (EngineApp)
