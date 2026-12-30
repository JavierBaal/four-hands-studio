# Architecture

How Four Hands Studio is built, and why. Code comments cite this document by section (`docs/architecture.md, 6.2`), so the numbering is stable.

Related documents: [mcp.md](mcp.md) (what the AI can see and do), [piano-roll.md](piano-roll.md) (gestures and shortcuts), [design.md](design.md) (visual design), [audio-engine.md](audio-engine.md) (the native audio engine).

---

## Summary

1. **A desktop app built with Electron.** One installer, one window, its own Chromium (Web MIDI and Web Audio behave the same on Windows and macOS) and its own Node. Nothing else to install.
2. **The song lives in the main process, not in the window.** It is the single source of truth: the interface and every AI send it commands through the same command layer, and the window receives the changes and draws them.
3. **A pure TypeScript core** (model, commands, undo, authorship, proposals, compact text format, MIDI and analysis) with no interface, files, network or Electron inside, covered by automated tests. It is the most valuable piece of the code.
4. **Time in ticks at 960 per quarter note.** The deviation from the grid is never stored; it is computed when reading. That is what makes "moving keeps the played feel" free.
5. **Sound from a native audio engine** (C++ with JUCE, in its own process) that hosts VST3 instruments and effects, mixes and measures. The window keeps a SoundFont synthesizer (SpessaSynth in an AudioWorklet) as a fallback.
6. **The AI connects through a local bridge:** a small MCP server (`.mcpb` desktop extension) that Claude Desktop, or any stdio MCP client, starts and that talks to the open app over a local WebSocket with a token. Several AI clients can be connected at once. Answers are compact text only.
7. **No tool composes.** The tools read, write, analyze and transform mechanically. Composing is done by the user and by the user's own AI.

---

## 1. What shapes the architecture

| Requirement | What it forces |
|---|---|
| One source of truth for the interface and the AI | One place where the song lives and one command layer |
| The app works without any AI | The AI is one more client; nothing depends on it being connected |
| Recording from a MIDI keyboard, and playing always sounds | MIDI input on Windows **and** macOS, and low latency to the sound |
| macOS from the start | Nothing that only works on Windows or in one browser |
| An installed app, not a browser tab | Its own window, with no shortcuts taken by a browser |
| The AI's notes appear in under 200 ms | Changes pushed to the interface, not polled |
| Smooth with 16+ tracks and about 5,000 notes | Piano roll and arrangement drawn on canvas, not one element per note |
| No lost work: a few seconds at most | Frequent autosave and atomic file writes |
| A MIDI file goes in and comes out identical | Lossless MIDI import and export, markers included |
| Several AI clients at the same time | The app accepts several bridges and knows who each one is |
| An interface identical to the approved design | Tokens, type (IBM Plex, bundled) and measurements from [design.md](design.md) |
| Code written mostly by an AI | A typed language, a core without side effects and tests that catch mistakes |

### 1.1 Working conditions

The project has been developed and tested **on Windows only**, and without a hardware MIDI keyboard. That shaped several choices:

- **Electron**, which ships the same Chromium on both systems, so what works on Windows has far fewer surprises on macOS than a native web view would. The CI configuration runs the checks on Windows, macOS and Linux.
- **The computer keyboard as a piano** (7.4), so playing and recording work without MIDI hardware.
- **A virtual MIDI keyboard** (for example VMPK with loopMIDI on Windows) reaches the app exactly like a physical one, so the real MIDI path can be tested without hardware; automated tests inject MIDI messages.
- **macOS and hardware MIDI keyboards still need testers.** Reports are very welcome.

## 2. The container: Electron

### 2.1 Options considered

| Option | For | Against |
|---|---|---|
| **A. Browser + a local Node process** | The lightest to program | Users install Node, run a script and install the page as an app. On macOS it requires Chrome, because Safari has no Web MIDI. The browser keeps some shortcuts for itself |
| **B. Electron** | One installer and one window. Same Chromium on Windows and macOS. Node for the song, saving and the bridge connection. Full control of shortcuts, menus and files | A heavy installer (over 100 MB) |
| **C. Tauri** | Lighter | On macOS it uses WebKit, without Web MIDI: MIDI input would have to be read natively from day one |

### 2.2 Choice

**B, Electron.** It removes the browser question on macOS, removes installation steps and gives a window with no stolen shortcuts. The installer size matters less than those. The core (section 4), the interface and the bridge do not depend on Electron, so a move to another shell later remains possible.

## 3. Pieces and processes

```
┌───────────────────────── Four Hands (Electron) ──────────────────────────┐
│                                                                           │
│  Main process (Node)                      Window (Chromium)               │
│  ┌──────────────────────────────┐  IPC   ┌────────────────────────────┐   │
│  │ Core: song + commands        │◄──────►│ Interface (React + canvas) │   │
│  │  · revisions and undo        │commands│  · replica of the song     │   │
│  │  · authorship and history    │changes │  · arrangement, piano roll │   │
│  │  · interventions/proposals   │        │  · mixing console          │   │
│  │  · analysis                  │        │ Fallback synth (AudioWorklet│  │
│  │ Autosave                     │        │  · SpessaSynth + SoundFont)│   │
│  │ WebSocket server 127.0.0.1   │        │ Web MIDI (keyboard)        │   │
│  │  + token, several clients    │        └────────────────────────────┘   │
│  └──────┬───────────────┬───────┘                                          │
└─────────┼───────────────┼──────────────────────────────────────────────────┘
          │ local WebSocket + token          │ local TCP + token
 ┌────────┴─────────────┐          ┌─────────┴──────────────────────────────┐
 │ Bridge (.mcpb, stdio)│          │ Four Hands Engine (C++, JUCE)          │
 │ one per AI client    │          │ VST3 hosting · built-in sounds · mixing │
 └──────────────────────┘          │ effects · buses · meters · audio out    │
                                   └────────────────────────────────────────┘
```

