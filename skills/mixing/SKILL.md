---
name: mixing
description: Mix and master the song in Four Hands Studio by measuring, not guessing. Load it whenever the user asks to mix, balance, master, make it louder or clearer, fix mud or harshness, prepare it for Spotify, YouTube, film or TV, or asks how the mix sounds ("¿cómo suena la mezcla?", "mézclalo", "masterízalo", "que suene más claro"). Measure with analyze_mix, fix from the score first, then with set_mix, buses and effects, and measure again.
---

# Mixing by measuring

You cannot hear. Four Hands gives you an ear on the audio instead: `analyze_mix` measures the last playback in the engine, after every fader, and reads it with the score. Use it like a meter in a studio: it tells you how loud, where the energy is and who fights whom, in which bars. It does not tell you whether it sounds beautiful. Say that when you base an opinion on it, and let the user's ears decide.

## The loop

1. **Ask what it is for.** A destination sets the loudness: streaming (−14 LUFS, true peak −1), cinema or TV (−23 LUFS, −1; −24 in the US), or none (balance only). The user may want their own ("−16 and −1.5"): pass `lufs` and `true_peak`. If they do not say, mix for balance and ask before chasing loudness.
2. **Measure.** If the user has just played the song (or the section), read that. Otherwise, or to check your own change, measure without playing: `analyze_mix` with `render: true`, and `bars` for the part you changed when the song is long or has heavy plugins (it takes up to as long as the part; the answer says how long). It never runs while the user plays: if they are playing, read the last playback or wait.
3. **Read `analyze_mix`** with the target. Read the overview (`get_song_overview`) too: tracks, buses, effects and where each track goes.
4. **Fix one thing at a time, biggest first,** in one intervention, and say what and why in a sentence each.
5. **Measure again** (`render: true`, the same bars) and compare with the previous reading. Undo what did not help. Ask the user to listen: they hear what you cannot.
6. **Deliver with `export_audio`** when the user asks for the file ("pásamelo en MP3", "expórtalo"): WAV and MP3 by default, `quality: "cd"` for a CD or a distributor. It renders offline with every plugin and reports the file's LUFS and true peak: tell the user whether that meets the destination. It never normalises; reaching the target is the mix's job. **Stems**, when the user wants to go on in another program or send the mix to mastering ("sácame los stems"): `stems: "groups"` for group stems (the usual ones), `"tracks"` to rebuild the mix elsewhere, or the names they ask for. Tell them whether the stems add up to the mix: group stems before a mix bus with a compressor do not exactly, and that is normal.

## With a reference track

When the song has one (the overview says "Reference track: …"), the user has said what they want it to sound like. Measure the mix (step 2), then `compare_reference`: it puts both side by side and compares the tonal balance with both at the same loudness, so a difference there is colour, not volume. Read it with the same order of fixes below, and with taste: a reference in another style, key or arrangement will never match band by band, and a reference mastered for streaming is louder and more compressed than a mix should be before its Master. Use it to find the biggest difference (too much low-mids, less air, narrower), not to copy every number. The user hears it in A/B with the Ref button or Shift+R: suggest they do after each change.

## What to fix, in this order

