// Four Hands Engine: the native audio engine (phase 2, test S2; docs/audio-engine.md, 3).
//
// It hosts one plugin per slot (a slot is a track's sound), plays the MIDI that Four Hands sends
// with a small delay so it lands on time, sums the slots and sends them to the audio device.
// Four Hands keeps the song; the engine only makes sound.
#pragma once

#include "AudioWorkers.h"
#include "KeptPlugins.h"
#include "PluginWindow.h"
#include <map>

#include "Analyzer.h"
#include "Preview.h"
#include "Reference.h"
#include "Effects.h"
#include "GsEffects.h"
#include "SoundFontSynth.h"

#include <juce_audio_utils/juce_audio_utils.h>

#include <array>
#include <atomic>
#include <functional>
#include <memory>
#include <vector>

namespace fh
{
class ClipPlayer;
class Sampler;
/**
 * A2 (F2.2, 03/11/2026): one strip per track, numbered by Four Hands, not by MIDI channel, so
 * a song is not held to 16 tracks. A track that sounds through a plugin has it in the slot of its
 * strip. (Before, 16 slots: the track's MIDI channel.)
 */
constexpr int kStrips = 512;
constexpr int kSlots = kStrips;
/** Buses (F2.2 part D): channels fed by strips and by other buses, with their own chain and fader. */
constexpr int kBuses = 128;
/** After them, the built-in sounds (SoundFontSynth): one channel of its own per strip. */
constexpr int kSoundsSlot = kSlots;
constexpr int kAllSlots = kSlots + 1;

class Engine : public juce::AudioIODeviceCallback, private juce::ChangeListener, private juce::Timer
{
public:
    Engine();
    ~Engine() override;

    // -------------------------------------------------------------------------
    // Audio device

    /** Opens the default output (WASAPI on Windows). Returns an error, or an empty string. */
    juce::String openDevice();
    /**
     * Follows the system's default output (03/11/2026): when Windows switches, say, from the
     * TV to the headphones, the engine moves to them. Without this it kept the output it opened.
     * `onDeviceChanged` gets the new device's text and latency, for Four Hands.
     */
    void followDefaultOutput (std::function<void (const juce::String& device, double latency)> onDeviceChanged);
    /** What openDevice said when it failed (empty if the device is open). */
    juce::String deviceError() const { return lastDeviceError; }

    /**
     * P5 (docs/audio-engine.md, 15): which output the engine plays through. `type` is a JUCE device
     * type ("Windows Audio", its exclusive and low-latency modes, "ALSA"...); an empty `device`
     * follows the system's default output; 0 for `rate` or `buffer` lets the device choose.
     */
    struct OutputChoice
    {
        juce::String type, device;
        double rate = 0;
        int buffer = 0;
    };
    /**
     * Opens that output (message thread). If it cannot, goes back to the first type's default
     * output and returns why; empty when it worked.
     */
    juce::String setOutput (const OutputChoice& choice);
    /** The types, their outputs and which is the default; and the open one, with what it allows. */
    juce::var describeOutputs();
    /** "Altavoces (Realtek) · 48000 Hz · 480 muestras", or "none". */
    juce::String deviceText() const;
    double outputLatencySeconds() const;
    /** From a note given to the engine to the speakers: the device's latency and the protection's (P2). */
    double latencySeconds() const { return outputLatencySeconds() + protectionSeconds() + pluginLatencySeconds(); }
    /**
     * P4 (docs/audio-engine.md, 14): how late the plugins make the sound, from a note to the output:
     * the slowest track (its instrument and its effects), the buses on the way and the master's chain.
     */
    int pluginLatency() const;
    double pluginLatencySeconds() const { return sampleRate > 0 ? pluginLatency() / sampleRate : 0.0; }
    /**
     * P4: reads every plugin's latency again (they change it: a preset, an oversampling setting) and,
     * if anything moved, lines the tracks and the buses up again. Message thread. Returns true if it
     * changed; `notify` tells Four Hands the new latency (`onLatencyChanged`).
     */
    bool checkLatencies (bool notify = true);
    /** P4: the new latency (seconds, the whole of it), the plugins' part, and the slowest track (-1: none). */
    std::function<void (double, double, int)> onLatencyChanged;
    /** P4: the latency a track's instrument and effects add, for tests and the log. */
    int stripOwnLatency (int strip) const { return juce::isPositiveAndBelow (strip, kStrips) ? stripLatency[(size_t) strip].load() : 0; }

    /**
     * P2 (14/12/2026, docs/audio-engine.md, 13): protection against dropouts. The engine works this
     * many milliseconds ahead of the device in its own thread, into a buffer the device's thread only
     * copies from: a block that takes longer than its budget no longer cuts the sound, as long as the
     * buffer holds. 0 turns it off (the device's thread works, as before). It takes effect on the
     * device's next block (the first time, with that much silence while the buffer fills).
     */
    void setProtection (double milliseconds);
    /** What the protection adds to the latency (the buffer and, on average, half a block). */
    double protectionSeconds() const;
    double getSampleRate() const { return sampleRate; }

