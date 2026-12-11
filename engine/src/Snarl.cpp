// Four Hands Engine: Snarl (Snarl.h; ESTUDIO_SINTE.md, 5; docs/audio-engine.md, 10.7).
#include "Snarl.h"

#include <cmath>

namespace fh
{
namespace snarl
{
using U = ParamSpec::Unit;

const std::vector<ParamSpec>& params()
{
    // The names are what the AI reads and writes ("Low-pass cutoff: 800 Hz") and what a sound file
    // keeps: keep them stable. Ranges follow the hardware's knobs where it has them (32' to 2', peaks
    // that self-oscillate near the top) and what a modern track needs where it does not.
    static const std::vector<ParamSpec> list {
        { "osc1Wave", "Osc 1 wave", U::choice, 0, 3, 1, false, { "Triangle", "Saw", "Pulse", "Noise" } },
        { "osc1Range", "Osc 1 range", U::choice, 0, 4, 2, false, { "32'", "16'", "8'", "4'", "2'" } },
        { "osc1PulseWidth", "Osc 1 pulse width", U::percent, 5, 95, 50 },
        { "osc2Wave", "Osc 2 wave", U::choice, 0, 3, 0, false, { "Saw", "Square", "Narrow pulse", "Ring" } },
        { "osc2Range", "Osc 2 range", U::choice, 0, 3, 1, false, { "16'", "8'", "4'", "2'" } },
        { "osc2Pitch", "Osc 2 pitch", U::semitones, -12, 12, 0 },
        { "osc2Fine", "Osc 2 fine", U::cents, -50, 50, 0 },
        { "osc2Sync", "Osc 2 sync", U::choice, 0, 1, 0, false, { "Off", "On" } },
        { "osc1Level", "Osc 1 level", U::percent, 0, 100, 100 },
        { "osc2Level", "Osc 2 level", U::percent, 0, 100, 0 },
        { "noiseLevel", "Noise level", U::percent, 0, 100, 0 },
        { "noiseColor", "Noise color", U::choice, 0, 1, 0, false, { "White", "Pink" } },
        { "drive", "Drive", U::decibels, 0, 24, 0 },
        { "hpCutoff", "High-pass cutoff", U::hertz, 20, 20000, 20, true },
        { "hpPeak", "High-pass peak", U::percent, 0, 100, 0 },
        { "lpCutoff", "Low-pass cutoff", U::hertz, 20, 20000, 2500, true },
        { "lpPeak", "Low-pass peak", U::percent, 0, 100, 20 },
        { "filterRouting", "Filter routing", U::choice, 0, 2, 0, false, { "HP > LP", "LP > HP", "Parallel" } },
        { "filterMode", "Filter mode", U::choice, 0, 1, 0, false, { "Character", "Clean" } },
        { "hpEnv", "High-pass env", U::octaves, -8, 8, 0 },
        { "lpEnv", "Low-pass env", U::octaves, -8, 8, 2 },
        { "hpLfo", "High-pass LFO", U::octaves, -4, 4, 0 },
        { "lpLfo", "Low-pass LFO", U::octaves, -4, 4, 0 },
        { "hpKeyTrack", "High-pass key tracking", U::percent, 0, 100, 0 },
        { "lpKeyTrack", "Low-pass key tracking", U::percent, 0, 100, 50 },
        { "pitchEnv", "Pitch env", U::semitones, -48, 48, 0 },
        { "pitchLfo", "Pitch LFO", U::cents, 0, 1200, 0 },
        { "pitchModTarget", "Pitch mod target", U::choice, 0, 1, 0, false, { "Both oscillators", "Osc 2" } },
        { "pwLfo", "Pulse width LFO", U::percent, 0, 100, 0 },
        { "e1Delay", "E1 delay", U::seconds, 0, 10, 0 },
        { "e1Attack", "E1 attack", U::seconds, 0.001f, 10, 0.01f, true },
        { "e1Release", "E1 release", U::seconds, 0.001f, 10, 0.3f, true },
        { "e2Hold", "E2 hold", U::seconds, 0, 10, 0 },
        { "e2Attack", "E2 attack", U::seconds, 0.001f, 10, 0.004f, true },
        { "e2Decay", "E2 decay", U::seconds, 0.001f, 10, 0.6f, true },
        { "e2Sustain", "E2 sustain", U::percent, 0, 100, 70 },
        { "e2Release", "E2 release", U::seconds, 0.001f, 10, 0.4f, true },
        { "lfoWave", "LFO wave", U::choice, 0, 2, 0, false, { "Shape", "Pulse", "Sample & hold" } },
        { "lfoShape", "LFO shape", U::percent, -100, 100, 0 },
        { "lfoRate", "LFO rate", U::hertz, 0.05f, 50, 5, true },
        { "lfoSync", "LFO sync", U::choice, 0, 10, 0, false,
          { "Free", "1/1", "1/2", "1/4", "1/8", "1/16", "1/32", "1/4 dotted", "1/8 dotted", "1/4 triplet", "1/8 triplet" } },
        { "voiceMode", "Voice mode", U::choice, 0, 2, 0, false, { "Mono", "Poly", "Unison" } },
        { "voices", "Voices", U::count, 1, 8, 8 },
        { "unisonVoices", "Unison voices", U::count, 2, 4, 3 },
        { "unisonDetune", "Unison detune", U::cents, 0, 50, 12 },
        { "unisonSpread", "Unison spread", U::percent, 0, 100, 60 },
        { "glide", "Glide", U::seconds, 0, 5, 0 },
        { "legato", "Legato", U::choice, 0, 1, 1, false, { "Off", "On" } },
        { "bendRange", "Bend range", U::semitones, 0, 12, 2 },
        { "drift", "Drift", U::percent, 0, 100, 30 },
        { "velocity", "Velocity", U::percent, 0, 100, 50 },
        { "level", "Level", U::decibels, -36, 12, 0 },
    };
    jassert ((int) list.size() == P::count);
    return list;
}

int paramIndex (const char* id)
{
    const auto& list = params();
    for (int i = 0; i < (int) list.size(); ++i)
        if (juce::String (list[(size_t) i].id) == id)
            return i;
    return -1;
}

namespace
{
juce::String trimmed (double v, int decimals)
{
    auto s = juce::String (v, decimals);
    if (s.contains ("."))
    {
        while (s.endsWithChar ('0'))
            s = s.dropLastCharacters (1);
        if (s.endsWithChar ('.'))
            s = s.dropLastCharacters (1);
    }
    return s == "-0" ? juce::String ("0") : s;
}
juce::String signedText (double v, int decimals)
{
    const auto s = trimmed (v, decimals);
    return v > 0 && s != "0" ? "+" + s : s;
}
} // namespace

juce::String formatValue (const ParamSpec& p, float v)
{
    switch (p.unit)
    {
        case U::choice:
        {
            const int i = juce::jlimit (0, (int) p.choices.size() - 1, (int) std::lround (v));
            return p.choices[(size_t) i];
        }
        case U::count: return juce::String ((int) std::lround (v));
        case U::percent: return trimmed (v, 0) + " %";
        case U::hertz:
            if (v >= 1000)
                return trimmed (v / 1000.0, v >= 10000 ? 1 : 2) + " kHz";
            return trimmed (v, v < 10 ? 2 : 0) + " Hz";
        case U::seconds:
            if (v < 1)
                return trimmed (v * 1000.0, v < 0.01 ? 1 : 0) + " ms";
            return trimmed (v, 2) + " s";
        case U::decibels: return signedText (v, 1) + " dB";
        case U::cents: return signedText (v, 0) + " cents";
        case U::semitones: return signedText (v, 1) + " st";
        case U::octaves: return signedText (v, 2) + " oct";
    }
    return juce::String (v);
}

bool parseValue (const ParamSpec& p, const juce::String& textIn, float& value)
{
    const auto text = textIn.trim();
    if (p.unit == U::choice)
    {
        for (int i = 0; i < (int) p.choices.size(); ++i)
            if (text.equalsIgnoreCase (p.choices[(size_t) i]))
            {
                value = (float) i;
                return true;
            }
        // A choice may also be given by its start ("narrow", "sample") or by its number.
        for (int i = 0; i < (int) p.choices.size(); ++i)
            if (text.isNotEmpty() && juce::String (p.choices[(size_t) i]).startsWithIgnoreCase (text))
            {
                value = (float) i;
                return true;
            }
        if (text.containsOnly ("0123456789") && text.isNotEmpty())
        {
            value = (float) juce::jlimit (0, (int) p.choices.size() - 1, text.getIntValue());
            return true;
        }
        return false;
    }
    const auto number = text.initialSectionContainingOnly ("+-0123456789.,").replaceCharacter (',', '.');
    if (number.isEmpty() || ! number.containsAnyOf ("0123456789"))
        return false;
    double v = number.getDoubleValue();
    const auto unit = text.substring (number.length()).trim().toLowerCase();
    if (p.unit == U::hertz && unit.startsWith ("k"))
        v *= 1000;
    if (p.unit == U::seconds && unit.startsWith ("ms"))
        v /= 1000;
    value = (float) juce::jlimit ((double) p.min, (double) p.max, v);
    return true;
}
} // namespace snarl

// -------------------------------------------------------------------------------------------------
// A voice

struct Snarl::Voice
{
    snarl::Osc osc1, osc2;
    snarl::Noise noise;
    snarl::SallenKey hp, lp;
    snarl::Oversampler os;
    snarl::Env1 e1;
    snarl::Env2 e2;
    snarl::Wander pitch1, pitch2, cutoff;

