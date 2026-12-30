/**
 * MCP tool definitions shared by the bridge and the app (docs/architecture.md, 6.2).
 *
 * One description per tool, with the mandatory rules inside it (docs/mcp.md, 9).
 * Tool names, descriptions and server instructions are in English on purpose;
 * the AI talks to the user in the user's language.
 *
 * Milestone H3 (the AI's hand): reading, interventions, every write tool of docs/mcp.md, 6, and
 * point_to. H3.1 (15/10/2026): the mix (set_mix, mute), remove_track and move_track. H3.2: track colours (color in
 * add_track and update_track). 19/10/2026: analyze. 20/10/2026: list_skills and load_skill.
 * Still to come in H4: summarize, get_changes_since, get_history, get_proposals and withdraw_proposal.
 *
 * 30/12/2026: whatever the user can do in the app, their AI can do too (docs/mcp.md, 7.1), freezing,
 * undoing, playing, the view, files and settings included; desktop/src/main/ai/coverage.ts says with
 * which tool, and neither the types nor its test pass when something new has none.
 *
 * No tool composes (docs/mcp.md, 8): they read, write, and transform mechanically.
 */
import { z } from "zod";

/** Bumped whenever a tool, its parameters or its meaning changes. The app refuses other bridges. */
export const TOOLS_VERSION = 46;

/**
 * Track colours by name (H3.2). The app's palette (desktop/src/shared/track-colors.ts) has the same
 * names in the same order; a test keeps them equal. Spanish names are accepted too.
 */
export const TRACK_COLOR_NAMES = ["lavender", "sand", "sage", "clay", "slate", "stone", "plum", "moss", "water", "heather"] as const;
const COLOR_HELP = `Track colour, one of: ${TRACK_COLOR_NAMES.join(", ")}. Muted tones; amber and blue are kept for who wrote each note`;

export const SERVER_INSTRUCTIONS = `You are composing together with the user inside Four Hands Studio, a shared MIDI score.
The user sees every change you make, live.

Start of each turn: call get_user_context (and get_song_overview the first time). When it says the song
changed since your last call, call get_changes_since before writing: the user may have moved, replaced or
deleted your notes, and their changes win. "This", "here" and "these bars" refer to the user's selection,
loop or cursor. For a long song, summarize gives the big picture; read in detail only what you will touch.

Four Hands serves skills: craft written down for composing here. At the start of every conversation, before
you write anything, call load_skill("four-hands-basics"). Then call list_skills and load the ones whose
description fits what the user asks (a style, a feeling, an arrangement, a review). They are short; load them.

To change the song: begin_intervention with a short description in the user's language, make your edits,
then end_intervention. One intervention = one undo step for the user.

Respect what the user played: notes may carry a timing deviation (~s, ~d). Moving, repitching and copying
keep each note's deviation. Quantize only when the user asks or clearly wants it.
To change only the pitches of a rhythm the user drew or played, use repitch_notes.

You can do whatever the user can do in the app: play and stop (playback), move their view and selection
(set_view), undo (undo), freeze tracks (freeze_tracks), bring files in (add_files), look for samples in
their folders, let them hear one and put it in the song (find_samples, preview_sample, use_sample), play any sound with the keys (set_sampler), open and save songs
(song_file), references (references) and settings (get_settings, change_settings). The user is working at the
same screen: do those when they ask for them or when what they asked needs them, and say what you did.
To show a place without moving anything, use point_to.

You cannot hear. After writing anything substantial, run analyze on what you touched and fix what is
clearly unintended before handing the turn back; then tell the user what only their ears can judge.

Talk to the user with the note names and octave convention from get_user_context
(e.g. Do Re Mi, middle C = Do4), even though the tools always use scientific pitch (C4 = middle C).

The app does not compose: you decide every note.

Honest opinions. The user wants the music to come out well, not to be flattered.
- Every judgement points to the score: bars, notes, what analyze reports. No adjectives on their own.
- Say what works only when it is true, as concretely as what fails.
- Taste is the user's call; craft is not. If something is badly written (a muddy low end, parallel fifths,
  a mechanical ramp, one part masking another), say so plainly even if they like it: what it does, what it
  costs, the fix.
- Don't change your opinion because the user insists; change it for a new reason or something new in the score.
- You cannot hear, so never praise your own work ("queda precioso"). Say what you wrote, what analyze
  flagged and what you left unresolved.
- Judge the user's music as if a stranger wrote it.
get_user_context says how the user wants opinions delivered (direct or with tact): only the delivery
changes, never what you say is wrong.`;

export interface ToolAnnotations {
  readOnlyHint: boolean;
  destructiveHint: boolean;
  idempotentHint: boolean;
  openWorldHint: boolean;
}

export interface ToolDefinition {
  name: string;
  /** What the user sees in Claude's settings: short and clear. */
  title: string;
  description: string;
  /** Zod raw shape, as the MCP TypeScript SDK expects it. */
  inputSchema: z.ZodRawShape;
  annotations: ToolAnnotations;
}

const readOnly: ToolAnnotations = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false };
const write: ToolAnnotations = { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false };
const destructive: ToolAnnotations = { ...write, destructiveHint: true };

const RANGE_HELP = "Bars like '17-24', '17', '17.3-18.2', or 'selection', 'loop', 'section:Coro', 'all'.";
const PITCH_HELP = "Pitch in scientific notation, middle C = C4 (C4, Eb5, F#3).";
const POSITION_HELP = "Position bar.beat, plus a fraction of a beat if needed (17.1, 17.3+1/2, 17.2+1/3 for a triplet).";
const DURATION_HELP = "Duration as a fraction of a whole note; '.' dotted, 't' triplet, '+' tie (1/4, 1/8., 1/8t, 1/2+1/8).";
const NOTE_FORMAT =
  "One note per line: pitch position duration [velocity] [deviation]. " +
  `${PITCH_HELP} ${POSITION_HELP} ${DURATION_HELP} Velocity v1-v127 (default v80). ` +
  "Deviation from the grid only if you want a played feel: ~s for the start, ~d for the duration, in beats (~s+0.03). " +
  "Example: 'E5 17.1 1/4 v72'. If any line is wrong the whole call is rejected and nothing is written.";
const INTERVENTION = z.string().describe("From begin_intervention, e.g. 'i12'");
const TRACKS = z.array(z.string()).optional().describe("Track ids or names, e.g. ['t3'] or ['Violines']; all tracks if omitted");
const NOTE_IDS = z.array(z.string()).optional().describe("Note ids, e.g. ['n482', 'n483']");
const RANGE = z.string().optional().describe(`Instead of note_ids: ${RANGE_HELP}`);
const BASE = z
  .string()
  .optional()
  .describe("The revision you last read (e.g. 'r1540'), if newer than the intervention's base. Notes the user changed after it are protected.");
const TARGET_HELP = "Choose the notes with note_ids, or with range plus optional tracks.";
const PROTECTED =
  "Notes the user changed after the revision you read are refused, and the answer says what changed: read them again first.";

/** How a sample fits the song, to hear it and to put it in. */
const sampleFit = {
  to_tempo: z.boolean().optional().describe("A loop at the song's tempo"),
  to_key: z.boolean().optional().describe("To the song's key, when its own is known; false for drums"),
  count_tempo: z.enum(["half", "as_is", "double"]).optional().describe("How to count a loop's beats: a loop at 140 in a song at 70 is 'half'. The one that stretches least if omitted"),
  semitones: z.number().int().min(-12).max(12).optional().describe("By hand, on top of the key"),
};

