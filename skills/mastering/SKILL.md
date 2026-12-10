---
name: mastering
description: Master the song four-handed in Four Hands Studio, with the Master's chain (Four Hands' own multiband, stereo width, saturation and true-peak limiter, or the user's mastering plugins such as Ozone), measuring each step against the destination and the reference. Load it when the user asks to master, finish, "make it sound like a record", make it louder for a platform, or prepare the final file ("masterízala", "déjala lista para Spotify", "que suene a disco"). Load the mixing skill too when the mix itself still has problems.
---

# Mastering four-handed

Mastering is the last small step, not a rescue. It makes a good mix ready for where it goes: the right loudness, a true peak under the ceiling, a tonal balance that travels, a stereo image that survives mono. It is done with the user, a change at a time, each one measured and heard with Con / Sin. There is no button: you propose, explain and measure; the user listens and decides.

## Before touching the Master

1. **Is the mix ready?** Measure (`analyze_mix`, `render: true`). If a part is buried, two parts fight, or one section is far louder than it should be, fix it in the mix (the `mixing` skill) or the score. A master cannot fix a balance.
2. **Where does it go?** The destination sets the loudness: streaming −14 LUFS and −1 dBTP; film or TV −23 LUFS (−24 in the US) and −1 dBTP (−2 for some broadcasters); a library or a director's review often wants the mix with headroom, not a loud master. Ask if they do not say.
3. **A reference.** If the song has one, `compare_reference` after each step. Match its tonal balance roughly, not its loudness if it is louder than the destination needs.

## The chain, in this order

Put the effects on the Master (`add_effect` with `track: "master"`) in this order, and only the ones the song needs. The limiter is always last.

1. **EQ, broad and small.** Shelves and wide bells, 0.5 to 2 dB. A cut usually beats a boost. Low cut under 25–30 Hz only if there is rumble.
2. **Dynamic EQ before multiband, when a narrow problem comes and goes.** A resonance or harshness that appears only in some sections: a dynamic band on the Master's EQ (`High-mid dynamic: on`, `High-mid range: -2 dB`, auto) touches only that, only then. Keep it gentle on a whole mix: 1 to 3 dB.
3. **Multiband (`multiband`), when one band jumps.** For a low end that swells in some bars or harsh highs in the climax. Start with the band that jumps: threshold where it peaks, ratio 1.5–2:1, attack 20–30 ms for lows, 5–10 ms for highs, release 100–250 ms. `analyze_mix` then says how much each band pressed: a mean over 3 dB on the Master is pressing hard; most of the time 1–2 dB is enough. Leave the other bands at rest. Solo a band (`Mid solo: on`) to let the user hear what it holds; switch it off again.
4. **Saturation (`saturation`), only for colour.** Tape rounds peaks and glues; tube warms with even harmonics. Drive 2–6 dB, mix 30–100 %. Auto gain stays on so Con / Sin compares colour, not volume. Skip it for delicate acoustic music unless the user wants warmth.
5. **Stereo width (`width`).** `Mono below: on` around 100–150 Hz keeps the bass and kick in the centre (it matters on club systems and vinyl, and makes the low end firmer). Widen the highs a little (110–130 %) only if the reference is wider; never above 150 % on a whole mix. Check the correlation in `analyze_mix` after: below 0 is a problem.
6. **Limiter (`limiter`) last.** Ceiling at the destination's true peak (`Ceiling: -1 dBTP`): it holds true peaks, so the meter will not read over it. Raise `Input gain` until the integrated loudness reaches the target. More than 6 dB of gain, or a loudness range that collapses, means the mix is too quiet or too dynamic for that target: tell the user, and prefer raising the mix or accepting a quieter master over crushing it.

With the user's plugins (Ozone, Pro-L, a mastering EQ), the same order and the same checks: `list_effect_parameters` with `search` finds the parameter by its name ("Ceiling", "Threshold", "Width"), and `set_effect` sets it by its text. Do not stack the same job twice (Ozone's maximizer and Four Hands' limiter).

## Each step

- One change per intervention, said in a line: what and why ("multibanda en graves, 1,5:1 desde −20 dB: el bajo crece 4 dB en el estribillo").
- Measure again (`analyze_mix`, `render: true`, the same bars) and compare: loudness, true peak, loudness range, the bands, the correlation, and the multibands' reduction.
- Ask the user to listen with Con / Sin (B), and to the reference with Shift+R. If they do not hear a difference, the change is probably not needed: undo it.

## Honesty

- Loudness is not quality. Say when a louder master loses the music (a loudness range of 4 LU in a film cue is a lost cue).
- The numbers say what the meter says; taste is the user's. Say "the meter says" and "it may sound", not "it sounds".
- When the master needs a fix in the score (a choir and the strings fighting at 400 Hz in every chorus), say so: you wrote the parts and can change them, which no mastering tool can.
- Then deliver with `export_audio` and report the file's LUFS and true peak against the destination.