    // -------------------------------------------------------------------------
    // Plugins

    /**
     * Looks for VST3 plugins in `where` (by default, the system's VST3 folders). A plugin that
     * crashes the scan is remembered in `deadMansPedal` and skipped next time. `progress` gets the
     * file being scanned and how far it is (0 to 1).
     */
    void scan (const juce::FileSearchPath& where, const juce::File& deadMansPedal, const std::function<void (const juce::String&, float)>& progress);
    juce::KnownPluginList& known() { return knownPlugins; }
    juce::FileSearchPath defaultSearchPath();

    /** Loads a plugin into a slot (replacing what was there). Returns an error, or an empty string. */
    juce::String load (int slot, const juce::PluginDescription& description);
    /** Puts a made instrument into a slot (what `load` does once the plugin exists; tests use it too). */
    juce::String loadInstance (int slot, std::unique_ptr<juce::AudioPluginInstance> instance);
    void unload (int slot);
    /** How many plugins are out of the song but still in memory, because destroying them crashes (KeptPlugins.h). */
    int keptPlugins() const noexcept { return keptAlive.count(); }
    juce::String nameOf (int slot) const;
    /** The clip player in a slot (an audio track's, A1), or null (message thread). */
    ClipPlayer* clipPlayer (int slot) const { return slot >= 0 && slot < kSlots ? clipPlayers[(size_t) slot] : nullptr; }
    /** The sampler in a slot, or null (message thread). */
    Sampler* sampler (int slot) const;
    /** Opens (or brings to front) the plugin's own window. False if it has none. */
    bool showEditor (int slot);
    /** The slots whose window is on screen now: only their plugins can change from the user's hand. */
    juce::Array<int> openWindows() const;
    /** What the strip over every plugin window says and does (PluginWindow.h). Message thread. */
    StripInfo stripInfo;
    /** The plugin's state (preset, loaded library…), to keep with the song. */
    juce::MemoryBlock state (int slot);
    bool setState (int slot, const juce::MemoryBlock& data);

    // -------------------------------------------------------------------------
    // Built-in sounds (F2.1, 31/10/2026)

    /** Creates the built-in sounds in their slot if they are not there (message thread). */
    SoundFontSynth& sounds();
    /**
     * Loads a bank into the built-in sounds at its bank select offset (0: the default bank).
     * Thread-safe against the audio thread; call it from a worker, SF3 takes seconds.
     */
    juce::String loadSoundBank (int offset, const juce::File& file, int& presets);

    // -------------------------------------------------------------------------
    // Mix (F2.2, 03/11/2026): one strip per track

    /**
     * A strip's fader (linear gain) and balance (-1 to 1). F2.2 part B: a strip that is off (`on`
     * false: muted, or not soloed while another is) is silent here, after its sound, so the tails of
     * its plugin and of what it sends stop at once. Parte D: the built-in sounds' volume is here too
     * (Four Hands sends them CC7 at 127); their pan stays in the synth (CC10, per voice).
     */
    void setMix (int strip, double gain, double pan, bool on = true);
    /** A bus's fader, balance and on/off (F2.2 part D). */
    void setBusMix (int bus, double gain, double pan, bool on = true);
    /** The master fader (linear gain, after the buses and before the master meter). */
    void setMasterGain (double gain) { masterGain.store (juce::jlimit (0.0, 4.0, gain)); }

    /** Where a strip or bus goes (F2.2 part D): its output (a bus, or -1: the master) and its sends. */
    struct Route
    {
        int out = -1;
        struct Send { int bus = 0; float level = 0; bool pre = false; };
        std::vector<Send> sends;
    };
    /**
     * The whole routing: the strips and buses that do not go straight to the master with no sends,
     * the buses in processing order (each after every bus that feeds it; a bus left out is not
     * processed), and the bus that gets what the built-in instruments send to reverb on their own
     * (their SoundFont's setting; -1: none). Until Four Hands sends it, the engine sounds as before
     * part D (offline renders, tests): the built-in sounds' CC91 goes to the GS reverb.
     */
    void setRouting (std::vector<std::pair<int, Route>> strips, std::vector<std::pair<int, Route>> buses, std::vector<int> order, int instrumentReverb);
    /** Samples every bus input is delayed (compensation), for tests. */
    int busDelay (int bus);

    /** Peak and RMS (linear) of a strip, or of the master (index kStrips), and samples above 1. */
    struct Level { double peak = 0, rms = 0; juce::int64 clips = 0; };
    /** Since the last call (for the meters), or since `resetLevels` (for the AI, «last playback»). */
    std::vector<Level> takeMeters (bool sinceReset);
    /**
     * F2.3, the AI's ear: what every strip, bus (key kBusChain + n) and the master (kMasterChain)
     * measured since resetLevels, while the song played.
     */
    std::vector<Analyzer::Result> analysis() { return analyzer.results(); }
    int analysisGaps() const { return analyzer.gaps(); }
    /** The buses' levels (up to the highest in the routing), like the strips'. */
    std::vector<Level> takeBusMeters (bool sinceReset);
    /** Strips in use: one past the highest that has sounded, had a plugin or a mix. */
    int stripsInUse() const { return used.load(); }
    void resetLevels();

