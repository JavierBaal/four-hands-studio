// Four Hands Engine: Snarl's tests, its load bench and its demos (SY1, ESTUDIO_SINTE.md, 8).
//
//   --selftest also runs snarlSelfTest() (codes 70 to 77).
//   --snarl-bench [voices] [seconds]   how much of a core Snarl takes with that many voices held
//   --snarl-demo <folder>              renders the listening test's phrases to WAV files
#include "SnarlTest.h"

#include "Engine.h"
#include "Snarl.h"

#include <juce_audio_formats/juce_audio_formats.h>
#include <juce_dsp/juce_dsp.h>

#include <chrono>
#include <cmath>
#include <functional>
#include <iostream>

namespace fh
{
namespace
{
constexpr double kRate = 48000.0;
constexpr int kBlock = 64;

struct Event
{
    double time;
    int note;
    float velocity;   // 0: off
};

/** Plays events on a Snarl, calling `knobs` with the time before every block; returns the audio. */
juce::AudioBuffer<float> play (Snarl& s, const std::vector<Event>& events, double seconds, const std::function<void (double)>& knobs = {})
{
    const int total = (int) (seconds * kRate);
    juce::AudioBuffer<float> out (2, total);
    out.clear();
    juce::AudioBuffer<float> block (2, kBlock);
    for (int start = 0; start < total; start += kBlock)
    {
        const int n = juce::jmin (kBlock, total - start);
        if (knobs)
            knobs (start / kRate);
        juce::MidiBuffer midi;
        for (const auto& e : events)
        {
            const int at = (int) std::lround (e.time * kRate) - start;
            if (at >= 0 && at < n)
                midi.addEvent (e.velocity > 0 ? juce::MidiMessage::noteOn (1, e.note, e.velocity) : juce::MidiMessage::noteOff (1, e.note), at);
        }
        block.setSize (2, n, false, false, true);
        s.processBlock (block, midi);
        for (int c = 0; c < 2; ++c)
            out.copyFrom (c, start, block, c, 0, n);
    }
    return out;
}

std::unique_ptr<Snarl> fresh()
{
    auto s = std::make_unique<Snarl>();
    s->prepareToPlay (kRate, kBlock);
    return s;
}

/** Magnitude spectrum of `n` samples (a power of two) from `x`, rectangular (signals are periodic in it). */
std::vector<float> spectrum (const float* x, int order)
{
    const int n = 1 << order;
    juce::dsp::FFT fft (order);
    std::vector<float> data ((size_t) n * 2, 0.0f);
    std::copy (x, x + n, data.begin());
    fft.performFrequencyOnlyForwardTransform (data.data(), true);
    data.resize ((size_t) n / 2 + 1);
    return data;
}

/** Frequency of the strongest partial (Hann window, parabolic interpolation). */
double strongest (const float* x, int order, double rate)
{
    const int n = 1 << order;
    std::vector<float> w ((size_t) n);
    for (int i = 0; i < n; ++i)
        w[(size_t) i] = x[i] * (0.5f - 0.5f * std::cos (2 * juce::MathConstants<float>::pi * i / (n - 1)));
    const auto mag = spectrum (w.data(), order);
    int best = 2;
    for (int i = 2; i < (int) mag.size() - 1; ++i)
        if (mag[(size_t) i] > mag[(size_t) best])
            best = i;
    const double a = std::log (mag[(size_t) best - 1] + 1e-20), b = std::log (mag[(size_t) best] + 1e-20), c = std::log (mag[(size_t) best + 1] + 1e-20);
    const double p = 0.5 * (a - c) / (a - 2 * b + c);
    return (best + p) * rate / n;
}

/** Level (dB) of the partial at `hz` in a periodic stretch analysed with a Hann window. */
double partialDb (const float* x, int order, double rate, double hz)
{
    const int n = 1 << order;
    std::vector<float> w ((size_t) n);
    for (int i = 0; i < n; ++i)
        w[(size_t) i] = x[i] * (0.5f - 0.5f * std::cos (2 * juce::MathConstants<float>::pi * i / (n - 1)));
    const auto mag = spectrum (w.data(), order);
    const int bin = (int) std::lround (hz * n / rate);
    float most = 0;
    for (int i = juce::jmax (1, bin - 2); i <= bin + 2 && i < (int) mag.size(); ++i)
        most = juce::jmax (most, mag[(size_t) i]);
    return juce::Decibels::gainToDecibels (most, -300.0f);
}

double cents (double hz, double ref) { return 1200.0 * std::log2 (hz / ref); }

/** What folds back below 18 kHz, against the fundamental: an oscillator alone, at 48 kHz. */
double worstAlias (snarl::Osc::Shape shape, int bins)
{
    using namespace snarl;
    const int order = 16, n = 1 << order;
    Osc o;
    o.reset (0.0);
    const double dt = (double) bins / n;  // the fundamental on a bin, and never a divisor of the rate
    std::vector<float> x ((size_t) n);
    for (int i = 0; i < 2 * n; ++i)
    {
        o.advance (shape, dt, 0.3, 0, 1);
        const float v = o.line.push ((float) Osc::value (shape, o.phase, 0.3));
        if (i >= n)
            x[(size_t) (i - n)] = v;
    }
    const auto mag = spectrum (x.data(), order);
    const int limit = (int) (18000.0 / kRate * n);
    double worst = 0;
    for (int i = 2; i < limit; ++i)
        if (i % bins != 0)
            worst = juce::jmax (worst, (double) mag[(size_t) i]);
    return juce::Decibels::gainToDecibels (worst / mag[(size_t) bins], -300.0);
}

void set (Snarl& s, const std::vector<std::pair<const char*, const char*>>& values)
{
    for (const auto& [name, text] : values)
        if (s.setParamText (name, text).isEmpty())
            std::cout << "  (no such control or value: " << name << " = " << text << ")" << std::endl;
}

bool finiteAndBelow (const juce::AudioBuffer<float>& b, float limit)
{
    for (int c = 0; c < b.getNumChannels(); ++c)
        for (int i = 0; i < b.getNumSamples(); ++i)
        {
            const float v = b.getSample (c, i);
            if (! std::isfinite (v) || std::abs (v) > limit)
                return false;
        }
    return true;
}
} // namespace

int snarlSelfTest()
{
    using namespace snarl;
    std::cout << "Snarl (SY1)" << std::endl;

    // 70: oscillators without aliasing (band-limited steps and ramps). At 880 Hz and at 3.5 kHz.
    {
        double worst = -300;
        for (auto shape : { Osc::Shape::saw, Osc::Shape::pulse, Osc::Shape::triangle })
            for (int bins : { 1201, 4801 })
            {
                const double a = worstAlias (shape, bins);
                worst = juce::jmax (worst, a);
                std::cout << "  alias, shape " << (int) shape << " at " << juce::String (bins * kRate / 65536, 0) << " Hz: " << juce::String (a, 1) << " dB" << std::endl;
            }
        if (worst > -90)
        {
            std::cout << "FAIL Snarl's oscillators alias above -90 dB" << std::endl;
            return 70;
        }
    }

    // 71: at full peak the filter sings on its own, in tune: alone (at 96 kHz, its own rate) and
    // through the instrument, played by the keys with no oscillator (key tracking 100 %).
    {
        double worst = 0;
        for (double fc : { 110.0, 440.0, 1000.0, 4000.0 })
        {
            SallenKey f;
            Noise noise;
            const float g = (float) std::tan (kPi * fc / 96000.0);
            const int n = 1 << 16;
            std::vector<float> x ((size_t) n);
            for (int i = 0; i < 3 * n; ++i)
            {
                const float y = f.lowpass (noise.white() * 1.0e-5f, g, 2.2f, true);
                if (i >= 2 * n)
                    x[(size_t) (i - 2 * n)] = y;
            }
            const double c = cents (strongest (x.data(), 16, 96000.0), fc);
            worst = juce::jmax (worst, std::abs (c));
            std::cout << "  self-oscillation at " << fc << " Hz: " << juce::String (c, 1) << " cents" << std::endl;
        }
        auto s = fresh();
        set (*s, { { "Osc 1 level", "0" }, { "Low-pass peak", "100" }, { "Low-pass key tracking", "100" }, { "Low-pass cutoff", "261.63 Hz" },
                   { "Low-pass env", "0" }, { "E2 sustain", "100" }, { "Drift", "0" } });
        const auto audio = play (*s, { { 0.0, 69, 0.8f }, { 2.5, 69, 0 } }, 2.5);
        const double c = cents (strongest (audio.getReadPointer (0) + 48000, 16, kRate), 440.0);
        worst = juce::jmax (worst, std::abs (c));
        std::cout << "  played by the keys (A4): " << juce::String (c, 1) << " cents, level " << juce::String (juce::Decibels::gainToDecibels (audio.getRMSLevel (0, 48000, 48000)), 1) << " dB" << std::endl;
        if (worst > 8 || std::abs (c) > 3 || audio.getRMSLevel (0, 48000, 48000) < 0.01f)
        {
            std::cout << "FAIL the filter does not self-oscillate in tune" << std::endl;
            return 71;
        }
    }

    // 72: a screaming low-pass eats the low end (the fundamental of a 110 Hz saw).
    {
        auto level = [] (const char* peak)
        {
            auto s = fresh();
            set (*s, { { "Low-pass cutoff", "1500 Hz" }, { "Low-pass key tracking", "0" }, { "Low-pass env", "0" }, { "Low-pass peak", peak },
                       { "E2 sustain", "100" }, { "Drift", "0" }, { "Velocity", "0" } });
            const auto audio = play (*s, { { 0.0, 45, 1.0f }, { 2.0, 45, 0 } }, 2.0);
            return partialDb (audio.getReadPointer (0) + 24000, 16, kRate, 110.0);
        };
        const double open = level ("0"), screaming = level ("90");
        std::cout << "  fundamental at peak 0 %: " << juce::String (open, 1) << " dB, at 90 %: " << juce::String (screaming, 1) << " dB" << std::endl;
        if (open - screaming < 3)
        {
            std::cout << "FAIL a high peak keeps the low end" << std::endl;
            return 72;
        }
    }

    // 73: the default sound plays, stays finite and fades out after its release.
    {
        auto s = fresh();
        const auto audio = play (*s, { { 0.0, 48, 0.9f }, { 0.5, 48, 0 } }, 3.0);
        const float body = audio.getRMSLevel (0, 0, 24000);
        const float tail = audio.getMagnitude (0, 2 * 48000, 48000);
        std::cout << "  default sound: " << juce::String (juce::Decibels::gainToDecibels (body), 1) << " dB RMS, peak " << juce::String (audio.getMagnitude (0, 0, 24000), 2)
                  << ", tail " << tail << ", voices after " << s->activeVoices() << std::endl;
        if (body < 0.02f || ! finiteAndBelow (audio, 2.0f) || tail > 1e-4f || s->activeVoices() != 0)
        {
            std::cout << "FAIL Snarl's default sound" << std::endl;
            return 73;
        }
    }

    // 74: mono with legato is one voice, poly one per key (up to its number), unison its voices.
    {
        auto count = [] (const char* mode, const char* extra, const std::vector<Event>& events)
        {
            auto s = fresh();
            set (*s, { { "Voice mode", mode } });
            if (extra != nullptr)
                set (*s, { { "Voices", extra } });
            play (*s, events, 0.4);
            return s->activeVoices();
        };
        const int mono = count ("Mono", nullptr, { { 0.0, 60, 0.8f }, { 0.1, 64, 0.8f } });
        const int poly = count ("Poly", nullptr, { { 0.0, 60, 0.8f }, { 0.0, 64, 0.8f }, { 0.0, 67, 0.8f } });
        std::vector<Event> ten;
        for (int k = 0; k < 10; ++k)
            ten.push_back ({ 0.01 * k, 48 + k, 0.8f });
        const int capped = count ("Poly", nullptr, ten);
        const int four = count ("Poly", "4", ten);
        const int unison = count ("Unison", nullptr, { { 0.0, 60, 0.8f }, { 0.1, 64, 0.8f } });
        std::cout << "  voices: mono " << mono << ", poly " << poly << ", ten keys " << capped << ", ten keys on 4 " << four << ", unison " << unison << std::endl;
        if (mono != 1 || poly != 3 || capped != 8 || four != 4 || unison != 3)
        {
            std::cout << "FAIL Snarl's voices" << std::endl;
            return 74;
        }
    }

    // 75: controls by name and unit, and the sound as readable text that comes back the same.
    {
        auto s = fresh();
        const auto cutoff = s->setParamText ("Low-pass cutoff", "2.5 kHz");
        const auto wave = s->setParamText ("osc2Wave", "narrow");
        const auto attack = s->setParamText ("E2 attack", "12 ms");
        const auto json = s->soundJson();
        auto other = fresh();
        const bool loaded = other->loadSoundJson (json);
        std::cout << "  text: " << cutoff << ", " << wave << ", " << attack << "; sound file " << json.length() << " characters" << std::endl;
        bool same = loaded;
        for (int i = 0; i < P::count; ++i)
            same = same && std::abs (s->getParam (i) - other->getParam (i)) <= 1e-3f * juce::jmax (1.0f, std::abs (s->getParam (i)));
        if (cutoff != "2.5 kHz" || wave != "Narrow pulse" || attack != "12 ms" || ! json.contains ("\"Low-pass cutoff\": 2500") || ! json.contains ("\"Osc 2 wave\": \"Narrow pulse\"") || ! same)
        {
            std::cout << "FAIL Snarl's controls or its sound file" << std::endl;
            std::cout << json << std::endl;
            return 75;
        }
    }

    // 76: in a track's slot of the engine, like a plugin: it sounds, and its state is its sound.
    {
        Engine engine;
        const auto problem = engine.loadOwn (3, Snarl::kIdentifier);
        engine.schedule (3, 0.0, juce::MidiMessage::noteOn (1, 48, 0.9f));
        engine.schedule (3, 0.4, juce::MidiMessage::noteOff (1, 48));
        juce::AudioBuffer<float> out (2, 24000);
        out.clear();
        engine.renderOffline (out);
        const auto state = engine.state (3);
        const auto text = juce::String::fromUTF8 (static_cast<const char*> (state.getData()), (int) state.getSize());
        std::cout << "  in slot 3: " << (problem.isEmpty() ? juce::String ("loaded") : problem) << ", " << engine.nameOf (3) << ", " << juce::String (juce::Decibels::gainToDecibels (out.getRMSLevel (0, 0, 24000)), 1)
                  << " dB RMS; state " << state.getSize() << " bytes" << std::endl;
        if (problem.isNotEmpty() || engine.nameOf (3) != "Snarl" || out.getRMSLevel (0, 0, 24000) < 0.005f || ! juce::JSON::parse (text).isObject())
        {
            std::cout << "FAIL Snarl in an engine slot" << std::endl;
            return 76;
        }
    }

    // 77: eight voices, each with its filter at twice the rate, take a fraction of a core.
    {
        const double load = snarlLoad (8, 3.0);
        std::cout << "  load with 8 voices: " << juce::String (load * 100, 1) << " % of a core" << std::endl;
        if (load > 0.5)
        {
            std::cout << "FAIL Snarl takes too much of a core" << std::endl;
            return 77;
        }
    }
    return 0;
}

double snarlLoad (int voiceCount, double seconds)
{
    auto s = fresh();
    set (*s, { { "Voice mode", "Poly" }, { "Osc 2 level", "70" }, { "Osc 2 wave", "Square" }, { "Noise level", "10" }, { "Low-pass peak", "60" },
               { "High-pass cutoff", "80 Hz" }, { "High-pass peak", "30" }, { "Drive", "6" }, { "E2 sustain", "100" }, { "Low-pass LFO", "1" } });
    std::vector<Event> chord;
    for (int k = 0; k < voiceCount; ++k)
        chord.push_back ({ 0.0, 40 + k * 5, 0.8f });
    const auto t0 = std::chrono::steady_clock::now();
    play (*s, chord, seconds);
    const double spent = std::chrono::duration<double> (std::chrono::steady_clock::now() - t0).count();
    return spent / seconds;
}

// -------------------------------------------------------------------------------------------------
// The demos for the listening test (PRUEBA_SNARL.md): one phrase per thing to hear.

namespace
{
struct Demo
{
    const char* file;
    const char* what;
    double seconds;
    std::vector<std::pair<const char*, const char*>> sound;
    std::vector<Event> events;
    std::function<void (Snarl&, double)> knobs;
};

std::vector<Event> phrase (std::initializer_list<std::tuple<double, double, int, float>> notes)
{
    // (start in beats, length in beats, key, velocity) at 120 BPM.
    std::vector<Event> out;
    for (const auto& [start, length, key, vel] : notes)
    {
        out.push_back ({ start * 0.5, key, vel });
        out.push_back ({ (start + length) * 0.5, key, 0 });
    }
    return out;
}

double sweep (double t, double from, double to, double length)
{
    // There and back, exponentially (an octave takes the same time everywhere).
    const double x = std::fmod (t, length) / length;
    const double tri = x < 0.5 ? 2 * x : 2 - 2 * x;
    return from * std::pow (to / from, tri);
}
} // namespace

int snarlDemo (const juce::File& folder)
{
    folder.createDirectory();
    const std::vector<Demo> demos {
        { "01 Filtro - barrido con pico", "A saw at 16' with the low-pass at 75 % peak swept from 60 Hz to 8 kHz and back.", 9.0,
          { { "Osc 1 range", "16'" }, { "Low-pass peak", "75" }, { "Low-pass env", "0" }, { "Low-pass key tracking", "0" }, { "Drive", "6" }, { "E2 sustain", "100" }, { "E2 release", "600 ms" } },
          { { 0.0, 33, 0.9f }, { 8.4, 33, 0 } },
          [] (Snarl& s, double t) { s.setParam ("lpCutoff", (float) sweep (t, 60, 8000, 8.4)); } },
        { "02 Pico - de 0 a 100 %", "The same note with the cutoff at 600 Hz; the peak climbs from 0 to 100 %: the scream, the bass it eats, the filter singing on its own.", 10.0,
          { { "Osc 1 range", "16'" }, { "Low-pass cutoff", "600 Hz" }, { "Low-pass env", "0" }, { "Low-pass key tracking", "0" }, { "E2 sustain", "100" }, { "E2 release", "500 ms" } },
          { { 0.0, 33, 0.9f }, { 9.4, 33, 0 } },
          [] (Snarl& s, double t) { s.setParam ("lpPeak", (float) juce::jlimit (0.0, 100.0, t / 7.0 * 100.0)); } },
        { "03 Autooscilacion - silbido afinado", "No oscillator at all: the low-pass at full peak, following the keys, plays the tune by itself.", 9.0,
          { { "Osc 1 level", "0" }, { "Low-pass peak", "100" }, { "Low-pass key tracking", "100" }, { "Low-pass cutoff", "261.63 Hz" }, { "Low-pass env", "0" },
            { "E2 attack", "15 ms" }, { "E2 sustain", "100" }, { "E2 release", "250 ms" }, { "Glide", "40 ms" }, { "Drift", "20" } },
          phrase ({ { 0, 1, 69, 0.8f }, { 1, 1, 72, 0.8f }, { 2, 1, 76, 0.8f }, { 3, 1, 74, 0.8f }, { 4, 2, 72, 0.8f }, { 6, 1, 69, 0.8f }, { 7, 1, 67, 0.8f },
                    { 8, 3, 69, 0.8f }, { 12, 1, 64, 0.8f }, { 13, 1, 67, 0.8f }, { 14, 4, 69, 0.8f } }),
          {} },
        { "04 Bajo", "Mono bass: saw and square at 16', short envelope into the low-pass, peak 55 %, drive 9 dB.", 8.5,
          { { "Osc 1 range", "16'" }, { "Osc 2 wave", "Square" }, { "Osc 2 range", "16'" }, { "Osc 2 fine", "+6" }, { "Osc 2 level", "60" },
            { "Low-pass cutoff", "220 Hz" }, { "Low-pass peak", "55" }, { "Low-pass env", "+3.6" }, { "Low-pass key tracking", "30" }, { "Drive", "9" },
            { "E2 attack", "2 ms" }, { "E2 decay", "260 ms" }, { "E2 sustain", "35" }, { "E2 release", "120 ms" }, { "Velocity", "60" }, { "Legato", "Off" } },
          phrase ({ { 0, 0.75, 33, 1.0f }, { 0.75, 0.25, 33, 0.6f }, { 1.5, 0.5, 45, 0.8f }, { 2, 0.75, 33, 1.0f }, { 3, 0.5, 36, 0.7f }, { 3.5, 0.5, 38, 0.8f },
                    { 4, 0.75, 31, 1.0f }, { 4.75, 0.25, 31, 0.6f }, { 5.5, 0.5, 43, 0.8f }, { 6, 0.75, 31, 1.0f }, { 7, 0.5, 34, 0.7f }, { 7.5, 0.5, 36, 0.8f },
                    { 8, 0.75, 33, 1.0f }, { 8.75, 0.25, 33, 0.6f }, { 9.5, 0.5, 45, 0.8f }, { 10, 0.75, 33, 1.0f }, { 11, 0.5, 36, 0.7f }, { 11.5, 0.5, 38, 0.8f },
                    { 12, 0.75, 29, 1.0f }, { 12.75, 0.25, 29, 0.6f }, { 13.5, 0.5, 41, 0.8f }, { 14, 1.5, 28, 1.0f } }),
          {} },
        { "05 Lead con sincronia", "Oscillator 2 synced to 1 and swept up by E1 at each note: the tearing, metallic lead. Glide and legato.", 9.0,
          { { "Osc 1 level", "25" }, { "Osc 2 level", "100" }, { "Osc 2 sync", "On" }, { "Osc 2 range", "8'" }, { "Pitch mod target", "Osc 2" }, { "Pitch env", "+19" },
            { "E1 attack", "700 ms" }, { "E1 release", "200 ms" }, { "Low-pass cutoff", "4 kHz" }, { "Low-pass peak", "30" }, { "Low-pass env", "+1" }, { "Glide", "70 ms" },
            { "E2 sustain", "90" }, { "Drive", "4" } },
          phrase ({ { 0, 3, 64, 0.9f }, { 3, 1, 67, 0.9f }, { 4, 2, 69, 0.9f }, { 6, 2, 71, 0.9f }, { 8, 3, 72, 0.9f }, { 11, 1, 71, 0.9f }, { 12, 4, 69, 0.9f } }),
          {} },
        { "06 Pad polifonico limpio", "Eight voices, clean filter (no diodes), two saws a few cents apart, slow attack, the cutoff breathing with the LFO, drift at 60 %.", 11.0,
          { { "Voice mode", "Poly" }, { "Filter mode", "Clean" }, { "Osc 2 level", "70" }, { "Osc 2 range", "8'" }, { "Osc 2 fine", "+7" },
            { "Low-pass cutoff", "1100 Hz" }, { "Low-pass peak", "35" }, { "Low-pass env", "+1.2" }, { "Low-pass LFO", "+0.5" }, { "LFO rate", "0.25 Hz" },
            { "E2 attack", "900 ms" }, { "E2 decay", "2 s" }, { "E2 sustain", "75" }, { "E2 release", "2.5 s" }, { "Drift", "60" }, { "Level", "-4" } },
          phrase ({ { 0, 4, 57, 0.7f }, { 0, 4, 60, 0.7f }, { 0, 4, 64, 0.7f }, { 0, 4, 45, 0.7f },
                    { 4, 4, 57, 0.7f }, { 4, 4, 60, 0.7f }, { 4, 4, 65, 0.7f }, { 4, 4, 41, 0.7f },
                    { 8, 4, 55, 0.7f }, { 8, 4, 60, 0.7f }, { 8, 4, 64, 0.7f }, { 8, 4, 48, 0.7f },
                    { 12, 4, 55, 0.7f }, { 12, 4, 59, 0.7f }, { 12, 4, 62, 0.7f }, { 12, 4, 43, 0.7f } }),
          {} },
        { "07 Unisono", "Mono with three voices detuned 20 cents and spread wide: a thick lead.", 8.0,
          { { "Voice mode", "Unison" }, { "Unison voices", "3" }, { "Unison detune", "20" }, { "Unison spread", "80" },
            { "Low-pass cutoff", "1800 Hz" }, { "Low-pass peak", "40" }, { "Low-pass env", "+1.5" }, { "E2 decay", "1 s" }, { "E2 sustain", "60" }, { "Glide", "40 ms" } },
          phrase ({ { 0, 1.5, 57, 0.9f }, { 1.5, 0.5, 60, 0.9f }, { 2, 2, 64, 0.9f }, { 4, 1, 62, 0.9f }, { 5, 1, 60, 0.9f }, { 6, 2, 59, 0.9f },
                    { 8, 1.5, 57, 0.9f }, { 9.5, 0.5, 55, 0.9f }, { 10, 4, 57, 0.9f } }),
          {} },
        { "08 Muestreo y retencion", "Sample & hold at 8 Hz on the low-pass of a screaming filter: the restless bubbles.", 9.0,
          { { "LFO wave", "Sample & hold" }, { "LFO rate", "8 Hz" }, { "Low-pass LFO", "+2.5" }, { "Low-pass cutoff", "900 Hz" }, { "Low-pass peak", "80" },
            { "Low-pass env", "0" }, { "Low-pass key tracking", "0" }, { "Osc 1 range", "16'" }, { "E2 sustain", "100" }, { "E2 release", "800 ms" } },
          { { 0.0, 45, 0.9f }, { 4.0, 45, 0 }, { 4.0, 41, 0.9f }, { 8.2, 41, 0 } },
          {} },
        { "09 Anillo metalico", "Oscillator 2 as a ring modulator, a fifth and a bit above, through a peaking high-pass: bells and metal.", 9.0,
          { { "Voice mode", "Poly" }, { "Osc 1 level", "0" }, { "Osc 2 wave", "Ring" }, { "Osc 2 level", "100" }, { "Osc 2 range", "4'" }, { "Osc 2 pitch", "+7" }, { "Osc 2 fine", "+13" },
            { "Osc 1 wave", "Triangle" }, { "High-pass cutoff", "500 Hz" }, { "High-pass peak", "65" }, { "Low-pass cutoff", "7 kHz" }, { "Low-pass env", "0" },
            { "E2 attack", "1 ms" }, { "E2 decay", "1.4 s" }, { "E2 sustain", "0" }, { "E2 release", "1.4 s" } },
          phrase ({ { 0, 1, 72, 0.9f }, { 1, 1, 79, 0.8f }, { 2, 1, 76, 0.8f }, { 3, 1, 84, 0.7f }, { 4, 2, 74, 0.9f }, { 6, 2, 67, 0.8f },
                    { 8, 1, 72, 0.9f }, { 9, 1, 71, 0.8f }, { 10, 4, 64, 0.9f } }),
          {} },
        { "10 Paso alto agresivo", "The high-pass at 90 % peak swept from 100 Hz to 3 kHz, with 15 dB of drive into it.", 9.0,
          { { "High-pass peak", "90" }, { "Drive", "15" }, { "Low-pass cutoff", "12 kHz" }, { "Low-pass peak", "0" }, { "Low-pass env", "0" }, { "E2 sustain", "100" } },
          { { 0.0, 40, 0.9f }, { 8.4, 40, 0 } },
          [] (Snarl& s, double t) { s.setParam ("hpCutoff", (float) sweep (t, 100, 3000, 8.4)); } },
    };

    juce::WavAudioFormat wav;
    juce::String notes;
    for (const auto& d : demos)
    {
        auto s = fresh();
        set (*s, d.sound);
        auto audio = play (*s, d.events, d.seconds, d.knobs ? std::function<void (double)> ([&] (double t) { d.knobs (*s, t); }) : std::function<void (double)> {});
        const float peak = juce::jmax (audio.getMagnitude (0, 0, audio.getNumSamples()), audio.getMagnitude (1, 0, audio.getNumSamples()));
        // Every demo to the same peak (-1 dB), so they compare by colour and not by loudness.
        if (peak > 0)
            audio.applyGain (juce::Decibels::decibelsToGain (-1.0f) / peak);
        auto file = folder.getChildFile (juce::String (d.file) + ".wav");
        file.deleteFile();
        std::unique_ptr<juce::OutputStream> stream (file.createOutputStream().release());
        auto writer = wav.createWriterFor (stream, juce::AudioFormatWriterOptions {}.withSampleRate (kRate).withNumChannels (2).withBitsPerSample (24));
        if (writer == nullptr)
            return 1;
        writer->writeFromAudioSampleBuffer (audio, 0, audio.getNumSamples());
        notes << d.file << ": " << d.what << "\n\n" << s->soundJson() << "\n";
        std::cout << d.file << ".wav  (peak before normalising " << juce::String (juce::Decibels::gainToDecibels (peak), 1) << " dB)" << std::endl;
    }
    folder.getChildFile ("sonidos.txt").replaceWithText (notes);
    return 0;
}

} // namespace fh
