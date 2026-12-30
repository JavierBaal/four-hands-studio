// Four Hands Engine: a sample heard before it goes into the song (Preview.h).
#include "Preview.h"

#include <rubberband/RubberBandStretcher.h>

#include <cmath>

namespace fh
{
namespace
{
/** Longer than this is a recording, not a sample: its first three minutes are heard. */
constexpr double kMostSeconds = 180.0;
/** How much has to be made ahead of where the song is before it is heard. */
constexpr double kLead = 0.06;
/** The join at the end of a loop, and the fades in and out. */
constexpr double kJoin = 0.008;
/** Off by less than this, a loop goes on as it was; by more, the song jumped. */
constexpr double kSlack = 0.002;

double modulo (double a, double b)
{
    const auto r = std::fmod (a, b);
    return r < 0 ? r + b : r;
}

/** The next beat, from `beat` on, that is a multiple of `grid` in its bar; a bar or more: the next bar. */
double nextOn (double grid, double beat, double bar, double barLength)
{
    if (grid >= barLength - 1.0e-9)
        return beat <= bar + 1.0e-9 ? bar : bar + barLength;
    return juce::jmin (bar + std::ceil ((beat - bar) / grid - 1.0e-9) * grid, bar + barLength);
}
} // namespace

struct Preview::Voice
{
    Request request;
    double rate = 48000;
    double songBpm = 0;                     // the tempo it was made at (0: its own speed)
    double beats = 0;                       // of the loop; 0: it keeps no bar
    juce::AudioBuffer<float> sound;         // `length` samples, filled from `origin` on, round the end
    int length = 0, origin = 0;
    std::atomic<int> made { 0 };            // samples of it there are, from `origin`
    // The audio thread's.
    bool started = false, ended = false, placed = false;
    double anchor = 0;                      // the beat of the song where the loop starts
    double gate = -1.0e18;                  // not before this beat of the song (`grid`)
    int at = 0;
    float level = 0;                        // the fade, 0 to 1
    bool has (int from, int count) const
    {
        const int done = made.load (std::memory_order_acquire);
        return done >= length || (int) modulo (from - origin, length) + count <= done;
    }
};

Preview::Preview() : juce::Thread ("Four Hands preview") {}

Preview::~Preview()
{
    stopThread (5000);
}

void Preview::prepare (double newRate)
{
    stop();
    rate.store (newRate);
}

void Preview::play (const Request& request)
{
    {
        const juce::ScopedLock sl (askLock);
        asked = request;
        askedAt = juce::Time::getMillisecondCounterHiRes();
        wanted.store (true);
        generation.fetch_add (1);
    }
    if (! isThreadRunning())
        // Below everything that plays: in a song that fills the computer a sample may come late,
        // but it never cuts the song.
        startThread (Priority::low);
    notify();
}

void Preview::stop()
{
    {
        const juce::ScopedLock sl (askLock);
        wanted.store (false);
        generation.fetch_add (1);
    }
    swapIn (nullptr);
    notify();
}

void Preview::swapIn (std::shared_ptr<Voice> voice)
{
    // What goes is freed here, never by the audio thread.
    std::shared_ptr<Voice> freed, last;
    const juce::SpinLock::ScopedLockType sl (voicesLock);
    freed = std::move (dropped);
    if (playing != nullptr && ! playing->started && ! playing->ended)
        // Still waiting for its bar: it never sounded, and the one before goes on.
        last = std::move (playing);
    else if (playing != nullptr)
    {
        last = std::move (leaving);
        leaving = std::move (playing);
    }
    playing = std::move (voice);
}

std::shared_ptr<const Preview::Source> Preview::read (const juce::File& file, double& seconds, juce::String& error)
{
    juce::AudioFormatManager formats;
    formats.registerBasicFormats();
    std::unique_ptr<juce::AudioFormatReader> reader (formats.createReaderFor (file));
    if (reader == nullptr || reader->sampleRate <= 0 || reader->lengthInSamples <= 0)
    {
        error = file.existsAsFile() ? "Four Hands cannot read this file as audio" : "The file is not there";
        return {};
    }
    seconds = (double) reader->lengthInSamples / reader->sampleRate;
    const int length = (int) juce::jmin ((double) reader->lengthInSamples, kMostSeconds * reader->sampleRate);
    auto in = std::make_shared<Source>();
    in->rate = reader->sampleRate;
    in->audio.setSize (2, length);
    reader->read (&in->audio, 0, length, 0, true, true);
    if (reader->numChannels < 2)
        in->audio.copyFrom (1, 0, in->audio, 0, 0, length);
    return in;
}

bool Preview::make (Voice& v, const Source& file, int mine, const std::function<void()>& first)
{
    using RB = RubberBand::RubberBandStretcher;
    const auto& source = file.audio;
    // The loop's length in the file: a file a little longer or shorter than its beats is cut or
    // completed with silence, so it does not drift off the bar.
    const double fileBeats = v.request.bpm > 0 ? v.request.bpm : v.songBpm;
    const int period = v.beats > 0 ? juce::jmax (1, (int) std::lround (v.beats * 60.0 / fileBeats * file.rate)) : source.getNumSamples();
    const double ratio = (double) v.length / period;
    const int have = source.getNumSamples();
    // A loop's sound before its start is its own end; a single hit has nothing before it.
    auto take = [&] (juce::int64 from, float* const* into, int n) {
        for (int i = 0; i < n; ++i)
        {
            auto p = from + i;
            if (v.request.loop)
                p = ((p % period) + period) % period;
            const bool there = p >= 0 && p < have && p < period;
            into[0][i] = there ? source.getSample (0, (int) p) : 0.0f;
            into[1][i] = there ? source.getSample (1, (int) p) : 0.0f;
        }
    };
    const int lead = juce::jmin (v.length, (int) (kLead * v.rate));
    bool told = false;
    auto heard = [&] (int total) {
        v.made.store (total, std::memory_order_release);
        if (! told && total >= lead)
        {
            told = true;
            first();
        }
    };

    // At its own speed and pitch: as it is, or at the sound card's rate, a piece at a time.
    const double rates = v.rate / file.rate;
    if (std::abs (ratio / rates - 1.0) < 1.0e-4 && std::abs (v.request.semitones) < 1.0e-3)
    {
        if (std::abs (rates - 1.0) < 1.0e-5)
        {
            float* into[2] { v.sound.getWritePointer (0), v.sound.getWritePointer (1) };
            take (0, into, v.length);
            v.origin = 0;
            heard (v.length);
            return true;
        }
        juce::WindowedSincInterpolator sinc[2];
        const auto late = (juce::int64) std::ceil (juce::WindowedSincInterpolator::getBaseLatency());
        juce::int64 from = (juce::int64) std::llround (v.origin / ratio);
        auto toSkip = (juce::int64) std::llround ((double) late * rates);
        constexpr int piece = 4096;
        const int most = (int) std::ceil (piece / rates) + 8;
        juce::AudioBuffer<float> in (2, most), some (2, piece);
        for (int out = 0; out < v.length;)
        {
            if (generation.load() != mine || threadShouldExit())
                return false;
            float* feed[2] { in.getWritePointer (0), in.getWritePointer (1) };
            take (from, feed, most);
            int eaten = 0;
            for (int c = 0; c < 2; ++c)
                eaten = sinc[c].process (1.0 / rates, in.getReadPointer (c), some.getWritePointer (c), piece);
            from += eaten;
            for (int i = 0; i < piece && out < v.length; ++i)
            {
                if (toSkip > 0)
                {
                    --toSkip;
                    continue;
                }
                const int at = (v.origin + out++) % v.length;
                v.sound.setSample (0, at, some.getSample (0, i));
                v.sound.setSample (1, at, some.getSample (1, i));
            }
            heard (out);
        }
        return true;
    }

    // Rubber Band changes the sample rate too: a pitch and a length more.
    RB stretcher ((size_t) std::llround (v.rate), 2,
                  RB::OptionProcessRealTime | (quicker.load() ? RB::OptionEngineFaster : RB::OptionEngineFiner) | RB::OptionChannelsTogether | RB::OptionThreadingNever | RB::OptionPitchHighConsistency,
                  ratio, std::pow (2.0, v.request.semitones / 12.0) / rates);
    constexpr int step = 512;
    stretcher.setMaxProcessSize ((size_t) step);
    // The join: what comes before the start is made too, and the end fades into it.
    const int join = v.request.loop ? juce::jmin (v.length / 4, (int) (kJoin * v.rate)) : 0;
    juce::AudioBuffer<float> before (2, juce::jmax (1, join));
    // It is fed from a little earlier, so that what it needs to get going is sound and not silence.
    const auto pad = (juce::int64) stretcher.getPreferredStartPad();
    auto from = (juce::int64) std::llround ((v.origin - join) / ratio) - pad;
    auto skip = (juce::int64) stretcher.getStartDelay();
    juce::int64 out = -join;               // the next sample made, counted from `origin`
    juce::AudioBuffer<float> in (2, step), some (2, 8192);
    while (out < v.length)
    {
        if (generation.load() != mine || threadShouldExit())
            return false;
        float* feed[2] { in.getWritePointer (0), in.getWritePointer (1) };
        take (from, feed, step);
        from += step;
        stretcher.process (in.getArrayOfReadPointers(), (size_t) step, false);
        int ready = 0;
        while ((ready = stretcher.available()) > 0 && out < v.length)
        {
            const int got = (int) stretcher.retrieve (some.getArrayOfWritePointers(), (size_t) juce::jmin (ready, some.getNumSamples()));
            for (int i = 0; i < got && out < v.length; ++i)
            {
                if (skip > 0)
                {
                    --skip;
                    continue;
                }
                for (int c = 0; c < 2; ++c)
                {
                    float x = some.getSample (c, i);
                    if (out < 0)
                        before.setSample (c, (int) (out + join), x);
                    else
                    {
                        if (const auto left = v.length - out; left <= join)
                        {
                            const float in01 = (float) (join - left) / (float) join;
                            x = x * (1.0f - in01) + before.getSample (c, (int) (join - left)) * in01;
                        }
                        v.sound.setSample (c, (int) ((v.origin + out) % v.length), x);
                    }
                }
                ++out;
            }
        }
        if (out > 0)
            heard ((int) out);
    }
    return true;
}

void Preview::run()
{
    std::shared_ptr<const Source> source;
    std::shared_ptr<Voice> now;
    int done = 0;
    double steady = 0;
    while (! threadShouldExit())
    {
        Request r;
        double began = 0;
        const int mine = [&] {
            const juce::ScopedLock sl (askLock);
            r = asked;
            began = askedAt;
            return generation.load();
        }();
        const double to = rate.load();
        const bool fresh = mine != done;
        if (! wanted.load())
        {
            done = mine;
            source = nullptr;
            now = nullptr;
            // The last one, once its fade is over.
            {
                std::shared_ptr<Voice> freed;
                const juce::SpinLock::ScopedLockType sl (voicesLock);
                freed = std::move (dropped);
            }
            wait (500);
            continue;
        }
        const double tempo = r.withSong && songPlaying.load() ? songBpm.load() : r.songBpm;
        if (! fresh)
        {
            // The song changed its tempo and stays there: the loop is made again, and the old one
            // goes on until then.
            const bool other = now != nullptr && now->songBpm > 0 && std::abs (tempo / now->songBpm - 1.0) > 0.0005;
            if (! other || std::abs (tempo - steady) > 0.0001)
            {
                steady = tempo;
                wait (100);
                continue;
            }
        }
        Said said;
        said.id = r.id;
        if (fresh)
        {
            source = read (r.file, said.seconds, said.error);
            if (generation.load() != mine)
                continue;
            if (source == nullptr)
            {
                done = mine;
                swapIn (nullptr);
                if (onReady)
                    onReady (said);
                wait (-1);
                continue;
            }
        }
        auto v = std::make_shared<Voice>();
        v->request = r;
        v->rate = to;
        // A hit that comes back every so many beats needs the song's tempo too, at its own speed.
        v->songBpm = r.bpm > 0 || (r.loop && r.beats > 0) ? tempo : 0;
        // Without beats a loop as long as its file still follows the song, but keeps no bar.
        v->beats = r.loop ? r.beats : 0;
        const double seconds = v->beats > 0 ? v->beats * 60.0 / tempo : source->audio.getNumSamples() / source->rate * (r.bpm > 0 ? r.bpm / tempo : 1.0);
        v->length = juce::jmax (1, (int) std::lround (juce::jmin (seconds, 2.0 * kMostSeconds) * to));
        v->sound.setSize (2, v->length);
        v->sound.clear();
        const double grid = r.withSong ? r.grid : 0;
        const bool same = now != nullptr && now->placed && now->beats > 0 && (! fresh || now->request.id == r.id);
        if (songPlaying.load() && grid > 0 && ! same)
            // From its start, at the next bar (or beat); the audio thread moves it on if it is late.
            v->anchor = v->gate = nextOn (grid, songBeat.load(), songBar.load(), songBarLength.load()), v->placed = v->beats > 0;
        else if (r.withSong && v->beats > 0 && songPlaying.load())
        {
            // In its place: the loop starts with the bar the song is in, and what is made first is
            // what the song needs now.
            const double beat = songBeat.load();
            v->placed = true;
            // The same sample heard in another way (a semitone, another tempo) goes on where it was.
            v->anchor = same ? now->anchor : songBar.load();
            if (v->anchor > beat)
                v->gate = v->anchor;
            else
                v->origin = juce::jlimit (0, v->length - 1, (int) (modulo (beat - v->anchor, v->beats) / v->beats * v->length));
        }
        const double start = juce::Time::getMillisecondCounterHiRes();
        const bool whole = make (*v, *source, mine, [&] {
            said.ms = juce::Time::getMillisecondCounterHiRes() - began;
            swapIn (v);
            if (fresh && onReady)
                onReady (said);
        });
        if (! whole)
            continue;
        now = v;
        done = mine;
        steady = tempo;
        if (fresh)
        {
            const double took = (juce::Time::getMillisecondCounterHiRes() - start) / 1000.0;
            said.speed = took > 0.002 ? v->length / to / took : 0;
            if (onWhole)
                onWhole (said);
        }
    }
}

void Preview::add (Voice& v, float* const* outputs, int numOutputs, int numSamples, const Song& song, bool goes)
{
    if (v.ended)
        return;
    const float fade = (float) (1.0 / (kJoin * v.rate));
    const bool follows = v.request.withSong && song.playing && v.beats > 0;
    int offset = 0;
    if (! v.started && v.gate > -1.0e17 && v.request.withSong && song.playing)
    {
        // Late for its place, or the song jumped back: the next one.
        const double grid = v.request.grid > 0 ? v.request.grid : song.barLength;
        if (v.gate < song.beat - 1.0e-6 || v.gate - song.beat > juce::jmax (grid, song.barLength) + 1.0e-6)
            v.anchor = v.gate = nextOn (grid, song.beat, song.bar, song.barLength);
        const auto wait = (juce::int64) std::llround ((v.gate - song.beat) * 60.0 / song.bpm * v.rate);
        if (wait >= numSamples)
        {
            if (goes)
                v.ended = true;
            return;
        }
        if (! v.has (0, juce::jmin (v.length, numSamples)))
        {
            v.anchor = v.gate = v.gate + grid;
            return;
        }
        offset = (int) wait;
        v.at = 0;
        v.level = 0;
        v.gate = -1.0e18;
        v.placed = follows;
    }
    else if (follows)
    {
        if (! v.placed)
        {
            // It was sounding alone and the song started.
            v.placed = true;
            v.anchor = song.bar;
        }
        const double here = modulo (song.beat - v.anchor, v.beats) / v.beats * v.length;
        double off = here - v.at;
        off -= std::round (off / v.length) * v.length;
        // A song that loops or jumps takes it along; so does its first block.
        if (! v.started || std::abs (off) > kSlack * v.rate)
        {
            const int there = (int) std::lround (here) % v.length;
            if (v.started && there != v.at)
                v.level = 0;               // from silence: 8 ms, and no click
            v.at = there;
        }
    }
    else if (v.placed)
        v.placed = false;                  // the song stopped: it goes on alone
    // Not made yet up to here: it comes in as soon as there is enough.
    if (! v.has (v.at, juce::jmin (v.length, numSamples)))
    {
        if (! v.started && goes)
            v.ended = true;                // it never came to be heard
        if (! v.started && ! follows)
            return;                        // alone, it waits for itself
        v.at = (v.at + numSamples - offset) % v.length;
        v.level = 0;
        return;
    }
    v.started = true;
    const float* left = v.sound.getReadPointer (0);
    const float* right = v.sound.getReadPointer (1);
    for (int i = offset; i < numSamples; ++i)
    {
        if (goes)
        {
            v.level -= fade;
            if (v.level <= 0)
            {
                v.ended = true;
                return;
            }
        }
        else if (v.level < 1.0f)
            // Its own start is not touched: a kick keeps its hit.
            v.level = v.at == 0 ? 1.0f : juce::jmin (1.0f, v.level + fade);
        const float g = v.level * gain;
        if (numOutputs == 1)
            outputs[0][i] += 0.5f * g * (left[v.at] + right[v.at]);
        else
        {
            if (outputs[0] != nullptr)
                outputs[0][i] += g * left[v.at];
            if (outputs[1] != nullptr)
                outputs[1][i] += g * right[v.at];
        }
        if (++v.at >= v.length)
        {
            v.at = 0;
            if (! v.request.loop)
            {
                v.ended = true;
                return;
            }
        }
    }
}

void Preview::render (float* const* outputs, int numOutputs, int numSamples, const Song& song)
{
    songBeat.store (song.beat);
    songBar.store (song.bar);
    songBarLength.store (song.barLength);
    songBpm.store (song.bpm);
    songPlaying.store (song.playing);
    if (numOutputs < 1 || outputs[0] == nullptr)
        return;
    const juce::SpinLock::ScopedLockType sl (voicesLock);
    gain += 0.2f * (wantedGain.load() - gain);
    if (leaving != nullptr)
    {
        // The one before goes on until the new one's bar comes.
        const bool until = playing != nullptr && ! playing->started && playing->request.withSong && song.playing
                           && playing->gate > song.beat + numSamples / rate.load() * song.bpm / 60.0;
        add (*leaving, outputs, numOutputs, numSamples, song, ! until);
        // Freed by its own thread; if that is full, this one waits its turn.
        if (leaving->ended && dropped == nullptr)
            dropped = std::move (leaving);
    }
    if (playing == nullptr)
    {
        heardAt.store (-1.0);
        return;
    }
    add (*playing, outputs, numOutputs, numSamples, song, false);
    heardAt.store (playing->ended || ! playing->started ? -1.0 : (double) playing->at / playing->length);
}
} // namespace fh
