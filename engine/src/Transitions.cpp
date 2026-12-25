// Four Hands Engine: the transitions instrument. See Transitions.h.
#include "Transitions.h"

namespace fh
{
using transitions::Kind;
using transitions::Pulse;
using transitions::Settings;

namespace
{
/** A key of the kit: its transition, and how long it lasts when only a hand says (in quarter notes). */
struct Key
{
    Kind kind;
    bool reversed;
    double beats;
};
/** In the order of the keys, from kFirstKey. */
constexpr Key kKit[Transitions::kKeys] = {
    { Kind::impact, false, 4 },
    { Kind::impact, true, 4 },
    { Kind::subDrop, false, 4 },
    { Kind::splash, true, 4 },
    { Kind::splash, false, 4 },
    { Kind::riser, false, 16 },
    { Kind::riser, false, 16 },
    { Kind::riser, false, 16 },
    { Kind::downlifter, false, 8 },
    { Kind::downlifter, false, 8 },
    { Kind::sweep, false, 8 },
    { Kind::whoosh, false, 2 },
    { Kind::whoosh, false, 2 },
};
/** As Fran approved them on 24/12/2026 (Documentos/Pruebas/PRUEBA_TRANSICIONES.md). */
Settings designOf (int index)
{
    auto s = transitions::defaultsFor (kKit[index].kind);
    if (index == 6) // the riser whose cuts speed up
    {
        s.tone = 0.35;
        s.pulse = Pulse::accelerating;
    }
    if (index == 7) // the riser with notes
    {
        s.tone = 0.6;
        s.shape = 0.4;
    }
    if (index == 9)
        s.tone = 0.35;
    s.leftwards = index == 12;
    return s;
}
/** From its design to an end of its range: 0 at -1, `design` at 0, `most` at 1. */
double towards (double design, double by, double most = 1) { return by < 0 ? design * (1 + by) : design + (most - design) * by; }
} // namespace

Transitions::Transitions() : AudioPluginInstance (BusesProperties().withOutput ("Output", juce::AudioChannelSet::stereo(), true))
{
    const auto percent = juce::AudioParameterFloatAttributes()
                             .withStringFromValueFunction ([] (float v, int) { return juce::String (juce::roundToInt (v)) + " %"; })
                             .withValueFromStringFunction ([] (const juce::String& t) { return t.getFloatValue(); });
    const auto semitones = juce::AudioParameterFloatAttributes()
                               .withStringFromValueFunction ([] (float v, int) { return (v > 0 ? "+" : "") + juce::String (v, 1) + " st"; })
                               .withValueFromStringFunction ([] (const juce::String& t) { return t.getFloatValue(); });
    // Half way, every transition is as it was designed.
    const auto add = [&] (const char* id, const char* name) {
        auto made = std::make_unique<juce::AudioParameterFloat> (juce::ParameterID (id, 1), name, juce::NormalisableRange<float> (0.0f, 100.0f), 50.0f, percent);
        auto* p = made.get();
        addHostedParameter (std::move (made));
        return p;
    };
    brightness = add ("brightness", "Brightness");
    dirt = add ("dirt", "Dirt");
    space = add ("space", "Space");
    movement = add ("movement", "Movement");
    auto made = std::make_unique<juce::AudioParameterFloat> (juce::ParameterID ("tune", 1), "Tune", juce::NormalisableRange<float> (-12.0f, 12.0f), 0.0f, semitones);
    tune = made.get();
    addHostedParameter (std::move (made));
}

void Transitions::fillInPluginDescription (juce::PluginDescription& d) const
{
    d.name = getName();
    d.manufacturerName = "Four Hands";
    d.fileOrIdentifier = kIdentifier;
    d.isInstrument = true;
}

std::vector<std::array<juce::uint8, 3>> Transitions::tell (Field field, juce::int64 value)
{
    std::vector<std::array<juce::uint8, 3>> out;
    for (int i = 0; i < 5; ++i)
        out.push_back ({ 0xb0, (juce::uint8) (102 + i), (juce::uint8) ((value >> (7 * (4 - i))) & 0x7f) });
    out.push_back ({ 0xb0, 109, (juce::uint8) field });
    return out;
}

int Transitions::sounding() const
{
    int n = 0;
    for (const auto& p : voices)
        n += ! p.voice.finished();
    return n;
}

void Transitions::prepareToPlay (double newRate, int)
{
    rate = newRate;
    // Everything a note needs is taken here, and every table made: never while playing.
    float l[8], r[8];
    for (auto& p : voices)
    {
        p.voice.prepare (rate);
        p.key = -1;
        p.down = false;
    }
    for (const auto& k : kKit)
    {
        transitions::Note n;
        n.kind = k.kind;
        n.settings = transitions::defaultsFor (k.kind);
        n.settings.tone = 0.5;
        n.velocity = 0;
        voices[0].voice.start (n, rate);
        voices[0].voice.process (l, r, 8);
    }
    voices[0].voice.prepare (rate);
    now = wanted();
    nextLength = nextFrom = number = 0;
}

Transitions::Moves Transitions::wanted() const
{
    const auto half = [] (const juce::AudioParameterFloat* p) { return (double) p->get() / 50.0 - 1; };
    return { half (brightness), half (dirt), half (space), half (movement), (double) tune->get() };
}

Settings Transitions::moved (Settings s, const Moves& m)
{
    const double open = std::pow (2.0, 1.3 * m.brightness);
    s.from = std::clamp (s.from * open, 20.0, 20000.0);
    s.to = std::clamp (s.to * open, 20.0, 20000.0);
    s.brightness = towards (s.brightness, m.brightness);
    s.dirt = towards (s.dirt, m.dirt);
    s.space = towards (s.space, m.space, std::min (1.0, s.space + 0.5));
    s.movement = towards (s.movement, m.movement);
    return s;
}

void Transitions::noteOn (int pitch, float velocity)
{
    const auto micros = std::exchange (nextLength, 0), into = std::exchange (nextFrom, 0);
    const int index = pitch - kFirstKey;
    if (index < 0 || index >= kKeys)
        return;
    const auto& k = kKit[index];
    // A hit that already happened is not heard again from its middle.
    if (into > 0 && ! k.reversed && (k.kind == Kind::impact || k.kind == Kind::splash))
        return;
    // A silent voice first; if none is, the one that started longest ago.
    auto* free = &voices[0];
    for (auto& p : voices)
        if (p.voice.finished())
        {
            free = &p;
            break;
        }
        else if ((juce::int32) (p.order - free->order) < 0)
            free = &p;
    auto& p = *free;
    p.settings = designOf (index);
    // The song's tonic between E3 and D#4: from there each transition takes its octave.
    p.root = 440 * std::pow (2.0, ((key + 8) % 12 + 52 - 69) / 12.0);
    p.key = pitch;
    p.down = true;
    p.order = ++order;
    transitions::Note n;
    n.kind = k.kind;
    n.reversed = k.reversed;
    n.settings = moved (p.settings, now);
    n.beat = beat;
    n.seconds = micros > 0 ? std::max (0.02, (double) micros * 1e-6) : k.beats * beat;
    n.from = (double) into * 1e-6;
    n.root = p.root * std::pow (2.0, now.tune / 12);
    n.velocity = velocity;
    // The same note sounds the same in every playback and in every export.
    n.seed = (uint32_t) pitch;
    if (n.from < n.seconds)
        p.voice.start (n, rate);
}

void Transitions::handle (const juce::MidiMessage& m)
{
    if (m.isNoteOn())
        noteOn (m.getNoteNumber(), m.getFloatVelocity());
    else if (m.isNoteOff())
    {
        Playing* first = nullptr;
        for (auto& p : voices)
            if (p.down && p.key == m.getNoteNumber() && (first == nullptr || (juce::int32) (p.order - first->order) < 0))
                first = &p;
        if (first == nullptr)
            return;
        first->down = false;
        if (first->voice.held() && ! first->voice.finished())
            first->voice.release (false);
    }
    else if (m.isController())
    {
        const int cc = m.getControllerNumber(), value = m.getControllerValue();
        if (cc >= 102 && cc <= 106)
        {
            const int shift = 7 * (106 - cc);
            number = (number & ~((juce::int64) 0x7f << shift)) | ((juce::int64) value << shift);
        }
        else if (cc == 109 && value == Field::length)
            nextLength = number;
        else if (cc == 109 && value == Field::from)
            nextFrom = number;
        else if (cc == 109 && value == Field::tonic)
            key = (int) (number % 12);
        else if (cc == 109 && value == Field::quarter && number > 0)
            beat = (double) number * 1e-6;
        else if (cc == 120 || cc == 123)
            for (auto& p : voices)
            {
                p.down = false;
                if (! p.voice.finished())
                    p.voice.release (true);
            }
    }
}

void Transitions::render (float* left, float* right, int count)
{
    constexpr int kStep = 32;
    float l[kStep], r[kStep];
    for (int done = 0; done < count;)
    {
        const int n = std::min (kStep, count - done);
        // Its controls move in small steps, over some 20 ms.
        const auto to = wanted();
        const double a = 1 - std::exp (-n / (0.02 * rate));
        now.brightness += (to.brightness - now.brightness) * a;
        now.dirt += (to.dirt - now.dirt) * a;
        now.space += (to.space - now.space) * a;
        now.movement += (to.movement - now.movement) * a;
        now.tune += (to.tune - now.tune) * a;
        const double bend = std::pow (2.0, now.tune / 12);
        for (auto& p : voices)
        {
            if (p.voice.finished())
                continue;
            p.voice.shape (moved (p.settings, now), p.root * bend);
            p.voice.process (l, r, n);
            for (int i = 0; i < n; ++i)
            {
                left[done + i] += l[i] * kLevel;
                right[done + i] += r[i] * kLevel;
            }
        }
        done += n;
    }
}

void Transitions::processBlock (juce::AudioBuffer<float>& buffer, juce::MidiBuffer& midi)
{
    buffer.clear();
    if (auto* head = getPlayHead())
        if (const auto where = head->getPosition())
            if (const auto bpm = where->getBpm(); bpm && *bpm > 0)
                beat = 60 / *bpm;
    auto* left = buffer.getWritePointer (0);
    auto* right = buffer.getWritePointer (buffer.getNumChannels() > 1 ? 1 : 0);
    int at = 0;
    for (const auto item : midi)
    {
        const int here = juce::jlimit (at, buffer.getNumSamples(), item.samplePosition);
        render (left + at, right + at, here - at);
        at = here;
        handle (item.getMessage());
    }
    render (left + at, right + at, buffer.getNumSamples() - at);
}

void Transitions::getStateInformation (juce::MemoryBlock& data)
{
    juce::XmlElement xml ("Transitions");
    for (const auto* p : { brightness, dirt, space, movement, tune })
        xml.setAttribute (p->paramID, (double) p->get());
    copyXmlToBinary (xml, data);
}

void Transitions::setStateInformation (const void* data, int size)
{
    if (const auto xml = getXmlFromBinary (data, size); xml != nullptr && xml->hasTagName ("Transitions"))
        for (auto* p : { brightness, dirt, space, movement, tune })
            if (xml->hasAttribute (p->paramID))
                *p = (float) xml->getDoubleAttribute (p->paramID);
}
} // namespace fh
