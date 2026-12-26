# Rhythm, tempo and performance

## Density before tempo

| Notes per second | 70 BPM | 90 BPM | 120 BPM |
|---|---|---|---|
| Quarters | 1.2 | 1.5 | 2 |
| Eighths | 2.3 | 3 | 4 |
| Sixteenths | 4.7 | 6 | 8 |

Filling with sixteenths lifts a tune more than adding 60 BPM. When pulse and density disagree, people hear the density. To leave the tempo in doubt: a fast pulse with an empty surface, or a slow one with a dense and very soft hi-hat.

## Syncopation and patterns

- **Medium syncopation gives the most urge to move**; simple is flat and complex loses people. 3+3+2 is in that zone.
- **Syncopation cheers up.** In a sad piece, put it in the percussion and not in the tune.
- **A pattern of 3, 5 or 7 sixteenths** meets the 4/4 again after 3, 5 or 7 bars. Irregular and repeated hypnotises; irregular with no pattern puts people on guard. One soft layer off the pulse over a steady one is enough to disturb.

## Microtiming (`~s`, in beats; positive is late)

| What | Value | Worth it? |
|---|---|---|
| Random on every note | ±10 ms | No: it adds noise, not groove |
| Dragged snare at 70–90 BPM | `~s+0.02` to `~s+0.03`, the same one every time | Yes; a little stronger too |
| Piano melody ahead of its chord | `~s-0.03` to `~s-0.04` | Yes, when it should speak |
| Soloist late on strong beats only | `~s+0.09` | Yes, for a jazz swing |
| Two pulses apart | `~s+0.07` to `~s+0.11` | Once, to disorient |
| Swing on the off-beat sixteenths | 54 %: +0.02 · 58 %: +0.04 · 62 %: +0.06 · 67 % (triplet): +0.08 | 54 % already loosens a straight pattern |

Kick and bass stay on the grid. Do not requantize what the user played.

## Velocity and length

From a system that changed the emotion of a MIDI file by rule; velocities from 64, to be checked on each instrument.

| Towards | Tempo | Velocity | Note length |
|---|---|---|---|
| Happy | +10 BPM | about 85 | 75 % |
| Angry | +10 BPM | about 95 | 80 % |
| Sad | −15 BPM | about 48 | 93 % |
| Tender | −20 BPM | about 43 | 90 % |

- **Legato calms and saddens; staccato gives energy.** A real piano staccato is around 40 % of the distance; to join notes, let them overlap a little (101 to 110 %).
- **Repeat the drawing of the accents.** Three or four levels, repeated by position, are alive; under about 10 points of variation a line is flat.

## Phrase, expression, ending

- **Expression gives energy, not the sign.** Taking it away leaves a piece less alive but not sadder or happier.
- **Phrase arc:** slower at both ends, the top past the middle (about 97 %, 103 %, 94 % of the tempo). With a fixed pulse, delay the melody and leave the base alone.
- **Long notes live on the curve, not on the velocity.** `write_expression` in two or three spans: slow at first, the top past the middle, a shorter fall (`17-19.2 45>70`, `19.3-19.4 70>95`, `20 95>50`).
- **Final ritardando:** like a runner stopping, not a straight line. Percent of the tempo at the start, a quarter, half, three quarters and the end of the span: 100, 92, 81, 68, 43 for a classical ending; 100, 93, 85, 74, 60 for a discreet one. Write it as several tempo changes in `set_tempo_changes`.
