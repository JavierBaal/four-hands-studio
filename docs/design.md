# Visual design

The look of Four Hands Studio: character, colour tokens, type, measurements, how notes are drawn, layout, components and motion. Code comments cite this document by section (`docs/design.md, 6.1`), so the numbering is stable.

The tokens live in code in `packages/desktop/src/renderer/theme.ts` and `styles.css`; this document explains them.

---

## 0. How to use this document

1. **Every interface change follows this document.** Colours, type, measurements, note encoding, layout and components come from here; they are not reinvented.
2. **A new screen without a precedent** is built with the same tokens and components, as if it had always been there.
3. **Visual changes are proposed, not slipped in.** A pull request that changes a colour, a font, a measurement or the layout says so, with before and after screenshots, and updates this document.
4. **If something clashes with another document,** this one rules on looks; [piano-roll.md](piano-roll.md) and [mcp.md](mcp.md) rule on behaviour.

---

## 1. Character

**A chamber music room in low light.** Dark wood, scores, a warm lamp. Calm, craft and control: the tool of someone who composes slowly, not a production console.

- **Warm dark.** Greys with a touch of brown, never bluish black or pure black.
- **Sober.** No flashy gradients, no glow, no neon, no colourful icons. Colour is reserved for what means something: who wrote each note, the AI's proposal, recording.
- **Two hands, the same calm.** The user's amber and the AI's blue weigh the same. The AI's blue never looks like a warning or an error: it is the other hand.
- **Describes, never judges.** No visual element marks something as "wrong" (no red error notes, no strikethroughs). "Outside the harmony" is a neutral dot, not an alarm.
- **Its own.** Nothing that recalls Cubase, Logic, Studio One or FL Studio: not their colours, icons or layout. We take behaviour from them, not looks.

---

## 2. Colour

Every colour is a variable (token). The names in the "Variable" column are the ones the code uses.

### 2.1 Surfaces

| Variable | Value | Use |
|---|---|---|
| `--bg-page` | `#171513` | Page background, behind the app |
| `--bg-app` | `#1b1916` | General app background |
| `--bg-bar` | `#211e1a` | Top bar |
| `--bg-panel` | `#201d19` | Piano roll toolbar, side panel, rail |
| `--bg-lane` | `#1e1b18` | Arrangement and velocity lane |
| `--bg-card` | `#24211d` | Cards; the active track's lane in the arrangement |
| `--bg-control` | `#2a2622` | Icon buttons and tools |
| `--bg-control-hover` | `#332e29` | Button on hover |
| `--bg-control-on` | `#3a352f` | Active tool, active menu item |
| `--bg-chip` | `#26231f` | Chips (AI status, recording) |
| `--bg-menu` | `#2a2622` | Context menu |
| `--bg-section` | `#2b2722` | Section blocks on the form ruler |

### 2.2 Borders and lines

| Variable | Value | Use |
|---|---|---|
| `--line` | `#35302a` | Main border between areas |
| `--line-control` | `#3a352f` | Border of buttons, chips and cards |
| `--line-soft` | `#2e2a25` | Thin separators (ruler rows, lists) |
| `--line-strong` | `#4a443c` | Bar lines, strong separators, menu border |
| `--line-on` | `#5a5248` | Border of an active tool or toggle; dashed empty-state button |
| `--line-section-mini` | `#3e3832` | Section separator in the arrangement strip |

### 2.3 Text

| Variable | Value | Use | Contrast on `--bg-app` |
|---|---|---|---|
| `--text` | `#ece6dc` | Main text | 14.1:1 |
| `--text-2` | `#a89f92` | Secondary text, labels, bar numbers | 6.7:1 (5.6:1 on `#2c2824`, the worst background) |
| `--text-on-light` | `#1b1916` | Text on a primary button, a flag or a note | — |

**Links:** `#e3b36a`, on hover `#f0c88a`.

### 2.4 The two hands (authorship)

| Variable | Value | Use |
|---|---|---|
| `--author-user` | `#e3b36a` | Amber: the user's notes and marks ("You") |
| `--author-ai` | `#6f97cc` | Blue: the AI's notes and marks |
| `--author-off` | `#bdb4a6` | Neutral: the pedal lane and curves |

- Distinguishable with red-green colour blindness (amber against blue) and by lightness too: the dark note text contrasts 9.1:1 on amber and 5.8:1 on blue.
- With the authorship layer turned off, notes and velocity bars take **their track's colour** (2.7), and the "You / Claude" legend disappears. Ghost notes are still told apart by their shape (9 px tall, opacity .28).

### 2.5 The AI in the interface

| Variable | Value | Use |
|---|---|---|
| `--ai-surface` | `#1f2430` | Proposal and With / Without bars, the AI's cards in the side panel |
| `--ai-surface-2` | `#1f2633` | "The AI sees" chip, pointing mark, edge notice |
| `--ai-line` | `#33435a` | Border of AI surfaces; "1 pending" badge; active With / Without segment |
| `--ai-line-2` | `#3b4a60` | Border of the With / Without control |
| `--ai-line-btn` | `#4a5a72` | Border of secondary buttons on the proposal bar |
| `--ai-text` | `#c7d6ea` | Text on AI surfaces (10.3:1) |
| `--ai-text-2` | `#a9bbd3` | Secondary text on AI surfaces (7.9:1) |
| `--ai-toggle` | `#5a7fae` | Switch turned on (skills) |

### 2.6 Pending proposal

| Variable | Value | Use |
|---|---|---|
| `--proposal-line` | `#9cc0ee` | 1.5 px dashed outline |
| `--proposal-fill` | `rgba(111,151,204,.22)` | Translucent fill of a proposed note (`.20` in the arrangement) |

A proposal is recognized **by its shape** (dashed outline and translucent fill), never by colour alone.

### 2.7 Tracks

