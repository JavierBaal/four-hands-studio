/**
 * What the AI reads (docs/mcp.md, 4): the overview, the user's context and the instruments,
 * as compact text in English. Pure functions of the song, so they are tested without the app.
 * Notes themselves are formatted by the core (compact.ts).
 */
import { isSampler, isTransitions, samplerSummary, type AudioClip, CURVE_MODULES, type CurveModule, DYNAMIC_BANDS, curvePointsText, curvePreset, presetNames, clipShape, clipShift, clipSource, type Insert, automationSummary, busList, trackParts, laneLabel, insertName, kindName, paramDefs, paramText, frozenStale } from "@fourhands/core";
import { type EngineLevels, type EngineLoad, levelsReport } from "../../shared/mix.js";
import { trackColorId } from "../../shared/track-colors.js";
import {
  type Part,
  type Song,
  type Track,
  barAt,
  barHarmony,
  barStart,
  bpm,
  formatPosition,
  keyChangesText,
  keyText,
  notesOf,
  orderedSections,
  orderedTracks,
  pitchName,
  secondsAt,
  songBars,
  tempoChangesText,
} from "@fourhands/core";
import { TRANSITION_CONTROLS, TRANSITION_KEYS, transitionsText } from "../../shared/transitions.js";
import { GM_NOTES, PALETTE, type PaletteItem, instrumentName } from "../../shared/instruments.js";
import type { BankPreset, SoundProfile } from "../../shared/soundbank-info.js";
import type { EnginePlugin } from "../../shared/engine.js";
import type { AiApply, AiTone, SoundBankInfo } from "../../shared/protocol.js";
import { type LibraryCard, cardText } from "../../shared/library-cards.js";

/** What the window tells the main process about what the user sees (not part of the song). */
export interface WindowInfo {
  noteNames: "solfege" | "letters";
  /** The authorship layer: the AI's notes shown in their own colour. */
  authorship: boolean;
  /** Ticks shown in the piano roll. */
  visible: { start: number; end: number } | null;
  /** F2.4: the automation lanes open in the arrangement, and the one the user last touched. */
  lanesOpen?: Array<{ owner: string; key: string }>;
  laneChosen?: { owner: string; key: string } | null;
  /** Parts selected in the arrangement (16/12/2026). */
  partsSelected?: string[];
}

export const DEFAULT_WINDOW: WindowInfo = { noteNames: "letters", authorship: true, visible: null };

export function paletteItem(program: number | null): PaletteItem | undefined {
  for (const group of PALETTE) for (const item of group.items) if (item.program === program) return item;
  return undefined;
}

function rangeText(range: [number, number] | undefined): string {
  return range ? `${pitchName(range[0])}–${pitchName(range[1])}` : "";
}

export function trackInstrument(track: Track): string {
  // The instrument it would go back to says nothing of how it sounds now.
  if (isTransitions(track)) return "Transitions";
  if (isSampler(track)) return `Sampler (set_sampler): ${samplerSummary(track.sampler)}`;
  const base = `${instrumentName(track.program, track.channel, "en")}${track.program !== null && track.channel !== 9 ? ` (program ${track.program})` : ""}`;
  return track.sound ? `${base}, sound "${track.sound.name}" from ${track.sound.bank}` : base;
}

/** "pan C", "pan L30", "pan R15". */
export function panText(pan: number): string {
  const v = Math.round(pan * 100);
  return v === 0 ? "C" : v < 0 ? `L${-v}` : `R${v}`;
}

/** "mix vol 80 pan L30", "mix vol 80 pan C → Voces send Reverb 20 pre muted": volume, pan, where it goes and its sends (part D). */
export function mixText(track: Pick<Track, "volume" | "pan" | "mute" | "solo" | "bus" | "sends" | "frozen">, song: Song): string {
  const level = (n: number) => Math.round(n * 100);
  const out = track.bus ? ` → ${song.buses?.[track.bus]?.name ?? track.bus}` : "";
  const sends = (track.sends ?? []).map((x) => ` send ${song.buses?.[x.bus]?.name ?? x.bus} ${level(x.level)}${x.pre ? " pre" : ""}`).join("");
  return `mix vol ${level(track.volume)} pan ${panText(track.pan)}${out}${sends}${track.mute ? " muted" : ""}${track.solo ? " solo" : ""}${track.frozen ? ` frozen (it plays rendered audio${track.frozen.effects ? " with its effects inside" : ""}${frozenStale(song, track) ? "; the tempo changed since, so it no longer fits: refreeze it" : ""}: to change what is inside, unfreeze it with freeze_tracks)` : ""}`;
}