    // -------------------------------------------------------------------------
    // Insert effects (F2.2 part C, 03/11/2026)

    /** One link as Four Hands sends it: its id in the song, kind, plugin (if any), on/off, parameters. */
    struct InsertSpec
    {
        juce::String id, kind, pluginId;
        bool bypass = false;
        std::vector<std::pair<juce::String, double>> params;
        /** DI3: the strip whose notes its detector listens to (-1: its own input). */
        int keyStrip = -1;
        /** What of them makes the key (kKeyVelocity | kKeyExpression by default). */
        int keyFlags = 3;
        /** FX3: only the notes of this pitch (-1: any), and the curves it draws (time, filter, volume). */
        int keyNote = -1;
        std::array<std::vector<CurvePoint>, kCurveModules> curves {};
    };
    /** Strip -1 (or kStrips) is the master; kBusChain + n, bus n (F2.2 part D). */
    static constexpr int kMasterChain = kStrips;
    static constexpr int kBusChain = kStrips + 1;
    /**
     * Makes a strip's chain the one given, keeping the links that are already there (same id and
     * kind: a plugin is not loaded again). Returns, per id, what went wrong (a plugin that would not
     * load is left out of the chain). Message thread.
     */
    std::vector<std::pair<juce::String, juce::String>> setChain (int strip, const std::vector<InsertSpec>& specs);
    /** Tests: makes the plugin effects itself, from their plugin id, instead of loading them. */
    std::function<std::unique_ptr<juce::AudioPluginInstance> (const juce::String& pluginId)> makePlugin;
    /** Sum of the chain's latencies, and the latency every track is delayed to (compensation). */
    int chainLatency (int strip) const;
    int compensation() const { return maxLatency.load(); }
    /** How much a compressor or limiter is reducing now, in dB (0 for others or unknown ids). */
    float insertReduction (const juce::String& id) const;
    /** A multiband's reduction per band since the last call: mean and most (MA5). */
    std::vector<std::pair<float, float>> insertBandStats (const juce::String& id);
    /** FX4: what went through a «Curves» since the last call (its window is open). */
    std::vector<CurveSlice> insertCurveSlices (const juce::String& id);
    /** A plugin effect's window. False if it has none, or the id is not a plugin. */
    bool showInsert (const juce::String& id);
    juce::StringArray openInsertWindows() const;
    juce::MemoryBlock insertState (const juce::String& id);
    bool setInsertState (const juce::String& id, const juce::MemoryBlock& data);
    /** A plugin effect's parameters (or an instrument's: `slot` >= 0 and empty id). */
    struct ParamInfo { int index; juce::String name, text, label; float value; };
    std::vector<ParamInfo> parameters (const juce::String& id, int slot = -1);
    /** Sets a parameter by normalised value, or by text ("-6 dB", ParamText.h) when `text` is not empty. Returns its text after; if it has nothing like `text`, `ok` stays false, nothing changes and it returns what it can be. */
    juce::String setParameter (const juce::String& id, int slot, int index, float value, const juce::String& text, bool& ok, float* valueAfter = nullptr);
    /** The normalised value a plugin parameter would take for `text`, without setting it (automation). -1 if unknown. */
    float parameterValueFor (const juce::String& id, int slot, int index, const juce::String& text);

    // -------------------------------------------------------------------------
    // Automation (F2.4, docs/audio-engine.md, 10.4)
    //
    // A lane moves one parameter over time. Four Hands sends its points ahead, like the notes; between
    // two points the value goes in a straight line (in dB for gains, so a fade sounds even). Gains,
    // pans and send levels follow it sample by sample (32-sample steps); Four Hands' own effects in
    // 32-sample steps too; plugin parameters once per block. A lane overrides the static value (the
    // fader, the effect's setting) until it is cleared.

