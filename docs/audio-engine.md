# The audio engine

Four Hands Engine is the native program that makes the sound: it hosts VST3 instruments and effects and opens their windows, plays the built-in sounds, mixes, applies effects, measures what it plays and sends it to the audio output. Code comments cite this document by section (`docs/audio-engine.md, 3`), so the numbering is stable.

Source: [`engine/`](../engine). Licence: AGPLv3 ([engine/LICENSE](../engine/LICENSE)), because it is built on JUCE (section 4).

---

## 1. Scope: a DAW for composing

The goal is to finish a piece without leaving Four Hands: your own instruments (Kontakt, Vital, Serum…), a decent mix and, next, export to audio, composing with your AI. Recording and editing audio are out of scope for now.

| In | Out (for now) |
|---|---|
| Piano roll, arrangement, form, harmony, tempo and key, the AI | Recording audio, editing audio, comping, time-stretch |
| VST3 instruments per track | Video |
| Mixing: a strip per track, insert effects, buses and sends, master, meters | AAX plugins |
| The AI's ears: loudness and spectrum measured per track, bus and master | |
| Next: automation, export to WAV (mix and stems) | |

## 2. Why a separate engine, and not a rewrite

- **What matters most already works in Electron:** the core (song, commands, undo, authorship, proposals, tempo, analysis) with hundreds of tests, the interface and the AI connection.
- **The one thing Electron cannot do is host plugins.** A browser does not load VST3. That piece is solved by a native engine in its own process, without touching the rest.
- **A crash stays in the engine.** If a plugin brings the engine down, the song, the interface and the AI connections stay alive, and the app starts the engine again.
- **The boundary is clear,** so the engine could later be rewritten (for example in Rust) without touching the app.

## 3. How the app and the engine fit together

```
┌──────────────────────── Four Hands (Electron) ────────────────────────┐
│  Song and commands · undo · authorship · proposals · AI (MCP)         │
│  Window: piano roll, arrangement, mixing console (the interface)      │
└───────────────┬──────────────────────────────────────▲────────────────┘
                │ MIDI events ahead of time, transport, │ meters, measurements,
                │ mix and effect chains, plugin loads   │ load, plugin list, errors
┌───────────────▼──────────────────────────────────────┴────────────────┐
│               Four Hands Engine (native program, C++ with JUCE)       │
│  VST3 plugins and their windows · built-in sounds · mixing            │
│  effects · buses · master · analysis · audio output (WASAPI)          │
└────────────────────────────────────────────────────────────────────────┘
```

- **The app starts the engine** when it opens and starts it again if it falls, saying which plugin brought it down. On Windows a crash leaves a dump that the app keeps and logs.
- **Some plugins stay in memory after they leave a track** (`engine/src/KeptPlugins.h`, 26/12/2026). The Captain and Pilot plugins of Mixed In Key have their interface in .NET, on a clock of its own that goes on asking the plugin for the beat after the plugin is destroyed; the engine fell within 13 seconds four of the five times one was replaced (in the log, from 16 to 26/12/2026), and once when changing songs. The engine now stops playing them, closes their window and never destroys them: they go with its process. The cost is their memory until the engine closes, and the app logs how many there are (`kept` in `engine_loaded`). They are known by their maker's name. Self-test: code 114.
- **They talk over a local connection:** one TCP connection on 127.0.0.1 with JSON messages framed the JUCE way (a 4-byte magic number, a 4-byte size, then the message). The first message must be `hello` with the token the app passed on the command line. Orders and state travel over it, never audio.
- **Plugin windows** (Kontakt's interface, for example) are opened by the engine as the system's own windows.
- **Each plugin's state** (preset, loaded library) is returned by the engine and saved inside the `.fourhands` file, so the song opens with the same sound.
- **Timing:** the window's player sends the notes ahead of time, as it does for MIDI output, and the engine plays them at the exact sample on its own clock. Notes, transport, mixing and panic are handled on the connection's thread, never waiting for a plugin window.
- **The built-in sounds also play in the engine** (SoundFont banks read by TinySoundFont, with voices modelled on SpessaSynth and the GS reverb and chorus), so everything leaves through the same output. Without the engine, the window's own synthesizer plays them ([architecture.md](architecture.md), 7.1).
- **Measuring:** the engine measures every track, bus and the master on a separate thread (LUFS following BS.1770, true peak, range, seven bands and stereo width, second by second with their position in the song). The app reads that with the score for the AI (`analyze_mix`, [mcp.md](mcp.md), 4).

### 3.1 The strip over a plugin's window

Approved by Fran on 30/12/2026. The app cannot draw in a plugin's window, so the engine does (`engine/src/PluginWindow.h`): a 38 px strip over the plugin's own interface that says which control the user has just moved and its value, with a button that automates it and another that lists every parameter.

- **Which control:** the one whose gesture the plugin announces to its host (VST3 `beginEdit`). For the plugins that announce none, a single parameter that changes by itself while the mouse button is down; several at once are a preset, not a hand. Automation and the AI set values without telling the host (`setValue`), so they are never taken for the user. Plugins may call from the audio thread: nothing there waits or allocates.
- **`strips { texts: { hint, moved, automate, lane, all }, automated: [{ who, indexes }] }`** (reply `stripsSet`): what the strips say, in the app's language, and which parameters have a lane already (the button then shows it). `who` is an effect's id (`x7`) or `#3`, the instrument of strip 3. Until it comes, windows have no strip, so an older app sees them as before.
- **Event `strip { action, who, index, name }`:** `touched`, `automate`, `lane` or `all`. Before `lane` and `all` the engine lets the app come to the front, which on Windows only the program in use can allow. The lane is the app's: the engine only says what was pressed.
- **Size:** whatever the plugin ends up with, plus the strip. Some plugins refuse a size and take another, so the window always follows the plugin.
- **Self-test:** code 119. On Linux, also by hand with the test synth's real VST3 window. **Not tried yet on Windows** (30/12/2026).

## 4. Why JUCE

| Option | For | Against |
|---|---|---|
| **JUCE (C++)**, chosen | The most used framework for hosting plugins: VST3 on Windows and macOS (and AU on macOS), plugin windows, plugin scanning, audio drivers and mixing pieces. Plenty of documentation and examples | C++: the compiler catches fewer mistakes. Compensated with a small engine, tests, and the engine in its own process |
| **Rust** | Memory safety; the VST3 SDK is MIT since version 3.8 | Plugin hosting libraries were not mature: no VST3 windows yet |
| **Tracktion Engine (on JUCE)** | A whole DAW engine | It brings its own song model, when ours already exists and is what makes Four Hands different |

**Licensing.** JUCE is dual-licensed under the AGPLv3 and a commercial licence. The engine's source in this repository is published under the **AGPLv3**, so anyone can build it with JUCE under the AGPLv3. The rest of Four Hands (the core, the app, the bridge, the MCP tools and the skills) is MIT, and talks to the engine only over its local connection. VST3 hosting uses the VST3 SDK that JUCE includes (MIT). ASIO is off (`JUCE_ASIO=0`); the engine uses WASAPI on Windows.

## 5. Stages

| Stage | What | State |
|---|---|---|
| **S2. Engine test** | A minimal JUCE program: finds the installed VST3 plugins, loads Kontakt, opens its window and plays notes sent by Four Hands | Done |
| **F2.1 Instruments** | Each track chooses a built-in sound or a plugin. Plugin list (the scan keeps a "dead man's pedal" file, so a plugin that crashes the scan is skipped the next time), "Open the instrument's window", state saved in `.fourhands`. Notes, pedal, expression, modulation and tempo. Built-in sounds in the engine too | Done |
| **F2.2 Mixing** | Mixing console: a strip per track (volume, pan, mute, solo, meter), insert effects (VST3 and Four Hands' own EQ, compressor, limiter, reverb and delay), latency compensation, buses and sends, master. The AI's tools for all of it | Done |
| **F2.3 The AI's ears** | Measurement per track, bus and master; `analyze_mix` reads it with the score; a mixing skill | Done |
| **Load** | Measuring where the audio time goes, spreading tracks across cores, never letting audio wait for the app | In progress |
| **F2.4 Export** | The mix to WAV and MP3, offline, from the window and from the AI (section 10) | In progress |
| Later in F2.4 | Stems, normalising to a target, freezing tracks; automating plugin and mix parameters | Next |
| Later | macOS (VST3 and AU), audio tracks | — |

## 6. What the AI gains

### 6.1 Plugin parameters

VST3 plugins publish a list of parameters, the same list any DAW automates, each with its name ("Filter 1 Cutoff"), its value and its readable text ("1.2 kHz", "−6 dB"). The engine reads it and the AI gets it through `list_effect_parameters` and changes it with `set_effect`. Every change is an undo step signed by the AI, like the notes.

| Kind of plugin | What it publishes | What the AI can do |
|---|---|---|
| **Synths** (Vital, Serum) | Hundreds of named parameters | Sound design in conversation: "darker", "breathing slower" |
| **Effects** (EQs, compressors, reverbs, limiters) | Nearly everything in their window | Mixing and mastering |
| **Kontakt** | Generic automation slots each instrument may connect | Little through parameters. In orchestral libraries the MIDI rules: dynamics on CC1, expression on CC11, keyswitches for articulations; the library card records which ones a library uses |

**A value from its text** (`engine/src/ParamText.h`, 24/12/2026). The AI writes a value as the plugin shows it, and the plugin is asked what it is (`getValueForText`), but its answer is not taken on trust: ShaperBox 3 says it understood any text and answers 0, so everything written in it ended at zero, and for a plugin that does not read text JUCE takes "-12 dB" as the value −12. The way back does work, so the engine shows the answer as text and, if it does not read as asked, looks along the parameter's range for the value that does (by name, or by number in its unit: "2 kHz" is found where it shows "2000 Hz", "50 %" where it shows "0.50"). A plugin that reads back its own texts keeps its own answer. A text it has nothing like is refused and nothing changes: `setParam` answers `ok: false` and `range`, what it can be. The same goes for `paramValue` (automation). Self-test: codes 110–112 (`ParamText.cpp`) and 113, a real VST3 (the test synth's «Deaf» parameters).

**What it cannot touch:** what a plugin keeps inside without publishing it as a parameter (which samples it loads, most modulation routings). That goes in an opaque block the engine saves and restores with the song, but does not read. The engine makes a plugin effect anew in any chain that did not have it, so the app (`main/insert-chains.ts`, 28/12/2026) asks an effect what it holds before it leaves its chain and gives it back where it arrives: dragged to another channel, brought back by undo, or in another song with the same ids.

**What it cannot do:** hear. That is what the measurements are for.

### 6.2 Mixing four-handed

The AI does not mix with a button that applies a preset. It works the way it composes: it measures, proposes with the data in front of it ("the strings mask the melody between 1 and 3 kHz in bars 17–24; lower them 2 dB?"), changes one thing at a time, lets the user compare with and without, and discusses what the user does not agree with. Because it composed the piece with the user and reads the song's concept, it can also fix the mix from the score: move a part an octave, thin a chord, change who carries the melody.

It works without paid plugins, with Four Hands' own EQ, compressor, limiter, reverb and delay; well-known plugins are the next level.

## 7. What does not change

- The song still lives in the app, and every change is still a command with its undo, its author and its history.
- The interface follows [design.md](design.md).
- MIDI output to another DAW stays: anyone who prefers their DAW can keep using it.
- The `.fourhands` format grows with optional fields: older songs open the same.

## 8. Risks

| Risk | How it shows | Response |
|---|---|---|
| Real-time audio | Dropouts, clicks, latency | The engine does nothing but audio on its audio thread; load is measured per track and stage (`engine_cost` in the log; `--bench`) |
| Plugins that crash or load slowly | The engine falls or freezes | Separate process, automatic restart, a scan that skips the plugin that crashed it, crash dumps on Windows |
| C++ written mostly by an AI | Memory errors that are hard to find | A small engine, automated tests, memory-checking tools |
| Windows only so far | Untested on macOS | Windows first; macOS with testers |

## 9. Building

See [BUILDING.md](../BUILDING.md). In short: CMake 3.22+, a C++20 compiler (Visual Studio Build Tools on Windows) and JUCE 8, fetched by CMake or taken from a local copy (`-DFH_JUCE_DIR=…`). `-DFH_TEST_PLUGIN=ON` also builds a tiny sine-wave VST3 instrument for testing hosting without third-party plugins.

## 10. Export to WAV and MP3

Approved by Fran on 24/11/2026. *File › Export audio…* (Ctrl+E) or the AI's `export_audio` tool write the mix of the whole song, or of its loop, to WAV, MP3 or both.

- **Offline, in the engine.** The window builds the song's events exactly as playback does (`audio/export-plan.ts`, with `schedule.ts` and the router's translations), timed from the start of the range. The engine leaves the audio device, prepares every plugin again at the export's rate in non-realtime mode (a sampler loads each sample whole), renders block by block to `<file>.part` and renames it at the end, then goes back to the device. Nothing else reaches the engine while it exports.
- **What sounds is what you hear:** mute and solo are respected; tracks sent by MIDI to another program are left out; a pending proposal is not in the song. The tail runs until the sound stays under −90 dBFS for half a second, 10 seconds at most.
- **WAV** at 48 kHz / 24 bit (the default) or 44.1 kHz / 16 bit with TPDF dither, with the title and artist (*Settings › Folders › Your name*) in its INFO chunk.
- **MP3** at 320 kbps, made from the engine's WAV on a thread of its own (`main/export/mp3-worker.ts`) with LAME. LAME is LGPL-3.0: it is loaded from its own unmodified file (`dist/lame/lamejs.mjs`, outside `app.asar` in the installer) so it can be replaced, and is never bundled into the app (THIRD_PARTY_NOTICES.md). The title and artist go in an ID3v2.3 tag.
- **Where:** `Documents/Four Hands/Exportaciones/<title>.wav` by default, or a folder the user picks; never over an earlier export (`<title> (2)`). A cancelled or failed export leaves no files.
- **When done:** the files, the integrated loudness (LUFS) and the true peak (dBTP) of the whole export, and *Show in folder*. Nothing is normalised.
- **Link messages:** `exportBegin {rate}` → `exportReady`; then the song as `midi` and `transport` messages; `export {path, seconds, tail, bits, title, artist}` → `exportStarted`, with events `exportProgress {seconds}` and `exportDone {path, seconds, cancelled, error, lufs, truePeak}`; `exportCancel`. The engine's `hello` says `export: true`.
- **Tests:** the engine's `--selftest` (both formats, a long song, cancelling), the app's unit tests (`export-plan.test.ts`, `main/export/export.test.ts`) and the real app with the engine (`npm run exportar`).