A closed palette of ten named tones, used in the arrangement, track chips, ghost notes and notes with authorship off. They have body but do not compete with the two author colours: **no amber and no blue**. Each track stores its colour (`Track.color`, the index in this table) and keeps it when reordered; a new track takes the first one no other track uses. It is chosen in the track menu or the Track tab, and the AI sets it by name (English or Spanish).

| # | Name | Spanish | Value |
|---|---|---|---|
| 0 | lavender | lavanda | `#aea8e3` |
| 1 | sand | arena | `#c3ae79` |
| 2 | sage | salvia | `#79bea0` |
| 3 | clay | arcilla | `#d18b79` |
| 4 | slate | pizarra | `#7f9cb3` |
| 5 | stone | piedra | `#888674` |
| 6 | plum | ciruela | `#a57596` |
| 7 | moss | musgo | `#7e9159` |
| 8 | water | agua | `#53bcb9` |
| 9 | heather | brezo | `#b58b96` |

- **Checked with colour-blindness simulators:** any pair is at least 5.5 apart (CIEDE2000) with deuteranopia, protanopia and tritanopia. Sand and slate are less saturated so they stay away from amber and blue.
- **The colour has surface in the arrangement:** each part of the track (section 7, «Parts», 16/12/2026; before, a faint block in each section where the track played) has a body of the track's colour at .16 and a frame of it; and in the header, a 4 px vertical bar.
- The dark note text (`#1b1916`) contrasts at least 4.7:1 on all of them.
- The order never changes (files store the index): a new colour goes at the end. No free colour picker for now.

### 2.8 Other colours with a function

| Variable | Value | Use |
|---|---|---|
| `--rec` | `#d77a6a` | Recording: the dot of the button and of the "Recording" chip (the only red in the interface); also "Remove track" |
| `--flag` | `#d9c9a3` | Library card state "weak" |
| `--loop` | `#7fa196` | Loop band on the bar ruler (opacity .7) and loop icon; MIDI output "sending" |
| `--viewport` | `#cfc6b8` | Rectangle of the visible area in the arrangement, filled `rgba(236,230,220,.05)` |
| `--playhead` | `#ece6dc` | Playback cursor, 2 px, opacity .85; the start point's mark (a 9 × 6 px triangle pointing down at the foot of the bar ruler and of the arrangement's strip, opacity .85, in a 12 px grab with the `ew-resize` pointer; 13/12/2026, `bocetos/propuestas/punto_inicio_antes_despues.png`) |
| `--select-band` | `rgba(111,151,204,.08)` with dashed `#6f97cc` edges | Time selection band |
| `--select-note` | 2 px ring `#ece6dc` | Selected note |
| `--ai-off` | `#6b645b` | "AI not connected" dot |
| `--warn-surface` | `#2a2420` with border `#5a4a36` | Out-of-date proposal (warm, not red) |
| `--meter` | `#7fa196` | Level meters in the mixing console |
| `--meter-peak` | `#ece6dc` | Peak hold on the meters |
| `--clip` | `#d9a35a` | Clipping (no red) |
| `--keyswitch` | `#c9826f` | Articulation keys on the piano roll keyboard and library cards |
| `--key-out-of-range` | `rgba(23,21,19,.62)` | Cover over the keys outside a library's range |

### 2.9 Grid and keyboard

| Element | Value |
|---|---|
| White-key row | `#25221e` |
| Black-key row | `#1d1a17` |
| Line under each C | 1 px `#3a352f` |
| Beat line | 1 px `#2f2b26` |
| Bar line | 1 px `#4a443c` |
| White key | `#d6cfc3`, separator `#b9b1a3`, name `#2a2622` |
| Black key | `#2c2824`, separator `#1b1916`; shorter (leaves 24 px on the right) |

Hierarchy: bar stronger than beat, beat stronger than subdivision. The grid reads from the corner of the eye without competing with the notes.

---

## 3. Type

- **IBM Plex Sans** (400, 500, 600) for the whole interface.
- **IBM Plex Mono** (400, 500) with tabular figures (`font-variant-numeric: tabular-nums`) for positions, tempo, bar numbers, shortcuts and MCP tool names.
- Both under the SIL Open Font Licence, bundled with the app (never loaded from a web font service).

| Use | Size | Weight | Notes |
|---|---|---|---|
| Base | 13 px | 400 | Line height 1.35 |
| Song title | 15 px | 600 | Centred in the top bar |
| Card title ("Connect your AI") | 17 px | 600 | |
| Field value (position, tempo…) | 14 px | 400 | Mono for figures |
| Secondary, metadata, chords | 12 px | 400 | |
| Section and ruler labels | 11 px | 400–500 | UPPERCASE, letter spacing .04–.05em, `--text-2` |
| Note name inside a note | 10 px | 400 | Only if the note is at least a half note long |
| C name on the keyboard | 10 px | 400 | C4, C5, C6 (or Do4, Do5…) |

**Never below 10 px**, and below 11 px only inside notes and keys. Interface scale adjustable from 90 % to 150 %.

---

## 4. Measurements, radii and spacing