    struct AutomationTarget
    {
        enum Kind { gain, pan, send, busGain, busPan, busSend, master, param };
        Kind kind = gain;
        /** The strip (gain, pan, send), the bus (busGain, busPan, busSend) or, for an instrument's parameter, its slot. */
        int index = 0;
        /** send and busSend: the bus the send goes to. */
        int to = 0;
        /** param: the insert's id; empty, the instrument plugin in slot `index`. */
        juce::String id;
        /** param of one of Four Hands' own effects: its name ("Threshold"). */
        juce::String name;
        /** param of a plugin: its index. */
        int paramIndex = -1;
        bool operator== (const AutomationTarget& o) const
        {
            return kind == o.kind && index == o.index && to == o.to && id == o.id && name == o.name && paramIndex == o.paramIndex;
        }
    };
    struct AutomationPoint
    {
        /** Seconds from now, like a note's delay. */
        double delay = 0;
        double value = 0;
    };
    /**
     * Adds points to a lane, creating it. `db`: the values are dB (gains and sends; -100 or below is
     * silence). `reset`: the points still to come are dropped first (the song was edited or the cursor
     * jumped). A point at the same sample as one already queued replaces it. Any thread.
     */
    void automate (const AutomationTarget& target, bool db, const std::vector<AutomationPoint>& points, bool reset);
    /** The same with points at exact samples; a reset keeps the lane's value at `resetAt` as its start. */
    void automateAt (const AutomationTarget& target, bool db, const std::vector<std::pair<juce::int64, double>>& points, bool reset, juce::int64 resetAt);
    /** The lane goes: the parameter is back to its static value (for an own effect, Four Hands sends it again). */
    void clearAutomation (const AutomationTarget& target);
    void clearAllAutomation();
    /** A lane's value now, in its own units (dB for gains); NaN without the lane (tests). */
    double automationValue (const AutomationTarget& target);
    int automationLanes();

    // -------------------------------------------------------------------------
    // MIDI

    /**
     * Plays `message` on `slot`, `delaySeconds` from now (Four Hands schedules ahead). For the
     * built-in sounds (kSoundsSlot), `strip` is the synth channel it plays on; -1: the message's own
     * MIDI channel (as before A2). Channel 10 in the message still means drums.
     */
    void schedule (int slot, double delaySeconds, const juce::MidiMessage& message, int strip = -1);
    /** The same at an exact sample of the engine's own clock (the sequencer, docs/audio-engine.md, 11). */
    void scheduleAt (juce::int64 at, int slot, const juce::MidiMessage& message, int strip = -1);
    /** The sample the next block starts at: the engine's clock. */
    /**
     * Seconds the output has been silent (under −70 dBFS): a song's reverbs and delays have rung
     * out (docs/audio-engine.md, 11: the playhead says so, and playback stops then).
     */
    double quietSeconds() const { return sampleRate > 0 ? (double) quietSamples.load() / sampleRate : 0.0; }
    juce::int64 currentPosition() const { return position.load(); }
    /** P3: how many threads help the device's with the tracks (0: all in one). Not while a block runs. */
    void setAudioWorkers (int workers);
    int audioWorkerCount() const { return audioWorkers.workers(); }
    /** All notes off and pedal up in every slot, now. */
    void panic();

    /** F2.2 (04/11/2026): a transport point, `delaySeconds` from now, like the notes. */
    struct TransportPoint { bool playing = false; double ppq = 0, bpm = 120; int num = 4, den = 4; double bar = 0; };
    void scheduleTransport (double delaySeconds, const TransportPoint& point);
    void scheduleTransportAt (juce::int64 at, const TransportPoint& point);
    /** What the plugins read now (tests). */
    juce::AudioPlayHead::PositionInfo transportNow() const { return transport.info; }
    /** Does the plugin in this slot read the engine's transport? (tests) */
    bool pluginHasTransport (int slot) const { return slot >= 0 && slot < kSlots && slots[(size_t) slot] != nullptr && slots[(size_t) slot]->getPlayHead() == &transport; }

    // -------------------------------------------------------------------------
    // Export (F2.4, docs/audio-engine.md, 5): the song to a WAV file, faster than real time.
    //
    // beginExport lets go of the device and prepares everything at the export's rate, with the
    // plugins in non-realtime mode (Kontakt then loads every sample whole) and the song at its start.
    // Four Hands then sends the whole song with the usual "midi" and "transport" messages, timed from
    // the start; renderExport renders it, with the tail, into the file; endExport goes back to the
    // device. While exporting, the device's callback is off: nothing else processes audio.

    /**
     * The reference track (docs/audio-engine.md, 10.3). Message thread: takes a file already read
     * (readReference), resampled to the sound card; null removes it.
     */
    void setReference (std::unique_ptr<ReferenceAudio> reference);
    /** Any thread: what is heard, the mix or the reference, and the reference's gain (loudness matching). */
    void listenToReference (bool on, float gain);
    bool hasReference() const;

    /** A sample of the user's folders, over the mix: never measured, frozen nor exported. */
    Preview& preview() { return samplePreview; }