function bars(from: number, to: number): string {
  return from === to ? `c. ${from}` : `c. ${from}–${to}`;
}

function percent(part: number, total: number): number {
  return total === 0 ? 0 : Math.round((part / total) * 100);
}

export interface OverviewExtras {
  /** Open interventions, for the AI to know whether someone is writing. */
  open: { id: string; who: string; description: string }[];
  /** Library cards (05/11/2026): a plugin track's card from the user's catalog, if it has one there. */
  card?: (track: Track) => LibraryCard | undefined;
}

export function overviewText(song: Song, extras: OverviewExtras = { open: [] }): string {
  const total = songBars(song);
  const seconds = Math.round(secondsAt(song, barStart(song.meter, total + 1)));
  const lines = [
    `Four Hands · r${song.revision} · "${song.title}"`,
    `Tempo ${Math.round(bpm(song) * 100) / 100} BPM · ${song.meter.numerator}/${song.meter.denominator} · ${keyText(song.key)} · ${total} bar${total === 1 ? "" : "s"} (about ${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")})`,
  ];
  // The concept first: the intention and the limits every change is measured against.
  if (song.concept) lines.push(`Concept (by ${song.concept.author.by === "user" ? "the user" : "an AI"}; reread it before changing anything): ${song.concept.text}`);
  else lines.push("Concept: none yet. For a new piece, write one with set_song_properties concept: the intention in a line, then the limits (duration, tempo, where the sound will go).");
  // H4: tempo and key along the song (set_tempo_changes, set_key_changes).
  const tempoChanges = tempoChangesText(song);
  if (tempoChanges) lines.push(`Tempo changes: ${tempoChanges.split("\n").join(" · ")}`);
  const keyChanges = keyChangesText(song);
  if (keyChanges) lines.push(`Key changes: ${keyChanges.split("\n").join(" · ")}`);
  const sections = orderedSections(song);
  lines.push(sections.length ? `Form: ${sections.map((s) => `${s.id} ${s.name} ${s.startBar}-${s.endBar}`).join(" · ")}` : "Form: no sections yet");

  lines.push("Tracks:");
  const tracks = orderedTracks(song);
  if (tracks.length === 0) lines.push("(no tracks)");
  for (const track of tracks) {
    // A1: an audio track plays audio clips; there are no notes in it to read.
    if (track.kind === "audio") {
      const clips = trackParts(song, track.id).filter((p) => p.audio);
      const parts = [`${track.id} ${track.name} · audio track (it plays audio files the user added; it has no notes: you cannot read or write notes in it; get_clip_notes writes down a clip's notes in tracks of their own; set_clip makes a clip follow the song's tempo and key)`];
      parts.push(clips.length ? `clips: ${clipsText(song, clips)}` : "no clips yet");
      parts.push(mixText(track, song), `color ${trackColorId(track.color)}`);
      if (track.inserts?.length) parts.push(`effects: ${chainText(track.inserts)}`);
      if (track.solo) parts.push("solo (the user is listening to it alone)");
      if (track.guide) parts.push("shown over the piano roll (the user writes over it)");
      const auto = automationSummary(song, track.id);
      if (auto) parts.push(`automated: ${auto}`);
      lines.push(parts.join(" · "));
      continue;
    }
    const notes = notesOf(song, track.id);
    const parts = [`${track.id} ${track.name} · ${trackInstrument(track)}`];
    if (notes.length === 0) parts.push("no notes");
    else {
      const low = Math.min(...notes.map((n) => n.pitch));
      const high = Math.max(...notes.map((n) => n.pitch));
      const ai = notes.filter((n) => n.shapedBy.by === "ai").length;
      const first = barAt(song.meter, notes[0]!.start);
      const last = barAt(song.meter, notes.at(-1)!.start);
      const velocity = Math.round(notes.reduce((sum, n) => sum + n.velocity, 0) / notes.length);
      parts.push(`${notes.length} notes`, bars(first, last), `${pitchName(low, song.key)}–${pitchName(high, song.key)}`, `avg v${velocity}`);
      parts.push(ai === 0 ? "all by the user" : ai === notes.length ? "all by an AI" : `user ${percent(notes.length - ai, notes.length)}% · AI ${percent(ai, notes.length)}%`);
    }
    parts.push(mixText(track, song), `color ${trackColorId(track.color)}`);
    if (track.inserts?.length) parts.push(`effects: ${chainText(track.inserts)}`);
    if (track.solo) parts.push("solo (the user is listening to it alone)");
    if (track.pedal.length) parts.push(`${track.pedal.length} pedal spans`);
    // Parts (16/12/2026): the phrases the user moves and splits in the arrangement.
    const phrases = trackParts(song, track.id);
    if (phrases.length) parts.push(`parts: ${partsText(song, phrases)}`);
    if (track.output === "external") parts.push("sounds outside Four Hands (MIDI out to the user's DAW, e.g. Studio One with Kontakt): the built-in sound and its profile do not apply, ask what instrument plays it");
    if (isTransitions(track)) parts.push(transitionsText());
    else if (track.output === "plugin" && track.plugin && !isSampler(track)) {
      const card = extras.card?.(track);
      if (card) parts.push(`plays through the plugin ${track.plugin.name} (hosted by Four Hands) · ${cardText(card)}`);
      else
        parts.push(
          `plays through the plugin ${track.plugin.name} (hosted by Four Hands): the built-in sound and its profile do not apply, ask what instrument is loaded in it` +
            (track.library ? `; its library card '${track.library.name}' is not on this computer (set_library_card)` : "; no library card yet (set_library_card once you know what it responds to)"),
        );
    }
    if (track.curves?.expression?.length) parts.push("expression curve (CC11)");
    if (track.curves?.modulation?.length) parts.push("modulation curve (CC1)");
    // F2.4: the mix automation (read_automation gives its points).
    const auto = automationSummary(song, track.id);
    if (auto) parts.push(`automated: ${auto}`);
    lines.push(parts.join(" · "));
  }

  // F2.2 part D: the buses, with where they go and their effects.
  const buses = busList(song);
  if (buses.length) {
    lines.push("Buses (tracks reach them through their output '→' or a send):");
    for (const b of buses) {
      const feeders = [...orderedTracks(song), ...buses].filter((c) => c.bus === b.id).map((c) => c.name);
      const senders = [...orderedTracks(song), ...buses].filter((c) => c.sends?.some((x) => x.bus === b.id)).map((c) => c.name);
      const parts = [`${b.id} ${b.name}`, mixText({ ...b, mute: !!b.mute, solo: !!b.solo }, song).replace(/^mix /, "")];
      if (b.inserts?.length) parts.push(`effects: ${chainText(b.inserts)}`);
      const auto = automationSummary(song, b.id);
      if (auto) parts.push(`automated: ${auto}`);
      if (feeders.length) parts.push(`fed by ${feeders.join(", ")}`);
      if (senders.length) parts.push(`sends from ${senders.join(", ")}`);
      if (!feeders.length && !senders.length) parts.push("nothing goes into it");
      lines.push(parts.join(" · "));
    }
  } else lines.push("Buses: none yet. Reverb or delay shared by tracks: add_bus (reverb: true) and sends with set_mix; for one track, add_effect 'reverb' on it");
  // F2.2 part B: the master fader, 0-100 like the tracks' volume (100 = 0 dB).
  const masterAuto = automationSummary(song, "master");
  lines.push(`Master: vol ${Math.round((song.masterVolume ?? 1) * 100)}${(song.masterVolume ?? 1) === 1 ? " (0 dB)" : ""}${song.masterInserts?.length ? ` · effects: ${chainText(song.masterInserts)}` : ""}${masterAuto ? ` · automated: ${masterAuto}` : ""}`);
  // F2.4, second part: the reference the user compares the mix with.
  const ref = song.references?.list.find((r) => r.id === song.references?.active);
  if (ref) lines.push(`Reference track: ${ref.name}${song.references!.list.length > 1 ? ` (also: ${song.references!.list.filter((r) => r !== ref).map((r) => r.name).join(", ")})` : ""}; compare_reference compares the mix with it`);
  if (Object.keys(song.harmony).length === 0) lines.push("Harmony: no chords written yet");
  else {
    lines.push("Harmony (chord of each bar; 'F, 3 G' = F, then G on beat 3):");
    for (let start = 1; start <= total; start += 8) {
      const end = Math.min(total, start + 7);
      const chords: string[] = [];
      for (let b = start; b <= end; b++) chords.push((barHarmony(song, b) || "—").replace(new RegExp(`(^|, )${b}\\.(\\d)`, "g"), "$1$2"));
      lines.push(`${bars(start, end)}: ${chords.join(" | ")}`);
    }
  }

  const annotations = Object.values(song.annotations).sort((a, b) => a.start - b.start);
  if (annotations.length) {
    lines.push("Annotations:");
    for (const a of annotations) {
      const where = bars(barAt(song.meter, a.start), barAt(song.meter, Math.max(a.start, a.end - 1)));
      const on = a.trackIds.length ? ` (${a.trackIds.join(", ")})` : "";
      lines.push(`${a.id} ${where}${on} · ${a.author.by === "user" ? "user" : "AI"}: "${a.text}"`);
    }
  }
  lines.push(extras.open.length ? `Open interventions: ${extras.open.map((i) => `${i.id} by ${i.who} "${i.description}"`).join("; ")}` : "Open interventions: none");
  return lines.join("\n");
}

