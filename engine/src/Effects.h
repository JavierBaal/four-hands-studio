// Four Hands Engine: insert effects (F2.2 part C, 03/11/2026).
//
// A chain per strip (after its sound, before its fader) and one on the master (before its fader).
// Each link is one of Four Hands' own effects (EQ, compressor, limiter: their parameters live in the
// song, Four Hands sends them) or a hosted plugin (VST3). The engine only makes the sound.
#pragma once

#include <juce_audio_processors/juce_audio_processors.h>
#include <juce_dsp/juce_dsp.h>

#include "Curve.h"

#include <array>
#include <atomic>
#include <memory>
#include <vector>

namespace fh
{
/** Parameters by name, set from any thread; `dirty` says the audio thread must read them again. */
template <size_t N>
struct Params
{
    std::array<const char*, N> names;
    std::array<std::atomic<double>, N> values;
    std::atomic<bool> dirty { true };

    Params (std::array<const char*, N> n, std::array<double, N> defaults) : names (n)
    {
        for (size_t i = 0; i < N; ++i)
            values[i].store (defaults[i]);
    }
    bool set (const juce::String& id, double v)
    {
        for (size_t i = 0; i < N; ++i)
            if (id == names[i])
            {
                values[i].store (v);
                dirty.store (true);
                return true;
            }
        return false;
    }
    double operator[] (size_t i) const { return values[i].load(); }
};

/** A note that starts, where the engine's clock says it does. */
struct Onset { juce::int64 at = 0; int pitch = 0; };
/** The last notes of a strip, oldest first; the ones just ahead too (Engine::fillKeys). */
struct Onsets
{
    static constexpr int kSize = 256;
    std::array<Onset, kSize> ring {};
    juce::int64 count = 0;
    void add (Onset o) { ring[(size_t) (count++ % kSize)] = o; }
};

/**
 * FX3: where the song is for what an effect is about to process: its first sample, already less the
 * latency of everything before it in the chain, so a curve falls on the sound and not on the clock.
 */
struct SongClock
{
    bool playing = false;
    /** Quarter notes from the start of the song, how many per sample, and per bar. */
    double ppq = 0, step = 0, bar = 4;
    /** The same place in the engine's clock, for the notes. */
    juce::int64 sample = 0;
    /** The notes of the track it listens to; null: it follows the song. */
    const Onsets* onsets = nullptr;
    /** Only this pitch (-1: any). */
    int pitch = -1;
};

/** What the «Curves» effect moves, in the order the sound goes through it (CURVE_MODULES, packages/core/src/curves.ts). */
enum CurveModule { mTime, mBits, mDistortion, mFilter, mNoise, mVolume, mWidth, mPan, kCurveModuleCount };
constexpr size_t kCurveModules = kCurveModuleCount;
/** The curves of a «Curves», one per module. */
struct CurveSet
{
    std::array<Curve, kCurveModules> curves;
    /** Room for the time curve to listen back, made off the audio thread; empty if it has none. */
    std::array<std::vector<float>, 2> tape;
};

/**
 * FX4: a moment of what goes through «Curves», for the picture behind the curve in its window: how
 * loud it came in and how loud it left, each side and what is only at the sides (for the pan and the
 * width), and where each curve was (-1: not running).
 */
struct CurveSlice
{
    static constexpr int kSamples = 64;
    float in = 0, out = 0, left = 0, right = 0, sides = 0;
    std::array<float, kCurveModules> at { -1, -1, -1, -1, -1, -1, -1, -1 };
};

/** One of Four Hands' own effects. Parameters are set from the message thread (atomics). */
class OwnEffect
{
public:
    virtual ~OwnEffect() = default;
    virtual void prepare (double rate, int block) = 0;
    /**
     * In place, stereo. Bypassed, the sound goes through untouched but still delayed by its
     * latency, so turning it off does not shift the track against the others.
     */
    virtual void process (float* left, float* right, int n, bool bypass) = 0;
    /** False if it has no such parameter. */
    virtual bool setParam (const juce::String& id, double value) = 0;
    virtual int latency() const { return 0; }
    /** How much it is reducing now, in dB (compressor and limiter), for the meters later. */
    virtual float reduction() const { return 0.0f; }
    /** The multiband's reduction in one band (0-based), in dB; 0 for the others. */
    virtual float bandReduction (int /*band*/) const { return 0.0f; }
    /**
     * DI3 (ESTUDIO_DINAMICAS.md, 4.2): the key its detector listens to in the next `process`, one
     * level (0–1) per sample (the notes of another track); null: its own input. Audio thread.
     */
    virtual void setKey (const float* /*key*/) {}
    /** A dynamic EQ band's gain now ("lowMid"…), in dB, signed (ESTUDIO_DINAMICAS.md, 4.1). */
    virtual float dynamicGain (const juce::String& /*band*/) const { return 0.0f; }
    /**
     * The multiband's reduction per band since the last call, while there was sound: mean and most,
     * in dB (for analyze_mix, MA5). Empty for the others. Message thread; it starts counting again.
     */
    virtual std::vector<std::pair<float, float>> takeBandStats() { return {}; }
    /** The song's tempo now (the delay's note values follow it). Audio thread, before process. */
    virtual void setTempo (double /*bpm*/) {}
    /** FX3: where the song is at the first sample of the next `process`. Audio thread. */
    virtual void setClock (const SongClock& /*clock*/) {}
    /** FX3: the curves as the song has them, ready to swap (message thread); null if it has none. */
    virtual std::unique_ptr<CurveSet> makeCurveSet (const std::array<std::vector<CurvePoint>, kCurveModules>& /*points*/) const { return nullptr; }
    /** FX3: puts them in under the engine's lock; `set` leaves with the old ones. */
    virtual void swapCurveSet (CurveSet& /*set*/) {}
    /** FX4: what went through it since the last call, oldest first. It is kept only while someone asks. Message thread. */
    virtual std::vector<CurveSlice> takeCurveSlices() { return {}; }
};

/** "eq", "compressor", "limiter", "reverb", "delay", "multiband", "width", "saturation" or "curves"; null for anything else. */
std::unique_ptr<OwnEffect> makeOwnEffect (const juce::String& kind);

/** What makes the key of a strip whose notes an effect listens to (the consejo, 10/12/2026). */
constexpr int kKeyVelocity = 1, kKeyExpression = 2, kKeyModulation = 4;

/**
 * Where the song is, for the hosted plugins (04/11/2026: Ozone's assistant listens only while
 * the host plays; synced delays and arpeggiators follow the tempo). Four Hands sends points with the
 * notes; between them the engine moves on at their tempo. Read by plugins on the audio thread.
 */
class Transport final : public juce::AudioPlayHead
{
public:
    juce::Optional<PositionInfo> getPosition() const override { return info; }
    PositionInfo info;
};

/** A link of a chain: an own effect or a plugin, with its id in the song and whether it is off. */
struct Insert
{
    /** What a plugin effect is told of the song: the place of the sound that reaches it, not of the notes (docs/audio-engine.md, 14). */
    Transport place;
    juce::String id;
    juce::String kind;
    std::unique_ptr<OwnEffect> own;
    std::unique_ptr<juce::AudioPluginInstance> plugin;
    juce::String pluginId;
    std::atomic<bool> bypass { false };
    /** DI3 (ESTUDIO_DINAMICAS.md, 4.2): the strip whose notes its detector listens to; -1: its own input. */
    std::atomic<int> keyStrip { -1 };
    /** What of those notes makes the key: kKeyVelocity, kKeyExpression (CC11), kKeyModulation (CC1). */
    std::atomic<int> keyFlags { 3 };
    /** FX3: only the notes of this pitch start its curves (-1: any). */
    std::atomic<int> keyNote { -1 };
    std::unique_ptr<juce::DocumentWindow> window;

    int latency() const;
};

/** A strip's chain, swapped whole under the engine's lock when it changes. */
struct Chain
{
    std::vector<std::shared_ptr<Insert>> inserts;
    /** Sum of its links' latencies, in samples. */
    int latency = 0;
};

/**
 * A short delay for a strip that has less latency than the slowest one, so every track arrives at
 * the master together (plugin delay compensation). Up to three channels: left, right and the
 * built-in sounds' own reverb send.
 */
class DelayLine
{
public:
    void setSize (int samples);
    int size() const { return length; }
    void process (float* const* channels, int numChannels, int n, int delay);

private:
    std::array<std::vector<float>, 3> buffers;
    int length = 0;
    int write = 0;
};

} // namespace fh