    /**
     * One stem (docs/audio-engine.md, 10.1): a track after its fader, a bus after its fader, or what the
     * built-in sounds add to the master on their own (their SoundFont reverb and chorus). Every stem is
     * delayed by what it still lacks to reach the master, so all of them line up with the mix.
     */
    struct StemSpec
    {
        /**
         * `strip` and `source` are what a track is frozen to (docs/audio-engine.md, 21): its sound before
         * the fader, whether it is muted or not, with its effects or straight out of its instrument.
         * They start with the song: what the plugins' latency adds in front is left out.
         */
        enum Kind { track, bus, builtIn, strip, source };
        juce::File file;
        Kind kind = track;
        /** The strip or the bus; unused for builtIn. */
        int index = 0;
    };
    struct ExportSpec
    {
        /** The mix; empty when only stems are wanted. */
        juce::File file;
        /** Rendered in the same pass as the mix (needs Four Hands' routing). */
        std::vector<StemSpec> stems;
        /**
         * Measure without playing (docs/audio-engine.md, 10.2): no file, only the AI's ear. What
         * sounds before `measureFrom` (seconds into the render) prepares reverbs, delays and
         * compressors but is not measured.
         */
        bool measureOnly = false;
        double measureFrom = 0;
        /** The song's length; then the tail, until it is silent (below -90 dBFS for half a second) or maxTail. */
        double seconds = 0, maxTail = 10;
        /** 16 (with TPDF dither), 24, or 32 (floating point: a sound before its fader may pass 0 dBFS). */
        int bits = 24;
        juce::String title, artist;
    };
    struct StemResult
    {
        juce::File file;
        /** Linear sample peak. */
        double peak = 0;
        /** Never above -90 dBFS: no file was written. */
        bool silent = false;
    };
    struct ExportResult
    {
        juce::String error;
        bool cancelled = false;
        double seconds = 0;
        std::vector<StemResult> stems;
        /**
         * With stems: the largest difference, sample by sample, between what entered the master's
         * chain and the sum of the stems (linear). Near 0 when the stems are what reaches the master.
         */
        double sumResidual = -1;
    };
    /** Message thread. Returns an error, or an empty string. */
    juce::String beginExport (double rate);
    /** On a thread of its own (not the message thread). `progress` gets the seconds rendered. */
    ExportResult renderExport (const ExportSpec& spec, const std::function<void (double)>& progress);
    void cancelExport() { exportCancelled.store (true); }
    bool exporting() const { return exportActive.load(); }
    /** Message thread: real time again, at the device's rate. */
    void endExport();

    // -------------------------------------------------------------------------
    // Offline (tests): renders into `out` as the device would, without a device.

    void prepareOffline (double rate, int block);
    void renderOffline (juce::AudioBuffer<float>& out);

    // AudioIODeviceCallback
    void audioDeviceIOCallbackWithContext (const float* const* inputs, int numInputs, float* const* outputs, int numOutputs, int numSamples, const juce::AudioIODeviceCallbackContext& context) override;
    void audioDeviceAboutToStart (juce::AudioIODevice* device) override;
    void audioDeviceStopped() override;

    /** Blocks processed so far and the largest share of the block budget used (for the log). */
    struct Stats
    {
        juce::int64 blocks = 0;
        double maxLoad = 0, sumLoad = 0;
        int late = 0;
        /** Blocks that took longer than their budget (the audio was cut). */
        int overruns = 0;
        /** P2: blocks over their budget that the protection's buffer absorbed (nothing was cut). */
        int absorbed = 0;
        /** P2: the least the buffer held when the device asked, in ms (-1: no protection). */
        double minAheadMs = -1;
        /** What the driver counted as dropouts since the last call (-1: it does not say). */
        int xruns = -1;
        // Where the time goes (09/11/2026), in ms summed over the blocks, and the worst block.
        /** Each strip: its plugin, its effects and its delay line. */
        std::array<double, kStrips> stripSum {}, stripMax {};
        int stripsSeen = 0;
        /** Waiting for the lock the app also takes; the built-in sounds; buses and master; the analysis. */
        double waitSum = 0, waitMax = 0, soundsSum = 0, soundsMax = 0, mixSum = 0, mixMax = 0, analysisSum = 0, analysisMax = 0;
        /** The block budget in ms (block size over sample rate). */
        double budgetMs = 0;
        /** The longest time between two blocks starting, in ms, and blocks that started over twice the budget late. */
        double gapMax = 0;
        int gaps = 0;
    };
    Stats takeStats();

private:
    void changeListenerCallback (juce::ChangeBroadcaster*) override { checkDefaultOutput (false); }
    void timerCallback() override { timerTick(); }
    /** Moves to the system's default output if it is not the one open. `rescan`: ask the system again. */
    void checkDefaultOutput (bool rescan);
    std::function<void (const juce::String&, double)> deviceChanged;
    bool checkingDevice = false;

    struct Pending
    {
        juce::int64 at;
        int slot;
        juce::MidiMessage message;
        int strip = -1;
        /** DI3: already counted in its strip's key (it is read ahead of when it plays). */
        bool keyed = false;
    };
    /**
     * DI3 (ESTUDIO_DINAMICAS.md, 4.2): the key of a strip whose notes an effect listens to: the
     * velocity of the loudest note held, per sample of the block, read `kKeyAhead` early from the
     * notes still to play (the score is known: the effect moves a little before the note).
     */
    struct KeySource
    {
        std::array<juce::uint8, 128> held {};
        /** The strip's expression (CC11) and modulation (CC1), 0–127, as they reach the key. */
        int expression = 127, modulation = 127;
        /** kKeyVelocity, kKeyExpression, kKeyModulation: what makes the level (the consejo, 10/12/2026). */
        int flags = 3;
        float level = 0;
        std::vector<float> buffer;
        /** FX3: when its last notes start, for the curves that start with them. */
        Onsets onsets;
        void update();
    };
    static constexpr double kKeyAheadSeconds = 0.010;
    void fillKeys (juce::int64 start, int numSamples);
    /** Grows `used` to cover `strip`. */
    void touch (int strip);