/** Bars a part covers, for the AI ("bars 7-14"). */
function partBars(song: Song, p: { start: number; end: number }): string {
  return bars(barAt(song.meter, p.start), barAt(song.meter, Math.max(p.start, p.end - 1)));
}

/** A track's parts for the overview: id, name and bars, the first 12 and how many more. */
/** A1: an audio track's clips: where each sounds and what of its file ("from 0:12, 41.0 s of «Voz.wav»"). */
export function clipsText(song: Song, list: readonly Part[]): string {
  const time = (s: number) => `${Math.floor(s / 60)}:${(s % 60).toFixed(1).padStart(4, "0")}`;
  const shown = list.slice(0, 12).map((p) => `${p.id} ${p.name} ${partBars(song, p).replace(/^c\. /, "")} (${p.audio!.seconds.toFixed(1)} s of «${p.audio!.name}» from ${time(clipSource(p.audio!).offset)}${p.audio!.reverse ? ", played backwards" : ""}; ${clipFitText(song, p)})`);
  return shown.join(", ") + (list.length > 12 ? ` and ${list.length - 12} more` : "");
}

/** A4a, A4b, A2: a clip's own tempo and key, when they are known, whether it follows the song's, its volume and its fades. */
function clipFitText(song: Song, p: Part): string {
  const a = p.audio!;
  const from = (x: AudioClip["bpmFrom"]) => ({ name: "from its name", heard: "heard by Four Hands", user: "set by the user", ai: "set by an AI", song: "taken from the song, nothing was heard" })[x ?? "user"];
  const by = clipShift(song, p);
  const semitones = `${by > 0 ? "+" : ""}${by} semitone${Math.abs(by) === 1 ? "" : "s"}`;
  const shape = clipShape(song, p);
  const fades = (["fadeIn", "fadeOut"] as const).flatMap((side) => (shape[side] ? [`${side === "fadeIn" ? "in" : "out"} over ${Math.round(shape[side] * 100) / 100} s`] : []));
  return [
    a.bpm === undefined ? "at its own speed" : `own tempo ${a.bpm} BPM, ${from(a.bpmFrom)}; ${a.follow ? "follows the song's tempo" : "at its own speed"}`,
    ...(a.keyFrom === "song" ? ["no clear key of its own, so the song's does not move it"] : a.key ? [`own key ${keyText(a.key)}, ${from(a.keyFrom)}${a.toKey ? "; fitted to the song's key" : ""}`] : []),
    ...(by || a.semitones ? [`sounds ${semitones} from its file${a.semitones ? ` (${a.semitones > 0 ? "+" : ""}${a.semitones} by hand)` : ""}`] : []),
    ...(a.gain ? [`its own volume ${a.gain > 0 ? "+" : ""}${a.gain} dB`] : []),
    ...(fades.length ? [`fades ${fades.join(" and ")}`] : []),
  ].join("; ");
}

