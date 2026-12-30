# Four Hands Studio

**Compose MIDI four-handed with your own AI.** You and your AI work on the same score at the same time: you play and edit in a piano roll, it reads and writes through MCP, and each of you sees the other's notes appear live. Every note shows who wrote it.

[Leer en español](README.es.md)

![Four Hands Studio with the demo song: the arrangement on top, the piano roll with the user's notes in amber and the AI's in blue, and the song's concept in the AI panel](docs/images/four-hands-studio.png)

> **Status: early.** Four Hands is a working prototype, built and used daily on Windows by one composer. It has not been tested on macOS or with many users yet. Expect rough edges, and please report them.

## What it is

- **A composition tool, not a generator.** There is no music model inside. The AI is the one you already use (Claude, through Claude Desktop), connected over MCP. It composes with you the way a human arranger sitting next to you would: it reads the score, asks, proposes, writes and explains, and you decide.
- **A shared score.** The AI writes in its own colour, in small interventions you can hear with and without (key B) and undo in one step. Ask it to play a passage, open a plugin, freeze a track or change a setting and it does: whatever you can do in the app, it can do too. When you move notes you played, they keep their timing; quantizing is always your call.
- **A piano roll that behaves like the DAWs composers know**, based on what Cubase, Logic and Studio One have in common: arrangement, form, harmony, tempo and key changes, velocity, pedal and expression curves, recording from a MIDI keyboard or the computer keyboard.
- **Your instruments and a real mix.** A native audio engine hosts VST3 instruments and effects (Kontakt, Vital…), with a mixing console, buses, sends and Four Hands' own EQ, compressor, reverb and delay, and for mastering a multiband compressor, stereo width, saturation and a true-peak limiter. For electronic music, an effect that moves time, bits, distortion, filter, noise, volume, width and pan, on the whole sound or some of its bands, with curves you draw or the AI writes, and an instrument of transitions (risers, impacts, sweeps) where each effect is a note. It measures what it plays (loudness, spectrum, masking), even without playing it, and compares your mix with a reference track, so the AI can mix with you by measuring, not guessing. Volume, pan, sends and effect parameters can be automated: you draw the lanes in the arrangement, the AI writes and explains its own. A heavy track can be frozen: it plays as audio, its plugins stop working, and its score waits for you to unfreeze it.
- **Export.** WAV or MP3 of the whole song or the loop, and stems by track or by group, each with its loudness and peak.
- **Honest.** The AI is told to give opinions backed by the score, to name what does not work even if you like it, and not to praise its own work. You choose the tone, not the honesty.

It is aimed at composers who write slowly and on purpose (film, series, concert, game music), whether they have formal training or not, and want a co-author to think with rather than a button that produces a track.

## How it works

```
Claude Desktop ──stdio──▶ Four Hands bridge (.mcpb) ──local WebSocket──▶ Four Hands app ──▶ audio engine (JUCE)
```

The app holds the song. Your mouse and keyboard and the AI's tools go through the same command layer, so every change, yours or the AI's, is a signed, undoable step. The AI has 70 tools to read, write, analyze, measure and work the app, and none of them composes: composing is up to you and your AI. More in [docs/architecture.md](docs/architecture.md) and [docs/mcp.md](docs/mcp.md).

The first time you open Four Hands, it opens **Invasion**, a demo song with fourteen tracks, group buses, reverbs and a delay, written four-handed with Claude. Its history shows each of Claude's interventions.

## Getting started

**Requirements:** Windows 10 or 11 (macOS is planned but untested), and [Claude Desktop](https://claude.ai/download) for the AI. Any MCP client that runs local stdio servers can use the bridge.

**Install:** download `Four-Hands-Studio-Setup-<version>.exe` from the [latest release](https://github.com/JavierBaal/four-hands-studio/releases/latest) and run it. It installs for your user only (no administrator rights) and includes the audio engine, the sound banks and the demo song. The installer is not signed yet, so Windows SmartScreen warns about it: choose *More info > Run anyway*.

**From source:** see [BUILDING.md](BUILDING.md) (Node 24, and Visual Studio Build Tools for the audio engine).

**Connecting your AI:** in the app, *Help > How to connect your AI*, then *Connect with Claude*. Claude Desktop shows its installation window for the Four Hands extension; confirm it. Then ask Claude to compose with you: it will load the Four Hands skills by itself.

## Documentation

| Document | What it covers |
|---|---|
| [docs/architecture.md](docs/architecture.md) | How the app is built and why |
| [docs/mcp.md](docs/mcp.md) | What the AI can see and do: the musical text format, the tools, interventions |
| [docs/piano-roll.md](docs/piano-roll.md) | Gestures and shortcuts |
| [docs/design.md](docs/design.md) | The visual design: tokens, type, layout, components |
| [docs/audio-engine.md](docs/audio-engine.md) | The native audio engine |
| [skills/](skills/README.md) | The craft the AI loads while composing |
| [BUILDING.md](BUILDING.md) | Building the app, the bridge and the engine |
| [CONTRIBUTING.md](CONTRIBUTING.md) | How to help |

## Roadmap

- **Done since the last release (0.1.1):** export to WAV and MP3 with stems, measuring the mix without playing it, a reference track with an A/B at matched loudness, automation of the mix (lanes in the arrangement and an `automate` tool for the AI), Four Hands' own mastering effects (multiband compressor, stereo width, saturation, a true-peak limiter) with a mastering skill for the AI, and dynamic tools (dynamic EQ bands, a fuller compressor, and an effect that listens to another track's notes and their expression so a part steps aside when the melody plays), and a real-time engine as steady as export: it plays the song on its own clock, shares the tracks between the cores, works the song a little ahead so heavy mixing and mastering plugins do not cut out, keeps every plugin's latency up to date, and lets you choose the output, its mode, buffer and rate, automating by hand any parameter, plugins included, freezing tracks to rest the engine, a browser for your own sample folders that lets you hear each one over the song in its tempo and key, and an AI that can do in the app whatever you can. They will ship in the next installer.
- **Next:** to be decided. An effect that listens to another track's sound, not only its notes and their expression, waits for a real case.
- **Later:** exporting a DAWproject to Studio One and Cubase (P3, to be studied); macOS (P4); automation written while the song plays (Touch and Latch) and curved segments; normalizing on export; a plugin that links Four Hands with your DAW.

## Licence

The app, the bridge, the core, the MCP tools and the skills are [MIT](LICENSE). The audio engine in [`engine/`](engine) is [AGPLv3](engine/LICENSE), because it is built on [JUCE](https://juce.com), which is available under the AGPLv3 or a commercial licence. Third-party components and sound banks are listed in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).

Made by [Fran Barbero](https://github.com/JavierBaal) with Claude, four-handed.
