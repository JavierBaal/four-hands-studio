// Four Hands Engine: the sampler, its sound (SA1, 30/12/2026; docs/audio-engine.md, 23).
//
// One sound, played by the keys in three ways: as a tape that runs faster or slower (keyboard), cut
// in equal parts, one per key (slices), or with a moment of it going round while the key is down
// (loop). Without JUCE, like the other instruments' sound, so the self test measures it as it is.
#pragma once

#include <cstdint>
#include <memory>
#include <vector>

namespace fh::sampler
{
enum class Mode { keyboard, slices, loop };

/** The sound, ready to be read at any speed: itself, and copies at half the rate, a quarter… A copy
    is read when the sound goes up more than an octave, so what would fold back is already gone and a
    high note costs no more than a low one. Made off the audio thread and never changed. */
class Sound
{
public:
    static constexpr int kLevels = 7;
    Sound (std::vector<float> left, std::vector<float> right, double sampleRate);

    double rate() const { return sampleRate; }
    /** In samples. */
    int length() const { return (int) levels[0].l.size(); }
    double seconds() const { return length() / sampleRate; }
    /** Both sides at a place (in samples of the sound, fractions too), for a reading that advances `speed` samples each time. */
    void read (double at, double speed, float& left, float& right) const;
    /** The sample itself, both sides together; silence outside. */
    float mono (int i) const { return i < 0 || i >= length() ? 0.0f : 0.5f * (levels[0].l[(size_t) i] + levels[0].r[(size_t) i]); }

private:
    struct Level { std::vector<float> l, r; };
    std::vector<Level> levels;
    double sampleRate;
};

/** What the user chooses. Places are fractions of the sound, as it is in its file (also backwards). */
struct Settings
{
    Mode mode = Mode::keyboard;
    double start = 0, end = 1;
    /** Semitones. */
    double tune = 0;
    /** The key that plays the sound as it is. */
    int root = 60;
    /** Hz; from 20 kHz it does nothing at all. */
    double filter = 20000;
    /** Seconds; the release, until it is silent. */
    double attack = 0.002, release = 0.3;
    bool reverse = false;
    int slices = 8;
    /** Loop: where its window starts and how long it is, in seconds of the sound. */
    double position = 0.35, size = 0.25;
};

/** A filter for each step of the voices: worked out once for all of them. */
struct Tone
{
    float g = 0, wet = 0;
    static Tone at (double hz, double rate);
};

/** One note. Takes no memory while it plays. */
class Voice
{
public:
    /** `key`: a note, or in slices its slice, from 0. */
    void start (std::shared_ptr<const Sound> sound, const Settings& settings, int key, float gain, double sampleRate);
    /** The key is up: it fades in `seconds`. */
    void letGo (double seconds);
    /** Its place is wanted: silent in 5 ms. */
    void cut();
    bool finished() const { return done; }
    bool cutting() const { return cutStep > 0; }
    bool released() const { return fall > 0; }
    /** Adds the next `n` samples (a short step: what moves, moves between steps). `semitones`: tune and bend. */
    void add (float* left, float* right, int n, double semitones, const Tone& tone, double position, double size);

private:
    void finish();
    double place (double position) const;
    void takeWindow (double position, double size);
    void jump (double to, double over, double search);

    std::shared_ptr<const Sound> sound;
    Mode mode = Mode::keyboard;
    bool backwards = false, done = true;
    double rate = 48000, keySemitones = 0;
    /** Where it reads, in samples counted the way it is heard (backwards, from the end of the file). */
    double at = 0, from = 0, to = 0, fadeOut = 1;
    /** Loop: the window in use, and the reading that is leaving while the next one comes in. */
    double window = 0, length = 1, leaving = 0, crossed = 1, crossing = 1, alike = 0, sinceJump = 0;
    float gain = 1;
    double rise = 1, riseStep = 1, hold = 1, fall = 0, cutLeft = 1, cutStep = 0;
    /** The filter's memory, per side. */
    float s1[2] {}, s2[2] {};
};
} // namespace fh::sampler
