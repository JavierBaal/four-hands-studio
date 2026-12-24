# Third-party notices

Four Hands Studio is MIT licensed ([LICENSE](LICENSE)), except the native audio engine in [`engine/`](engine), which is AGPLv3 ([engine/LICENSE](engine/LICENSE)) because it is built on JUCE. This file lists the third-party work the project uses and their licences.

## Audio engine (`engine/`)

| Component | Licence | Notes |
|---|---|---|
| [JUCE 8](https://juce.com) | AGPLv3 or the commercial JUCE licence | Fetched by CMake at build time (tag 8.0.12); not stored in this repository. Includes the Steinberg VST3 SDK (MIT since VST 3.8). "VST" is a trademark of Steinberg Media Technologies GmbH |
| [Rubber Band Library 4](https://breakfastquay.com/rubberband/) | GPL-2.0-or-later (or commercial) | Audio clips at the song's tempo. Fetched by CMake at build time (tag v4.0.0) and linked into the engine; not stored in this repository. Used under the GPL, with the engine's AGPLv3. © Particular Programs Ltd |
| [TinySoundFont](https://github.com/schellingb/TinySoundFont) | MIT | `engine/third_party/tinysoundfont`, with its licence |
| [stb_vorbis](https://github.com/nothings/stb) | MIT or public domain | `engine/third_party/stb` |
| [GATE-12](https://github.com/tiagolr/gate12) and [TIME-12](https://github.com/tiagolr/time12), by tiagolr (Tilr) | GPL-3.0 | The «Curves» effect: how a curve is drawn and how the sound is read back in time (`engine/src/Curve.h`, `Curves.cpp`), modified. Licences and details in `engine/third_party/tiagolr` |
| [FILT-R](https://github.com/tiagolr/filtr), by tiagolr (Tilr) | AGPL-3.0 | The filter of the «Curves» effect (`engine/src/Ms20Filter.h`), modified; based on the [Yutani](https://github.com/JoepVanlier/JSFX) filters, © 2022 Joep Vanlier, MIT |
| [SpessaSynth](https://github.com/spessasus/spessasynth_core) | Apache-2.0 | The engine's built-in voices follow SpessaSynth's behaviour |

## App, bridge and core (`packages/`)

Runtime dependencies bundled with the app and the bridge. All are permissive.

| Package | Licence |
|---|---|
| [spessasynth_core](https://github.com/spessasus/spessasynth_core) | Apache-2.0 |
| [stb-vorbis](https://www.npmjs.com/package/stb-vorbis) | Apache-2.0 |
| [@modelcontextprotocol/sdk](https://github.com/modelcontextprotocol/typescript-sdk) | MIT |
| [react](https://react.dev), react-dom, scheduler | MIT |
| [midi-file](https://github.com/carter-thaxton/midi-file) | MIT |
| [zod](https://zod.dev) | MIT |
| [ws](https://github.com/websockets/ws) | MIT |
| [fflate](https://github.com/101arrowz/fflate) | MIT |
| [ONNX Runtime](https://onnxruntime.ai) (`onnxruntime-node`, `onnxruntime-common`), for the notes of a voice or an instrument; native, so it ships beside the app (`resources/onnxruntime`) and is not bundled | MIT |
| [IBM Plex Sans and IBM Plex Mono](https://github.com/IBM/plex) (via @fontsource) | SIL Open Font License 1.1 |
| The MCP SDK's own dependencies (express, hono, ajv, jose and others) | MIT, ISC, BSD-2-Clause, BSD-3-Clause |

**One exception, approved for MP3 export (F2.4, docs/audio-engine.md, 10):** [lamejs](https://github.com/BreezyStack/lamejs) (`@breezystack/lamejs` 1.2.7), a JavaScript port of the [LAME](https://lame.sourceforge.io) MP3 encoder, under the **GNU LGPL-3.0**. It is not bundled into the app: it ships unmodified as its own file, `dist/lame/lamejs.mjs` (in the installed app, `resources/app.asar.unpacked/dist/lame/`), loaded only when an MP3 is made, so it can be replaced with a modified version. Its licence texts (LGPL-3.0 and the GPL-3.0 it refers to) are next to it and in the installer's `licenses/lamejs` folder ([packages/desktop/third-party/lamejs](packages/desktop/third-party/lamejs)).

**The voice model (A5a), downloaded once, not shipped:** [SOME](https://github.com/openvpi/SOME) (Singing-Oriented MIDI Extractor) by the OpenVPI team, **MIT**, its checkpoint `0119_continuous256_5spk` exported to ONNX with its weights stored at half precision, giving the same notes. It is published as the release `voice-model-v1` of this repository, with its licence, and the app downloads it to `Documentos\Four Hands\Modelos` the first time the user asks for the notes of a voice, checking its SHA-256. The part of SOME's code that runs in the app (cutting a voice at its silences, laying out the notes) is a TypeScript port in `packages/desktop/src/main/voice/`, under SOME's MIT licence.

**The instrument model (A5b), downloaded once, not shipped:** [dettato](https://github.com/kobimusic/dettato) 2.0.1, Copyright 2026 KobiMusic, code and weights under **Apache-2.0**. Its notice: "This product includes software and model weights developed by KobiMusic (https://github.com/kobimusic/dettato, https://huggingface.co/kobimusic)". The code around its networks (tuning, windows, reading the notes, the repairer's and grouper's inputs and answers, the tracks) is a **modified** TypeScript port in `packages/desktop/src/main/instrument/`, which stays under Apache-2.0 ([licence text](https://www.apache.org/licenses/LICENSE-2.0)); its drum part is left out. The networks, exported to ONNX, are published as the release `instrument-model-v1` of this repository, with the licence and the notice, and downloaded as the voice model is. Its instrument network learned partly from collections of recordings (MUSDB18, IRMAS) offered for non-commercial use, which matters to whoever would build something commercial on it.

The full list, with versions, is in `package-lock.json`; `npm ls --omit=dev` shows it. The app's build writes each bundled package's licence comments to `*.LEGAL.txt` files next to the bundles.

Development tools (TypeScript, esbuild, Vitest, Electron, electron-builder, Playwright, `@anthropic-ai/mcpb`) are not part of the source distributed here; Electron ships with the installer under its MIT licence and Chromium's licences.

## Sound banks

The sound banks are **not** in this repository. The Windows installer includes them, and in a development checkout they go in `recursos/soundfonts/` next to the repository folder (see [BUILDING.md](BUILDING.md)).

| Bank | Licence | Credits |
|---|---|---|
| MuseScore_General (SF3) | MIT | FluidR3 by Frank Wen (2000–02); FluidR3Mono by Michael Cowgill (2014–17); MuseScore_General adaptation by S. Christian Collins (2018–19); Temple Blocks by Ethan Winer (2002); Drumline Cymbals by Michael Schorsch (2016) |
| [Sonatina Symphonic Orchestra](http://sso.mattiaswestlund.net) (SF2) | [Creative Commons Sampling Plus 1.0](https://creativecommons.org/licenses/sampling+/1.0/) | Mattias Westlund; SF2 conversion by "Symphony2" for MuseScore |
| YDP Grand Piano (SF2) | [Creative Commons Attribution 3.0](https://creativecommons.org/licenses/by/3.0/) | Built from the Zenph Studios Yamaha Disklavier Pro Piano Multisamples for OLPC; soundfont and sample modifications by roberto@zenvoid.org for the FreePats project |

## Demo and test songs

*Invasion* (the demo song) and *Dilatación* (`packages/core/test-data/Dilatacion.mid`) are original pieces made for this project and are released with it under the MIT licence.