function partsText(song: Song, list: readonly { id: string; name: string; start: number; end: number }[]): string {
  const shown = list.slice(0, 12).map((p) => `${p.id} ${p.name} ${partBars(song, p).replace(/^c\. /, "")}`);
  return shown.join(", ") + (list.length > 12 ? ` and ${list.length - 12} more` : "");
}

export interface ContextExtras {
  /** This client's open intervention, if any. */
  mine: { id: string; description: string } | null;
  /** Other AI clients connected. */
  others: string[];
  /** How the user wants opinions given (Tu IA > Opiniones). */
  tone?: AiTone;
  /** Tu IA > Lo que escribe (H4). */
  apply?: AiApply;
  /** Pending proposals (proposal mode). */
  proposals?: { id: string; label: string; stale: boolean }[];
  /** What changed since this AI's last call (null on its first call). */
  changed?: string | null;
}

/**
 * The tone line of get_user_context. Only the delivery changes: the honesty rules of the server
 * instructions and four-hands-basics hold in both.
 */
export function toneText(tone: AiTone): string {
  return tone === "gentle"
    ? "Opinions: with tact (the user's setting). Same diagnosis and every problem still said, with its bars; start with what works and give a bit more context. Never soften what is wrong, only how you say it."
    : "Opinions: direct (the user's setting). Lead with the problem, plainly and briefly, with its bars; say what works when it is true. No cushioning, no flattery.";
}