| Element | Measurement |
|---|---|
| Top bar | 52 px minimum height, padding 8 × 16 |
| Icon button (transport, panel, rail) | 36 × 36, radius 8 |
| Piano roll tool and toggle | 32 px tall, radius 7 |
| Proposal bar button | 36 px tall, radius 8 |
| Main button of "Connect with Claude" | 44 px tall, full width, radius 8 |
| Chip | full radius, padding 6 × 12, 8 px dot |
| Card | radius 10, padding 12 |
| Floating card, dialog | radius 12–14 |
| Context menu | 280 px, radius 10, 32 px rows |
| Track header (arrangement) | 196 px wide by default (dragged from 140 to 480): name, sound line, volume and pan |
| Dividers | Between arrangement and piano roll, between headers and lanes, and at the side panel's edge. An invisible 6 px grab over the edge that lights up in `--line-on` on hover or drag; double-click returns to the default; they are remembered. When the tracks do not fit, the arrangement scrolls with a thin `--line-strong` bar and the section strip stays fixed at the top, and the piano roll keeps room for notes |
| Track lane (arrangement) | 54 px |
| Volume and pan slider | 12 px tall: 2 px rail `--line-strong`, filled part `--text-2`, 8 px knob `--text`; pan 34 px and filled from the centre; value in Mono 10 px `--text-2` |
| Arrangement section strip | 22 px |
| Ruler label and keyboard column | 72 px |
| Ruler row (Form, Notes, Tempo, Key, Harmony, Bar) | 24 px |
| Piano roll row | 15 px by default; with vertical zoom, 12, 15, 18, 21 or 24 px. A note is the row minus 2 px, a ghost 60 %, and the note name goes to 11 px from 18 and to 12 px from 21 |
| Note | 13 px tall, radius 3 |
| Ghost note | 9 px tall, radius 2 |
| Velocity lane | 64 px (bars up to 56 px, 4 px wide) |
| Side panel | 288 px by default (dragged from 260 to 520), padding 16, 20 px between blocks |
| Icon rail (folded panel) | 48 px |
| Track M and S buttons | 22 × 20, radius 4 |
| Click targets | at least 24 × 24 px |
| Scrollbars | 10 px, 6 px thumb in `--line-strong` (`--line-on` on hover), rounded, no arrows, transparent track |

Spacing in multiples of 2 and 4 (4, 6, 8, 10, 12, 16, 20). Shadows only on floating elements (menu, cards): `0 12–16px 32–40px rgba(0,0,0,.45)`.

---

## 5. How each note looks

One visual channel for each thing:

| What | How |
|---|---|
| **Yours** | Amber fill `#e3b36a` |
| **The AI's** | Blue fill `#6f97cc` |
| **Authorship off** | Its track's colour (2.7) |
| **Pending proposal** | 1.5 px dashed outline `#9cc0ee`, fill `rgba(111,151,204,.22)`, text `#c7d6ea` |
| **Selected** | 2 px ring `#ece6dc` |
| **Velocity** | Note opacity = 0.55 + 0.45 × v/127; a bar in the lane v/127 × 56 px tall, in the author's colour |
| **Outside the harmony** (optional aid) | A 6 px `#1b1916` dot inside the note, on the right |
| **Ghost** (another track) | 9 px tall, its track's colour, opacity .2–.4 |
| **Just written by the AI** | A short fade-in (respects "reduce motion") |

In the piano roll, with authorship visible, **notes are not coloured by track:** only one track is edited, so colour is kept for authorship. In the arrangement: track colour.

**Note tooltip:** resting the mouse 350 ms on a note shows a label with the menu tokens (`--bg-menu`, border `--line-strong`, radius 6, 12 px) giving pitch, velocity and duration in a musician's words: "E5 · velocity 80 · dotted quarter" (or "≈ half" when close to a note value).

---

## 6. Layout

### 6.1 Full screen

Top to bottom, left to right:

1. **Top bar:** transport (back to start, play, stop, loop, record, computer keyboard as piano) · Position · Tempo · Meter · Key · centred title · save state and engine load · settings · AI status chip on the right (connected, reading the song, measuring the mix while the engine renders without playing: same chip and busy dot, approved with the measuring, 08/12/2026, `bocetos/propuestas/medir_chip_*.png`).
2. **Arrangement:** track headers (colour bar, name, sound, M, S, volume, pan) on the left; section strip on top (also the arrangement's ruler: the start point's mark, and a click or drag places it); one lane per track with miniature notes; rectangle of the piano roll's visible area. The active track in bold on `--bg-card`.
3. **Piano roll toolbar:** Mix button (to the console) · track name and sound · Arrow 1, Pencil 2, Eraser 3, Zoom 4 · Grid 1/8 N · Authorship · Scale · "You / Claude" legend (only with authorship visible) · "The AI sees: …" chip on the right.
4. **Rulers, aligned with the piano roll:** Form (sections), Notes (annotations, only if there are any), Tempo and Key (only if the song changes them), Harmony (one chord per bar), Bar (numbers, loop band and the start point's mark).
5. **Piano roll:** keyboard on the left with the C names; grid; notes; ghosts; selection band; cursor.
6. **Lanes:** Velocity · Pedal · Expression · Modulation, as tabs.
7. **Side panel** on the right, foldable, with three tabs: **Track** (colour, sound, where it plays, library card, mix), **Sounds** (the sound browser) and **AI** (concept, what the AI sees, what the AI has written, history, active skills).
8. **The AI's bar** at the bottom, full width: "Claude is writing…", the last intervention's With / Without, or a pending proposal.

The **mixing console** takes the piano roll's place (F3, back with F2): a strip per track and bus with inserts, sends, output, pan, M and S, fader with meter, and the master fixed on the right.

### 6.2 Folded side panel

The panel disappears and a 48 px **rail** of icons remains. The piano roll gains the width.

### 6.3 Compact layout, below 1000 px

Meant for half a screen next to Claude Desktop (for example Claude at 420 px and Four Hands at 880 px). Triggered by a container query on the app's width, not the window's:

- Side panel opens over the piano roll, with icon-only tabs.
- 44 px track headers with only the colour; 14 px lanes; sections without text.
- 56 px keyboard column; ruler labels hidden.
- The title, save state, key and authorship legend are hidden.
- The piano roll toolbar wraps onto two lines if needed.

### 6.4 First time

The first time, the app opens a copy of the demo song. A song without sections, harmony or concept shows each ruler's **empty state** (a line that explains and a dashed button: "Add section", "Write chords", "Write the concept"), and the AI chip says how to connect it.

---

## 7. Components

| Component | Look |
|---|---|
| **AI status chip** | A chip with a dot: grey `#6b645b` not connected (it is a button that explains how to connect), blue `#6f97cc` connected, light blue `#9cc0ee` reading or writing (with "Go there"). The name comes from the AI client |
| **Proposal bar** | `--ai-surface` background, top border `--ai-line`. "**Claude's proposal** · description" and metadata in `--ai-text-2`. With / Without segmented control. Primary button Accept and secondary Discard |
| **With / Without bar** | The same bar for the last intervention, already in the song: With / Without (B), Undo, and × to hide it |
| **Out-of-date proposal** | The same bar in warm (`#2a2420`, border `#5a4a36`) with an explanation and only Discard |
| **AI writing** | The AI's bar with "Claude is writing · …", a note counter and "Close intervention" |
| **Context menu** | Background `#2a2622`, border `#4a443c`, radius 10, shadow. Groups separated by lines; shortcuts in mono on the right. Never deletes on opening |
| **Pointing** | A floating label in `--ai-surface-2` with a `#6f97cc` border: "Claude points you to bar 23: … Go". Does not move the view |
| **Edge notice** | A tab stuck to the right edge, "Claude is writing here →", when the AI writes outside the visible area (mirrored on the left when before it) |
| **Recording chip** | `#d77a6a` dot, "Recording on Piano · count-in 2… 1…", next to "Metronome" |
| **Annotation** | On the Notes ruler, between Form and Harmony: a box spanning its bars, `--bg-section` background, 3 px left border in its author's colour, 11 px text with ellipsis and a thin line below to its end. Up to three 20 px lanes that do not overlap; the rest in a "+N" chip |
| **Concept card** | At the top of the AI tab. Empty: text in `--text-2` and a dashed "Write the concept" button. Written: a `--bg-card` card with 13 px text and, below, its author's dot, "Claude's" or "yours", and "Edit" |
| **History** | A box of about six entries with its own scroll. The current step has a border and "you are here"; clicking a step of the session goes back to right after it and later steps turn grey until a new change discards them |
| **Settings** | A centred 780 × 600 px card with the sections on the left (Your AI, Sounds, Plugins, MIDI output…) and the content on the right. Folders starts with "Your name" (the artist of exported files). **Sounds** starts with "Audio output" (P5, approved by Fran on 15/12/2026, `bocetos/propuestas/salida_audio_*.png`): label and select rows as the MIDI output's (`.outrow`, label 72 px in `--text-2`, select 32 px high on `--bg-control`) for the output ("Whatever Windows uses · …" first), the three modes as radio rows (`.expopt`: Shared · recommended, Shared, faster, Exclusive, each with its `.expm`), the buffer and the rate (disabled, in `--text-2`, where Windows sets them), a red-dot line when the chosen output did not open and a status line with how far behind what is heard goes and why. Then "Playback" (P2, approved by Fran on 14/12/2026, `bocetos/propuestas/proteccion_cortes_*.png`): "Protection against dropouts" in bold with a `--text-2` hint, then the four levels as the export card's radio rows (`.expopt`, 6 px apart, inset 12 px: Off with "no delay, as before", Low +25 ms, Medium · recommended +60 ms, High +120 ms, the ms in `.expm`), a hint that the keyboard carries the delay too, and, with the engine running, a status line with how many cores it shares the tracks between. No text names another program |
| **Export audio** | A centred 440 px card (radius 14) over the same veil as Settings: What (whole song or loop, with bars and length in mono), Format (WAV with its quality as a small segmented control, MP3), Title and Artist, Where with "Change…", and one neutral note. While exporting, a 6 px `--author-user` bar and the steps; when done, the files, two cards with LUFS and dBTP in 22 px mono, a reference line and "Show in folder" as the primary button. Approved by Fran on 24/11/2026 (`bocetos/propuestas/exportar_audio.png`). **Stems** (approved by Fran on 04/12/2026, `bocetos/propuestas/exportar_stems_*.png`): a section "Separately" after What, with the Stems tick as a column like WAV's. Ticked, it opens (26 px in) the shortcuts By groups and By tracks (28 px buttons), a list of tracks and one of buses (28 px rows, 176 px high with their own scroll, on `--bg-app`), each row with its tick, an 8 px colour chip, the name and where it goes ("→ Strings"), All and None for each list, "Also include the mix", and a note whose dot is `--meter` when the stems add up to the mix and `--author-user` when they do not, with the reason. With stems, the MP3 says "the mix only". When done, the stems' folder and each file with its LUFS and peak, and the sum check |
| **Reference track** | Approved by Fran on 09/12/2026 (`bocetos/propuestas/referencia_*.png`). In the console, a 120 px strip before the Master on `--bg-panel` with a dashed `--line-on` border (solid `--text` while it sounds): the reference's name (12 px, two lines at most) and "Change…", its LUFS, range and true peak in 11 px mono, "Outside the mix", a 32 px A/B button ("You hear your mix" / "You hear the reference") and the "Match loudness" tick. Without one, a short text and a dashed "Add reference…". In the top bar, a "Ref" text button after the transport, filled `--text` while the reference sounds; Shift+R does the same. "Your references" is a 560 px card like Settings: each reference with its name, path, LUFS, "default" pill for new songs and remove; dropping audio files on the window adds them. There is no meter for the reference yet: the Master's meters show the mix |
| **Audio tracks** | Approved by Fran on 17/12/2026 (`ESTUDIO_PISTAS_AUDIO.md`, 10; `bocetos/propuestas/audio_*.png`). A clip is a part (above) whose body shows its **waveform** in the track's colour at .85, mirrored around a 1 px middle line at .43, one column per pixel, from the file's peaks (one byte per 10 ms, square-root scale); while an edge moves, the box shows the stretch of the file it would play, and a dragged clip's silhouette carries its waveform at .6. **Header:** a waveform icon and «Audio · N trozos» where MIDI tracks say their instrument. **Dropping files:** the track (or the place under the tracks) lights as for sounds; while the files are prepared, a silhouette of four bars per file with its name, a 2 px bar of progress at the bottom and a label «Preparando… N %»; under the tracks, a row each with a header «Pista de audio nueva». **Track card:** «Fuente: Audio» with the clips (name 600; file · length in `--text-2`; «Mostrar en la carpeta»), a check «Ver sobre el piano roll» and «Añadir audio…». **Over the piano roll:** each audio track marked so, a 36 px row under Armonía, its label in the track's colour, its clips' waveforms on a body of the track's colour at .12, lined up with the bars. **Active audio track:** the roll's grid under a veil of `--bg-app` at .86 with a note in the middle (title 14 px 600 in `--text`, body 13 px in `--text-2`, max 440 px) |
| **Clip fades, clip volume and Repeat…** | Approved by Fran on 23/12/2026 (`ESTUDIO_PISTAS_AUDIO.md`, 15; `bocetos/propuestas/fundidos_*.png`). **Handles** (`roll/clip-grips.ts`), on the chosen clips and the one under the mouse: a 9 px disc in each top corner of the wave, 9 px in from the edge or where its fade ends, and an 18 × 7 px pill in the middle, 0 dB at half height; `--select-note` with a 1.5 px dark ring. The one under the mouse or being dragged, 11 px and in `--author-user`, with its value on a label under the clip («Entrada: 4,0 s», «+4,5 dB»). None in a wave under 16 px tall or 30 px wide; the volume's from 60 px. Pointer: `ew-resize` on the fades, `ns-resize` on the volume. **Always in sight:** the fades' curve, 1.5 px in `--select-note` (1 px at .55 when the clip is not chosen) with what it takes away in shade; the wave as tall as it sounds; and the volume after the clip's name («Voz guía  ·  +4,5 dB»). A dashed line marks the volume while the clip shows its handles. **Track card,** first in «Trozo elegido»: «Volumen del trozo» (dB), «Fundido de entrada» and «Fundido de salida» (s), 52 px fields; clips that differ show «varios». **«Repetir…»** in the menu under «Duplicar»: a card in the quantize dialog's frame with «Veces más», «−», a 46 px field and «+», «Ocupará los compases 1–16.», «Cancelar» and «Repetir» (primary); while it is open the copies show as the silhouettes of parts being copied |
| **Audio backwards** | Approved by Fran on 25/12/2026 (`ESTUDIO_EFECTOS_FX.md`; `bocetos/propuestas/invertir_audio_*`). **In the clip's menu,** after «Repetir…» and only on audio: «Invertir», with its key I, and «Copia al revés delante», disabled when no chosen clip has room before it. **On the clip:** its waveform turned round and «al revés» last in its name line («Plato  ·  +4,5 dB  ·  al revés»). **Track card,** in «Trozo elegido»: the check «Al revés» after the fades, under a 1 px line in `--line` and with another before «Tempo original»; half-set when the chosen clips differ. While its copy is made it shows «Ajustando… N %» like any other, usually too briefly to be read |
| **Clips at the song's tempo and key** | Approved by Fran on 23/12/2026 (`ESTUDIO_PISTAS_AUDIO.md`, 14.3; `bocetos/propuestas/tempo_*.png`). **Track card,** after the clips: «Trozo elegido» (or «N trozos elegidos»; with one clip on the track, that one), a card with the name, «Tempo original» with a 52 px field, «÷2» and «×2», and under them where the tempo comes from, 11.5 px in `--text-2` («detectado», «del nombre», «puesto por ti», «puesto por Claude», «el de la canción»); then the check «Seguir el tempo» and, when on, what it does («De 106 a 90 BPM: un 15 % más lento.»), 12 px in `--text-2`. Under a 1 px line in `--line`, the same for the key: «Tonalidad original» with a list of the keys, where it comes from, the check «Ajustar a la tonalidad» and what it does («De Si menor a La menor: −2 semitonos.»; to the relative, «De Mi mayor a Fa mayor, que tiene las notas de Re menor: +1 semitono.»); and under another line «Semitonos a mano» with «−», the number and «+», and «+5 en total» when both count. Clips that differ show «varios» and a half-set check. **On the clip:** after its name, «106 → 90 BPM» while it is stretched and «−2» while it is moved («106 → 90 BPM  ·  −2»); while it is being adjusted, the bar and label of files being prepared, «Ajustando… N %». **Exporting** meanwhile: the window's warning note, and it goes on by itself |
| **Notes of a voice** | Approved by Fran on 21/12/2026 (`ESTUDIO_PISTAS_AUDIO.md`, 12.5; `bocetos/propuestas/notas_*.png`). **Clip menu:** «Sacar notas de la voz» after «Mostrar en la carpeta», only with one audio clip chosen. **The model's window** (the first time): the export window's frame (`.expdlg`), title «Sacar notas de la voz», a paragraph in the dialog's text (`.exptext`) with the size, a hint in `--text-2` with where it is kept, «Ahora no» and «Descargar» (primary); downloading, «Descargando… X de Y» over the export's 6 px progress bar and «Cancelar»; a failed download, the export's warning note (`.expnote.warn`). **While reading:** on the clip itself, a 2 px bar in the track's colour at its foot and the label «Sacando notas… N %», as files being prepared. **Done:** a MIDI track right under the voice, «‹clip› · notas», with a choir, active |
| **Notes of an instrument** | Approved by Fran on 22/12/2026 (`ESTUDIO_PISTAS_AUDIO.md`, 13.6; `bocetos/propuestas/instrumento_*.png`). As the notes of a voice, with «Sacar notas del instrumento» right under it in the menu and in the window's title, its own paragraph and size (112 MB). **Done:** a MIDI track per instrument heard, one after another under the audio, «‹clip› · ‹instrument›» («Piano-Sample · Piano»), each with its sound and velocities; the first one active. When the AI asked for it, the clip shows the same progress and nothing else changes in the view |
| **Duplicate a track** | Approved by Fran on 28/12/2026 (`bocetos/propuestas/duplicar_*.png`). In the track's menu, between «Cambiar nombre» and «Subir», with a separator on each side: «Duplicar pista» (empty) and «Duplicar con sus notas» («con su audio» in an audio track). The copy goes right under, active, with the next free colour and the name with a number («Piano 2»); neither muted nor soloed |
| **Parts** | Approved by Fran on 16/12/2026 (`ESTUDIO_EDICION_ARREGLO.md`, 9; `bocetos/propuestas/partes_*.png`). In the arrangement, each phrase of a track is a part in place of the old colour block: radius 3, body in the track's colour at .16, a 14 px band on top at .32 with its name (10.5 px semibold, `--text` at .82, clipped), a 1 px frame of the track's colour at .6, and the notes in miniature under the band. **Selected:** body .30, band .55, a 1.5 px frame in `--select-note` and the name in `--text`. **Dragged:** the original at .35 (not with Alt) and a silhouette where it lands, with a dashed 1.5 px frame and a label in mono on `--bg-menu` (bar.beat · track, "+ " when copying). **Scissors** (tool 5, the fifth icon of the toolbar, two rings and two blades): a dashed 1 px line in `--select-note` where it would cut, with its bar.beat label. Pointer: `grab` on a part, `ew-resize` on its edges (5 px), `crosshair` with the scissors. **Renaming:** the field on its band (11 px). **In the piano roll:** a 1 px line in `--line-on` where each part of the track starts and ends, and its name in a label at the top (11 px semibold in `--text-2`, on `--bg-card` with a 1 px border of the track's colour, radius 4, 18 px tall) |
| **Automation lanes** | Approved by Fran on 09/12/2026 (`ESTUDIO_AUTOMATIZACION.md`, 9.1). Under their track in the arrangement, only the lanes that hold something: 34 px by default, 34–160 px by dragging the bottom edge (double click for the normal height). Header on `--bg-app` with the lane's name and its value at the cursor in mono; the band holds the line (1.5 px, the track's colour, master in `--author-off`), a 12 % fill below it and a 2.5 px dot per change; the chosen point gets the selected note's ring. From 60 px, faint scale lines with their values on the right. "+ Automatizar" (dashed, 24 px) ends the track's lanes and offers what else can be automated (effect parameters of plugins: ask your AI, for now). A track with lanes shows an "A n" badge that opens them; they never open by themselves when the AI writes ("Go" in "What the AI has written" opens them). Below the tracks, a "Buses" header (folded, only automated buses show) and the Master row. Arrow adds and drags points, pencil draws, eraser removes; Supr deletes the chosen point; right click offers, never deletes; double click types a value. The fader and pan show the automated value, and moving them shifts the whole curve |
| **Mastering effect windows** | Approved by Fran on 09/12/2026 (`ESTUDIO_EFECTOS_MASTER.md`, 6; `bocetos/propuestas/master_*.png`), in the effect window's frame. **Multiband:** a 760 × 120 px spectrum (`--bg-lane`) split by the crossovers, white 1.5 px lines dragged sideways, each with its value in mono at the top; each band a quiet region with its name, and how much it reduces now hanging from the top in `--rec` at 55 %. Below, a column per band (`--bg-app` cards like the EQ's bands): name, S (solo) and B (bypass) letters, a 6 px reduction bar, and threshold, ratio, attack, release and gain as typed values. A foot row with «4 bandas» and «Salida». **Stereo width:** the same spectrum with each band's width filled from the bottom (100 % at half height); per band a fader with «mono · 100 % · 200 %» under it; «Mono por debajo» and «Hasta». **Saturation:** its 180 px input-to-output curve, a Cinta / Válvula segmented control, drive, tone, mix and output rows, and «Volumen igualado». **Limiter:** as before, its ceiling in dBTP |
| **Dynamic EQ and detector** | Approved by Fran on 10/12/2026 (`ESTUDIO_DINAMICAS.md`, 6; `bocetos/propuestas/dinamicas_*.png`). In the EQ, each gain band's head has a «D» button (mono, like «on»); a dynamic band draws a second point, a 9 px diamond outlined in `--text` at its gain plus its range, dragged up and down, and the area between the curve and where the range takes it shaded (`rgba(127,161,150,0.30)`) under a dashed `--text-2` line; while it plays, where it is now in `--rec`. Under the band's values: «Rango» with a 6 px bar from the middle (range in `--line-strong`, now in `--rec`), «Auto» toggle, threshold, attack and release by hand when Auto is off, a Banda / Libre segmented control and its «Desde» / «Hasta». **Detector bar** at the top of the compressor and of an EQ with dynamic bands: «Detector» and a select (its own input, or «Notas de» a track), with «se anticipa a las notas» beside it. The compressor's rows add «Mezcla», «Rango», «Retención» and «Medida» Pico / RMS. In the console, a slot that listens to another track ends with «←» (10 px, `--text-2`; its tooltip names the track: the 19 px slot has no room for the name) |
| **Samples** (30/12/2026) | The third face of the sound browser. Rows of 48 px: play, name, a 96 × 14 waveform in `--text-2`, tempo and key, and the star; what was worked out by listening, in italics with «~». Under the list, apart by a soft line, the sample being heard: its waveform at 44 px, what was already heard in the user's colour, *Loop* and *With the song* as toggles, tempo and key as switches with what changes («60 → **72**»), and semitones and volume as steppers. Folders on a screen of their own, each in a card. **Tags** (sketch approved by Fran on 30/12/2026), only when some sample has them: a pill that opens a panel over the list with a search, a tick and a count for each; the chosen ones stay as pills with «×»; under the waveform, those of the sample being heard, underlined, filter by a click |
| **Sampler** (30/12/2026) | Sketch approved by Fran on 30/12/2026. Only on a track that plays through one: *Notes* and *Sampler* as two buttons where the piano roll's tools begin, and its tab in the place of the piano roll. **Head:** the sound's name (15 px, 600) and its length, «Tocar con el teclado» and the three modes in one piece of 32 px, the chosen one filled with the track's colour; under it, one line saying what the mode does. **Waveform:** on `--bg-card`, radius 10, it takes the height that is left (100 px at least); what plays in the track's colour and the rest in `--author-off`; Start and End as lines of 2 px with 24 px to grab; slices numbered, a press plays one; the loop's window with a 2 px edge in the track's colour, dragged along. A line follows what is heard. **Controls:** name, value in monospace and a slider, 128 px at least; double click takes one back to rest; the note with − and +, «~» if it was heard. **Keys:** two octaves, 92 px; a 5 px band of the track's colour on the sound's own note; in slices, the number on its key and the silent ones at 35 %. **Empty:** a dashed box that says what to do, and two buttons. All of it takes a sound let go of over it |
| **Sound browser** | Search, filters as pills, groups by category with counts, rows with origin icon, name, maker or bank and a star for favourites |
| **Transitions track** | Approved by Fran on 25/12/2026 (FX2; `bocetos/propuestas/transiciones_pianoroll.png`). The piano roll of Four Hands' own transitions uses what library cards already draw: every key of the kit with its short name and `--keyswitch` mark, the rest of the keyboard dimmed. Its notes say the transition's name where others say their pitch. The Track tab has no "Open window" button and no library card: it has neither |
| **Curves window** | Approved by Fran on 25/12/2026 (FX4; `bocetos/propuestas/editor_curvas_boceto.html`). 760 px like the EQ, and its height does not change with the curve chosen. From top to bottom: what starts the curves (the song or the notes of a track, and then «Repeats»); a card per curve in one row, in the order of the signal (Time, Bits, Distortion, Filter, Noise, Volume, Width, Pan), with its name, its drawing and its length one under the other, dashed when empty; the tools (arrow 1, pencil 2, eraser 3, length, grid, flip both ways, ×2, ready-made curves); the curve, 248 px tall on `--bg-lane`; the point chosen (place and value, typed with a click, and the shape of the way to the next, with its bend or times); the bands it acts on; and its parameters in three columns. **The bands** (approved on 25/12/2026, FX5; `bocetos/propuestas/curvas_distorsion_boceto.html`): a 30 px strip along the frequencies with the lows, the mids and the highs, lit in the track's colour at 26 % where the curve acts. A click turns one on or off (turning the last one off lights them all); the two cuts are small `--bg-control` tags with their frequency, dragged, or typed with a click. For the noise the strip says «Listens to» instead of «Acts on». The characters of the distortion are buttons with how each one bends a wave. **Width and pan** (the eight cards, approved on 25/12/2026, FX5; `bocetos/propuestas/curvas_bits_ruido_boceto.html`): their middle is the sound as it came, and a point dragged near it stays there (Alt: it does not). Behind the pan, the right is drawn over the middle and the left under it; behind the width, only what is at the sides. The curve is a 1.75 px `--text` line; points 5.5 px on `--bg-control-on` with a `--text` border, the chosen one 7 px and filled; a hollow 3.5 px point bends each stretch. Behind it, what comes in (`--text-2` at 10 %) and what leaves (the track's colour at 30 %), on a square root scale. The playhead line carries a dot in the track's colour on the curve. **Gestures:** a click on the empty lane adds a point (Alt: off the grid), dragging moves it between its neighbours, the pencil (or Ctrl) paints flat cells in steps of 5 % and leaves what is around as it was, the eraser and Supr take points away. Each gesture is heard as it goes and is one undo step. 1, 2, 3 and Supr belong to this window while the last click was in it |
| **Automated in an effect** | Approved by Fran on 25/12/2026 (`bocetos/propuestas/aviso_automatizacion.png`). While a lane moves a parameter of an effect, its control does nothing, so the window says it: a row under the title on `--bg-app`, with the console's «A», which parameter it is and its value at the cursor (or where it plays), and two buttons, to show the lane and to take it away. One row per lane, in every one of Four Hands' own effects |
| **Automating by hand** | Approved by Fran on 30/12/2026 (`bocetos/propuestas/automatizar_a_mano_boceto.html`). **«A» on every header** (tracks, buses, Master): dashed and without a number when nothing is automated, it opens the list; with a number, as before. **The list** (`AutomatePicker.tsx`): 360 px, menu tokens, a search on top and groups that fold: the channel, each effect, the instrument. Four Hands' own open, plugins folded with how many parameters they have; the last control moved in a plugin's window comes first; what has a lane carries the «A» and takes you to it. Also from «Automatizar…» in the track's, bus's and effect's menus, the header of an effect's window, «+ Automatizar» under the lanes and right click on a console fader. **In an effect's window,** an 18 px «A» beside each control, dashed, with the mouse over its row; solid if it has a lane; right click on a control or a value offers the same. **A new lane** starts with one point at the value the control had, its header lights up 1.8 s (`--bg-control-on`) and it says «Clic en el carril para añadir un punto» until it has two. **Over a plugin's window,** a 38 px strip ([audio-engine.md](audio-engine.md), 3.1) |
| **Frozen tracks** | Approved by Fran on 30/12/2026 (`bocetos/propuestas/congelar_pistas_boceto.html`). **Header:** a snowflake lit like an M or S takes the place of the plugin's window button (its plugin is not in the engine) and unfreezes with a click; in the place of the sound, «Congelada con sus efectos» or «Congelada, efectos fuera», and while it renders «Congelando» with a 3 px bar. When it no longer fits (another tempo, a missing file) both turn `--clip` and the line freezes it again; the header is 198 px, so it says «Otro tempo: recongelar» and the tooltip says it whole. **Parts:** dashed edge, fill at 7 %, the wave at 70 % and the notes at 30 %. **Piano roll:** a 36 px bar on `--bg-card` with the snowflake, why it is not edited and «Descongelar»; it lights up 1.2 s and changes its words when someone tries. Notes in `--author-off` at 45 %. **Console:** its effects at 45 %. **«Congelar varias pistas»:** 500 px, the tracks from the one that gives the engine most work in the last playback to the least (6 px bar in the track's colour, % of all the work), the first three ticked, «Dejar los efectos fuera», and what it would take off. Before there is a playback, no bars and none ticked |
| **Library card** | In the Track tab, for plugin tracks: what the library responds to (states with a 7 px dot), its range, articulations as small chips with a `--keyswitch` mark, and who filled it and why |
| **Mixing console strip** | Colour strip, inserts, sends (bus name over a 4 px level bar; outlined only when pre-fader), output button, pan, M and S, fader with meter and scale (−24 to +6 dB takes the top 70 %), dB, name and sound |
| **Empty ruler state** | Secondary text explaining what is missing and a 24 px button with a dashed `#5a5248` border |

