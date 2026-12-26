# Ambient and drone

Music in which almost nothing happens and everything counts. The emotion comes from the time given to a sound and from what is taken away from it.

## What defines it

- **Few notes, chosen with great care, and a rule that combines them.** The writer chooses the ingredients and gives up controlling each encounter.
- **Tension and resolution are suspended.** No arrival, no build; attention turns to the inside of the sound.
- **Two temperatures.** Ambient that withdraws (calm, room, company) and ambient that disturbs (a rub, noise, something out of place). Choose one on purpose and say which.
- **Tempo:** free, or a pulse nobody can point at. Under 2 notes per second in the busiest layer; chords of 20 seconds or more.
- **Dynamics in long waves**, not in sections.

## Typical moves in Four Hands

- **Loops of lengths that do not coincide:** three or four tracks, each with one to three long notes, repeating every 31, 35 and 40 beats, for example. The material does not change; the encounters do. Generate the positions with a short script and write them with `add_notes`.
- **A foreign note, once per cycle**, that leaves the mode in doubt: a lowered 7th in a major mode, a semitone against another voice.
- **One held note as an anchor**, high or low, for the whole piece, while chords change around it.
- **Each new sound enters while the last one dies:** overlap tails, no common attacks, velocities between 30 and 55.
- **Expression on everything:** arcs of 10 to 20 seconds (`write_expression`), the peaks of each voice at different moments.
- **Wear it out:** repeat the cycle and take away a little more each time: first the tails and the soft notes, last the strong ones.
- **After the dense part, one instrument alone.** It is intimate by contrast.
- **Movement in the sound, not in the notes:** a filter over 16 to 32 bars, a tape that floats on one layer, a long tail (`fx-emotion`, `references/recipes.md`).

## Clichés to avoid

- **Spa and waiting room:** only consonance, chimes, a flute, birds. What is missing is doubt: leave one uncomfortable thing.
- **New-age sweep:** glissandos, harp, a huge major chord that opens.
- **The horror drone:** clusters and low rumbles when the user asked for calm.
- **Crackle for nostalgia's sake**, with nothing for the past to clash with.
- **A pad that fills everything.** Leave registers empty; silence is a voice.
- **Too many ideas:** if a new event arrives every 8 bars, it is a slow song, not this.

## How users ask for it

"Ambient", "drone", "atmósfera", "que flote", "que no pase nada", "para concentrarse", "para dormir", "paisaje", "espacio", "textura", "contemplativo", "hipnótico y quieto".

## Sound

- **With built-in sounds:** soft pads, strings with slow attacks, a soft piano with pedal, voices in "ooh"; the reverb bus with a long time. Check with `list_instruments` which sounds hold a long note and which die out.
- **For the user's libraries (annotate):** wide, slow synths; bowed or breathy samples; field recordings as audio clips.
- **In the mix:** quiet and with range. Do not push the loudness: the distance between soft and very soft is the music.