export function userContextText(song: Song, win: WindowInfo, extras: ContextExtras): string {
  const ctx = song.context;
  const lines = [`Four Hands · r${song.revision} · user context`];
  const selected = ctx.selection.map((id) => song.notes[id]).filter((n) => n !== undefined);
  if (selected.length === 0) lines.push("Selection: nothing selected");
  else {
    const start = Math.min(...selected.map((n) => n.start));
    const end = Math.max(...selected.map((n) => n.start));
    const trackNames = [...new Set(selected.map((n) => n.trackId))].map((id) => `${song.tracks[id]?.name ?? id} (${id})`);
    const ids = selected.length <= 60 ? ` · ${selected.map((n) => n.id).join(" ")}` : "";
    lines.push(`Selection: ${selected.length} note${selected.length === 1 ? "" : "s"} · ${trackNames.join(", ")} · ${bars(barAt(song.meter, start), barAt(song.meter, end))}${ids}`);
    lines.push("  (read them with read_notes, range 'selection')");
  }
  lines.push(ctx.loop ? `Loop: ${bars(barAt(song.meter, ctx.loop.start), barAt(song.meter, Math.max(ctx.loop.start, ctx.loop.end - 1)))} (range 'loop')` : "Loop: none");
  lines.push(`Cursor: ${formatPosition(song.meter, ctx.cursor)}`);
  const active = ctx.activeTrackId ? song.tracks[ctx.activeTrackId] : undefined;
  lines.push(`Active track (open in the piano roll): ${active ? `${active.name} (${active.id})` : "none"}`);
  // F2.4: the lanes the user has open (when they say "this curve", it is likely one of these).
  if (win.lanesOpen?.length) {
    const name = (o: string) => (o === "master" ? "Master" : (song.tracks[o]?.name ?? song.buses?.[o]?.name ?? o));
    lines.push(`Automation lanes open in the arrangement: ${win.lanesOpen.map((l) => `${name(l.owner)} ${laneLabel(song, l.owner, l.key)}`).join(", ")}`);
    if (win.laneChosen) lines.push(`  The user last touched: ${name(win.laneChosen.owner)} ${laneLabel(song, win.laneChosen.owner, win.laneChosen.key)} (read_automation)`);
  }
  // Parts selected in the arrangement: when the user says "this phrase", it is these.
  const chosen = (win.partsSelected ?? []).map((id) => song.parts?.[id]).filter((p) => p !== undefined);
  if (chosen.length) {
    lines.push(
      `Parts selected in the arrangement: ${chosen
        .map((p) => `${p.id} ${p.name} on ${song.tracks[p.trackId]?.name ?? p.trackId} (${p.trackId}), ${partBars(song, p)}${p.audio ? ` (an audio clip of «${p.audio.name}»: no notes; get_clip_notes writes them down)` : ""}`)
        .join(" · ")} (read their notes with read_notes on those bars and tracks)`,
    );
  }
  if (win.visible) {
    lines.push(`Visible in the piano roll: ${bars(barAt(song.meter, win.visible.start), barAt(song.meter, Math.max(win.visible.start, win.visible.end - 1)))}`);
  }
  lines.push(
    win.noteNames === "solfege"
      ? "Note names the user reads: Do Re Mi (Do, Re, Mi, Fa, Sol, La, Si), middle C = Do4. The tools still use C4."
      : "Note names the user reads: C D E, middle C = C4.",
  );
  lines.push(`The AI's notes are ${win.authorship ? "shown in their own colour (blue) next to the user's (amber)" : "shown in the same colour as the user's (authorship layer off)"}.`);
  lines.push("Your changes go straight into the song as you write them; the user sees them live and undoes a whole intervention in one step.");
  lines.push(extras.mine ? `Your open intervention: ${extras.mine.id} "${extras.mine.description}"` : "Your open intervention: none");
  if (extras.others.length) lines.push(`Other AI connected: ${extras.others.join(", ")}`);
  if (extras.changed) lines.push(extras.changed);
  lines.push(toneText(extras.tone ?? "direct"));
  lines.push(
    extras.apply === "proposal"
      ? "Changes: as proposals. When you end an intervention, what you wrote leaves the song and waits for the user to accept or discard it."
      : "Changes: straight into the song (the user hears them with and without, and can undo).",
  );
  if (extras.proposals?.length) {
    lines.push(`Pending proposals: ${extras.proposals.map((p) => `${p.id} "${p.label}"${p.stale ? " (out of date: the user changed what it touches)" : ""}`).join(" · ")}`);
  }
  return lines.join("\n");
}