**Primary button:** background `#ece6dc`, text `#1b1916`, weight 600. One per area at most. **Secondary button:** transparent with a border. **Active tool:** background `#3a352f`, border `#5a5248`. **Active toggle:** background `#2f2a25`, border `#5a5248`, main text (off: secondary text).

---

## 8. Icons

- Line SVG icons, 1.4–1.5 px stroke, rounded caps and joins, 16 × 16 inside 36 px buttons.
- Icon colour: `--text`, except those with a function: loop in `--loop`, record with a filled `--rec` circle, AI icons in `--ai-text` or `--proposal-line`.
- **No emoji** anywhere in the interface.
- Important actions carry text (Accept, Add track…). The piano roll tools (arrow, pencil, eraser, zoom) are icons with their key next to them, and the pencil and eraser are also the cursor. Icon-only buttons have `aria-label` and `title`.
- Our own icons or a freely licensed set; never another DAW's.

---

## 9. Motion

- Minimal and functional: a short fade-in for the AI's new notes, a smooth playback cursor.
- **Nothing jumps:** notes follow the mouse when dragged, with their grid place shown as a silhouette, and land on it in about 110 ms on release; the wheel, zoom, arrangement jumps, back to start and the page turn during playback glide (ease-out, 180–260 ms).
- Nothing blinks, nothing bounces. The system's "reduce motion" is respected.
- Opening and folding the panel may be animated (≤ 150 ms) or not; it never moves the piano roll's view.