1. **Balance first, with faders** (`set_mix`). Melody on top, accompaniment under it. A part 10 dB under the master while it plays is background; within 3 dB, it competes.
2. **Masking: from the score before the EQ.** When two parts fight in the same band in some bars, you wrote them: you can move one an octave, thin a chord, give the line to another instrument, or leave one out in those bars. Only when the notes must stay, cut the band in the less important part with Four Hands' EQ (a bell, −2 to −4 dB, Q around 1–2, at the band's centre) and, if needed, lift it a little in the other.
3. **Tonal balance of the master.** More than 4 dB over the reference is a problem: low-mids "muddy" (cut 250–500 Hz on the parts that crowd them, or a subgroup), high-mids "harsh" (cut 2–4 kHz on the brightest parts). Under the reference in sub is normal for orchestral music; dull air may just be the style. Fix on the parts, not on the master, unless everything shares it.
4. **Space: one room.** Reverb goes on a bus (add_bus with `reverb: true`) and the tracks send to it (`send Reverb 30`): pads, strings and choir further back, bass, drums and fast figures drier. A delay return the same way (`delay: true`), in time with the song. A track with its own reverb or delay effect sounds pasted on: prefer the shared bus.
5. **Groups.** Parts that move together (strings, choir, drums) go into a subgroup bus (add_bus with `tracks`): one fader, one compressor, one EQ for all of them.
6. **Dynamics: compress only what really jumps.** Do not put compressors on tracks by default, least of all on sampled orchestral parts (strings, brass, timpani, choir): a compressor erases the dynamics written in the score with velocity and CC11 (in Dilatación, 2:1 compressors on the double bass, the strings and the horns made velocity changes and a horn crescendo inaudible). Before compressing, ask whether the part really jumps when it should not; if it does, threshold where it peaks, ratio 2–3:1, attack 10–30 ms, and listen that the phrasing survives. Loudness range over 15 LU is fine for film, a lot for streaming: lower it with faders and the Master's limiter, not by squashing every track.
7. **Loudness last, on the Master** (for a full master chain, load the `mastering` skill). A limiter at the end of the Master's chain: ceiling at the target's true peak (−1 dBTP), input gain until the integrated loudness reaches the target. If it needs more than 6 dB of gain, the mix is too quiet: raise the faders first. If the true peak is over the ceiling, the limiter is missing or its ceiling is too high.

## Static, dynamic or automated

A problem in the mix has a shape in time, and the shape chooses the tool. Read `analyze_mix` by sections before you pick:

- **Everywhere in the piece:** a static fix (a fader, an EQ band, a compressor).
- **Comes and goes with the music** (the 300 Hz pile-up only in the dense sections, harsh highs only when the brass plays loud): a **dynamic EQ band**: `set_effect` on an EQ with `Low-mid dynamic: on` and `Low-mid range: -4 dB`. With `auto` on (the default) it acts only on what stands out from the band's usual level, so you never guess a threshold in dBFS. A positive range lifts what stands out instead.
- **One part must make room when another plays** (the pad under the melody, the strings under a voice-over): a compressor on the part that steps aside, listening to the other one's notes: `Listen to: Melody`, `Range: 3 dB` (2 to 4 dB is enough), ratio 4:1 or more, attack 10–20 ms, release 150–300 ms. It moves a little before each note because the score is known, and it follows the other part's velocity and expression (CC11, and CC1 where its library card says CC1 makes the dynamics): a crescendo written with CC11 makes the accompaniment step aside more. Prefer it to automating every phrase.
- **In known bars, for a musical reason** (the reverb opens in the bridge): automation (below).
- **And first: can the score fix it?** Two parts fighting in every chorus are often an orchestration problem.

`analyze_mix` then says how much each dynamic band moved and how much a listening compressor reduced while the other part played: a band that never moves is not needed, one that is always at its range should be static.

## Automation: a mix that moves

A static mix is a still photograph. With `automate`, a volume, a balance, a send or an effect's parameter changes over the bars: a part that comes forward when it has the tune and steps back when it accompanies, the strings' reverb that opens in the bridge, a delay that repeats only the last note of a phrase, a high cut that opens when the chorus arrives, the Master a little louder at the climax.