const secs = (s: number) => `${s < 1 ? s.toFixed(2).replace(/0$/, "") : Math.round(s * 10) / 10} s`;

/**
 * How a sound behaves, from its bank's data (soundbank-info.ts): what to expect when you write for it.
 * `keys` adds the keys it has samples for (left out for General MIDI banks, which cover everything).
 */
export function profileText(p: SoundProfile, keys = true): string {
  const parts: string[] = [];
  if (keys) parts.push(`plays ${pitchName(p.low)}–${pitchName(p.high)} (silent outside)`);
  if (p.attack >= 0.1) parts.push(`slow attack ${secs(p.attack)}: sounds late, not for short hits; write it early`);
  else if (p.attack >= 0.03) parts.push(`attack ${secs(p.attack)}`);
  else parts.push("fast attack");
  if (p.sustain === "holds") parts.push("holds long notes");
  else if (p.sustain === "fades") parts.push(`fades away in about ${secs(p.fade ?? 0)} even when held`);
  else parts.push(p.fade ? `no loop: dies out after about ${secs(p.fade)}, re-strike long notes` : "no loop: dies out, re-strike long notes");
  if (p.release >= 0.3) parts.push(`rings ${secs(p.release)} after the note ends`);
  return parts.join(", ");
}

export function instrumentsText(banks: SoundBankInfo[], builtIn: readonly BankPreset[] = [], plugins: readonly EnginePlugin[] = [], effects: readonly EnginePlugin[] = []): string {
  const lines = [
    "Four Hands · instruments (built-in sound; ranges are the real sounding range).",
    "Behaviour comes from each sound's own data (attack, whether it holds a long note, how long it rings): trust it over the name.",
  ];
  const profileOf = (program: number | null) => (program === null ? undefined : builtIn.find((p) => p.bankMSB === 0 && p.program === program)?.profile);
  for (const group of PALETTE) {
    lines.push(`${group.en}:`);
    for (const item of group.items) {
      const program = item.program === null ? "drums" : `program ${item.program}`;
      const profile = profileOf(item.program);
      const extra = [item.range ? rangeText(item.range) : "", item.note ?? "", profile ? profileText(profile, false) : ""].filter(Boolean);
      lines.push(`  ${item.en} / ${item.es} · ${program}${extra.length ? ` · ${extra.join(" · ")}` : ""}`);
    }
  }
  lines.push("Any General MIDI program number (0-127) also works.", GM_NOTES);
  if (banks.length === 0) lines.push("Installed sound banks: none");
  else {
    lines.push("Installed sound banks (list one's sounds with list_instruments, bank):");
    for (const b of banks) lines.push(`  ${b.id} · "${b.name}" · ${b.presets.length} sounds`);
  }
  // FX2: always there, with the engine.
  lines.push("Transitions, Four Hands' own instrument of electronic-music effects (use sound: 'Transitions'; load the 'transitions' skill before writing). Each key is an effect and lasts what its note lasts; velocity is how loud; those with a note are tuned to the song's key:");
  for (const k of TRANSITION_KEYS) lines.push(`  ${k.pitch} (${pitchName(k.pitch)}) ${k.en} / ${k.es} · ${k.what}`);
  lines.push(`  Its controls, for automate as 'instrument: <name>': ${TRANSITION_CONTROLS.slice(0, 4).join(", ")} (0 to 100 %, 50 % as designed) and Tune (-12 to 12 semitones).`);
  lines.push("Sampler, Four Hands' own instrument that plays any sound with the keys (a file, a sample or a clip of the song), higher and lower, cut in slices or as a loop that holds: set_sampler.");
  if (plugins.length === 0) lines.push("Instrument plugins on this computer: none found yet");
  else {
    lines.push(
      `Instrument plugins on this computer (hosted by Four Hands; use sound: 'plugin / <name>'). You do not hear them or know what each has loaded: ask the user what instrument is in it (a Kontakt library, an Omnisphere patch) before writing for it:`,
    );
    for (const p of plugins) lines.push(`  ${p.name}${p.vendor ? ` · ${p.vendor}` : ""}${p.category ? ` · ${p.category}` : ""}`);
  }
  // F2.2 part C: the plugin effects, for add_effect (Four Hands' own EQ, compressor and limiter are always there).
  if (effects.length) {
    lines.push("Effect plugins on this computer (for add_effect; Four Hands' own 'eq', 'compressor' and 'limiter' are always there):");
    for (const p of effects) lines.push(`  ${p.name}${p.vendor ? ` · ${p.vendor}` : ""}${p.category ? ` · ${p.category}` : ""}`);
  } else lines.push("Effect plugins on this computer: none found yet (Four Hands' own 'eq', 'compressor' and 'limiter' are always there for add_effect)");
  return lines.join("\n");
}

