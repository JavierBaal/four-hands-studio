// Four Hands Engine: the player of an audio track's clips (ClipPlayer.h; docs/audio-engine.md, 16).
#include "ClipPlayer.h"

#include <algorithm>
#include <mutex>

namespace fh
{
namespace
{
enum : int
{
    kCcOffset = 102,   // 102..106: the offset in microseconds, seven bits each, most significant first
    kCcClipHi = 107,
    kCcClipLo = 108,
    kCcShape = 109,    // the number in 102..106 is this value of the shape (0 to 4, as in Shape)
    kCcReshape = 110,  // the shape is for this voice, already sounding
};

/** The highest file rate the player takes, as a multiple of the device's (a 384 kHz file at 48 kHz). */
constexpr double kMaxRatio = 8.0;

/** What the shape's volume is sent with, so it is never negative: from -100 dB up. */
constexpr int kGainZero = 10000;

void pushNumber (std::vector<std::array<juce::uint8, 3>>& out, juce::int64 value)
{
    for (int i = 0; i < 5; ++i)
        out.push_back ({ 0xB0, (juce::uint8) (kCcOffset + i), (juce::uint8) ((value >> (7 * (4 - i))) & 0x7f) });
}

/** From silence to all of it, fast at first and gently at the end (core's `fadeLevel` draws the same). */
float curve (double x)
{
    return (float) std::sin (juce::MathConstants<double>::halfPi * juce::jlimit (0.0, 1.0, x));
}

/** One reading thread for every player's streams: reading ahead is disk work, not audio work. */
std::shared_ptr<juce::TimeSliceThread> sharedReader()
{
    static std::mutex m;
    static std::weak_ptr<juce::TimeSliceThread> weak;
    const std::lock_guard<std::mutex> g (m);
    if (auto t = weak.lock())
        return t;
    auto t = std::shared_ptr<juce::TimeSliceThread> (new juce::TimeSliceThread ("Four Hands audio reading"), [] (juce::TimeSliceThread* p) {
        p->stopThread (2000);
        delete p;
    });
    t->startThread (juce::Thread::Priority::high);
    weak = t;
    return t;
}

juce::AudioFormatManager& formats()
{
    static juce::AudioFormatManager f;
    static std::once_flag once;
    std::call_once (once, [] { f.registerBasicFormats(); });
    return f;
}
} // namespace

void ClipPlayer::Latch::apply (int cc, int value)
{
    if (cc >= kCcOffset && cc < kCcOffset + 5)
    {
        const int shift = 7 * (4 - (cc - kCcOffset));
        micros = (micros & ~((juce::int64) 0x7f << shift)) | ((juce::int64) (value & 0x7f) << shift);
    }
    else if (cc == kCcClipHi)
        clip = (clip & 0x7f) | ((value & 0x7f) << 7);
    else if (cc == kCcClipLo)
        clip = (clip & ~0x7f) | (value & 0x7f);
    else if (cc == kCcShape)
    {
        switch (value)
        {
            case 0: shape.gain = (int) (micros - kGainZero); break;
            case 1: shape.fadeIn = micros; break;
            case 2: shape.fadeOut = micros; break;
            case 3: shape.length = micros; break;
            case 4: shape.at = micros; break;
            default: break;
        }
    }
}

ClipPlayer::ClipPlayer()
    : AudioPluginInstance (BusesProperties().withOutput ("Out", juce::AudioChannelSet::stereo(), true)),
      clips (std::make_shared<Clips>()),
      io (sharedReader())
{
    io->addTimeSliceClient (this);
}

ClipPlayer::~ClipPlayer()
{
    // Waits for a call in progress; then the streams leave the reading thread with their readers.
    io->removeTimeSliceClient (this);
    for (auto& p : primes)
        p.owner.reset();
    clips.reset();
}

void ClipPlayer::fillInPluginDescription (juce::PluginDescription& d) const
{
    d.name = getName();
    d.descriptiveName = "The clips of an audio track";
    d.pluginFormatName = "Four Hands";
    d.manufacturerName = "Four Hands Studio";
    d.isInstrument = true;
    d.numInputChannels = 0;
    d.numOutputChannels = 2;
}

juce::StringArray ClipPlayer::setClips (const juce::StringArray& paths)
{
    juce::StringArray failed;
    auto next = std::make_shared<Clips>();
    for (const auto& path : paths)
    {
        auto clip = std::make_unique<Clip>();
        clip->path = path;
        for (auto& s : clip->streams)
        {
            s = std::make_unique<Stream>();
            auto* r = formats().createReaderFor (juce::File (path));
            if (r == nullptr || r->sampleRate <= 0 || r->sampleRate > kMaxRatio * 48000.0)
            {
                delete r;
                continue;
            }
            clip->rate = r->sampleRate;
            clip->length = r->lengthInSamples;
            clip->channels = (int) r->numChannels;
            s->reader = std::make_unique<juce::BufferingAudioReader> (r, *io, (int) (kAheadSeconds * r->sampleRate));
            s->reader->setReadTimeout (0);
        }
        if (clip->streams[0]->reader == nullptr || clip->streams[1]->reader == nullptr)
        {
            failed.add (path);
            clip->streams[0]->reader.reset();
        }
        next->list.push_back (std::move (clip));
    }
    {
        // Between two blocks: the voices of the old clips end here, before anything reads them again.
        const juce::SpinLock::ScopedLockType sl (swap);
        std::swap (clips, next);
        for (auto& v : voices)
            v.on = false;
    }
    // `next` (the old clips) is released here, off the audio thread, or by the reading thread after
    // it has used the starts it was announced.
    return failed;
}

int ClipPlayer::numClips() const
{
    return (int) clips->list.size();
}

std::vector<std::array<juce::uint8, 3>> ClipPlayer::shapeMessages (const Shape& shape)
{
    std::vector<std::array<juce::uint8, 3>> out;
    if (shape.plain())
        return out;
    const juce::int64 values[] = { shape.gain + kGainZero, shape.fadeIn, shape.fadeOut, shape.length, shape.at };
    for (int field = 0; field < 5; ++field)
    {
        pushNumber (out, values[field]);
        out.push_back ({ 0xB0, (juce::uint8) kCcShape, (juce::uint8) field });
    }
    return out;
}

std::vector<std::array<juce::uint8, 3>> ClipPlayer::reshapeMessages (const Shape& shape, int voice)
{
    auto out = shapeMessages (shape);
    out.push_back ({ 0xB0, (juce::uint8) kCcReshape, (juce::uint8) (voice & 0x7f) });
    return out;
}

std::vector<std::array<juce::uint8, 3>> ClipPlayer::startMessages (int clip, double offsetSeconds, int voice)
{
    std::vector<std::array<juce::uint8, 3>> out;
    const auto micros = (juce::int64) std::llround (juce::jmax (0.0, offsetSeconds) * 1.0e6);
    pushNumber (out, micros);
    out.push_back ({ 0xB0, (juce::uint8) kCcClipHi, (juce::uint8) ((clip >> 7) & 0x7f) });
    out.push_back ({ 0xB0, (juce::uint8) kCcClipLo, (juce::uint8) (clip & 0x7f) });
    out.push_back ({ 0x90, (juce::uint8) (voice & 0x7f), 127 });
    return out;
}

std::array<juce::uint8, 3> ClipPlayer::stopMessage (int voice)
{
    return { 0x80, (juce::uint8) (voice & 0x7f), 0 };
}

void ClipPlayer::scheduled (const juce::MidiMessage& m)
{
    if (! forClips (m))
        return;
    // Decode as the audio thread will, and announce each start to the stream that will play it, so
    // its first seconds are read before it sounds.
    if (m.isController())
    {
        schedLatch.apply (m.getControllerNumber(), m.getControllerValue());
        return;
    }
    if (! m.isNoteOn())
        return;
    const juce::SpinLock::ScopedLockType sl (swap);   // no block runs now: it never waits
    if (schedLatch.clip >= (int) clips->list.size())
        return;
    auto* clip = clips->list[(size_t) schedLatch.clip].get();
    if (clip->streams[0]->reader == nullptr)
        return;
    // The stream the next start of this clip will use (two starts can overlap at a loop: the other).
    auto* stream = clip->streams[(size_t) clip->primed.load()].get();
    if (stream->busy.load())
        stream = clip->streams[(size_t) (1 - clip->primed.load())].get();
    const auto sample = (juce::int64) std::llround ((double) schedLatch.micros * clip->rate / 1.0e6);
    const auto scope = primeFifo.write (1);
    if (scope.blockSize1 > 0)
        primes[(size_t) scope.startIndex1] = { clips, clip, stream, sample };
}

int ClipPlayer::useTimeSlice()
{
    // The reading thread: a read of nothing at a position moves the stream's reading ahead there,
    // and the stream is called next (an idle one would wait 100 ms: BufferingAudioReader::useTimeSlice),
    // so the block where the start falls is read first, well inside the sequencer's 0.2 s.
    const auto scope = primeFifo.read (primeFifo.getNumReady());
    auto prime = [this] (Prime& p) {
        int* none[2] {};
        p.stream->reader->readSamples (none, 2, 0, p.sample, 0);
        // BufferingAudioReader is a TimeSliceClient privately; a C-style cast is the one way to its
        // base (a well-defined conversion), and the stream is that client on `io`.
        io->moveToFrontOfQueue ((juce::TimeSliceClient*) p.stream->reader.get());
        p.owner.reset();
    };
    for (int i = 0; i < scope.blockSize1; ++i)
        prime (primes[(size_t) (scope.startIndex1 + i)]);
    for (int i = 0; i < scope.blockSize2; ++i)
        prime (primes[(size_t) (scope.startIndex2 + i)]);
    return scope.blockSize1 + scope.blockSize2 > 0 ? 1 : 5;
}

void ClipPlayer::prepareToPlay (double r, int block)
{
    rate = r;
    fade = juce::jmax (1, (int) std::lround (kFadeSeconds * r));
    const int most = juce::jmax (block, 512);
    input.setSize (2, (int) std::ceil (most * kMaxRatio) + 16, false, false, true);
    output.setSize (2, most, false, false, true);
}

void ClipPlayer::setShape (Voice& v, const Shape& s) const
{
    v.shaped = ! s.plain();
    v.gain = juce::Decibels::decibelsToGain ((float) s.gain / 100.0f, -200.0f);
    v.shapeIn = (double) s.fadeIn * rate / 1.0e6;
    v.shapeOut = (double) s.fadeOut * rate / 1.0e6;
    v.length = (double) s.length * rate / 1.0e6;
    v.at = (juce::int64) std::llround ((double) s.at * rate / 1.0e6);
}

float ClipPlayer::Voice::levelAt (juce::int64 sample) const
{
    if (! shaped)
        return 1.0f;
    float g = gain;
    if (shapeIn > 0 && (double) sample < shapeIn)
        g *= curve ((double) sample / shapeIn);
    if (shapeOut > 0 && length - (double) sample < shapeOut)
        g *= curve ((length - (double) sample) / shapeOut);
    return g;
}

void ClipPlayer::startVoice (int index, int clipIndex, juce::int64 micros, const Shape& shape)
{
    if (clipIndex >= (int) clips->list.size())
        return;
    auto* clip = clips->list[(size_t) clipIndex].get();
    if (clip->streams[0]->reader == nullptr)
        return;
    auto& v = voices[(size_t) index];
    if (v.on)
    {
        // The voice is still sounding (a loop starting again, where its note-off came at the same
        // sample): its end goes on fading in a free voice, so the two overlap for the fade.
        if (v.fadeOutLeft < 0)
            v.fadeOutLeft = fade;
        auto free = std::find_if (voices.begin(), voices.end(), [] (const Voice& o) { return ! o.on; });
        if (free != voices.end())
            std::swap (v, *free);
        else
            v.stream->busy = false;
    }
    // The stream announced for this start; the other if a voice is still reading it.
    int s = clip->primed.load();
    if (clip->streams[(size_t) s]->busy.load())
        s = 1 - s;
    clip->primed = 1 - s;
    v.on = true;
    v.first = true;
    v.clip = clip;
    v.stream = clip->streams[(size_t) s].get();
    v.stream->busy = true;
    v.pos = (double) micros * clip->rate / 1.0e6;
    // A start that is not the file's own start fades in, so cutting into the audio does not click.
    v.fadeIn = micros > 0 ? fade : 0;
    v.fadeInLeft = v.fadeIn;
    v.fadeOutLeft = -1;
    setShape (v, shape);
    v.level = v.levelAt (v.at);
    v.changeLeft = 0;
    for (auto& r : v.resample)
    {
        if (r == nullptr)
            r = std::make_unique<juce::Interpolators::Lagrange>();   // once per voice, the first time
        r->reset();
    }
    ++starts;
}

void ClipPlayer::endAll()
{
    for (auto& v : voices)
        if (v.on && v.fadeOutLeft < 0)
            v.fadeOutLeft = fade;
}

void ClipPlayer::render (Voice& v, juce::AudioBuffer<float>& out, int from, int count)
{
    auto* clip = v.clip;
    auto* reader = v.stream->reader.get();
    reader->setReadTimeout (isNonRealtime() ? -1 : 0);   // export waits for the disk; playback never does
    const double ratio = clip->rate / rate;
    const bool same = std::abs (ratio - 1.0) < 1.0e-9;
    count = juce::jmin (count, output.getNumSamples());
    const auto at = (juce::int64) v.pos;
    const int need = same ? count : juce::jmin (input.getNumSamples(), (int) std::ceil (count * ratio) + 8);
    float* in[2] { input.getWritePointer (0), input.getWritePointer (1) };
    // The reader works in floats (BufferingAudioReader); a mono file is copied to the right.
    const bool whole = reader->readSamples (reinterpret_cast<int* const*> (in), juce::jmin (2, clip->channels), 0, at, need);
    if (clip->channels == 1)
        juce::FloatVectorOperations::copy (in[1], in[0], need);
    if (! whole && at < clip->length)
    {
        missing += juce::jmin ((juce::int64) need, clip->length - at);
        if (v.first)
            ++late;
    }
    v.first = false;
    const float* src[2] { in[0], in[1] };
    double advance = count;
    if (! same)
    {
        // The interpolators keep the fraction between blocks; `used` is how far the file moved.
        int used = 0;
        for (int c = 0; c < 2; ++c)
            used = v.resample[c]->process (ratio, in[c], output.getWritePointer (c), count);
        src[0] = output.getReadPointer (0);
        src[1] = output.getReadPointer (1);
        advance = used;
    }
    for (int i = 0; i < count; ++i)
    {
        float g = v.levelAt (v.at++);
        if (v.changeLeft > 0)
            g += (v.from - g) * (float) v.changeLeft-- / (float) fade;
        v.level = g;
        if (v.fadeInLeft > 0)
        {
            g *= (float) (v.fadeIn - v.fadeInLeft) / (float) v.fadeIn;
            --v.fadeInLeft;
        }
        if (v.fadeOutLeft >= 0)
        {
            if (v.fadeOutLeft == 0)
            {
                v.on = false;
                break;
            }
            g *= (float) v.fadeOutLeft-- / (float) fade;
        }
        out.addSample (0, from + i, src[0][i] * g);
        out.addSample (1, from + i, src[1][i] * g);
    }
    v.pos += advance;
    if (v.pos >= (double) clip->length)
        v.on = false;
    if (! v.on)
        v.stream->busy = false;
}

void ClipPlayer::processBlock (juce::AudioBuffer<float>& buffer, juce::MidiBuffer& midi)
{
    buffer.clear();
    if (buffer.getNumChannels() < 2)
        return;
    const juce::SpinLock::ScopedLockType sl (swap);
    int cursor = 0;
    auto renderTo = [&] (int end) {
        // A device block is never longer than `output` (prepareToPlay); a longer call goes in pieces.
        while (cursor < end)
        {
            const int n = juce::jmin (end - cursor, output.getNumSamples());
            for (auto& v : voices)
                if (v.on)
                    render (v, buffer, cursor, n);
            cursor += n;
        }
    };
    for (const auto meta : midi)
    {
        renderTo (juce::jlimit (0, buffer.getNumSamples(), meta.samplePosition));
        const auto m = meta.getMessage();
        if (! forClips (m))
            continue;
        if (m.isController())
        {
            const int cc = m.getControllerNumber();
            if (cc == 120 || cc == 123)
                endAll();
            else if (cc == kCcReshape)
            {
                // The new shape comes in over a fade, from where the voice is now (clicks).
                auto& v = voices[(size_t) m.getControllerValue()];
                const auto shape = audioLatch.takeShape();
                if (v.on)
                {
                    v.from = v.level;
                    v.changeLeft = fade;
                    setShape (v, shape);
                }
            }
            else
                audioLatch.apply (cc, m.getControllerValue());
        }
        else if (m.isNoteOn())
            startVoice (m.getNoteNumber(), audioLatch.clip, audioLatch.micros, audioLatch.takeShape());
        else if (m.isNoteOff())
        {
            auto& v = voices[(size_t) m.getNoteNumber()];
            if (v.on && v.fadeOutLeft < 0)
                v.fadeOutLeft = fade;
        }
    }
    renderTo (buffer.getNumSamples());
}

ClipPlayer::Stats ClipPlayer::takeStats()
{
    Stats s;
    s.missing = missing.exchange (0);
    s.starts = starts.exchange (0);
    s.late = late.exchange (0);
    return s;
}
} // namespace fh