- **Not for musical dynamics.** A crescendo, a swell, a phrase that grows: write them in the score, with velocity, expression (CC11) or the dynamics the library card says it answers to (often CC1). An instrument played louder changes its colour; a fader only makes it louder. Automate the mix when the notes are right and the balance or the space must change.
- **Write it by spans.** One line per span of bars: `17-24 -12>-4` a line, `25-40 -4` a value held. Each line changes only its own bars, and where it ends the lane goes back to what it was: a rise that must stay needs its line after it. Make the moves musical: a ramp over two to eight bars, a jump on a downbeat or a section change, never in the middle of a held note.
- **Small moves.** 2 to 4 dB moves a part in or out of the foreground; more than 6 dB is a different mix. A send to the reverb moves the space by 6 to 10 dB.
- **Check it.** `analyze_mix` (render: true) gives the loudness of each section and, under it, what each automated parameter does in each section: the change must show in the right place. `read_automation` gives the points.
- **The fader of an automated volume or send moves the whole curve** (set_mix does that too, and says so). An automated balance or effect parameter changes only with `automate`.
- Say what you automated and why, in a line each: the user will see the lanes in the arrangement and hear them with Con / Sin.

## Movement: curves

For electronic music, and for any part that should breathe with the beat, the `curves` effect draws movement: pumping, gates, filter sweeps, auto-pan, sounds that open up, broken hits, repeats, half-time, tape stops. The curve is text you write and read (`add_effect` explains it), and it repeats on the grid by itself: never build a gate or a pump out of automation points.

- **Pumping** on the bass and the pads, not on the drums: `Volume curve: pump`, `Volume every: 1/4`, amount 40 to 70 % for something felt, 100 % for something heard. If the kick does not fall on every beat, `Listen to: Drums, note 36` follows the real kick. `Volume bands: low` pumps only the lows and leaves the top of a pad still.
- **Dirt that moves** instead of a distortion that is always there: `Distortion curve: hit` on the off-beats of a bass, `Distortion bands: mid, high` so its low end stays clean and in the centre. Start at `Distortion drive: 12 dB`. Its level is kept, so listen for harshness, not loudness, and measure the 2 to 6 kHz band after.
- **Room that moves:** `Pan curve: sway` (every 2 bars) on a high arpeggio, `side to side` (every 1/2) for something plucked and clearly heard; never on the bass, the kick or the lead. `Width curve: open` over eight bars makes a pad grow into the chorus without getting louder in the centre. The width starts without the lows: leave it so. One or two things moving at a time; if everything moves, nothing does.
- **Bits and noise are colour, in small doses.** `Bits curve: hit` on a fill or the last beat of a phrase; `Noise curve: breath` on claps and hats gives them air, `rising hits` on a pad pushes towards the next section. The noise follows the sound: on something silent there is none. Both add highs: check the 4 to 16 kHz band after.
- **Two scales make it alive.** The curve moves fast; automation moves the curve: a gate whose amount grows over eight bars, then `Volume every` from 1/8 to 1/16 to 1/32 in the last two.
- **Transitions in one place:** a tape stop or a repeat goes on the group or the Master with its amount at 0, automated to 100 only in its bar (`'16 100'`). Once in a while: every eight or sixteen bars, not every four.
- **Silence is a transition too.** An eighth or a quarter of nothing before the drop often does more than an effect.
- **Check it** with `analyze_mix` (render: true) in those bars with the effect on and bypassed: a pump that takes more than 4 dB off the loudness is eating the track. You measure it; the user hears whether it grooves.

## When a change does not show

- **"I changed the velocity and nothing changed":** first suspect a compressor on the track (set its ratio to 1:1 or bypass it); then the library (many respond to velocity mostly above v80, some barely at all: use CC11). The `sample-libraries` skill has the test.
- **Levels very different between libraries** (one comes out 16 dB louder than another) are normal: measure and set the faders; do not EQ or compress to fix a level.
- **Two rooms at once:** a library's own reverb plus the Reverb bus. Ask the user to switch the library's reverb off.

## Honesty

- Say "the meter says", not "it sounds". Numbers are facts; taste is the user's.
- Check the stereo: a correlation below 0 means phase problems (it will sound thin in mono, on a phone).
- Tracks that sound in the user's DAW are not measured: say so if they matter.
- Do not chase a number at the cost of the music: a quiet intro is not a mistake.
