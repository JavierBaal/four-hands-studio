// Four Hands Engine: the sampler, the instrument. See Sampler.h.
#include "Sampler.h"

namespace fh
{
using sampler::Mode;
using sampler::Settings;
using sampler::Sound;

Sampler::Sampler() : AudioPluginInstance (BusesProperties().withOutput ("Output", juce::AudioChannelSet::stereo(), true))
{
    using Range = juce::NormalisableRange<float>;
    const auto add = [&] (Control c, const char* id, const char* name, Range range, float usual, std::function<juce::String (float)> text) {
        const auto how = juce::AudioParameterFloatAttributes()
                             .withStringFromValueFunction ([text] (float v, int) { return text (v); })
                             .withValueFromStringFunction ([] (const juce::String& t) { return t.getFloatValue(); });
        auto made = std::make_unique<juce::AudioParameterFloat> (juce::ParameterID (id, 1), name, range, usual, how);
        controls[(size_t) c] = made.get();
        addHostedParameter (std::move (made));
    };
    // Even steps for the ear or the hand: the middle of the control is here.
    const auto around = [] (float low, float high, float middle) {
        Range r (low, high);
        r.setSkewForCentre (middle);
        return r;
    };
    const auto percent = [] (float v) { return juce::String (v, 1) + " %"; };
    const auto whole = [] (float v) { return juce::String (juce::roundToInt (v)); };
    // The order is what automation keeps (inst:#0…): new ones go at the end.
    add (tune, "tune", "Tune", Range (-24, 24), 0, [] (float v) { return (v > 0 ? "+" : "") + juce::String (v, 1) + " st"; });
    add (filter, "filter", "Filter", around (100, 20000, 1500), 20000, [] (float v) { return juce::String (juce::roundToInt (v)) + " Hz"; });
    add (position, "position", "Loop position", Range (0, 100), 35, percent);
    add (size, "size", "Loop size", around (30, 2000, 250), 250, [] (float v) { return juce::String (juce::roundToInt (v)) + " ms"; });
    add (volume, "volume", "Volume", Range (-36, 24), 0, [] (float v) { return (v > 0 ? "+" : "") + juce::String (v, 1) + " dB"; });
    add (attack, "attack", "Attack", around (2, 3000, 200), 2, [] (float v) { return juce::String (juce::roundToInt (v)) + " ms"; });
    add (release, "release", "Release", around (20, 5000, 500), 300, [] (float v) { return juce::String (juce::roundToInt (v)) + " ms"; });
    add (start, "start", "Start", Range (0, 100), 0, percent);
    add (end, "end", "End", Range (0, 100), 100, percent);
    add (slices, "slices", "Slices", Range (2, 16, 1), 8, whole);
    add (root, "root", "Root note", Range (0, 127, 1), 60, whole);
    add (mode, "mode", "Mode", Range (0, 2, 1), 0, [] (float v) { return juce::String (v < 0.5f ? "Keyboard" : v < 1.5f ? "Slices" : "Loop"); });
    add (reverse, "reverse", "Reverse", Range (0, 1, 1), 0, [] (float v) { return juce::String (v < 0.5f ? "Off" : "On"); });
}

void Sampler::fillInPluginDescription (juce::PluginDescription& d) const
{
    d.name = getName();
    d.manufacturerName = "Four Hands";
    d.fileOrIdentifier = kIdentifier;
    d.isInstrument = true;
}

std::shared_ptr<const Sound> Sampler::read (const juce::File& file, juce::String& error)
{
    juce::AudioFormatManager formats;
    formats.registerBasicFormats();
    std::unique_ptr<juce::AudioFormatReader> reader (formats.createReaderFor (file));
    if (reader == nullptr)
    {
        error = file.existsAsFile() ? "Four Hands cannot read this file as audio" : "The file is not there";
        return nullptr;
    }
    if (reader->sampleRate <= 0 || reader->lengthInSamples < 2)
    {
        error = "The file has no audio";
        return nullptr;
    }
    const int n = (int) juce::jmin ((double) reader->lengthInSamples, kMostSeconds * reader->sampleRate);
    juce::AudioBuffer<float> audio (2, n);
    if (! reader->read (&audio, 0, n, 0, true, true))
    {
        error = "Four Hands could not read the whole file";
        return nullptr;
    }
    if (reader->numChannels < 2)
        audio.copyFrom (1, 0, audio, 0, 0, n);
    std::vector<float> l (audio.getReadPointer (0), audio.getReadPointer (0) + n), r (audio.getReadPointer (1), audio.getReadPointer (1) + n);
    // A broken sample would stay in the filters for good.
    for (auto* side : { &l, &r })
        for (auto& v : *side)
            if (! std::isfinite (v))
                v = 0;
    return std::make_shared<const Sound> (std::move (l), std::move (r), reader->sampleRate);
}

void Sampler::setSound (std::shared_ptr<const Sound> made, const juce::File& file)
{
    path = file;
    {
        const juce::SpinLock::ScopedLockType sl (soundLock);
        std::swap (sound, made);
    }
    changed = true;
    if (made != nullptr)
        older.push_back (std::move (made));
    older.erase (std::remove_if (older.begin(), older.end(), [] (const auto& s) { return s.use_count() == 1; }), older.end());
}

bool Sampler::set (const juce::String& id, double to)
{
    for (auto* p : controls)
        if (p->paramID == id)
        {
            *p = (float) to;
            return true;
        }
    return false;
}

int Sampler::sounding() const
{
    int n = 0;
    for (const auto& p : voices)
        n += ! p.voice.finished() && ! p.voice.cutting();
    return n;
}

/** Its controls are where they are wanted at once: nothing is sounding that could jump. */
void Sampler::settle()
{
    nowTune = value (tune) + bend;
    nowFilter = std::log2 (value (filter));
    nowGain = juce::Decibels::decibelsToGain (value (volume)) * expression;
}

void Sampler::prepareToPlay (double newRate, int)
{
    rate = newRate;
    for (auto& p : voices)
        p = {};
    bend = 0;
    expression = 1;
    pedal = false;
    settle();
}

void Sampler::noteOn (int key, float velocity)
{
    std::shared_ptr<const Sound> now;
    {
        const juce::SpinLock::ScopedLockType sl (soundLock);
        now = sound;
    }
    if (now == nullptr)
        return;
    Settings s;
    s.mode = (Mode) juce::roundToInt (value (mode));
    s.start = value (start) / 100;
    s.end = value (end) / 100;
    s.root = juce::roundToInt (value (root));
    s.attack = value (attack) / 1000;
    s.reverse = value (reverse) > 0.5;
    s.slices = juce::roundToInt (value (slices));
    s.position = value (position) / 100;
    s.size = value (size) / 1000;
    const bool cut = s.mode == Mode::slices;
    if (cut && (key < kFirstSlice || key >= kFirstSlice + s.slices))
        return;

    bool silent = true;
    int heard = 0;
    Playing* oldest = nullptr;
    for (auto& p : voices)
    {
        if (p.voice.finished())
            continue;
        silent = false;
        // The same slice again starts it again, as a pad does.
        if (cut && p.key == key)
            p.voice.cut();
        if (p.voice.cutting())
            continue;
        ++heard;
        // The first to go: one already let go; among equals, the one that started longest ago.
        const auto before = [] (const Playing& a, const Playing& b) {
            return a.voice.released() != b.voice.released() ? a.voice.released() : (juce::int32) (a.order - b.order) < 0;
        };
        if (oldest == nullptr || before (p, *oldest))
            oldest = &p;
    }
    if (silent)
        settle();
    if (heard >= kVoices)
        oldest->voice.cut();
    Playing* free = nullptr;
    for (auto& p : voices)
        if (p.voice.finished())
        {
            free = &p;
            break;
        }
        else if (p.voice.cutting() && (free == nullptr || (juce::int32) (p.order - free->order) < 0))
            free = &p;
    free->key = key;
    free->down = true;
    free->pedalled = false;
    free->order = ++order;
    // 18 dB from the softest to the loudest, as the transitions; at the top, as loud as the file.
    free->voice.start (std::move (now), s, cut ? key - kFirstSlice : key, (float) std::pow (10.0, -18 * (1 - (double) velocity) / 20), rate);
}

void Sampler::letGo (Playing& p)
{
    p.pedalled = false;
    if (! p.voice.finished())
        p.voice.letGo (value (release) / 1000);
}

void Sampler::handle (const juce::MidiMessage& m)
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
        if (pedal)
            first->pedalled = true;
        else
            letGo (*first);
    }
    else if (m.isPitchWheel())
        bend = 2.0 * (m.getPitchWheelValue() - 8192) / 8192;
    else if (m.isController())
    {
        const int cc = m.getControllerNumber(), v = m.getControllerValue();
        if (cc == 11)
            expression = (v / 127.0) * (v / 127.0);
        else if (cc == 64)
        {
            pedal = v >= 64;
            if (! pedal)
                for (auto& p : voices)
                    if (p.pedalled)
                        letGo (p);
        }
        else if (cc == 121)
        {
            bend = 0;
            expression = 1;
        }
        else if (cc == 120 || cc == 123)
        {
            pedal = false;
            for (auto& p : voices)
            {
                p.down = p.pedalled = false;
                p.voice.cut();
            }
        }
    }
}