export function bankText(bank: SoundBankInfo): string {
  const lines = [
    `Four Hands · sounds of ${bank.id} ("${bank.name}")`,
    "Use them as sound: '<bank file> / <sound name>'. Behaviour comes from the bank's own data: trust it over the name.",
  ];
  for (const p of bank.presets) lines.push(`  ${p.name}${p.bankMSB === 128 ? " (drum kit)" : ""}${p.profile ? ` · ${profileText(p.profile)}` : ""}`);
  return lines.join("\n");
}

/** "c. 17–20" for a span of ticks. */
export function spanText(song: Song, start: number, end: number): string {
  return bars(barAt(song.meter, start), barAt(song.meter, Math.max(start, end - 1)));
}

export { barStart };

/**
 * F2.2: get_levels. Peak and RMS per track after its fader, and the master, from the last playback.
 * A meter, not ears: it says how loud, not which frequencies (that comes with F2.3).
 */
/** The engine's load as get_levels gives it (F2.2 part B). */
export function loadText(load: EngineLoad | null | undefined): string | null {
  if (!load) return null;
  const cut = load.dropouts > 0 ? `; the audio was CUT ${load.dropouts} time(s) in the last second it measured (too many plugins, or too small a buffer)` : "; no audio cut";
  return `Engine load: ${Math.round(load.avgLoad * 100)} % average, ${Math.round(load.maxLoad * 100)} % peak of each audio block's time${cut}.`;
}