    int note = -1;             // the key it plays (-1: none)
    double pitch = 60;         // where the glide is now, in semitones
    double target = 60;
    double offset = 0;         // its own detune: unison, and the drift it was born with (semitones)
    float velocity = 1, pan = 0, gain = 1;
    bool gate = false;
    juce::uint32 started = 0;

    bool active() const { return e2.active(); }
};

namespace
{
juce::String jsonKey (const snarl::ParamSpec& p) { return p.name; }
} // namespace


namespace snarl
{
/** Where a value sits from 0 to 1, as automation and the plugin API see it. */
float toNormal (const ParamSpec& p, float v)
{
    v = juce::jlimit (p.min, p.max, v);
    if (p.unit == ParamSpec::Unit::choice || p.unit == ParamSpec::Unit::count)
        return p.max > p.min ? (std::round (v) - p.min) / (p.max - p.min) : 0.0f;
    if (p.logarithmic && p.min > 0)
        return std::log (v / p.min) / std::log (p.max / p.min);
    if (p.unit == ParamSpec::Unit::seconds)
        return std::pow ((v - p.min) / (p.max - p.min), 0.3f);   // more room for the short times
    return (v - p.min) / (p.max - p.min);
}

float fromNormal (const ParamSpec& p, float x)
{
    x = juce::jlimit (0.0f, 1.0f, x);
    if (p.unit == ParamSpec::Unit::choice || p.unit == ParamSpec::Unit::count)
        return std::round (p.min + x * (p.max - p.min));
    if (p.logarithmic && p.min > 0)
        return p.min * std::pow (p.max / p.min, x);
    if (p.unit == ParamSpec::Unit::seconds)
        return p.min + (p.max - p.min) * std::pow (x, 1.0f / 0.3f);
    return p.min + x * (p.max - p.min);
}

/**
 * A control as the host sees it (automation, list_effect_parameters): its name, its text with the
 * unit, and the value in its own unit kept beside the normalised one so the sound reads it cheaply.
 */
class Param final : public juce::AudioPluginInstance::HostedParameter
{
public:
    explicit Param (int i) : index (i), spec (params()[(size_t) i]) { set (spec.def); }
    float native() const { return value.load (std::memory_order_relaxed); }
    void set (float v)
    {
        const float x = toNormal (spec, v);
        normal.store (x, std::memory_order_relaxed);
        value.store (fromNormal (spec, x), std::memory_order_relaxed);
    }
    float getValue() const override { return normal.load (std::memory_order_relaxed); }
    void setValue (float x) override
    {
        normal.store (juce::jlimit (0.0f, 1.0f, x), std::memory_order_relaxed);
        value.store (fromNormal (spec, x), std::memory_order_relaxed);
    }
    float getDefaultValue() const override { return toNormal (spec, spec.def); }
    juce::String getName (int maximumLength) const override { return juce::String (spec.name).substring (0, maximumLength); }
    juce::String getLabel() const override { return {}; }
    juce::String getText (float x, int) const override { return formatValue (spec, fromNormal (spec, x)); }
    float getValueForText (const juce::String& text) const override
    {
        float v = native();
        parseValue (spec, text, v);
        return toNormal (spec, v);
    }
    bool isDiscrete() const override { return spec.unit == ParamSpec::Unit::choice || spec.unit == ParamSpec::Unit::count; }
    int getNumSteps() const override { return isDiscrete() ? (int) (spec.max - spec.min) + 1 : juce::AudioProcessor::getDefaultNumParameterSteps(); }
    juce::StringArray getAllValueStrings() const override
    {
        juce::StringArray out;
        if (spec.unit == ParamSpec::Unit::choice)
            for (auto* c : spec.choices)
                out.add (c);
        return out;
    }
    juce::String getParameterID() const override { return spec.id; }

