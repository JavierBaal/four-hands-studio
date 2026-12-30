#include "Link.h"
#include "Transitions.h"
#include "Sampler.h"
#include "AudioImport.h"
#include "AudioStretch.h"
#include "ClipPlayer.h"

namespace fh
{
namespace
{
juce::var obj (std::initializer_list<std::pair<const char*, juce::var>> fields)
{
    auto* o = new juce::DynamicObject();
    for (auto& [k, v] : fields)
        o->setProperty (k, v);
    return juce::var (o);
}

juce::var error (const juce::String& request, const juce::String& message)
{
    return obj ({ { "type", "error" }, { "request", request }, { "message", message } });
}

/** What the AI's ear measured (the "analysis" reply; also sent with "measureDone", F2.4). */
/** One measured place as the app reads it; the Master (and a reference) also has stereo per second. */
juce::var resultVar (const Analyzer::Result& r, bool withStereo)
{
    const auto round1 = [] (double v) { return std::round (v * 10.0) / 10.0; };
    const auto db = [] (double linear) { return linear > 1e-9 ? 20.0 * std::log10 (linear) : -120.0; };
    juce::Array<juce::var> frames;
    for (const auto& f : r.frames)
    {
        juce::Array<juce::var> row { std::round (f.ppq * 1000.0) / 1000.0, round1 (f.loudness) };
        for (float b : f.bands)
            row.add (round1 (b));
        row.add (round1 (db (f.peak)));
        if (withStereo)
        {
            row.add (std::round (f.correlation * 100.0) / 100.0);
            row.add (std::round (f.side * 100.0) / 100.0);
        }
        frames.add (juce::var (row));
    }
    return obj ({ { "integrated", round1 (r.integrated) }, { "shortMax", round1 (r.shortMax) }, { "range", round1 (r.range) },
                  { "peak", round1 (db (r.peak)) }, { "truePeak", round1 (db (r.truePeak)) }, { "seconds", round1 (r.seconds) }, { "frames", frames } });
}

juce::var analysisReply (Engine& engine)
{
    juce::Array<juce::var> strips, buses;
    juce::var masterVar;
    for (const auto& r : engine.analysis())
    {
        const bool isMaster = r.key == Engine::kMasterChain;
        auto o = resultVar (r, isMaster);
        if (isMaster)
            masterVar = o;
        else if (r.key >= Engine::kBusChain)
        {
            o.getDynamicObject()->setProperty ("bus", r.key - Engine::kBusChain);
            buses.add (o);
        }
        else
        {
            o.getDynamicObject()->setProperty ("strip", r.key);
            strips.add (o);
        }
    }
    return obj ({ { "type", "analysis" }, { "strips", strips }, { "buses", buses }, { "master", masterVar }, { "gaps", engine.analysisGaps() } });
}
} // namespace

// -----------------------------------------------------------------------------
// Connection

// Callbacks on the connection's own thread (09/11/2026): audio-only messages are handled there, the
// rest goes to the message thread in the order it came (the app matches replies in order).
Connection::Connection (Link& owner) : InterprocessConnection (false), link (owner) {}

Connection::~Connection()
{
    disconnect();
}

void Connection::send (const juce::var& message)
{
    const auto text = juce::JSON::toString (message, true);
    juce::MemoryBlock block (text.toRawUTF8(), text.getNumBytesAsUTF8());
    sendMessage (block);
}

void Connection::connectionMade() {}

void Connection::connectionLost()
{
    juce::MessageManager::callAsync ([self = juce::WeakReference<Connection> (this), owner = &link] {
        if (self != nullptr)
            owner->lost (self.get());
    });
}

void Connection::messageReceived (const juce::MemoryBlock& data)
{
    const auto message = juce::JSON::parse (data.toString());
    const auto type = message["type"].toString();
    if (! greeted.load())
    {
        if (type != "hello" || ! link.checkToken (message["token"].toString()))
        {
            send (error ("hello", "Wrong or missing token"));
            // Disconnected and deleted on the message thread (not from inside its own thread).
            juce::MessageManager::callAsync ([self = juce::WeakReference<Connection> (this), owner = &link] {
                if (self != nullptr)
                    owner->lost (self.get());
            });
            return;
        }
        greeted = true;
    }
    if (Link::isAudioOnly (type))
    {
        link.handle (message, *this);
        return;
    }
    juce::MessageManager::callAsync ([self = juce::WeakReference<Connection> (this), owner = &link, message] {
        if (self == nullptr)
            return;
        const auto reply = owner->handle (message, *self);
        if (! reply.isVoid())
            self->send (reply);
    });
}

// -----------------------------------------------------------------------------
// Link

Link::Link (Engine& e, juce::String token, juce::File cache) : engine (e), expectedToken (std::move (token)), cacheFile (std::move (cache))
{
    stallWatch.startTimer (10);
    // Where the song is, from the sequencer's own thread (not the message thread: a plugin window
    // keeping it busy must not freeze the cursor).
    sequencer.onPlayhead = [this] (double t, bool ended, int id) {
        notify (obj ({ { "type", "playhead" }, { "id", id }, { "t", t }, { "ended", ended }, { "quiet", engine.quietSeconds() }, { "wall", juce::Time::getMillisecondCounterHiRes() },
                       { "epoch", (double) juce::Time::currentTimeMillis() } }));
    };
    engine.preview().onReady = [this] (const Preview::Said& said) {
        notify (obj ({ { "type", "event" }, { "event", "previewReady" }, { "id", said.id }, { "ok", said.error.isEmpty() }, { "error", said.error }, { "seconds", said.seconds },
                       { "ms", std::round (said.ms) } }));
    };
    sequencer.start();
    engine.stripInfo.act = [this] (const juce::String& action, const juce::String& who, int index, const juce::String& name) {
        notify (obj ({ { "type", "event" }, { "event", "strip" }, { "action", action }, { "who", who }, { "index", index }, { "name", name } }));
    };
    if (cacheFile.existsAsFile())
        if (auto xml = juce::parseXML (cacheFile))
            engine.known().recreateFromXml (*xml);
}

Link::~Link()
{
    sequencer.shutdown();
    engine.preview().close();
    engine.stripInfo.act = nullptr;
    engine.cancelExport();
    exporter.removeAllJobs (true, 30000);
    loader.removeAllJobs (true, 30000);
    for (auto& [id, cancelled] : stretches)
        cancelled->store (true);
    stretcher.removeAllJobs (true, 30000);
    stop();
    connections.clear();
}

juce::InterprocessConnection* Link::createConnectionObject()
{
    connections.push_back (std::make_unique<Connection> (*this));
    const juce::ScopedLock sl (sendLock);
    current = connections.back().get();
    connected = true;
    return current;
}

bool Link::isAudioOnly (const juce::String& type)
{
    // Engine::schedule, scheduleTransport, panic and the mix setters take the engine's own lock.
    return type == "midi" || type == "transport" || type == "panic" || type == "mix" || type == "automation" || type == "play" || type == "planUpdate"
           || type == "playStop";
}

void Link::StallWatch::timerCallback()
{
    const auto now = juce::Time::getMillisecondCounterHiRes();
    if (last > 0)
    {
        const auto late = now - last - 10.0;
        if (late > most.load())
            most.store (late);
    }
    last = now;
}

double Link::takeMessageStall()
{
    return stallWatch.most.exchange (0.0);
}

void Link::lost (Connection* c)
{
    if (current == c)
    {
        {
            const juce::ScopedLock sl (sendLock);
            current = nullptr;
        }
        // Four Hands went away: an export nobody waits for stops, and the engine goes back to the device.
        // A song it was playing stops too (P1: nobody would stop it otherwise).
        if (sequencer.isPlaying())
        {
            sequencer.stop();
            engine.panic();
        }
        engine.cancelExport();
        if (engine.exporting() && exporter.getNumJobs() == 0)
            engine.endExport();
    }
    // Deleted later: we are inside its own callback.
    juce::MessageManager::callAsync ([this, c] {
        connections.erase (std::remove_if (connections.begin(), connections.end(), [c] (auto& p) { return p.get() == c; }), connections.end());
    });
}

void Link::saveCache() const
{
    if (cacheFile == juce::File())
        return;
    if (auto xml = engine.known().createXml())
    {
        cacheFile.getParentDirectory().createDirectory();
        xml->writeTo (cacheFile);
    }
}

juce::var Link::pluginList() const
{
    juce::Array<juce::var> list;
    for (const auto& d : engine.known().getTypes())
        list.add (obj ({ { "id", d.createIdentifierString() },
                         { "name", d.name },
                         { "vendor", d.manufacturerName },
                         { "category", d.category },
                         { "format", d.pluginFormatName },
                         { "instrument", d.isInstrument } }));
    return obj ({ { "type", "plugins" }, { "list", list } });
}

void Link::notify (const juce::var& event)
{
    const juce::ScopedLock sl (sendLock);
    if (current != nullptr)
        current->send (event);
}

juce::var Link::handle (const juce::var& m, Connection& from)
{
    const auto type = m["type"].toString();

    if (type == "hello")
        return obj ({ { "type", "hello" },
                      { "version", 1 },
                      { "device", engine.deviceText() },
                      { "sampleRate", engine.getSampleRate() },
                      { "latency", engine.latencySeconds() },
                      { "deviceError", engine.deviceError() },
                      // F2.1 (31/10/2026): it plays the built-in sounds (requests "sounds" and their slot).
                      { "sounds", true },
                      { "soundsSlot", kSoundsSlot },
                      // A2 (03/11/2026): strips numbered by Four Hands, not by MIDI channel.
                      { "strips", kStrips },
                      // F2.2 part D: buses, and an engine that can route (older ones ignore "routing").
                      { "buses", kBuses },
                      // F2.4: it exports to WAV ("exportBegin", "export", "exportCancel").
                      { "export", true },
                      // F2.4, second part (04/12/2026): "export" can write stems in the same pass.
                      { "stems", true },
                      // P1 (12/12/2026): it plays the song by itself ("play", "planUpdate", "playStop").
                      { "sequencer", true }, { "audioThreads", engine.audioWorkerCount() + 1 },
                      { "cores", juce::SystemStats::getNumPhysicalCpus() }, { "protection", true },
                      { "pluginLatency", engine.pluginLatencySeconds() }, { "outputs", true }, { "stretch", true }, { "preview", true },
                      // FX2: it has the transitions instrument ("load" with "fourhands:transitions").
                      { "transitions", true },
                      // SA1: it has the sampler (request "sampler").
                      { "sampler", true },
                      // 30/12/2026: a strip over the plugin windows that automates the last control moved ("strips").
                      { "paramStrip", true },
                      // 30/12/2026: "export" can write a track's sound before its fader (stems "strip" and "source").
                      { "freeze", true } });

    if (type == "plugins")
        return pluginList();

    if (type == "scan")
    {
        juce::FileSearchPath where = engine.defaultSearchPath();
        if (m["paths"].isArray())
            for (const auto& p : *m["paths"].getArray())
                where.add (juce::File (p.toString()));
        const auto pedal = cacheFile.getSiblingFile ("plugins-scanning.txt");
        engine.scan (where, pedal, [&from] (const juce::String& file, float progress) { from.send (obj ({ { "type", "scanning" }, { "file", file }, { "progress", progress } })); });
        saveCache();
        return pluginList();
    }

    if (type == "load")
    {
        const int slot = m["slot"];
        const auto id = m["id"].toString();
        // FX2: Four Hands' own instruments are made here, not found among the VST3s.
        if (id == Transitions::kIdentifier)
        {
            const auto problem = engine.loadInstance (slot, std::make_unique<Transitions>());
            if (problem.isNotEmpty())
                return error ("load", problem);
            return obj ({ { "type", "loaded" }, { "slot", slot }, { "name", engine.nameOf (slot) } });
        }
        if (id == Sampler::kIdentifier)
        {
            const auto problem = engine.loadInstance (slot, std::make_unique<Sampler>());
            if (problem.isNotEmpty())
                return error ("load", problem);
            return obj ({ { "type", "loaded" }, { "slot", slot }, { "name", engine.nameOf (slot) } });
        }
        for (const auto& d : engine.known().getTypes())
            if (d.createIdentifierString() == id)
            {
                const auto problem = engine.load (slot, d);
                if (problem.isNotEmpty())
                    return error ("load", problem);
                return obj ({ { "type", "loaded" }, { "slot", slot }, { "name", engine.nameOf (slot) }, { "kept", engine.keptPlugins() } });
            }
        return error ("load", "Unknown plugin: " + id);
    }

    if (type == "unload")
    {
        engine.unload ((int) m["slot"]);
        return obj ({ { "type", "unloaded" }, { "slot", m["slot"] } });
    }

    if (type == "show")
        return obj ({ { "type", "shown" }, { "slot", m["slot"] }, { "ok", engine.showEditor ((int) m["slot"]) } });

    if (type == "midi")
    {
        // Several events at once: { slot, delay (seconds from now), data: [status, data1, data2] },
        // and for the built-in sounds `ch`, the strip (A2).
        if (auto* events = m["events"].getArray())
            for (const auto& e : *events)
            {
                const auto* bytes = e["data"].getArray();
                if (bytes == nullptr || bytes->isEmpty())
                    continue;
                const int b0 = (*bytes)[0];
                const int b1 = bytes->size() > 1 ? (int) (*bytes)[1] : 0;
                const int b2 = bytes->size() > 2 ? (int) (*bytes)[2] : 0;
                const auto strip = e.hasProperty ("ch") ? (int) e["ch"] : -1;
                engine.schedule ((int) e["slot"], (double) e["delay"], juce::MidiMessage (b0, b1, b2), strip);
            }
        return {};
    }

    if (type == "play" || type == "planUpdate")
    {
        // P1 (docs/audio-engine.md, 11): the song as a plan in its own seconds. "play" also has
        // { from, startDelay, id, start }; "planUpdate" replaces what is not placed yet. No reply.
        juce::String problem;
        auto plan = Sequencer::parse (m, problem);
        if (plan == nullptr)
            return {};
        if (type == "play")
            sequencer.play (std::move (plan), (double) m["from"], (double) m.getProperty ("startDelay", 0.05), (int) m.getProperty ("id", 0));
        else
            sequencer.update (std::move (plan));
        return {};
    }

    // P5 (docs/audio-engine.md, 15): the outputs there are, and the one to play through.
    if (type == "outputs")
    {
        auto reply = engine.describeOutputs();
        reply.getDynamicObject()->setProperty ("type", "outputs");
        return reply;
    }
    if (type == "setOutput")
    {
        Engine::OutputChoice choice;
        choice.type = m["outputType"].toString();
        choice.device = m["device"].toString();
        choice.rate = (double) m["rate"];
        choice.buffer = (int) m["buffer"];
        const auto error = engine.setOutput (choice);
        auto reply = engine.describeOutputs();
        reply.getDynamicObject()->setProperty ("type", "outputSet");
        reply.getDynamicObject()->setProperty ("problem", error);
        return reply;
    }

    if (type == "setProtection")
    {
        // P2 (docs/audio-engine.md, 13): ms ahead (0: off). The latency comes back with it.
        engine.setProtection ((double) m["ms"]);
        return obj ({ { "type", "protectionSet" }, { "latency", engine.latencySeconds() } });
    }

    if (type == "playStop")
    {
        sequencer.stop();
        engine.panic();
        return {};
    }

    if (type == "transport")
    {
        // F2.2 (04/11/2026): [{ delay, playing, ppq, bpm, num, den, bar }], with the notes. No reply.
        if (auto* points = m["points"].getArray())
            for (const auto& p : *points)
            {
                Engine::TransportPoint t;
                t.playing = (bool) p["playing"];
                t.ppq = (double) p["ppq"];
                t.bpm = juce::jlimit (10.0, 1000.0, (double) p["bpm"]);
                t.num = juce::jmax (1, (int) p["num"]);
                t.den = juce::jmax (1, (int) p["den"]);
                t.bar = (double) p["bar"];
                engine.scheduleTransport ((double) p["delay"], t);
            }
        return {};
    }

    if (type == "automation")
    {
        // F2.4 (docs/audio-engine.md, 10.4): { lanes: [{ target: { kind, strip | bus, to, id, name,
        // index, slot }, db, reset, clear, points: [{ delay, value }] }], clearAll }. No reply.
        if ((bool) m["clearAll"])
            engine.clearAllAutomation();
        if (auto* list = m["lanes"].getArray())
            for (const auto& l : *list)
            {
                const auto& t = l["target"];
                Engine::AutomationTarget target;
                const auto kind = t["kind"].toString();
                using K = Engine::AutomationTarget;
                if (kind == "gain") target.kind = K::gain;
                else if (kind == "pan") target.kind = K::pan;
                else if (kind == "send") target.kind = K::send;
                else if (kind == "busGain") target.kind = K::busGain;
                else if (kind == "busPan") target.kind = K::busPan;
                else if (kind == "busSend") target.kind = K::busSend;
                else if (kind == "master") target.kind = K::master;
                else if (kind == "param") target.kind = K::param;
                else continue;
                target.index = t.hasProperty ("strip") ? (int) t["strip"] : t.hasProperty ("bus") ? (int) t["bus"] : t.hasProperty ("slot") ? (int) t["slot"] : 0;
                target.to = t.hasProperty ("to") ? (int) t["to"] : 0;
                target.id = t["id"].toString();
                target.name = t["name"].toString();
                target.paramIndex = t.hasProperty ("index") ? (int) t["index"] : -1;
                if ((bool) l["clear"])
                {
                    engine.clearAutomation (target);
                    continue;
                }
                std::vector<Engine::AutomationPoint> points;
                if (auto* ps = l["points"].getArray())
                    for (const auto& p : *ps)
                        points.push_back ({ (double) p["delay"], (double) p["value"] });
                engine.automate (target, (bool) l["db"], points, (bool) l["reset"]);
            }
        return {};
    }

    if (type == "paramValue")
    {
        // The normalised value of a plugin parameter for a text ("-6 dB"), without setting it.
        const auto v = engine.parameterValueFor (m["id"].toString(), m.hasProperty ("slot") ? (int) m["slot"] : -1, (int) m["index"], m["text"].toString());
        return obj ({ { "type", "paramValue" }, { "ok", v >= 0.0f }, { "value", v } });
    }

    if (type == "panic")
    {
        engine.panic();
        return {};
    }

    if (type == "getState")
    {
        const int slot = m["slot"];
        return obj ({ { "type", "state" }, { "slot", slot }, { "data", engine.state (slot).toBase64Encoding() } });
    }

    if (type == "strips")
    {
        // { texts: { hint, moved, automate, lane, all }, automated: [{ who, indexes }] }: what the strip over each
        // plugin window says, and which parameters have a lane already. `who`: "x7" (an effect) or "#3" (a strip's instrument).
        auto& info = engine.stripInfo;
        const auto texts = m["texts"];
        info.hint = texts["hint"].toString();
        info.moved = texts["moved"].toString();
        info.automate = texts["automate"].toString();
        info.lane = texts["lane"].toString();
        info.all = texts["all"].toString();
        info.on = info.automate.isNotEmpty();
        info.automated.clear();
        if (auto* list = m["automated"].getArray())
            for (const auto& a : *list)
                if (auto* indexes = a["indexes"].getArray())
                    for (const auto& i : *indexes)
                        info.automated[a["who"].toString()].insert ((int) i);
        return obj ({ { "type", "stripsSet" }, { "ok", true } });
    }

    if (type == "windows")
    {
        juce::Array<juce::var> slots;
        for (auto slot : engine.openWindows())
            slots.add (slot);
        return obj ({ { "type", "windows" }, { "slots", slots } });
    }

    if (type == "setState")
    {
        juce::MemoryBlock data;
        data.fromBase64Encoding (m["data"].toString());
        return obj ({ { "type", "stateSet" }, { "slot", m["slot"] }, { "ok", engine.setState ((int) m["slot"], data) } });
    }

    if (type == "sounds")
    {
        // A bank for the built-in sounds: the reply comes at once, the load later, as an event
        // ("soundsLoaded"), so MIDI and the other requests go on meanwhile.
        const int offset = m["offset"];
        const juce::File file (m["path"].toString());
        const auto id = m["id"].toString();
        engine.sounds();
        juce::WeakReference<Link> self (this);
        auto& e = engine;
        loader.addJob ([self, &e, offset, file, id] {
            const auto started = juce::Time::getMillisecondCounterHiRes();
            int presets = 0;
            const auto problem = e.loadSoundBank (offset, file, presets);
            const auto ms = (int) (juce::Time::getMillisecondCounterHiRes() - started);
            juce::MessageManager::callAsync ([self, offset, id, problem, presets, ms] {
                if (auto* link = self.get())
                    if (link->current != nullptr)
                        link->current->send (obj ({ { "type", "event" },
                                                    { "event", "soundsLoaded" },
                                                    { "id", id },
                                                    { "offset", offset },
                                                    { "ok", problem.isEmpty() },
                                                    { "error", problem },
                                                    { "presets", presets },
                                                    { "ms", ms } }));
            });
        });
        return obj ({ { "type", "soundsLoading" }, { "id", id }, { "offset", offset } });
    }

    // The reference track (F2.4, second part; docs/audio-engine.md, 10.3). "referenceMeasure"
    // { path, id }: read and measured on the loader's thread, then "referenceMeasured" { id, path,
    // ok, error, measure } with what the ear measured (as the Master's). "referenceLoad" { path, id }:
    // read to be played, "referenceLoaded" { id, ok, error, seconds }; an empty path removes it.
    // "referenceListen" { on, gain }: what is heard (no reply).
    if (type == "referenceMeasure" || type == "referenceLoad")
    {
        const auto path = m["path"].toString();
        const auto id = m["id"].toString();
        const bool measure = type == "referenceMeasure";
        if (path.isEmpty() && ! measure)
        {
            engine.listenToReference (false, 1.0f);
            engine.setReference (nullptr);
            return obj ({ { "type", "referenceCleared" } });
        }
        if (! juce::File::isAbsolutePath (path))
            return error (type, "A full path is needed");
        juce::WeakReference<Link> self (this);
        auto& e = engine;
        const juce::File file (path);
        loader.addJob ([self, &e, file, id, measure] {
            juce::String problem;
            auto audio = readReference (file, problem);
            juce::var measured;
            double seconds = 0;
            if (audio != nullptr)
            {
                seconds = audio->audio.getNumSamples() / audio->rate;
                if (measure)
                    measured = resultVar (measureReference (*audio), true);
            }
            // The audio moves to the message thread, where the engine takes it.
            auto shared = std::shared_ptr<ReferenceAudio> (audio.release());
            juce::MessageManager::callAsync ([self, &e, id, file, measure, problem, measured, seconds, shared] {
                auto* link = self.get();
                if (link == nullptr)
                    return;
                if (! measure && shared != nullptr)
                    e.setReference (std::make_unique<ReferenceAudio> (std::move (*shared)));
                if (link->current != nullptr)
                    link->current->send (obj ({ { "type", "event" },
                                                { "event", measure ? "referenceMeasured" : "referenceLoaded" },
                                                { "id", id },
                                                { "path", file.getFullPathName() },
                                                { "ok", problem.isEmpty() },
                                                { "error", problem },
                                                { "seconds", std::round (seconds * 10.0) / 10.0 },
                                                { "measure", measured } }));
            });
        });
        return obj ({ { "type", measure ? "referenceMeasuring" : "referenceLoading" }, { "id", id } });
    }

    // Audio tracks (A1; docs/audio-engine.md, 17). "audioImport" { id, source, wav, peaks }: on the
    // loader's thread, the file is decoded to `wav` (empty: it is already a WAV and only its
    // waveform is wanted) and its waveform written to `peaks`; events "audioImportProgress" { id,
    // done } and then "audioImported" { id, ok, error, rate, channels, seconds }.
    if (type == "audioImport")
    {
        const auto id = m["id"].toString();
        const auto source = m["source"].toString();
        const auto wav = m["wav"].toString();
        const auto peaks = m["peaks"].toString();
        if (! juce::File::isAbsolutePath (source) || ! juce::File::isAbsolutePath (peaks) || (wav.isNotEmpty() && ! juce::File::isAbsolutePath (wav)))
            return error (type, "Full paths are needed");
        juce::WeakReference<Link> self (this);
        auto tell = [self] (juce::var event) {
            juce::MessageManager::callAsync ([self, event] {
                if (auto* link = self.get(); link != nullptr && link->current != nullptr)
                    link->current->send (event);
            });
        };
        loader.addJob ([tell, id, source, wav, peaks] {
            double said = 0;
            const auto done = importAudio (juce::File (source), wav.isEmpty() ? juce::File() : juce::File (wav), juce::File (peaks), [&] (double d) {
                if (d - said >= 0.05)
                {
                    said = d;
                    tell (obj ({ { "type", "event" }, { "event", "audioImportProgress" }, { "id", id }, { "done", std::round (d * 100.0) / 100.0 } }));
                }
                return true;
            });
            tell (obj ({ { "type", "event" },
                         { "event", "audioImported" },
                         { "id", id },
                         { "ok", done.error.isEmpty() },
                         { "error", done.error },
                         { "rate", done.rate },
                         { "channels", done.channels },
                         { "seconds", std::round (done.seconds * 1.0e6) / 1.0e6 } }));
        });
        return obj ({ { "type", "audioImporting" }, { "id", id } });
    }

    // A4 (docs/audio-engine.md, 18). "audioStretch" { id, source, target, map: [[from, to]…],
    // semitones, formants }: `source` at another tempo, to the new file `target` (AudioStretch.h).
    // Several at once, below every other thread; events "audioStretchProgress" { id, done } and
    // then "audioStretched" { id, ok, error, seconds, ms }. "audioStretchCancel" { id } stops one,
    // started or not: it ends with ok false and the error "Cancelled".
    if (type == "audioStretch")
    {
        const auto id = m["id"].toString();
        const auto source = m["source"].toString();
        const auto target = m["target"].toString();
        if (! juce::File::isAbsolutePath (source) || ! juce::File::isAbsolutePath (target))
            return error (type, "Full paths are needed");
        std::vector<std::pair<double, double>> map;
        if (auto* list = m["map"].getArray())
            for (const auto& p : *list)
                map.push_back ({ (double) p[0], (double) p[1] });
        const double semitones = juce::jlimit (-24.0, 24.0, (double) m["semitones"]);
        const bool formants = m["formants"];
        auto cancelled = std::make_shared<std::atomic<bool>> (false);
        stretches[id] = cancelled;
        juce::WeakReference<Link> self (this);
        auto tell = [self] (juce::var event, bool last) {
            juce::MessageManager::callAsync ([self, event, last] {
                auto* link = self.get();
                if (link == nullptr)
                    return;
                if (last)
                    link->stretches.erase (event["id"].toString());
                if (link->current != nullptr)
                    link->current->send (event);
            });
        };
        stretcher.addJob ([=] {
            const double began = juce::Time::getMillisecondCounterHiRes();
            StretchedAudio done;
            if (cancelled->load())
                done.error = "Cancelled";
            else
                done = stretchAudio (juce::File (source), juce::File (target), map, semitones, formants, [&] (double d) {
                    tell (obj ({ { "type", "event" }, { "event", "audioStretchProgress" }, { "id", id }, { "done", std::round (d * 100.0) / 100.0 } }), false);
                    return ! cancelled->load();
                });
            tell (obj ({ { "type", "event" },
                         { "event", "audioStretched" },
                         { "id", id },
                         { "ok", done.error.isEmpty() },
                         { "error", done.error },
                         { "seconds", done.seconds },
                         { "ms", std::round (juce::Time::getMillisecondCounterHiRes() - began) } }),
                  true);
        });
        return obj ({ { "type", "audioStretching" }, { "id", id } });
    }
    if (type == "audioStretchCancel")
    {
        if (const auto it = stretches.find (m["id"].toString()); it != stretches.end())
            it->second->store (true);
        return obj ({ { "type", "audioStretchCancelled" }, { "id", m["id"] } });
    }

    // "clips" { slot, files: [path…] }: the slot plays an audio track (its clips' files, by index;
    // ClipPlayer.h), replacing what it had. Reply "clipsSet" { slot, missing: [path…] }.
    if (type == "clips")
    {
        const int slot = m["slot"];
        if (slot < 0 || slot >= kSlots)
            return error (type, "Invalid slot");
        juce::StringArray files;
        if (auto* list = m["files"].getArray())
            for (const auto& f : *list)
                files.add (f.toString());
        auto* player = engine.clipPlayer (slot);
        if (player == nullptr)
        {
            auto made = std::make_unique<ClipPlayer>();
            player = made.get();
            const auto problem = engine.loadInstance (slot, std::move (made));
            if (problem.isNotEmpty())
                return error (type, problem);
        }
        juce::Array<juce::var> missing;
        for (const auto& f : player->setClips (files))
            missing.add (f);
        // Its voices ended with the old files: the next plan says which clips go on sounding.
        sequencer.clipsChanged (slot);
        return obj ({ { "type", "clipsSet" }, { "slot", slot }, { "missing", missing } });
    }

    // The sampler (SA1; docs/audio-engine.md, 23). "sampler" { slot, file, controls: { id: value } }:
    // the slot plays that sound, with those controls in their own units; what is not said stays. It
    // makes the instrument if the slot has another. Without `file` only the controls change. The
    // reply is at once, "samplerSet" { slot, unknown: [id…] }; the file is read on the loader's
    // thread, and the event "samplerReady" { slot, file, ok, error, seconds } says when it plays.
    if (type == "sampler")
    {
        const int slot = m["slot"];
        if (slot < 0 || slot >= kSlots)
            return error (type, "Invalid slot");
        const auto file = m["file"].toString();
        if (file.isNotEmpty() && ! juce::File::isAbsolutePath (file))
            return error (type, "A full path is needed");
        if (engine.sampler (slot) == nullptr)
        {
            const auto problem = engine.loadInstance (slot, std::make_unique<Sampler>());
            if (problem.isNotEmpty())
                return error (type, problem);
        }
        auto* made = engine.sampler (slot);
        juce::Array<juce::var> unknown;
        if (auto* controls = m["controls"].getDynamicObject())
            for (const auto& c : controls->getProperties())
                if (! made->set (c.name.toString(), (double) c.value))
                    unknown.add (c.name.toString());
        if (file.isNotEmpty())
        {
            juce::WeakReference<Link> self (this);
            const int asked = ++samplerAsked[slot];
            loader.addJob ([self, slot, file, asked] {
                juce::String why;
                auto sound = Sampler::read (juce::File (file), why);
                juce::MessageManager::callAsync ([self, slot, file, asked, why, sound] {
                    auto* link = self.get();
                    // Another sound was asked for meanwhile, or the track has another instrument.
                    if (link == nullptr || link->samplerAsked[slot] != asked)
                        return;
                    auto* player = link->engine.sampler (slot);
                    if (player == nullptr)
                        return;
                    if (sound != nullptr)
                        player->setSound (sound, juce::File (file));
                    if (link->current != nullptr)
                        link->current->send (obj ({ { "type", "event" },
                                                    { "event", "samplerReady" },
                                                    { "slot", slot },
                                                    { "file", file },
                                                    { "ok", sound != nullptr },
                                                    { "error", why },
                                                    { "seconds", sound != nullptr ? std::round (sound->seconds() * 1.0e6) / 1.0e6 : 0.0 } }));
                });
            });
        }
        return obj ({ { "type", "samplerSet" }, { "slot", slot }, { "unknown", unknown } });
    }

    // A sample heard before it goes into the song (docs/audio-engine.md, 22). "preview" { id, path,
    // bpm, beats, semitones, loop, withSong, grid, songBpm }; event "previewReady" { id, ok, error,
    // seconds, ms } as soon as it can be heard. "previewStop"; "previewGain" { gain } (linear); "previewAt" answers where
    // it is (0 to 1; -1: nothing sounds).
    if (type == "preview")
    {
        Preview::Request r;
        r.id = m["id"].toString();
        if (! juce::File::isAbsolutePath (m["path"].toString()))
            return error (type, "A full path is needed");
        r.file = juce::File (m["path"].toString());
        r.bpm = juce::jlimit (0.0, 1000.0, (double) m["bpm"]);
        r.beats = juce::jlimit (0.0, 4096.0, (double) m["beats"]);
        r.semitones = juce::jlimit (-24.0, 24.0, (double) m["semitones"]);
        r.loop = m["loop"];
        r.withSong = m.getProperty ("withSong", true);
        r.grid = juce::jmax (0.0, (double) m["grid"]);
        r.songBpm = juce::jlimit (10.0, 1000.0, (double) m.getProperty ("songBpm", 120.0));
        if (m.hasProperty ("gain"))
            engine.preview().setGain ((float) (double) m["gain"]);
        engine.preview().play (r);
        return obj ({ { "type", "previewLoading" }, { "id", r.id } });
    }
    if (type == "previewStop")
    {
        engine.preview().stop();
        return obj ({ { "type", "previewStopped" } });
    }
    if (type == "previewGain")
    {
        engine.preview().setGain ((float) (double) m.getProperty ("gain", 1.0));
        return {};
    }
    if (type == "previewAt")
        return obj ({ { "type", "previewAt" }, { "at", engine.preview().position() } });

    if (type == "referenceListen")
    {
        engine.listenToReference ((bool) m.getProperty ("on", false), (float) (double) m.getProperty ("gain", 1.0));
        return {};
    }

    if (type == "mix")
    {
        // F2.2: the strips that changed, { ch (the strip), gain, pan, on }; part D: the buses that
        // changed, { bus, gain, pan, on }; the master fader (`master`, linear), when it comes. No reply.
        if (auto* list = m["channels"].getArray())
            for (const auto& c : *list)
                engine.setMix ((int) c["ch"], (double) c["gain"], (double) c["pan"], c.hasProperty ("on") ? (bool) c["on"] : true);
        if (auto* list = m["buses"].getArray())
            for (const auto& c : *list)
                engine.setBusMix ((int) c["bus"], (double) c["gain"], (double) c["pan"], c.hasProperty ("on") ? (bool) c["on"] : true);
        if (m.hasProperty ("master"))
            engine.setMasterGain ((double) m["master"]);
        return {};
    }

    if (type == "routing")
    {
        // F2.2 part D, the whole routing: { strips: [{ ch, out, sends: [{ bus, level, pre }] }],
        // buses: [{ bus, out, sends }], order: [bus…], instrumentReverb }. `out` -1: the master.
        auto route = [] (const juce::var& c) {
            Engine::Route r;
            r.out = c.hasProperty ("out") ? (int) c["out"] : -1;
            if (auto* sends = c["sends"].getArray())
                for (const auto& x : *sends)
                    r.sends.push_back ({ (int) x["bus"], (float) (double) x["level"], (bool) x["pre"] });
            return r;
        };
        std::vector<std::pair<int, Engine::Route>> strips, buses;
        std::vector<int> order;
        if (auto* list = m["strips"].getArray())
            for (const auto& c : *list)
                strips.push_back ({ (int) c["ch"], route (c) });
        if (auto* list = m["buses"].getArray())
            for (const auto& c : *list)
                buses.push_back ({ (int) c["bus"], route (c) });
        if (auto* list = m["order"].getArray())
            for (const auto& b : *list)
                order.push_back ((int) b);
        // No reply, like "mix" (Four Hands sends it without waiting; a reply only filled its log).
        engine.setRouting (std::move (strips), std::move (buses), std::move (order), m.hasProperty ("instrumentReverb") ? (int) m["instrumentReverb"] : -1);
        return {};
    }

    if (type == "meters" || type == "levels")
    {
        // "meters": since the last time (the mixer's meters); "levels": since resetLevels (the AI).
        const auto levels = engine.takeMeters (type == "levels");
        const auto busLevels = engine.takeBusMeters (type == "levels");
        auto level = [] (const Engine::Level& l) { return obj ({ { "peak", l.peak }, { "rms", l.rms }, { "clips", (juce::int64) l.clips } }); };
        juce::Array<juce::var> list, buses;
        // A2: one per strip in use (the app maps them to its tracks), then the master; part D: the buses.
        for (size_t i = 0; i + 1 < levels.size(); ++i)
            list.add (level (levels[i]));
        for (const auto& l : busLevels)
            buses.add (level (l));
        return obj ({ { "type", type }, { "channels", list }, { "master", level (levels.back()) }, { "buses", buses } });
    }

    if (type == "analysis")
    {
        // F2.3: what the last playback measured. Per strip / bus / master: integrated loudness
        // (LUFS), loudest short-term, loudness range, peak and true peak (dBFS), seconds, and a frame
        // per second: [ppq, LUFS, seven bands in dB, peak dB] (+ [correlation, side share] on the master).
        return analysisReply (engine);
    }

    if (type == "resetLevels")
    {
        engine.resetLevels();
        return obj ({ { "type", "levelsReset" } });
    }

    if (type == "stats")
    {
        const auto s = engine.takeStats();
        const auto q = sequencer.takeStats();
        // Where the time goes (09/11/2026): [strip, ms summed, worst ms] for strips that cost anything.
        juce::Array<juce::var> strips;
        for (int i = 0; i < s.stripsSeen; ++i)
            if (s.stripSum[(size_t) i] > 0)
                strips.add (juce::Array<juce::var> { i, s.stripSum[(size_t) i], s.stripMax[(size_t) i] });
        const auto stage = [] (double sum, double most) { return juce::var (juce::Array<juce::var> { sum, most }); };
        return obj ({ { "type", "stats" }, { "blocks", (juce::int64) s.blocks }, { "maxLoad", s.maxLoad },
                      { "avgLoad", s.blocks > 0 ? s.sumLoad / (double) s.blocks : 0.0 }, { "late", s.late },
                      { "overruns", s.overruns }, { "absorbed", s.absorbed }, { "minAheadMs", s.minAheadMs }, { "xruns", s.xruns }, { "budgetMs", s.budgetMs }, { "strips", strips },
                      { "wait", stage (s.waitSum, s.waitMax) }, { "sounds", stage (s.soundsSum, s.soundsMax) },
                      { "mix", stage (s.mixSum, s.mixMax) }, { "analysis", stage (s.analysisSum, s.analysisMax) },
                      { "gapMax", s.gapMax }, { "gaps", s.gaps }, { "messageStall", takeMessageStall() },
                      // P1: how ahead the sequencer placed the notes, and any it placed too late.
                      { "sequencer", obj ({ { "batches", q.batches }, { "aheadMinMs", q.batches > 0 ? q.aheadMinMs : 0.0 }, { "placedLate", q.placedLate } }) } });
    }

    // --- Insert effects (F2.2 part C) ---------------------------------------------------------
    if (type == "inserts")
    {
        // { strip (-1: the master), chain: [{ id, kind, plugin, bypass, params: { name: value } }] }
        std::vector<Engine::InsertSpec> specs;
        if (auto* list = m["chain"].getArray())
            for (const auto& c : *list)
            {
                Engine::InsertSpec spec;
                spec.id = c["id"].toString();
                spec.kind = c["kind"].toString();
                spec.pluginId = c["plugin"].toString();
                spec.bypass = (bool) c["bypass"];
                // DI3: { keyStrip: n } listens to that strip's notes.
                spec.keyStrip = c.hasProperty ("keyStrip") ? (int) c["keyStrip"] : -1;
                // What of its notes makes the key: 1 velocity, 2 expression (CC11), 4 modulation (CC1).
                spec.keyFlags = c.hasProperty ("keyFlags") ? (int) c["keyFlags"] : 3;
                // FX3: { keyNote: 36 }, and the curves as rows of [x, y, shape, amount].
                spec.keyNote = c.hasProperty ("keyNote") ? (int) c["keyNote"] : -1;
                static const char* modules[] = { "time", "bits", "distortion", "filter", "noise", "volume", "width", "pan" };
                for (size_t i = 0; i < spec.curves.size(); ++i)
                    if (auto* rows = c["curves"][modules[i]].getArray())
                        for (const auto& row : *rows)
                            spec.curves[i].push_back ({ (double) row[0], (double) row[1], (CurveShape) juce::jlimit (0, 7, (int) row[2]), (double) row[3] });
                if (auto* params = c["params"].getDynamicObject())
                    for (const auto& p : params->getProperties())
                        spec.params.push_back ({ p.name.toString(), (double) p.value });
                specs.push_back (std::move (spec));
            }
        // Parte D: { bus: n } instead of a strip, for a bus's chain.
        const int strip = m.hasProperty ("bus") ? Engine::kBusChain + (int) m["bus"] : (int) m["strip"];
        const auto problems = engine.setChain (strip, specs);
        juce::Array<juce::var> errors;
        for (const auto& [id, message] : problems)
            errors.add (obj ({ { "id", id }, { "error", message } }));
        return obj ({ { "type", "insertsSet" }, { "strip", m.hasProperty ("bus") ? m["strip"] : juce::var (strip) }, { "bus", m["bus"] }, { "latency", engine.chainLatency (strip) }, { "compensation", engine.compensation() }, { "errors", errors } });
    }

    if (type == "showInsert")
        return obj ({ { "type", "shown" }, { "id", m["id"] }, { "ok", engine.showInsert (m["id"].toString()) } });

    if (type == "insertWindows")
    {
        juce::Array<juce::var> ids;
        for (const auto& id : engine.openInsertWindows())
            ids.add (id);
        return obj ({ { "type", "insertWindows" }, { "ids", ids } });
    }

    if (type == "getInsertState")
        return obj ({ { "type", "insertState" }, { "id", m["id"] }, { "data", engine.insertState (m["id"].toString()).toBase64Encoding() } });

    if (type == "setInsertState")
    {
        juce::MemoryBlock data;
        data.fromBase64Encoding (m["data"].toString());
        return obj ({ { "type", "insertStateSet" }, { "id", m["id"] }, { "ok", engine.setInsertState (m["id"].toString(), data) } });
    }

    if (type == "reductions")
    {
        // How much each compressor and limiter is reducing now (the console's meters, later).
        juce::DynamicObject::Ptr out = new juce::DynamicObject();
        if (auto* ids = m["ids"].getArray())
            for (const auto& id : *ids)
                out->setProperty (id.toString(), engine.insertReduction (id.toString()));
        return obj ({ { "type", "reductions" }, { "values", juce::var (out.get()) } });
    }

    if (type == "curveSlices")
    {
        // FX4: the sound behind the curve while its window is open: [in, out, left, right, sides, then where each curve is, as CURVE_MODULES] each.
        juce::Array<juce::var> rows;
        const auto short4 = [] (float v) { return std::round (v * 10000.0) / 10000.0; };
        for (const auto& s : engine.insertCurveSlices (m["id"].toString()))
            {
            juce::Array<juce::var> row { short4 (s.in), short4 (s.out), short4 (s.left), short4 (s.right), short4 (s.sides) };
            for (const float at : s.at)
                row.add (short4 (at));
            rows.add (row);
        }
        return obj ({ { "type", "curveSlices" }, { "seconds", CurveSlice::kSamples / engine.getSampleRate() }, { "slices", rows } });
    }

    if (type == "bandStats")
    {
        // MA5: each multiband's reduction per band since the last ask (analyze_mix).
        juce::DynamicObject::Ptr out = new juce::DynamicObject();
        if (auto* ids = m["ids"].getArray())
            for (const auto& id : *ids)
            {
                juce::Array<juce::var> bands;
                for (auto [mean, most] : engine.insertBandStats (id.toString()))
                {
                    juce::DynamicObject::Ptr b = new juce::DynamicObject();
                    b->setProperty ("mean", mean);
                    b->setProperty ("max", most);
                    bands.add (juce::var (b.get()));
                }
                out->setProperty (id.toString(), bands);
            }
        return obj ({ { "type", "bandStats" }, { "values", juce::var (out.get()) } });
    }

    if (type == "params")
    {
        // A plugin's parameters: an effect's (`id`) or an instrument's (`slot`).
        const auto list = engine.parameters (m["id"].toString(), m.hasProperty ("slot") ? (int) m["slot"] : -1);
        juce::Array<juce::var> out;
        for (const auto& p : list)
            out.add (obj ({ { "index", p.index }, { "name", p.name }, { "text", p.text }, { "label", p.label }, { "value", p.value } }));
        return obj ({ { "type", "params" }, { "params", out } });
    }

    if (type == "setParam")
    {
        bool ok = false;
        float after = 0;
        const auto text = engine.setParameter (m["id"].toString(), m.hasProperty ("slot") ? (int) m["slot"] : -1, (int) m["index"], (float) (double) m["value"], m["text"].toString(), ok, &after);
        // Refused (it reads nothing like that): `range` says what it can be.
        if (! ok)
            return obj ({ { "type", "paramSet" }, { "ok", false }, { "range", text } });
        return obj ({ { "type", "paramSet" }, { "ok", ok }, { "text", text }, { "value", after } });
    }

    if (type == "exportBegin")
    {
        sequencer.stop();
        // F2.4: { rate }. The device is let go and everything prepared at that rate, at the song's
        // start; then Four Hands sends the whole song ("midi", "transport", delays from the start).
        const auto problem = engine.beginExport ((double) m.getProperty ("rate", 48000.0));
        if (problem.isNotEmpty())
            return error ("exportBegin", problem);
        return obj ({ { "type", "exportReady" }, { "sampleRate", engine.getSampleRate() } });
    }

    if (type == "export")
    {
        // { path, seconds, tail, bits, title, artist, stems }: renders on a thread of its own. Events:
        // "exportProgress" { seconds } a few times a second, then "exportDone" { path, seconds,
        // cancelled, error, lufs, truePeak, stems, sumResidual } with the engine back on the device.
        // `path` may be empty when `stems` ([{ path, kind: "track" | "bus" | "builtIn", index }]) are
        // wanted alone (docs/audio-engine.md, 10.1). The kinds "strip" and "source" are the sound a track
        // is frozen to, with its effects or without them (docs/audio-engine.md, 21).
        if (! engine.exporting())
            return error ("export", "exportBegin first");
        const auto path = m["path"].toString();
        Engine::ExportSpec spec;
        if (juce::File::isAbsolutePath (path))
            spec.file = juce::File (path);
        spec.seconds = (double) m["seconds"];
        spec.maxTail = (double) m.getProperty ("tail", 10.0);
        spec.bits = (int) m.getProperty ("bits", 24);
        spec.title = m["title"].toString();
        spec.artist = m["artist"].toString();
        // Measure without playing (docs/audio-engine.md, 10.2): no files; "measureDone" brings the
        // AI's ear's measurements, read before the engine goes back to the device (which forgets them).
        spec.measureOnly = (bool) m.getProperty ("measure", false);
        spec.measureFrom = (double) m.getProperty ("from", 0.0);
        bool stemsOk = true;
        if (const auto* list = m["stems"].getArray())
            for (const auto& item : *list)
            {
                Engine::StemSpec st;
                const auto stemPath = item["path"].toString();
                const auto kind = item["kind"].toString();
                if (! juce::File::isAbsolutePath (stemPath) || (kind != "track" && kind != "bus" && kind != "builtIn" && kind != "strip" && kind != "source"))
                {
                    stemsOk = false;
                    break;
                }
                st.file = juce::File (stemPath);
                st.kind = kind == "track" ? Engine::StemSpec::track : kind == "bus" ? Engine::StemSpec::bus : kind == "strip" ? Engine::StemSpec::strip : kind == "source" ? Engine::StemSpec::source : Engine::StemSpec::builtIn;
                st.index = (int) item.getProperty ("index", 0);
                spec.stems.push_back (st);
            }
        if ((! spec.measureOnly && spec.file == juce::File() && spec.stems.empty()) || ! stemsOk || spec.seconds <= 0)
        {
            engine.endExport();
            return error ("export", "A full path (or stems with theirs) and a length are needed");
        }
        exporter.addJob ([this, spec] {
            const auto result = engine.renderExport (spec, [this] (double seconds) {
                notify (obj ({ { "type", "event" }, { "event", "exportProgress" }, { "seconds", seconds } }));
            });
            juce::MessageManager::callAsync ([this, spec, result] {
                if (spec.measureOnly)
                {
                    auto done = obj ({ { "type", "event" }, { "event", "measureDone" }, { "seconds", result.seconds }, { "cancelled", result.cancelled }, { "error", result.error }, { "analysis", analysisReply (engine) } });
                    engine.endExport();
                    notify (done);
                    return;
                }
                // What the export measured, read before the engine goes back to the device.
                double lufs = -100, truePeak = -120;
                const auto measured = engine.analysis();
                auto db = [] (double linear) { return linear > 1e-9 ? std::round (200.0 * std::log10 (linear)) / 10.0 : -120.0; };
                for (const auto& r : measured)
                    if (r.key == Engine::kMasterChain)
                    {
                        lufs = std::round (r.integrated * 10.0) / 10.0;
                        truePeak = db (r.truePeak);
                    }
                // Each stem: its sample peak and, for tracks and buses, the loudness the AI's ear measured.
                juce::Array<juce::var> stems;
                for (size_t i = 0; i < result.stems.size() && i < spec.stems.size(); ++i)
                {
                    const auto& st = spec.stems[i];
                    const int key = st.kind == Engine::StemSpec::track ? st.index : st.kind == Engine::StemSpec::bus ? Engine::kBusChain + st.index : -1;
                    double stemLufs = -100;
                    for (const auto& r : measured)
                        if (key >= 0 && r.key == key)
                            stemLufs = std::round (r.integrated * 10.0) / 10.0;
                    stems.add (obj ({ { "path", result.stems[i].file.getFullPathName() },
                                      { "peak", db (result.stems[i].peak) },
                                      { "lufs", stemLufs },
                                      { "silent", result.stems[i].silent } }));
                }
                engine.endExport();
                notify (obj ({ { "type", "event" },
                               { "event", "exportDone" },
                               { "path", spec.file == juce::File() ? juce::String() : spec.file.getFullPathName() },
                               { "seconds", result.seconds },
                               { "cancelled", result.cancelled },
                               { "error", result.error },
                               { "lufs", lufs },
                               { "truePeak", truePeak },
                               { "stems", stems },
                               { "sumResidual", result.sumResidual >= 0 ? juce::var (db (result.sumResidual)) : juce::var() } }));
            });
        });
        return obj ({ { "type", "exportStarted" } });
    }

    if (type == "exportCancel")
    {
        // While rendering, it stops and "exportDone" says so; before rendering, the engine goes back now.
        engine.cancelExport();
        if (engine.exporting() && exporter.getNumJobs() == 0)
            engine.endExport();
        return {};
    }

    if (type == "quit")
    {
        juce::JUCEApplicationBase::quit();
        return {};
    }

    return error (type, "Unknown request");
}

} // namespace fh