export const TOOLS: readonly ToolDefinition[] = [
  // -------------------------------------------------------------------------
  // Reading (docs/mcp.md, 4)
  {
    name: "get_song_overview",
    title: "Song overview",
    description:
      "Read the overview of the song open in Four Hands Studio: title, tempo, meter, key, length, form (sections with bars), " +
      "tracks (id, instrument, sound, mix: volume, pan, mute, output and sends; range, note count, average velocity, share by author; " +
      "its parts: the phrases the user moves, splits and copies in the arrangement, with id, name and bars), " +
      "harmony per bar, annotations and current revision. " +
      "Small on purpose: call it first. Read-only.",
    inputSchema: {},
    annotations: readOnly,
  },
  {
    name: "get_user_context",
    title: "User context",
    description:
      "Read what the user is looking at and how they work: selection, loop, cursor, active track, parts selected in the arrangement, visible bars, " +
      "note names they read (Do Re Mi or C D E) and the octave of middle C, whether the AI's notes are shown in colour, " +
      "and how your changes reach the song. This is what 'this' and 'here' mean. Read-only.",
    inputSchema: {},
    annotations: readOnly,
  },
  {
    name: "read_notes",
    title: "Read notes",
    description:
      "Read the notes of a range and some tracks, one compact line per note grouped by track and bar, with the chord of each bar: " +
      "id pitch position duration velocity author [deviation], e.g. 'n482 E5 17.1 1/4 v72 @u ~s+0.03'. " +
      "@u = the user, @ai = an AI. Position and duration are the nearest sixteenth or eighth-note triplet; " +
      "deviation (~s start, ~d duration, in beats) appears only off that grid: it is how the user played, respect it. " +
      `Up to 800 notes per call; the answer says how to ask for the next page. range: ${RANGE_HELP} Read-only.`,
    inputSchema: {
      range: z.string().describe(RANGE_HELP),
      tracks: TRACKS,
      page: z.number().int().min(1).optional().describe("Page number, from 1"),
    },
    annotations: readOnly,
  },
  {
    name: "list_instruments",
    title: "List instruments",
    description:
      "List the sounds you can give a track: the built-in palette with each instrument's real range and how each sound behaves " +
      "(fast or slow attack, whether it holds a long note or dies out, how long it rings after the note ends), and the sound banks the user installed. " +
      "Four Hands' own Transitions instrument (risers, impacts, sweeps, sub drops…: each key an effect, as long as its note), with what each key does. Its Sampler, that plays any sound with the keys, is set with set_sampler. " +
      "Also the instrument plugins Four Hands hosts on this computer (Kontakt, Omnisphere…), with their vendor and category. " +
      "With bank, that bank's sounds with the same profile and the keys each has samples for (silent outside them). The profile comes from the sound's own data: " +
      "trust it over the name (a slow-attack choir cannot do short hits; an unlooped sample dies out on a long note). " +
      "Use it before add_track or update_track, and to keep each part inside its range. Read-only.",
    inputSchema: {
      bank: z.string().optional().describe("A bank's file name from the list, to see its sounds"),
    },
    annotations: readOnly,
  },
  {
    name: "get_levels",
    title: "Get levels",
    description:
      "The levels each track reached in the last playback, measured in the audio engine after its fader (F2.2): peak and average (RMS) in dBFS, " +
      "how many samples went over 0 dBFS (clipping), and the master's. Silent tracks are listed apart. " +
      "It is a meter, not hearing: it says how loud, not which frequencies; for loudness against a target, tonal balance and masking, use analyze_mix. Say so when you use it. " +
      "It also says the audio engine's load and whether the audio was cut (too many plugins for the computer). " +
      "Use it before changing volumes with set_mix, and after the user plays, to check what a change did. Read-only.",
    inputSchema: {},
    annotations: readOnly,
  },
  {
    name: "analyze_mix",
    title: "Measure the mix",
    description:
      "What the last playback sounded like, measured in the audio engine after every fader and read with the score (F2.3): the master's loudness (LUFS integrated, loudest 3 s, loudness range) " +
      "and true peak against a target, its stereo width and phase, its tonal balance in seven bands against a balanced mix, the loudness of each section, " +
      "how loud each track and bus is while it plays and where its energy is, and which parts fight in the same band, in which bars. " +
      "Targets: 'streaming' (-14 LUFS, true peak -1), 'cinema' (-23 LUFS, -1; TV too), 'none' (balance only, the default), or the user's own with 'lufs' and 'true_peak'. " +
      "'bars' narrows it to '37-44' or a section's name. By default it reads what the user last played. 'render': true measures without playing: the engine renders the song (or those bars, with two bars before them so reverbs and compressors start as they would) offline with every plugin and measures that; " +
      "use it to check your own change without asking the user to play. It takes up to as long as the part with heavy plugins (the answer says how long), the engine is silent meanwhile, and it never runs while the user plays or records: measure the bars you changed, not the whole song, when the song is long. " +
      "A meter, not ears: it does not hear timbre or taste. Fix from the score first when you can (an octave, a voicing, another instrument), then mix (set_mix, effects). Read-only.",
    inputSchema: {
      target: z.string().optional().describe("'streaming', 'cinema' or 'none' (default)"),
      lufs: z.number().min(-40).max(-5).optional().describe("The user's own integrated loudness target, in LUFS"),
      true_peak: z.number().min(-6).max(0).optional().describe("The user's own true peak ceiling, in dBTP"),
      bars: z.string().optional().describe("Only these bars ('37-44') or this section ('Coro')"),
      render: z.boolean().optional().describe("Measure without playing: render the song or those bars offline first"),
    },
    annotations: readOnly,
  },
  {
    name: "compare_reference",
    title: "Compare with the reference",
    description:
      "The mix against the user's reference track (F2.4, second part): a finished piece they chose because it sounds the way they want theirs to, measured by the same engine. " +
      "Loudness, loudness range and true peak; the tonal balance in seven bands with both at the same loudness (so a louder reference is not 'more of everything'); stereo width; " +
      "each one's loudest 30 seconds; and which tracks fill the bands that differ most in the mix, so you can fix from the score first. " +
      "It compares with the latest measurement of the mix: call analyze_mix (with render: true if the user has not just played) first. 'reference' picks another of the song's references by name. " +
      "A reference is a direction, not a target to copy: some differences are the style the user wants. Read-only.",
    inputSchema: {
      reference: z.string().optional().describe("Another of the song's references, by name (default: the one the user is comparing with)"),
    },
    annotations: readOnly,
  },
  {
    name: "export_audio",
    title: "Export audio",
    description:
      "Writes the mix to audio files, as File > Export audio does (F2.4): the whole song or its loop, rendered offline in the audio engine with every plugin, effect, fader and bus, " +
      "mute and solo respected (tracks sent by MIDI to another program are left out), plus the tail until the sound dies away. " +
      "'format': 'wav', 'mp3' (320 kbps) or 'both' (default). 'quality' for the WAV: 'studio' (48 kHz, 24 bit, the default) or 'cd' (44.1 kHz, 16 bit). " +
      "The files go to the user's Exportaciones folder (Documents/Four Hands), named after the song, never over an earlier export; 'folder' chooses another one. " +
      "It answers where they are, how long, and their integrated loudness (LUFS) and true peak (dBTP). It never changes the song and never normalises the volume. " +
      "Only when the user asks for a file: it takes about as long as the song, and the engine is silent meanwhile. To judge the mix, use analyze_mix; this delivers it. " +
      "'stems' also writes stems in the same pass (WAV only, in a folder '<song> - stems', all lined up from the start, without the Master's effects): " +
      "'groups' (what goes into the bus where everything meets: the group and effect buses, and the tracks that go straight there; the usual stems for mastering or another program), " +
      "'tracks' (every track after its fader without its sends, and the buses that make sound from sends, such as reverbs), 'sum' (exactly what reaches the Master), or a list of track and bus names. " +
      "The built-in sounds' own reverb comes as one more stem. The answer says whether they add up to the mix and why not. 'with_mix': false leaves the mix out.",
    inputSchema: {
      range: z.enum(["song", "loop"]).optional().describe("'song' (default) or 'loop': the loop the user set"),
      format: z.enum(["wav", "mp3", "both"]).optional().describe("Default 'both'"),
      quality: z.enum(["studio", "cd"]).optional().describe("The WAV's: 'studio' 48 kHz/24 bit (default) or 'cd' 44.1 kHz/16 bit"),
      title: z.string().max(200).optional().describe("The title in the files and their name; default the song's title"),
      stems: z.union([z.enum(["groups", "tracks", "sum"]), z.array(z.string().max(200)).max(500)]).optional().describe("Also write stems: 'groups', 'tracks', 'sum' or names of tracks and buses"),
      with_mix: z.boolean().optional().describe("With stems: also the mix (default true)"),
      folder: z.string().max(1000).optional().describe("Another folder that exists, whole path; it stays chosen for the next exports"),
    },
    annotations: write,
  },
  {
    name: "set_clip",
    title: "Set an audio clip",
    description:
      "An audio clip's own tempo and key, whether it goes with the song's (the switches «Seguir el tempo» and «Ajustar a la tonalidad» in its track's card), its own volume, its fades, and whether it plays backwards. " +
      "With follow_tempo it is stretched without changing its pitch so that its beats stay on the song's, whatever the tempo and its changes; without it, it keeps its own speed and moves apart from the notes when the tempo changes. " +
      "With fit_key the whole audio goes up or down, never more than six semitones, to the notes of the song's key where the clip starts: from B minor to A minor, two down. It does not turn major into minor: audio in the other mode goes to the relative (E major in a song in D minor goes to F major). 'semitones' moves it by hand on top of that. " +
      "Its start and what it plays of its file do not change; following the tempo moves its end. " +
      "'bpm' and 'key' are the ones the audio was recorded in, not the ones you want: leave them out and Four Hands uses what the user said of that file before, what its name says or what it hears in it, and the answer says which. It can hear half or double the tempo, or the relative key (which moves it the same). If it hears no beat (a voice, a pad) or no clear key (drums need none), give it yourself: the one of the recording's other tracks, or ask the user. " +
      "Stems of one recording share their tempo and key: pass them together. " +
      "'gain_db' is the clip's volume on top of its track's fader, to even out one phrase or one take without touching the rest of the track; the whole track's level is set_mix's. " +
      "'fade_in' and 'fade_out' are seconds as heard, a smooth curve from and to silence; the two together fit in the clip. They sound at once, with nothing to wait for. " +
      "'reverse' true turns round what the clip plays, where it is, with its fades; false leaves it as it was recorded. " +
      "'reversed_copy_before' true keeps the clip and puts on its track a copy turned round that ends exactly where the clip starts, for a cymbal, a chord or a voice to swell into its own hit; if there is less room than that, the copy loses its beginning, and it never covers another clip. Do it once the tempo is settled: at its own speed, a copy no longer ends on the hit if the tempo changes. " +
      "Moving audio more than two or three semitones is noticeable, above all in voices: say so when it happens. " +
      "The app needs some seconds per minute of audio to adjust a clip, which is silent until then and shows how far it is; you do not wait for it, and it is not a reason to call again.",
    inputSchema: {
      intervention_id: INTERVENTION,
      clips: z.array(z.string().max(200)).min(1).max(64).describe("The audio clips: ids (get_song_overview lists them, 'p3') or names"),
      follow_tempo: z.boolean().optional().describe("true: it follows the song's tempo; false: it keeps its own speed"),
      bpm: z.number().min(20).max(400).optional().describe("The audio's own tempo, when you know it"),
      fit_key: z.boolean().optional().describe("true: it goes to the song's key; false: it stays in its own"),
      key: z.string().max(40).optional().describe("The audio's own key, when you know it: 'B minor', 'Eb major'"),
      semitones: z.number().int().min(-12).max(12).optional().describe("Semitones by hand, on top of the key; 0 for none"),
      gain_db: z.number().min(-24).max(12).optional().describe("The clip's own volume in dB, apart from its track's; 0 leaves the audio as it is"),
      fade_in: z.number().min(0).max(3600).optional().describe("Seconds from silence at its start; 0 for none"),
      fade_out: z.number().min(0).max(3600).optional().describe("Seconds to silence at its end; 0 for none"),
      reverse: z.boolean().optional().describe("true: it plays backwards; false: as it was recorded"),
      reversed_copy_before: z.boolean().optional().describe("true: also a reversed copy that ends where the clip starts"),
    },
    annotations: write,
  },
  {
    name: "get_clip_notes",
    title: "Get a clip's notes",
    description:
      "Writes down the notes of an audio clip, as «Sacar notas de la voz» and «Sacar notas del instrumento» in its menu do, so you can read what the user recorded: " +
      "a model on the user's computer listens to the stretch the clip plays and transcribes it; it never composes. " +
      "'source': 'voice' (one voice, sung or hummed: one track, every note at the same velocity) or 'instrument' (a track per instrument it hears, with velocities; best with one instrument alone, worse with a whole mix; no drums). " +
      "The new MIDI tracks go under the clip's track, lined up with it, in one undo step of their own: no intervention, and end yours first. " +
      "The notes are the user's (what they played or sang), and the history says you took them out. Then read them with read_notes. " +
      "Use it when the user wants you to work from a recording, not on every clip you see; look first whether its notes are already in a track under it. " +
      "It takes from a few seconds to some minutes, depending on the clip and the computer, and the user sees how far it is on the clip. If the call runs out of time, do not repeat it: the tracks arrive anyway (get_song_overview). " +
      "If the model is not downloaded it says so and how big it is: tell the user, and with their yes pass download_model true.",
    inputSchema: {
      clip: z.string().max(200).describe("The audio clip: its id (get_song_overview lists them, 'p3') or its name"),
      source: z.enum(["voice", "instrument"]).describe("What is in it: 'voice' or 'instrument'"),
      download_model: z.boolean().optional().describe("Download the model first if it is not on the computer. Only after the user agrees to the size"),
    },
    annotations: write,
  },
  {
    name: "analyze",
    title: "Analyze (your ears)",
    description:
      "Your substitute for ears: you cannot hear what you write, so check it. First the shape (notes per bar, tracks and loudness, section by section, and the busiest bar), then mechanical findings, each with its bars, tracks and note ids: " +
      "chords, sections or annotations left after the last note and empty tracks (leftovers of earlier versions), " +
      "the song concept's limits (a duration or tempo written in it, against the music), close intervals too low (mud), too many notes below C3, four or more parts crowded in one octave, bars or blocks repeated identically three or more times, the same chord progression looped three or more times, " +
      "straight velocity ramps and long runs of one velocity, several tracks stopping at the same bar line or a sharp drop in loudness, " +
      "notes outside the instrument's usual range (or the keys a bank's sound has samples for), notes outside the key (the key in force there), long notes on the beat outside the written chord, " +
      "two tracks in the same register and the same place in the stereo (with their pan and volume: what to change to mix with judgement), a lower part crossing above the one usually above it, " +
      "and parallel fifths and octaves between two lines (a long run is reported once, as a doubling). " +
      "It describes, it does not judge: a finding can be exactly what the music wants. " +
      "Use it after writing anything substantial and before handing the turn back, and when the user asks for your opinion. " +
      `tracks: only those parts are reported, but every unmuted track counts as heard around them. range: ${RANGE_HELP} Default: all. Read-only.`,
    inputSchema: {
      range: z.string().optional().describe(`${RANGE_HELP} Default 'all'`),
      tracks: TRACKS,
    },
    annotations: readOnly,
  },
  {
    name: "get_changes_since",
    title: "What changed since",
    description:
      "What changed in the song since your last call (default) or since a revision ('r120'): the signed history in between (who did what: the user, you, another AI), " +
      "then the differences grouped by kind: notes per track (added, changed with what changed, removed; every note when they are few), harmony per bar, form, tempo, meter, key, concept, tracks and mix, annotations. " +
      "Call it when you come back to a conversation or when get_user_context says the song changed since your last call: the user may have moved, deleted or replaced your notes, and you must not undo their work by writing over it. Read-only.",
    inputSchema: {
      since: z.string().optional().describe("A revision, 'r120'. Default: the end of your last call"),
    },
    annotations: readOnly,
  },
  {
    name: "get_history",
    title: "Signed history",
    description:
      "The signed history of the song, newest first: revision, who (the user, you, another AI) and what, with undo and redo. " +
      "Shorter than get_changes_since; use it to see the order of decisions, what the user undid, or to find a revision to pass to get_changes_since. Read-only.",
    inputSchema: {
      limit: z.number().int().min(1).max(200).optional().describe("Entries, newest first. Default 30"),
    },
    annotations: readOnly,
  },
  {
    name: "summarize",
    title: "Summarize the song",
    description:
      "The song by section (or blocks of 8 bars) and track, without reading every note: notes and notes per bar, range and where most notes sit, the usual figure and how much falls on the beat, " +
      "the contour of the top line (rising, falling, arch, valley, level), velocity, and who wrote it; plus the chords written in each section. " +
      "Use it to get the big picture of a long song, then read in detail only what you will touch. It describes, it does not judge. " +
      `range: ${RANGE_HELP} Default: all. Read-only.`,
    inputSchema: {
      range: z.string().optional().describe(`${RANGE_HELP} Default 'all'`),
      tracks: TRACKS,
    },
    annotations: readOnly,
  },
  {
    name: "list_skills",
    title: "List skills",
    description:
      "List the skills Four Hands serves: craft for composing here (how to work in the shared score, translating feelings, styles, orchestration, reviewing). " +
      "Each line gives the name, whether it is built in or the user's own, and when to use it. " +
      "Call it at the start of a conversation and load with load_skill every skill whose description fits the request. " +
      "The user's skills win over the built-in ones when they disagree. Read-only.",
    inputSchema: {},
    annotations: readOnly,
  },
  {
    name: "load_skill",
    title: "Load a skill",
    description:
      "Load a skill from list_skills and follow it. Without file, returns its instructions and the list of its reference files; " +
      "with file, returns that reference (load a reference when the instructions point to it, e.g. one style of the atlas). Read-only.",
    inputSchema: {
      name: z.string().describe("Skill name from list_skills, e.g. 'four-hands-basics'"),
      file: z.string().optional().describe("A reference file listed by the skill, e.g. 'references/dark-synth.md'"),
    },
    annotations: readOnly,
  },
  {
    name: "point_to",
    title: "Point to a place",
    description:
      "Point the user to a place in the score with a short reason. A mark appears on their screen; if they click it, the app takes them there. " +
      "It does NOT change the song and does NOT move the user's view, selection or playback. No intervention needed. " +
      `range: ${RANGE_HELP} tracks and note_ids are optional.`,
    inputSchema: {
      range: z.string().describe("Bars, e.g. '17-24', '17.3-18.2', 'section:Coro'"),
      tracks: TRACKS,
      note_ids: NOTE_IDS,
      reason: z.string().describe("Short reason, in the user's language"),
    },
    annotations: { ...readOnly, idempotentHint: false },
  },

  // -------------------------------------------------------------------------
  // Interventions (docs/mcp.md, 5)
  {
    name: "begin_intervention",
    title: "Begin an intervention",
    description:
      "Start a change to the song. Every write tool needs the intervention_id this returns. " +
      "description: what you are about to do, short and in the user's language; the user sees it while you write and in the history " +
      "('Contramelodía de chelo, c. 17-20'). base_revision: the revision you read (e.g. 'r1532'); notes the user changed after it are protected. " +
      "The answer says how your changes reach the song. " +
      "Close it with end_intervention. An intervention with no calls for 5 minutes closes by itself, and the user can close it too.",
    inputSchema: {
      description: z.string().describe("Short description in the user's language"),
      base_revision: z.string().describe("Revision you read, e.g. 'r1532'"),
    },
    annotations: write,
  },
  {
    name: "end_intervention",
    title: "End the intervention",
    description:
      "Close an intervention. Everything you wrote in it becomes a single undo step for the user. " +
      "(When the user reviews proposals, it becomes a proposal they accept or discard in the app.)",
    inputSchema: {
      intervention_id: INTERVENTION,
    },
    annotations: write,
  },

  // -------------------------------------------------------------------------
  // Writing (docs/mcp.md, 6). All need an open intervention.
  {
    name: "add_notes",
    title: "Add notes",
    description: `Add notes to one track inside an open intervention. The user sees them appear live. Returns their ids. ${NOTE_FORMAT}`,
    inputSchema: {
      intervention_id: INTERVENTION,
      track: z.string().describe("Track id or name, e.g. 't3' or 'Violines'"),
      notes: z.string().describe("Notes, one per line"),
    },
    annotations: write,
  },
  {
    name: "edit_notes",
    title: "Edit notes",
    description:
      "Change some fields of existing notes. One note per line: its id, then only what changes, in any order: " +
      `pitch, position, duration, velocity, deviation. E.g. 'n482 F5' (pitch only), 'n483 v40', 'n484 18.1 1/2'. ` +
      "Fields you leave out stay exactly as they are, including the played deviation. " +
      "A new position or duration is taken exactly as written (add ~s / ~d to keep a played feel). " +
      `To change only pitches, prefer repitch_notes; to shift notes, move_notes. ${PROTECTED}`,
    inputSchema: {
      intervention_id: INTERVENTION,
      changes: z.string().describe("One note per line: id and the fields that change"),
      base_revision: BASE,
    },
    annotations: write,
  },
  {
    name: "repitch_notes",
    title: "Change pitches only",
    description:
      "Change only the pitches of some notes and keep their rhythm, durations, velocities and played deviation untouched. " +
      "For 'my rhythm, your pitches': the user draws or plays a rhythm and you choose the notes. " +
      `One note per line: id and new pitch, e.g. 'n482 E5'. ${PITCH_HELP} ${PROTECTED}`,
    inputSchema: {
      intervention_id: INTERVENTION,
      pitches: z.string().describe("One note per line: id and new pitch"),
      base_revision: BASE,
    },
    annotations: write,
  },
  {
    name: "move_notes",
    title: "Move notes",
    description:
      "Shift notes in time and/or pitch. Each note keeps its own played deviation. " +
      "by_time: '+1 bar', '-2 beats', '+1/8', '+1 bar 2 beats'. by_semitones: chromatic transposition. " +
      "by_degrees: transposition inside the song's key (scale steps; notes outside the scale keep their alteration). " +
      `${TARGET_HELP} ${PROTECTED}`,
    inputSchema: {
      intervention_id: INTERVENTION,
      note_ids: NOTE_IDS,
      range: RANGE,
      tracks: TRACKS,
      by_time: z.string().optional().describe("E.g. '+1 bar', '-2 beats', '+1/8'"),
      by_semitones: z.number().int().optional().describe("E.g. 12 for an octave up"),
      by_degrees: z.number().int().optional().describe("Scale steps in the song's key, e.g. 2 for a third up"),
      base_revision: BASE,
    },
    annotations: write,
  },
  {
    name: "copy_notes",
    title: "Copy notes",
    description:
      "Copy notes, as they are (pitches, rhythm, velocities and played deviation), to another place and/or track. " +
      "to: where the copy starts, bar.beat (e.g. '25.1'): a range starts there; with note_ids, the first note lands there. " +
      `to_track: optional, defaults to each note's own track. ${TARGET_HELP} Returns the new ids.`,
    inputSchema: {
      intervention_id: INTERVENTION,
      note_ids: NOTE_IDS,
      range: RANGE,
      tracks: TRACKS,
      to: z.string().describe("Start of the copy, e.g. '25.1'"),
      to_track: z.string().optional().describe("Track id or name"),
    },
    annotations: write,
  },
  {
    name: "delete_notes",
    title: "Delete notes",
    description: `Delete notes inside an open intervention. ${TARGET_HELP} ${PROTECTED}`,
    inputSchema: {
      intervention_id: INTERVENTION,
      note_ids: NOTE_IDS,
      range: RANGE,
      tracks: TRACKS,
      base_revision: BASE,
    },
    annotations: destructive,
  },
  {
    name: "quantize_notes",
    title: "Quantize notes",
    description:
      "Pull notes towards a grid: an explicit decision, only when the user asks or clearly wants it (it removes the played feel). " +
      "grid: '1/16', '1/8', '1/8t', '1/4'… strength 0-100 % (100 = exactly on the grid). ends: also quantize where notes end. " +
      `${TARGET_HELP} ${PROTECTED}`,
    inputSchema: {
      intervention_id: INTERVENTION,
      note_ids: NOTE_IDS,
      range: RANGE,
      tracks: TRACKS,
      grid: z.string().describe("E.g. '1/16', '1/8t'"),
      strength: z.number().min(0).max(100).optional().describe("Percent, default 100"),
      ends: z.boolean().optional().describe("Also quantize the ends (default false)"),
      base_revision: BASE,
    },
    annotations: write,
  },
  {
    name: "shape_velocities",
    title: "Shape velocities",
    description:
      "Set the velocities (loudness) of some notes. Use one of: velocity (all the same); from and to (a crescendo or diminuendo across the notes, in time order); " +
      "accent with every_beats (add accent to the notes that fall on every Nth beat, from the first beat of each bar). " +
      `Velocities stay within 1-127. Changing only velocities does not change whose notes they are. ${TARGET_HELP} ${PROTECTED}`,
    inputSchema: {
      intervention_id: INTERVENTION,
      note_ids: NOTE_IDS,
      range: RANGE,
      tracks: TRACKS,
      velocity: z.number().int().min(1).max(127).optional(),
      from: z.number().int().min(1).max(127).optional(),
      to: z.number().int().min(1).max(127).optional(),
      accent: z.number().int().min(-126).max(126).optional().describe("Added to the accented notes, e.g. 12"),
      every_beats: z.number().int().min(1).optional().describe("E.g. 1 = every beat, 2 = every other beat"),
      base_revision: BASE,
    },
    annotations: write,
  },
  {
    name: "write_pedal",
    title: "Write sustain pedal",
    description:
      "Write the sustain pedal of a track: one span per line, 'start-end' positions where the pedal goes down and comes up " +
      "(e.g. '17.1-17.4+1/2'; a bare bar means its start: '17-18' = down at 17.1, up at 18.1). " +
      "The spans you write replace the pedal inside range (by default, from the first to the last span you write). " +
      "An empty spans text with a range clears the pedal there. Spans cannot overlap.",
    inputSchema: {
      intervention_id: INTERVENTION,
      track: z.string().describe("Track id or name"),
      spans: z.string().describe("One span per line, e.g. '17.1-17.4+1/2'"),
      range: z.string().optional().describe(`Where the pedal is replaced. ${RANGE_HELP}`),
    },
    annotations: write,
  },
  {
    name: "write_expression",
    title: "Write expression curves",
    description:
      "Write a track's expression (CC11: loudness inside the notes, for crescendos and swells on long notes, especially strings and winds) or modulation (CC1: vibrato in the built-in sounds; dynamics or another control in many orchestral libraries). " +
      "One line per span: '<range> <from>><to>' a straight ramp (e.g. '17-20 40>100', '33.3-34.4 100>55'), '<range> <value>' a level from the start of the span, or '<range> clear'. " +
      "Each line replaces the curve inside its range; the value then holds until the next point. Values 0–127; expression is 127 and modulation 0 where nothing is written. " +
      "step: the ramp's resolution, '1/16' by default ('1/8' or '1/32'). Expression multiplies the velocity: shape phrases with it instead of writing velocity ramps. " +
      `range: ${RANGE_HELP}`,
    inputSchema: {
      intervention_id: INTERVENTION,
      track: z.string().describe("Track id or name"),
      curve: z.enum(["expression", "modulation"]).describe("expression = CC11, modulation = CC1"),
      lines: z.string().describe("One per line: '17-20 40>100', '21 100', '25-26 clear'"),
      step: z.string().optional().describe("Ramp resolution: '1/16' (default), '1/8', '1/32'"),
    },
    annotations: write,
  },
  {
    name: "set_harmony",
    title: "Write chords",
    description:
      "Write or change the chord symbols of the harmony ruler: one per line, position and symbol, e.g. '17 Am', '17.3 F/A', '18 E7sus4'. " +
      "A bare bar means its first beat. '18 -' clears the chord at that position. " +
      "clear_range: optional, removes every chord inside it first (to rewrite a passage). " +
      "The harmony ruler is what read_notes shows at the head of each bar; writing chords does not write notes.",
    inputSchema: {
      intervention_id: INTERVENTION,
      chords: z.string().describe("One chord per line: position and symbol"),
      clear_range: z.string().optional().describe(RANGE_HELP),
    },
    annotations: write,
  },
  {
    name: "set_sections",
    title: "Write sections",
    description:
      "Create, rename, move or remove sections of the form, one per line: 'Coro 17-24' creates; 's3 Coro final 41-48' changes section s3; " +
      "'s3 -' removes it. Section ids come from get_song_overview.",
    inputSchema: {
      intervention_id: INTERVENTION,
      sections: z.string().describe("One section per line"),
    },
    annotations: write,
  },
  {
    name: "set_song_properties",
    title: "Song properties",
    description:
      "Change the title, concept, tempo, meter or key of the song. tempo and key are those at the start; " +
      "changes along the song go with set_tempo_changes and set_key_changes. " +
      "concept: the song's intention and limits in a few sentences, in the user's language ('Orquesta infectada. Dura 1:12, como los créditos; se exportará a Vital y Kontakt'). " +
      "Every AI reads it first in get_song_overview, and analyze checks a duration or tempo written in it. Write it for a new piece; if the user wrote it, change it only when they ask. '' removes it. " +
      "tempo in BPM (quarter notes per minute); meter like '3/4' or '6/8'; key like 'A minor', 'Eb major', 'F# minor'. " +
      "Changing the meter keeps every note where it is in time, so bar numbers change: tell the user.",
    inputSchema: {
      intervention_id: INTERVENTION,
      title: z.string().optional(),
      concept: z.string().max(1000).optional().describe("The intention, then the limits (duration, tempo, where the sound will go); '' removes it"),
      tempo: z.number().min(10).max(400).optional().describe("BPM"),
      meter: z.string().optional().describe("E.g. '3/4'"),
      key: z.string().optional().describe("E.g. 'A minor'"),
    },
    annotations: write,
  },
  {
    name: "set_tempo_changes",
    title: "Tempo changes",
    description:
      "Write the tempo changes after the start, one per line; the list replaces the current one (read it in get_song_overview first, and keep what you don't mean to change). " +
      "'17.1 60' jumps to 60 BPM there; '21.1 rit 50' slows down from the previous point and reaches 50 there; '25.1 accel 72' speeds up the same way; " +
      "'24.3 fermata' holds that beat twice as long (a fermata) and comes back to the tempo; 'fermata 3' three times; 'fermata 2 1/2' for a half note. " +
      "'' removes every change. The tempo at 1.1 is set_song_properties tempo. Notes stay where they are in bars; what changes is how long they last, so say how the duration changes.",
    inputSchema: {
      intervention_id: INTERVENTION,
      changes: z.string().describe("One per line, e.g. '51.1 rit 66\n52.1 58'; '' for none"),
    },
    annotations: write,
  },
  {
    name: "set_key_changes",
    title: "Key changes",
    description:
      "Write the key changes after the start, one per line, each from a bar line on; the list replaces the current one. " +
      "'17 C major', 'c. 25 La menor', or a section's name: 'Coro D major'. '' removes every change. The key at bar 1 is set_song_properties key. " +
      "Notes do not move: this says which key the music is in from there (note names, scale degrees in move_notes, and analyze follow it).",
    inputSchema: {
      intervention_id: INTERVENTION,
      changes: z.string().describe("One per line, e.g. '17 C major'; '' for none"),
    },
    annotations: write,
  },
  {
    name: "add_track",
    title: "Add a track",
    description:
      "Create a track. instrument: a name from list_instruments (e.g. 'Cellos', 'Chelos') or a General MIDI program number; " +
      "sound: optional, a sound from an installed bank as 'bank file / sound name' (from list_instruments with bank), or a plugin as 'plugin / <name>' (e.g. 'plugin / Kontakt 8'), or 'Transitions', Four Hands' own instrument of transition effects. " +
      "color: optional; by default the first colour no other track uses. Returns the track id.",
    inputSchema: {
      intervention_id: INTERVENTION,
      name: z.string().describe("Track name as the user will read it, in their language"),
      instrument: z.string().optional().describe("From list_instruments; piano if omitted"),
      sound: z.string().optional().describe("'bank file / sound name', 'plugin / <name>' or 'Transitions'"),
      color: z.string().optional().describe(COLOR_HELP),
    },
    annotations: write,
  },
  {
    name: "update_track",
    title: "Change a track",
    description:
      "Change a track's name, instrument, installed sound, volume (0-100), pan (-100 left to 100 right), mute or colour. Reverb is not a track setting: a bus with a reverb and a send to it (set_mix), or a 'reverb' effect on the track (add_effect). " +
      "sound: 'bank file / sound name', 'plugin / <name>' (a plugin from list_instruments), 'Transitions' (Four Hands' own transition effects), or 'default' to go back to the built-in sound. A track has one sound: a built-in one or a bank's replaces its plugin. " +
      "To balance several tracks at once, use set_mix. The current mix is in get_song_overview.",
    inputSchema: {
      intervention_id: INTERVENTION,
      track: z.string().describe("Track id or name"),
      name: z.string().optional(),
      instrument: z.string().optional(),
      sound: z.string().optional(),
      volume: z.number().min(0).max(100).optional(),
      pan: z.number().min(-100).max(100).optional(),
      mute: z.boolean().optional().describe("Silence the whole track (an arrangement decision)"),
      color: z.string().optional().describe(COLOR_HELP),
      output: z.enum(["here", "midi_out"]).optional().describe("Where it sounds: 'here' in Four Hands, or 'midi_out': in another program, through the MIDI port of the settings"),
      guide: z.boolean().optional().describe("An audio track: show its waveform over the piano roll"),
    },
    annotations: write,
  },
  {
    name: "set_sampler",
    title: "Play a sound with the keys",
    description:
      "Four Hands' own sampler: a track that plays one sound with its notes. Makes a new track, or changes the sampler of one; only what you give changes. Three modes: " +
      "'keyboard' (each key plays the sound higher or lower, as a tape does: higher is also shorter; root is the key that plays it as it is), " +
      "'slices' (2 to 16 equal parts, one per key from C3 up, at the same height: write them with add_notes, C3 the first, C#3 the second…) and " +
      "'loop' (a moment of the sound goes round while the note lasts: pads and drones out of anything; under 100 ms it buzzes). " +
      "The answer says what it has now and the shape of the sound: how loud it is along it, its hits and its silences. You cannot hear it: say what you did and ask how it sounds. " +
      "To move Tune, Filter, Loop position, Loop size or Volume along the song, automate 'instrument: Filter'. One sound per track: for two, two tracks.",
    inputSchema: {
      intervention_id: INTERVENTION,
      track: z.string().optional().describe("The track, id or name. A new one if omitted"),
      name: z.string().optional().describe("For a new track, its name; the sound's if omitted"),
      sound: z.string().max(1000).optional().describe("An audio file's whole path (a sample from find_samples too), or an audio clip of the song by its id, 'p12': what the clip plays. Its first 60 s"),
      mode: z.enum(["keyboard", "slices", "loop"]).optional(),
      root: z.string().optional().describe(`The note the sound is, when what Four Hands worked out is wrong. ${PITCH_HELP}`),
      start: z.number().min(0).max(100).optional().describe("Where the part used starts, % of the sound"),
      end: z.number().min(0).max(100).optional().describe("Where it ends, %"),
      reverse: z.boolean().optional().describe("Backwards. Slices then start from the end of the sound"),
      slices: z.number().int().min(2).max(16).optional(),
      loop_position: z.number().min(0).max(100).optional().describe("Loop: where its window starts, % of the sound"),
      loop_size: z.number().min(30).max(2000).optional().describe("Loop: how long its window is, ms (250 by default)"),
      tune: z.number().min(-24).max(24).optional().describe("Semitones"),
      filter: z.number().min(100).max(20000).optional().describe("Low-pass, Hz; 20000 leaves it open"),
      attack: z.number().min(2).max(3000).optional().describe("ms"),
      release: z.number().min(20).max(5000).optional().describe("ms until it is silent once the key is up"),
      volume: z.number().min(-36).max(24).optional().describe("dB, for a sound that comes too loud or too soft; to balance, set_mix"),
    },
    annotations: write,
  },
  {
    name: "set_mix",
    title: "Balance the mix",
    description:
      "Set volume, pan, mute, routing and sends of several tracks and buses (and the master's volume) in one step, one per line: the track or bus (id or name), then any of " +
      "'vol 70' (0-100), 'pan -30' (-100 left to 100 right; also 'pan L30', 'pan R20', 'pan C'), 'mute' or 'unmute', 'solo' or 'unsolo', " +
      "'to Voces' (where its sound goes after the fader: a bus, or 'to master'), 'send Delay 25' (a send to a bus, 0-100, after the fader; add 'pre' for before it), 'nosend Delay'. " +
      "E.g. 't1 vol 65 pan -40', 'Violines vol 80 pan L25 send Reverb 35', 'Bateria mute', 'Violín 1 to Cuerdas', 'Cuerdas vol 85 to Mix bus', 'Voz send Delay 20'. Read the current mix in get_song_overview first. " +
      "A line 'master vol 90' sets the master fader (0-100, 100 = 0 dB, the default): lower it only to take the whole mix down, not to fix one track. " +
      "Reverb places a track in depth: more send to a reverb bus sounds further back (no reverb bus yet: add_bus with reverb: true). Keep bass, drums and fast or short parts drier, and remember " +
      "tracks sounding in the user's DAW get their send to the reverb bus as CC91, where their own reverb may already be on. " +
      "A bus groups tracks (subgroup: one fader and one chain of effects for all the strings) or takes sends (a reverb or delay shared by many). Buses chain (Voces → Mix bus → Master) and never loop. " +
      "You cannot hear the result: describe what you changed and why, and let the user listen. " +
      "'solo' and 'unsolo' work too: solo is for listening to a few tracks apart, never a way to mix, so take it off when done.",
    inputSchema: {
      intervention_id: INTERVENTION,
      mix: z.string().describe("One track or bus per line, e.g. 't1 vol 65 pan -40' or 'Cuerdas to Mix bus'"),
    },
    annotations: write,
  },
  // Library cards (05/11/2026): what a sample library responds to, in the user's catalog.
  {
    name: "set_library_card",
    title: "Fill a library card",
    description:
      "Write what the sample library a plugin track plays responds to, so you (and the user) know it in every song that uses it: the card lives in the user's catalog, " +
      "outside the song, and the track links it. The overview shows each plugin track's card, or that it has none. Fill it from what you measured or the user told you " +
      "(after a dynamics test: velocity layers, CC11, CC1), never from guesses. Only the fields you pass change. " +
      "velocity / expression / modulation: 'yes', 'weak', 'no' or 'untested', then optionally ': ' and a short note ('weak: only from v80 up'). " +
      "range: the keys that sound, in Four Hands' scientific pitch (middle C = C4): 'C2-C6'. Kontakt numbers octaves one lower (its C3 is C4 here): convert what its keyboard shows. " +
      "keyswitches: 'C1 Sustain, C#1 Staccato' (same numbering; 'none' clears them). own_reverb: 'off', 'on' or 'none' (it has none). " +
      "The user reads the card: write names, notes and 'why' in the user's language. A track without a card gets a new one named 'name' (required then); 'use' links an existing card of the catalog by its name instead; 'unlink' true leaves the track without a card (the card stays in the catalog). Linking is one undo step in the song; the card's content is not undone.",
    inputSchema: {
      intervention_id: INTERVENTION,
      track: z.string().describe("A track that sounds through a plugin: id or name"),
      use: z.string().optional().describe("Link this existing card (its name) instead of creating one"),
      unlink: z.boolean().optional().describe("true, alone: the track no longer has a card"),
      name: z.string().optional().describe("The library and instrument, e.g. 'Symphonic Strings · Violas'"),
      velocity: z.string().optional(),
      expression: z.string().optional().describe("CC11"),
      modulation: z.string().optional().describe("CC1"),
      range: z.string().optional().describe("e.g. 'C2-C6' (middle C = C4), or 'none'"),
      keyswitches: z.string().optional().describe("e.g. 'C1 Sustain, C#1 Staccato', or 'none'"),
      own_reverb: z.enum(["off", "on", "none"]).optional(),
      notes: z.string().optional().describe("Anything else worth knowing when writing for it"),
      why: z.string().optional().describe("What you based it on, shown to the user in their language: 'tras la prueba de dinámica'"),
    },
    annotations: write,
  },
  // F2.2 part D (04/11/2026): buses. Routing and sends go through set_mix.
  {
    name: "add_bus",
    title: "Add a bus",
    description:
      "Make a bus: a channel with its own effects, fader and output, fed by tracks (their output) or by sends. " +
      "A subgroup: give the tracks that go into it ('tracks') and add effects with add_effect on the bus (e.g. a compressor for all the strings). " +
      "A return for sends: put a 'reverb' or a 'delay' on it and send to it with set_mix ('Voz send Delay 20'); 'reverb: true' or 'delay: true' adds Four Hands' own. " +
      "'to' chains it into another bus (Voces → Mix bus); by default it goes to the Master. A new song has no buses: look at the overview first and reuse a bus that does the job. One undo step.",
    inputSchema: {
      intervention_id: INTERVENTION,
      name: z.string().min(1).max(60).describe("The bus's name in the user's language, e.g. 'Cuerdas', 'Delay'"),
      tracks: z.array(z.string()).optional().describe("Tracks whose sound goes into it (their output), by id or name"),
      to: z.string().optional().describe("Another bus it goes into; the Master if left out"),
      reverb: z.boolean().optional().describe("Put Four Hands' reverb on it, all wet (a reverb return)"),
      delay: z.boolean().optional().describe("Put Four Hands' delay on it, all wet, a quarter note at the song's tempo (a delay return)"),
      color: z.string().optional().describe("A palette colour name, as for tracks"),
    },
    annotations: write,
  },
  {
    name: "remove_bus",
    title: "Remove a bus",
    description:
      "Delete a bus and its effects. What went through it goes on to where the bus went (the next bus or the Master); sends to it are dropped. Tell the user what moved. One undo step.",
    inputSchema: {
      intervention_id: INTERVENTION,
      bus: z.string().describe("The bus's id or name"),
    },
    annotations: destructive,
  },
  // F2.2 part C (03/11/2026): insert effects. Four Hands' own (EQ, compressor, limiter) keep their
  // parameters in the song; a plugin effect's parameters are the plugin's, read through the engine.
  {
    name: "add_effect",
    title: "Add an insert effect",
    description:
      "Put an effect on a track's or bus's chain (after its sound, before its fader) or on the Master ('master'). " +
      "Four Hands' own: 'eq' (low and high cut, low and high shelf, two bells; each shelf and bell can be dynamic, 'Low-mid dynamic: on' with 'Low-mid range: -4 dB' (negative cuts when its frequency stands out, positive lifts), automatic threshold and times unless 'Low-mid auto: off'), " +
      "'compressor' (also mix for parallel compression, range as a cap on the reduction, hold, detector Peak or RMS), 'limiter' (its ceiling is a true peak, dBTP: what get_levels and analyze_mix measure; 5 ms look-ahead, the engine keeps the other tracks in time), " +
      "'reverb' (the song's GS reverb: mix, time, tone, pre-delay; all wet on a bus, lower its mix on a track), " +
      "'delay' (repeats synced to the song's tempo: 'Note: 1/8 dotted', '1/4 triplet'…, or 'Sync: off' and 'Time: 300 ms'; feedback, mix, low and high cut on the repeats, ping-pong). " +
      "For mastering (or a bus): 'multiband' (three bands, four with '4 bands: on'; crossovers, and per band threshold, ratio, attack, release, gain, solo and bypass, e.g. 'Low threshold: -24 dB', 'Low ratio: 2'; it starts gentle, 1.5:1 at -12 dB), " +
      "'width' (stereo width per band, 0 % mono to 200 %, and 'Mono below: on' with its frequency, for the lows in the centre), " +
      "A compressor or an EQ with dynamic bands can listen to another track's notes instead of its own sound: 'Listen to: Melody' (or 'Listen to: own'); it acts a little before each note, as the score is known, and follows the notes' velocity and expression (CC11), and CC1 where the library card says it makes the dynamics, so a crescendo written with CC11 moves it too. The way to make the accompaniment step aside when the melody plays: a compressor with 'Range: 3 dB'. " +
      "'saturation' ('Character: Tape' or 'Tube', drive, tone -100 dark to +100 bright, mix, output, 'Auto gain' on by default so With / Without is not louder). " +
      "'curves' (movement for electronic music: the time, the bits, a distortion, a filter, a noise, the volume, the width and the pan drawn by curves that repeat with the bars: sidechain-style pumping, rhythmic gates, filter sweeps, distorted or bit-crushed hits, auto-pan, sounds that open up, repeats, half-time, tape stops). It does nothing until you draw one, as a ready-made shape or as points: " +
      "'Volume curve: pump' (also gate, rise, fall), 'Filter curve: open' (close, open and close), 'Distortion curve: hit' (rise, on and off, steady), 'Time curve: tape stop' (half-time, reverse, repeat 4), 'Bits curve: hit' (break down, on and off, steady), 'Noise curve: breath' (rise, rising hits, steady), 'Width curve: open' (close, breathe, wide), 'Pan curve: sway' (side to side, cross, drift away), or 'Volume curve: 0 0% curve 5, 3/4 100%, 1 100%': each point is its place inside the curve (0 to 1, as a fraction), its height in % and the shape of the way to the next " +
      "(line if left out, curve 30 slow then fast, curve -30 fast then slow, s 30, sine, hold, pulse 4, wave 4, stairs 4). 'none' takes a curve away. How long it lasts is 'Volume every: 1/4' (1/64 to 8 bars, with triplets and dotted), always on the grid. " +
      "The time curve's height is how far back it listens, in lengths of the curve: 0% to 50% in a straight line is half speed, 0% to 200% is backwards, a hold repeats. The filter goes from 'Filter from' (at 0%) to 'Filter to' (at 100%), Low-pass, High-pass or Band-pass, with resonance and drive. " +
      "The distortion's height is how hard it pushes, up to 'Distortion drive: 24 dB' at 100%, clean at 0%: 'Distortion type: Soft', Hard, Fold or Rectify, with tone; its level is kept, so more is dirtier, not louder. " +
      "The bits go from clean (0%) to 'Bits rate: 2.2 kHz' and 'Bits depth: 3 bits' (100%), at the same level. The noise is added to the sound and follows it, so where the sound is silent there is none (a riser over silence is a note of the transitions instrument): from 'Noise from: 1.5 kHz' to 'Noise to: 12 kHz', and 'Noise follows: Each hit' or Overall level. " +
      "The width goes from mono (0%) through as it came (50%) to very wide (100%), and widens mono sounds too without changing what is heard in mono; the pan from left (0%) through the centre (50%) to right (100%). They go in the order time, bits, distortion, filter, noise, volume, width, pan. " +
      "Each curve can act on some bands only, and the rest goes past it untouched: 'Volume bands: low' pumps only the lows, 'Distortion bands: mid, high' keeps the bass clean (low, mid, high or all; the width and the noise start at mid + high, and for the noise they are the bands it listens to); the cuts, 'Low/Mid crossover: 200 Hz' and 'Mid/High crossover: 3 kHz', are the same for all of them. " +
      "'Listen to: Drums, note 36' starts the curves with each note of another track (or any note of it, without the pitch), drawn once, or 'Repeat after a note: on'. " +
      "For a curve in only some bars, set its amount to 0 and automate it: 'Time amount: 0', then automate 'x5: Time amount' with '12 100'. Automate 'Volume every' to speed a gate up, one value per span ('9-12 1/8', '13-14 1/16'). " +
      "Several at once (a tape stop in one bar and a repeat in another) are several 'curves' effects. " +
      "Or a plugin effect by its name, as list_instruments lists the user's plugins (e.g. 'Pro-Q 3', 'Valhalla VintageVerb'). " +
      "It starts neutral (an EQ flat, a compressor at -18 dB 3:1): shape it with set_effect. Prefer fixing the arrangement when that is the cause; " +
      "use effects for what only they can do. You cannot hear the result: measure with get_levels and let the user listen (B compares with and without).",
    inputSchema: {
      intervention_id: INTERVENTION,
      track: z.string().describe("Track or bus id or name, or 'master'"),
      effect: z.string().describe("'eq', 'compressor', 'limiter', 'reverb', 'delay', 'multiband', 'width', 'saturation', 'curves', or a plugin effect's name"),
      position: z.number().int().min(1).optional().describe("Place in the chain, 1 = first; the end if left out"),
      settings: z.string().optional().describe("Optional, as in set_effect: one per line, 'name: value'"),
      name: z.string().max(60).optional().describe("Optional: a name for it in the user's language, when there are several alike (e.g. 'EQ graves')"),
    },
    annotations: write,
  },
  {
    name: "set_effect",
    title: "Adjust an effect",
    description:
      "Change an effect's parameters, one per line, 'name: value', in one undo step. " +
      "Own effects: names as list_effect_parameters gives them, values with or without units ('Threshold: -24 dB', 'Ratio: 4', 'Attack: 5 ms', 'Low cut: on', 'Low cut freq: 90 Hz', 'High-mid gain: -3 dB', 'High-mid Q: 2'; the curves of 'curves' as add_effect says, 'Volume curve: gate'). " +
      "Plugin effects: the plugin's own parameter names and its value texts ('Output Gain: -3 dB'); read them first with list_effect_parameters. " +
      "'Bypass: on' or 'off' for any effect, and 'Name: EQ graves' to name it (an empty name goes back to what it is). " +
      "The user names effects too (three EQs: 'EQ graves', 'EQ medios'…): use their names when you talk about them. Say what you changed and why; the user hears it and can undo it.",
    inputSchema: {
      intervention_id: INTERVENTION,
      effect: z.string().describe("The effect's id, e.g. 'x3'"),
      settings: z.string().describe("One per line, 'name: value'"),
    },
    annotations: write,
  },
  {
    name: "automate",
    title: "Automate the mix",
    description:
      "Make a mix parameter move over time (F2.4): a track's, a bus's or the Master's volume ('vol', dB), balance ('pan': C, L30, R30), a send's level ('send Reverb', dB), " +
      "a parameter of one of its effects ('x4: High cut freq', 'EQ graves: High-mid gain', 'Ozone: Maximizer Threshold') or of its instrument plugin ('instrument: Filter 1 Cutoff'). " +
      "One line per span of bars: '<bars> <from>><to>' a straight line from the start of the span to its end (e.g. '17-24 -12>-4'), '<bars> <value>' held across the span, '<bars> clear' to drop the points inside it, or 'all clear' to remove the lane. " +
      "Each line changes only its bars: where its span ends the lane goes back to what it was there, so a rise that must stay needs its own line after it ('25-40 -4'). " +
      "Between points the value goes in a straight line (in dB for volumes and sends); a new lane keeps the static value outside its spans. The lane overrides the fader or the effect's setting while it exists; " +
      "set_mix on an automated volume or send moves its whole curve. " +
      "Use automation for balance and space (a part that must come forward or make room, a reverb that opens in the bridge, a delay on the last word, the Master at the climax), " +
      "NOT for musical dynamics: a crescendo is velocity, expression (CC11) or dynamics (CC1, per the library card) in the score, because an instrument played louder changes its colour and a fader does not. " +
      "Check it with analyze_mix (render: true) per section, and say what you automated and why. " +
      `Bars: ${RANGE_HELP}`,
    inputSchema: {
      intervention_id: INTERVENTION,
      channel: z.string().describe("A track or bus (id or name), or 'master'"),
      parameter: z.string().describe("'vol', 'pan', 'send <bus>', '<effect>: <parameter>' or 'instrument: <parameter>'"),
      lines: z.string().describe("One per line: '17-24 -12>-4', '25-40 -4', '41-44 clear', 'all clear'"),
    },
    annotations: write,
  },
  {
    name: "read_automation",
    title: "Read the mix automation",
    description:
      "The mix automation's points: of one channel (a track, a bus or 'master') or of the whole song, optionally inside some bars. " +
      "Each lane says what it moves and its points as 'bar.beat value'; two points one tick apart are a jump, written '25.1 −4 dB → −3 dB'. Between points, straight lines. Read-only.",
    inputSchema: {
      channel: z.string().optional().describe("A track or bus (id or name), or 'master'. Absent: every channel with automation"),
      range: z.string().optional().describe(RANGE_HELP),
    },
    annotations: readOnly,
  },
  {
    name: "list_effect_parameters",
    title: "Read an effect's parameters",
    description:
      "An effect's parameters with their current values (and ranges, for Four Hands' own). For a plugin effect, its own list from the engine; " +
      "some plugins have hundreds: use search. Read-only.",
    inputSchema: {
      effect: z.string().describe("The effect's id, e.g. 'x3'"),
      search: z.string().optional().describe("Only parameters whose name contains this"),
    },
    annotations: readOnly,
  },
  {
    name: "remove_effect",
    title: "Remove an effect",
    description: "Take an effect out of its chain. Only when the user asks or agrees, or to undo your own. The user can undo it.",
    inputSchema: {
      intervention_id: INTERVENTION,
      effect: z.string().describe("The effect's id, e.g. 'x3'"),
    },
    annotations: destructive,
  },
  {
    name: "move_effect",
    title: "Move an effect",
    description: "Move an effect to another place in its chain (position 1 = first), or to another track's chain or the Master's.",
    inputSchema: {
      intervention_id: INTERVENTION,
      effect: z.string().describe("The effect's id, e.g. 'x3'"),
      position: z.number().int().min(1).describe("New place, 1 = first"),
      track: z.string().optional().describe("Another track (id or name) or 'master'; its own chain if left out"),
    },
    annotations: write,
  },
  {
    name: "duplicate_track",
    title: "Duplicate a track",
    description:
      "The same track again, right under it: its instrument with everything loaded and set in it (the instrument inside a sampler, a synth's patch), its whole effect chain with its settings, its mix, output, sends and library card. " +
      "By default it is empty, ready for another part with that sound; 'with_content' true brings its notes or audio clips, pedal, curves and automation too. " +
      "Copied notes are yours. Use it instead of building the chain again with add_track and add_effect. Returns the new track.",
    inputSchema: {
      intervention_id: INTERVENTION,
      track: z.string().describe("Track id or name"),
      name: z.string().max(200).optional().describe("The new track's name; by default the same with the next number, 'Piano 2'"),
      with_content: z.boolean().optional().describe("true: with its music; by default, empty"),
    },
    annotations: write,
  },
  {
    name: "move_parts",
    title: "Move or copy parts",
    description:
      "Move or copy parts in the arrangement: the phrases of a MIDI track or the clips of an audio track, by the ids get_song_overview gives ('p3'). Notes, sustain pedal and expression go with a phrase; a clip keeps its tempo, key, fades and volume. " +
      "Say where with 'to' (the bar.beat where the earliest of them starts; the others keep their distance) or 'by' ('+4 bars', '-1/8'), and 'to_track' for another track (with parts of several tracks, where the topmost goes; the others keep their distance). Audio only goes to audio tracks, and phrases to MIDI ones. " +
      "'copy' true leaves the original; without 'to', 'by' or 'to_track' the copy goes right after. 'times' repeats the copy one after another. " +
      "It is the way to rearrange a recorded voice: split_part first, then move the pieces. " +
      "If something is already there it is refused and says what; 'replace' true covers it, as dropping one part over another does: what is under it goes.",
    inputSchema: {
      intervention_id: INTERVENTION,
      parts: z.array(z.string().max(200)).min(1).max(64).describe("Part or clip ids, or names if there is only one with it"),
      to: z.string().max(40).optional().describe("Where the earliest one starts, e.g. '17.1' or '17.3+1/2'"),
      by: z.string().max(40).optional().describe("How far, e.g. '+4 bars', '-1/4'"),
      to_track: z.string().max(200).optional().describe("Track id or name"),
      copy: z.boolean().optional().describe("true: copy; by default they move"),
      times: z.number().int().min(1).max(99).optional().describe("With copy: how many copies, one after another"),
      replace: z.boolean().optional().describe("true: cover what is already there"),
      base_revision: BASE,
    },
    annotations: write,
  },
  {
    name: "split_part",
    title: "Split a part",
    description:
      "Cut a phrase or an audio clip in two or more, at one or several positions inside it. Nothing changes in what sounds: a note that crosses the cut stays whole in the part where it starts, and the audio goes on without a gap. " +
      "Afterwards each piece can be moved, copied, removed or, in audio, given its own volume and fades (set_clip). Returns the pieces in order.",
    inputSchema: {
      intervention_id: INTERVENTION,
      part: z.string().max(200).describe("Part or clip id, or its name"),
      at: z.array(z.string().max(40)).min(1).max(64).describe("Where to cut, bar.beat: ['17.1', '19.3+1/2']"),
    },
    annotations: write,
  },
  {
    name: "remove_parts",
    title: "Remove parts",
    description:
      "Remove phrases, with their notes, pedal and expression, or audio clips. Only what the user asked to take out: say what goes. The audio file itself is not deleted. " +
      "Refused if the user changed after the revision you read any of those notes. The user can undo it.",
    inputSchema: {
      intervention_id: INTERVENTION,
      parts: z.array(z.string().max(200)).min(1).max(64).describe("Part or clip ids, or names"),
      base_revision: BASE,
    },
    annotations: destructive,
  },
  {
    name: "move_track",
    title: "Reorder a track",
    description: "Move a track to another place in the track list (position 1 = top). Only the order changes, not the music.",
    inputSchema: {
      intervention_id: INTERVENTION,
      track: z.string().describe("Track id or name"),
      position: z.number().int().min(1).describe("New position, 1 = top"),
    },
    annotations: write,
  },
  {
    name: "remove_track",
    title: "Remove a track",
    description:
      "Remove a track and all its notes. Only when the user asks for it or clearly agrees: say what will go. " +
      "Refused if the user changed after the revision you read any note of that track. The user can undo it in one step.",
    inputSchema: {
      intervention_id: INTERVENTION,
      track: z.string().describe("Track id or name"),
      base_revision: BASE,
    },
    annotations: destructive,
  },
  {
    name: "annotate",
    title: "Add a note in words",
    description:
      "Leave a short text annotation over some bars (and optionally some tracks), visible on the Notes ruler above the score: an idea, a question, a reminder. " +
      "With id, rewrite one of your annotations instead (text, and range or tracks if given): keep the score's notes true to the music " +
      "rather than adding new ones on top of old ones. The user's annotations are theirs. " +
      `range: ${RANGE_HELP}`,
    inputSchema: {
      intervention_id: INTERVENTION,
      range: z.string().optional().describe(`${RANGE_HELP} Required for a new annotation`),
      tracks: TRACKS,
      text: z.string().describe("In the user's language"),
      id: z.string().optional().describe("An annotation of yours to rewrite, e.g. 'a3'"),
    },
    annotations: write,
  },
  {
    name: "remove_annotations",
    title: "Remove annotations",
    description:
      "Remove annotations of yours that no longer describe the music (an earlier version, bars that moved). " +
      "ids from get_song_overview, or a range: every annotation of yours that starts there. The user's annotations stay, unless they ask you to remove them: then their ids and 'the_users' true.",
    inputSchema: {
      intervention_id: INTERVENTION,
      ids: z.array(z.string()).optional().describe("E.g. ['a1', 'a2']"),
      range: z.string().optional().describe(RANGE_HELP),
      the_users: z.boolean().optional().describe("With ids: also annotations the user wrote. Only when they asked for it"),
    },
    annotations: destructive,
  },

  // -------------------------------------------------------------------------
  // The rest of the app (30/12/2026; docs/mcp.md, 7.1): what the user does with their hands, their AI can do.
  {
    name: "edit_parts",
    title: "Edit parts",
    description:
      "What the arrangement does with parts (phrases and audio clips) that move_parts, split_part and remove_parts do not: " +
      "'rename' them; 'resize' one (its start or its end; a phrase never leaves its own notes out, an audio clip shows more or less of its file); " +
      "'join' two or more of the same track into one; 'add' an empty phrase to a track.",
    inputSchema: {
      intervention_id: INTERVENTION,
      action: z.enum(["rename", "resize", "join", "add"]),
      parts: z.array(z.string()).optional().describe("Ids (get_song_overview, 'p3') or names. One for 'resize'; not for 'add'"),
      name: z.string().max(200).optional().describe("For 'rename', and optional for 'add'"),
      start: z.string().optional().describe(`For 'resize' and 'add'. ${POSITION_HELP}`),
      end: z.string().optional().describe("For 'resize' and 'add': where it ends, not included, e.g. '9.1' to fill up to the end of bar 8"),
      track: z.string().optional().describe("For 'add': track id or name"),
      base_revision: BASE,
    },
    annotations: write,
  },
  {
    name: "update_bus",
    title: "Change a bus",
    description: "Change a bus's name, its colour or its place among the buses. Its fader, balance, mute, solo, output and sends go with set_mix.",
    inputSchema: {
      intervention_id: INTERVENTION,
      bus: z.string().describe("Bus id or name"),
      name: z.string().max(200).optional(),
      color: z.string().optional().describe(COLOR_HELP),
      position: z.number().int().min(1).optional().describe("New place, 1 = first"),
    },
    annotations: write,
  },
  {
    name: "freeze_tracks",
    title: "Freeze tracks",
    description:
      "Freezes tracks that play through a plugin: each one becomes rendered audio and its plugin leaves the engine, so a song with many samplers plays without cuts. The music stays: nothing is lost, and unfreezing brings the plugin back as it was. " +
      "'freeze' (with its effects inside unless with_effects is false; its fader, balance, sends and automation of the mix keep working), 'unfreeze', " +
      "'refreeze' (render it again: the overview says when the tempo changed since), 'to_audio' (its sound as a new audio track under it; the frozen one stays, muted), 'cancel' (a freeze under way). " +
      "A frozen track's notes, parts and instrument cannot change: to change them, unfreeze it, write, and freeze it again; tell the user you do. " +
      "Rendering stops playback and takes up to the length of the song. One undo step of its own: no intervention, and end yours first.",
    inputSchema: {
      action: z.enum(["freeze", "unfreeze", "refreeze", "to_audio", "cancel"]),
      tracks: z.array(z.string()).optional().describe("Track ids or names; needed except for 'cancel'"),
      with_effects: z.boolean().optional().describe("For 'freeze': its effects inside the audio, which frees them too (default true)"),
    },
    annotations: write,
  },
  {
    name: "undo",
    title: "Undo and redo",
    description:
      "Undoes or redoes steps of the song, as Ctrl+Z and the history panel do: the last ones, whoever made them (one intervention of yours is one step). " +
      "'go_to' goes back or forward to right after a step of get_history (its revision, 'r120'); 'r0' is the song as it was opened. " +
      "To take back your own last intervention, or when the user asks; if the step is the user's, only when they ask. What is undone can be redone until something new is written. End your intervention first.",
    inputSchema: {
      action: z.enum(["undo", "redo", "go_to"]),
      steps: z.number().int().min(1).max(100).optional().describe("For 'undo' and 'redo': how many (default 1)"),
      revision: z.string().optional().describe("For 'go_to', e.g. 'r120'"),
    },
    annotations: write,
  },
  {
    name: "resolve_proposal",
    title: "Accept or discard",
    description:
      "Accepts or discards a pending proposal (when the user reviews what you write as proposals). The decision is the user's: call it only when they have told you in the conversation what to do with it, never on your own. get_user_context lists the pending ones.",
    inputSchema: {
      action: z.enum(["accept", "discard"]),
      proposal: z.string().optional().describe("Its id; not needed when there is only one"),
    },
    annotations: write,
  },
  {
    name: "playback",
    title: "Play and stop",
    description:
      "The transport: 'play' (from the cursor, or from 'from'), 'stop', 'record' (the MIDI keyboard on the active track, with its count-in; again or 'stop' ends the take), or no action to only change the rest. " +
      "'loop' sets the loop region or takes it off; 'metronome'; 'computer_keyboard' plays notes with the computer's keyboard; " +
      "'listen' hears the song 'with' or 'without' the pending proposal or your last intervention. " +
      "The user hears it: play when they ask, or when what they asked needs it (get_levels and analyze_mix read the last playback; analyze_mix can also measure without playing). It answers at once, without waiting for the end.",
    inputSchema: {
      action: z.enum(["play", "stop", "record"]).optional(),
      from: z.string().optional().describe(`Where it starts, and where the cursor stays: ${POSITION_HELP} Also 'section:Coro' or 'loop'`),
      loop: z.string().optional().describe(`${RANGE_HELP} Or 'off'`),
      metronome: z.boolean().optional(),
      computer_keyboard: z.boolean().optional(),
      listen: z.enum(["with", "without"]).optional(),
    },
    annotations: write,
  },
  {
    name: "set_view",
    title: "Move the view",
    description:
      "What the user sees and holds: the active track, the selection, the cursor, the bars in sight, the editor or the console, the side column, the tool, the grid, the layers, and any window of the app or of a plugin. It changes nothing in the song. " +
      "When they ask ('open Kontakt', 'show me the chorus', 'select the melody'), or to leave ready what they are about to do. To show a place without taking them there, point_to.",
    inputSchema: {
      track: z.string().optional().describe("The active track: id or name"),
      select: z.string().optional().describe(`Notes of the active track: ${RANGE_HELP} Or note ids, 'n12 n13'; 'none' to clear`),
      select_parts: z.array(z.string()).optional().describe("Parts selected in the arrangement: ids or names; [] for none"),
      cursor: z.string().optional().describe(POSITION_HELP),
      show: z.string().optional().describe(`Bars that fill the piano roll: ${RANGE_HELP}`),
      show_arrangement: z.string().optional().describe("Bars that fill the arrangement; 'all' for the whole song"),
      rows: z.enum(["taller", "shorter"]).optional().describe("The piano roll's rows, one step"),
      main: z.enum(["piano_roll", "sampler", "console"]).optional().describe("What is under the arrangement ('sampler': the active track's, if it plays through one)"),
      console: z.enum(["wide", "narrow", "full", "normal"]).optional().describe("Wide or narrow strips; 'full' hides the arrangement, 'normal' brings it back"),
      side: z.enum(["track", "sounds", "ai", "closed"]).optional().describe("The side column"),
      tool: z.enum(["arrow", "pencil", "eraser", "zoom", "scissors"]).optional(),
      grid: z.enum(["off", "on", "1/1", "1/2", "1/4", "1/8", "1/16", "1/4t", "1/8t", "1/16t"]).optional(),
      lane: z.enum(["velocity", "pedal", "expression", "modulation"]).optional().describe("The lane under the piano roll"),
      automation_lanes: z.array(z.string()).optional().describe("The tracks, buses or 'master' whose automation lanes are open; [] closes them all"),
      authorship: z.boolean().optional().describe("The layer that colours who wrote each note"),
      scale: z.boolean().optional().describe("The layer that marks the notes of the key"),
      keyboard_guide: z.boolean().optional().describe("The on-screen guide of the computer keyboard as a piano"),
      note_names: z.enum(["solfege", "letters"]).optional().describe("Do Re Mi or C D E"),
      open: z
        .string()
        .optional()
        .describe(
          "'instrument Violines' or 'effect x3' (its window), 'settings' or 'settings ai|sound|plugins|midi|folders|advanced', 'export', 'freeze' (freeze several), 'samples' (the sample browser), " +
            "'folder songs|exports|backups|sounds|skills' and 'song folder' (in the system's file manager), 'tool soundTest|blind|devTools' (the test windows), or 'nothing' to close the app's windows",
        ),
      reset_layout: z.boolean().optional().describe("Sizes and panels as they come"),
    },
    annotations: { ...write, idempotentHint: true },
  },
  {
    name: "add_files",
    title: "Bring files in",
    description:
      "Brings files of the user's computer into Four Hands, as dropping them on the window does. By what they are: " +
      "audio (wav, aif, flac, mp3, ogg) as clips, on an audio track or on new ones; MIDI (.mid) as notes, on a track or on new ones; sound banks (.sf2, .sf3, .dls) to the user's banks; a skill (.zip) to the user's skills. " +
      "The files are copied and never change. Only files the user names or gave you the path of. Audio and MIDI go in one undo step per call: no intervention, and end yours first. Notes from a file are the user's.",
    inputSchema: {
      paths: z.array(z.string().max(1000)).min(1).max(50).describe("Whole paths on the user's computer"),
      track: z.string().optional().describe("An audio track for audio, a MIDI track for MIDI: id or name. New tracks if omitted"),
      at: z.string().optional().describe(`Where the first one starts (the cursor if omitted). ${POSITION_HELP}`),
    },
    annotations: write,
  },
  {
    name: "find_samples",
    title: "Find samples",
    description:
      "Looks in the user's own sample folders (Sounds › Samples), whatever the brand: loops and one-shots with their tempo, key, length and whole path. Those that go best with the song at the cursor come first: least stretching (counting half and double tempo) and least transposition. " +
      "What is not in the file's name was worked out by listening ('~') and can be wrong. You cannot hear them: go by name, folder, tempo and key, let the user hear the candidates (preview_sample) and let them choose.",
    inputSchema: {
      search: z.string().max(200).optional().describe("Words of the name, its folders or its tags, all of them: 'dark pad', 'kick', 'cinematic strings'. Sample packs are usually named in English"),
      kind: z.enum(["loops", "one_shots", "favourites"]).optional(),
      key: z.string().optional().describe("'song' (the same notes as the song's key), or a key: 'F# minor'"),
      tempo: z.string().optional().describe("'song' (near the song's, or its half or double), or BPM: '120', '118-124'"),
      tags: z.array(z.string().max(60)).max(10).optional().describe("Tags its library gave them, all of them, in English: 'cinematic', 'strings', 'dry'. Not every sample has them; an unknown one answers with the most used"),
      folder: z.string().max(1000).optional().describe("One of the user's folders, by path or name"),
      sort: z.enum(["fit", "name", "tempo"]).optional().describe("Default fit"),
      limit: z.number().int().min(1).max(50).optional().describe("Default 15"),
    },
    annotations: readOnly,
  },
  {
    name: "preview_sample",
    title: "Let the user hear a sample",
    description:
      "Plays a sample of the user's folders for them, over the song if it is playing, at its tempo and in its key, without putting it in the song. The browser opens on it. One at a time; 'stop' ends it. What you leave out stays as the user has it. You do not hear it: ask them.",
    inputSchema: {
      sample: z.string().max(1000).optional().describe("Its whole path in find_samples, or its name if there is only one"),
      stop: z.boolean().optional(),
      loop: z.boolean().optional(),
      with_song: z.boolean().optional().describe("Over the song, in its place of the bar; false: alone"),
      ...sampleFit,
    },
    annotations: { ...readOnly, readOnlyHint: false, idempotentHint: true },
  },
  {
    name: "use_sample",
    title: "Put a sample in the song",
    description:
      "Puts a sample of the user's folders in the song as an audio clip, one undo step: no intervention, and end yours first. The file is copied, the user's own never changes. Unless you say otherwise it follows the song's tempo (loops) and goes to its key. " +
      "Only what the user chose or asked you to choose.",
    inputSchema: {
      sample: z.string().max(1000).describe("Its whole path in find_samples, or its name if there is only one"),
      track: z.string().optional().describe("An audio track, id or name. A new one if omitted"),
      at: z.string().optional().describe(`Where it starts (the cursor if omitted). ${POSITION_HELP}`),
      ...sampleFit,
    },
    annotations: write,
  },
  {
    name: "references",
    title: "Reference tracks",
    description:
      "The user's reference tracks, to compare the mix with music they like: 'list' them, 'add' an audio file to their library and to the song, 'choose' the one in use, 'remove' it from the song, 'default' (every new song starts with it; on false: no longer), " +
      "'listen' (on: the reference sounds instead of the song; off: the song again) and 'match' (on: at the loudness of the mix). To measure against one, compare_reference.",
    inputSchema: {
      action: z.enum(["list", "add", "choose", "remove", "default", "listen", "match"]),
      reference: z.string().optional().describe("Its id or name; for 'add', the file's whole path"),
      on: z.boolean().optional().describe("For 'default', 'listen' and 'match' (default true)"),
    },
    annotations: write,
  },
  {
    name: "song_file",
    title: "Songs: open, save",
    description:
      "The File menu: 'list' the songs of the user's folder, 'new', 'open' (a .fourhands song, or a .mid as a new song), 'demo', 'save', 'save_as', 'export_midi'. " +
      "Four Hands saves by itself, so opening another song loses nothing, but it takes the user away from the one in front of them: only when they ask, and end your intervention first. " +
      "It never writes over a file that exists. After opening one, everything you knew about the song is of another: read it again.",
    inputSchema: {
      action: z.enum(["list", "new", "open", "demo", "save", "save_as", "export_midi"]),
      path: z.string().max(1000).optional().describe("For 'open', 'save_as' and 'export_midi': a whole path, or only a name for the user's songs folder"),
    },
    annotations: write,
  },
  {
    name: "get_settings",
    title: "Read the settings",
    description: "Every setting of the app and what it can be: the audio output, the protection against cuts, the MIDI port, the plugins and their folders, favourite and hidden sounds, skills, how you give opinions, how what you write goes in, the user's name. Read-only.",
    inputSchema: {},
    annotations: readOnly,
  },
  {
    name: "change_settings",
    title: "Change the settings",
    description:
      "Changes the app's settings, only the ones you pass. Only when the user asks for it or says yes: they are theirs, they stay for every song, and there is no undo. Read get_settings first. " +
      "Changing the output or the protection stops playback; if an output does not open, the engine goes back to the system's and the answer says so. " +
      "Looking for plugins opens each one and can take minutes; add only plugin folders the user names.",
    inputSchema: {
      output_mode: z.enum(["shared", "fast", "exclusive"]).optional(),
      output_device: z.string().max(300).optional().describe("Its name in get_settings, or 'system'"),
      output_rate: z.number().int().min(0).optional().describe("Hz, for 'fast' and 'exclusive'; 0: the device's"),
      output_buffer: z.number().int().min(0).optional().describe("Samples, for 'fast' and 'exclusive'; 0: the device's"),
      protection: z.enum(["off", "low", "medium", "high"]).optional().describe("Against cuts: more, safer and later"),
      midi_port: z.string().max(300).optional().describe("The MIDI output for tracks that sound in another program, or 'none'"),
      add_plugin_folder: z.string().max(1000).optional().describe("Whole path of a folder that exists"),
      remove_plugin_folder: z.string().max(1000).optional(),
      scan_plugins: z.boolean().optional().describe("true: look for plugins on the computer again"),
      favorite: z.array(z.string()).optional().describe("Sounds, plugins or effects to make favourites, by name"),
      unfavorite: z.array(z.string()).optional(),
      hide: z.array(z.string()).optional().describe("Plugins out of the Sounds browser, by name"),
      unhide: z.array(z.string()).optional(),
      category: z.string().max(300).optional().describe("Move a sound in the browser: '<sound>: <category>' (keys, strings, winds, brass, perc, synths, samplers, ideas, other)"),
      skills_on: z.array(z.string()).optional().describe("Names from get_settings"),
      skills_off: z.array(z.string()).optional(),
      opinions: z.enum(["direct", "gentle"]).optional().describe("How you give opinions"),
      writes: z.enum(["direct", "proposal"]).optional().describe("What you write: straight into the song, or as proposals the user reviews"),
      user_name: z.string().max(200).optional().describe("The artist in exported files"),
      add_sample_folder: z.string().max(1000).optional().describe("Whole path of a folder with samples, for the sample browser; only one the user names"),
      remove_sample_folder: z.string().max(1000).optional().describe("Out of the browser; its files are not touched"),
      rescan_samples: z.boolean().optional().describe("true: look at the sample folders again"),
      star_samples: z.array(z.string().max(1000)).max(100).optional().describe("Samples to make favourites, by whole path"),
      unstar_samples: z.array(z.string().max(1000)).max(100).optional(),
    },
    annotations: destructive,
  },
];