    void process (float* const* outputs, int numOutputs, int numSamples);
    void prepare (double rate, int block);

    juce::AudioDeviceManager device;
    juce::String lastDeviceError;
    /** P5: what Four Hands asked for (an empty device: follow the system's default). */
    OutputChoice wantedOutput;
    void releasePluginResources();
    std::atomic<bool> exportActive { false }, exportCancelled { false };
    /** The rate and block the engine had before an export, to go back to them without a device (tests). */
    double rateBeforeExport = 0;
    int blockBeforeExport = 0;
    /** Every hosted plugin (instruments, built-in sounds, effects) to non-realtime mode or back. */
    void setNonRealtime (bool offline);
    juce::AudioPluginFormatManager formatManager;
    juce::KnownPluginList knownPlugins;

    // Owned on the message thread; the audio thread sees `live` under `lock`.
    std::array<std::unique_ptr<juce::AudioPluginInstance>, kAllSlots> slots;
    /** The ones out of their slot that cannot be destroyed (KeptPlugins.h). */
    KeptPlugins keptAlive;
    std::array<juce::AudioPluginInstance*, kAllSlots> live {};
    // The slots that hold an audio track's clips: they hear of every start as soon as it is placed,
    // to read its first seconds from disk before it sounds (ClipPlayer.h).
    std::array<ClipPlayer*, kAllSlots> clipPlayers {};
    std::array<std::unique_ptr<juce::DocumentWindow>, kAllSlots> windows;

    juce::SpinLock lock;
    std::vector<Pending> pending;
    /** DI3: the key per strip, for the strips some effect listens to (made by setChain). */
    std::map<int, KeySource> keys;
    std::atomic<juce::int64> position { 0 };
    /** Samples the device's output has been silent (under −70 dBFS) for, up to now (14/12/2026). */
    std::atomic<juce::int64> quietSamples { 0 };

    double sampleRate = 48000.0;
    int blockSize = 512;
    /**
     * P3: a scratch buffer and an empty MIDI buffer for each audio thread (0 is the device's), so
     * the tracks can run at once (AudioWorkers.h). Each has room for the plugin with the most channels.
     */
    std::array<juce::AudioBuffer<float>, AudioWorkers::kMaxWorkers + 1> scratches;
    std::array<juce::MidiBuffer, AudioWorkers::kMaxWorkers + 1> noMidis;
    /** Gives every scratch buffer at least `channels` channels and `samples` samples. */
    void ensureScratch (int channels, int samples);
    AudioWorkers audioWorkers;
    /** The strips of this block's jobs, heaviest of the last block first. */
    std::array<int, kStrips> jobStrips {};
    std::array<double, kStrips> lastStripCost {};
    int jobCount = 0;
    juce::int64 jobStart = 0;
    int jobSamples = 0;
    /** The strips' and sends' channels, taken once per block: the jobs never touch the buffers' own state. */
    float* const* stripPtrs = nullptr;
    float* const* sendPtrs = nullptr;
    float* const* busPtrs = nullptr;
    static void instrumentJob (void* engine, int index, int worker);
    static void chainJob (void* engine, int index, int worker);
    /** P3: the buses' effect chains, those of one level at once (none feeds another of its level). */
    static void busChainJob (void* engine, int index, int worker);
    std::array<int, kBuses> busLevel {};
    std::array<int, kBuses> jobBuses {};
    void sortJobs();

    std::array<juce::MidiBuffer, kAllSlots> midi;
    /** The built-in sounds' events of the block, with their strip. */
    std::vector<SynthEvent> soundsEvents;
    std::atomic<int> used { 0 };

    struct Strip { double gain = 1, pan = 0; bool on = true; };
    std::atomic<double> masterGain { 1.0 };
    int lastXRuns = -1;
    struct Meter
    {
        float peak = 0, totalPeak = 0;
        double sum = 0, totalSum = 0;
        juce::int64 count = 0, totalCount = 0, clips = 0;
        void add (const float* L, const float* R, int n);
    };
    std::vector<Strip> mix = std::vector<Strip> ((size_t) kStrips);
    std::vector<Meter> meters = std::vector<Meter> ((size_t) kStrips + 1);
    juce::AudioBuffer<float> strips, sends, master, busIn;
    /** Before part D's routing arrives: the GS reverb the built-in sounds' CC91 goes to. */
    std::unique_ptr<gs::Reverb> busReverb;
    double busRate = 0;