| Piece | Does | Does not |
|---|---|---|
| **Core** (`packages/core`) | Holds the song, applies commands, numbers revisions, undoes, records authorship and history, manages interventions and proposals, translates to the compact format, imports and exports MIDI, analyzes | Any interface, audio, files or network. It can be tested entirely without opening the app |
| **Main process** (`packages/desktop/src/main`) | Hosts the core, saves to disk, serves the window over IPC and the bridges over WebSocket, starts and restarts the audio engine, opens file dialogs, runs "Connect with Claude" | Draw or make sound |
| **Window** (`packages/desktop/src/renderer`) | Draws, takes gestures, reads the MIDI keyboard, schedules playback | Change the song on its own: every change is a command to the main process |
| **Audio engine** (`engine/`) | Hosts VST3 plugins and their windows, plays the built-in sounds, mixes, applies effects, measures | Hold the song or make decisions about it ([audio-engine.md](audio-engine.md)) |
| **Bridge** (`packages/bridge`) | Translates MCP calls into messages for the app | Keep any musical state |

**Why the song lives in the main process:** the AI and the interface reach it as equals, through the same door; if the window reloads or hangs, the song and the AI connections stay alive. The cost is that the interface works with a replica: during a drag it draws a local preview and, on release, sends a single command. The IPC round trip inside the same computer takes well under a millisecond.

## 4. The song model

### 4.1 Data

| Element | Main fields |
|---|### 4.6 Frozen tracks

- **A track that sounds through a plugin can be frozen** (`core/src/frozen.ts`, 30/12/2026): `Track.frozen` holds the file with its rendered sound (from the start of the song to the end of its tail), the tempo it was rendered at, and whether its effects are inside. Its plugins leave the engine. Its notes, parts and plugin stay in the song as they were, so unfreezing is only taking that field away. Freezing any number of tracks is one undo step.
- **What is inside cannot change** while it is frozen: notes, parts (their names can), pedal, curves, instrument and its automation, and the effects with theirs when they are in the audio. Volume, pan, mute, solo, output, sends and their automation can. The lock is not in each command: the document looks at what every transaction wrote (`frozen-lock.ts`) and rolls it back, whoever made it, the user or an AI. Undo and redo are not checked, because they go back to a state that was right. A proposal refused for this does not go stale.
- **How it sounds** is `songAsHeard(song)`: the same song with each frozen track as an audio track with one clip. Playback, export, stems, measuring and the engine's chains read that one, so none of them knows about freezing. The song still ends where its notes end.
- **With another tempo** the audio no longer fits (`frozenStale`): it is not frozen again by itself, the window says so. The same when its file is missing (a song from another computer).
- **Turned into an audio track** (`frozenToAudio`), a normal audio track appears under it with its mix; the original stays frozen and muted.
- Known limit: when an effect inside the audio listened to another track's notes and those change later, nothing says so.

---|
| **Song** | title, concept, tempo and tempo changes, meter, key and key changes, current revision, view preferences |
| **Track** | id (`t3`), name, instrument (General MIDI program), sound (built-in bank, user bank or plugin), volume, pan, mute, solo, colour, output bus, sends, insert effects |
| **Note** | id (`n482`), track, pitch (MIDI number), start and duration in ticks, velocity, **author** (`user` or `ai`, and which AI client) |
| **Pedal and curves** | sustain pedal spans; expression (CC11) and modulation (CC1) curves per track |
| **Mix automation** (F2.4) | lanes on tracks, buses (`automation`) and the Master (`masterAutomation`), keyed by parameter (`vol`, `pan`, `send:b2`, `fx:x4:highCutFreq`, `fx:x7:#34`, `inst:#12`): points `{ tick, value }` joined by straight lines, in the parameter's units (dB for volume and sends). A lane overrides the static value; it goes with its effect, send or instrument (core `automation.ts`; to the engine, `shared/automation.ts` and docs/audio-engine.md, 10.4) |
| **Part** (16/12/2026) | id (`p7`), track, start and end in ticks, name: a frame over a track (4.4) |
| **Section** | id (`s2`), name, first and last bar |
| **Harmony** | a chord per bar or per beat (`Am`, `F/A`) |
| **Annotation** | id (`a4`), range, text, author |
| **Buses and master** | buses with their effects, output and colour; the master's effects |
| **Shared context** | selection, loop, cursor, active track, visible bars: they live in the model, not only in the interface, so the AI can read them |
| **History** | signed transactions, user decisions included |
| **Proposals** | pending operations, their state (pending, accepted, discarded, out of date) and the intervention they came from |

### 4.2 Time and deviation

- **960 ticks per quarter note.** It divides exactly into sixteenths (240), eighth-note triplets (320) and sixteenth triplets (160), and MIDI files at 480 per quarter come in without rounding.
- **Ticks never leave the core:** the AI sees `17.3+1/2` and `1/8`; the interface works in pixels.
- **Deviation is not stored.** It is computed when reading, against the nearest nominal grid line (sixteenth or eighth-note triplet, [mcp.md](mcp.md), 3.1). So moving a note by a whole number of grid steps keeps its deviation without doing anything special: the "relative grid" of [piano-roll.md](piano-roll.md), 5.3, for the mouse and the AI alike.

### 4.3 Identifiers

Short and stable, with one counter per kind (`n`, `t`, `s`, `a`, `p`, `i`, `x`, `b`, and `r` for revisions). They are never reused within a song, so "n482 changed" always means the same note.

### 4.4 Parts

