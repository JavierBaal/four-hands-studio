// Four Hands Engine: the transitions instrument, its sound (FX1, 24/12/2026; ESTUDIO_EFECTOS_FX.md, 5).
//
// Riser, downlifter, sweep, whoosh, impact, sub drop and splash: one note each, as long as the
// note. Built on Snarl's oscillators, noise and filter (SnarlDsp.h) and, like it, without JUCE, so
// the self test measures the sound as it is. The space is a feedback delay network of its own.
#pragma once

#include "SnarlDsp.h"

namespace fh::transitions
{
enum class Kind { riser, downlifter, sweep, whoosh, impact, subDrop, splash };
/** How a lift is cut in time: not at all, at a steady value, or twice as fast each time it nears its end. */
enum class Pulse { none, eighth, sixteenth, accelerating };

/** What a player chooses. `defaultsFor` gives each effect its own. */
struct Settings
{
    /** 0: only noise; 1: only notes (riser and downlifter). */
    double tone = 0.0;
    /** Where the filter starts and ends, in Hz (a sweep and a whoosh go there and come back). */
    double from = 300, to = 14000;
    /** The filter's peak, 0 to 1. */
    double peak = 0.35;
    /** -1 moves early, 1 waits until the end. */
    double shape = 0.3;
    /** How far the notes travel, in semitones. */
    double semitones = 12;
    Pulse pulse = Pulse::none;
    /** Side to side, 0 to 1. */
    double movement = 0.3;
    /** A whoosh crosses from left to right; with this, from right to left. */
    bool leftwards = false;
    double dirt = 0.2;
    /** How much room, 0 to 1, and how long it rings (seconds to -60 dB). */
    double space = 0.3, tail = 2.0;
    /** Dark to bright, 0 to 1 (impact and splash). */
    double brightness = 0.5;
};

Settings defaultsFor (Kind kind);

/** One note of it. */
struct Note
{
    Kind kind = Kind::riser;
    Settings settings;
    /** How long the note is, and a quarter note, in seconds. */
    double seconds = 4, beat = 0.5;
    /** The note of the song it is tuned to, in Hz, in the octave of middle C or under it. */
    double root = 164.81;
    /** Impact and splash the other way round: they grow, and end where the hit would be. */
    bool reversed = false;
    /** Where in the note it starts, in seconds: a playback that begins in the middle of a riser. */
    double from = 0;
    /** 0 to 1. */
    double velocity = 1;
    uint32_t seed = 1;
};

/** A room: eight delays that feed each other, with input diffusion and damping. */
class Room
{
public:
    void prepare (double rate, double seconds, double damping, double lowCut);
    void process (float inL, float inR, float& outL, float& outR);

private:
    struct Allpass
    {
        std::vector<float> buffer;
        int pos = 0;
        float process (float x, float g);
    };
    std::array<std::array<Allpass, 4>, 2> diffusers;
    std::array<std::vector<float>, 8> lines;
    std::array<int, 8> pos {};
    std::array<float, 8> gain {}, low {};
    std::array<double, 8> wobble {}, wobbleStep {};
    std::array<snarl::OnePole, 2> cut;
    float damp = 0.3f, cutG = 0.01f;
};

/** Plays one note, its tail included. The same note always sounds the same. */
class Voice
{
public:
    /** Takes all the memory it will need (not on the audio thread). */
    void prepare (double sampleRate);
    /** Starts a note. Takes no memory after `prepare` at the same rate. */
    void start (const Note& note, double sampleRate);
    /** The key is up before the note's end, or everything stops: it falls silent at once. */
    void release (bool tailToo);
    /** Its settings and its note move while it sounds (its tail and a plate's ways of ringing stay). */
    void shape (const Settings& settings, double root);
    bool finished() const { return done; }
    /** Its key matters to it: a lift ends when it is let go (and so does a hit backwards); a hit rings on. */
    bool held() const { return note.reversed || (note.kind != Kind::impact && note.kind != Kind::splash); }
    /** Writes the next `n` samples of both sides. */
    void process (float* left, float* right, int n);
    /** Seconds until it is silent, tail included. */
    double length() const;

private:
    struct Pair
    {
        float l = 0, r = 0;
    };
    /** A high-pass and a low-pass with a peak, at twice the rate, per side. */
    struct Filter
    {
        std::array<snarl::SallenKey, 2> high, low;
        std::array<snarl::Oversampler, 2> over;
        double lowG = 0, highG = 0;
        void set (double lowHz, double highHz, double rate);
        float process (int side, float x, float peak, float drive);
    };
    /** Seven saws a little apart, spread from side to side. */
    struct Saws
    {
        std::array<snarl::Osc, 14> osc;
        void reset (snarl::Noise& noise);
        Pair next (double hz, double rate, double detune);
    };
    /** A short delay that moves: the hollow whistle of something going past. */
    struct Flange
    {
        std::array<std::vector<float>, 2> buffer;
        int pos = 0;
        void prepare (double rate);
        Pair process (Pair x, double delay, float amount);
    };
    /** One of the ways a plate rings. */
    struct Mode
    {
        double re = 1, im = 0, cosine = 1, sine = 0;
        float level = 0, fall = 1, pan = 0;
    };

    Pair lift (double t);
    Pair hit (double t);
    Pair drop (double t);
    Pair metal (double t);
    Pair before (double t);
    double cutUp (double t) const;

    Note note;
    double rate = 48000;
    long long at = 0;
    snarl::Noise left, right, spare;
    Filter noiseFilter, toneFilter;
    Saws saws;
    Flange flange;
    std::vector<Mode> modes;
    Room room;
    double phase = 0, gate = 1;
    float dry = 1, dryFall = 1, all = 1, allFall = 1, opening = 1;
    /** When it was let go before its end, in seconds of the note; -1: it was not. */
    double letGo = -1;
    bool done = true;
    std::array<snarl::OnePole, 4> poles;
};

} // namespace fh::transitions