    // Buses (F2.2 part D). The routing is built on the message thread and swapped in under the lock.
    struct Edge
    {
        int to = -1; // a bus, or -1: the master
        float level = 1;
        bool pre = false;
        /** A send (automation can move its level), not the bus's output. */
        bool send = false;
        int delay = 0;
        DelayLine line;
    };
    struct Routing
    {
        std::vector<Route> strips = std::vector<Route> ((size_t) kStrips);
        std::vector<Route> buses = std::vector<Route> ((size_t) kBuses);
        std::vector<int> order;
        int instrumentReverb = -1;
        int busesInUse = 0;
        /** Samples a bus's output still lacks to line up with the master's input (stems). */
        std::vector<int> busToMaster = std::vector<int> ((size_t) kBuses);
        /** Every bus's input from the strips, and the master's, wait for the slowest path. */
        std::vector<int> busInDelay = std::vector<int> ((size_t) kBuses);
        std::vector<DelayLine> busInLines = std::vector<DelayLine> ((size_t) kBuses);
        int masterInDelay = 0;
        DelayLine masterInLine;
        /** Per bus, where its sound goes: its output and its sends. */
        std::vector<std::vector<Edge>> edges = std::vector<std::vector<Edge>> ((size_t) kBuses);
    };
    struct RoutingConfig
    {
        std::vector<std::pair<int, Route>> strips, buses;
        std::vector<int> order;
        int instrumentReverb = -1;
    };
    RoutingConfig routingConfig;
    bool hasRouting = false;
    std::shared_ptr<Routing> routing;
    /** The bus latencies the routing was built with (to rebuild it when one changes). */
    std::vector<int> routedLatency;
    int routedCompensation = -1;
    void rebuildRouting();
    /** F2.3: what the song sounds like, measured off the audio thread. */
    Analyzer analyzer { kStrips + 1 + kBuses, kStrips };
    void ensureAnalysisTaps();
    void analyse (int inUse, int numSamples);
    void mixLegacy (int inUse, int numSamples);
    void busLevelRest (Routing& r, int level, int numSamples);
    void finishMix (Routing& r, int numSamples);
    void mixRouted (Routing& r, int inUse, int numSamples);
    struct BusMix { double gain = 1, pan = 0; bool on = true; };
    std::vector<BusMix> busMix = std::vector<BusMix> ((size_t) kBuses);
    std::vector<Meter> busMeters = std::vector<Meter> ((size_t) kBuses);
    juce::AudioBuffer<float> busBuffers, masterIn, edgeBuffer;

    // A sample heard before it goes into the song (docs/audio-engine.md, 22).
    Preview samplePreview;
    void playPreview (float* const* outputs, int numOutputs, int numSamples);
    // The reference track (F2.4, second part; docs/audio-engine.md, 10.3): played instead of the
    // mix while the user listens to it, at its own position, which moves only while the song plays.
    juce::SpinLock referenceLock;
    std::unique_ptr<ReferenceAudio> referenceSource;
    juce::AudioBuffer<float> referencePlay;
    juce::int64 referencePos = 0;
    std::atomic<bool> referenceOn { false };
    std::atomic<float> referenceGain { 1.0f };
    void playReference (float* const* outputs, int numOutputs, int numSamples);

    // Stems (F2.4, second part): set up by renderExport before its first block and read after each
    // one. Only the export's thread processes audio then (the device's callback is off).
    bool stemsOn = false;
    std::array<int, kStrips> stemOfStrip {};
    std::array<int, kBuses> stemOfBus {};
    std::array<int, kStrips> stemBeforeFader {}, stemOfSource {};
    /** For the stems that have one of their own (what a frozen track is made of): their delay, or -1. */
    std::vector<int> stemDelay;
    int stemBuiltIn = -1;
    /** Two channels per stem, then the master's input, then the built-in sounds' own effects and a scratch pair. */
    juce::AudioBuffer<float> stemBuffers;
    std::vector<DelayLine> stemLines;
    std::vector<int> stemBus;
    int stemCount = 0;
    bool stemIsSource (int stem) const { return ! stemDelay.empty() && stemDelay[(size_t) stem] >= 0 && stemSource[(size_t) stem]; }
    std::vector<bool> stemSource;
    void tapStem (int stem, const float* L, const float* R, int numSamples);
    void finishStems (Routing& r, int numSamples);

    juce::SpinLock statsLock;
    Stats stats;
    // Audio thread only: the block under way's costs, in ms (added to `stats` at its end).
    std::array<double, kStrips> blockStrip {};
    double blockWait = 0, blockSounds = 0, blockMix = 0, blockAnalysis = 0;
    double lastBlockStart = 0;

