// Four Hands Engine: a sample heard before it goes into the song (ESTUDIO_NAVEGADOR_SAMPLES.md, S0;
// docs/audio-engine.md, 22). At the song's tempo and in its key, in a loop, in its place in the bar
// while the song plays, or alone while it is stopped.
//
// Browsing cannot wait for a whole copy to be stretched (1.6 s for a loop of 8 s, and the best
// engine studies the file first). So it is stretched into memory as fast as the computer can, from
// the point where the song is, and heard as soon as there is a little ahead; once the loop is whole
// it costs nothing more than playing it. The copy that goes into the song is made apart, as ever.
#pragma once
#include <juce_audio_formats/juce_audio_formats.h>

#include <atomic>
#include <functional>
#include <memory>

namespace fh
{
class Preview final : private juce::Thread
{
public:
    struct Request
    {
        juce::String id;
        juce::File file;
        /** The file's own tempo (already halved or doubled if the user says so); 0: at its own speed. */
        double bpm = 0;
        /** Its length in beats, for a loop that keeps the bar; 0: as long as the file is. */
        double beats = 0;
        double semitones = 0;
        bool loop = false;
        /** In its place while the song plays; without it, from its start whatever the song does. */
        bool withSong = true;
        /** While the song plays it comes in from its start at the next multiple of this many beats (a bar's: the next
            bar), and the one before goes on until then. 0: at once, in its place in this bar. */
        double grid = 0;
        /** The song's tempo where it is stopped (playing, the engine knows it). */
        double songBpm = 120;
    };
    /** What happened with a request. */
    struct Said
    {
        juce::String id, error;
        double seconds = 0;     // the file's length
        double ms = 0;          // from the request until it can be heard
        double speed = 0;       // seconds of sound made per second (onWhole; 0: nothing to stretch)
    };
    /** Where the song is, for the block about to sound. */
    struct Song
    {
        bool playing = false;
        double beat = 0;        // quarter notes, at the block's first sample as it leaves the master
        double bar = 0;         // where that sample's bar starts
        double barLength = 4;
        double bpm = 120;
    };

    Preview();
    ~Preview() override;

    /** The sound card's rate: whatever was playing stops. */
    void prepare (double rate);
    /** Any thread: hears this one instead of the one before, which goes on until this one is ready. */
    void play (const Request& request);
    void stop();
    /** Stops its thread: whoever it talks to is going away. */
    void close() { stop(); stopThread (5000); }
    void setGain (float to) { wantedGain.store (juce::jlimit (0.0f, 8.0f, to)); }
    /** Where it is, 0 to 1 of the file or loop; -1 when nothing sounds. */
    double position() const { return heardAt.load(); }

    /** The audio thread: adds what sounds of it to the block. */
    void render (float* const* outputs, int numOutputs, int numSamples, const Song& song);

    /** From its own thread: it can be heard now, or why it cannot; and later, all of it is made. */
    std::function<void (const Said&)> onReady, onWhole;
    /** Rubber Band's quicker engine instead of the finer one (tests compare them). */
    std::atomic<bool> quicker { false };

private:
    struct Voice;
    void run() override;
    /** A file as it is, in stereo. */
    struct Source { juce::AudioBuffer<float> audio; double rate = 0; };
    std::shared_ptr<const Source> read (const juce::File& file, double& seconds, juce::String& error);
    /** Makes a voice's sound; false if another request came meanwhile. `first` is told once, when it can be heard. */
    bool make (Voice& voice, const Source& file, int generation, const std::function<void()>& first);
    void swapIn (std::shared_ptr<Voice> voice);
    void add (Voice& voice, float* const* outputs, int numOutputs, int numSamples, const Song& song, bool leaving);

    juce::SpinLock voicesLock;              // held only to swap pointers and by the audio thread
    std::shared_ptr<Voice> playing, leaving, dropped;

    juce::CriticalSection askLock;
    Request asked;
    std::atomic<int> generation { 0 };
    std::atomic<bool> wanted { false };
    double askedAt = 0;

    std::atomic<double> rate { 48000 };
    std::atomic<float> wantedGain { 1.0f };
    float gain = 1.0f;
    std::atomic<double> heardAt { -1.0 };
    /** The song as the last block saw it. */
    std::atomic<bool> songPlaying { false };
    std::atomic<double> songBeat { 0 }, songBar { 0 }, songBarLength { 4 }, songBpm { 120 };
};
} // namespace fh