void Sampler::render (float* left, float* right, int count)
{
    constexpr int kStep = 16;
    if (changed.exchange (false))
        for (auto& p : voices)
            p.voice.cut();
    for (int done = 0; done < count;)
    {
        const int n = juce::jmin (kStep, count - done);
        // What can be moved while a note sounds goes in small steps, over some 20 ms.
        const double a = 1 - std::exp (-n / (0.01 * rate));
        nowTune += (value (tune) + bend - nowTune) * a;
        nowFilter += (std::log2 (value (filter)) - nowFilter) * a;
        const double before = nowGain;
        nowGain += (juce::Decibels::decibelsToGain (value (volume)) * expression - nowGain) * a;
        const auto tone = sampler::Tone::at (std::exp2 (nowFilter), rate);
        float l[kStep] {}, r[kStep] {};
        for (auto& p : voices)
            p.voice.add (l, r, n, nowTune, tone, value (position) / 100, value (size) / 1000);
        for (int i = 0; i < n; ++i)
        {
            const auto g = (float) (before + (nowGain - before) * (i + 1) / n);
            left[done + i] += l[i] * g;
            right[done + i] += r[i] * g;
        }
        done += n;
    }
}

void Sampler::processBlock (juce::AudioBuffer<float>& buffer, juce::MidiBuffer& midi)
{
    buffer.clear();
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

void Sampler::getStateInformation (juce::MemoryBlock& data)
{
    juce::XmlElement xml ("Sampler");
    xml.setAttribute ("file", path.getFullPathName());
    for (const auto* p : controls)
        xml.setAttribute (p->paramID, (double) p->get());
    copyXmlToBinary (xml, data);
}

void Sampler::setStateInformation (const void* data, int bytes)
{
    const auto xml = getXmlFromBinary (data, bytes);
    if (xml == nullptr || ! xml->hasTagName ("Sampler"))
        return;
    for (auto* p : controls)
        if (xml->hasAttribute (p->paramID))
            *p = (float) xml->getDoubleAttribute (p->paramID);
    const auto name = xml->getStringAttribute ("file");
    if (! juce::File::isAbsolutePath (name))
        return;
    juce::String error;
    if (auto made = read (juce::File (name), error))
        setSound (std::move (made), juce::File (name));
}
} // namespace fh