Parts are the phrases the user moves, splits and copies in the arrangement (`ESTUDIO_EDICION_ARREGLO.md`, option B, decided with the council on 16/12/2026). A part is **a frame over a track**, not a container: it stores its track, start, end and name, and the notes keep their own absolute times. A note belongs to the part of its track that contains its start.

- **Every note is in a part.** One step in the core keeps it so when every transaction closes (`parts-normalize.ts`, `wrapLooseNotes`): a note written outside any part, by the user, the AI, a recording, a paste or a dropped MIDI file, lengthens the part right before it (within a bar) or the one its bars reach, or starts a new part in whole bars named after the track. It goes in the same undo step. No other code has to remember the rule.
- **Parts of a track never overlap.** Moving or copying a part onto another makes room as the DAWs do: the part below is cut back or split, and what was in the stretch goes (`clearStretch`, one undo step).
- **What travels with a part:** its notes (moved, or copied as the copier's), the sustain pedal spans that start in it and its expression and modulation points.
- **Splitting cuts no note:** a note that crosses the cut stays whole in the part where it starts. **An edge never passes the part's notes** (the start stops at the first note, the end at the last note's start), so what sounds is always what is in the song: there are no hidden notes.
- **Songs from before parts** get them when a document opens them (`ensureParts`): one per section where a track has notes, named after the section, as the arrangement's colour blocks were drawn; a MIDI file the same. The file stores them in an optional field and keeps format 2, so a version from before parts still opens the song (it drops them, and they come back from the sections).
- **The AI** sees each track's parts in `get_song_overview` and the ones the user selected in `get_user_context` ([mcp.md](mcp.md)); it keeps writing notes, and the parts wrap them. Since 28/12/2026 it moves, copies, splits and removes them too (`move_parts`, `split_part`, `remove_parts`), with one rule of its own: it never covers what is where a part lands unless it asks to.

**Cloning a track** (`clone-track.ts`, 28/12/2026). The track again under it: instrument, effects, mix, output, sends and library card, with ids of its own; `content` brings its parts, notes, clips, pedal, curves and automation, whose lanes go to the copied effects. What the plugins hold inside is not in the song, so the session copies it (`trackCloned`), after asking the engine for it as it is now (`readPluginStates`). What a plugin that left the song held is kept while the song is open (`partedStates`), for undo to bring it back.

### 4.5 Audio tracks

Audio tracks hold audio files to compose over: a voice, a loop, the stems of a guide, an ambience (`ESTUDIO_PISTAS_AUDIO.md`, phase A1, approved by Fran on 17/12/2026). An audio track is a track with `kind: "audio"`: it has a strip, mix, effects, sends and automation like any other, but no notes, no instrument and no MIDI output (the note commands refuse it and a `.mid` leaves it out).

