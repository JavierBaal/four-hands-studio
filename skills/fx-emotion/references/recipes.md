# Recipes in Four Hands

Settings as `add_effect` and `set_effect` take them; read them back with `list_effect_parameters`. For an effect in only some bars, set its amount to 0 and automate it.

## Tape: a tuning that floats or trembles

A very low time curve in Curves. The height decides how far it goes out of tune: about 5 cents per 0.1 %, at any tempo. Measured in the engine: no clicks.

| What | Settings | Result |
|---|---|---|
| Tape that floats: memory, longing | `Time curve: 0 0% sine, 1/2 0.3% sine, 1 0%` · `Time every: 1 bar` | ±16 cents |
| Tape that trembles: worn, fragile | the same with `0.2%` and `Time every: 1/8` | ±11 cents |
| Sick tape: unease | the same with `1.2%` and `Time every: 1 bar` | ±65 cents |
| Close to a chorus | `0.6%` · `Time amount: 50` | The tone thins out and returns |

On one layer (a piano, a pad), not on the Master: with the whole mix floating there is nothing in tune to miss. Leave the bass out.

## Memory

EQ or a low-pass (`Filter curve: 0 40%, 1 40%`: a steady height is a fixed filter, moved with `Filter to`), tape that floats, more send to the reverb, and the motif as it was heard before. Bring them in over 4 to 8 bars. If the present never sounds, there is no memory: keep one element clean. A memory that arrives (far, then clearer and nearer) moves more than one that only wears away; keep the tune complete, and share its last notes with another instrument rather than leaving them out.

## Distance

Distance is not only reverb. Move at once: level down, send up, highs down, width in. For something that comes closer, the other way round, ending dry and centred.

- `automate` the track's `vol` and `send <reverb bus>`, plus `x: High cut freq` of its EQ.
- A reverb change is only heard if it is large: automate `Time` from around 20 to around 90, not from 50 to 60.
- For intimacy, close the send in one beat, on the word or the note that matters.

## A filter that opens or closes

- Over a section: `Filter curve: open` with `Filter every: 8 bars`, or a steady curve with `Filter to` automated.
- **Take the lows out while it builds:** `Filter type: High-pass`, up to about 150 or 200 Hz on the music's bus, and give them back on the beat.
- For trance, 16 to 32 bars; `automate` in one straight line.

## Dirt that grows

`Distortion curve: rise`, `Distortion every: 8 bars`, `Distortion bands: mid, high` so that the bass stays clean. The level is kept, so it becomes rougher, not louder. `Distortion type: Soft` warms, `Hard` attacks, `Fold` turns it strange.

## Breaking down

In steps, each one 2 to 4 bars: a note goes missing; `Time curve: repeat 4` on one beat; `Bits curve: break down`; `Time curve: tape stop` on the last. Several Curves effects, each automated in its bars. The strong hits hold out until the end.

## A texture under the song

- **Hiss, rain, a street, a crackle:** an audio clip from the user, with fades of several seconds and very low. The noise in Curves follows the sound: where the track is silent there is none.
- **Drone:** one held note (or a fifth) on a dark pad, a string section or the user's synth, expression in long uneven waves, a filter that takes 8 to 16 bars. Under C3, one note only.
- **Beating:** two tracks with the same note, one with `Time curve` at 0.2 %. Slow is warm; raise it and it threatens.

## Pumping and gates

`Volume curve: pump`, `Volume every: 1/4`. On pads and textures, not on the kick or the voice. Deep on the whole mix it makes people dizzy: say so if that is the idea.

## Width by contrast

Wide moves people only after narrow. `Width curve: 0 0%, 1 0%` (mono) with its amount automated to 100 in the small section and 0 when it opens. Lows always in the centre.

## Gestures

Riser, impact, sub drop, splash, sweep, reversed hits, the hole: see `transitions`.