---

## 10. Accessibility

- Text contrast at least 4.5:1 (checked in section 2).
- Authorship distinguishable with red-green colour blindness and by lightness; proposals by shape.
- Click targets at least 24 × 24 px.
- No pure white on pure black.
- ARIA roles only on real controls (`button`, `aria-pressed`, `role="switch"` on switches that are buttons).
- Note names configurable (C D E or Do Re Mi) and the middle C octave configurable.

---

## 11. Light theme

Desirable, never a replacement. The warm dark theme is the default and the reference. A light theme would use the same tokens with other values and the same character (warm paper, not pure white), with the two author colours checked again for contrast and colour blindness.

---

## 12. Visual work to do

- [ ] Draw the final icon set with these rules.
- [ ] Design, with these tokens, the screens still missing (export, lost connection, shortcut editor).
- [ ] Decide, with users, whether the authorship layer starts visible or off.

---

## 13. How the design grew

The design was fixed from approved sketches before any interface code, and every later change was approved the same way: proposed with screenshots, then built. In order:

- **Editing (H2):** computer-keyboard-as-piano button and chip, recording and metronome chips, grid menu, quantize dialog, "Add track" and instrument palette, track menu, fields edited in place, meter and key menus, velocity and pedal tabs, drag silhouettes, a translucent movable keyboard guide, back to start. Piano roll tools as icons and cursors; "nothing jumps".
- **The AI's hand (H3):** AI status chip, "Claude is writing" bar, pointing mark and edge notices. Volume and pan in the track header, the ten-colour track palette (2.7), track colour when authorship is off, note tooltips. Draggable dividers, stepped vertical zoom, the zoom tool, and a save indicator by state.
- **Collaboration (H4):** the Concept card, active skills and "Your AI" (opinions and skills), the With / Without bar, "What the AI has written", expression and modulation tabs, MIDI output to a DAW, tempo and key rulers, proposal mode, annotations on their own ruler.
- **Interface 2:** Settings, the side panel with Track, Sounds and AI tabs, the sound browser, folding the panel with F4–F6, our own scrollbars, the history box with stepping back, opening a plugin's window from the track header.
- **Phase 2:** the mixing console in the piano roll's place, meters and the engine load indicator, buses and sends, insert effect windows, and library cards with keyswitches on the keyboard.
- **Automation (AU3):** lanes under each track, the Buses group and the master, "A n" badges, point editing with the three tools, lane height and scale, automated values in the console.
- **Mastering effects:** windows of the multiband, stereo width and saturation.
- **Dynamic tools:** dynamic EQ bands with their range point, the detector bar, «←» on a console slot that listens to another track.
- **Real-time engine:** the start mark on both rulers and the arrangement's section strip (13/12/2026); protection against dropouts in Settings › Sounds (14/12/2026); the audio output above it (15/12/2026).