export function levelsText(
  levels: EngineLevels | null,
  tracks: ReadonlyArray<{ name: string; channel: number; strip?: number | undefined }>,
  at: number | null,
  extras: { masterVolume?: number | undefined; load?: EngineLoad | null; buses?: ReadonlyArray<{ name: string; index: number }> } = {},
): string {
  const load = loadText(extras.load);
  if (!levels) return ["No levels yet: they are measured in the audio engine while the song plays. Ask the user to play it (or the part you care about) and stop; then call get_levels again.", ...(load ? [load] : [])].join("\n");
  const r = levelsReport(levels, tracks, extras.buses ?? []);
  const db = (v: number) => (Number.isFinite(v) ? `${v.toFixed(1)}` : "silent");
  const clip = (n: number) => (n > 0 ? `, CLIPPING (${n} samples over 0 dBFS)` : "");
  const when = at ? ` (${new Date(at).toISOString().slice(11, 16)} UTC)` : "";
  const fader = extras.masterVolume !== undefined && extras.masterVolume !== 1 ? ` (after its fader, vol ${Math.round(extras.masterVolume * 100)})` : "";
  const lines = [`Levels of the last playback${when}, measured after each fader, in dBFS (peak / average RMS):`, `- Master${fader}: ${db(r.master.peakDb)} / ${db(r.master.rmsDb)}${clip(r.master.clips)}`];
  const silent: string[] = [];
  for (const t of r.tracks) {
    if (!Number.isFinite(t.peakDb)) silent.push(t.track);
    else lines.push(`- ${t.track}: ${db(t.peakDb)} / ${db(t.rmsDb)}${clip(t.clips)}`);
  }
  for (const b of r.buses ?? []) {
    if (!Number.isFinite(b.peakDb)) silent.push(`bus ${b.bus}`);
    else lines.push(`- bus ${b.bus}: ${db(b.peakDb)} / ${db(b.rmsDb)}${clip(b.clips)}`);
  }
  if (silent.length) lines.push(`Silent in that playback (muted, not playing there, or no notes): ${silent.join(", ")}.`);
  if (load) lines.push(load);
  lines.push("This is a meter, not hearing: it does not tell frequencies or masking. Say so if you base an opinion on it.");
  return lines.join("\n");
}

/** "EQ (low cut 80 Hz, high-mid gain −3,0 dB)": an effect with what is not at its default. */
export function effectText(x: Insert): string {
  // A dynamic EQ band always says its range (ESTUDIO_DINAMICAS.md, 4.1), even at the default.
  const dynamic = new Set(DYNAMIC_BANDS.filter(([b]) => x.kind === "eq" && (x.params?.[`${b}Dyn`] ?? 0) >= 0.5).map(([b]) => `${b}Range`));
  const changed = paramDefs(x.kind)
    .filter((d) => ((x.params?.[d.id] ?? d.default) !== d.default || dynamic.has(d.id)) && !(x.kind === "curves" && d.id.endsWith("Every") && x.curves?.[d.id.replace("Every", "") as CurveModule]))
    .map((d) => `${d.name.toLowerCase()} ${paramText(d, x.params?.[d.id] ?? d.default)}`);
  const ai = x.kind === "plugin" && x.pluginParams ? Object.keys(x.pluginParams).length : 0;
  const listens = x.sidechain ? [`${x.kind === "curves" ? "its curves start with" : "listens to"} the ${x.sidechain.note === undefined ? "notes" : `${pitchName(x.sidechain.note)} notes`} of ${x.sidechain.from}`] : [];
  const extras = [...curveTexts(x), ...changed, ...listens, ...(ai ? [`${ai} parameter(s) set by an AI`] : []), ...(x.bypass ? ["bypassed"] : [])];
  // A name of the user's goes first, with what it is ("EQ graves" is an EQ).
  if (x.name) return `"${x.name}" (${[kindName(x), ...(extras.length ? extras : x.kind === "plugin" ? [] : ["neutral"])].join(", ")})`;
  return `${insertName(x)}${extras.length ? ` (${extras.join(", ")})` : x.kind === "plugin" ? "" : " (neutral)"}`;
}

/** FX3: "volume every 1/4: pump", "time every 1 bar: 0 0%, 1 50%": what each curve of the effect draws. */
export function curveTexts(x: Insert): string[] {
  return CURVE_MODULES.flatMap((m) => {
    const points = x.curves?.[m];
    const every = paramDefs(x.kind).find((d) => d.id === `${m}Every`);
    return points && every ? [`${m} every ${paramText(every, x.params?.[every.id] ?? every.default)}: ${curvePreset(m, points) ?? `[${curvePointsText(points)}]`}`] : [];
  });
}

/** For list_effect_parameters: each curve with its points, and the ready-made ones it could be. */
export function curveLines(x: Insert): string[] {
  if (x.kind !== "curves") return [];
  return CURVE_MODULES.map((m) => {
    const points = x.curves?.[m];
    const known = points && curvePreset(m, points);
    return `${m[0]!.toUpperCase()}${m.slice(1)} curve: ${points ? `${known ? `${known} = ` : ""}${curvePointsText(points)}` : "none"} (ready-made: ${presetNames(m)})`;
  });
}

/** "x1 EQ (neutral) → x2 Compressor (threshold −24,0 dB)". */
export function chainText(chain: readonly Insert[]): string {
  return chain.map((x) => `${x.id} ${effectText(x)}`).join(" → ");
}