- **A clip is a part with `audio`**: the file (named by its content in the audio folder), its original name, where in the file the clip starts (`offset`), how much of it plays (`seconds`) and how long the file is. Every part rule of 4.4 holds; clips go only to audio tracks and parts with notes only to MIDI tracks.
- **A clip starts at a tick and lasts seconds.** Its start follows its bar; its end in ticks follows the tempo, put right at the close of every transaction (`clip-ends.ts`, `syncClipEnds`), as the notes are wrapped in parts. A clip that would reach the next part ends there, covered, and keeps its seconds.
- **A clip can follow the song's tempo** (phase A4a, tested by Fran on 23/12/2026; `ESTUDIO_PISTAS_AUDIO.md`, 14.2). It then has its own tempo (`bpm`, and in `bpmFrom` where that comes from) and `follow`, and lasts beats instead of seconds: each beat of its file is on a beat of the song. `clip-time.ts` in the core answers every question of the kind "which second of the file is at this tick?", for both kinds of clip: ends and edges, waveform, plan, export and the notes heard in it all go through it.
  - **The engine plays a stretched copy of the file.** `clipWarp` says how it is stretched: one ratio when the song has one tempo there, or a point every half beat over tempo changes, and nothing when the song is already at the clip's tempo. The copy is of the whole file, so trimming, splitting, copying and (with one tempo) moving a clip need no new one. Window and main process name a copy the same way (`shared/clip-fit.ts`: the file and the stretch's key), so a plan is right before the copy exists; the clip is silent until it arrives.
  - **`main/audio-fitter.ts` keeps the copies** in `Audio\Ajustados`. The window sends the list the song needs once the tempo has stood still for 0.6 s; what is missing is asked of the engine, what nobody needs any more is stopped. Copies unused for 30 days go, and the oldest while they take over 10 GB; the originals are never touched.
  - **A file's own tempo and key** (`main/tempo/`, `AudioLibrary.facts`) are what the user said, what its name says or what is heard in it, in that order, kept in the file's `.json`. **By name:** «90bpm», a number on its own when the file lasts whole bars at it, and a key («F#m», «Bb minor», «La menor»; a letter alone only at the end or next to the tempo). **Heard,** without models: the steady beat that best explains the file's hits, and the key whose notes are most like the file's (`tempo.ts`, `key.ts`, `shared/clip-key.ts`); nothing when no beat or key stands out. A file whose name says its tempo, or that lasts whole bars, is taken for a loop and starts following the tempo; nothing starts fitted to the key.
  - **A heard tempo** is halved or doubled when that takes it within a third of an octave of the song's (`tempoForSong`: 75 in a song at 150 is 150), and is written in the clip only when it starts to follow.
  - **What the user says is kept with the file** (`main/tempo/clip-memory.ts`), so the same recording starts from it in any song; undoing it takes it back.
- **A clip can go to the song's key** (phase A4b, tested by Fran on 23/12/2026; `ESTUDIO_PISTAS_AUDIO.md`, 7, decision 9, and 14.5), with `key`, `keyFrom` and `toKey`, and by hand with `semitones` (an octave at most), alone or with the tempo: it is the same copy, moved. `keyShift` makes the seven notes of the clip's key those of the song's where the clip starts, the short way, six semitones at most: the tonic goes to the tonic, and audio in the other mode to the relative. No note inside the audio changes, so major does not become minor. Audio with no key of its own (`keyFrom` "song": drums) never moves with the song, only by hand. MIDI notes stay where they are; the ones read from a moved clip arrive as it sounds.
- **The edges trim without losing audio** (`audio-clips.ts`): the left edge moves where in the file the clip starts, so the audio does not slide; the right one how much plays; neither goes past the file. Splitting shares the file; only clips that follow on in one file join.
- **A clip has its own volume and fades** (phase A2, sketches approved by Fran on 23/12/2026; `ESTUDIO_PISTAS_AUDIO.md`, 15): `gain` in dB (−24 to +12, apart from its track's fader), `fadeIn` and `fadeOut` in seconds as heard. `setClipShape` writes them and refuses fades that do not fit in the clip together. They are kept as the user put them: `clipShape` (`clip-time.ts`) reads them as they sound, both shrunk by the same when a clip has been trimmed shorter than them, so they come back when it grows. A cut leaves the way in on the first half, the way out on the second and the volume on both (`cutInTwo`); clips of different volume do not join. One curve for all, a quarter of a sine (`fadeLevel`), the same in the engine and on screen.
- **A clip can play backwards** (phase FX5, sketch approved by Fran on 25/12/2026; `ESTUDIO_EFECTOS_FX.md`): `reverse`. It is the whole file that is turned round, so `offset`, the fades and the edges speak of the audio as it is heard, and trimming, splitting, joining and following the tempo work as in any clip; only `clipSource` says which stretch of the file as recorded that is (for the AI's texts and for the notes read from it, which arrive where they sound).
  - **`reverseClips`** («Reverse») turns round what the clip is seen to play, in its place, and its fades with it; twice, it is as it was. What the next part covers is not turned round: it is not heard.
  - **`reversedBefore`** («Reversed copy before») puts a copy, turned round, that ends on the tick where the clip starts. Where there is less room, the copy loses its beginning; it never covers another part. It is a clip like any other from then on: nothing ties the two, so if the song's tempo changes afterwards and they do not follow it, the copy's end leaves the hit, as any audio at its own speed does.
  - **Its sound is one more copy** of `main/audio-fitter.ts`, named with a final `r` (`clipWarp`; docs/audio-engine.md, 18). The window asks for it at once: it takes an instant and comes from one click.
- **«Repeat…»** (`repeatParts`, also for parts with notes) puts the copies where duplicating again and again would (`repeatShifts`, which also draws them before accepting): over tempo changes a clip at its own speed lasts more or fewer ticks each time, and the next one starts where it ends.
- **The files** are copied once by content into `Documentos\Four Hands\Audio` (`main/audio-library.ts`): a WAV as it is; MP3, Ogg, FLAC and AIFF decoded once to WAV by the engine, because a WAV can be read from any point at once and an MP3 cannot (`PRUEBA_AUDIO_MOTOR.md`). Next to each, its waveform (one byte per 10 ms) and what it is.
- **The engine plays them** with a clip player in the track's slot ([audio-engine.md](audio-engine.md), 16), driven by three-byte messages the sequencer places at their sample (`shared/clip-events.ts`), in playback, from the middle of a clip, in the loop, and in export and stems.
- **The AI** sees each audio track's clips (where, how long, which file) in `get_song_overview` and `get_user_context`, and is told it has no notes to read. To read a voice, the user takes its notes out (below).
- **The notes of a voice** (phase A5a, approved by Fran on 21/12/2026; `ESTUDIO_PISTAS_AUDIO.md`, 12). «Sacar notas de la voz» in a clip's menu reads the stretch the clip plays with a model of others that transcribes and never composes (SOME, MIT; `HANDOFF.md`, 2): the WAV mixed to one channel, resampled to 44.1 kHz, cut at its silences as SOME's own program cuts, each piece through the model with ONNX Runtime on a thread of the main process (`main/voice/`, tested note for note against SOME's program). The model is downloaded once (236 MB, its SHA-256 checked) to `Documentos\Four Hands\Modelos`. The core places the notes (`voice-notes.ts`, `heardTracks`): file seconds to song seconds from the clip's start, to ticks with the tempo map, cut to what the clip plays; a new MIDI track with a choir, right under the voice, the user's notes, one undo step (the `addTrack` command takes an `index`). The AI then reads them as any track.
- **The notes of an instrument** (phase A5b, sketches approved by Fran on 22/12/2026; `ESTUDIO_PISTAS_AUDIO.md`, 13). `main/instrument/` is dettato's chain (Apache-2.0) in TypeScript, without its drums, one file per stage: `tuning.ts` (how far from A440, resampled when it is 10 cents or more), `transcriber.ts` (windows of 8 s every 2, averaged; the notes read off the maps), `evidence.ts` and `repairer.ts` (drops, corrects and adds notes), `grouper.ts` and `tracks.ts` (which notes go together, and the name of each track), with `instrument-notes.ts` putting them in order. The networks are passed in (`networks.ts` opens them in ONNX Runtime): the first on the graphics card when it can, falling back to the processor by itself; the other two always on the processor.
  - **One reader for both kinds** (`main/notes-reader.ts`): it holds the two downloaded models and reads one clip at a time on a thread of its own, for the menu and for the AI's `get_clip_notes`. `shared/heard.ts` turns what was read into the same commands for both: `heardTracks` in the core places a track per voice or instrument under the audio, with our own names for the 73 instruments. The instrument model is one file (`model-file.ts`, 112 MB; `scripts/pack-instrument-model.mjs` writes it).
  - **ONNX Runtime without its memory arena** for these networks on the processor: by default it plans a single block of over two gigabytes, and Electron ends the app when asked for that (found on Linux).
  - **The network runs once.** What it leaves for the later stages is some 10 MB per second of audio, kept at half precision in memory up to 2 minutes and in a temporary file beyond that (`taps.ts`).
  - **One change on purpose:** dettato loses the notes that were already sounding when the recording starts; here they start with it, because a clip is often cut in the middle of a chord.
  - **Tests:** `instrument.test.ts` without networks; `instrument-e2e.test.ts` stage by stage and from the WAV against dettato's own program, with recordings that are not in the repository (its header says how).

### 4.7 The sample browser

The user's sample folders, whatever their brand, in Sounds › Samples (`ESTUDIO_NAVEGADOR_SAMPLES.md`; sketch approved by Fran on 30/12/2026). Nothing of this is in the song until a sample goes in, and then it is an ordinary audio clip (4.5).

- **The folders are read, never written** (`main/samples.ts`, `SampleIndex`): every audio file in them and in the folders inside. First the names, then the lengths from the WAV headers, and what the name does not say (tempo, key) is listened to in the background, one file at a time, on a thread of its own (`main/samples-worker.ts`) that rests while the song plays or is exported. The files on the screen go first; their waveform is drawn then. Recordings over a minute are not listened to by themselves. What was found is kept in `samples.json` of the app's data, by path, size and date: it is done once. A disk that is not there keeps what was known of it.
- **What a sample is** (`shared/samples.ts`, pure): loop or one-shot, tempo and key from the first of these that says it (order approved by Fran on 30/12/2026):
  1. **Splice's own app** (`main/splice.ts`), for the samples downloaded with it: a copy of its `sounds.db` is read, only when a folder has a `Samples/packs`, never written and without connecting to Splice. Each sample is matched by its path inside `packs`, so a library that was moved still matches. It brings tags too, which the search looks at. Its format is not public: if it changes, those samples are read like the others.
  2. **The name, and then the nearest folder** (`shared/pack-names.ts`): «126bpm», a number on its own from 60 to 200, or stuck to a short word («syn126»); a key, or a capital letter on its own, which says only the note. A number on its own counts only in a loop. With several, the one that makes whole bars, or the last. Measured against 9,808 samples of Splice: the tempo of 99 % of the loops and the note of 96 %.
  3. **The file's «acid» chunk**, if its beats last what the file does: many programs leave a 120 nobody wrote.
  4. **Listening.** What was heard is marked «~», also when the note is written and only major or minor was heard.
- **"Best fit" first** (`fitCost`): the least stretching, counting its tempo at half or double (`nearestTimes`), and the least transposition (`keyShift`). While the background listening goes on, rows do not change places under the mouse.
- **It is heard as it will go in.** `previewOf` (the engine's request; [audio-engine.md](audio-engine.md), 22) and `arrivesAs` (the clip) come from the same `fitting`, so tempo and semitones are the same in both. The preview stretches in real time with Rubber Band's quality for playing; the clip uses the copy made at leisure (4.5).
- **A loop keeps the bar** (`loopBeats`, `exactTempo`): whole bars; a tail after the last one does not make it a bar longer, six beats in a song in four wait for the bar, and a tempo that the name rounds (127 for 127.9) is worked out from its length.
- **Going in** is the way of any audio file (`dropAudio`): copied by content to the audio folder, one undo step, on the audio track it was let go of or on a new one.
- **The AI** has `find_samples`, `preview_sample` and `use_sample`, and the folders and stars in `change_settings` ([mcp.md](mcp.md), 7.1).

### 4.8 The sampler

A track that plays one sound with its keys (phases SA1 and SA2, 30/12/2026; `ESTUDIO_SAMPLER.md`, sketch approved by Fran that day). The sound of it, its limits and its controls: [audio-engine.md](audio-engine.md), 23.

- **It is an instrument of the app's own**, as Transitions is: the track's plugin is `fourhands:sampler`, so effects, automation, export, stems, freezing and copying a track need nothing new. What it plays is in the song and not in a plugin's state: `Track.sampler` holds the sound (a file of the audio folder, its name and its seconds), the mode, backwards, and only the controls that are not at rest. `setSampler` (`sampler.ts`) is the one command that writes it, with its undo; giving the track another instrument takes it away in the same step.
- **The sound comes from anywhere** (`importSound` in `main.ts`): a file from outside, a sample of the browser (4.7) or a clip of the song, copied by content to the audio folder like any audio. A clip gives its stretch as Start and End, as it was recorded: without the tempo or the key it was fitted to.
- **Its own note** (`main/root-note.ts`): the one its name says and, if it says none, the one it is heard to have, marked «~» until the user or the AI sets it. The octave is always listened to, because names do not say it. A sound with no clear note stays at C4.
- **The window tells the engine** (`ensureSamplers` in `renderer/audio-layer.ts`) what changed after every change of the song, and while a control is dragged, before the song has it. `main/engine/sampler-loads.ts` waits until the file is read, so playback and exports do not begin without it. A file that is not there is said in the track and in its tab.
- **In slices the notes are places, not heights:** the piano roll names the rows with their slice, and the scale, transposing in key and harmony leave them alone, as in a drum kit (`isKit`).
- **Automation** uses the controls' numbers in the engine (`inst:#n`). Their order never changes.
- **The AI** has `set_sampler` ([mcp.md](mcp.md), 7).

## 5. The command layer

### 5.1 Commands and transactions

- **Every change is a command:** a function that takes the song and some arguments and returns a list of small operations (create a note, change a field, delete…) and their inverses.
- **A transaction** groups the commands of one user gesture (a drag, a whole recorded take) or one AI intervention. **A transaction is one undo step.**
- **Every transaction raises the revision** (`r1533`) and is sent as a patch to the window and to the bridges that need it.
- **One queue:** commands are applied one at a time, from the interface or from any AI. There are never two writes to the song at once.
- **Undo is linear:** it undoes the last transaction, whoever made it. The history panel can also step back to any point of the session.

### 5.2 Interventions and proposals

- `begin_intervention` opens a transaction on behalf of one AI client, with its base revision.
- **By default, what the AI writes goes straight into the song**, live, and is grouped into one transaction when the intervention ends. The user can listen with and without the last intervention (the With / Without bar, key B) and undo it in one step.
- **In proposal mode** (a setting, off by default), when the intervention ends its changes are lifted out of the song and kept as a proposal, drawn with a dashed outline. Accepting applies it as one step; discarding leaves the song as it was.
- **Conflicts** ([mcp.md](mcp.md), 5.2): every AI operation checks that the notes it touches have not changed since the revision it read. A proposal whose notes the user edits becomes out of date.
- **Automatic close after 5 minutes** without activity, with one timer per intervention in the main process.

### 5.3 Authorship

The authorship rule is applied inside the commands, not in the interface: every command knows who sends it and marks the author accordingly. Changing only the velocity does not change a note's author, and neither does accepting a proposal. The rule is therefore the same for the mouse, the MIDI keyboard and the AI, and it is covered by tests.

## 6. The AI connection

### 6.1 The bridge

The bridge is a stdio process packaged as a `.mcpb` desktop extension. It runs on the Node that Claude Desktop ships, reads the port and token from `bridge.json` in the user's configuration folder, reconnects by itself every few seconds and answers "Four Hands is not open" when the app is closed.

The app's "Connect with Claude" button installs the bridge in Claude Desktop. On Windows it tries, in order: the file association, the `claude-desktop.exe` execution alias, and, as a last resort, copying the path and guiding the user to *Settings > Extensions > Advanced settings > Install extension…*. It never opens a file without an association (that brings up the Windows app picker), and it never writes to Claude Desktop's configuration.

### 6.2 Rules of the connection

| Topic | Rule | Why |
|---|---|---|
| **Several clients** | The app accepts any number of bridges. Each is identified by its MCP `clientInfo` and a readable name; the history signs with that name | Claude Desktop and a linked claude.ai session each start their own bridge |
| **AI status in the interface** | **Connected** (there is a bridge) is shown apart from **working** (an open intervention or a recent call) | Claude Desktop starts its bridge when it opens, even if it is not used |
| **Compact text only** | Answers carry only the compact text, without `structuredContent` | Some clients read the JSON instead of the text: about 2.5 times longer. The compact text is the contract |
| **Version** | The bridge sends its version when it connects; if the app needs another one, every tool answers "Update the connection with Claude from Four Hands" and the app shows the button | The bridge declares its tools when it starts, before it knows which app is on the other side |
| **Shared definitions** | Tool names, descriptions and parameters live in one package (`packages/mcp-tools`) used by the bridge and the app | One description per tool, with the mandatory rules inside it ([mcp.md](mcp.md), 9) |
| **The window does not use the WebSocket** | The window talks to the main process over IPC; the token-protected WebSocket is only for bridges | No other program on the computer can pose as the interface |

### 6.3 Permissions

Claude Desktop asks for permission the first time each tool is used. "Allow always" is remembered per tool, and Claude Desktop groups the tools into **read-only** and **write/delete** according to their `readOnlyHint` annotation, with one "Allow always" per group. So the tools are not merged into fewer, bigger ones; instead:

- The annotations are the permission interface the user sees, and a test checks which tools are read-only.
- Each tool's `title` is short and clear, because the user sees it in Claude's settings.

### 6.4 What the AI does in the app

Since 30/12/2026 the AI can do whatever the user can ([mcp.md](mcp.md), 7.1), not only change the song. The desk (`main/ai/desk.ts`) still answers every tool; those of the app are in `main/ai/app-tools.ts`, and reach it through one interface, `AppControl` (`shared/ai-control.ts`):

- **What changes the song** (freezing, files) is a transaction signed by the AI, an undo step of its own, through the same commands as the window.
- **What lives in the main process** (songs, files, references) is done there, by the same functions the menus call.
- **What lives in the window** (playback, the view, the settings) is asked of it over IPC (`fh:ai-ask`, `fh:ai-answer`), and `renderer/ai-control.ts` calls the same methods as the buttons and the keys. The window answers what happened, so the AI hears "it did not start" instead of supposing it did.
- `main/ai/coverage.ts` keeps the rule: something new in the app without its tool, or a written reason, does not compile.

## 7. Sound and MIDI input

### 7.1 Engine

- **The native audio engine** ([audio-engine.md](audio-engine.md)) plays everything when it is available: VST3 instruments, the built-in SoundFont sounds (TinySoundFont, with voices modelled on SpessaSynth), effects, buses and the master, on WASAPI on Windows.
- **The window keeps a SoundFont synthesizer** (SpessaSynth, Apache-2.0) inside its own AudioWorklet, with a queue of events stamped in samples. It is the fallback when the engine is not there.
- **Scheduling:** the engine plays the song on its own clock (since 12/12/2026, [audio-engine.md](audio-engine.md), 11): when playback starts the window gives it the whole song in its seconds, and the engine's sequencer places each event at its sample 200 ms ahead; the cursor follows where the engine says the song is. Whatever does not sound in the engine (the window's synth, tracks sent to another program by MIDI) the window's player still sends ~200 ms ahead, as all of it was before. Neither depends on the window being busy drawing.
- **Steady under load** (December 2026, [audio-engine.md](audio-engine.md), 12–15): the tracks and buses are shared between the cores; the song is worked out a little ahead of the device (Settings › Sound › Protection against dropouts, 60 ms by default), so a plugin's slow block is absorbed instead of heard; every plugin's latency, instruments included, is read again while it plays and the tracks lined up again; and the output can be chosen (the system's or one by name; shared, shared with shorter buffers or exclusive; buffer and rate).
- **What the AI writes sounds when playback reaches it:** the player reads the song replica every 25 ms; when it changed, the engine gets the song again (at most every 60 ms) and plays the new one from where it is, so a new note ahead of the cursor plays by itself.
- **The MIDI keyboard always sounds**, recording or not, playing or stopped. When recording, the main process also receives the take.
- **MIDI output:** any track can send its notes out through a MIDI port instead (for example to a DAW through a virtual port).

### 7.2 Sound banks

| Bank | Licence | Role |
|---|---|---|
| **MuseScore_General** (SF3, ~39 MB) | MIT | The built-in bank: the whole General MIDI palette with one permissive licence |
| **Sonatina Symphonic Orchestra** (SF2) | Creative Commons Sampling Plus 1.0 | Orchestral sections and solo instruments; used by the demo song |
| **YDP Grand Piano** (SF2) | CC-BY 3.0 | Grand piano; used by the demo song |

**User banks:** besides the built-in one, the app plays any SF2 or SF3 the user puts in `Documents/Four Hands/Sonidos`. Each track can use an instrument from any of them (`Track.sound` in the core; the General MIDI program is kept for MIDI export). Banks are loaded only when a track uses them, at their own bank offset; their instruments are read from the file header without loading the samples.

**Plugins:** a track can instead play through a VST3 instrument hosted by the engine (Kontakt, Vital…). Its state is saved inside the `.fourhands` file, so the song opens with the same sound.

### 7.3 Latency

Two measurements: the latency the audio system declares (`baseLatency` + `outputLatency` in the window; for the engine, the device's buffer plus the protection plus the plugins', which the cursor, the metronome and recording all follow, shown in Settings › Sound), and the physical one, recording the key press and the sound together and measuring the gap. As a reference: up to about 20 ms is good for playing; 20–30 ms is fine for an editor but noticeable when playing.

### 7.4 The computer keyboard as a piano

- **Turned on and off with a button** in the transport bar (and Ctrl/Cmd + K), with a visible indicator while it is on.
- **Layout:** A S D F G H J K L for the white keys (C to the next D), W E T Y U O P for the black keys; Z and X move an octave down and up, C and V lower and raise the velocity.
- **Physical keys, not letters:** they are read by position (`KeyA`, `KeyW`…), so it works the same on Spanish, English or French keyboards.
- **While it is on,** those letters play notes and their shortcuts pause: G and H stop zooming (zoom still works with Ctrl/Cmd + wheel). Space, R, Q, the arrows, the number keys and every Ctrl/Cmd shortcut keep working.
- **It records exactly like a MIDI keyboard:** same take, same author (the user), not quantized. The velocity is the one chosen with C and V.
- **Technique:** `keydown` and `keyup` by physical code (`event.code`), ignoring key repeat; the notes take the same path as the MIDI keyboard.

## 8. Interface

- **React and TypeScript** for panels, bars, track headers, history and cards.
- **Piano roll, arrangement and rulers drawn on 2D canvas**, in layers (grid, ghost notes, notes, proposal, cursor).
- **A replica of the song** in the window, kept up to date by the main process's patches. New AI notes fade in briefly ([design.md](design.md), 9).
- **The tokens of [design.md](design.md) as CSS variables,** with the same values in the canvas code, from a single file. IBM Plex Sans and Mono are bundled.
- **Shortcuts from one table** ([piano-roll.md](piano-roll.md), 6.4), with Ctrl on Windows and Cmd on macOS resolved in one place.
- **Interface in Spanish and English,** with the texts in language files (`packages/desktop/src/shared/i18n.ts`).
- **No stolen shortcuts:** in Electron the app controls every key, page zoom included.

## 9. Files

- **The `.fourhands` format:** readable JSON with the song, the signed history, the pending proposals and the plugin states. It carries a format version number; newer versions only add optional fields, so older songs keep opening.
- **Autosave** one second after the last change, writing to a temporary file and renaming it, so a crash never leaves a half-written file. Recent backups are kept.
- **Unsaved songs** go to `Documents/Four Hands/` under a provisional name: nothing is lost for not pressing Save.
- **MIDI** with `midi-file` (MIT), which reads and writes events without interpreting them, markers and meta events included. Markers become sections on import.
- **The demo song** travels with the app and is copied into the songs folder the first time the app opens (Help > Open the demo song opens a fresh copy).
- **User skills** live in `Documents/Four Hands/Skills`, and can be imported from a ZIP.

## 10. Installing

| Step | Windows | macOS |
|---|---|---|
| Installer | `.exe`, per user, with the engine, the sound banks and the demo ([BUILDING.md](../BUILDING.md), 4) | Not built yet |
| Unsigned | SmartScreen warning: "More info > Run anyway" | The first opening has to be allowed in System Settings > Privacy & Security |
| Connecting the AI | "Connect with Claude" button | The same button; not tested yet |
| MIDI keyboard | Detected automatically; without one, the computer keyboard | Same |

## 11. Code

### 11.1 Repository

One repository with four TypeScript packages and the native engine:

| Folder | Contents |
|---|---|
| `packages/core` | The core: model, commands, undo, authorship, proposals, compact format, MIDI, analysis. Pure TypeScript |
| `packages/mcp-tools` | The MCP tool definitions, shared by the bridge and the app |
| `packages/bridge` | The `.mcpb` bridge |
| `packages/desktop` | The Electron app: main process, window, audio |
| `engine` | The native audio engine (C++, JUCE) |
| `skills` | The skills the app serves to the AI |

The repository needs **Node 24** (npm 11); with npm 10 the install fails because of an npm bug. Continuous integration (`.github/workflows/ci.yml`) runs `npm run check` and builds the bridge on Windows, macOS and Linux.

### 11.2 Automated tests

- **Core:** tests for every command, the authorship rule, deviation when moving, conflicts and proposals, and the MIDI round trip of `Dilatacion.mid`.
- **MCP tools:** a simulated MCP client walks the main user journeys against the core, without the interface.
- **End to end:** Playwright drives the real Electron app (`npm run arranque`, `npm run puente`, `npm run mando`, `npm run interaccion`), including a real MCP client talking to the packed bridge.

### 11.3 Tools

TypeScript, React, esbuild, Vitest, Playwright, Electron and `@anthropic-ai/mcpb`, plus CMake and JUCE for the engine. Licences are listed in [THIRD_PARTY_NOTICES.md](../THIRD_PARTY_NOTICES.md).

## 12. How it was built

| Milestone | Contents |
|---|---|
| **S0. Sound and latency test** | A minimal Electron app with SpessaSynth in an AudioWorklet, the computer keyboard as a piano and Web MIDI |
| **S1. Permissions test** | A test bridge to learn how Claude Desktop asks for tool permissions |
| **H1. Core** | Model, commands, undo, authorship, MIDI, `.fourhands`, compact format. Closed when `Dilatacion.mid` went in and out identical |
| **H2. Editing** | Arrangement, piano roll, transport, sound, recording and autosave, with the visual design |
| **H3. The AI's hand** | The complete bridge, reading and writing tools, shared context, several clients |
| **H4. Collaboration** | Interventions, signed history, With / Without, proposal mode, analysis, skills, tempo and key changes, expression curves, MIDI output |
| **S2 → F2.3. Phase 2** | The native engine: VST3 instruments, mixing console, insert effects, buses and sends, and the AI's ears (loudness and spectrum measured per track) ([audio-engine.md](audio-engine.md)) |
| **Installer** | A per-user Windows installer with the engine, the sound banks and the demo, built on CI (version 0.1.0) |
| **F2.4. Export and mixing** | WAV and MP3 export with stems, measuring without playing, a reference track with A/B, automation of the mix (engine, model, the AI's `automate` and lanes in the arrangement) |
| **Mastering effects** | A true-peak limiter, a multiband compressor, stereo width and saturation of Four Hands' own, and the AI's mastering skill |
| **Dynamic tools** | Dynamic EQ bands, a fuller compressor (mix, range, hold, RMS), effects that listen to another track's notes |
| **Real-time engine** | The engine's own sequencer, the tracks on every core, protection against dropouts, latencies kept up to date and the output to choose (P1–P5, [audio-engine.md](audio-engine.md), 11–15) |
| **Next** | To be decided; DAWproject export (P3) and macOS (P4) later. Listening to another track's sound waits for a real case |

## 13. Risks

| Risk | Response |
|---|---|
| Keyboard latency too high | Measure on each system; the engine's audio path is native |
| A plugin crashes or hangs | The engine runs in its own process; the app restarts it and says which plugin brought it down |
| Claude Desktop changes the extension or permission model | The bridge is small and isolated; the installation test is repeated with each version |
| macOS untested | CI on macOS; testers with a Mac |
| Recording from a MIDI keyboard untested with hardware | Virtual MIDI keyboard day to day, automated MIDI tests, testers with keyboards |

## 14. Phase 2

Phase 2 does **not** rewrite the app. Electron and the core stay; a **native audio engine in C++ with JUCE**, in a separate process, hosts VST3 plugins, mixes, measures and (next) exports. The goal is a DAW for composing, without audio recording or audio editing for now. See [audio-engine.md](audio-engine.md).

## 15. Key decisions

| # | Decision | Discarded alternative |
|---|---|---|
| 1 | **Electron** | Browser + Node (Chrome required on macOS, more steps); Tauri (no Web MIDI on macOS) |
| 2 | **The song in the main process**, with the window as a client | The song in the window (the AI would depend on the interface) |
| 3 | **A pure, tested TypeScript core** | Logic spread between interface and server |
| 4 | **960 ticks per quarter; deviation computed, not stored** | Storing the deviation (two truths that can contradict each other) |
| 5 | **A native engine for audio** (JUCE), with SpessaSynth as fallback in the window | Audio only in the browser (no plugins); rewriting the app natively |
| 6 | **Several AI clients**, "connected" and "working" states, **compact text only**, bridge version control | One client; JSON answers |
| 7 | **Tools stay separate;** permissions are grouped by Claude Desktop through annotations | Merging tools to reduce permission prompts |
| 8 | **The computer keyboard as a piano** | Depending on a MIDI keyboard |
| 9 | **No tool composes** | "Smart" variation or harmonization tools inside the app |

## Sources

- [SpessaSynth core (Apache-2.0)](https://github.com/spessasus/spessasynth_core)
- [MuseScore: SoundFonts (MuseScore_General, MIT)](https://musescore.org/en/handbook/soundfonts)
- [WebKit bug 107250: Web MIDI not implemented in Safari](https://bugs.webkit.org/show_bug.cgi?id=107250)
- [Claude: building a desktop extension with MCPB](https://claude.com/docs/connectors/building/mcpb.md)