    const int index;
    const ParamSpec& spec;

private:
    std::atomic<float> normal { 0 }, value { 0 };
};
} // namespace snarl

Snarl::Snarl()
    : AudioPluginInstance (BusesProperties().withOutput ("Output", juce::AudioChannelSet::stereo(), true))
{
    for (int i = 0; i < snarl::P::count; ++i)
    {
        auto p = std::make_unique<snarl::Param> (i);
        param[(size_t) i] = p.get();
        addHostedParameter (std::move (p));
    }
    for (int i = 0; i < kMaxVoices; ++i)
        voices.push_back (std::make_unique<Voice>());
    held.reserve (128);   // the audio thread never allocates
}

Snarl::~Snarl() = default;

void Snarl::fillInPluginDescription (juce::PluginDescription& d) const
{
    d.name = "Snarl";
    d.descriptiveName = "Snarl, Four Hands' own synthesizer";
    d.pluginFormatName = "Four Hands";
    d.category = "Synth";
    d.manufacturerName = "Four Hands Studio";
    d.version = "1";
    d.fileOrIdentifier = kIdentifier;
    d.uniqueId = 0x536e726c; // "Snrl"
    d.isInstrument = true;
    d.numInputChannels = 0;
    d.numOutputChannels = 2;
}

float Snarl::getParam (int index) const
{
    return param[(size_t) index]->native();
}

bool Snarl::setParam (const juce::String& idOrName, float value)
{
    const auto& list = snarl::params();
    for (int i = 0; i < (int) list.size(); ++i)
        if (idOrName == list[(size_t) i].id || idOrName.equalsIgnoreCase (list[(size_t) i].name))
        {
            param[(size_t) i]->set (value);
            return true;
        }
    return false;
}

juce::String Snarl::setParamText (const juce::String& idOrName, const juce::String& text)
{
    const auto& list = snarl::params();
    for (int i = 0; i < (int) list.size(); ++i)
        if (idOrName == list[(size_t) i].id || idOrName.equalsIgnoreCase (list[(size_t) i].name))
        {
            float v = 0;
            if (! snarl::parseValue (list[(size_t) i], text, v))
                return {};
            setParam (list[(size_t) i].id, v);
            return snarl::formatValue (list[(size_t) i], getParam (i));
        }
    return {};
}

juce::String Snarl::soundJson() const
{
    // One control per line, in the order of the list, so a sound reads (and compares) as text.
    const auto& list = snarl::params();
    juce::String out = "{\n  \"instrument\": \"Snarl\",\n  \"version\": 1,\n  \"sound\": {\n";
    for (int i = 0; i < (int) list.size(); ++i)
    {
        const auto& p = list[(size_t) i];
        const float v = getParam (i);
        juce::String value;
        if (p.unit == snarl::ParamSpec::Unit::choice)
            value = juce::JSON::toString (juce::var (snarl::formatValue (p, v)));
        else if (p.unit == snarl::ParamSpec::Unit::count)
            value = juce::String ((int) std::lround (v));
        else
            value = juce::String (v, 4).trimCharactersAtEnd ("0").trimCharactersAtEnd (".");
        if (value.isEmpty() || value == "-")
            value = "0";
        out << "    " << juce::JSON::toString (juce::var (jsonKey (p))) << ": " << value << (i + 1 < (int) list.size() ? ",\n" : "\n");
    }
    out << "  }\n}\n";
    return out;
}

bool Snarl::loadSoundJson (const juce::String& json)
{
    const auto parsed = juce::JSON::parse (json);
    if (! parsed.isObject() || parsed["instrument"].toString() != "Snarl")
        return false;
    const auto sound = parsed["sound"];
    const auto& list = snarl::params();
    for (int i = 0; i < (int) list.size(); ++i)
    {
        const auto& p = list[(size_t) i];
        auto v = sound.getProperty (juce::Identifier (jsonKey (p)), juce::var());
        if (v.isVoid())
            v = sound.getProperty (juce::Identifier (p.id), juce::var());
        float value = p.def;
        if (v.isString())
            snarl::parseValue (p, v.toString(), value);
        else if (! v.isVoid())
            value = (float) (double) v;
        setParam (p.id, value);
    }
    return true;
}

void Snarl::getStateInformation (juce::MemoryBlock& data)
{
    const auto text = soundJson();
    data.replaceAll (text.toRawUTF8(), text.getNumBytesAsUTF8());
}

void Snarl::setStateInformation (const void* data, int size)
{
    loadSoundJson (juce::String::fromUTF8 (static_cast<const char*> (data), size));
}

int Snarl::activeVoices() const
{
    int n = 0;
    for (const auto& v : voices)
        n += v->active() ? 1 : 0;
    return n;
}

// -------------------------------------------------------------------------------------------------
// Playing

void Snarl::prepareToPlay (double sampleRate, int maximumBlockSize)
{
    rate = sampleRate;
    juce::ignoreUnused (maximumBlockSize);
    juce::uint32 s = 0x5eed1234;
    for (auto& v : voices)
    {
        // Free-running oscillators that do not start in step, and a drift of their own.
        s = s * 1664525u + 1013904223u;
        v->osc1.reset ((s >> 8) / 16777216.0);
        s = s * 1664525u + 1013904223u;
        v->osc2.reset ((s >> 8) / 16777216.0);
        v->noise.seed (s ^ 0xa5a5a5a5u);
        v->pitch1.prepare (rate, 0.35, s + 1);
        v->pitch2.prepare (rate, 0.45, s + 2);
        v->cutoff.prepare (rate, 0.25, s + 3);
        v->hp.reset();
        v->lp.reset();
        v->os.reset();
        v->e1 = {};
        v->e2 = {};
        v->note = -1;
        v->gate = false;
    }
    lfoNoise.seed (0x1234abcd);
    smoothedStarted = false;
    dcLeft = dcRight = 0;
}

Snarl::Voice* Snarl::freeVoice()
{
    const int limit = juce::jlimit (1, kMaxVoices, (int) std::lround (getParam (snarl::voices)));
    Voice* best = nullptr;
    // A silent voice first; then the one released longest ago; then the oldest.
    for (int i = 0; i < limit; ++i)
        if (! voices[(size_t) i]->active())
            return voices[(size_t) i].get();
    for (int i = 0; i < limit; ++i)
    {
        auto* v = voices[(size_t) i].get();
        if (! v->gate && (best == nullptr || v->started < best->started))
            best = v;
    }
    if (best != nullptr)
        return best;
    for (int i = 0; i < limit; ++i)
    {
        auto* v = voices[(size_t) i].get();
        if (best == nullptr || v->started < best->started)
            best = v;
    }
    return best;
}

void Snarl::startVoice (Voice& v, int note, float velocity, bool retrigger, double detune, float pan, float gain)
{
    const float driftAmount = getParam (snarl::drift) / 100.0f;
    const bool fresh = ! v.active();
    v.note = note;
    v.target = note;
    // A voice that was silent starts from the last key played and glides from there (if the glide
    // is on); one already sounding glides from where it is. Without glide it jumps (renderVoices).
    if (fresh)
        v.pitch = (getParam (snarl::glide) > 0.0005f && lastNote >= 0) ? lastNote : note;
    // Each note is born a little off (up to 8 cents with the drift full), as on a warm oscillator.
    seed = seed * 1664525u + 1013904223u;
    const double born = ((seed >> 8) / 8388608.0 - 1.0) * 0.08 * driftAmount;
    v.offset = detune + born;
    v.velocity = velocity;
    v.pan = pan;
    v.gain = gain;
    v.gate = true;
    v.started = ++age;
    if (retrigger || fresh)
    {
        v.e1.gateOn (getParam (snarl::e1Delay) * rate);
        v.e2.gateOn();
    }
}

void Snarl::monoTo (int note, bool retrigger)
{
    const bool unison = (int) getParam (snarl::voiceMode) == 2;
    const int count = unison ? (int) std::lround (getParam (snarl::unisonVoices)) : 1;
    const float detune = getParam (snarl::unisonDetune) / 100.0f;
    const float spread = getParam (snarl::unisonSpread) / 100.0f;
    const float gain = 1.0f / std::sqrt ((float) count);
    for (int i = 0; i < kMaxVoices; ++i)
    {
        auto& v = *voices[(size_t) i];
        if (i >= count)
        {
            if (v.gate)
            {
                v.gate = false;
                v.e1.gateOff();
                v.e2.gateOff (0);
            }
            continue;
        }
        const double where = count > 1 ? (double) i / (count - 1) - 0.5 : 0.0;
        startVoice (v, note, v.velocity, retrigger, detune * where, (float) (spread * 2 * where), gain);
    }
}

void Snarl::noteOn (int note, float velocity)
{
    const int mode = (int) getParam (snarl::voiceMode);
    sustained[(size_t) note] = false;
    if (mode == 1)
    {
        // Poly: the same key again takes its own voice back; otherwise a free one.
        Voice* v = nullptr;
        for (auto& candidate : voices)
            if (candidate->note == note && candidate->active())
                v = candidate.get();
        if (v == nullptr)
            v = freeVoice();
        startVoice (*v, note, velocity, true, 0, 0, 1);
        lastNote = note;
        return;
    }
    // Mono and unison: the last key down plays. With legato, a key pressed while another is held
    // glides there without starting the envelopes again.
    const bool legato = (int) getParam (snarl::legato) == 1;
    const bool anyHeld = ! held.empty();
    held.erase (std::remove (held.begin(), held.end(), note), held.end());
    held.push_back (note);
    for (auto& v : voices)
        v->velocity = velocity;
    monoTo (note, ! (legato && anyHeld));
    lastNote = note;
}

void Snarl::noteOff (int note)
{
    if (pedal)
    {
        sustained[(size_t) note] = true;
        return;
    }
    const int mode = (int) getParam (snarl::voiceMode);
    const float hold = getParam (snarl::e2Hold) * (float) rate;
    if (mode == 1)
    {
        for (auto& v : voices)
            if (v->note == note && v->gate)
            {
                v->gate = false;
                v->e1.gateOff();
                v->e2.gateOff (hold);
            }
        return;
    }
    const bool wasTop = ! held.empty() && held.back() == note;
    held.erase (std::remove (held.begin(), held.end(), note), held.end());
    if (! wasTop)
        return;
    if (! held.empty())
    {
        // Back to the key still held (last-note priority), legato or not as set.
        monoTo (held.back(), (int) getParam (snarl::legato) == 0);
        lastNote = held.back();
        return;
    }
    for (auto& v : voices)
        if (v->gate)
        {
            v->gate = false;
            v->e1.gateOff();
            v->e2.gateOff (hold);
        }
}

void Snarl::allOff (bool hard)
{
    held.clear();
    sustained.fill (false);
    pedal = false;
    for (auto& v : voices)
    {
        v->gate = false;
        v->e1.gateOff();
        v->e2.gateOff (0);
        if (hard)
        {
            v->e1 = {};
            v->e2 = {};
            v->note = -1;
        }
    }
}

void Snarl::handle (const juce::MidiMessage& m)
{
    if (m.isNoteOn())
        noteOn (m.getNoteNumber(), m.getFloatVelocity());
    else if (m.isNoteOff())
        noteOff (m.getNoteNumber());
    else if (m.isPitchWheel())
        bend = (float) (m.getPitchWheelValue() - 8192) / 8192.0f;
    else if (m.isSustainPedalOn())
        pedal = true;
    else if (m.isSustainPedalOff())
    {
        pedal = false;
        for (int n = 0; n < 128; ++n)
            if (sustained[(size_t) n])
            {
                sustained[(size_t) n] = false;
                noteOff (n);
            }
    }
    else if (m.isAllNotesOff())
        allOff (false);
    else if (m.isAllSoundOff())
        allOff (true);
}

void Snarl::advanceLfo (int n)
{
    using namespace snarl;
    const int wave = (int) getParam (P::lfoWave);
    const float shape = getParam (P::lfoShape) / 100.0f;
    const int sync = (int) getParam (P::lfoSync);
    double hz = getParam (P::lfoRate);
    if (sync > 0)
    {
        // Note values in quarter notes; the tempo from the song (Four Hands' transport).
        static const double quarters[] = { 0, 4, 2, 1, 0.5, 0.25, 0.125, 1.5, 0.75, 2.0 / 3.0, 1.0 / 3.0 };
        double bpm = 120;
        if (auto* head = getPlayHead())
            if (auto pos = head->getPosition())
                if (auto b = pos->getBpm())
                    bpm = *b;
        hz = bpm / 60.0 / quarters[sync];
    }
    const double dt = hz / rate;
    const double rise = juce::jlimit (0.001, 0.999, (shape + 1.0) / 2.0);
    const double width = juce::jlimit (0.05, 0.95, (shape + 1.0) / 2.0);
    for (int i = 0; i < n; ++i)
    {
        lfoPhase += dt;
        if (lfoPhase >= 1)
        {
            lfoPhase -= 1;
            lfoHeld = lfoNoise.white();
        }
        float v;
        if (wave == 0)
            v = (float) (lfoPhase < rise ? -1 + 2 * lfoPhase / rise : 1 - 2 * (lfoPhase - rise) / (1 - rise));
        else if (wave == 1)
            v = lfoPhase < width ? 1.0f : -1.0f;
        else
            v = lfoHeld;
        lfoValue[(size_t) i] = v;
    }
}

void Snarl::updateSmoothed (int n)
{
    using namespace snarl;
    Smoothed target;
    target.hpLog = std::log2 (getParam (P::hpCutoff));
    target.lpLog = std::log2 (getParam (P::lpCutoff));
    target.hpPeak = getParam (P::hpPeak) / 100.0f;
    target.lpPeak = getParam (P::lpPeak) / 100.0f;
    target.l1 = getParam (P::osc1Level) / 100.0f;
    target.l2 = getParam (P::osc2Level) / 100.0f;
    target.ln = getParam (P::noiseLevel) / 100.0f;
    target.drive = juce::Decibels::decibelsToGain (getParam (P::drive));
    target.width = getParam (P::osc1PulseWidth) / 100.0f;
    target.gain = juce::Decibels::decibelsToGain (getParam (P::level));
    before = now;
    if (! smoothedStarted)
    {
        now = before = target;
        smoothedStarted = true;
        return;
    }
    // About 15 ms to follow a turned knob: no zipper, and an automated sweep still moves.
    const float c = 1.0f - std::exp (-(float) n / (0.015f * (float) rate));
    auto follow = [c] (float& a, float b) { a += (b - a) * c; };
    follow (now.hpLog, target.hpLog);
    follow (now.lpLog, target.lpLog);
    follow (now.hpPeak, target.hpPeak);
    follow (now.lpPeak, target.lpPeak);
    follow (now.l1, target.l1);
    follow (now.l2, target.l2);
    follow (now.ln, target.ln);
    follow (now.drive, target.drive);
    follow (now.width, target.width);
    follow (now.gain, target.gain);
}

void Snarl::processBlock (juce::AudioBuffer<float>& buffer, juce::MidiBuffer& midi)
{
    buffer.clear();
    const int total = buffer.getNumSamples();
    float* left = buffer.getWritePointer (0);
    float* right = buffer.getNumChannels() > 1 ? buffer.getWritePointer (1) : nullptr;
    // Every voice is rendered in pieces of up to 32 samples, cut at each MIDI event, so notes land on
    // their sample and the knobs move smoothly between pieces.
    auto it = midi.cbegin();
    int pos = 0;
    while (pos < total)
    {
        while (it != midi.cend() && (*it).samplePosition <= pos)
        {
            handle ((*it).getMessage());
            ++it;
        }
        int next = total;
        if (it != midi.cend())
            next = juce::jmin (next, (*it).samplePosition);
        const int n = juce::jlimit (1, 32, next - pos);
        advanceLfo (n);
        updateSmoothed (n);
        renderVoices (left, right, pos, n);
        pos += n;
    }
    for (; it != midi.cend(); ++it)
        handle ((*it).getMessage());
    // A pulse that is not square, and a sync or ring, leave a little DC: a 5 Hz high-pass takes it out.
    const float dc = 1.0f - std::exp (-2.0f * juce::MathConstants<float>::pi * 5.0f / (float) rate);
    for (int i = 0; i < total; ++i)
    {
        dcLeft += (left[i] - dcLeft) * dc;
        left[i] -= dcLeft;
        if (right != nullptr)
        {
            dcRight += (right[i] - dcRight) * dc;
            right[i] -= dcRight;
        }
    }
}

void Snarl::renderVoices (float* left, float* right, int start, int n)
{
    using namespace snarl;
    const double osRate = rate * 2;
    const int wave1 = (int) getParam (P::osc1Wave);
    const int wave2 = (int) getParam (P::osc2Wave);
    const double range1 = ((int) getParam (P::osc1Range) - 2) * 12.0;   // 8' is the key's own octave
    const double range2 = ((int) getParam (P::osc2Range) - 1) * 12.0;
    const double pitch2 = getParam (P::osc2Pitch) + getParam (P::osc2Fine) / 100.0;
    const bool sync = (int) getParam (P::osc2Sync) == 1 && wave1 != 3;
    const bool pink = (int) getParam (P::noiseColor) == 1;
    const int routing = (int) getParam (P::filterRouting);
    const bool character = (int) getParam (P::filterMode) == 0;
    const float hpEnv = getParam (P::hpEnv), lpEnv = getParam (P::lpEnv);
    const float hpLfo = getParam (P::hpLfo), lpLfo = getParam (P::lpLfo);
    const float hpKey = getParam (P::hpKeyTrack) / 100.0f, lpKey = getParam (P::lpKeyTrack) / 100.0f;
    const float pitchEnv = getParam (P::pitchEnv);
    const float pitchLfo = getParam (P::pitchLfo) / 100.0f;
    const bool pitchBoth = (int) getParam (P::pitchModTarget) == 0;
    const float pwLfo = getParam (P::pwLfo) / 100.0f * 0.45f;
    const double e1A = attackCoefficient (getParam (P::e1Attack), rate), e1R = fallCoefficient (getParam (P::e1Release), rate);
    const double e2A = attackCoefficient (getParam (P::e2Attack), rate), e2D = fallCoefficient (getParam (P::e2Decay), rate);
    const double e2S = getParam (P::e2Sustain) / 100.0, e2R = fallCoefficient (getParam (P::e2Release), rate);
    const double glideTime = getParam (P::glide);
    const double glideC = glideTime > 0.0005 ? 1.0 - std::exp (-4.6 / (glideTime * rate)) : 1.0;
    const float driftAmount = getParam (P::drift) / 100.0f;
    const float velocityDepth = getParam (P::velocity) / 100.0f;
    const double bendSemis = bend * getParam (P::bendRange);
    // The peak: the loop gain self-oscillates from 2; in character mode the top (2.2) screams
    // steadily, in clean mode it stops just short (nothing would hold it).
    const float kTop = character ? 2.2f : 1.95f;
    auto retune = [character] (float k) { return character && k > 2.0f ? std::exp2 ((k - 2.0f) * (5.4f / 0.2f) / 1200.0f) : 1.0f; };

    const Osc::Shape shape1 = wave1 == 0 ? Osc::Shape::triangle : wave1 == 1 ? Osc::Shape::saw : Osc::Shape::pulse;
    const Osc::Shape shape2 = wave2 == 0 ? Osc::Shape::saw : Osc::Shape::pulse;
    const double width2 = wave2 == 2 ? 0.12 : 0.5;
    const float invN = 1.0f / (float) n;

    for (auto& vp : voices)
    {
        auto& v = *vp;
        if (! v.active())
            continue;
        const float panL = std::cos ((v.pan + 1) * 0.25f * juce::MathConstants<float>::pi) * juce::MathConstants<float>::sqrt2;
        const float panR = std::sin ((v.pan + 1) * 0.25f * juce::MathConstants<float>::pi) * juce::MathConstants<float>::sqrt2;
        const float velGain = 1.0f - velocityDepth * (1.0f - v.velocity);
        for (int i = 0; i < n; ++i)
        {
            const float t = (float) (i + 1) * invN;
            auto lerp = [t] (float a, float b) { return a + (b - a) * t; };
            const float lfo = lfoValue[(size_t) i];
            v.pitch += (v.target - v.pitch) * glideC;
            const double e1 = v.e1.next (e1A, e1R);
            const double e2 = v.e2.next (e2A, e2D, e2S, e2R);
            const double wander1 = v.pitch1.next() * 0.06 * driftAmount;   // up to 6 cents, slowly
            const double wander2 = v.pitch2.next() * 0.06 * driftAmount;
            const double mod = pitchEnv * e1 + pitchLfo * lfo;
            const double base = v.pitch + v.offset + bendSemis;
            const double semis1 = base + range1 + wander1 + (pitchBoth ? mod : 0.0);
            const double semis2 = base + range2 + pitch2 + wander2 + mod;
            const double dt1 = std::min (0.45, 440.0 * std::exp2 ((semis1 - 69) / 12.0) / rate);
            const double dt2 = std::min (0.45, 440.0 * std::exp2 ((semis2 - 69) / 12.0) / rate);

            // Oscillator 1, and where it wrapped (for the sync).
            double naive1 = 0;
            double wrapAt = -1;
            const double width1 = juce::jlimit (0.03, 0.97, (double) lerp (before.width, now.width) + pwLfo * lfo);
            if (wave1 == 3)
                naive1 = v.noise.white();
            else
            {
                wrapAt = v.osc1.advance (shape1, dt1, width1, 0, 1);
                naive1 = Osc::value (shape1, v.osc1.phase, width1);
            }
            // Oscillator 2, sent back to the start whenever 1 wraps if it is synced.
            if (sync && wrapAt >= 0)
            {
                v.osc2.advance (shape2, dt2, width2, 0, wrapAt);
                v.osc2.syncAt (shape2, width2, wrapAt);
                v.osc2.advance (shape2, dt2, width2, wrapAt, 1);
            }
            else
                v.osc2.advance (shape2, dt2, width2, 0, 1);
            const float o1 = wave1 == 3 ? (float) naive1 : v.osc1.line.push ((float) naive1);
            float o2 = v.osc2.line.push ((float) Osc::value (shape2, v.osc2.phase, width2));
            if (wave2 == 3)
                o2 *= o1;   // the ring: 1 times 2's square
            const float noise = pink ? v.noise.pink() * 2.5f : v.noise.white() * 0.7f;
            const float mixed = o1 * lerp (before.l1, now.l1) + o2 * lerp (before.l2, now.l2) + noise * lerp (before.ln, now.ln);

            // The filter's cutoffs, in octaves, with its envelope (E2), the LFO, the key and the drift.
            const float key = (float) (v.pitch - 60) / 12.0f;
            const float wf = (float) v.cutoff.next() * 0.12f * driftAmount;
            const float hpOct = lerp (before.hpLog, now.hpLog) + hpEnv * (float) e2 + hpLfo * lfo + hpKey * key + wf;
            const float lpOct = lerp (before.lpLog, now.lpLog) + lpEnv * (float) e2 + lpLfo * lfo + lpKey * key + wf;
            const float maxHz = (float) osRate * 0.42f;
            const float hpHz = juce::jlimit (8.0f, maxHz, std::exp2 (hpOct));
            const float lpHz = juce::jlimit (8.0f, maxHz, std::exp2 (lpOct));
            const float kH = juce::jmax (0.02f, lerp (before.hpPeak, now.hpPeak) * kTop);
            const float kL = juce::jmax (0.02f, lerp (before.lpPeak, now.lpPeak) * kTop);
            // Past the point where it sings, the saturated loop rings a little flat (5.4 cents at
            // the top, the same at every frequency: measured on 11/12/2026); the cutoff makes it up.
            const float gH = (float) std::tan (kPi * hpHz * retune (kH) / osRate);
            const float gL = (float) std::tan (kPi * lpHz * retune (kL) / osRate);
            const float driveGain = lerp (before.drive, now.drive);
            // A whisper of noise, as in any analogue circuit, so a filter at full peak starts to
            // sing on its own.
            const float floor = v.noise.white() * 1.0e-5f;

            float up[2];
            v.os.upsample (mixed, up[0], up[1]);
            for (auto& x : up)
            {
                // The mixer's drive into the filter: more harmonics, about the same loudness.
                x = 2.0f * fastTanh (0.5f * driveGain * x) / std::sqrt (driveGain) + floor;
                if (routing == 0)
                    x = v.lp.lowpass (v.hp.highpass (x, gH, kH, character), gL, kL, character);
                else if (routing == 1)
                    x = v.hp.highpass (v.lp.lowpass (x, gL, kL, character), gH, kH, character);
                else
                    x = v.hp.highpass (x, gH, kH, character) + v.lp.lowpass (x, gL, kL, character);
            }
            const float y = v.os.downsample (up[0], up[1]);
            const float out = y * (float) e2 * velGain * v.gain * lerp (before.gain, now.gain);
            left[start + i] += out * panL;
            if (right != nullptr)
                right[start + i] += out * panR;
        }
        if (! v.active())
            v.note = -1;
    }
}

} // namespace fh