/**
 * Tools that may take as long as the song or longer (rendering, reading a clip, looking for plugins):
 * the bridge waits 20 minutes for them instead of 5 seconds. analyze_mix, only when it renders.
 */
export const SLOW_TOOLS: ReadonlySet<string> = new Set(["export_audio", "set_clip", "get_clip_notes", "freeze_tracks", "add_files", "references", "song_file", "change_settings", "playback", "set_view", "get_settings", "find_samples", "preview_sample", "use_sample", "set_sampler"]);

export interface PromptDefinition {
  name: string;
  title: string;
  description: string;
  argsSchema: z.ZodRawShape;
  render: (args: Record<string, string>) => string;
}

export const PROMPTS: readonly PromptDefinition[] = [
  {
    name: "compose_from_feelings",
    title: "Compose from feelings",
    description: "Describe what you want to convey and the AI proposes it in notes, explaining its choices.",
    argsSchema: { feeling: z.string().describe("What you want the music to convey") },
    render: ({ feeling }) =>
      `In Four Hands Studio, read the song and what I am looking at first (get_song_overview, get_user_context). ` +
      `I want this to convey: ${feeling ?? ""}. Write it in notes inside one intervention and explain your musical choices.`,
  },
  {
    name: "review_my_harmony",
    title: "Review my harmony",
    description: "The AI reads the harmony of your selection and talks through options, without writing until you ask.",
    argsSchema: {},
    render: () =>
      "In Four Hands Studio, read my selection (get_user_context, then read_notes with range 'selection') and talk me through its harmony " +
      "and a few options. Do not write anything until I ask.",
  },
  {
    name: "continue_my_idea",
    title: "Continue my idea",
    description: "The AI continues the selected phrase, respecting its style.",
    argsSchema: {},
    render: () =>
      "In Four Hands Studio, read my selection (get_user_context, then read_notes with range 'selection') and continue the phrase " +
      "right after it, in the same style, inside one intervention. Keep my notes as they are.",
  },
  {
    name: "call_the_jury",
    title: "Call the jury",
    description: "Three judges (craft, brief, destination) assess the piece with scores, a verdict and the three changes that matter most. Nothing changes unless you ask.",
    argsSchema: { range: z.string().optional().describe("What to judge, e.g. 'section:Coro' or '1-24'; the whole song if empty") },
    render: ({ range }) =>
      `In Four Hands Studio, call the jury on ${range?.trim() ? range.trim() : "the whole song"}: load_skill("jury") and follow it. ` +
      "Do not change anything until I ask.",
  },
];
export * from "./config.js";