### 10.1 Stems

Approved by Fran on 04/12/2026 (second part of F2.4). Stems are written **in the same pass as the mix**, so they cost little more than the mix, even with heavy plugins.

- **What a stem is:** a track after its fader and pan (before its bus, without its sends), or a bus after its fader. One more stem, *built-in sounds*, holds what the built-in SoundFont instruments add to the master on their own (their reverb and chorus), which belongs to no track.
- **Lined up with the mix:** every stem is delayed by what it still lacks to reach the master's input (`Routing::masterInDelay` for tracks and the built-in sounds, `Routing::busToMaster` for each bus), so all files start at the same sample and last as long as the mix, tail included.
- **They add up:** when the stems are exactly what reaches the master (the buses that go to it, the tracks that go straight to it and the built-in sounds), their sum is what enters the master's chain. The engine checks it block by block and reports the largest difference (`sumResidual`). The master's chain and fader are never in the stems.
- **Silent stems** (never above −90 dBFS) leave no file and are reported as such.
- **Link:** `export` takes `stems: [{ path, kind: "track" | "bus" | "builtIn", index }]`, and `path` may be empty for stems alone; `exportDone` adds `stems: [{ path, peak, lufs, silent }]` (dB; the loudness of tracks and buses, from the AI's ear) and `sumResidual` (dB). The engine's `hello` says `stems: true`. Stems need Four Hands' routing.
- **Tests (stems):** `--selftest` (stems that reach the master against the mix read back from the files, through a bus with 240 samples of latency and a send to a reverb; track stems; stems alone; a cancelled export) and `--render` with `FH_RENDER_STEMS=<folder>` (the built-in sounds' stem, with and without a reverb bus).

### 10.2 Measuring without playing

Approved by Fran on 04/12/2026 (ESTUDIO_MEZCLA_MASTER.md, 4), built on 08/12/2026. The AI checks a change of its own without asking the user to play.

- **The export's render with no file:** `export` with `measure: true` renders the song, or some bars, offline with every plugin, through the AI's ear only. It measures exactly what an export would (same loudness to a tenth of a LU).
- **Preparation:** for some bars, the window starts the render two bars earlier and passes `from` (seconds). The engine waits for the ear to measure what came before, resets it and goes on once the reset is applied, so the preparation sounds (reverbs, delays and compressors start as they would) and is not measured. Some bars render without a tail; the whole song, with it.
- **The answer:** `measureDone { seconds, cancelled, error, analysis }`, where `analysis` is the `analysis` reply. It travels with the event because going back to the device prepares the ear again, which forgets it. The app keeps it as the current measurement, marked as a render, as it keeps a playback's.
- **The ear's reset comes first:** every render waits until the ear has applied the reset `beginExport` asks for (it runs on the ear's thread). Before 09/12/2026 it did not, and the first blocks could be thrown away with the old ones: on Fran's Windows an export measured 0.1 LU louder than the same render, and the selftest's renders lost their start (−21.8 LUFS against ffmpeg's −21.0). The reference's measurement does the same.
- **Never while the user plays or records:** the window refuses to build the plan. The bridge gives `analyze_mix` with `render` 20 minutes, as `export_audio`.
- **Tests:** `--selftest` (a measurement equals an export's loudness and writes nothing; a loud note in the preparation leaves a quiet note's measurement alone) and `npm run exportar` (Claude measures the demo through a real MCP client, as loud as its export, some bars, and not while playing).

### 10.3 The reference track

Approved by Fran on 04/12/2026 (ESTUDIO_MEZCLA_MASTER.md, 5), sketch approved on 09/12/2026, built the same day. A finished song the user wants to sound like: measured once, heard in A/B instead of the mix.

- **Reading:** `Reference.cpp` reads WAV, AIFF, FLAC, Ogg and MP3 with JUCE's readers (MP3 with `JUCE_USE_MP3AUDIOFORMAT`, decoding only), up to 10 minutes, to stereo. A mono file plays in both sides.
- **Measuring:** `referenceMeasure { id, path }` reads and measures on the loader pool with an Analyzer of its own (the mix's is never touched) and answers `referenceMeasured { id, measure | error }`, where `measure` is the `analysis` reply's master part (loudness, range, true peak, short-term curve, bands, width). `--measure-reference <file>` prints it, for tests.
- **Loading for A/B:** `referenceLoad { path }` (empty clears it) reads it on the pool, resamples it to the device's rate with a windowed sinc, and swaps it in on the audio thread; `referenceLoaded`. The device restarting resamples it again.
- **A/B:** `referenceListen { on, gain }`. On, the reference replaces the Master's output after the meters and the ear, at `gain` (linear, from the app: the mix's loudness minus the reference's, at most +24 dB, so both sound equally loud; 1 when "Match loudness" is off). The reference has its own position, which moves only while the song plays: stopping and playing again picks up where it was, not at the song's bar. Off, the mix comes back at once.
- **The app:** the library (`references.json` in the data folder: name, path, measure, default for new songs) is the app's, not the song's; the song keeps only `references { list, active }` (docs/architecture.md, the model). The comparison (`compare_reference`, docs/mcp.md) is computed in the app from the two measures: loudness, range, true peak, the loudest 30 seconds and the tonal balance at equal loudness.
- **Tests:** `--selftest` (an export measured as a reference gives its own loudness; A/B plays the reference and only it, at the gain asked) and `npm run exportar` (the demo's export added as a reference measures as loud as its export, becomes the song's, Shift+R switches and Claude compares).

### 10.4 Automation

Approved by Fran on 09/12/2026 (ESTUDIO_AUTOMATIZACION.md). Part AU1, the engine: lanes that move a parameter over time. The song keeps the lanes (part AU2); the engine only follows the points Four Hands sends.

- **Message:** `automation { lanes: [{ target, db, reset, clear, points: [{ delay, value }] }], clearAll }`, no reply, handled off the message thread like `midi`. `target` is `{ kind: "gain" | "pan" | "send", strip, to }` for a track's strip, `{ kind: "busGain" | "busPan" | "busSend", bus, to }` for a bus, `{ kind: "master" }`, or `{ kind: "param", id, name | index }` for an insert (`name` for Four Hands' own effects, `index` for a plugin) and `{ kind: "param", slot, index }` for an instrument plugin. `to` is the bus a send goes to.
- **Points:** sent ahead with the notes' look-ahead (and all at once for an export or a measure), in seconds from now. Between two points the value goes in a straight line; with `db`, the line is in dB (a fade sounds even) and -100 dB or less is silence. A point at the same sample as a queued one replaces it. `reset` drops the points still to come first (the song was edited or the cursor jumped) and the line starts from where the lane is now, so a jump glides and never clicks. `clear` removes the lane: the parameter goes back to its static value (for an own effect, the app sends its value again).
- **Steps:** gains, pans and send levels follow the line in 32-sample steps of the song, linear inside each step; an own effect with a lane is processed in 32-sample pieces with its parameters set at each; a plugin parameter is set once per block (JUCE's `setValue`, not `setValueNotifyingHost`), only when it changed. The steps fall on the song's samples, not the blocks', so the result does not depend on the block size (the self test compares blocks of 512 and 128: 3e-9).
- **Stop and export:** `panic` and `beginExport` freeze every lane at its value and drop its points; the app sends them again when it plays. A lane overrides the static value until it is cleared, so a stopped song keeps the automated value where it stopped. The built-in instruments' own reverb send follows the strip's fader lane at its value mid-block.
- **Plugin values from text:** `paramValue { id | slot, index, text }` answers the normalised value a plugin parameter takes for a text ("-6 dB"), without setting it, so the app can store points in the plugin's own terms.
- **Tests:** `--selftest`: a fade from -24 to 0 dB lands on -18, -12 and -2.4 dB at a quarter, half and nine tenths; it holds after a stop; blocks of 128 and 512 give the same samples; a jump starts from where the lane is; pan, master and an instrument's parameter follow their lanes; the limiter's ceiling automated down never lets a sample past it; a send closed by its lane leaves no reverb; and the same fade exported and played gives the same curve.

### 10.5 Mastering effects

Approved by Fran on 09/12/2026 (ESTUDIO_EFECTOS_MASTER.md): Four Hands' own mastering effects, so a song can be finished without paid plugins. In order: MA1 the limiter's true-peak ceiling, MA2 a multiband compressor, MA3 stereo width, MA4 saturation, MA5 the AI's skill.

- **MA1, the limiter's ceiling is a true peak.** It detects the samples between samples at 4x, with the same filter the master's meter uses (`TruePeak.h`), so what the limiter holds is what the meter reads. Each sample's need (ceiling over its true peak, both channels, counting the segments on both sides of it) is known six samples late; the lowest need over the next 5 ms is held, rises by the release, and is averaged over 5 ms. Every gain that reaches a peak then comes from windows that all contain it, so the true peak never passes the ceiling and no clip is needed (a clip would make new peaks between samples). Latency: 5 ms plus five samples (245 at 48 kHz), compensated on the other tracks like any insert. The song stores the same parameters; the ceiling reads "dBTP".
- **MA2, the multiband compressor.** Three bands, or four with `band4`, from Linkwitz-Riley crossovers of fourth order; the lower bands go through the all-passes of the crossovers above them, so at rest the bands add back to an all-pass of the input (flat within 0.0002 dB in the self test). Each band: a feed-forward compressor with a stereo-linked peak detector and a 6 dB soft knee, its gain, solo and bypass; an output gain. Its reduction per band answers `reductions` with keys `x7/1` to `x7/4` (the window's meters), and `bandStats { ids }` gives each band's mean and most reduction while there was sound since the last ask (analyze_mix).
- **MA3, stereo width.** The same crossovers into three bands; per band mid and side, the side times the width (0 % is mono exactly, 200 % twice the side). `monoBelow` splits once more at `monoFreq` and keeps only the mid under it.
- **MA4, saturation.** Tape (`tanh`) or tube (an asymmetric curve, with the DC it makes taken out by a 10 Hz high-pass), oversampled 4x with JUCE's half-band FIR filters (2x let a seventh harmonic fold back at −41 dB); a tilt around 800 Hz after it (`tone`, ±6 dB); `mix` against the dry sound delayed by the oversampling's latency (61 samples at 48 kHz, compensated); `autoGain` keeps the level of what came in (RMS over 300 ms).
- **Tests:** `--selftest`: a sine at a quarter of the rate, 45 degrees off (samples at 0.85, true peak 1.2), comes out at the ceiling's true peak (−1 dBTP: 0.8913); the limiter of the effects test keeps sample and true peak under −12 dB; compensation lines up with the new latency. The multiband at rest is flat with three and four bands; a 60 Hz at −6 dB under a −30 dB threshold at 4:1 is reduced about 16.5 dB while a 5 kHz above is untouched; its statistics read the same and start again; solo on the mids leaves the 60 Hz out. Width at 0 % leaves L and R equal; mono below 120 Hz takes the side out of 50 Hz and leaves 2 kHz. Saturation keeps the level with auto gain, makes harmonics (tube, a second one), folds nothing back from 15 kHz (3 kHz and 9 kHz under −77 dB) and leaves no DC.

### 10.6 Dynamic tools

Approved by Fran on 10/12/2026 (ESTUDIO_DINAMICAS.md), after reading what FabFilter's manuals teach (Pro-Q 4, Pro-C 3, Pro-MB, Pro-G): their behaviour, never their look or code.

- **DI1, the dynamic EQ.** Each of the EQ's four gain bands can be dynamic (`lowDyn`, `lowMidDyn`…). Its detector listens to its own frequency in what comes in (a band-pass at the bell's frequency and Q, a low- or high-pass at a shelf's), or, with `Free`, between its own cuts. Level: 5 ms of power, read as a sine's peak. «Auto» (the default): the threshold is the band's usual level (three seconds, only while it sounds; the first 20 ms of sound set it at once) plus 3 dB, and attack and release follow the frequency (slower for the lows); by hand, its own threshold, attack and release. Over the threshold it moves 2:1 with a 6 dB knee, up to its range (negative cuts, positive lifts), in steps of 32 samples, on the same biquad (kept active at 0 dB so it never clicks). `reductions` with `x4/lowMid` gives a band's gain now; `bandStats` its mean and furthest while it sounded.
- **DI2, the compressor.** Detector peak or RMS (10 ms); `range` caps the reduction (48 dB: none); `hold` keeps what it reached before it lets go; `mix` blends it with the dry sound (parallel compression). The defaults sound as before. `bandStats` gives its mean and most reduction.
- **DI3, listening to another track's notes.** An insert's `keyStrip` names a strip whose notes its detector listens to. Each block, before the due events play, the engine reads ahead the pending notes of those strips (10 ms early: the score is known, so the effect moves a little before the note), keeps the velocity of the loudest note held, and gives the effect that level per sample (`setKey`) instead of its own input. The compressor reduces from it (with its range); the EQ's dynamic bands move from it (with «Auto», any note acts; louder ones more). It does not change the order the strips are processed in. The key follows the expression too (the consejo, 10/12/2026): with `keyFlags` (1 velocity, 2 expression CC11, 4 modulation CC1; the app sets them from the source track's library card, velocity and expression by default), the level is the loudest held velocity times CC11 and, where the card says so, CC1, so a crescendo written on one long note moves the key. Listening to another track's sound (DI3b) waits for a real case the notes do not cover.
- **Tests:** `--selftest`: a dynamic band at −6 dB leaves 400 Hz alone under its threshold and cuts it 6 dB over it, leaving 5 kHz alone; +4 dB lifts it; «Auto» leaves a steady tone alone and cuts a jump of 12 dB; the compressor's mix at 0 % is the input exactly, 50 % halfway, its range stops at 3 dB, RMS compresses, hold keeps the reduction 100 ms after a burst; a compressor on strip 0 listening to strip 5's notes lowers it 6 dB only while strip 5 plays, already 4 ms before the note; with CC11 rising from 40 to 127 on one long note it steps aside about 5 dB further, and with velocity alone it does not move.

## 11. The sequencer: the song on the engine's clock

Decided by Fran on 12/12/2026 (ESTUDIO_MOTOR_TIEMPO_REAL.md, P1). Until then the window was the sequencer: every 25 ms it worked out the next 200 ms on its own clock (the window's `AudioContext`) and sent each event as "in X seconds", through the main process, to an engine that placed it at "my position now + X". Whatever the trip took was added to the note; the position moved in steps of a block, so each batch landed 0 to 10 ms off; a window busy for more than 200 ms made notes late; and neither side could see it (the engine works the time out on arrival, so nothing it places is ever "late"). Exporting never had the problem: it gets the whole song with every note at its sample.

- **The plan.** `play` and `planUpdate` carry the song in its own seconds (from tick 0): `events` [{ t, slot, data, ch }] in time order (a note-off before a note-on at the same time), `wrap` (sent at every start of the loop: the curves as they stand there), `transport` [{ t, ppq, bpm, num, den, bar, playing }], `lanes` [{ target, db, points: [{ t, value }] }], `end`, and `loop` { start, end }. `play` adds `from` (the song second to start at), `startDelay` (seconds after the engine's now), `id` (comes back with every playhead) and `start` (events placed once, at `anchor + (t − from)`: the curves as they stand at `from`, and a count-in's clicks before it, which `startDelay` includes). `playStop` stops it and does what `panic` does; so does losing the link with Four Hands. The hello reply says `sequencer: true`.
- **Placing.** `Sequencer` (its own thread, the highest priority below the audio callback) keeps everything placed `lookahead` (0.2 s) ahead of the engine's position: each note with `Engine::scheduleAt`, each transport point with `scheduleTransportAt`, each lane's points with `automateAt` (plus the next point after the horizon, so the line between them is already there). The sample of an event is `anchor + round((t − anchorT) × rate)`: no trip, no block step, no second clock.
- **The loop.** At the loop's end (at that very sample) it places the events at the end too (the notes the loop cuts stop first; a note that starts right at the end belongs after the loop and is never played there), then starts again from the loop's start: the `wrap` events, the lanes with their value there (a point one sample before, at their value at the end, and one at the start), the transport's next point. A loop drawn behind where the song is does not catch it (as before).
- **Edits while playing.** `planUpdate` swaps the plan; what is already placed stays (at most `lookahead` ahead), the rest comes from the new one. A note placed on whose off the new plan does not bring (deleted or moved) gets an off where the new plan starts, so nothing hangs. Lanes the song no longer has are cleared; the others start again where the placing is.
- **Where the song is.** About 30 times a second, from its own thread (not the message thread, which a plugin window can keep busy for seconds), it sends `{ type: "playhead", id, t, ended, quiet, wall, epoch }`: the song second at the engine's position, whether a song without a loop is past its end, how many seconds the output has been silent (under −70 dBFS: past the end, the window stops once it has been 0.5 s, so reverbs and delays ring out, and never more than 15 s past the end; 14/12/2026), and when (the system clock). The main process passes it on to the window untouched (it is not a reply: `host.ts` never takes it for one).
- **The window's side** (`audio/playback-plan.ts`, `audio/player.ts`, `audio/router.ts`). The plan is built from the same pieces as playback always was and as export is (`noteEvents`, `curveStateEvents`, `clickEvents`, the automation lanes), with only what sounds in the engine: a plugin's strip, or the built-in sounds while the engine has them; another program by MIDI and the window's synth stay with the window's player, which keeps its 25 ms batches for them, while the router leaves the engine's part out of them (notes, transport, automation). Timing: the engine starts `shift` = the window's output delay − the engine's latency after the window, so both are heard together (if that leaves the engine under 40 ms to get the song, both start later). The cursor is the engine's `t` moved on by the system clock since `epoch` (at most 0.25 s past it), less the engine's latency: what is heard now; back at the loop's start in the engine while still heard before its end, it stays before the end. Edits: every 25 ms the player compares what the plan was built from (the song's parts by identity, never its context, the loop, the metronome, where each track sounds, the automation's targets, how far it reaches) and sends a new plan when it changed, at most every 60 ms and never more often than three times what the last one took to build (24,000 notes: 30 to 80 ms in the window, about 2.4 MB, about 50 ms for the engine to read). An engine that becomes ready while playing joins where the window's batches end. The transport and the metronome reach 2 × 32 bars past the song or the cursor, and further as the cursor gets there (recording past the end). The log gets `engine_plan` (events, ms, edits sent) and, in `engine_cost`, `sequencer` (batches, least margin, placed late).
- **Late, for real.** `stats` has `sequencer: { batches, aheadMinMs, placedLate }`; and the engine's `late` now means what it says: an event whose sample had already played.
- **Live input** (the computer keyboard, a MIDI keyboard, hearing a sound) still goes as `midi` with delay 0.
- **Tests:** `--selftest` runs `sequencerSelfTest()` (codes 80–86; alone, `--sequencer-test`) with a probe instrument that writes down the engine sample of every message: notes at their exact samples with the song starting mid-block (blocks of 480); a loop of 0.5 s restarting at its exact samples five times, the note it cuts ending before the next pass at the same sample; an edit while playing (a note deleted, one moved, one added) with as many offs as ons and the deleted one ending within the lookahead; an event placed in the past counted late; a pan lane following the song's seconds and the loop; the playhead and the end of a song without a loop; a note right at the loop's end never played; the start's count-in and curves at their samples, before the song's first note. The window's side: `playback-plan.test.ts`, and the P1 parts of `player.test.ts` and `router.test.ts` (the cursor from the playhead, the loop, edits sent and throttled, the count-in, stop, an engine joining late, the router leaving the engine's part out and not panicking it twice).

## 12. The tracks on several cores (P3, 14/12/2026)

Until P3, every track, its instrument and its effects ran one after the other in the device's thread: one core. On 14/12/2026 a song with heavy mastering plugins (The God Particle, two Ozone 11, pureLimit, smartLimit) used 96 % of each 10 ms block there, and cut out 7,800 times in five minutes, on a machine where Studio One plays it with room to spare (`ESTUDIO_MOTOR_TIEMPO_REAL.md`, C2). Studio One, Reaper, Ardour and Tracktion share the tracks between the cores; so does the engine now.

- **The workers** (`AudioWorkers.h`). As many threads as physical cores minus two, at most 15, plus the device's own thread, which works too: all the physical cores but one for the audio (Fran, 12/12/2026). `FH_AUDIO_THREADS` sets the number of helpers (0: everything in the device's thread, as before). Realtime priority just below the device's thread and, on Windows, MMCSS «Pro Audio», as the device's thread has. A batch of jobs is shared by taking the next one until none is left (an atomic counter); the caller waits for the last. No locks, no memory taken: after a batch the workers spin for 0.3 ms (the next batch comes within the same block) and then sleep on their event until the next block. A worker late from the last batch can never take a job twice (the counter rests far past any batch between batches).
- **Per block,** inside the engine's lock as before: (1) every instrument at once (`instrumentJob`), the heaviest of the last block first, since a block lasts as long as its slowest core; (2) the built-in sounds, in the device's thread (they write into every strip); (3) every strip's effect chain and latency delay at once (`chainJob`); (4) the buses by levels: a bus is one level past every bus that feeds it, the chains of a level run at once (`busChainJob`), then that level's faders, sends and outputs in order; (5) the master's chain and the analysis, in the device's thread. A plugin is only ever run by one thread at a time, and the jobs write only their own strip or bus, through channel pointers taken once per block (never the buffers' own state); each thread has its own scratch buffer and empty MIDI buffer.
- **What it costs.** Two or three short waits per block. The master's chain cannot be shared (it is one chain): with heavy mastering, that part stays in one core; P2 (processing ahead) is what absorbs its worst blocks.
- **The log.** The hello says `audioThreads`, and `engine_ready` writes it. A track's cost in `engine_cost` is its own CPU time, so with several cores the tracks can add up to more than the block: that sum is `workSum`. How long the blocks really took is `load` (average and worst); only that one says how close the sound is to cutting. Before 28/12/2026 the log had only the sum, under the name `avgLoad`.
- **Tests:** `--selftest` runs `parallelSelfTest()` (codes 90–92; alone, `--parallel-test`): twelve tracks with effects, four buses on two levels and the master's effects sound the same to the bit on one thread and on four (90); the instruments ran on more than one thread (91); eight heavy tracks take less time on all the cores than on one (92; on the two-core test machine, 1.9 times faster). `--parallel-bench [tracks] [µs a block each]` prints how long a block takes on 1, 2, 4, 8 and 16 threads. The whole self-test also passes with `FH_AUDIO_THREADS=3`.

## 13. Protection against dropouts: the song worked ahead (P2, 14/12/2026)

With P3 the tracks share the cores, but a block still has to be ready within its own time: when a heavy plugin takes 15 ms for one 10 ms block, the sound cuts, however idle the other blocks are. The protection works the song a little ahead of the device and keeps it in a buffer, so one slow block is absorbed by the margin instead of being heard (`ESTUDIO_MOTOR_TIEMPO_REAL.md`, P2).

- **How.** With the protection on, the device's thread no longer runs the song: it copies the next block from a ring of finished audio (`readAhead`) and wakes the protection's thread (`Ahead`, realtime priority 10 and MMCSS «Pro Audio» on Windows), which runs `process()` exactly as the device's thread did (P3's workers included) until the ring holds the protection plus one block (`renderAhead`). Every block the song plays is the same to the bit as without protection, only later.
- **What it costs.** Latency: everything that changes while the song plays (a fader, a mute, a plugin's knob, a note played on the keyboard) is heard that much later. Its latency is the device's plus the protection plus half a block, plus the plugins' since P4 (`latencySeconds()`, section 14), so the app's playhead, the metronome and recording stay aligned. The sequencer plans that much further ahead (its horizon is 0.2 s plus the protection).
- **Levels** (the app's setting, Ajustes › Sonido): off, 25, 60 (the default) and 120 ms. The engine takes any value up to half its ring (`kRing`, 32,768 samples); 0 is off and the device's thread works as before.
- **Switching** happens between blocks, under the ring's lock: the ring is emptied, a new epoch starts (a block the protection's thread was working on for the old epoch is thrown away) and it starts with that much silence. A new device or an export resets it the same way, and first waits until the protection's thread is out of its block (`aheadBusy`): the plugins are only prepared again with nobody running them.
- **Counting.** A block that took longer than its time is `absorbed` when nobody heard it, and an `overrun` only when the device found the ring short (the missing part is silence). `minAheadMs` is how close the ring came to empty. Both go in the stats.
- **Link.** `setProtection {ms}` answers `protectionSet {latency}`; the hello says `protection: true` and the machine's physical `cores`.
- **Tests:** `--selftest` runs `protectionSelfTest()` (codes 93–95; also after `--parallel-test`): with 60 ms the song comes out the same to the bit after 60 ms of silence (93); a 35 ms block cuts the sound without protection and is absorbed with 60 ms (94); an export with the protection on comes out right and the song plays again after it, and turned off the latency is the device's again (95).

## 14. Latencies kept up to date (P4, 15/12/2026)

Plugin delay compensation lines every track up with the slowest one (F2.2, part C). Before P4 an effect's latency was read only when it was put in the chain, an instrument's was never counted, and Four Hands did not know how late the plugins made the sound (`ESTUDIO_MOTOR_TIEMPO_REAL.md`, C4).

- **Each strip's own latency** is its instrument's plus its effects' (`stripLatency`); every strip waits for the slowest (`maxLatency`), and the buses line up after it as before (`rebuildRouting`).
- **Read again** (`checkLatencies()`, message thread): four times a second, and at once after loading or removing an instrument, restoring a plugin's state (a preset can bring another latency), changing a chain and preparing for or leaving an export (at another rate a plugin may say another latency). Plugins change their latency whenever they like (oversampling, look-ahead, a mastering suite's modules); a sum that moved re-sizes the delay lines and lines everything up again.
- **The whole of it reaches Four Hands.** `pluginLatency()` is the slowest strip, the buses' delay to the master and the master's chain; `latencySeconds()` counts it, so the cursor, the metronome and what is recorded match what is heard. When it changes the engine sends the event `latencyChanged {latency, plugins, slowest}` (the strip that sets it); the hello carries `pluginLatency`. The app logs `engine_latency` (`pluginsMs`, `slowest`).
- **Not yet:** an export still starts as late as the plugins make it (the whole song, aligned, a few ms later in the file).
- **Where the sound is, everywhere** (28/12/2026). What reaches a bus or the master left the instruments that much earlier, so each place has its own song time: every plugin effect has its own play head (`Insert::place`, the engine's less the latency of what is before it), and every automation line (volume, pan, sends, parameters of own effects and of plugins) is read at the sample of the sound that is there. Before, all of them got the instruments' time: a synced delay, a ShaperBox or a volume ramp in a bus came early by the whole compensation, 222 ms in songs with a slow plugin. Instruments keep the notes' time. `pruneLanes` keeps the points as long as the last fader needs them (`lineReach`). **Test:** `songPlaceSelfTest()` (codes 117 and 118; alone, `--song-place-test`): a click on beat 4 through a track, a bus and the master, with 222 ms of plugins, must find every probe on beat 4 and every line half way up.
- **Tests:** `--selftest` runs `latencySelfTest()` (codes 96–98; also after `--parallel-test`): an instrument 100 samples late delays the other track by 100 and Four Hands is told (96); it changes to 300 while playing and is noticed, the other track follows and nothing is told twice (97); removed, nothing waits (98).

## 15. Choosing the output (P5, 15/12/2026)

Until P5 the engine always played through the system's default output in Windows' shared mode (WASAPI, about 10 ms a block, fixed by Windows), and followed it when Windows switched (`ESTUDIO_MOTOR_TIEMPO_REAL.md`, C5).

- **`setOutput (OutputChoice)`** (message thread): a JUCE device type (on Windows "Windows Audio", "Windows Audio (Low Latency Mode)" and "Windows Audio (Exclusive Mode)"), an output by name (empty: the system's default, followed when it changes, as before), a rate and a block size (0: the device's). The callback and the plugins let go first and are prepared again at the new rate and block. If the output does not open, the engine goes back to the first type's default output, so there is always sound, and says why.
- **`describeOutputs()`**: every type with its outputs and its default, and the open one with the rates and block sizes it allows, its own latency, the protection's and the plugins' (section 14).
- **Link.** `outputs` answers that description; `setOutput {outputType, device, rate, buffer}` answers `outputSet` with the same description and `problem` (empty when it worked). The change also goes out as the `deviceChanged` event, with the new latency.
- **The app** (Ajustes › Sonido › Salida de audio): the setting `output` in `ajustes.json` (`mode` shared, fast or exclusive, which are Windows' three types; `device`, null to follow the system's; `rate` and `buffer`, 0 in shared mode, where Windows sets them). `EngineHost` opens it before the engine is ready, before the protection, so the first latency is right, and again when it changes (`setOutput`; playback stops first). A choice that fails stays saved (unplugged headphones work again next time) while the engine plays through the system's; the block says so. Log: `output` (the setting) and `engine_output` (what opened, and `problem`). The hello says `outputs: true`.
- **Following the system's output** (28/12/2026): the new output opens at its own rate and block, or the ones the user chose (`setupForOutput`, `src/OutputFollow.h`). Until then it kept the last output's block: from a 48 kHz card (480 samples) to a 44.1 kHz one (441) the callback came about once a second 23 ms after the last instead of 11 (`engine_dropouts` with `gaps` and no `count`). Self-test codes 115 and 116.
- **ASIO** stays off (`JUCE_ASIO=0`): the Steinberg SDK can now be used under GPLv3, which suits the engine's AGPLv3, but there is no ASIO interface to test it with yet.
- **Tests (Linux, 15/12/2026):** with two null ALSA outputs, the real engine lists both, plays at 256 samples (its latency halves), opens the second by name at 48 kHz and 480 samples, and asked for one that does not exist, goes back to the default and says so; the audio callback keeps running throughout.

## 16. Audio tracks: the clip player (engine test, 17/12/2026)

The engine's half of audio tracks (`ESTUDIO_PISTAS_AUDIO.md`, decision 7: the engine plays the files, phase A1). This is the technical test before A1: the player and its tests, not yet the app's audio tracks.

- **`ClipPlayer`** (`src/ClipPlayer.h`) is an `AudioPluginInstance` that sits in an audio track's slot (`Engine::loadInstance`) in place of an instrument, so everything after the source works unchanged: the strip, its effects, the cores (section 12), the protection (13), the latencies (14), export and stems (10). `setClips (paths)` gives it the track's files by index; it returns the ones it could not open.
- **Driven by the sequencer.** A start and an end travel as three-byte MIDI events placed at their sample like notes (section 11): CC 102–106 the offset in the file in microseconds (seven bits each), CC 107–108 the clip (14 bits), note-on starts it on voice `note`, note-off ends it with a 5 ms fade; CC 120/123 end every voice. `ClipPlayer::startMessages` and `stopMessage` build them. A song that starts in the middle of a clip uses the plan's `start` events, a loop the `wrap` events, as the curves do. A voice that starts again while sounding (a loop) fades out on a free voice, so the two overlap for the fade. A start that is not the file's own start fades in over 5 ms.
- **Read from disk while playing.** Every clip has two streams (`juce::BufferingAudioReader`, about 3.4 s ahead), all on one shared reading thread; nothing is held whole in memory. As soon as the sequencer places a start (`Engine::scheduleAt` calls `ClipPlayer::scheduled`, under the engine's lock), the stream it will use is moved to that point and called first, so the block where the start falls is read within the sequencer's 0.2 s. In real time a sample that has not arrived is silence and is counted (`takeStats`: samples missing, late starts); offline (export) the player waits for the disk.
- **Other rates.** A file at another sample rate is converted per voice (JUCE's Lagrange interpolator, up to 8 times the device's rate). The interpolator delays it by about two of the file's samples (45 µs at 44.1 kHz).
- **Tests:** `--selftest` runs `clipSelfTest()` (codes 100–104; alone, `--clip-test`): a clip starts at its exact sample with the song starting mid-block, and ends with its fade at its note-off (100); the song starting 0.5 s into a 44.1 kHz mono clip sounds from that point, fading in, within two of the file's samples (101); a loop restarts the clip from where its start falls in the file on every pass (102); a missing file is reported and the others play (103); ten tracks in real time, half starting 7 s or more into their files, with nothing late from disk (104). Without the announcement, 104 loses about 60 ms at each of the five mid-file starts.
- **`--play-clips <folder> [seconds] [from]`** plays every audio file of a folder on its own track, together, through the sound card with the protection at 60 ms and the cores on, and prints each second the load, starts late from disk, samples missing and blocks cut. `from` starts that many seconds into the files.

### 16.1 A clip's volume and fades (phase A2, 23/12/2026)

- **They travel with the start.** Before the offset, five values in the same CC 102–106, each named after it by CC 109: 0 the volume (hundredths of a dB, plus 10000), 1 the fade in, 2 the fade out, 3 how long the clip is heard, 4 how far into it this start is; times in microseconds as heard. The next note-on takes them, and only it. A clip with neither volume nor fades sends exactly the messages it always did. `ClipPlayer::shapeMessages` and `shared/clip-events.ts` (`clipShapeBytes`) build them.
- **The level at a sample comes from those five and nothing else** (`Voice::levelAt`), so a song that starts in the middle of a fade, or a loop that comes back into one, sounds as if it had played from the clip's start. The 5 ms fades against clicks stay on top.
- **Changes under the playhead.** At each `planUpdate`, `Sequencer::rejoinClips` compares what the old and the new plan have each clip player's voices doing at that point. The same file at the same place with another shape: CC 110 gives the voice its new one, which comes in over 5 ms. Another place (cut, moved, undone, or a clip added there): the old voice ends and the new one starts from its place in the file, the two overlapping for 5 ms, so the second half of a clip cut while it plays goes on without a gap. Nothing different: nothing is sent.
- **Self-test:** code 108 plays a clip with −6 dB and both fades from its start and from the middle of its way in, against the curve by definition, and the next clip without any; code 109 changes the clip under the playhead (volume, cut, moved, moved away) with no step above the signal's own and no needless start.

## 17. Audio tracks in the app (phase A1, 17/12/2026)

- **`audioImport` { id, source, wav, peaks }** (`src/AudioImport.cpp`, on the loader's thread): decodes `source` (WAV, AIFF, FLAC, Ogg, MP3) to a 24-bit WAV at `wav`, one or two channels at its own rate (empty `wav`: the file is already a WAV and only the waveform is wanted), and writes `peaks`: one byte per 10 ms, the loudest sample of both channels on a square-root scale (0–255). Events `audioImportProgress` { id, done } and `audioImported` { id, ok, error, rate, channels, seconds }.
- **`clips` { slot, files }**: puts a clip player in the slot (an audio track's strip) if it has none, and gives it the track's files by index; reply `clipsSet` { slot, missing }. The app numbers a track's files by name (`shared/clip-events.ts`, `clipFiles`) and sends them again when they change or the engine starts again.
- **The plan:** each clip's start (CC 102–108 and a note-on on its voice) and end (note-off) go with the notes, cut by the loop's end; the clips sounding where a playback starts go in `start`, and those sounding where the loop starts again in `wrap`, with the offset of that point of their file. Export does the same over its range, with the clips already sounding at its start.
- **Self-test:** code 105 imports a FLAC file (a 24-bit WAV of the same length and rate, and a waveform loud and silent in the right places). The app's test `host.test.ts` prepares a WAV and gives a slot its files with the real engine.

## 18. Audio at the song's tempo (phase A4a, 23/12/2026)

- **[Rubber Band 4](https://breakfastquay.com/rubberband/)** (GPL-2.0-or-later, inside the AGPL engine), its "finer" engine, offline; chosen by Fran in a blind listening test against two others (`ESTUDIO_PISTAS_AUDIO.md`, 14.1). CMake fetches tag v4.0.0 and builds its single-file version, with its own FFT and resampler.
- **`audioStretch` { id, source, target, map, semitones, formants }** (`src/AudioStretch.cpp`): writes `source` to `target`, a 32-bit float WAV at the same rate (a stretched peak may pass 0 dBFS), so that each pair of `map` [second of the source, second of the target] holds. Up to four at once, a quarter of the cores, on threads below all the others. Events `audioStretchProgress` { id, done } and `audioStretched` { id, ok, error, seconds, ms }; `audioStretchCancel` { id } stops one and leaves no file. `semitones` moves the pitch at the same length (phase A4b); with it the app always asks for `formants`, which keep a voice's own colour and in pianos, pads and strings measured no worse than without (`ESTUDIO_PISTAS_AUDIO.md`, 14.5).
- **In steps of 256 samples.** Rubber Band looks at its map once per call to `process`, and what it runs past a point it does not recover: in steps of 4096 it was 20 ms late after eight beats of a ramp; in steps of 256, with a point every half beat, it stays within about 1 ms (median) over three minutes of ramps.
- **A clip that arrives while the song plays.** Giving a slot other files (`clips`) ends its voices. `Sequencer::clipsChanged` notes the slot, and at the next `planUpdate` the clips that the plan has sounding there start again, each at its point of its file. The app sends a plan after each `clips`. It also covers a clip added next to one that is sounding.
- **Backwards** (phase FX5, 25/12/2026) the engine takes no part: the app writes the turned copy itself (`main/wav-reverse.ts`), whole frames from the last to the first, in pieces of 1 MB, so it is exact in any PCM or float WAV and a stem of a song takes well under a second. A copy that is also stretched or moved is made by `audioStretch` first, forwards, with the same map told from the other end (`forwardsMap`), and turned round afterwards: Rubber Band looks for the start of each sound, and in reversed audio there are only ends. When the forward copy is already there (a clip and its reversed copy, at one tempo), it is turned round as it is. In the real app on Linux, a 10.5 s cymbal was ready 50 ms after it was asked for, and its export matched the file read backwards within −96 dB.
- **Self-test:** code 106 changes a sounding clip's file while playing (silent before, on its sample after, and it still ends); code 107 takes clicks from 90 BPM to 75 and up a ramp to 120, each within 10 ms of its place, with the exact length, and cancels one.

## 19. Curves: movement drawn in the song (phase FX3, 24/12/2026)

One of Four Hands' own effects, `curves`: eight curves move the **time**, the **bits**, a **distortion**, a **filter**, a **noise**, the **volume**, the **width** and the **pan** (all but the time, the filter and the volume, FX5, 25/12/2026) of what goes through it, in that order. The width goes before the pan: after it, closing the width would undo the pan. It is for rhythmic gates, pumping, filter sweeps, repeats, half-time and tape stops, and it exists because the AI cannot draw the curves of a closed plugin: here they are data in the song.

**The curve** (`packages/core/src/curves.ts`, `engine/src/Curve.h`). Points with a place inside the curve (0 to 1), a height and the shape of the way to the next (line, curve and s with a bend, sine, hold, pulse, wave, stairs). How long it lasts is a parameter (`Volume every`), so the same drawing works at any length and its length can be automated. The song keeps the points in `Insert.curves`; the engine gets them as rows of `[x, y, shape, amount]` in the `inserts` message and makes an immutable copy off the audio thread, swapped in under the lock with the chain.

**What the height means.** Volume: gain, 0 to 100 %. Filter: where it is between `Filter from` and `Filter to`, on a log scale. Time: how far back it listens, in lengths of the curve, up to 200 %: 0 to 50 % in a straight line is half speed, 0 to 200 % is backwards, a hold repeats. `Amount` is how much of each part is heard; at 0 % the sound goes through bit by bit, so automating it puts a tape stop in one bar.

**Where it is in the song.** From the bar, never from when it was turned on: shorter than a bar, a curve starts again with each bar; longer, it counts from the start of the song. `runChain` gives every effect a `SongClock` with the place of the song at its first sample **less the latency of what is before it** (the instrument, the effects before it, the tracks a bus waits for): an edge falls on the sound, wherever the effect is. Plugins get the same place since 28/12/2026 (section 14).

**With notes.** `Listen to` uses the key of 10.6 (the notes are read 10 ms ahead): each note of another track, or only those of one pitch, starts the curves at its exact sample. They are drawn once, and then the volume and the filter stay where they ended and the time goes back to the song; or they repeat until the next note. Before the first note, nothing.

**No clicks, and no late attacks.** Everything looks 3 ms ahead: the curve is known, so a gate is already open when the hit arrives, and a repeat fades in before its first sample. A tape of 16 s is made only when there is a time curve; under 60 BPM a time curve of two bars reaches no further back than that.

**The filter** is an MS-20 style low-pass, high-pass or band-pass, run twice per sample. With a lot of resonance at high cutoffs the solver it comes from could lose its way and shout (peaks of 26 from noise of 0.5); here its steps are kept to what the circuit can move in one sample, and `--selftest` checks its limits.

**The distortion** (`engine/src/Distortion.h`, FX5). The curve is how many dB push into the bend, from 0 (clean, exactly) to `distortionDrive`: soft (tanh) and hard, both leaning to one side, fold (a sine that folds back) or rectify, with a tilt of ±6 dB around 800 Hz. It works at four times the rate. **It starts from the level the sound has by itself** (its power over 5 ms, held for about a second): the first version was set for −18 dBFS, and in a real bass, whose mids are far quieter, it hardly distorted and only made it louder. **The bite:** the soft and the hard one are pushed 10 and 14 dB harder over 600 Hz; a synth bass is already full of harmonics and, at the same level, an even bend hardly changed it (Fran chose it by ear). **Its level is kept:** a table per bend compensates each dB of push at once, and what came and what is left are kept even over 0.4 s, so what is heard is dirt, not volume, from −60 to −3 dBFS. What is not distorted goes through the same up and down as what is, so mixing them cancels nothing. With a distortion curve the effect is 4 samples late, and says so.

**The bits, the noise, the width and the pan** (`engine/src/CurveModules.h`, FX5; how they sound was chosen by Fran from prototypes on his own song). None of them is late.

- **Bits:** from clean (0 %, exactly) to `bitsRate` samples per second and `bitsDepth` bits, both on the way at once. The steps are counted from the sound's own level, like the distortion, and the level is kept: a quiet sound breaks as much as a loud one. What folds back is the sound of it, so nothing filters it.
- **Noise:** white noise between `noiseFrom` and `noiseTo`, a different one on each side, as loud as the sound times the curve (3.5 dB over it at the top with 100 %). `noiseFollows` says which level: that of each hit, gone within half a second, or the one over a moment. Where the sound is silent there is no noise: a riser over silence is a note of the transitions (section 20). It starts again with the song, so an export has the same noise as the playback.
- **Width:** mono at 0 %, exactly as it came at 50 %, very wide at 100 %. Most sounds of a song are almost mono, and making their sides louder does nothing: over the middle, new sides are made from the centre (four all-passes, over 180 Hz), added on one side and taken from the other, so in mono they cancel out. What of them is like the centre is taken away, as it would pull the sound to one side.
- **Pan:** from left (0 %) to right (100 %) with the same power; in the middle, exactly as it came.

**The bands** (FX5). Each curve acts on the whole sound or only on the lows, the mids or the highs (`timeBands`, `bitsBands`…); the rest goes past it. For the noise they are the bands it listens to: the noise itself comes whole. The width and the noise start without the lows, so the bass stays in the centre and a kick does not set the noise off. The two cuts (`cross1`, `cross2`) are the same for all of them, with the crossovers of the multiband (`engine/src/Bands.h`, section 10.5): together they are flat. On all the bands, nothing is split. Turning one on or off glides in 3 ms.

**Where the code comes from.** The shapes, the interpolated read with its crossfade, and the filter are modified versions of GATE-12, TIME-12 and FILT-R by tiagolr (GPL-3.0 and AGPL-3.0; `engine/third_party/tiagolr`).

Checks: `--selftest` codes 120 to 129 and 140 to 146 (alone, `--curves-test`): the shapes; the gate, the same with any block size; automated amount and length; repeats, half speed, backwards and tape stop against the exact answer; steps of a low tone; the filter; the notes; and its place in the song after a late instrument, after a limiter, on a bus, on the Master and with a kick; the picture for its window; the distortion (clean at the bottom, as loud and as dirty at any level, what folds back, any block size, turned off) and the bands (flat together, untouched where they are off, no step); the bits and the noise (clean at the bottom, the same at any level, silent with silence, any block size), the width (one sound, as it came, wide without leaning, untouched in mono) and the pan (its ends, its middle, its power, no step).

**The picture behind the curve** (FX4, 25/12/2026). While the window of a Curves is open, the app asks `curveSlices` some thirty times a second and gets what went through the effect since the last time, in moments of 64 samples: `[in, out, left, right, sides, then a place per curve in the order of the signal]`, the peak that came in, the peak that left, each side of it and what is only at the sides (what the window draws for the pan and the width), and where each curve was (0 to 1; −1 if it was not running). The audio thread writes them in a ring and never waits; two seconds without being asked and it stops writing. Only with the song playing.

**Drawing it.** The app has its own reading of a curve, `curveAt` in `packages/core/src/curves.ts` (the engine's comes from GPL code and stays in `engine/`): both give the same heights for every shape, and like the engine's it goes on from the last point to the first of the next time. The gestures are in `packages/desktop/src/renderer/roll/curve-edit.ts`; how it looks, in docs/design.md, section 7.

## 20. Transitions: Four Hands' own instrument (phases FX1 and FX2, 24/12/2026)

### 20.1 The sound

The sound of an instrument of transitions, for the change from one section to the next: **riser, downlifter, sweep, whoosh, impact, sub drop and splash**. Each is one note: it starts where the note starts and arrives when it ends. The sound is in `engine/src/TransitionDsp.h`, approved by Fran on 24/12/2026 as a base to build on.

**Built on Snarl's parts** (`SnarlDsp.h`, brought from the `snarl` branch as it is): its oscillators, noise and MS-20 style filter. It has its own room, a feedback delay network with damping.

- **Riser and downlifter:** noise through a filter that opens (or shuts), and as much of a chord of saws as `tone` says, climbing or falling. No third, so it fits any chord of the key. A riser loses its lows as it climbs and leaves the room 0.35 s after it ends: the drop finds the place empty.
- **Its rhythm is counted from the end,** so the last cut always lands on the hit; accelerating, it goes from 1/8 to 1/16 to 1/32.
- **Sweep and whoosh** go and come back; the whoosh crosses from side to side.
- **Impact:** a blow that falls to the song's note in the lowest octave, driven noise and a long tail. **Sub drop:** a sine that lands on that note, in mono.
- **Splash:** three hundred ways of ringing, none in tune with another, and air.
- The lows are always in the centre, and nothing goes over -1.5 dBFS.
- **Impact and splash backwards** are not a recording turned round, which would need to be rendered before it is played: the same formulas are read from the end to the beginning. The room they would have left is a noise shaped as that tail; against the literal reversal, the splash stays within 3 dB above 500 Hz all the way; the impact stays within 4 dB in the bands that carry it over its last second, and its quiet highs before that come out up to 8 dB lower.

Checks: `--selftest` codes 130 to 135 (alone, `--transitions-test`): level, end and repeatability of each; where they go; tuning; rhythm; mono; limits.

### 20.2 The instrument (FX2)

`engine/src/Transitions.h`: a **kit**, as a drum kit is. Each key is a transition and a note lasts what the transition lasts, so what is drawn in the piano roll is what is heard. It is an `AudioPluginInstance` the engine makes itself when a slot asks for `fourhands:transitions` (`load`; `hello` says `transitions: true`), so the strip, its effects and sends, automation, export, stems and `analyze_mix` treat it as any instrument. In the song it is a track with `output: "plugin"` and that id: no change in the file format, and an older Four Hands says that the plugin is missing.

| Key | | Key | |
|---|---|---|---|
| 36 | Impact | 43 | Riser, tonal |
| 37 | Impact, reversed | 44 | Downlifter |
| 38 | Sub drop | 45 | Downlifter, tonal |
| 39 | Splash, reversed | 46 | Sweep |
| 40 | Splash | 47 | Whoosh, left to right |
| 41 | Riser | 48 | Whoosh, right to left |
| 42 | Riser, pulsing | | |

- **It knows the length before it starts.** A riser has to top where its note ends, and MIDI does not say when that is. Four Hands says it just before the note-on, with the controllers of the clip player (16): CC 102 to 106 a number, CC 109 what it is (0 the length in microseconds, 1 how far into the note it starts, 2 the song's tonic, 3 a quarter note). They are made in `shared/transitions.ts` from the tempo map and the key changes.
- **Playback, the loop or an export that begins in the middle of a riser** starts it from there (`transitionsSoundingAt`), at the point of its climb where it would be. A hit already past is not repeated. Other instruments still wait for their next note.
- **The song's key.** Sub drop, impact and the ones with notes are tuned to the tonic at the note. By hand they take the song's first key, and last 2 to 16 beats or until the key is let go.
- **Velocity** is loudness, 18 dB. The instrument comes out 6 dB under its voices (25/12/2026), to sit with the other sounds at the same fader. **Its controls** (Brightness, Dirt, Space, Movement, 50 % as designed; Tune in semitones) are its parameters: they move with automation (`inst:#0` to `#4`) and while a note sounds, except the length of its room.
- **Twelve voices,** all their memory taken in `prepareToPlay`; under 5 % of a core each while they sound (measured offline on the Linux container; starting one costs less than 0.1 ms). The same note sounds the same in every playback and export.
- **It is not music to the analysis** (`isKit` in the core): harmony, register and range skip it, as they skip drums.

Checks: codes 136 to 139: the note's length, starting in the middle, backwards, tuning, letting go, the stop, the limit of voices and its controls. In the app, `shared/transitions.test.ts`.

## 21. Freezing tracks (30/12/2026)

A frozen track (docs/architecture.md, 4.6) plays its own sound from a file, so its plugins cost nothing while the song plays.

- **Rendering.** `export` takes two more kinds of stem: `strip`, a track's sound after its effects and before its fader, and `source`, the same before its effects. Both are taken whether the track is muted or not and wherever its fader is. All the tracks asked for are rendered in one pass, without a mix, until they are silent (30 s after their last note at most), in 32-bit floating point (before the fader a plugin may pass 0 dBFS) and at the rate of the device. The hello says `freeze: true`.
- **Its place.** The files start with the song: what the plugins' latency adds in front is left out, and a `source` waits for what its effects would have added. `--selftest` (code 120) freezes an instrument that is 1000 samples late and at +6 dBFS, plays the file in its place with another track 2000 samples late, and asks for the same samples: the difference is 0.
- **What plays to render it** (`audio/freeze-plan.ts`): those tracks alone and, if the effects go inside, the tracks whose notes their effects listen to.
- **Playing it.** The clip player (16) takes the track's slot, and the plugin that was there goes as when a track changes instrument. Its state is read first and kept with the song, and it comes back with it.
- **Its notes for others.** An effect of another track may be listening to a frozen track's notes. They go to its slot on MIDI channel 16, where the engine's key reader finds them and the clip player leaves them alone (`ClipPlayer::forClips`: it listens on channel 1 only).
- **While it renders the engine does not play,** as when it exports, and it renders one thing at a time. If what goes into the audio changes meanwhile, the track is not frozen.
- **Size on disk:** 8 bytes per sample frame, about 23 MB a minute at 48 kHz. The files go to the audio folder, by content; Four Hands does not delete the ones no song uses any more.
- **What it does not relieve:** the buses and the Master, and the few plugins that stay in memory because destroying them crashes (3): they stop working but keep their memory.
- **In the real app:** `scripts/congelar.mjs` exports a track as it is, frozen, unfrozen, frozen without its effects and turned into audio, and compares the files.

## 22. A sample heard over the song (30/12/2026)

The engine half of the sample browser ([architecture.md](architecture.md), 4.7).

The sample browser's other half (`ESTUDIO_NAVEGADOR_SAMPLES.md`, S0): a file of the user's folders heard before it goes into the song, at its tempo and in its key, in a loop, in its place in the bar.

- **Why not a copy.** A clip that follows the song plays a copy stretched once by the finer engine, which studies the whole file first (section 18): 1.6 s for a loop of 8 s, on two cores. Going through a folder cannot wait for that. `Preview` (`src/Preview.h`) stretches the file into memory with Rubber Band's finer engine in real-time mode, as fast as the computer can, and it can be heard as soon as 60 ms of it are made. Made whole, a loop costs only playing it. The copy that goes into the song is still made apart, so what was heard and what goes in can differ slightly.
- **In its place.** While the song plays, it comes in **from its start at the next bar** (`grid`, in beats: a bar for loops, a beat for hits), looped or not, and the sample before goes on until then; late for its place, it takes the next one. It came in at once, in the middle of the bar, on the first day, and a sample that did not loop started at the click: Fran heard it as chaos (30/12/2026). The same sample asked for in another way (a semitone, its tempo) goes on where it was. `grid` 0: at once, in its place in this bar. It follows the song when it jumps, loops or changes its tempo; while it is made again at the new tempo the old one goes on. What leaves the master left the instruments the plugins' whole latency ago, and so does the sample. With the song stopped it plays alone, from its start.
- **The loop's length** is its beats, not the file's: a file slightly long or short is cut or completed with silence, so it never drifts off the bar. The end is joined to the start over 8 ms.
- **Where it sounds:** after the master, the meters and the ear, like the reference track. It is never measured, frozen or exported.
- **Threads:** one of its own, at low priority: with the computer full a sample may come late, but does not cut the song. The audio thread only copies.
- **Messages:** `preview` { id, path, bpm (the file's, 0: its own speed), beats, semitones, loop, withSong, grid, songBpm, gain }, event `previewReady` { id, ok, error, seconds, ms }; `previewStop`; `previewGain`; `previewAt` answers where it is (0 to 1, −1 when silent). The hello says `preview: true`.
- **Tests:** `previewSelfTest()` (codes 121 to 126; alone, `--preview-test`): hits on the beat within 1 ms and the loop's first beat on a bar's first (121); in tune and joined without a click (122); following a jump and a change of tempo (123); a single hit exactly as in the file, and silence when stopped (124); twelve samples in 1.4 s, the last one stays, and a missing file says so (125); at the next bar from its start, looped or once, with the one before until then and as late as the song when the master looks ahead (126). With nine drum loops of packs, 80 to 172 BPM taken to 100, the hits matched the files' within 1 ms.
- **Measured (Linux, two cores):** heard 20 to 35 ms after it is asked for, made 5 to 8 times faster than it plays. `--bench <folder> <tracks> <seconds> <loop.wav>` asks for another one every two seconds; `FH_BENCH_PROTECTION=60` puts the protection on. With it, 40 tracks (half the computer) had no dropouts with or without previews, and 60 (90 %) had the same with and without. Without the protection, 40 tracks had 2 or 3 blocks over their time in 20 s, against none.

## 23. The sampler: Four Hands' own instrument for any sound (phases SA1 and SA2, 30/12/2026)

One sound per track, played by its keys. It is an instrument the engine makes itself, as the transitions are (20.2): `engine/src/Sampler.h`, its sound in `SamplerDsp.h`. The strip, its effects, automation, export, stems and freezing treat it as any other. In the app: [architecture.md](architecture.md), 4.8.

- **Three modes.** *Keyboard:* the key changes height and length together, as a tape does. *Slices:* 2 to 16 equal parts between Start and End, one per key from C3 (48), at the same height; other keys are silent, and the same slice again starts it again. *Loop:* a window of 30 ms to 2 s goes round while the key is down; it plays higher or lower as in Keyboard.
- **Backwards,** what was chosen is heard from its end: slice 1 is then the last part. Start, End and the loop's place are always said as fractions of the file as it is.
- **How it is read.** A windowed sinc 16 samples wide, which at the sound's own key and rate gives back the file itself. For more than an octave up it reads a copy at half the rate, a quarter… (made when the file is loaded), so nothing folds back and a high note costs no more than a low one.
- **How the loop joins.** The end of the window melts into its start over 40 % of its length. The start moves up to 6 ms (5 % of a short window) to where both sounds are most alike, and the crossfade makes up for how alike they are, so a held note neither dips nor swells. A window that moves while it sounds is followed at most ten times a second, with a 50 ms crossfade.
- **Nothing clicks:** 2 ms at least to come in, 12 ms to go out where the sound is cut, 5 ms when a voice's place is taken, at a stop or when the sound changes.
- **Sixteen voices.** The first to go is one already let go, and then the oldest. Velocity is loudness, 18 dB; at the top, as loud as the file. It follows pitch bend (2 semitones), expression (CC 11) and the pedal (CC 64).
- **Files:** what JUCE reads (WAV, AIFF, FLAC, Ogg, MP3), the first minute, in memory: about 20 MB for each minute in stereo at 44.1 kHz, twice that with its copies.

**Its controls** are its parameters, in this order (automation keeps the number: new ones go at the end). Tune, filter, the loop's two and volume move while a note sounds; the rest count from the next note, and the release when the key is let go.

| # | Id | | # | Id | |
|---|---|---|---|---|---|
| 0 | `tune` | ±24 semitones | 7 | `start` | 0–100 % |
| 1 | `filter` | 100 Hz–20 kHz, 12 dB/octave; at the top, out of the way | 8 | `end` | 0–100 % |
| 2 | `position` | loop, 0–100 % | 9 | `slices` | 2–16 |
| 3 | `size` | loop, 30–2000 ms | 10 | `root` | the key that plays it as it is |
| 4 | `volume` | −36 to +24 dB | 11 | `mode` | 0 keyboard, 1 slices, 2 loop |
| 5 | `attack` | 2–3000 ms | 12 | `reverse` | 0 or 1 |
| 6 | `release` | 20–5000 ms, until it is silent | | | |

**The link:** `hello` says `sampler: true`. **`sampler` { slot, file, controls }** puts it in the slot if it has another thing, sets the controls named (in their units) and asks for the file; reply `samplerSet` { slot, unknown }. The file is read on the loader's thread and the event `samplerReady` { slot, file, ok, error, seconds } says when it plays; of two asked for in a row, only the last one is used. `load` with `fourhands:sampler` makes an empty one. Its state holds the file's path and the controls.

**Checks:** codes 150 to 159 (alone, `--sampler-test`): its own key against the file, tuning and what folds back, clicks, slices, the loop, backwards, voices, the same in any block size, controls, keeping it. Measured on the Linux container: sixteen notes take 7 % of a core, 10 % in a loop. `--sampler-render <what.json> <out.wav>` plays a sound without the app (SamplerTest.h). In the real app, `npm run sampler`: its tab worked with the mouse, and what is exported in each mode, frozen and opened again. **Not built on Windows yet.**
