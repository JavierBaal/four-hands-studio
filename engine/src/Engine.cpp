#include "Engine.h"
#include "ClipPlayer.h"
#include "Sampler.h"
#include "OutputFollow.h"
#include "ParamText.h"
#include "PluginWindow.h"
#include "ProAudioThread.h"
#include "SoundFontSynth.h"

#include <algorithm>
#include <limits>
#include <utility>

namespace fh
{
// P2 (docs/audio-engine.md, 13): the thread that works ahead of the device.
class Engine::Ahead : public juce::Thread
{
public:
    explicit Ahead (Engine& e) : juce::Thread ("Four Hands ahead"), engine (e) {}
    void run() override
    {
        fh::joinProAudio();
        juce::ScopedNoDenormals noDenormals;
        while (! threadShouldExit())
            if (! engine.renderAhead())
                engine.aheadWake.wait (2);
    }

private:
    Engine& engine;
};

Engine::Engine()
{
#if JUCE_PLUGINHOST_VST3
    formatManager.addFormat (std::make_unique<juce::VST3PluginFormat>());
#endif
    // P3: the tracks on all the physical cores but one (FH_AUDIO_THREADS sets how many helpers).
    const auto forced = juce::SystemStats::getEnvironmentVariable ("FH_AUDIO_THREADS", {});
    audioWorkers.start (forced.isNotEmpty() ? forced.getIntValue() : AudioWorkers::defaultWorkers());
}

void Engine::setAudioWorkers (int workers)
{
    const juce::SpinLock::ScopedLockType sl (lock);
    audioWorkers.start (workers);
}

void Engine::ensureScratch (int channels, int samples)
{
    for (auto& s : scratches)
        if (s.getNumChannels() < channels || s.getNumSamples() < samples)
            s.setSize (juce::jmax (channels, s.getNumChannels()), juce::jmax (samples, s.getNumSamples()), false, true, true);
}

Engine::~Engine()
{
    if (ahead != nullptr)
    {
        protectRequested.store (0);
        ahead->signalThreadShouldExit();
        aheadWake.signal();
        ahead->stopThread (2000);
    }
    audioWorkers.stop();
    stopTimer();
    device.removeChangeListener (this);
    device.removeAudioCallback (this);
    device.closeAudioDevice();
    for (auto& w : windows)
        w.reset();
    {
        const juce::SpinLock::ScopedLockType sl (lock);
        live.fill (nullptr);
    }
    // Effects go before the format manager (their plugins) and with their windows first.
    for (auto& c : chains)
        c.reset();
    for (auto& s : slots)
        keptAlive.retire (std::move (s));
}

// -----------------------------------------------------------------------------
// Audio device

juce::String Engine::openDevice()
{
    lastDeviceError = device.initialiseWithDefaultDevices (0, 2);
    if (lastDeviceError.isEmpty() && device.getCurrentAudioDevice() == nullptr)
        lastDeviceError = "There is no audio output device";
    if (lastDeviceError.isEmpty())
        device.addAudioCallback (this);
    return lastDeviceError;
}

void Engine::followDefaultOutput (std::function<void (const juce::String&, double)> onDeviceChanged)
{
    deviceChanged = std::move (onDeviceChanged);
    // The device manager says when the system's list changes (the default too, with WASAPI); the
    // timer is a second look in case a change does not come through.
    device.addChangeListener (this);
    startTimer (250);
}

void Engine::checkDefaultOutput (bool rescan)
{
    // An export has let go of the device; it is checked again when the export ends (F2.4).
    // P5: an output Four Hands chose by name stays; only "the system's" follows it.
    if (checkingDevice || exportActive.load() || wantedOutput.device.isNotEmpty())
        return;
    auto* type = device.getCurrentDeviceTypeObject();
    if (type == nullptr)
        return;
    const juce::ScopedValueSetter<bool> busy (checkingDevice, true);
    if (rescan)
        type->scanForDevices();
    const auto names = type->getDeviceNames (false);
    const auto index = type->getDefaultDeviceIndex (false);
    if (! juce::isPositiveAndBelow (index, names.size()))
        return;
    const auto wanted = names[index];
    const auto setup = device.getAudioDeviceSetup();
    if (setup.outputDeviceName == wanted && device.getCurrentAudioDevice() != nullptr)
        return;
    // At its own rate and block, or the ones the user chose (OutputFollow.h). Our callback goes first (it
    // waits for the audio thread) and the plugins are released, so they are prepared again cleanly.
    device.removeAudioCallback (this);
    releasePluginResources();
    const auto error = device.setAudioDeviceSetup (setupForOutput (setup, wanted, wantedOutput.rate, wantedOutput.buffer), true);
    lastDeviceError = error.isNotEmpty() ? error : (device.getCurrentAudioDevice() == nullptr ? juce::String ("There is no audio output device") : juce::String());
    if (lastDeviceError.isEmpty() && device.getCurrentAudioDevice() != nullptr)
        device.addAudioCallback (this); // no-op if it is already there
    if (deviceChanged)
        deviceChanged (deviceText(), latencySeconds());
}

void Engine::releasePluginResources()
{
    for (auto& p : slots)
        if (p != nullptr)
            p->releaseResources();
    for (auto& c : chains)
        if (c != nullptr)
            for (auto& x : c->inserts)
                if (x->plugin != nullptr)
                    x->plugin->releaseResources();
}

juce::String Engine::setOutput (const OutputChoice& choice)
{
    if (exportActive.load())
        return "Exporting";
    const juce::ScopedValueSetter<bool> busy (checkingDevice, true);
    const auto& types = device.getAvailableDeviceTypes();
    if (types.isEmpty())
        return lastDeviceError = "There is no audio output device";
    juce::AudioIODeviceType* type = nullptr;
    for (auto* t : types)
        if (t->getTypeName() == choice.type)
            type = t;
    const auto open = [this] (juce::AudioIODeviceType& t, const juce::String& name, double rate, int buffer) -> juce::String {
        t.scanForDevices();
        const auto names = t.getDeviceNames (false);
        if (names.isEmpty())
            return "There is no audio output device";
        auto wanted = name;
        if (wanted.isEmpty())
        {
            const auto index = t.getDefaultDeviceIndex (false);
            wanted = juce::isPositiveAndBelow (index, names.size()) ? names[index] : names[0];
        }
        if (! names.contains (wanted))
            return "There is no output called " + wanted;
        device.setCurrentAudioDeviceType (t.getTypeName(), true);
        auto setup = device.getAudioDeviceSetup();
        setup.inputDeviceName = {};
        setup.outputDeviceName = wanted;
        setup.useDefaultInputChannels = false;
        setup.inputChannels.clear();
        setup.useDefaultOutputChannels = true;
        setup.sampleRate = rate;
        setup.bufferSize = buffer;
        const auto error = device.setAudioDeviceSetup (setup, true);
        if (error.isNotEmpty())
            return error;
        return device.getCurrentAudioDevice() == nullptr ? juce::String ("The output did not open") : juce::String();
    };
    // Our callback goes first (it waits for the audio thread), then the plugins let go, so they
    // are prepared again cleanly at the new rate and block (audioDeviceAboutToStart).
    device.removeAudioCallback (this);
    releasePluginResources();
    wantedOutput = choice;
    auto error = type != nullptr ? open (*type, choice.device, choice.rate, choice.buffer) : "There is no output type " + choice.type;
    if (error.isNotEmpty())
    {
        // Back to the first type (shared Windows Audio on Windows) and its default output, so
        // there is always sound; the reason goes back to Four Hands (docs/audio-engine.md, 15).
        wantedOutput = { types[0]->getTypeName(), {}, 0, 0 };
        if (const auto again = open (*types[0], {}, 0, 0); again.isNotEmpty())
            error += "; " + again;
    }
    lastDeviceError = device.getCurrentAudioDevice() == nullptr ? juce::String ("There is no audio output device") : juce::String();
    if (lastDeviceError.isEmpty())
        device.addAudioCallback (this);
    if (deviceChanged)
        deviceChanged (deviceText(), latencySeconds());
    return error;
}

juce::var Engine::describeOutputs()
{
    juce::Array<juce::var> list;
    for (auto* t : device.getAvailableDeviceTypes())
    {
        t->scanForDevices();
        auto* o = new juce::DynamicObject();
        o->setProperty ("type", t->getTypeName());
        juce::Array<juce::var> names;
        for (const auto& n : t->getDeviceNames (false))
            names.add (n);
        o->setProperty ("devices", names);
        o->setProperty ("default", t->getDefaultDeviceIndex (false));
        list.add (juce::var (o));
    }
    auto* now = new juce::DynamicObject();
    now->setProperty ("type", wantedOutput.type.isNotEmpty() ? wantedOutput.type : (device.getCurrentDeviceTypeObject() != nullptr ? device.getCurrentDeviceTypeObject()->getTypeName() : juce::String()));
    now->setProperty ("follow", wantedOutput.device.isEmpty());
    if (auto* d = device.getCurrentAudioDevice())
    {
        now->setProperty ("device", d->getName());
        now->setProperty ("rate", d->getCurrentSampleRate());
        now->setProperty ("buffer", d->getCurrentBufferSizeSamples());
        juce::Array<juce::var> rates, buffers;
        for (auto r : d->getAvailableSampleRates())
            rates.add (r);
        for (auto b : d->getAvailableBufferSizes())
            buffers.add (b);
        now->setProperty ("rates", rates);
        now->setProperty ("buffers", buffers);
        now->setProperty ("outputLatency", outputLatencySeconds());
    }
    now->setProperty ("protection", protectionSeconds());
    now->setProperty ("plugins", pluginLatencySeconds());
    now->setProperty ("latency", latencySeconds());
    now->setProperty ("error", lastDeviceError);
    now->setProperty ("text", deviceText());
    auto* all = new juce::DynamicObject();
    all->setProperty ("types", list);
    all->setProperty ("current", juce::var (now));
    return juce::var (all);
}

juce::String Engine::deviceText() const
{
    auto* d = device.getCurrentAudioDevice();
    if (d == nullptr)
        return "none";
    return d->getTypeName() + " · " + d->getName() + " · " + juce::String ((int) d->getCurrentSampleRate()) + " Hz · "
         + juce::String (d->getCurrentBufferSizeSamples()) + " samples";
}

double Engine::outputLatencySeconds() const
{
    auto* d = device.getCurrentAudioDevice();
    if (d == nullptr || d->getCurrentSampleRate() <= 0)
        return 0.0;
    return (d->getOutputLatencyInSamples() + d->getCurrentBufferSizeSamples()) / d->getCurrentSampleRate();
}

void Engine::audioDeviceAboutToStart (juce::AudioIODevice* d)
{
    // Never while exporting: the export has the engine prepared at its own rate (F2.4).
    if (exportActive.load())
        return;
    lastBlockStart = 0;
    // P2: after a new device or an export the buffer starts afresh, at the new block size; and the
    // protection's thread must not be in the middle of a block while the plugins are prepared.
    protectActive.store (0);
    waitAheadIdle();
    prepare (d->getCurrentSampleRate(), d->getCurrentBufferSizeSamples());
}

void Engine::audioDeviceStopped() {}

void Engine::prepare (double rate, int block)
{
    // Called with the audio stopped: on opening the output and again when it changes (Windows
    // switched to the headphones, 03/11/2026). The buffer keeps room for the plugin with the most
    // channels: Kontakt has many outputs, and a buffer cut back to 2 channels when the output
    // changed made it write past the end and bring the engine down.
    std::vector<juce::AudioPluginInstance*> plugins;
    {
        const juce::SpinLock::ScopedLockType sl (lock);
        sampleRate = rate;
        blockSize = block;
        int channels = 2;
        for (auto* p : live)
            if (p != nullptr)
            {
                channels = juce::jmax (channels, p->getTotalNumInputChannels(), p->getTotalNumOutputChannels());
                plugins.push_back (p);
            }
        ensureScratch (channels, block);
        for (auto& m : midi)
            m.ensureSize (2048);
        strips.setSize (2 * kStrips, block, false, true, true);
        sends.setSize (kStrips, block, false, true, true);
        soundsEvents.reserve (8192);
        master.setSize (2, block, false, true, true);
        busIn.setSize (1, block, false, true, true);
        busBuffers.setSize (2 * kBuses, block, false, true, true);
        masterIn.setSize (2, block, false, true, true);
        edgeBuffer.setSize (2, block, false, true, true);
        // The Reverb bus (F2.2): the GS reverb the built-in sounds had inside, now for every track.
        if (busReverb == nullptr || rate != busRate)
        {
            busReverb = std::make_unique<gs::Reverb> (rate);
            busRate = rate;
        }
    }
    analyzer.prepare (rate);
    // The reference plays at the sound card's rate: a new output may have another.
    {
        const juce::SpinLock::ScopedLockType sl (referenceLock);
        if (referenceSource != nullptr)
            referencePlay = resampleReference (*referenceSource, rate);
        referencePos = 0;
    }
    samplePreview.prepare (rate);
    ensureAnalysisTaps();
    // Plugins are prepared out of the lock: Kontakt takes its time, and the audio is stopped anyway.
    for (auto* p : plugins)
        p->prepareToPlay (rate, block);
    // The effects too (F2.2 part C): their filters and look-ahead depend on the rate.
    for (auto& c : chains)
        if (c != nullptr)
            for (auto& x : c->inserts)
            {
                if (x->own != nullptr)
                    x->own->prepare (rate, block);
                if (x->plugin != nullptr)
                    x->plugin->prepareToPlay (rate, block);
            }
    for (auto& m : noMidis)
        m.ensureSize (16);
}

// -----------------------------------------------------------------------------
// Plugins

juce::FileSearchPath Engine::defaultSearchPath()
{
    juce::FileSearchPath path;
    for (auto* f : formatManager.getFormats())
        path.addPath (f->getDefaultLocationsToSearch());
    return path;
}

void Engine::scan (const juce::FileSearchPath& where, const juce::File& deadMansPedal, const std::function<void (const juce::String&, float)>& progress)
{
    for (auto* format : formatManager.getFormats())
    {
        juce::PluginDirectoryScanner scanner (knownPlugins, *format, where, true, deadMansPedal, false);
        juce::String name;
        for (;;)
        {
            name = scanner.getNextPluginFileThatWillBeScanned();
            if (progress && name.isNotEmpty())
                progress (name, scanner.getProgress());
            if (! scanner.scanNextFile (true, name))
                break;
        }
    }
}

juce::String Engine::load (int slot, const juce::PluginDescription& description)
{
    if (slot < 0 || slot >= kSlots)
        return "Invalid slot";
    juce::String error;
    auto instance = formatManager.createPluginInstance (description, sampleRate, blockSize, error);
    if (instance == nullptr)
        return error.isNotEmpty() ? error : "The plugin could not be created";
    return loadInstance (slot, std::move (instance));
}

juce::String Engine::loadInstance (int slot, std::unique_ptr<juce::AudioPluginInstance> instance)
{
    if (slot < 0 || slot >= kSlots || instance == nullptr)
        return "Invalid slot";
    instance->enableAllBuses();
    instance->setPlayHead (&transport);
    instance->prepareToPlay (sampleRate, blockSize);
    windows[(size_t) slot].reset();
    {
        const juce::SpinLock::ScopedLockType sl (lock);
        live[(size_t) slot] = instance.get();
        clipPlayers[(size_t) slot] = dynamic_cast<ClipPlayer*> (instance.get());
        touch (slot);
        const auto channels = juce::jmax (2, instance->getTotalNumInputChannels(), instance->getTotalNumOutputChannels());
        ensureScratch (channels, blockSize);
    }
    // The old instance (if any) goes here, after the audio thread stopped seeing it.
    keptAlive.retire (std::exchange (slots[(size_t) slot], std::move (instance)));
    checkLatencies(); // P4: an instrument with latency moves the others
    return {};
}

void Engine::unload (int slot)
{
    if (slot < 0 || slot >= kSlots)
        return;
    windows[(size_t) slot].reset();
    {
        const juce::SpinLock::ScopedLockType sl (lock);
        live[(size_t) slot] = nullptr;
        clipPlayers[(size_t) slot] = nullptr;
    }
    keptAlive.retire (std::move (slots[(size_t) slot]));
    checkLatencies();
}

Sampler* Engine::sampler (int slot) const
{
    return slot >= 0 && slot < kSlots ? dynamic_cast<Sampler*> (slots[(size_t) slot].get()) : nullptr;
}

juce::String Engine::nameOf (int slot) const
{
    if (slot < 0 || slot >= kSlots || slots[(size_t) slot] == nullptr)
        return {};
    return slots[(size_t) slot]->getName();
}

bool Engine::showEditor (int slot)
{
    if (slot < 0 || slot >= kSlots || slots[(size_t) slot] == nullptr)
        return false;
    auto& window = windows[(size_t) slot];
    if (window == nullptr)
    {
        auto* plugin = slots[(size_t) slot].get();
        if (! plugin->hasEditor())
            return false;
        auto* editor = plugin->createEditorIfNeeded();
        if (editor == nullptr)
            return false;
        window = makePluginWindow (*plugin, editor, "#" + juce::String (slot), stripInfo);
    }
    window->setVisible (true);
    window->toFront (true);
    return true;
}

juce::Array<int> Engine::openWindows() const
{
    juce::Array<int> out;
    for (int slot = 0; slot < kSlots; ++slot)
        if (windows[(size_t) slot] != nullptr && windows[(size_t) slot]->isVisible())
            out.add (slot);
    return out;
}

juce::MemoryBlock Engine::state (int slot)
{
    juce::MemoryBlock data;
    if (slot >= 0 && slot < kSlots && slots[(size_t) slot] != nullptr)
        slots[(size_t) slot]->getStateInformation (data);
    return data;
}

bool Engine::setState (int slot, const juce::MemoryBlock& data)
{
    if (slot < 0 || slot >= kSlots || slots[(size_t) slot] == nullptr)
        return false;
    // Not under the audio lock: a sampler may load its library here, which takes long. Plugins
    // must accept state changes while they play (the VST3 rules say so).
    slots[(size_t) slot]->setStateInformation (data.getData(), (int) data.getSize());
    checkLatencies(); // P4: a preset can bring another latency
    return true;
}

namespace
{
/**
 * A plugin track's reverb at 100% sounds as much as a built-in sound's at its top (CC91 = 127).
 * Measured on 03/11/2026 with MuseScore strings: (L + R) / 2 into the bus gave 5 dB less reverb
 * than the built-in send (in testing it was "very subtle, barely noticeable at 100%"); 10^(5.1/20).
 */
constexpr double kPluginSendMatch = 1.8;
} // namespace

// -----------------------------------------------------------------------------
// Built-in sounds

SoundFontSynth& Engine::sounds()
{
    if (slots[(size_t) kSoundsSlot] == nullptr)
    {
        auto synth = std::make_unique<SoundFontSynth>();
        synth->prepareToPlay (sampleRate, blockSize);
        {
            const juce::SpinLock::ScopedLockType sl (lock);
            live[(size_t) kSoundsSlot] = synth.get();
        }
        slots[(size_t) kSoundsSlot] = std::move (synth);
    }
    return *static_cast<SoundFontSynth*> (slots[(size_t) kSoundsSlot].get());
}

juce::String Engine::loadSoundBank (int offset, const juce::File& file, int& presets)
{
    auto* synth = static_cast<SoundFontSynth*> (slots[(size_t) kSoundsSlot].get());
    if (synth == nullptr)
        return "The built-in sounds are not ready";
    return synth->loadBank (offset, file, presets);
}

// -----------------------------------------------------------------------------
// MIDI

void Engine::schedule (int slot, double delaySeconds, const juce::MidiMessage& message, int strip)
{
    scheduleAt (position.load() + (juce::int64) std::llround (juce::jmax (0.0, delaySeconds) * sampleRate), slot, message, strip);
}

void Engine::scheduleAt (juce::int64 at, int slot, const juce::MidiMessage& message, int strip)
{
    if (slot < 0 || slot >= kAllSlots || strip >= kStrips)
        return;
    const juce::SpinLock::ScopedLockType sl (lock);
    pending.push_back ({ at, slot, message, strip });
    if (slot < kSlots)
        if (auto* clips = clipPlayers[(size_t) slot])
            clips->scheduled (message);
}

void Engine::touch (int strip)
{
    int now = used.load();
    while (strip >= now && ! used.compare_exchange_weak (now, juce::jmin (strip + 1, kStrips)))
    {
    }
}

void Engine::panic()
{
    const juce::SpinLock::ScopedLockType sl (lock);
    pending.clear();
    // FX3: a curve that starts with a note waits for the next one.
    for (auto& [strip, key] : keys)
        key.onsets = {};
    const auto now = position.load();
    // Lanes keep the value they have now; Four Hands sends their points again when it plays.
    freezeLanes (now);
    // Only on the channels each plugin was sent something on (09/11/2026): sixteen "all notes off" to
    // every Kontakt at once cost a block several times its budget when playback stopped.
    for (int s = 0; s < kSlots; ++s)
    {
        if (live[(size_t) s] != nullptr)
            for (int ch = 1; ch <= 16; ++ch)
                if ((channelsSent[(size_t) s] >> (ch - 1)) & 1)
                {
                    pending.push_back ({ now, s, juce::MidiMessage::controllerEvent (ch, 64, 0) });
                    pending.push_back ({ now, s, juce::MidiMessage::allNotesOff (ch) });
                }
        channelsSent[(size_t) s] = 0;
    }
    // The built-in sounds have a channel per strip: all of them at once.
    if (auto* synth = static_cast<SoundFontSynth*> (live[(size_t) kSoundsSlot]))
        synth->releaseAll();
}

// -----------------------------------------------------------------------------
// Processing

void Engine::audioDeviceIOCallbackWithContext (const float* const*, int, float* const* outputs, int numOutputs, int numSamples, const juce::AudioIODeviceCallbackContext&)
{
    const auto started = juce::Time::getMillisecondCounterHiRes();
    const auto gap = lastBlockStart > 0 ? started - lastBlockStart : 0.0;
    lastBlockStart = started;
    // P2: the protection is switched here, between blocks, by the thread that reads its buffer.
    if (const int asked = protectRequested.load(); asked != protectActive.load())
        switchProtection (asked);
    if (protectActive.load() > 0)
    {
        readAhead (outputs, numOutputs, numSamples);
        aheadWake.signal();
    }
    else
    {
        process (outputs, numOutputs, numSamples);
        const auto load = (juce::Time::getMillisecondCounterHiRes() - started) / (1000.0 * numSamples / sampleRate);
        accountBlock (load, load > 1.0);
    }
    {
        float peak = 0.0f;
        for (int c = 0; c < numOutputs; ++c)
            if (outputs[c] != nullptr)
                peak = juce::jmax (peak, juce::FloatVectorOperations::findMaximum (outputs[c], numSamples),
                                   -juce::FloatVectorOperations::findMinimum (outputs[c], numSamples));
        if (peak < 3.1623e-4f) // −70 dBFS
            quietSamples.fetch_add (numSamples);
        else
            quietSamples.store (0);
    }
    const auto budget = 1000.0 * numSamples / sampleRate;
    const juce::SpinLock::ScopedLockType sl (statsLock);
    // The device did not ask in time (the system held the audio thread): the engine was not slow, it was not called.
    stats.gapMax = juce::jmax (stats.gapMax, gap);
    if (gap > 2.0 * budget)
        stats.gaps++;
}

void Engine::accountBlock (double load, bool cut)
{
    const int n = used.load();
    const juce::SpinLock::ScopedLockType sl (statsLock);
    stats.blocks++;
    stats.maxLoad = juce::jmax (stats.maxLoad, load);
    stats.sumLoad += load;
    if (cut)
        stats.overruns++;
    else if (load > 1.0)
        stats.absorbed++;
    stats.budgetMs = 1000.0 * blockSize / sampleRate;
    stats.stripsSeen = juce::jmax (stats.stripsSeen, n);
    for (int s = 0; s < n; ++s)
    {
        stats.stripSum[(size_t) s] += blockStrip[(size_t) s];
        stats.stripMax[(size_t) s] = juce::jmax (stats.stripMax[(size_t) s], blockStrip[(size_t) s]);
    }
    const auto add = [] (double& sum, double& most, double v) { sum += v; most = juce::jmax (most, v); };
    add (stats.waitSum, stats.waitMax, blockWait);
    add (stats.soundsSum, stats.soundsMax, blockSounds);
    add (stats.mixSum, stats.mixMax, blockMix);
    add (stats.analysisSum, stats.analysisMax, blockAnalysis);
}

// -----------------------------------------------------------------------------
// P2: protection against dropouts (docs/audio-engine.md, 13)

void Engine::setProtection (double milliseconds)
{
    const int samples = milliseconds > 0 ? juce::jlimit (1, kRing / 2, (int) std::lround (milliseconds * sampleRate / 1000.0)) : 0;
    if (samples > 0 && ahead == nullptr)
    {
        ahead = std::make_unique<Ahead> (*this);
        ahead->startRealtimeThread (juce::Thread::RealtimeOptions {}.withPriority (10));
    }
    protectRequested.store (samples);
    aheadWake.signal();
}

double Engine::protectionSeconds() const
{
    const int samples = protectRequested.load();
    return samples > 0 && sampleRate > 0 ? (samples + 0.5 * blockSize) / sampleRate : 0.0;
}

void Engine::switchProtection (int samples)
{
    // The buffer starts afresh; a block the other thread is rendering for the old one is dropped.
    const juce::SpinLock::ScopedLockType sl (ringLock);
    ringEpoch.fetch_add (1);
    if (samples > 0)
    {
        // That much silence first: the sound stops for a moment once, while the engine gets ahead.
        const int fill = juce::jmin (samples, kRing / 2);
        std::fill (ringL.begin(), ringL.begin() + fill, 0.0f);
        std::fill (ringR.begin(), ringR.begin() + fill, 0.0f);
        ringRead.store (0);
        ringWritten.store (fill);
    }
    protectActive.store (samples);
}

void Engine::waitAheadIdle()
{
    for (int i = 0; aheadBusy.load() && i < 5000; ++i)
        juce::Thread::sleep (1);
}

bool Engine::renderAhead()
{
    // Busy first, then the checks: whoever stops it (export, a new device) sets its flag first and
    // then waits for this one, so one of the two always sees the other.
    aheadBusy.store (true);
    struct Idle { std::atomic<bool>& busy; ~Idle() { busy.store (false); } } idle { aheadBusy };
    const int target = protectActive.load();
    if (target <= 0 || exportActive.load())
        return false;
    const int n = juce::jmin (blockSize, aheadBuffer.getNumSamples());
    if (ringWritten.load() - ringRead.load() >= target + n)
        return false;
    const auto epoch = ringEpoch.load();
    const auto started = juce::Time::getMillisecondCounterHiRes();
    float* ptrs[2] = { aheadBuffer.getWritePointer (0), aheadBuffer.getWritePointer (1) };
    process (ptrs, 2, n);
    const auto load = (juce::Time::getMillisecondCounterHiRes() - started) / (1000.0 * n / sampleRate);
    {
        const juce::SpinLock::ScopedLockType sl (ringLock);
        if (ringEpoch.load() != epoch || protectActive.load() <= 0)
            return true;
        const auto w = ringWritten.load();
        for (int i = 0; i < n; ++i)
        {
            const auto at = (size_t) ((w + i) & (kRing - 1));
            ringL[at] = ptrs[0][i];
            ringR[at] = ptrs[1][i];
        }
        ringWritten.store (w + n);
    }
    accountBlock (load, false);
    return true;
}

void Engine::readAhead (float* const* outputs, int numOutputs, int numSamples)
{
    const auto r = ringRead.load();
    const auto held = ringWritten.load() - r;
    const int n = (int) juce::jlimit<juce::int64> (0, numSamples, held);
    for (int c = 0; c < numOutputs; ++c)
    {
        if (outputs[c] == nullptr)
            continue;
        for (int i = 0; i < n; ++i)
        {
            const auto at = (size_t) ((r + i) & (kRing - 1));
            outputs[c][i] = numOutputs == 1 ? 0.5f * (ringL[at] + ringR[at]) : (c == 0 ? ringL[at] : c == 1 ? ringR[at] : 0.0f);
        }
        if (n < numSamples)
            juce::FloatVectorOperations::clear (outputs[c] + n, numSamples - n);
    }
    ringRead.store (r + n);
    const juce::SpinLock::ScopedLockType sl (statsLock);
    const auto heldMs = 1000.0 * (double) held / sampleRate;
    stats.minAheadMs = stats.minAheadMs < 0 ? heldMs : juce::jmin (stats.minAheadMs, heldMs);
    // The buffer ran dry: that is a cut, now.
    if (n < numSamples)
        stats.overruns++;
}

namespace
{
/** Milliseconds since `from` (high resolution ticks). */
double msSince (juce::int64 from)
{
    return juce::Time::highResolutionTicksToSeconds (juce::Time::getHighResolutionTicks() - from) * 1000.0;
}
} // namespace

Engine::Stats Engine::takeStats()
{
    Stats out;
    {
        const juce::SpinLock::ScopedLockType sl (statsLock);
        out = stats;
        stats = {};
    }
    // The driver's own count of dropouts (WASAPI counts them), as the change since the last call.
    if (auto* d = device.getCurrentAudioDevice())
    {
        const int now = d->getXRunCount();
        if (now >= 0)
        {
            out.xruns = lastXRuns >= 0 ? juce::jmax (0, now - lastXRuns) : 0;
            lastXRuns = now;
        }
    }
    return out;
}

void Engine::process (float* const* outputs, int numOutputs, int numSamples)
{
    for (int c = 0; c < numOutputs; ++c)
        if (outputs[c] != nullptr)
            juce::FloatVectorOperations::clear (outputs[c], numSamples);

    auto tick = juce::Time::getHighResolutionTicks();
    const juce::SpinLock::ScopedLockType sl (lock);
    blockWait = msSince (tick);
    const auto start = position.load();
    const auto end = start + numSamples;

    // DI3: the keys first, reading ahead the notes still to play.
    if (! keys.empty())
        fillKeys (start, numSamples);
    // Due events go to their slot's buffer at their exact sample; late ones at sample 0.
    for (auto& m : midi)
        m.clear();
    soundsEvents.clear();
    int late = 0;
    auto it = pending.begin();
    while (it != pending.end())
    {
        if (it->at < end)
        {
            if (it->at < start)
                ++late;
            const auto offset = (int) juce::jlimit<juce::int64> (0, numSamples - 1, it->at - start);
            if (it->slot == kSoundsSlot)
            {
                // A2: the strip is the synth channel; without one (before A2), the MIDI channel.
                const int channel = it->strip >= 0 ? it->strip : it->message.getChannel() - 1;
                touch (channel);
                soundsEvents.push_back ({ offset, channel, it->message });
            }
            else
            {
                midi[(size_t) it->slot].addEvent (it->message, offset);
                if (const int ch = it->message.getChannel(); ch > 0)
                    channelsSent[(size_t) it->slot] = (juce::uint16) (channelsSent[(size_t) it->slot] | (1 << (ch - 1)));
            }
            it = pending.erase (it);
        }
        else
            ++it;
    }
    // In time order, keeping the order they came in at the same sample (as a MidiBuffer does).
    for (size_t i = 1; i < soundsEvents.size(); ++i)
        for (size_t j = i; j > 0 && soundsEvents[j - 1].offset > soundsEvents[j].offset; --j)
            std::swap (soundsEvents[j - 1], soundsEvents[j]);
    // Where the song is, for the plugins of this block (F2.2, 04/11/2026).
    applyTransport (start, numSamples);

    if (late > 0)
    {
        const juce::SpinLock::ScopedLockType st (statsLock);
        stats.late += late;
    }

    if (scratches[0].getNumSamples() < numSamples)
        ensureScratch (2, numSamples);
    // F2.2: one strip per track (A2: numbered by Four Hands), its reverb send and the master.
    if (strips.getNumSamples() < numSamples)
    {
        strips.setSize (2 * kStrips, numSamples, false, false, true);
        sends.setSize (kStrips, numSamples, false, false, true);
        master.setSize (2, numSamples, false, false, true);
        busIn.setSize (1, numSamples, false, false, true);
        busBuffers.setSize (2 * kBuses, numSamples, false, false, true);
        masterIn.setSize (2, numSamples, false, false, true);
        edgeBuffer.setSize (2, numSamples, false, false, true);
    }
    // F2.2 part D: with Four Hands' routing, strips go to buses or to the master's input.
    auto* r = routing.get();
    masterIn.clear (0, numSamples);
    masterIn.clear (1, numSamples);
    // Only the strips in use: a song with 20 tracks does not pay for 512.
    const int inUse = used.load();
    for (int s = 0; s < inUse; ++s)
    {
        strips.clear (2 * s, 0, numSamples);
        strips.clear (2 * s + 1, 0, numSamples);
        sends.clear (s, 0, numSamples);
        blockStrip[(size_t) s] = 0;
    }
    master.clear (0, numSamples);
    busIn.clear (0, numSamples);

    // P3 (docs/audio-engine.md, 12): the instruments at once, on several cores, the heaviest of the
    // last block first (the block lasts as long as its slowest core).
    jobStart = start;
    jobSamples = numSamples;
    stripPtrs = strips.getArrayOfWritePointers();
    sendPtrs = sends.getArrayOfWritePointers();
    jobCount = 0;
    for (int s = 0; s < inUse; ++s)
        if (live[(size_t) s] != nullptr)
            jobStrips[(size_t) jobCount++] = s;
    sortJobs();
    audioWorkers.run (jobCount, &Engine::instrumentJob, this);
    tick = juce::Time::getHighResolutionTicks();
    if (auto* sounds = static_cast<SoundFontSynth*> (live[(size_t) kSoundsSlot]))
        sounds->processSplit (soundsEvents, numSamples, strips.getArrayOfWritePointers(), sends.getArrayOfWritePointers(),
                              (r != nullptr ? masterIn : master).getWritePointer (0), (r != nullptr ? masterIn : master).getWritePointer (1));

    blockSounds = msSince (tick);
    // Insert effects (F2.2 part C), then the delay that lines every strip up with the slowest one:
    // every strip at once too (P3), after the built-in sounds have written theirs.
    const int comp = maxLatency.load();
    jobCount = 0;
    for (int ch = 0; ch < inUse; ++ch)
    {
        auto* chain = chains[(size_t) ch].get();
        const int own = stripLatency[(size_t) ch].load();
        if (stemsOn && stemOfSource[(size_t) ch] >= 0)
            tapStem (stemOfSource[(size_t) ch], strips.getReadPointer (2 * ch), strips.getReadPointer (2 * ch + 1), numSamples);
        if ((chain != nullptr && ! chain->inserts.empty()) || comp > own)
            jobStrips[(size_t) jobCount++] = ch;
    }
    sortJobs();
    audioWorkers.run (jobCount, &Engine::chainJob, this);
    for (int s = 0; s < inUse; ++s)
        lastStripCost[(size_t) s] = blockStrip[(size_t) s];

    tick = juce::Time::getHighResolutionTicks();
    if (r != nullptr)
        mixRouted (*r, inUse, numSamples);
    else
        mixLegacy (inUse, numSamples);
    if (auto* mc = chains[(size_t) kMasterChain].get(); mc != nullptr && ! mc->inserts.empty())
        runChain (*mc, master.getWritePointer (0), master.getWritePointer (1), numSamples, comp + (r != nullptr ? r->masterInDelay : 0));
    if (masterLane >= 0)
        faderAt (master.getWritePointer (0), master.getWritePointer (1), numSamples, start - lineReach(), 1.0, 0.0, masterLane, -1);
    else if (const auto mg = (float) masterGain.load(); mg != 1.0f)
    {
        juce::FloatVectorOperations::multiply (master.getWritePointer (0), mg, numSamples);
        juce::FloatVectorOperations::multiply (master.getWritePointer (1), mg, numSamples);
    }
    meters[(size_t) kStrips].add (master.getReadPointer (0), master.getReadPointer (1), numSamples);
    blockMix = msSince (tick);
    tick = juce::Time::getHighResolutionTicks();
    analyse (inUse, numSamples);
    blockAnalysis = msSince (tick);

    for (int c = 0; c < numOutputs; ++c)
        if (outputs[c] != nullptr)
        {
            if (numOutputs == 1)
            {
                juce::FloatVectorOperations::copyWithMultiply (outputs[c], master.getReadPointer (0), 0.5f, numSamples);
                juce::FloatVectorOperations::addWithMultiply (outputs[c], master.getReadPointer (1), 0.5f, numSamples);
            }
            else if (c < 2)
                juce::FloatVectorOperations::copy (outputs[c], master.getReadPointer (c), numSamples);
        }
    // A/B with the reference: what is heard changes, never what is measured or exported.
    if (referenceOn.load() && ! exportActive.load())
        playReference (outputs, numOutputs, numSamples);
    if (! exportActive.load())
        playPreview (outputs, numOutputs, numSamples);
    if (! lanes.empty())
        pruneLanes (end - lineReach());
    position.store (end);
}

void Engine::playPreview (float* const* outputs, int numOutputs, int numSamples)
{
    // What leaves the master now left the instruments a while ago: the plugins' whole latency.
    const auto& info = transport.info;
    Preview::Song song;
    song.playing = info.getIsPlaying();
    song.bpm = juce::jmax (1.0, info.getBpm().orFallback (120.0));
    song.beat = info.getPpqPosition().orFallback (0.0) - (double) pluginLatency() / sampleRate * song.bpm / 60.0;
    if (const auto meter = info.getTimeSignature())
        song.barLength = meter->numerator * 4.0 / juce::jmax (1, meter->denominator);
    song.bar = info.getPpqPositionOfLastBarStart().orFallback (0.0);
    while (song.beat < song.bar)
        song.bar -= song.barLength;
    samplePreview.render (outputs, numOutputs, numSamples, song);
}

void Engine::setReference (std::unique_ptr<ReferenceAudio> reference)
{
    auto play = reference != nullptr ? resampleReference (*reference, sampleRate) : juce::AudioBuffer<float>();
    const juce::SpinLock::ScopedLockType sl (referenceLock);
    referenceSource = std::move (reference);
    referencePlay = std::move (play);
    referencePos = 0;
}

void Engine::listenToReference (bool on, float gain)
{
    referenceGain.store (juce::jlimit (0.0f, 16.0f, gain));
    referenceOn.store (on);
}

bool Engine::hasReference() const
{
    const juce::SpinLock::ScopedLockType sl (referenceLock);
    return referencePlay.getNumSamples() > 0;
}

void Engine::playReference (float* const* outputs, int numOutputs, int numSamples)
{
    // The message thread only holds the lock to swap the buffer: if it does now, the mix plays
    // for this block.
    const juce::SpinLock::ScopedTryLockType tl (referenceLock);
    const int length = referencePlay.getNumSamples();
    if (! tl.isLocked() || length == 0)
        return;
    const float gain = referenceGain.load();
    // It moves while the song plays, and loops: switching back and forth keeps each where it was.
    const bool moving = current.playing;
    for (int c = 0; c < numOutputs; ++c)
        if (outputs[c] != nullptr)
            juce::FloatVectorOperations::clear (outputs[c], numSamples);
    if (! moving)
        return;
    int done = 0;
    while (done < numSamples)
    {
        const int pos = (int) (referencePos % length);
        const int n = juce::jmin (numSamples - done, length - pos);
        for (int c = 0; c < numOutputs; ++c)
        {
            if (outputs[c] == nullptr)
                continue;
            if (numOutputs == 1)
            {
                juce::FloatVectorOperations::addWithMultiply (outputs[c] + done, referencePlay.getReadPointer (0, pos), 0.5f * gain, n);
                juce::FloatVectorOperations::addWithMultiply (outputs[c] + done, referencePlay.getReadPointer (1, pos), 0.5f * gain, n);
            }
            else if (c < 2)
                juce::FloatVectorOperations::copyWithMultiply (outputs[c] + done, referencePlay.getReadPointer (c, pos), gain, n);
        }
        done += n;
        referencePos = (referencePos + n) % length;
    }
}

void Engine::scheduleTransport (double delaySeconds, const TransportPoint& point)
{
    scheduleTransportAt (position.load() + (juce::int64) std::llround (juce::jmax (0.0, delaySeconds) * sampleRate), point);
}

void Engine::scheduleTransportAt (juce::int64 at, const TransportPoint& point)
{
    const juce::SpinLock::ScopedLockType sl (lock);
    pendingTransport.push_back ({ at, point });
}

void Engine::applyTransport (juce::int64 start, int numSamples)
{
    // Points due in this block set where the song is at its first sample (a point a few samples
    // into the block is moved back by that much at its tempo; a late one, forward).
    const auto end = start + numSamples;
    for (auto it = pendingTransport.begin(); it != pendingTransport.end();)
    {
        if (it->first >= end)
        {
            ++it;
            continue;
        }
        current = it->second;
        if (current.playing)
            current.ppq -= (double) (it->first - start) / sampleRate * current.bpm / 60.0;
        it = pendingTransport.erase (it);
    }
    auto& info = transport.info;
    info.setIsPlaying (current.playing);
    info.setIsRecording (false);
    info.setBpm (current.bpm);
    info.setTimeSignature (juce::AudioPlayHead::TimeSignature { current.num, current.den });
    info.setPpqPosition (current.ppq);
    info.setPpqPositionOfLastBarStart (current.bar);
    const double seconds = current.ppq * 60.0 / juce::jmax (1.0, current.bpm);
    info.setTimeInSeconds (seconds);
    info.setTimeInSamples ((juce::int64) std::llround (seconds * sampleRate));
    info.setIsLooping (false);
    // The next block starts this much further on.
    if (current.playing)
    {
        current.ppq += (double) numSamples / sampleRate * current.bpm / 60.0;
        const double barLength = current.num * 4.0 / juce::jmax (1, current.den);
        while (current.ppq >= current.bar + barLength)
            current.bar += barLength;
    }
}

void Engine::Meter::add (const float* L, const float* R, int n)
{
    for (int i = 0; i < n; ++i)
    {
        const float a = juce::jmax (std::abs (L[i]), std::abs (R[i]));
        peak = juce::jmax (peak, a);
        totalPeak = juce::jmax (totalPeak, a);
        if (a > 1.0f)
            ++clips;
        const double sq = 0.5 * ((double) L[i] * L[i] + (double) R[i] * R[i]);
        sum += sq;
        totalSum += sq;
    }
    count += n;
    totalCount += n;
}

namespace
{
/** Balance: the far side stays, the near side follows a quarter cosine (as the strips always did). */
inline void applyFader (float* L, float* R, int n, double gain, double pan)
{
    const float gL = (float) (gain * (pan <= 0 ? 1.0 : std::cos (pan * juce::MathConstants<double>::halfPi)));
    const float gR = (float) (gain * (pan >= 0 ? 1.0 : std::cos (-pan * juce::MathConstants<double>::halfPi)));
    if (gL != 1.0f)
        juce::FloatVectorOperations::multiply (L, gL, n);
    if (gR != 1.0f)
        juce::FloatVectorOperations::multiply (R, gR, n);
}

/**
 * What a plugin track's strip sent to the GS reverb before part D, against the built-in sounds'
 * own CC91 send (measured 03/11/2026, see ReverbFx): only for renders without Four Hands' routing.
 */
constexpr double kLegacySendMatch = 1.8;
} // namespace

void Engine::mixLegacy (int inUse, int numSamples)
{
    // Before part D: strips into the master; the built-in sounds' CC91 send into the GS reverb.
    float* busData = busIn.getWritePointer (0);
    for (int ch = 0; ch < inUse; ++ch)
    {
        const auto& p = mix[(size_t) ch];
        float* L = strips.getWritePointer (2 * ch);
        float* R = strips.getWritePointer (2 * ch + 1);
        if (! p.on)
        {
            juce::FloatVectorOperations::clear (L, numSamples);
            juce::FloatVectorOperations::clear (R, numSamples);
            meters[(size_t) ch].add (L, R, numSamples);
            continue;
        }
        faderAt (L, R, numSamples, position.load() - maxLatency.load(), p.gain, p.pan, stripGainLane[(size_t) ch], stripPanLane[(size_t) ch]);
        meters[(size_t) ch].add (L, R, numSamples);
        master.addFrom (0, 0, L, numSamples);
        master.addFrom (1, 0, R, numSamples);
        juce::FloatVectorOperations::add (busData, sends.getReadPointer (ch), numSamples);
    }
    if (busReverb != nullptr)
        busReverb->process (busData, master.getWritePointer (0), master.getWritePointer (1), 0, numSamples);
}

void Engine::mixRouted (Routing& r, int inUse, int numSamples)
{
    const int nb = r.busesInUse;
    for (int c = 0; c < 2 * nb; ++c)
        busBuffers.clear (c, 0, numSamples);
    // Stems: what is in the master's input already is the built-in sounds' chorus (processSplit).
    const int builtInPair = 2 * stemCount + 2;
    if (stemsOn)
        for (int i = 0; i < stemCount; ++i)
            if (! stemIsSource (i)) // tapped already, before its effects
                for (int c = 0; c < 2; ++c)
                    stemBuffers.clear (2 * i + c, 0, numSamples);
    if (stemsOn && stemBuiltIn >= 0)
        for (int c = 0; c < 2; ++c)
            stemBuffers.copyFrom (builtInPair + c, 0, masterIn, c, 0, numSamples);
    auto addTo = [this, numSamples] (int bus, const float* L, const float* R, float level) {
        float* dL = bus >= 0 ? busBuffers.getWritePointer (2 * bus) : masterIn.getWritePointer (0);
        float* dR = bus >= 0 ? busBuffers.getWritePointer (2 * bus + 1) : masterIn.getWritePointer (1);
        if (level == 1.0f)
        {
            juce::FloatVectorOperations::add (dL, L, numSamples);
            juce::FloatVectorOperations::add (dR, R, numSamples);
        }
        else if (level > 0.0f)
        {
            juce::FloatVectorOperations::addWithMultiply (dL, L, level, numSamples);
            juce::FloatVectorOperations::addWithMultiply (dR, R, level, numSamples);
        }
    };

    // The strips: sends before the fader, fader and balance, meter, output, sends after it.
    for (int ch = 0; ch < inUse; ++ch)
    {
        const auto& p = mix[(size_t) ch];
        const auto& route = r.strips[(size_t) ch];
        float* L = strips.getWritePointer (2 * ch);
        float* R = strips.getWritePointer (2 * ch + 1);
        if (stemsOn && stemBeforeFader[(size_t) ch] >= 0)
            tapStem (stemBeforeFader[(size_t) ch], L, R, numSamples);
        if (! p.on)
        {
            juce::FloatVectorOperations::clear (L, numSamples);
            juce::FloatVectorOperations::clear (R, numSamples);
            meters[(size_t) ch].add (L, R, numSamples);
            continue;
        }
        // The lines fall on the sound: every strip has waited for the slowest by now.
        const auto start = position.load() - maxLatency.load();
        auto sendTo = [&] (int bus, float level) {
            if (const int lane = sendLanes.empty() ? -1 : sendLane (ch, bus); lane >= 0)
                addRamped (busBuffers.getWritePointer (2 * bus), busBuffers.getWritePointer (2 * bus + 1), L, R, numSamples, start, lane);
            else
                addTo (bus, L, R, level);
        };
        for (const auto& send : route.sends)
            if (send.pre && send.bus < nb)
                sendTo (send.bus, send.level);
        const int gainLane = stripGainLane[(size_t) ch];
        faderAt (L, R, numSamples, start, p.gain, p.pan, gainLane, stripPanLane[(size_t) ch]);
        meters[(size_t) ch].add (L, R, numSamples);
        if (stemsOn && stemOfStrip[(size_t) ch] >= 0)
            tapStem (stemOfStrip[(size_t) ch], L, R, numSamples);
        addTo (route.out < nb ? route.out : -1, L, R, 1.0f);
        for (const auto& send : route.sends)
            if (! send.pre && send.bus < nb)
                sendTo (send.bus, send.level);
        // The built-in instruments' own reverb follows the fader: with a lane, its value mid-block.
        const double faderGain = gainLane >= 0 ? lanes[(size_t) gainLane].linearAt (start + numSamples / 2) : p.gain;
        // What a built-in instrument sends to reverb on its own (its SoundFont's setting: 264 of the
        // 309 presets of MuseScore_General; CC91 is 0 now), after the fader. It is part of the
        // sound (04/11/2026): the GS reverb inside the engine, into the master, as always;
        // or a bus, if Four Hands names one.
        if (r.instrumentReverb >= 0 && r.instrumentReverb < nb)
        {
            const auto g = (float) (faderGain / kLegacySendMatch);
            juce::FloatVectorOperations::addWithMultiply (busBuffers.getWritePointer (2 * r.instrumentReverb), sends.getReadPointer (ch), g, numSamples);
            juce::FloatVectorOperations::addWithMultiply (busBuffers.getWritePointer (2 * r.instrumentReverb + 1), sends.getReadPointer (ch), g, numSamples);
        }
        else
            juce::FloatVectorOperations::addWithMultiply (busIn.getWritePointer (0), sends.getReadPointer (ch), (float) faderGain, numSamples);
    }
    if (r.instrumentReverb < 0 && busReverb != nullptr)
    {
        if (stemsOn && stemBuiltIn >= 0)
        {
            // The same reverb, kept apart for its stem and then added to the master's input.
            const int scratchPair = builtInPair + 2;
            stemBuffers.clear (scratchPair, 0, numSamples);
            stemBuffers.clear (scratchPair + 1, 0, numSamples);
            busReverb->process (busIn.getReadPointer (0), stemBuffers.getWritePointer (scratchPair), stemBuffers.getWritePointer (scratchPair + 1), 0, numSamples);
            for (int c = 0; c < 2; ++c)
            {
                masterIn.addFrom (c, 0, stemBuffers, scratchPair + c, 0, numSamples);
                stemBuffers.addFrom (builtInPair + c, 0, stemBuffers, scratchPair + c, 0, numSamples);
            }
        }
        else
            busReverb->process (busIn.getReadPointer (0), masterIn.getWritePointer (0), masterIn.getWritePointer (1), 0, numSamples);
    }

    // What came from the strips waits for the slowest path into its bus, and into the master.
    for (int b : r.order)
        if (b < nb && r.busInDelay[(size_t) b] > 0)
        {
            float* lines[2] = { busBuffers.getWritePointer (2 * b), busBuffers.getWritePointer (2 * b + 1) };
            r.busInLines[(size_t) b].process (lines, 2, numSamples, r.busInDelay[(size_t) b]);
        }
    if (r.masterInDelay > 0)
    {
        float* lines[2] = { masterIn.getWritePointer (0), masterIn.getWritePointer (1) };
        r.masterInLine.process (lines, 2, numSamples, r.masterInDelay);
    }

    // The buses, each after those that feed it: chain, sends before the fader, fader, the rest.
    // P3: by levels (a bus is one level past every bus that feeds it); the chains of a level run at
    // once on the audio threads, then its faders and sends, in order, feed the next levels.
    int levels = 0;
    for (int b : r.order)
        if (b < nb)
            busLevel[(size_t) b] = 0;
    for (int b : r.order)
        if (b < nb)
            for (const auto& e : r.edges[(size_t) b])
                if (e.to >= 0 && e.to < nb)
                {
                    busLevel[(size_t) e.to] = juce::jmax (busLevel[(size_t) e.to], busLevel[(size_t) b] + 1);
                    levels = juce::jmax (levels, busLevel[(size_t) e.to]);
                }
    busPtrs = busBuffers.getArrayOfWritePointers();
    for (int level = 0; level <= levels; ++level)
    {
        jobCount = 0;
        for (int b : r.order)
            if (b < nb && busLevel[(size_t) b] == level)
                if (auto* chain = chains[(size_t) (kBusChain + b)].get(); chain != nullptr && ! chain->inserts.empty())
                    jobBuses[(size_t) jobCount++] = b;
        audioWorkers.run (jobCount, &Engine::busChainJob, this);
        busLevelRest (r, level, numSamples);
    }
    finishMix (r, numSamples);
}

void Engine::busLevelRest (Routing& r, int level, int numSamples)
{
    const int nb = r.busesInUse;
    auto addTo = [this, numSamples] (int bus, const float* L, const float* R, float lvl) {
        float* dL = bus >= 0 ? busBuffers.getWritePointer (2 * bus) : masterIn.getWritePointer (0);
        float* dR = bus >= 0 ? busBuffers.getWritePointer (2 * bus + 1) : masterIn.getWritePointer (1);
        if (lvl == 1.0f)
        {
            juce::FloatVectorOperations::add (dL, L, numSamples);
            juce::FloatVectorOperations::add (dR, R, numSamples);
        }
        else if (lvl > 0.0f)
        {
            juce::FloatVectorOperations::addWithMultiply (dL, L, lvl, numSamples);
            juce::FloatVectorOperations::addWithMultiply (dR, R, lvl, numSamples);
        }
    };
    for (int b : r.order)
    {
        if (b >= nb || busLevel[(size_t) b] != level)
            continue;
        float* L = busBuffers.getWritePointer (2 * b);
        float* R = busBuffers.getWritePointer (2 * b + 1);
        const auto& bm = busMix[(size_t) b];
        if (! bm.on)
        {
            juce::FloatVectorOperations::clear (L, numSamples);
            juce::FloatVectorOperations::clear (R, numSamples);
            busMeters[(size_t) b].add (L, R, numSamples);
            continue;
        }
        const auto* own = chains[(size_t) (kBusChain + b)].get();
        const auto start = position.load() - maxLatency.load() - r.busInDelay[(size_t) b] - (own != nullptr ? own->latency : 0);
        auto edge = [&] (Edge& e) {
            float* eL = edgeBuffer.getWritePointer (0);
            float* eR = edgeBuffer.getWritePointer (1);
            if (const int lane = e.send && ! sendLanes.empty() ? busSendLane (b, e.to) : -1; lane >= 0)
            {
                juce::FloatVectorOperations::clear (eL, numSamples);
                juce::FloatVectorOperations::clear (eR, numSamples);
                addRamped (eL, eR, L, R, numSamples, start, lane);
            }
            else
            {
                juce::FloatVectorOperations::copyWithMultiply (eL, L, e.level, numSamples);
                juce::FloatVectorOperations::copyWithMultiply (eR, R, e.level, numSamples);
            }
            if (e.delay > 0)
            {
                float* lines[2] = { eL, eR };
                e.line.process (lines, 2, numSamples, e.delay);
            }
            addTo (e.to < nb ? e.to : -1, eL, eR, 1.0f);
        };
        for (auto& e : r.edges[(size_t) b])
            if (e.pre)
                edge (e);
        faderAt (L, R, numSamples, start, bm.gain, bm.pan, busGainLane[(size_t) b], busPanLane[(size_t) b]);
        busMeters[(size_t) b].add (L, R, numSamples);
        if (stemsOn && stemOfBus[(size_t) b] >= 0)
            tapStem (stemOfBus[(size_t) b], L, R, numSamples);
        for (auto& e : r.edges[(size_t) b])
            if (! e.pre)
                edge (e);
    }
}

void Engine::finishMix (Routing& r, int numSamples)
{
    master.addFrom (0, 0, masterIn, 0, 0, numSamples);
    master.addFrom (1, 0, masterIn, 1, 0, numSamples);
    if (stemsOn)
        finishStems (r, numSamples);
}

void Engine::tapStem (int stem, const float* L, const float* R, int numSamples)
{
    stemBuffers.copyFrom (2 * stem, 0, L, numSamples);
    stemBuffers.copyFrom (2 * stem + 1, 0, R, numSamples);
}

void Engine::finishStems (Routing& r, int numSamples)
{
    // The master's input, for the sum check; the built-in sounds' effects into their stem; then every
    // stem delayed by what it lacks to reach the master (a stem that was not tapped stays silent).
    const int masterPair = 2 * stemCount;
    stemBuffers.copyFrom (masterPair, 0, masterIn, 0, 0, numSamples);
    stemBuffers.copyFrom (masterPair + 1, 0, masterIn, 1, 0, numSamples);
    if (stemBuiltIn >= 0)
    {
        const int builtInPair = masterPair + 2;
        stemBuffers.copyFrom (2 * stemBuiltIn, 0, stemBuffers, builtInPair, 0, numSamples);
        stemBuffers.copyFrom (2 * stemBuiltIn + 1, 0, stemBuffers, builtInPair + 1, 0, numSamples);
    }
    for (int i = 0; i < stemCount; ++i)
    {
        // stemBus: the bus a stem comes from, or -1 for a track or the built-in sounds (both reach the
        // master's input through its own delay line).
        const int bus = stemBus[(size_t) i];
        const int delay = stemDelay[(size_t) i] >= 0 ? stemDelay[(size_t) i] : bus >= 0 ? r.busToMaster[(size_t) bus] : r.masterInDelay;
        if (delay > 0)
        {
            float* lines[2] = { stemBuffers.getWritePointer (2 * i), stemBuffers.getWritePointer (2 * i + 1) };
            stemLines[(size_t) i].process (lines, 2, numSamples, delay);
        }
    }
}

void Engine::setMix (int strip, double gain, double pan, bool on)
{
    if (! juce::isPositiveAndBelow (strip, kStrips))
        return;
    const juce::SpinLock::ScopedLockType sl (lock);
    mix[(size_t) strip] = { juce::jlimit (0.0, 4.0, gain), juce::jlimit (-1.0, 1.0, pan), on };
    // A neutral strip does not need to be counted; one with a mix does (its plugin may come later).
    if (gain != 1.0 || pan != 0.0 || ! on)
        touch (strip);
}

void Engine::setBusMix (int bus, double gain, double pan, bool on)
{
    if (! juce::isPositiveAndBelow (bus, kBuses))
        return;
    const juce::SpinLock::ScopedLockType sl (lock);
    busMix[(size_t) bus] = { juce::jlimit (0.0, 4.0, gain), juce::jlimit (-1.0, 1.0, pan), on };
}

// -----------------------------------------------------------------------------
// Automation (F2.4, docs/audio-engine.md, 10.4)

namespace
{
/** Steps of the lines: short enough that a fade is smooth, long enough to cost nothing. */
constexpr int kAutoStep = 32;

double dbToGain (double db) { return db <= -100.0 ? 0.0 : std::pow (10.0, db / 20.0); }
} // namespace

double Engine::Lane::valueAt (juce::int64 sample) const
{
    if (points.empty())
        return held;
    auto next = std::upper_bound (points.begin(), points.end(), sample, [] (juce::int64 s, const auto& p) { return s < p.first; });
    if (next == points.begin())
        return hasHeld ? held : points.front().second;
    if (next == points.end())
        return points.back().second;
    const auto& a = *(next - 1);
    const auto& b = *next;
    const double t = (double) (sample - a.first) / (double) (b.first - a.first);
    return a.second + (b.second - a.second) * t;
}

double Engine::Lane::linearAt (juce::int64 sample) const
{
    const double v = valueAt (sample);
    return db ? dbToGain (v) : v;
}

int Engine::findLane (const AutomationTarget& target) const
{
    for (size_t i = 0; i < lanes.size(); ++i)
        if (lanes[i].target == target)
            return (int) i;
    return -1;
}

void Engine::reindexLanes()
{
    std::fill (stripGainLane.begin(), stripGainLane.end(), -1);
    std::fill (stripPanLane.begin(), stripPanLane.end(), -1);
    std::fill (busGainLane.begin(), busGainLane.end(), -1);
    std::fill (busPanLane.begin(), busPanLane.end(), -1);
    masterLane = -1;
    sendLanes.clear();
    paramLanes.clear();
    for (size_t i = 0; i < lanes.size(); ++i)
    {
        const auto& t = lanes[i].target;
        const bool strip = juce::isPositiveAndBelow (t.index, kStrips);
        const bool bus = juce::isPositiveAndBelow (t.index, kBuses);
        switch (t.kind)
        {
            case AutomationTarget::gain: if (strip) stripGainLane[(size_t) t.index] = (int) i; break;
            case AutomationTarget::pan: if (strip) stripPanLane[(size_t) t.index] = (int) i; break;
            case AutomationTarget::busGain: if (bus) busGainLane[(size_t) t.index] = (int) i; break;
            case AutomationTarget::busPan: if (bus) busPanLane[(size_t) t.index] = (int) i; break;
            case AutomationTarget::master: masterLane = (int) i; break;
            case AutomationTarget::send:
            case AutomationTarget::busSend: sendLanes.push_back ((int) i); break;
            case AutomationTarget::param: paramLanes.push_back ((int) i); break;
        }
    }
}

void Engine::automate (const AutomationTarget& target, bool db, const std::vector<AutomationPoint>& points, bool reset)
{
    const auto now = position.load();
    std::vector<std::pair<juce::int64, double>> at;
    at.reserve (points.size());
    for (const auto& p : points)
        at.push_back ({ now + (juce::int64) std::llround (juce::jmax (0.0, p.delay) * sampleRate), p.value });
    automateAt (target, db, at, reset, now);
}

void Engine::automateAt (const AutomationTarget& target, bool db, const std::vector<std::pair<juce::int64, double>>& points, bool reset, juce::int64 resetAt)
{
    const juce::SpinLock::ScopedLockType sl (lock);
    int i = findLane (target);
    if (i < 0)
    {
        Lane lane;
        lane.target = target;
        lanes.push_back (std::move (lane));
        i = (int) lanes.size() - 1;
        reindexLanes();
        if (target.kind == AutomationTarget::gain || target.kind == AutomationTarget::pan || target.kind == AutomationTarget::send)
            touch (target.index);
    }
    auto& lane = lanes[(size_t) i];
    if (lane.db != db && ! lane.points.empty())
        lane.points.clear();
    lane.db = db;
    if (reset)
    {
        // What it is worth then stays as the line's start: a jump of the cursor glides, never clicks.
        if (! lane.points.empty() || lane.hasHeld)
        {
            lane.held = lane.valueAt (resetAt);
            lane.hasHeld = true;
        }
        lane.points.clear();
    }
    for (const auto& [at, value] : points)
    {
        auto it = std::lower_bound (lane.points.begin(), lane.points.end(), at, [] (const auto& q, juce::int64 s) { return q.first < s; });
        if (it != lane.points.end() && it->first == at)
            it->second = value;
        else
            lane.points.insert (it, { at, value });
    }
}

void Engine::clearAutomation (const AutomationTarget& target)
{
    const juce::SpinLock::ScopedLockType sl (lock);
    if (const int i = findLane (target); i >= 0)
    {
        lanes.erase (lanes.begin() + i);
        reindexLanes();
    }
}

void Engine::clearAllAutomation()
{
    const juce::SpinLock::ScopedLockType sl (lock);
    lanes.clear();
    reindexLanes();
}

double Engine::automationValue (const AutomationTarget& target)
{
    const juce::SpinLock::ScopedLockType sl (lock);
    const int i = findLane (target);
    return i < 0 ? std::numeric_limits<double>::quiet_NaN() : lanes[(size_t) i].valueAt (position.load());
}

int Engine::automationLanes()
{
    const juce::SpinLock::ScopedLockType sl (lock);
    return (int) lanes.size();
}

void Engine::freezeLanes (juce::int64 sample)
{
    for (auto& lane : lanes)
    {
        if (! lane.points.empty())
        {
            lane.held = lane.valueAt (sample);
            lane.hasHeld = true;
        }
        lane.points.clear();
    }
}

void Engine::pruneLanes (juce::int64 sample)
{
    for (auto& lane : lanes)
    {
        // Keep the last point at or before `sample`: the next line starts from it.
        auto past = std::upper_bound (lane.points.begin(), lane.points.end(), sample, [] (juce::int64 s, const auto& p) { return s < p.first; });
        if (past - lane.points.begin() > 1)
            lane.points.erase (lane.points.begin(), past - 1);
    }
}

int Engine::lineReach() const
{
    const auto* mc = chains[(size_t) kMasterChain].get();
    return maxLatency.load() + (routing != nullptr ? routing->masterInDelay : 0) + (mc != nullptr ? mc->latency : 0);
}

int Engine::sendLane (int strip, int bus) const
{
    for (int i : sendLanes)
        if (const auto& t = lanes[(size_t) i].target; t.kind == AutomationTarget::send && t.index == strip && t.to == bus)
            return i;
    return -1;
}

int Engine::busSendLane (int bus, int to) const
{
    for (int i : sendLanes)
        if (const auto& t = lanes[(size_t) i].target; t.kind == AutomationTarget::busSend && t.index == bus && t.to == to)
            return i;
    return -1;
}

void Engine::faderAt (float* L, float* R, int n, juce::int64 start, double gain, double pan, int gainLane, int panLane)
{
    if (gainLane < 0 && panLane < 0)
    {
        applyFader (L, R, n, gain, pan);
        return;
    }
    auto sides = [] (double g, double p, double& l, double& r) {
        l = g * (p <= 0 ? 1.0 : std::cos (p * juce::MathConstants<double>::halfPi));
        r = g * (p >= 0 ? 1.0 : std::cos (-p * juce::MathConstants<double>::halfPi));
    };
    auto at = [&] (juce::int64 s, double& l, double& r) {
        const double g = gainLane >= 0 ? lanes[(size_t) gainLane].linearAt (s) : gain;
        const double p = panLane >= 0 ? juce::jlimit (-1.0, 1.0, lanes[(size_t) panLane].valueAt (s)) : pan;
        sides (g, p, l, r);
    };
    double l0, r0;
    at (start, l0, r0);
    for (int i = 0; i < n; i += kAutoStep)
    {
        const int m = juce::jmin (kAutoStep, n - i);
        double l1, r1;
        at (start + i + m, l1, r1);
        for (int k = 0; k < m; ++k)
        {
            const double f = (double) k / m;
            L[i + k] *= (float) (l0 + (l1 - l0) * f);
            R[i + k] *= (float) (r0 + (r1 - r0) * f);
        }
        l0 = l1;
        r0 = r1;
    }
}

void Engine::addRamped (float* dL, float* dR, const float* L, const float* R, int n, juce::int64 start, int lane)
{
    const auto& ln = lanes[(size_t) lane];
    double g0 = juce::jlimit (0.0, 4.0, ln.linearAt (start));
    for (int i = 0; i < n; i += kAutoStep)
    {
        const int m = juce::jmin (kAutoStep, n - i);
        const double g1 = juce::jlimit (0.0, 4.0, ln.linearAt (start + i + m));
        for (int k = 0; k < m; ++k)
        {
            const auto g = (float) (g0 + (g1 - g0) * k / m);
            dL[i + k] += L[i + k] * g;
            dR[i + k] += R[i + k] * g;
        }
        g0 = g1;
    }
}

void Engine::applyPluginLanes (juce::AudioProcessor& p, const juce::String& id, int slot, juce::int64 start)
{
    const auto& params = p.getParameters();
    for (int i : paramLanes)
    {
        auto& lane = lanes[(size_t) i];
        const auto& t = lane.target;
        const bool mine = id.isNotEmpty() ? t.id == id : (t.id.isEmpty() && t.index == slot);
        if (! mine || ! juce::isPositiveAndBelow (t.paramIndex, params.size()))
            continue;
        const auto v = (float) juce::jlimit (0.0, 1.0, lane.valueAt (start));
        if (v == lane.lastSent)
            continue;
        // Not "NotifyingHost": the host is us, and the song already knows its automation.
        params[t.paramIndex]->setValue (v);
        lane.lastSent = v;
    }
}

void Engine::setRouting (std::vector<std::pair<int, Route>> stripRoutes, std::vector<std::pair<int, Route>> busRoutes, std::vector<int> order, int instrumentReverb)
{
    routingConfig = { std::move (stripRoutes), std::move (busRoutes), std::move (order), instrumentReverb };
    hasRouting = true;
    for (const auto& [s, route] : routingConfig.strips)
        if (juce::isPositiveAndBelow (s, kStrips) && (route.out >= 0 || ! route.sends.empty()))
            touch (s);
    rebuildRouting();
}

void Engine::rebuildRouting()
{
    if (! hasRouting)
        return;
    auto next = std::make_shared<Routing>();
    const auto& cfg = routingConfig;
    auto validBus = [] (int b) { return juce::isPositiveAndBelow (b, kBuses); };
    std::vector<bool> inOrder ((size_t) kBuses, false);
    for (int b : cfg.order)
        if (validBus (b) && ! inOrder[(size_t) b])
        {
            inOrder[(size_t) b] = true;
            next->order.push_back (b);
        }
    // Only buses that are processed can be fed; anything else goes to the master.
    auto clean = [&] (Route route) {
        if (! (validBus (route.out) && inOrder[(size_t) route.out]))
            route.out = -1;
        std::vector<Route::Send> kept;
        for (const auto& send : route.sends)
            if (validBus (send.bus) && inOrder[(size_t) send.bus])
                kept.push_back ({ send.bus, juce::jlimit (0.0f, 1.0f, send.level), send.pre });
        route.sends = std::move (kept);
        return route;
    };
    int most = -1;
    for (int b : next->order)
        most = juce::jmax (most, b);
    next->busesInUse = most + 1;
    for (const auto& [s, route] : cfg.strips)
        if (juce::isPositiveAndBelow (s, kStrips))
            next->strips[(size_t) s] = clean (route);
    for (const auto& [b, route] : cfg.buses)
        if (validBus (b))
            next->buses[(size_t) b] = clean (route);
    next->instrumentReverb = validBus (cfg.instrumentReverb) && inOrder[(size_t) cfg.instrumentReverb] ? cfg.instrumentReverb : -1;

    // Compensation: every input of a bus (and of the master) arrives with the slowest of them.
    const int t0 = maxLatency.load();
    std::vector<int> arrive ((size_t) kBuses, t0), leave ((size_t) kBuses, t0), latency ((size_t) kBuses, 0);
    int masterArrive = t0;
    for (int b : next->order)
    {
        latency[(size_t) b] = chainLatency (kBusChain + b);
        leave[(size_t) b] = arrive[(size_t) b] + latency[(size_t) b];
        const auto& route = next->buses[(size_t) b];
        auto reach = [&] (int to) {
            if (to < 0)
                masterArrive = juce::jmax (masterArrive, leave[(size_t) b]);
            else
                arrive[(size_t) to] = juce::jmax (arrive[(size_t) to], leave[(size_t) b]);
        };
        reach (route.out);
        for (const auto& send : route.sends)
            reach (send.bus);
    }
    // A bus whose input changed after it was reached (a send from a later bus) would break the
    // order; Four Hands sends a topological order, so `arrive` is final here.
    for (int b : next->order)
    {
        next->busInDelay[(size_t) b] = arrive[(size_t) b] - t0;
        if (next->busInDelay[(size_t) b] > 0)
            next->busInLines[(size_t) b].setSize (next->busInDelay[(size_t) b]);
        const auto& route = next->buses[(size_t) b];
        auto add = [&] (int to, float level, bool pre, bool send) {
            Edge e;
            e.to = to;
            e.send = send;
            e.level = level;
            e.pre = pre;
            e.delay = (to < 0 ? masterArrive : arrive[(size_t) to]) - leave[(size_t) b];
            if (e.delay > 0)
                e.line.setSize (e.delay);
            next->edges[(size_t) b].push_back (std::move (e));
        };
        add (route.out, 1.0f, false, false);
        for (const auto& send : route.sends)
            add (send.bus, send.level, send.pre, true);
    }
    next->masterInDelay = masterArrive - t0;
    for (int b : next->order)
        next->busToMaster[(size_t) b] = masterArrive - leave[(size_t) b];
    if (next->masterInDelay > 0)
        next->masterInLine.setSize (next->masterInDelay);
    routedLatency = latency;
    routedCompensation = t0;

    auto old = routing;
    {
        const juce::SpinLock::ScopedLockType sl (lock);
        // Delay lines that keep their delay keep what they hold (no click when nothing moved).
        if (old != nullptr)
        {
            for (int b : next->order)
            {
                if (old->busInDelay[(size_t) b] == next->busInDelay[(size_t) b] && old->busInLines[(size_t) b].size() >= next->busInLines[(size_t) b].size())
                    std::swap (old->busInLines[(size_t) b], next->busInLines[(size_t) b]);
                auto& was = old->edges[(size_t) b];
                auto& now = next->edges[(size_t) b];
                for (size_t i = 0; i < now.size() && i < was.size(); ++i)
                    if (was[i].to == now[i].to && was[i].delay == now[i].delay && was[i].pre == now[i].pre)
                        std::swap (was[i].line, now[i].line);
            }
            if (old->masterInDelay == next->masterInDelay)
                std::swap (old->masterInLine, next->masterInLine);
        }
        routing = next;
    }
    // `old` (and its lines) is released here, out of the audio lock.
}

void Engine::ensureAnalysisTaps()
{
    // The first strips and buses from the start (a track that begins to sound is measured from its
    // first note); more as the song uses them (every two seconds, from the timer).
    std::vector<int> keys { kMasterChain };
    const int strips = juce::jmax (32, used.load() + 8);
    for (int s = 0; s < juce::jmin (strips, kStrips); ++s)
        keys.push_back (s);
    int buses = 16;
    {
        const juce::SpinLock::ScopedLockType sl (lock);
        if (routing != nullptr)
            buses = juce::jmax (buses, routing->busesInUse + 4);
    }
    for (int b = 0; b < juce::jmin (buses, kBuses); ++b)
        keys.push_back (kBusChain + b);
    analyzer.ensureTaps (keys);
}

void Engine::analyse (int inUse, int numSamples)
{
    // Only while the song plays (the transport says so), where it is.
    const auto& info = transport.info;
    if (! info.getIsPlaying())
        return;
    const double bpm = info.getBpm().orFallback (120.0);
    if (! analyzer.beginBlock (numSamples, info.getPpqPosition().orFallback (0.0), bpm / 60.0 / sampleRate))
        return;
    for (int s = 0; s < inUse; ++s)
        analyzer.write (s, strips.getReadPointer (2 * s), strips.getReadPointer (2 * s + 1), numSamples);
    if (auto* r = routing.get())
        for (int b : r->order)
            if (b < r->busesInUse)
                analyzer.write (kBusChain + b, busBuffers.getReadPointer (2 * b), busBuffers.getReadPointer (2 * b + 1), numSamples);
    analyzer.write (kMasterChain, master.getReadPointer (0), master.getReadPointer (1), numSamples);
    analyzer.endBlock();
}

int Engine::busDelay (int bus)
{
    const juce::SpinLock::ScopedLockType sl (lock);
    return routing != nullptr && juce::isPositiveAndBelow (bus, kBuses) ? routing->busInDelay[(size_t) bus] : 0;
}

std::vector<Engine::Level> Engine::takeBusMeters (bool sinceReset)
{
    const juce::SpinLock::ScopedLockType sl (lock);
    const int n = routing != nullptr ? routing->busesInUse : 0;
    std::vector<Level> out ((size_t) n);
    for (size_t i = 0; i < out.size(); ++i)
    {
        auto& m = busMeters[i];
        if (sinceReset)
            out[i] = { m.totalPeak, m.totalCount > 0 ? std::sqrt (m.totalSum / (double) m.totalCount) : 0.0, m.clips };
        else
        {
            out[i] = { m.peak, m.count > 0 ? std::sqrt (m.sum / (double) m.count) : 0.0, m.clips };
            m.peak = 0;
            m.sum = 0;
            m.count = 0;
        }
    }
    return out;
}

std::vector<Engine::Level> Engine::takeMeters (bool sinceReset)
{
    // The strips in use, then the master.
    const int n = used.load();
    std::vector<Level> out ((size_t) n + 1);
    const juce::SpinLock::ScopedLockType sl (lock);
    for (size_t i = 0; i < out.size(); ++i)
    {
        auto& m = meters[i < (size_t) n ? i : (size_t) kStrips];
        if (sinceReset)
            out[i] = { m.totalPeak, m.totalCount > 0 ? std::sqrt (m.totalSum / (double) m.totalCount) : 0.0, m.clips };
        else
        {
            out[i] = { m.peak, m.count > 0 ? std::sqrt (m.sum / (double) m.count) : 0.0, m.clips };
            m.peak = 0;
            m.sum = 0;
            m.count = 0;
        }
    }
    return out;
}

void Engine::resetLevels()
{
    const juce::SpinLock::ScopedLockType sl (lock);
    for (auto& m : meters)
        m = {};
    for (auto& m : busMeters)
        m = {};
    analyzer.reset();
}

void Engine::prepareOffline (double rate, int block)
{
    prepare (rate, block);
}

void Engine::renderOffline (juce::AudioBuffer<float>& out)
{
    for (int done = 0; done < out.getNumSamples(); done += blockSize)
    {
        const int n = juce::jmin (blockSize, out.getNumSamples() - done);
        std::array<float*, 2> ptrs { out.getWritePointer (0, done), out.getWritePointer (juce::jmin (1, out.getNumChannels() - 1), done) };
        process (ptrs.data(), out.getNumChannels(), n);
    }
}


// -----------------------------------------------------------------------------
// Export (F2.4)

void Engine::setNonRealtime (bool offline)
{
    for (auto& p : slots)
        if (p != nullptr)
            p->setNonRealtime (offline);
    for (auto& c : chains)
        if (c != nullptr)
            for (auto& x : c->inserts)
                if (x->plugin != nullptr)
                    x->plugin->setNonRealtime (offline);
}

juce::String Engine::beginExport (double rate)
{
    if (rate < 8000.0 || rate > 192000.0)
        return "Unsupported sample rate";
    if (exportActive.exchange (true))
        return "An export is already under way";
    exportCancelled = false;
    rateBeforeExport = sampleRate;
    blockBeforeExport = blockSize;
    waitAheadIdle(); // P2: the protection's thread sees exportActive and stops
    // The device's callback goes first (removeAudioCallback waits for the block under way); then
    // every plugin is prepared again at the export's rate, as when the output changes, and runs in
    // non-realtime mode: a sampler loads each sample whole instead of streaming it from disk.
    device.removeAudioCallback (this);
    for (auto& p : slots)
        if (p != nullptr)
            p->releaseResources();
    for (auto& c : chains)
        if (c != nullptr)
            for (auto& x : c->inserts)
                if (x->plugin != nullptr)
                    x->plugin->releaseResources();
    setNonRealtime (true);
    prepare (rate, 512);
    // P4: at the export's rate a plugin may have another latency; the song lines up with it.
    checkLatencies (false);
    {
        // The song starts at sample 0 with nothing pending and the transport stopped.
        const juce::SpinLock::ScopedLockType sl (lock);
        pending.clear();
        pendingTransport.clear();
        current = {};
        freezeLanes (position.load());
        position = 0;
    }
    // Notes left sounding by the last playback, off before the first note of the song.
    panic();
    resetLevels();
    return {};
}

Engine::ExportResult Engine::renderExport (const ExportSpec& spec, const std::function<void (double)>& progress)
{
    ExportResult result;
    if (! exportActive.load())
    {
        result.error = "beginExport first";
        return result;
    }
    const bool wantMix = spec.file != juce::File() && ! spec.measureOnly;
    if (! wantMix && spec.stems.empty() && ! spec.measureOnly)
    {
        result.error = "Nothing to export";
        return result;
    }
    auto* routed = routing.get();
    if (! spec.stems.empty() && routed == nullptr)
    {
        result.error = "Stems need Four Hands' routing";
        return result;
    }
    const int bits = spec.bits == 16 || spec.bits == 32 ? spec.bits : 24;

    // Every file is written beside its name as ".part" and renamed at the end: a cancelled or failed
    // export leaves nothing.
    struct Output
    {
        juce::File file, part;
        std::unique_ptr<juce::AudioFormatWriter> writer;
        int pair = 0; // its two channels: the block's (mix) or the stem buffers'
        int skip = 0; // samples still to leave out of its start (a frozen track's: the plugins' latency)
        double peak = 0;
    };
    std::vector<Output> outputs;
    auto freezes = [] (const StemSpec& s) { return s.kind == StemSpec::strip || s.kind == StemSpec::source; };
    // Tracks to freeze and no mix: the render ends when they are silent, whatever their faders do.
    const bool freezing = ! wantMix && ! spec.measureOnly && std::all_of (spec.stems.begin(), spec.stems.end(), freezes);
    auto open = [&] (const juce::File& file, juce::String& error) -> std::unique_ptr<juce::AudioFormatWriter> {
        const auto part = file.getSiblingFile (file.getFileName() + ".part");
        file.getParentDirectory().createDirectory();
        part.deleteFile();
        auto options = juce::AudioFormatWriterOptions{}.withSampleRate (sampleRate).withNumChannels (2).withBitsPerSample (bits).withMetadata (juce::WavAudioFormat::riffInfoSoftware, "Four Hands Studio");
        if (spec.title.isNotEmpty())
            options = options.withMetadata (juce::WavAudioFormat::riffInfoTitle, spec.title);
        if (spec.artist.isNotEmpty())
            options = options.withMetadata (juce::WavAudioFormat::riffInfoArtist, spec.artist);
        std::unique_ptr<juce::OutputStream> stream = std::make_unique<juce::FileOutputStream> (part);
        if (! static_cast<juce::FileOutputStream&> (*stream).openedOk())
        {
            error = "Cannot write " + part.getFullPathName();
            return {};
        }
        juce::WavAudioFormat format;
        auto writer = format.createWriterFor (stream, options);
        if (writer == nullptr)
            error = "Cannot create the WAV file";
        return writer;
    };
    auto dropAll = [&] {
        for (auto& o : outputs)
        {
            o.writer.reset();
            o.part.deleteFile();
        }
    };
    if (wantMix)
    {
        Output o;
        o.file = spec.file;
        o.part = spec.file.getSiblingFile (spec.file.getFileName() + ".part");
        o.writer = open (spec.file, result.error);
        if (o.writer == nullptr)
            return result;
        outputs.push_back (std::move (o));
    }
    for (size_t i = 0; i < (spec.measureOnly ? 0 : spec.stems.size()); ++i)
    {
        Output o;
        o.file = spec.stems[i].file;
        o.part = o.file.getSiblingFile (o.file.getFileName() + ".part");
        o.pair = (int) i;
        o.skip = freezes (spec.stems[i]) ? maxLatency.load() : 0;
        o.writer = open (o.file, result.error);
        if (o.writer == nullptr)
        {
            dropAll();
            return result;
        }
        outputs.push_back (std::move (o));
    }

    // Stems: which track or bus feeds each one, and their delay lines, sized for this routing.
    stemCount = spec.measureOnly ? 0 : (int) spec.stems.size();
    stemOfStrip.fill (-1);
    stemOfBus.fill (-1);
    stemBeforeFader.fill (-1);
    stemOfSource.fill (-1);
    stemDelay.assign ((size_t) stemCount, -1);
    stemSource.assign ((size_t) stemCount, false);
    stemBuiltIn = -1;
    stemBus.assign ((size_t) stemCount, -1);
    stemLines.assign ((size_t) stemCount, DelayLine {});
    for (int i = 0; i < stemCount; ++i)
    {
        const auto& st = spec.stems[(size_t) i];
        int delay = routed != nullptr ? routed->masterInDelay : 0;
        if (st.kind == StemSpec::track && juce::isPositiveAndBelow (st.index, kStrips))
            stemOfStrip[(size_t) st.index] = i;
        else if (st.kind == StemSpec::bus && juce::isPositiveAndBelow (st.index, kBuses))
        {
            stemOfBus[(size_t) st.index] = i;
            stemBus[(size_t) i] = st.index;
            delay = routed->busToMaster[(size_t) st.index];
        }
        else if (st.kind == StemSpec::builtIn)
            stemBuiltIn = i;
        else if (freezes (st) && juce::isPositiveAndBelow (st.index, kStrips))
        {
            // After its effects a strip has already waited for the slowest; straight out of its
            // instrument, it is only as late as the instrument says.
            const auto s = (size_t) st.index;
            const bool source = st.kind == StemSpec::source;
            (source ? stemOfSource : stemBeforeFader)[s] = i;
            stemSource[(size_t) i] = source;
            const auto* chain = chains[s].get();
            delay = source ? juce::jmax (0, maxLatency.load() - (stripLatency[s].load() - (chain != nullptr ? chain->latency : 0))) : 0;
            stemDelay[(size_t) i] = delay;
        }
        if (delay > 0)
            stemLines[(size_t) i].setSize (delay);
    }
    if (stemCount > 0)
        stemBuffers.setSize (2 * stemCount + 6, juce::jmax (blockSize, 512), false, true, false);
    stemsOn = stemCount > 0;
    double residual = 0;

    const auto body = (juce::int64) std::llround (juce::jmax (0.0, spec.seconds) * sampleRate) + (freezing ? maxLatency.load() : 0);
    const auto tailMax = (juce::int64) std::llround (juce::jlimit (0.0, 60.0, spec.maxTail) * sampleRate);
    const auto quietNeeded = (juce::int64) (sampleRate / 2);
    constexpr float silence = 3.1623e-5f; // -90 dBFS
    // The whole song came before "export": kept here in time order, and handed to the engine a block
    // ahead of when it sounds, so each block looks at a few events and not at all of them.
    std::vector<Pending> queue;
    std::vector<std::pair<juce::int64, TransportPoint>> transportQueue;
    {
        const juce::SpinLock::ScopedLockType sl (lock);
        queue.swap (pending);
        transportQueue.swap (pendingTransport);
    }
    std::stable_sort (queue.begin(), queue.end(), [] (const Pending& a, const Pending& b) { return a.at < b.at; });
    std::stable_sort (transportQueue.begin(), transportQueue.end(), [] (const auto& a, const auto& b) { return a.first < b.first; });
    size_t nextEvent = 0, nextPoint = 0;

    juce::AudioBuffer<float> block (2, blockSize), out (2, blockSize);
    juce::Random dither;
    juce::int64 done = 0, quiet = 0, reported = 0;
    const auto measureFrom = spec.measureOnly ? (juce::int64) std::llround (juce::jmax (0.0, spec.measureFrom) * sampleRate) : (juce::int64) 0;
    bool measuring = measureFrom == 0;
    // beginExport asked the ear to forget what came before; it does so on its own thread. Until it
    // has, it would throw away the song's first blocks along with the old ones (seen on Windows,
    // 09/12/2026: an export measured 0.1 LU louder than the same render measured), so wait for it.
    analyzer.wake();
    for (int waited = 0; ! analyzer.resetApplied() && waited < 5000; ++waited)
        juce::Thread::sleep (1);
    while (true)
    {
        if (exportCancelled.load())
        {
            result.cancelled = true;
            break;
        }
        if (done >= body && (quiet >= quietNeeded || done >= body + tailMax))
            break;
        // The AI's ear measures every block (LUFS, true peak, bands): wait for it when it falls behind,
        // so the export's measurements are whole.
        for (int waited = 0; analyzer.backlog() > 8 && waited < 2000; ++waited)
            juce::Thread::sleep (1);
        if (! measuring && done >= measureFrom)
        {
            // The preparation is over: the ear forgets it before the first measured block. Wait
            // for it to measure what came before and to apply the reset, so no block is lost.
            for (int waited = 0; analyzer.backlog() > 0 && waited < 5000; ++waited)
                juce::Thread::sleep (1);
            resetLevels();
            analyzer.wake();
            for (int waited = 0; ! analyzer.resetApplied() && waited < 5000; ++waited)
                juce::Thread::sleep (1);
            measuring = true;
        }
        const int n = blockSize;
        {
            const juce::SpinLock::ScopedLockType sl (lock);
            while (nextEvent < queue.size() && queue[nextEvent].at < position.load() + n)
                pending.push_back (queue[nextEvent++]);
            while (nextPoint < transportQueue.size() && transportQueue[nextPoint].first < position.load() + n)
                pendingTransport.push_back (transportQueue[nextPoint++]);
        }
        block.clear();
        std::array<float*, 2> ptrs { block.getWritePointer (0), block.getWritePointer (1) };
        process (ptrs.data(), 2, n);
        if (done >= body)
        {
            float loudest = freezing ? 0.0f : block.getMagnitude (0, n);
            for (int c = 0; freezing && c < 2 * stemCount; ++c)
                loudest = juce::jmax (loudest, stemBuffers.getMagnitude (c, 0, n));
            quiet = loudest < silence ? quiet + n : 0;
        }
        if (stemsOn)
        {
            // The sum check: the master's input against the sum of the stems.
            const int masterPair = 2 * stemCount;
            for (int c = 0; c < 2; ++c)
            {
                auto* d = out.getWritePointer (c);
                juce::FloatVectorOperations::copy (d, stemBuffers.getReadPointer (masterPair + c), n);
                for (int i = 0; i < stemCount; ++i)
                    juce::FloatVectorOperations::subtract (d, stemBuffers.getReadPointer (2 * i + c), n);
                residual = juce::jmax (residual, (double) juce::FloatVectorOperations::findMaximum (d, n), (double) -juce::FloatVectorOperations::findMinimum (d, n));
            }
        }
        bool written = true;
        for (auto& o : outputs)
        {
            const bool isMix = wantMix && &o == &outputs.front();
            for (int c = 0; c < 2; ++c)
                out.copyFrom (c, 0, isMix ? block.getReadPointer (c) : stemBuffers.getReadPointer (2 * o.pair + c), n);
            o.peak = juce::jmax (o.peak, (double) out.getMagnitude (0, n));
            if (bits == 16)
            {
                // TPDF dither of one least significant bit before the 16-bit rounding.
                constexpr float lsb = 1.0f / 32768.0f;
                for (int c = 0; c < 2; ++c)
                {
                    auto* x = out.getWritePointer (c);
                    for (int i = 0; i < n; ++i)
                        x[i] += (dither.nextFloat() - dither.nextFloat()) * lsb;
                }
            }
            const int from = juce::jmin (n, o.skip);
            o.skip -= from;
            const float* rest[2] = { out.getReadPointer (0, from < n ? from : 0), out.getReadPointer (1, from < n ? from : 0) };
            if (from < n && ! o.writer->writeFromFloatArrays (rest, 2, n - from))
            {
                result.error = "Cannot write the WAV file (is the disk full?)";
                written = false;
                break;
            }
        }
        if (! written)
            break;
        done += n;
        if (progress != nullptr && done - reported >= (juce::int64) (sampleRate / 4))
        {
            reported = done;
            progress ((double) done / sampleRate);
        }
    }
    stemsOn = false;
    for (auto& o : outputs)
        o.writer.reset();
    result.seconds = (double) done / sampleRate;
    if (result.cancelled || result.error.isNotEmpty())
    {
        dropAll();
        return result;
    }
    // The last measurements reach the analysis before anyone reads them.
    for (int waited = 0; analyzer.backlog() > 0 && waited < 5000; ++waited)
        juce::Thread::sleep (1);
    juce::Thread::sleep (50);
    for (size_t k = 0; k < outputs.size(); ++k)
    {
        auto& o = outputs[k];
        const bool isMix = wantMix && k == 0;
        if (! isMix)
        {
            StemResult sr;
            sr.file = o.file;
            sr.peak = o.peak;
            // A stem that never sounded is not written (docs/audio-engine.md, 10.1).
            sr.silent = o.peak < silence;
            result.stems.push_back (sr);
            if (sr.silent)
            {
                o.part.deleteFile();
                continue;
            }
        }
        o.file.deleteFile();
        if (! o.part.moveFileTo (o.file))
        {
            o.part.deleteFile();
            result.error = "Cannot rename the WAV file to " + o.file.getFullPathName();
        }
    }
    if (stemCount > 0)
        result.sumResidual = residual;
    return result;
}

void Engine::endExport()
{
    {
        const juce::SpinLock::ScopedLockType sl (lock);
        pending.clear();
        pendingTransport.clear();
        current = {};
    }
    panic();
    setNonRealtime (false);
    exportActive = false;
    exportCancelled = false;
    // Back to the device: adding the callback prepares everything again at the device's rate.
    if (device.getCurrentAudioDevice() != nullptr)
        device.addAudioCallback (this);
    else if (rateBeforeExport > 0)
        prepare (rateBeforeExport, blockBeforeExport);
    checkLatencies(); // P4: back at the device's rate, the plugins may say other latencies
}

// -----------------------------------------------------------------------------
// Insert effects (F2.2 part C)

void Engine::KeySource::update()
{
    // The consejo (10/12/2026): what the listener hears of the notes is their velocity and, as the
    // score writes dynamics in orchestral libraries, their expression (CC11) and, where the
    // library's card says CC1 makes the dynamics, their modulation. A crescendo on one long note
    // moves the key.
    int loudest = 0;
    for (auto v : held)
        loudest = juce::jmax (loudest, (int) v);
    if (loudest == 0)
    {
        level = 0;
        return;
    }
    float l = (flags & kKeyVelocity) != 0 ? (float) loudest / 127.0f : 1.0f;
    if ((flags & kKeyExpression) != 0)
        l *= (float) expression / 127.0f;
    if ((flags & kKeyModulation) != 0)
        l *= (float) modulation / 127.0f;
    level = l;
}

void Engine::fillKeys (juce::int64 start, int numSamples)
{
    const auto ahead = (juce::int64) std::llround (kKeyAheadSeconds * sampleRate);
    // The notes and expression of the key strips that reach the key in this block (their time less
    // the advance), in time order: each changes the key from its sample on.
    struct Change
    {
        int offset;
        int strip;
        int kind; // 0 note, 11 expression, 1 modulation
        int number;
        int value;
        juce::int64 at;
    };
    std::vector<Change> changes;
    for (auto& e : pending)
    {
        if (e.keyed)
            continue;
        const auto& m = e.message;
        const bool note = m.isNoteOn() || m.isNoteOff();
        const bool cc = m.isController() && (m.getControllerNumber() == 11 || m.getControllerNumber() == 1);
        if (! note && ! cc)
            continue;
        const int strip = e.slot == kSoundsSlot ? e.strip : e.slot;
        if (keys.find (strip) == keys.end() || e.at - ahead >= start + numSamples)
            continue;
        e.keyed = true;
        const int offset = (int) juce::jlimit<juce::int64> (0, numSamples - 1, e.at - ahead - start);
        if (note)
            changes.push_back ({ offset, strip, 0, m.getNoteNumber(), m.isNoteOn() ? m.getVelocity() : 0, e.at });
        else
            changes.push_back ({ offset, strip, m.getControllerNumber(), 0, m.getControllerValue(), e.at });
    }
    std::stable_sort (changes.begin(), changes.end(), [] (const Change& a, const Change& b) { return a.offset < b.offset; });
    for (auto& [strip, k] : keys)
    {
        if ((int) k.buffer.size() < numSamples)
            continue;
        int at = 0;
        for (const auto& c : changes)
        {
            if (c.strip != strip)
                continue;
            std::fill (k.buffer.begin() + at, k.buffer.begin() + c.offset, k.level);
            at = c.offset;
            if (c.kind == 0)
            {
                k.held[(size_t) (c.number & 127)] = (juce::uint8) c.value;
                if (c.value > 0)
                    k.onsets.add ({ c.at, c.number });
            }
            else if (c.kind == 11)
                k.expression = c.value;
            else
                k.modulation = c.value;
            k.update();
        }
        std::fill (k.buffer.begin() + at, k.buffer.begin() + numSamples, k.level);
    }
}

void Engine::sortJobs()
{
    // Insertion sort, heaviest first: a few dozen strips, and no memory taken.
    for (int i = 1; i < jobCount; ++i)
        for (int j = i; j > 0 && lastStripCost[(size_t) jobStrips[(size_t) j - 1]] < lastStripCost[(size_t) jobStrips[(size_t) j]]; --j)
            std::swap (jobStrips[(size_t) j - 1], jobStrips[(size_t) j]);
}

namespace
{
/** Adds the time it lives to `to` (each strip is charged by one thread at a time). */
struct Charge
{
    double& to;
    juce::int64 from = juce::Time::getHighResolutionTicks();
    ~Charge() { to += msSince (from); }
};
} // namespace

void Engine::instrumentJob (void* context, int index, int worker)
{
    auto& e = *static_cast<Engine*> (context);
    const int s = e.jobStrips[(size_t) index];
    auto* plugin = e.live[(size_t) s];
    if (plugin == nullptr)
        return;
    const Charge charge { e.blockStrip[(size_t) s] };
    const int numSamples = e.jobSamples;
    auto& scratch = e.scratches[(size_t) worker];
    const auto channels = juce::jmax (plugin->getTotalNumInputChannels(), plugin->getTotalNumOutputChannels());
    juce::AudioBuffer<float> buffer (scratch.getArrayOfWritePointers(), juce::jmin (channels, scratch.getNumChannels()), numSamples);
    buffer.clear();
    if (! e.paramLanes.empty())
        e.applyPluginLanes (*plugin, {}, s, e.jobStart);
    plugin->processBlock (buffer, e.midi[(size_t) s]);
    const auto outChannels = juce::jmin (plugin->getTotalNumOutputChannels(), buffer.getNumChannels());
    if (outChannels == 0)
        return;
    // The plugin's first pair goes to its track's strip; a mono plugin feeds both sides.
    for (int c = 0; c < 2; ++c)
        juce::FloatVectorOperations::add (e.stripPtrs[2 * s + c], buffer.getReadPointer (juce::jmin (c, outChannels - 1)), numSamples);
}

void Engine::chainJob (void* context, int index, int worker)
{
    auto& e = *static_cast<Engine*> (context);
    const int ch = e.jobStrips[(size_t) index];
    const Charge charge { e.blockStrip[(size_t) ch] };
    const int numSamples = e.jobSamples;
    float* L = e.stripPtrs[2 * ch];
    float* R = e.stripPtrs[2 * ch + 1];
    auto* chain = e.chains[(size_t) ch].get();
    if (chain != nullptr && ! chain->inserts.empty())
        e.runChain (*chain, L, R, numSamples, e.stripLatency[(size_t) ch].load() - chain->latency, worker);
    // P4: the instrument's latency counts too (docs/audio-engine.md, 14).
    const int own = e.stripLatency[(size_t) ch].load();
    if (const int comp = e.maxLatency.load(); comp > own)
    {
        float* lines[3] = { L, R, e.sendPtrs[ch] };
        // The built-in sounds' own reverb send is delayed as much as the whole strip.
        e.delays[(size_t) ch].process (lines, 3, numSamples, comp - own);
    }
}

void Engine::busChainJob (void* context, int index, int worker)
{
    auto& e = *static_cast<Engine*> (context);
    const int b = e.jobBuses[(size_t) index];
    float* const* ptrs = e.busPtrs;
    if (auto* chain = e.chains[(size_t) (kBusChain + b)].get(); chain != nullptr && ! chain->inserts.empty())
        e.runChain (*chain, ptrs[2 * b], ptrs[2 * b + 1], e.jobSamples, e.maxLatency.load() + e.routing->busInDelay[(size_t) b], worker);
}

namespace
{
/** Where the song is for a sound that comes `late` samples after what the instruments play now. */
juce::AudioPlayHead::PositionInfo placeOf (juce::AudioPlayHead::PositionInfo info, int late, double rate)
{
    if (late == 0 || ! info.getIsPlaying())
        return info;
    const double seconds = late / rate;
    const double ppq = info.getPpqPosition().orFallback (0.0) - seconds * info.getBpm().orFallback (120.0) / 60.0;
    info.setPpqPosition (ppq);
    if (const auto bar = info.getPpqPositionOfLastBarStart(); bar.hasValue())
    {
        const auto meter = info.getTimeSignature().orFallback (juce::AudioPlayHead::TimeSignature { 4, 4 });
        const double length = meter.numerator * 4.0 / juce::jmax (1, meter.denominator);
        double start = *bar;
        while (ppq < start && length > 0)
            start -= length;
        info.setPpqPositionOfLastBarStart (start);
    }
    info.setTimeInSeconds (info.getTimeInSeconds().orFallback (0.0) - seconds);
    info.setTimeInSamples (info.getTimeInSamples().orFallback (0) - late);
    return info;
}
} // namespace

void Engine::runChain (Chain& chain, float* L, float* R, int n, int before, int worker)
{
    auto& scratch = scratches[(size_t) worker];
    auto& noMidi = noMidis[(size_t) worker];
    // The song's tempo, for the delay's note values (120 until Four Hands sends the transport).
    const double bpm = transport.info.getBpm().orFallback (120.0);
    // FX3: where the song is, for the curves.
    SongClock clock;
    clock.playing = transport.info.getIsPlaying();
    clock.step = bpm / 60.0 / sampleRate;
    clock.ppq = transport.info.getPpqPosition().orFallback (0.0) - before * clock.step;
    if (const auto meter = transport.info.getTimeSignature())
        clock.bar = meter->numerator * 4.0 / juce::jmax (1, meter->denominator);
    clock.sample = position.load() - before;
    auto later = [] (SongClock c, int samples) {
        c.ppq += samples * c.step;
        c.sample += samples;
        return c;
    };
    for (auto& x : chain.inserts)
    {
        const auto here = clock;
        clock = later (clock, -x->latency()); // what comes after it hears the song this much later
        const bool off = x->bypass.load();
        if (x->own != nullptr)
        {
            x->own->setTempo (bpm);
            // Automated: in 32-sample steps, each with its parameters where the lines are then.
            bool automated = false;
            for (int i : paramLanes)
                automated = automated || lanes[(size_t) i].target.id == x->id;
            // DI3: the key it listens to, for this block (or its steps).
            const int keyStrip = x->keyStrip.load();
            const auto key = keyStrip >= 0 ? keys.find (keyStrip) : keys.end();
            const float* keyBuffer = key != keys.end() && (int) key->second.buffer.size() >= n ? key->second.buffer.data() : nullptr;
            auto song = here;
            song.onsets = key != keys.end() ? &key->second.onsets : nullptr;
            song.pitch = x->keyNote.load();
            if (! automated)
            {
                x->own->setKey (keyBuffer);
                x->own->setClock (song);
                x->own->process (L, R, n, off);
                continue;
            }
            const auto start = here.sample; // the lines fall on the sound that gets here, as the curves
            for (int i = 0; i < n; i += kAutoStep)
            {
                const int m = juce::jmin (kAutoStep, n - i);
                for (int l : paramLanes)
                    if (const auto& lane = lanes[(size_t) l]; lane.target.id == x->id && lane.target.name.isNotEmpty())
                        x->own->setParam (lane.target.name, lane.valueAt (start + i));
                x->own->setKey (keyBuffer != nullptr ? keyBuffer + i : nullptr);
                x->own->setClock (later (song, i));
                x->own->process (L + i, R + i, m, off);
            }
            continue;
        }
        auto* plugin = x->plugin.get();
        if (plugin == nullptr)
            continue;
        const int channels = juce::jmin (scratch.getNumChannels(), juce::jmax (2, plugin->getTotalNumInputChannels(), plugin->getTotalNumOutputChannels()));
        juce::AudioBuffer<float> buffer (scratch.getArrayOfWritePointers(), channels, n);
        buffer.clear();
        const int ins = plugin->getTotalNumInputChannels();
        if (ins == 1)
        {
            buffer.copyFrom (0, 0, L, n, 0.5f);
            buffer.addFrom (0, 0, R, n, 0.5f);
        }
        else
        {
            buffer.copyFrom (0, 0, L, n);
            buffer.copyFrom (1, 0, R, n);
        }
        noMidi.clear();
        x->place.info = placeOf (transport.info, (int) (position.load() - here.sample), sampleRate);
        if (! paramLanes.empty())
            applyPluginLanes (*plugin, x->id, -1, here.sample);
        if (off)
            plugin->processBlockBypassed (buffer, noMidi);
        else
            plugin->processBlock (buffer, noMidi);
        const int outs = juce::jmin (plugin->getTotalNumOutputChannels(), channels);
        if (outs <= 0)
            continue;
        juce::FloatVectorOperations::copy (L, buffer.getReadPointer (0), n);
        juce::FloatVectorOperations::copy (R, buffer.getReadPointer (outs > 1 ? 1 : 0), n);
    }
}

std::vector<std::pair<juce::String, juce::String>> Engine::setChain (int strip, const std::vector<InsertSpec>& specs)
{
    std::vector<std::pair<juce::String, juce::String>> problems;
    const int index = strip < 0 ? kMasterChain : strip;
    if (index >= kBusChain + kBuses)
    {
        problems.push_back ({ "", "Invalid strip" });
        return problems;
    }
    auto before = chains[(size_t) index];
    auto next = std::make_shared<Chain>();
    int channels = 2;
    std::vector<std::pair<OwnEffect*, std::unique_ptr<CurveSet>>> drawn;
    for (const auto& spec : specs)
    {
        std::shared_ptr<Insert> x;
        if (before != nullptr)
            for (auto& old : before->inserts)
                if (old->id == spec.id && old->kind == spec.kind && old->pluginId == spec.pluginId)
                    x = old;
        if (x == nullptr)
        {
            x = std::make_shared<Insert>();
            x->id = spec.id;
            x->kind = spec.kind;
            x->pluginId = spec.pluginId;
            if (spec.kind == "plugin")
            {
                juce::PluginDescription description;
                bool found = makePlugin != nullptr;
                for (const auto& d : knownPlugins.getTypes())
                    if (! found && d.createIdentifierString() == spec.pluginId)
                    {
                        description = d;
                        found = true;
                    }
                if (! found)
                {
                    problems.push_back ({ spec.id, "Unknown plugin: " + spec.pluginId });
                    continue;
                }
                juce::String error;
                x->plugin = makePlugin != nullptr ? makePlugin (spec.pluginId) : formatManager.createPluginInstance (description, sampleRate, blockSize, error);
                if (x->plugin == nullptr)
                {
                    problems.push_back ({ spec.id, error.isNotEmpty() ? error : "The plugin could not be created" });
                    continue;
                }
                x->plugin->enableAllBuses();
                x->plugin->setPlayHead (&x->place);
                x->plugin->prepareToPlay (sampleRate, blockSize);
            }
            else
            {
                x->own = makeOwnEffect (spec.kind);
                if (x->own == nullptr)
                {
                    problems.push_back ({ spec.id, "Unknown effect: " + spec.kind });
                    continue;
                }
                x->own->prepare (sampleRate, blockSize);
            }
        }
        x->bypass.store (spec.bypass);
        x->keyStrip.store (juce::isPositiveAndBelow (spec.keyStrip, kStrips) ? spec.keyStrip : -1);
        x->keyFlags.store (spec.keyFlags & 7);
        x->keyNote.store (spec.keyNote);
        // FX3: its curves go in under the lock, with the chain.
        if (x->own != nullptr)
            if (auto set = x->own->makeCurveSet (spec.curves))
                drawn.emplace_back (x->own.get(), std::move (set));
        if (x->own != nullptr)
            for (const auto& [name, value] : spec.params)
                x->own->setParam (name, value);
        if (x->plugin != nullptr)
            channels = juce::jmax (channels, x->plugin->getTotalNumInputChannels(), x->plugin->getTotalNumOutputChannels());
        next->latency += x->latency();
        next->inserts.push_back (x);
    }
    // The slowest strip sets how much the others wait (the master's chain delays everything alike).
    int most = 0;
    for (int s = 0; s < kStrips; ++s)
    {
        const auto& c = s == index ? next : chains[(size_t) s];
        // P4: the instrument's own latency counts as much as its effects'.
        most = juce::jmax (most, (c != nullptr ? c->latency : 0) + instrumentLatency (s));
    }
    if (index < kStrips)
        touch (index);
    // Longer delay lines are made here and swapped in under the lock (the audio thread uses them).
    std::vector<std::pair<int, DelayLine>> longer;
    if (most > 0)
        for (int s = 0; s < used.load(); ++s)
            if (delays[(size_t) s].size() < most + 1)
            {
                longer.emplace_back (s, DelayLine());
                longer.back().second.setSize (most);
            }
    {
        const juce::SpinLock::ScopedLockType sl (lock);
        ensureScratch (channels, blockSize);
        for (auto& [s, line] : longer)
            std::swap (delays[(size_t) s], line);
        chains[(size_t) index] = next->inserts.empty() ? nullptr : next;
        maxLatency.store (most);
        for (auto& [own, set] : drawn)
            own->swapCurveSet (*set);
        // DI3: the strips some effect listens to, each with its key (kept if it was already there).
        std::map<int, KeySource> nextKeys;
        for (const auto& c : chains)
            if (c != nullptr)
                for (const auto& x : c->inserts)
                    if (const int k = x->keyStrip.load(); k >= 0)
                    {
                        auto found = keys.find (k);
                        if (nextKeys.find (k) == nextKeys.end())
                            nextKeys[k] = found != keys.end() ? std::move (found->second) : KeySource {};
                        nextKeys[k].buffer.resize ((size_t) juce::jmax (blockSize, 8192));
                        nextKeys[k].flags = x->keyFlags.load();
                        nextKeys[k].update();
                    }
        std::swap (keys, nextKeys);
    }
    // Parte D: a bus's latency, or the tracks', moves the compensation of the buses.
    if (hasRouting)
        rebuildRouting();
    // P4: each strip's own latency, and Four Hands hears of the new total.
    checkLatencies();
    // What left the chain is released here, out of the audio lock (its window first).
    return problems;
}

void Engine::ensureDelays()
{
    const int most = maxLatency.load();
    if (most <= 0)
        return;
    for (int s = 0; s < used.load(); ++s)
        if (delays[(size_t) s].size() < most + 1)
        {
            DelayLine fresh;
            fresh.setSize (most);
            const juce::SpinLock::ScopedLockType sl (lock);
            std::swap (delays[(size_t) s], fresh);
        }
}

void Engine::timerTick()
{
    // P4: latencies four times a second; the system's output every two seconds, as before.
    checkLatencies();
    if (++timerTicks % 8 != 0)
        return;
    checkDefaultOutput (true);
    // A track that started to sound after the last chain change gets its delay line here.
    ensureDelays();
    ensureAnalysisTaps();
}

int Engine::chainLatency (int strip) const
{
    const int index = strip < 0 ? kMasterChain : strip;
    if (index >= kBusChain + kBuses || chains[(size_t) index] == nullptr)
        return 0;
    return chains[(size_t) index]->latency;
}

int Engine::instrumentLatency (int strip) const
{
    if (! juce::isPositiveAndBelow (strip, kStrips) || slots[(size_t) strip] == nullptr)
        return 0;
    return juce::jmax (0, slots[(size_t) strip]->getLatencySamples());
}

int Engine::pluginLatency() const
{
    int total = maxLatency.load();
    if (const auto r = routing; r != nullptr)
        total += r->masterInDelay;
    return total + chainLatency (-1);
}

bool Engine::checkLatencies (bool notify)
{
    // P4 (docs/audio-engine.md, 14). Plugins say a new latency whenever they like (a preset, an
    // oversampling setting, Ozone's modules); before this, it was read only when an effect was put in.
    bool changed = false;
    for (size_t i = 0; i < chains.size(); ++i)
    {
        auto& chain = chains[i];
        if (chain == nullptr)
            continue;
        int sum = 0;
        for (const auto& x : chain->inserts)
            sum += x->latency();
        if (sum != chain->latency)
        {
            const juce::SpinLock::ScopedLockType sl (lock);
            chain->latency = sum;
            changed = true;
        }
    }
    int most = 0, slowest = -1;
    for (int s = 0; s < kStrips; ++s)
    {
        const auto& chain = chains[(size_t) s];
        const int own = (chain != nullptr ? chain->latency : 0) + instrumentLatency (s);
        if (stripLatency[(size_t) s].load() != own)
        {
            stripLatency[(size_t) s].store (own);
            changed = true;
        }
        if (own > most)
        {
            most = own;
            slowest = s;
        }
    }
    if (most != maxLatency.load())
    {
        std::vector<std::pair<int, DelayLine>> longer;
        for (int s = 0; s < used.load(); ++s)
            if (delays[(size_t) s].size() < most + 1)
            {
                longer.emplace_back (s, DelayLine());
                longer.back().second.setSize (most);
            }
        const juce::SpinLock::ScopedLockType sl (lock);
        for (auto& [s, line] : longer)
            std::swap (delays[(size_t) s], line);
        maxLatency.store (most);
        changed = true;
    }
    slowestStrip = slowest;
    if (changed && hasRouting)
        rebuildRouting();
    const int total = pluginLatency();
    if (notify && ! exportActive.load() && total != reportedPluginLatency)
    {
        reportedPluginLatency = total;
        if (onLatencyChanged)
            onLatencyChanged (latencySeconds(), pluginLatencySeconds(), slowestStrip);
    }
    return changed;
}

std::shared_ptr<Insert> Engine::findInsert (const juce::String& id) const
{
    for (const auto& c : chains)
        if (c != nullptr)
            for (const auto& x : c->inserts)
                if (x->id == id)
                    return x;
    return nullptr;
}

float Engine::insertReduction (const juce::String& id) const
{
    // "x7/2": the multiband's second band (ESTUDIO_EFECTOS_MASTER.md, 4.2).
    const auto slash = id.indexOfChar ('/');
    auto x = findInsert (slash < 0 ? id : id.substring (0, slash));
    if (x == nullptr || x->own == nullptr)
        return 0.0f;
    if (slash < 0)
        return x->own->reduction();
    // "x4/lowMid": a dynamic EQ band's gain now (ESTUDIO_DINAMICAS.md, 4.1).
    const auto part = id.substring (slash + 1);
    return part.containsOnly ("0123456789") ? x->own->bandReduction (part.getIntValue() - 1) : x->own->dynamicGain (part);
}

std::vector<std::pair<float, float>> Engine::insertBandStats (const juce::String& id)
{
    auto x = findInsert (id);
    return x != nullptr && x->own != nullptr ? x->own->takeBandStats() : std::vector<std::pair<float, float>> {};
}

std::vector<CurveSlice> Engine::insertCurveSlices (const juce::String& id)
{
    auto x = findInsert (id);
    return x != nullptr && x->own != nullptr ? x->own->takeCurveSlices() : std::vector<CurveSlice> {};
}

bool Engine::showInsert (const juce::String& id)
{
    auto x = findInsert (id);
    if (x == nullptr || x->plugin == nullptr)
        return false;
    if (x->window == nullptr)
    {
        if (! x->plugin->hasEditor())
            return false;
        auto* editor = x->plugin->createEditorIfNeeded();
        if (editor == nullptr)
            return false;
        x->window = makePluginWindow (*x->plugin, editor, x->id, stripInfo);
    }
    x->window->setVisible (true);
    x->window->toFront (true);
    return true;
}

juce::StringArray Engine::openInsertWindows() const
{
    juce::StringArray out;
    for (const auto& c : chains)
        if (c != nullptr)
            for (const auto& x : c->inserts)
                if (x->window != nullptr && x->window->isVisible())
                    out.add (x->id);
    return out;
}

juce::MemoryBlock Engine::insertState (const juce::String& id)
{
    juce::MemoryBlock data;
    if (auto x = findInsert (id); x != nullptr && x->plugin != nullptr)
        x->plugin->getStateInformation (data);
    return data;
}

bool Engine::setInsertState (const juce::String& id, const juce::MemoryBlock& data)
{
    auto x = findInsert (id);
    if (x == nullptr || x->plugin == nullptr)
        return false;
    x->plugin->setStateInformation (data.getData(), (int) data.getSize());
    return true;
}

std::vector<Engine::ParamInfo> Engine::parameters (const juce::String& id, int slot)
{
    std::vector<ParamInfo> out;
    juce::AudioProcessor* p = nullptr;
    if (id.isNotEmpty())
    {
        if (auto x = findInsert (id); x != nullptr)
            p = x->plugin.get();
    }
    else if (slot >= 0 && slot < kSlots)
        p = slots[(size_t) slot].get();
    if (p == nullptr)
        return out;
    const auto& params = p->getParameters();
    for (int i = 0; i < params.size(); ++i)
    {
        auto* q = params[i];
        out.push_back ({ i, q->getName (64), q->getCurrentValueAsText(), q->getLabel(), q->getValue() });
    }
    return out;
}

juce::String Engine::setParameter (const juce::String& id, int slot, int index, float value, const juce::String& text, bool& ok, float* valueAfter)
{
    ok = false;
    juce::AudioProcessor* p = nullptr;
    if (id.isNotEmpty())
    {
        if (auto x = findInsert (id); x != nullptr)
            p = x->plugin.get();
    }
    else if (slot >= 0 && slot < kSlots)
        p = slots[(size_t) slot].get();
    if (p == nullptr)
        return {};
    const auto& params = p->getParameters();
    if (! juce::isPositiveAndBelow (index, params.size()))
        return {};
    auto* q = params[index];
    float v = juce::jlimit (0.0f, 1.0f, value);
    if (text.isNotEmpty())
    {
        // Refused rather than put somewhere it was not asked to be; what it can be goes back instead.
        const auto read = valueForText (*q, text);
        if (! read.has_value())
            return rangeText (*q);
        v = *read;
    }
    q->beginChangeGesture();
    q->setValueNotifyingHost (v);
    q->endChangeGesture();
    ok = true;
    if (valueAfter != nullptr)
        *valueAfter = q->getValue();
    return q->getCurrentValueAsText();
}

float Engine::parameterValueFor (const juce::String& id, int slot, int index, const juce::String& text)
{
    juce::AudioProcessor* p = nullptr;
    if (id.isNotEmpty())
    {
        if (auto x = findInsert (id); x != nullptr)
            p = x->plugin.get();
    }
    else if (slot >= 0 && slot < kSlots)
        p = slots[(size_t) slot].get();
    if (p == nullptr)
        return -1.0f;
    const auto& params = p->getParameters();
    if (! juce::isPositiveAndBelow (index, params.size()))
        return -1.0f;
    return valueForText (*params[index], text).value_or (-1.0f);
}

} // namespace fh