    // P2: the protection against dropouts (setProtection).
    class Ahead;
    std::unique_ptr<Ahead> ahead;
    /** Samples ahead asked for, and those the device's thread works with (it switches between blocks). */
    std::atomic<int> protectRequested { 0 }, protectActive { 0 };
    /** The buffer: one writer (the protection's thread), one reader (the device's). */
    static constexpr int kRing = 1 << 15;
    std::vector<float> ringL = std::vector<float> ((size_t) kRing), ringR = std::vector<float> ((size_t) kRing);
    std::atomic<juce::int64> ringWritten { 0 }, ringRead { 0 };
    /** Changes when the buffer starts afresh: a block rendered for the old one is dropped. */
    std::atomic<juce::uint32> ringEpoch { 0 };
    juce::SpinLock ringLock;
    /** Never resized (the protection's thread uses it outside the engine's lock): room for any block. */
    juce::AudioBuffer<float> aheadBuffer { 2, 8192 };
    juce::WaitableEvent aheadWake;
    /** One block more for the buffer, if it needs it (the protection's thread). False: nothing to do. */
    bool renderAhead();
    /**
     * The protection's thread runs `process()` outside the device's callback: before the plugins
     * are prepared again (new device, export) it must be out of it. Set while it works.
     */
    std::atomic<bool> aheadBusy { false };
    void waitAheadIdle();
    /** The device's thread: from the buffer to the outputs. */
    void readAhead (float* const* outputs, int numOutputs, int numSamples);
    void switchProtection (int samples);
    /** The block just processed, into the stats (its load; `cut`: the sound was cut). */
    void accountBlock (double load, bool cut);
    /** Under `lock`: the MIDI channels each slot has been sent something on since the last panic (09/11/2026). */
    std::array<juce::uint16, kAllSlots> channelsSent {};

    // Automation (docs/audio-engine.md, 10.4). Lanes and their lookup tables change on the message
    // thread under `lock`; the audio thread reads them under the same lock, as it reads `pending`.
    struct Lane
    {
        AutomationTarget target;
        bool db = false;
        /** Sorted by sample; the first may be in the past (the anchor the line starts from). */
        std::vector<std::pair<juce::int64, double>> points;
        /** The value when no point says otherwise (after a stop, or before the first point). */
        double held = 0;
        bool hasHeld = false;
        /** Plugin parameters: the last value sent, so a still lane does not resend it every block. */
        float lastSent = -1.0f;
        double valueAt (juce::int64 sample) const;
        /** Gains in dB to linear gain; any other value as it is. */
        double linearAt (juce::int64 sample) const;
    };
    std::vector<Lane> lanes;
    std::vector<int> stripGainLane = std::vector<int> ((size_t) kStrips, -1), stripPanLane = std::vector<int> ((size_t) kStrips, -1);
    std::vector<int> busGainLane = std::vector<int> ((size_t) kBuses, -1), busPanLane = std::vector<int> ((size_t) kBuses, -1);
    int masterLane = -1;
    /** Lanes of sends and parameters (few): searched by target. */
    std::vector<int> sendLanes, paramLanes;
    int findLane (const AutomationTarget& target) const;
    void reindexLanes();
    /** Every lane keeps the value it has at `sample` and drops its points (a stop, an export starting). */
    void freezeLanes (juce::int64 sample);
    /** After a block: points behind `sample` go, but the last of them, the line's anchor. */
    void pruneLanes (juce::int64 sample);
    /** How late the sound is, in samples, at the last place an automation line is read (the master's fader). */
    int lineReach() const;
    int sendLane (int strip, int bus) const;
    int busSendLane (int bus, int to) const;
    /** Fader and balance from `start`, following their lanes (if any) in 32-sample steps. */
    void faderAt (float* L, float* R, int n, juce::int64 start, double gain, double pan, int gainLane, int panLane);
    /** Adds L and R into a bus or the master's input at a lane's level (dB), in 32-sample steps. */
    void addRamped (float* dL, float* dR, const float* L, const float* R, int n, juce::int64 start, int lane);
    /** Plugin parameters of the instrument in `slot` (or of the insert `id`) for the block starting at `start`. */
    void applyPluginLanes (juce::AudioProcessor& p, const juce::String& id, int slot, juce::int64 start);

    // The plugins' transport, and the points still to come.
    Transport transport;
    std::vector<std::pair<juce::int64, TransportPoint>> pendingTransport;
    TransportPoint current;
    void applyTransport (juce::int64 start, int numSamples);

    // Insert effects: one chain per strip and the master's; delay lines for compensation.
    std::array<std::shared_ptr<Chain>, (size_t) kStrips + 1 + kBuses> chains;
    std::vector<DelayLine> delays = std::vector<DelayLine> ((size_t) kStrips);
    std::atomic<int> maxLatency { 0 };
    /**
     * P4: each strip's own latency (its instrument's plus its chain's): the audio thread delays the
     * strip by maxLatency minus this. Written on the message thread (checkLatencies).
     */
    std::array<std::atomic<int>, (size_t) kStrips> stripLatency {};
    int reportedPluginLatency = 0;
    int slowestStrip = -1;
    int timerTicks = 0;
    int instrumentLatency (int strip) const;

    std::shared_ptr<Insert> findInsert (const juce::String& id) const;
    /** `before`: how late the sound reaches it, in samples (the instrument, the tracks, the buses). */
    void runChain (Chain& chain, float* L, float* R, int n, int before, int worker = 0);
    /** Delay lines long enough for the compensation, for every strip in use (message thread). */
    void ensureDelays();
    void timerTick();
};

} // namespace fh
