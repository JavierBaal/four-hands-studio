---
name: transitions
description: Write the effects that carry one section into the next in electronic and cinematic music (riser, downlifter, sweep, whoosh, impact, sub drop, splash, reversed hits, tape stop, the silence before a drop) with Four Hands' own Transitions instrument and the Curves effect. Load it when the user asks for risers, FX, build-ups, drops or transitions, when a section change falls flat or sounds abrupt, or before writing on a Transitions track ("un riser antes del drop", "que se note la entrada del estribillo", "métele efectos de transición").
---

# Transitions

A transition tells the listener that something is about to change, marks the moment, and lets go. It is not decoration: if nothing changes there, do not write one. *Which* effect a feeling asks for is decided in `fx-emotion`; this skill is how to write the gesture once it is decided.

## Three jobs, one place

Every one of them hangs from a bar line: the first beat of the new section.

| Job | When | What |
|---|---|---|
| **Announce** | ends exactly on that beat | Riser, pulsing or tonal riser, reversed splash or impact, a snare roll on the drums |
| **Mark** | starts exactly on it | Impact, sub drop, splash, a crash on the drums |
| **Let go** | starts on it and fades over the next bars | Downlifter |

A sweep goes and comes back, so it moves inside a section, or covers a change that should not be felt as a hit. A whoosh is a short gesture: something passing just before a hit or between two phrases, with its top at 62 % of the note.

Pick one from each job at most, and often only one. A riser with nothing to land on disappoints; an impact nobody announced startles, which is sometimes what you want.

## The instrument

`add_track` with `sound: "Transitions"`. It is a kit: `list_instruments` gives the keys. One track is enough for all of them; use two when they need different faders or effects.

- **The note is the effect.** A riser reaches its top where its note ends: write it so that its end is the bar line of the drop, not a tick later. Impacts and splashes ring on their own, however short the note.
- **Velocity is loudness**, 18 dB from bottom to top. Around 105 for the impact of the main drop, 50 to 70 for the rest. Start with the track at its default volume, a long riser around 55 and a sub drop over a bare passage around 45, then measure.
- **It is in key by itself.** Sub drop, impact and tonal riser are tuned to the song's tonic at that bar, key changes included. If the harmony there is not on the tonic, move `Tune` with `automate`, or use the ones made of noise.
- **Size follows the border.** A small effect for the half of a section, a long one for a change of section, the biggest once. A big one on a small change spends the next.
- **Count in seconds, not bars.** The usual "8 bars before the drop" comes from dance music at 128 BPM, where it is 15 seconds; at 70 BPM it is 27. Keep a small change under 4 seconds, a section change around 5 to 8 and the main one around 10 to 15, and convert: one 4/4 bar is 3.4 s at 70 BPM, 2.4 at 100, 1.9 at 128.
- **The end of a riser weighs most.** Tension is judged by the last 3 seconds, so something must still be changing there: level, pitch, a faster pulse.
- **Its controls** (`automate`, `instrument: Brightness` and so on) move the whole kit: 50 % is as designed. Dirt for harder styles, less Brightness for a dark or a quiet song, more Space for cinema.
- It is the user's kit as well: with a track's own effects (saturation, delay, EQ) the same riser becomes another. Change the sound that way before layering a second riser.

## A sound that leads into itself

With audio in the song (a cymbal, a chord, a voice, a guitar), the most natural announcement is that same sound backwards: `set_clip` with `reversed_copy_before: true` keeps the clip and puts a reversed copy that ends exactly where it starts. It lasts as long as the clip, or as long as the room before it; a `fade_in` on the copy or a shorter clip makes it more discreet. Set the tempo first: a copy at its own speed leaves the hit if the tempo changes later. Notes have no such thing: for a MIDI cymbal use the reversed splash.

## The silence is part of it

What makes a drop big is what is taken away just before it. Before adding anything, try to remove:

- **Leave a hole.** Stop everything, the riser too, from one beat to one bar before the drop. A reversed splash, a tail or a vocal can be the only thing that crosses it.
- **Cut with the phrase open.** Silence after an unresolved chord or an unfinished phrase is tense; after a cadence it sounds like the end.
- **Take the low end out** during the build-up: mute kick and bass in the last bar or two, or close a high-pass on them, and give them back on the beat.
- **Thin the rest.** The Curves effect on the music (not on the riser): a filter that opens over the build-up, a gate that gets faster, a distortion that rises (`Distortion curve: rise`, one bar to eight, mids and highs only), bits that break down on the last bar, a width that closes to mono just before the drop and is wide on it, `Time curve: tape stop` on the last beat, on the Master or on one bus.

## The seconds after the hit

Relief arrives 2 or 3 seconds after the drop, not on it. Keep the first bar clean: no new effect, no fill, no second layer. If everything enters at once, there is nothing left for 8 bars later; hold something back.

## How to write one

1. Read the sections (`get_song_overview`) and choose which changes deserve it. In a song of 3 minutes, one or two are big and the rest are small or bare. Repeating the same riser before every section wears it out by the third.
2. Say in a sentence what you will put and where, and write that one first. Let the user hear it before doing the others.
3. Measure with `analyze_mix` with `render: true`, over the last bar before and the first after. Measure bar by bar, not the whole section: the average hides the top of a riser. The bar after must be louder than the bar before, and the entrance of a break must stay below the climax: if the riser is louder than the drop, lower the riser, not raise the drop. A sub drop and a bass note on the same beat fight below 80 Hz: start the bass later, or leave the sub drop out.
4. Check the usual mistakes: the riser that hides the voice or the melody in its last bar, the tail that muddies the first beat, too many at once, too much high noise (bearable in headphones, painful in a club), everything opened in stereo with nothing left in the centre.
5. Take it away and compare. If nothing is lost, it was not needed.

## By style

- **Techno, minimal, deep house:** few and long, quiet, dark. Sweeps and reversed hits inside the groove; the kick leaving and coming back says more than a riser. Brightness under 50 %.
- **EDM, trance, big room:** all three jobs, a pulsing riser with a snare roll that doubles with it, a hole, impact and sub drop.
- **Drum and bass, dubstep:** short announcements, hard marks, Dirt up, a hole of a beat.
- **Pop:** a reversed splash of 2 beats and a crash is often all it takes.
- **Cinema, trailers:** impacts with Space, a long riser, then silence. The sub drop after the picture has changed, not before.
- **Acoustic, orchestral, jazz:** none of this. Use a crescendo, a cymbal roll, a harp glissando or a rest.
