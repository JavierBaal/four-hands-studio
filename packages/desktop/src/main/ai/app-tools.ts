/**
 * The tools that do in the app what the user does with their hands (30/12/2026, Fran's rule: whatever
 * the app offers, their AI can do; docs/mcp.md, 7.1): freezing, undoing, playing, the view, bringing
 * files in, references, songs and settings. The song's own changes are steps of their own, by the AI;
 * the rest goes through `AppControl` (shared/ai-control.ts).
 */
import path from "node:path";
import {
  type Authorship,
  type ClipFile,
  type CommandData,
  MidiFileError,
  MusicError,
  type SharedContext,
  type Song,
  type Track,
  USER,
  addTrack,
  addClips,
  barTicks,
  PPQ,
  bpmAt,
  canFreeze,
  clipName,
  findInsert,
  freezeTracks,
  frozenStale,
  frozenToAudio,
  historyLine,
  isAudioTrack,
  isTransitions,
  isSampler,
  keyAt,
  keyShift,
  keyText,
  midiFragment,
  notesInRange,
  parseKey,
  parsePosition,
  positionText,
  resolveRange,
  runCommands,
  songEnd,
  unfreezeTracks,
} from "@fourhands/core";
import { type Sample, type SampleFilter, type SongPlace, type Times, type Tuning, NO_FILTER, arrivesAs, filterSamples, fitting, tagChoices, tonicOfKey } from "../../shared/samples.js";
import type { AppControl, OpenAsk, SettingsChange, SettingsNow, ViewAsk, WindowAskKind, WindowAsks } from "../../shared/ai-control.js";
import { clipArrivesWith } from "../../shared/clip-fit.js";
import { PROTECTION_LEVELS, type ProtectionLevel } from "../../shared/engine.js";
import type { Strings } from "../../shared/i18n.js";
import { planMidiDrop } from "../../shared/midi-drop.js";
import { CATEGORIES } from "../../shared/sound-catalog.js";
import type { SongSession } from "../session.js";

/** What these tools need from the desk (desk.ts). */
export interface DeskKit {
  app(): AppControl | undefined;
  session(): SongSession;
  track(text: string): string;
  part(text: string): string;
  /** "master", or a track or bus, by id or name. */
  channel(text: string): string;
  author(client: string): Authorship;
  /** Refuses while an intervention is open: this client's, or with `anyone` another AI's. */
  noneOpen(client: string, why: string, anyone?: boolean): void;
  label(key: keyof Strings, params: Record<string, string | number>): string;
  aiName(client: string): string;
  maxTracks: number;
}

type Args = Record<string, unknown>;
type Tool = (conn: { client: string }, args: Args) => Promise<string>;

const AUDIO = /\.(wav|aiff?|flac|mp3|ogg)$/i;
const MIDI = /\.(mid|midi|smf|kar)$/i;
const BANK = /\.(sf2|sf3|dls)$/i;
const SONG = ".fourhands";
const FOLDERS = ["songs", "exports", "backups", "sounds", "skills"];
const TOOL_WINDOWS = ["soundTest", "blind", "devTools"];
const SECTIONS = ["ai", "sound", "plugins", "midi", "folders", "advanced"];

const fold = (s: string) => s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().trim();
const fileName = (p: string) => p.split(/[\\/]/).pop()!;
/** The first names of a list, for a step's label. */
const some3 = (names: readonly string[]) => names.slice(0, 3).join(", ") + (names.length > 3 ? ` +${names.length - 3}` : "");
const absolute = (p: string) => path.isAbsolute(p) || path.win32.isAbsolute(p);

function text(args: Args, key: string): string | undefined {
  const v = args[key];
  if (v === undefined || v === null) return undefined;
  if (typeof v !== "string") throw new MusicError(`'${key}' must be a text`);
  return v.trim();
}
function flag(args: Args, key: string): boolean | undefined {
  const v = args[key];
  if (v === undefined || v === null) return undefined;
  if (typeof v !== "boolean") throw new MusicError(`'${key}' is true or false`);
  return v;
}
function list(args: Args, key: string): string[] | undefined {
  const v = args[key];
  if (v === undefined || v === null) return undefined;
  if (!Array.isArray(v) || !v.every((x) => typeof x === "string")) throw new MusicError(`'${key}' must be a list of texts`);
  return v as string[];
}
function oneOf<T extends string>(args: Args, key: string, all: readonly T[]): T | undefined {
  const v = text(args, key);
  if (v === undefined) return undefined;
  if (!all.includes(v as T)) throw new MusicError(`${key} is one of: ${all.join(", ")}`);
  return v as T;
}

export function appTools(kit: DeskKit): Record<string, Tool> {
  const song = (): Song => kit.session().song;
  const rev = () => `The song is at r${song().revision}.`;
  const app = (): AppControl => {
    const a = kit.app();
    if (!a) throw new MusicError("This copy of Four Hands cannot do that from here");
    return a;
  };
  const ask = async <K extends WindowAskKind>(kind: K, what: WindowAsks[K]["ask"]): Promise<WindowAsks[K]["answer"]> => {
    const r = await app().window(kind, what);
    if (!r.ok) throw new MusicError(r.error);
    return r.value;
  };
  const context = (changes: Partial<SharedContext>) => kit.session().document.setContext(changes);
  const tick = (t: string) => parsePosition(song().meter, t).tick;
  /** Refuses if the user went to another song while something was being done. */
  const sameSong = () => {
    const { document } = kit.session();
    return () => {
      if (kit.session().document !== document) throw new MusicError("The user opened another song meanwhile. Nothing was changed");
    };
  };

  // -------------------------------------------------------------------------
  // Freezing (docs/architecture.md, 4.6)

  const freeze = async (conn: { client: string }, ids: string[], effects: boolean, check: () => void): Promise<string> => {
    const made = await ask("freeze", { ids, effects });
    check();
    const names = (some: readonly string[]) => some.map((id) => `${song().tracks[id]?.name ?? id} (${id})`).join(", ");
    const silent = made.silent.length ? ` Not frozen, because nothing sounds in them: ${names(made.silent)}.` : "";
    if (!made.frozen.length) throw new MusicError(`Nothing was frozen: nothing sounds in ${names(made.silent)}`);
    const plain = made.frozen.map((f) => song().tracks[f.id]?.name ?? f.id);
    kit.session().document.transact({ actor: kit.author(conn.client), label: kit.label("hFreezeByAi", { names: some3(plain) }) }, (tx) => freezeTracks(tx, made.frozen));
    return `Frozen: ${names(made.frozen.map((f) => f.id))}, ${effects ? "with their effects inside" : "their effects still live"}. Their plugins left the engine.${silent}`;
  };

  const freeze_tracks: Tool = async (conn, args) => {
    const action = oneOf(args, "action", ["freeze", "unfreeze", "refreeze", "to_audio", "cancel"] as const);
    if (!action) throw new MusicError("Say the action: freeze, unfreeze, refreeze, to_audio or cancel");
    if (action === "cancel") return (await ask("cancelFreeze", {})).was ? "The freeze under way stops; nothing changes in the song." : "Nothing was being frozen.";
    const ids = [...new Set((list(args, "tracks") ?? []).map((t) => kit.track(t)))];
    if (!ids.length) throw new MusicError("Say which 'tracks'");
    kit.noneOpen(conn.client, "freezing is an undo step of its own");
    const check = sameSong();
    const tracks = ids.map((id) => song().tracks[id]!);
    const name = (t: Track) => `${t.name} (${t.id})`;
    const { document } = kit.session();
    const actor = kit.author(conn.client);
    const thaw = (some: readonly Track[]) =>
      document.transact({ actor, label: kit.label("hUnfreezeByAi", { names: some3(some.map((t) => t.name)) }) }, (tx) => unfreezeTracks(tx, some.map((t) => t.id)));
    if (action === "freeze") {
      const cannot = tracks.filter((t) => !canFreeze(t));
      if (cannot.length) throw new MusicError(`Only tracks that play through a plugin are frozen, and these do not: ${cannot.map(name).join(", ")}`);
      const already = tracks.filter((t) => t.frozen);
      if (already.length) throw new MusicError(`Already frozen: ${already.map(name).join(", ")}. To render them again, 'refreeze'`);
      return `${await freeze(conn, ids, flag(args, "with_effects") ?? true, check)} ${rev()}`;
    }
    if (action !== "to_audio") {
      const live = tracks.filter((t) => !t.frozen);
      if (live.length) throw new MusicError(`Not frozen: ${live.map(name).join(", ")}`);
      const effects = tracks.map((t) => !!t.frozen!.effects);
      thaw(tracks);
      if (action === "unfreeze") return `Back to their plugins, which are loading again: ${tracks.map(name).join(", ")}. Their notes can change now. ${rev()}`;
      // Those with their effects inside and those without go in two passes.
      const out: string[] = [];
      for (const inside of [true, false]) {
        const some = ids.filter((_, i) => effects[i] === inside);
        if (!some.length) continue;
        try {
          out.push(await freeze(conn, some, inside, check));
        } catch (error) {
          throw new MusicError(`${out.join(" ")} ${some.join(", ")} could not be frozen again and stay unfrozen, on their plugins: ${(error as Error).message}. Nothing was written in their music`.trim());
        }
      }
      return `${out.join(" ")} ${rev()}`;
    }
    const cannot = tracks.filter((t) => !canFreeze(t));
    if (cannot.length) throw new MusicError(`Only tracks that play through a plugin: ${cannot.map(name).join(", ")} do not`);
    const old = tracks.filter((t) => frozenStale(song(), t));
    if (old.length) throw new MusicError(`The tempo changed since they were frozen: 'refreeze' first: ${old.map(name).join(", ")}`);
    if (song().trackOrder.length + ids.length > kit.maxTracks) throw new MusicError(`The song would have more than ${kit.maxTracks} tracks, the most it can have`);
    const live = tracks.filter((t) => !t.frozen).map((t) => t.id);
    const first = live.length ? await freeze(conn, live, true, check) : "";
    const made: string[] = [];
    for (const id of ids) {
      const t = song().tracks[id];
      if (!t?.frozen) continue;
      const audioName = kit.label("frozenAudioName", { name: t.name });
      const to = document.transact({ actor, label: kit.label("hToAudioByAi", { name: t.name }) }, (tx) => frozenToAudio(tx, id, audioName));
      kit.session().trackCloned(id, to);
      made.push(`${to} "${song().tracks[to]!.name}" under ${name(t)}`);
    }
    return `${first ? `${first} ` : ""}New audio tracks: ${made.join(", ")}. The frozen ones stay, muted. ${rev()}`;
  };

  // -------------------------------------------------------------------------
  // Undo, redo and proposals

  const undo: Tool = async (conn, args) => {
    const action = oneOf(args, "action", ["undo", "redo", "go_to"] as const) ?? "undo";
    kit.noneOpen(conn.client, "it would be cut in two", true);
    const { document } = kit.session();
    const actor = kit.author(conn.client);
    const from = document.history.length;
    if (action === "go_to") {
      const m = /^r?(\d+)$/i.exec(text(args, "revision") ?? "");
      if (!m) throw new MusicError("'revision' is a step of get_history, e.g. 'r120'; 'r0' for the song as it was opened");
      document.goTo(Number(m[1]), actor);
    } else {
      const steps = Math.round(typeof args.steps === "number" ? args.steps : 1);
      if (!(steps >= 1 && steps <= 100)) throw new MusicError("steps goes from 1 to 100");
      for (let i = 0; i < steps; i++) if (!(action === "undo" ? document.undo(actor) : document.redo(actor))) break;
    }
    const done = document.history.slice(from);
    if (!done.length) return action === "go_to" ? `The song is already there. ${rev()}` : `There is nothing to ${action}. ${rev()}`;
    const shown = done.slice(0, 20).map((h) => `${h.kind === "redo" ? "redid" : "undid"} «${h.label}» (${h.author.by === "user" ? "the user's" : `${kit.aiName(h.author.client)}'s`})`);
    return `${done.length} step${done.length === 1 ? "" : "s"}: ${shown.join("; ")}${done.length > 20 ? `; and ${done.length - 20} more` : ""}. Read again what you were going to change. ${rev()}`;
  };

  const resolve_proposal: Tool = async (conn, args) => {
    const action = oneOf(args, "action", ["accept", "discard"] as const);
    if (!action) throw new MusicError("Say 'accept' or 'discard'");
    kit.noneOpen(conn.client, "a proposal is a step of its own", true);
    const { document } = kit.session();
    const all = document.proposals;
    if (!all.length) throw new MusicError("There are no pending proposals");
    const id = text(args, "proposal");
    const shown = () => all.map((p) => `${p.id} "${p.label}"`).join(", ");
    if (!id && all.length > 1) throw new MusicError(`Which one? ${shown()}`);
    const p = id ? all.find((x) => x.id === id) : all[0]!;
    if (!p) throw new MusicError(`There is no proposal ${id}. Pending: ${shown()}`);
    const { label } = p;
    // Through the session, so that a discarded one also leaves the file.
    const reply = action === "accept" ? (document.acceptProposal(p.id, kit.author(conn.client), kit.label("hAcceptByAi", { label })), null) : kit.session().handle({ type: "discardProposal", id: p.id });
    if (reply && !reply.ok) throw new MusicError(reply.error);
    return `${action === "accept" ? `Accepted: «${label}» is in the song, one undo step` : `Discarded: «${label}». The song does not change`}. ${rev()}`;
  };

  // -------------------------------------------------------------------------
  // Playing

  const playback: Tool = async (_conn, args) => {
    const action = oneOf(args, "action", ["play", "stop", "record"] as const);
    const from = text(args, "from");
    const loop = text(args, "loop");
    const listen = oneOf(args, "listen", ["with", "without"] as const);
    const metronome = flag(args, "metronome");
    const keyboard = flag(args, "computer_keyboard");
    if (!action && !from && !loop && !listen && metronome === undefined && keyboard === undefined) throw new MusicError("Say what to do: action, from, loop, metronome, computer_keyboard or listen");
    const changes: Partial<SharedContext> = {};
    if (loop) {
      const r = /^(off|none|no)$/i.test(loop) ? null : resolveRange(song(), loop, { allowBeyondEnd: true });
      changes.loop = r && { start: r.start, end: r.end };
    }
    if (from) {
      const region = changes.loop ?? song().context.loop;
      if (/^loop$/i.test(from) && !region) throw new MusicError("There is no loop");
      changes.cursor = /^loop$/i.test(from) ? region!.start : /^section:/i.test(from) ? resolveRange(song(), from).start : tick(from);
    }
    if (Object.keys(changes).length) context(changes);
    const now = await ask("playback", {
      ...(action ? { action } : {}),
      ...(changes.cursor === undefined ? {} : { from: changes.cursor }),
      ...(listen ? { listen } : {}),
      ...(metronome === undefined ? {} : { metronome }),
      ...(keyboard === undefined ? {} : { keyboard }),
    });
    const ctx = song().context;
    const { meter } = song();
    return [
      ...(now.problem ? [now.problem] : []),
      [
        now.recording ? "Recording" : now.playing ? "Playing" : "Stopped",
        `cursor ${positionText(meter, ctx.cursor)}`,
        ctx.loop ? `loop ${positionText(meter, ctx.loop.start)}–${positionText(meter, ctx.loop.end)}` : "no loop",
        `metronome ${now.metronome ? "on" : "off"}`,
        ...(now.keyboard ? ["the computer keyboard plays notes"] : []),
        ...(now.listen === "without" ? ["heard without the last change"] : []),
      ].join(" · ") + ".",
    ].join("\n");
  };

  // -------------------------------------------------------------------------
  // The view

  const toOpen = (what: string): OpenAsk => {
    const [word, ...more] = what.split(/\s+/);
    const rest = more.join(" ");
    switch (word!.toLowerCase()) {
      case "instrument":
      case "plugin": {
        const t = song().tracks[kit.track(rest)]!;
        if (!t.plugin || t.output !== "plugin") throw new MusicError(`${t.name} does not play through a plugin`);
        if (isTransitions(t)) throw new MusicError("Transitions has no window: its keys are in the piano roll and its parameters in the automation lanes");
        if (isSampler(t)) throw new MusicError("The sampler has no window: it is a tab of the piano roll (main: 'sampler')");
        if (t.frozen) throw new MusicError(`${t.name} is frozen, so its plugin is not in the engine: unfreeze it first (freeze_tracks)`);
        return { what: "instrument", id: t.id };
      }
      case "effect": {
        if (!findInsert(song(), rest)) throw new MusicError(`There is no effect '${rest}': get_song_overview lists them ('x3')`);
        return { what: "effect", id: rest };
      }
      case "settings": {
        const section = rest.toLowerCase() || "ai";
        if (!SECTIONS.includes(section)) throw new MusicError(`Sections of the settings: ${SECTIONS.join(", ")}`);
        return { what: "settings", section };
      }
      case "folder":
        if (!FOLDERS.includes(rest)) throw new MusicError(`Folders: ${FOLDERS.join(", ")}, or 'song folder'`);
        return { what: "folder", folder: rest };
      case "song":
        return { what: "folder", folder: "song" };
      case "tool": {
        const tool = TOOL_WINDOWS.find((t) => fold(t) === fold(rest));
        if (!tool) throw new MusicError(`Tools: ${TOOL_WINDOWS.join(", ")}`);
        return { what: "tool", tool };
      }
      case "export":
      case "freeze":
      case "samples":
      case "nothing":
        return { what: word!.toLowerCase() as "export" | "freeze" | "samples" | "nothing" };
    }
    throw new MusicError(`'${what}' is not something to open: 'instrument <track>', 'effect <id>', 'settings [section]', 'export', 'freeze', 'samples', 'folder <name>', 'song folder', 'tool <name>' or 'nothing'`);
  };

  const set_view: Tool = async (_conn, args) => {
    if (!Object.keys(args).length) throw new MusicError("Say what to change");
    const changes: Partial<SharedContext> = {};
    const did: string[] = [];
    const trackText = text(args, "track");
    if (trackText) {
      changes.activeTrackId = kit.track(trackText);
      changes.selection = [];
      did.push(`active track ${song().tracks[changes.activeTrackId]!.name}`);
    }
    const active = changes.activeTrackId ?? song().context.activeTrackId;
    const select = text(args, "select");
    if (select) {
      if (/^(none|nothing)$/i.test(select)) changes.selection = [];
      else if (/^n\d+([\s,]+n\d+)*$/i.test(select)) {
        const ids = select.split(/[\s,]+/);
        const unknown = ids.filter((id) => !song().notes[id]);
        if (unknown.length) throw new MusicError(`These notes do not exist: ${unknown.join(" ")}`);
        // The piano roll shows and selects one track's notes at a time.
        const of = [...new Set(ids.map((id) => song().notes[id]!.trackId))];
        if (of.length > 1) throw new MusicError("Those notes are of several tracks: select one track's at a time");
        changes.selection = ids;
        changes.activeTrackId = of[0]!;
      } else {
        if (!active) throw new MusicError("There is no active track: say the track");
        changes.selection = notesInRange(song(), resolveRange(song(), select), [active]);
      }
      did.push(`${changes.selection.length} notes selected`);
    }
    const cursor = text(args, "cursor");
    if (cursor) {
      changes.cursor = tick(cursor);
      did.push(`cursor ${positionText(song().meter, changes.cursor)}`);
    }
    const view: ViewAsk = {};
    const bars = (t: string) => {
      const r = resolveRange(song(), t, { allowBeyondEnd: true });
      return { start: r.start, end: r.end };
    };
    const parts = list(args, "select_parts");
    if (parts) view.parts = parts.map((p) => kit.part(p));
    const show = text(args, "show");
    if (show) view.show = bars(show);
    const arrangement = text(args, "show_arrangement");
    if (arrangement) view.arrangement = /^all$/i.test(arrangement) ? null : bars(arrangement);
    const lanes = list(args, "automation_lanes");
    if (lanes) view.automationLanes = lanes.map((c) => kit.channel(c));
    const open = text(args, "open");
    if (open) view.open = toOpen(open);
    const set = <K extends keyof ViewAsk>(key: K, value: ViewAsk[K] | undefined) => {
      if (value !== undefined) view[key] = value;
    };
    set("rows", oneOf(args, "rows", ["taller", "shorter"] as const));
    set("main", oneOf(args, "main", ["piano_roll", "sampler", "console"] as const));
    set("console", oneOf(args, "console", ["wide", "narrow", "full", "normal"] as const));
    set("side", oneOf(args, "side", ["track", "sounds", "ai", "closed"] as const));
    set("tool", oneOf(args, "tool", ["arrow", "pencil", "eraser", "zoom", "scissors"] as const));
    set("grid", oneOf(args, "grid", ["off", "on", "1/1", "1/2", "1/4", "1/8", "1/16", "1/4t", "1/8t", "1/16t"] as const));
    set("lane", oneOf(args, "lane", ["velocity", "pedal", "expression", "modulation"] as const));
    set("noteNames", oneOf(args, "note_names", ["solfege", "letters"] as const));
    set("authorship", flag(args, "authorship"));
    set("scale", flag(args, "scale"));
    set("keyboardGuide", flag(args, "keyboard_guide"));
    if (flag(args, "reset_layout")) view.resetLayout = true;
    if (Object.keys(changes).length) context(changes);
    if (view.open?.what === "folder" && view.open.folder === "song") {
      app().songs.reveal();
      delete view.open;
      did.push("the song's folder open");
    }
    const asked = Object.keys(view);
    if (asked.length) {
      const { problem } = await ask("view", view);
      if (problem) throw new MusicError(`${problem}${did.length || asked.length > 1 ? ". The rest was done" : ""}`);
      did.push(...asked.map((k) => (k === "open" ? `open: ${open}` : k.replace(/[A-Z]/g, (c) => ` ${c.toLowerCase()}`))));
    }
    return did.length ? `Done, on their screen: ${did.join(" · ")}.` : "Nothing to change.";
  };

  // -------------------------------------------------------------------------
  // Files

  const add_files: Tool = async (conn, args) => {
    const paths = list(args, "paths") ?? [];
    if (!paths.length) throw new MusicError("'paths': the whole paths of the files");
    for (const p of paths) {
      if (!absolute(p)) throw new MusicError(`'${p}' is not a whole path`);
      if (!app().exists(p)) throw new MusicError(`There is no file ${p}`);
    }
    const of = (re: RegExp) => paths.filter((p) => re.test(p));
    const [audio, midi, banks, zips] = [of(AUDIO), of(MIDI), of(BANK), of(/\.zip$/i)];
    const other = paths.filter((p) => ![AUDIO, MIDI, BANK, /\.zip$/i].some((re) => re.test(p)));
    if (other.length) throw new MusicError(`Four Hands does not read ${other.map(fileName).join(", ")}: audio (wav, aif, flac, mp3, ogg), MIDI (.mid), sound banks (.sf2, .sf3, .dls) or skills (.zip)`);
    if (audio.length && midi.length) throw new MusicError("Audio and MIDI in separate calls: they go on different kinds of track");
    if (audio.length || midi.length) kit.noneOpen(conn.client, "the files are an undo step of their own");
    const trackText = text(args, "track");
    const trackId = trackText ? kit.track(trackText) : null;
    const target = trackId ? song().tracks[trackId]! : null;
    if (target && audio.length && !isAudioTrack(target)) throw new MusicError(`${target.name} is not an audio track: leave 'track' out for a new one`);
    if (target && midi.length && isAudioTrack(target)) throw new MusicError(`${target.name} is an audio track: MIDI needs another, or leave 'track' out for new ones`);
    const at = text(args, "at") ? tick(text(args, "at")!) : song().context.cursor;
    const check = sameSong();
    const { document } = kit.session();
    const actor = kit.author(conn.client);
    const where = positionText(song().meter, at);
    const out: string[] = [];

    if (audio.length) {
      const added = await app().addAudio(audio);
      check();
      const bad = added.flatMap((a) => (a.ok ? [] : [`${a.name}: ${a.error}`]));
      const files: ClipFile[] = added.flatMap((a) => (a.ok ? [{ file: a.file, name: a.name, length: a.length, ...clipArrivesWith(a, bpmAt(song(), at)) }] : []));
      if (!files.length) throw new MusicError(`They could not be read: ${bad.join("; ")}`);
      if (trackId && !song().tracks[trackId]) throw new MusicError("The user deleted that track meanwhile");
      if (!trackId && song().trackOrder.length + files.length > kit.maxTracks) throw new MusicError(`The song would have more than ${kit.maxTracks} tracks, the most it can have`);
      const label = kit.label("hFilesByAi", { files: some3(files.map((f) => f.name)) });
      if (trackId) {
        const ids = document.transact({ actor, label }, (tx) => addClips(tx, trackId, at, files));
        out.push(`Clips ${ids.map((id) => `${id} «${song().parts![id]!.name}»`).join(", ")} on ${target!.name}, from ${where}, one after another`);
      } else {
        const guided = Object.values(song().tracks).some((t) => t.guide);
        const ids = document.transact({ actor, label }, (tx) => files.map((f, i) => addTrack(tx, { name: clipName(f.name), kind: "audio", guide: !guided && i === 0, clips: { at, files: [f] } })));
        out.push(`New audio tracks: ${ids.map((id) => `${id} "${song().tracks[id]!.name}"`).join(", ")}, from ${where}`);
      }
      if (bad.length) out.push(`Not added: ${bad.join("; ")}`);
    }

    if (midi.length) {
      const read: Array<{ name: string; bytes: Uint8Array }> = [];
      for (const p of midi) read.push({ name: fileName(p), bytes: await app().read(p) });
      check();
      if (trackId && !song().tracks[trackId]) throw new MusicError("The user deleted that track meanwhile");
      let place = { trackId, tick: at };
      const done: string[] = [];
      const label = kit.label("hFilesByAi", { files: some3(midi.map(fileName)) });
      // The notes of a file of the user's are theirs; the history says the AI brought them in.
      document.transact({ actor, author: USER, label }, (tx) => {
        for (const f of read) {
          let fragment;
          try {
            fragment = midiFragment(f.bytes);
          } catch (error) {
            if (!(error instanceof MidiFileError)) throw error;
            throw new MusicError(`${f.name} is not a MIDI file that can be read`);
          }
          const plan = planMidiDrop(tx.song, fragment, place, f.name, kit.maxTracks);
          if (plan.kind === "empty") throw new MusicError(`${f.name} has no notes`);
          if (plan.kind === "full") throw new MusicError("The song has no room for more tracks");
          const results = runCommands(tx, plan.commands as CommandData[]);
          done.push(plan.kind === "notes" ? `${plan.notes} notes of ${f.name} on ${tx.song.tracks[plan.trackId]!.name}` : `${f.name} on ${plan.tracks} new track${plan.tracks === 1 ? "" : "s"} (${results.filter((r) => typeof r === "string" && r.startsWith("t")).join(", ")})`);
          const bar = barTicks(tx.song.meter);
          place = { trackId, tick: Math.ceil(plan.last / bar) * bar };
        }
      });
      out.push(`${done.join("; ")}, from ${where}. They are the user's notes`);
    }

    if (banks.length) {
      const names = await app().addBanks(banks);
      out.push(names.length ? `Sound banks added: ${names.join(", ")} (list_instruments with bank)` : "The sound banks could not be added");
      await ask("refresh", {});
    }
    if (zips.length) {
      const r = app().addSkills(zips);
      if (r.added.length) out.push(`Skills added and on: ${r.added.map((s) => `${s.name}${s.replaced ? " (replaces the one with that name)" : ""}`).join(", ")}`);
      if (r.failed.length) out.push(`Not skills: ${r.failed.map((f) => `${f.file} (${f.problem})`).join(", ")}`);
      await ask("refresh", {});
    }
    return `${out.join(". ")}. ${rev()}`;
  };

  // -------------------------------------------------------------------------
  // The sample browser (docs/architecture.md, 4.7)

  const placeAt = (at: number): SongPlace => ({ bpm: bpmAt(song(), at), key: keyAt(song(), at), barBeats: barTicks(song().meter) / PPQ });
  const round = (x: number) => Math.round(x * 100) / 100;
  const sampleLine = (s: Sample, place: SongPlace): string => {
    const f = fitting(s, { toTempo: true, toKey: true }, { times: null, semitones: 0 }, place);
    const heard = (from: string | undefined) => (from === "heard" ? "~" : "");
    return [
      `${s.name}`,
      s.loop ? "loop" : "one-shot",
      s.bpm === undefined ? (s.loop ? "tempo unknown" : null) : `${heard(s.bpmFrom)}${round(s.bpm)} BPM${s.loop && f.times !== 1 ? ` (as ${round(s.bpm * f.times)})` : ""}`,
      s.key ? `${heard(s.keyFrom)}${keyText(s.key)}${f.shift ? ` (${f.shift > 0 ? "+" : ""}${f.shift} to the song's)` : ""}` : "key unknown",
      s.seconds === undefined ? null : `${round(s.seconds)} s`,
      s.tags?.length ? s.tags.join(", ") : null,
      s.id,
    ].filter(Boolean).join(" · ");
  };
  const allSamples = async () => {
    const all = await app().samples.all();
    if (!all.state.folders.length) throw new MusicError("The user has not chosen any sample folder: they do it in Sounds › Samples, or change_settings with add_sample_folder and a folder they name");
    return all;
  };
  const sampleOf = async (args: Args): Promise<Sample> => {
    const which = text(args, "sample");
    if (!which) throw new MusicError("Say the 'sample': its whole path, or its name if there is only one");
    const { samples } = await allSamples();
    const found = samples.filter((s) => s.id === which);
    const some = found.length ? found : samples.filter((s) => fold(s.name) === fold(which));
    if (!some.length) throw new MusicError(`There is no sample '${which}' in the user's folders: find_samples looks for them`);
    if (some.length > 1) throw new MusicError(`${some.length} samples have that name, say the path: ${some.slice(0, 5).map((s) => s.id).join(", ")}`);
    return (await app().samples.know(some[0]!.id)) ?? some[0]!;
  };
  const tuningOf = (args: Args): Tuning => {
    const count = oneOf(args, "count_tempo", ["half", "as_is", "double"] as const);
    const semitones = args.semitones ?? 0;
    if (typeof semitones !== "number" || !Number.isInteger(semitones) || Math.abs(semitones) > 12) throw new MusicError("semitones is a whole number from -12 to 12");
    return { times: count ? ({ half: 0.5, as_is: 1, double: 2 } as const)[count] as Times : null, semitones };
  };
  /** How it goes into the song, in words. */
  const fitText = (s: Sample, how: { toTempo: boolean; toKey: boolean }, tuning: Tuning, place: SongPlace): string => {
    const f = fitting(s, how, tuning, place);
    const tempo = !s.loop ? "at its own speed (one-shot)" : f.bpm === null ? `at its own speed${s.bpm === undefined ? ", its tempo is not known" : ""}` : `from ${round(f.bpm)} BPM to the song's ${round(place.bpm)}`;
    const key = how.toKey && s.key ? `from ${keyText(s.key)} to ${keyText(place.key)}` : s.key ? `in its own key, ${keyText(s.key)}` : "its key is not known";
    return `${tempo}; ${key}, ${f.semitones > 0 ? "+" : ""}${f.semitones} semitones`;
  };

  const find_samples: Tool = async (_conn, args) => {
    const all = await allSamples();
    const { state } = all;
    const f: SampleFilter = { ...NO_FILTER, query: text(args, "search") ?? "" };
    const kind = oneOf(args, "kind", ["loops", "one_shots", "favourites"] as const);
    if (kind) f.kind = kind === "loops" ? "loops" : kind === "one_shots" ? "hits" : "stars";
    const place = placeAt(song().context.cursor);
    const key = text(args, "key");
    let keep: (s: Sample) => boolean = () => true;
    if (key && /^song$/i.test(key)) f.key = "song";
    else if (key) {
      const wanted = parseKey(key);
      f.key = tonicOfKey(wanted);
      keep = (s) => s.key!.mode === wanted.mode;
    }
    const tempo = text(args, "tempo");
    if (tempo && /^song$/i.test(tempo)) f.tempo = "song";
    else if (tempo) {
      const m = /^(\d+(?:\.\d+)?)(?:\s*[-–]\s*(\d+(?:\.\d+)?))?$/.exec(tempo);
      if (!m) throw new MusicError("tempo is 'song', or BPM: '120' or '118-124'");
      f.tempo = m[2] ? [Number(m[1]), Number(m[2]) + 0.01] : [Number(m[1]) - 0.5, Number(m[1]) + 0.5];
    }
    const folder = text(args, "folder");
    if (folder) {
      const found = state.folders.filter((x) => fold(x.path) === fold(folder) || fold(fileName(x.path)) === fold(folder));
      if (found.length !== 1) throw new MusicError(`The user's sample folders: ${state.folders.map((x) => x.path).join(", ")}`);
      f.folder = found[0]!.path;
    }
    const tags = list(args, "tags");
    if (tags?.length) {
      const known = new Map(all.samples.flatMap((s) => (s.tags ?? []).map((x) => [fold(x), x] as const)));
      const unknown = tags.filter((x) => !known.has(fold(x)));
      if (unknown.length) throw new MusicError(`No sample has the tag ${unknown.join(", ")}. ${known.size ? `The most used: ${tagChoices(all.samples, NO_FILTER, new Set(), place).slice(0, 40).map((x) => x.tag).join(", ")}` : "None of the user's samples has tags"}`);
      f.tags = tags.map((x) => known.get(fold(x))!);
    }
    f.sort = oneOf(args, "sort", ["fit", "name", "tempo"] as const) ?? "fit";
    const limit = Math.min(50, Math.max(1, Number(args.limit ?? 15) || 15));
    const found = filterSamples(all.samples, f, new Set(state.stars), place).filter(keep);
    const missing = state.folders.filter((x) => x.missing).map((x) => x.path);
    return [
      `${found.length} of ${all.samples.length} samples${found.length > limit ? `, the first ${limit}` : ""}${f.sort === "fit" ? ", those that go best with the song first" : ""}. The song at the cursor: ${round(place.bpm)} BPM, ${keyText(place.key)}. '~': worked out by listening, it can be wrong.`,
      ...found.slice(0, limit).map((s) => `${state.stars.includes(s.id) ? "★ " : ""}${sampleLine(s, place)}`),
      ...(state.scanning ? ["Four Hands is still reading the folders: there may be more in a moment."] : state.pending ? [`${state.pending} samples are still to be listened to: their tempo or key may be missing here.`] : []),
      ...(missing.length ? [`Not there now (a disk not connected?): ${missing.join(", ")}`] : []),
    ].join("\n");
  };

  const preview_sample: Tool = async (_conn, args) => {
    if (flag(args, "stop")) {
      await ask("sample", { stop: true });
      return "The sample stopped.";
    }
    const s = await sampleOf(args);
    const tuning = tuningOf(args);
    const [loop, withSong, toTempo, toKey] = [flag(args, "loop"), flag(args, "with_song"), flag(args, "to_tempo"), flag(args, "to_key")];
    const { how, problem } = await ask("sample", {
      id: s.id,
      tuning,
      ...(loop === undefined ? {} : { loop }),
      ...(withSong === undefined ? {} : { withSong }),
      ...(toTempo === undefined ? {} : { toTempo }),
      ...(toKey === undefined ? {} : { toKey }),
    });
    if (problem) throw new MusicError(`${s.name} does not sound: ${problem}`);
    return `The user hears ${s.name}, ${how.loop ? "in a loop until it is stopped" : "once"}, ${how.withSong ? "over the song if it plays" : "without the song"}: ${fitText(s, how, tuning, placeAt(song().context.cursor))}. It is not in the song: use_sample puts it there.`;
  };

  const use_sample: Tool = async (conn, args) => {
    const s = await sampleOf(args);
    const tuning = tuningOf(args);
    const how = { toTempo: flag(args, "to_tempo") ?? true, toKey: flag(args, "to_key") ?? true };
    kit.noneOpen(conn.client, "the sample is an undo step of its own");
    const trackText = text(args, "track");
    const trackId = trackText ? kit.track(trackText) : null;
    if (trackId && !isAudioTrack(song().tracks[trackId])) throw new MusicError(`${song().tracks[trackId]!.name} is not an audio track: leave 'track' out for a new one`);
    if (!trackId && song().trackOrder.length >= kit.maxTracks) throw new MusicError(`The song has ${kit.maxTracks} tracks, the most it can have`);
    const at = text(args, "at") ? tick(text(args, "at")!) : song().context.cursor;
    const check = sameSong();
    const { document } = kit.session();
    const actor = kit.author(conn.client);
    const [a] = await app().addAudio([s.id]);
    check();
    if (!a?.ok) throw new MusicError(`${s.name} could not be read: ${a?.error ?? "no answer"}`);
    if (trackId && !song().tracks[trackId]) throw new MusicError("The user deleted that track meanwhile");
    const place = placeAt(at);
    const arrives = arrivesAs(s, how, tuning, place);
    const file: ClipFile = { file: a.file, name: a.name, length: a.length, ...arrives, ...(arrives.bpmFrom === "user" ? { bpmFrom: "ai" as const } : {}) };
    const label = kit.label("hSampleByAi", { file: a.name });
    const said = `from ${positionText(song().meter, at)}, ${fitText(s, how, tuning, place)}`;
    if (trackId) {
      const [id] = document.transact({ actor, label }, (tx) => addClips(tx, trackId, at, [file]));
      return `Clip ${id} «${song().parts![id!]!.name}» on ${song().tracks[trackId]!.name}, ${said}. Loop or trim it with move_parts and set_clip. ${rev()}`;
    }
    const guided = Object.values(song().tracks).some((t) => t.guide);
    const id = document.transact({ actor, label }, (tx) => addTrack(tx, { name: clipName(a.name), kind: "audio", guide: !guided, clips: { at, files: [file] } }));
    const clip = Object.values(song().parts ?? {}).find((p) => p.trackId === id);
    return `New audio track ${id} "${song().tracks[id]!.name}", clip ${clip?.id}, ${said}. Loop or trim it with move_parts and set_clip. ${rev()}`;
  };

  const references: Tool = async (conn, args) => {
    const action = oneOf(args, "action", ["list", "add", "choose", "remove", "default", "listen", "match"] as const) ?? "list";
    const on = flag(args, "on") ?? true;
    const which = text(args, "reference");
    const state = () => app().references();
    const find = (): string => {
      if (!which) throw new MusicError("Say which 'reference'");
      const s = state();
      const all = [...s.library, ...s.inSong.filter((r) => !s.library.some((l) => l.id === r.id))];
      const found = all.filter((r) => r.id === which);
      const byName = found.length ? found : all.filter((r) => fold(r.name) === fold(which));
      if (byName.length !== 1) throw new MusicError(`${byName.length ? `'${which}' could be several` : `There is no reference '${which}'`}: ${all.map((r) => `${r.id} ${r.name}`).join(", ") || "the library is empty"}`);
      return byName[0]!.id;
    };
    const act = async (a: Parameters<AppControl["reference"]>[0]) => {
      const r = await app().reference(a, conn.client);
      if (!r.ok) throw new MusicError(r.error ?? "It could not be done");
    };
    if (action === "add") {
      if (!which || !absolute(which) || !AUDIO.test(which)) throw new MusicError("'reference': the whole path of an audio file (wav, aif, flac, mp3, ogg)");
      if (!app().exists(which)) throw new MusicError(`There is no file ${which}`);
      await act({ kind: "add", path: which });
    } else if (action === "choose") await act({ kind: "choose", id: find() });
    else if (action === "remove") await act({ kind: "removeFromSong", id: find() });
    else if (action === "default") await act({ kind: "default", id: find(), on });
    else if (action === "match") await act({ kind: "matched", on });
    else if (action === "listen") {
      await act({ kind: "listen", on });
      if (on && !state().listening) throw new MusicError(state().active ? "The engine does not have the reference ready: try again in a moment" : "The song has no reference: 'choose' or 'add' one first");
    }
    const s = state();
    const active = s.inSong.find((r) => r.id === s.active)?.name;
    return [
      active ? `In use: ${active}${s.listening ? ", and it is what sounds now" : ""}. Loudness ${s.matched ? "matched to the mix" : "as the file is"}.` : "This song has no reference in use.",
      `In this song: ${s.inSong.map((r) => `${r.id} ${r.name}${r.known ? "" : " (not on this computer)"}`).join(", ") || "none"}.`,
      `The user's library: ${s.library.map((r) => `${r.id} ${r.name} (${r.lufs.toFixed(1)} LUFS${r.byDefault ? ", in every new song" : ""}${r.missing ? ", its file is missing" : ""})`).join(", ") || "empty"}.`,
    ].join("\n");
  };

  const song_file: Tool = async (conn, args) => {
    const action = oneOf(args, "action", ["list", "new", "open", "demo", "save", "save_as", "export_midi"] as const) ?? "list";
    const { songs } = app();
    const now = () => {
      const f = songs.state();
      return `Open: «${f.name}» (${f.path})${f.error ? `. It could not be saved: ${f.error}` : f.dirty ? ", saving" : ", saved"}${f.provisional ? ". It still has its provisional name: save_as gives it one" : ""}.`;
    };
    if (action === "list") return `${now()}\nSongs in ${songs.folder}: ${songs.list().map((n) => `«${n}»`).join(", ") || "none"}.`;
    /** A whole path, or a name for the songs folder, with this extension. */
    const place = (ext: string): string => {
      const p = text(args, "path");
      if (!p) throw new MusicError("Say the 'path': a whole path, or a name for the user's songs folder");
      if (!absolute(p) && (/[\\/:*?"<>|]/.test(p) || /^\.+$/.test(p))) throw new MusicError(`'${p}' is neither a whole path nor a name`);
      const full = absolute(p) ? p : path.join(songs.folder, p);
      return full.toLowerCase().endsWith(ext) ? full : `${full}${ext}`;
    };
    const free = (file: string) => {
      if (app().exists(file)) throw new MusicError(`${file} already exists, and Four Hands does not write over it from here: another name`);
      if (!app().exists(path.dirname(file), true) && !app().exists(path.win32.dirname(file), true)) throw new MusicError(`The folder of ${file} does not exist`);
      return file;
    };
    try {
      if (action === "save") {
        await songs.save();
        return now();
      }
      if (action === "export_midi") {
        const file = free(place(".mid"));
        await songs.exportMidi(file);
        return `The song as MIDI: ${file}`;
      }
      if (action === "save_as") {
        await songs.saveAs(free(place(SONG)));
        return `${now()} From now on it saves there; the file it had stays as it was.`;
      }
      kit.noneOpen(conn.client, "another song would close it", true);
      if (action === "new") await songs.create();
      else if (action === "demo") await songs.demo();
      else {
        const p = text(args, "path");
        const file = p && MIDI.test(p) ? (absolute(p) ? p : path.join(songs.folder, p)) : place(SONG);
        if (!app().exists(file)) throw new MusicError(`There is no song ${file}. In the folder: ${songs.list().join(", ") || "none"}`);
        await songs.open(file);
      }
    } catch (error) {
      if (error instanceof MusicError) throw error;
      throw new MusicError((error as Error).message);
    }
    return `${now()} It is another song: read it with get_song_overview before anything else.`;
  };

  // -------------------------------------------------------------------------
  // Settings

  const settingsText = (s: SettingsNow): string => {
    const ms = (x: number) => `${Math.round(x * 1000)} ms`;
    const o = s.output;
    const { plugins } = s;
    return [
      "Four Hands · settings",
      o
        ? `Audio output: ${o.deviceText || o.device} · mode ${o.setting.mode} (there are: ${o.modes.join(", ")}) · chosen: ${o.setting.device ?? "system"} · ${o.rate} Hz, ${o.buffer} samples, ${ms(o.latency)} in all${o.problem ? ` · problem: ${o.problem}` : ""}\n  devices: ${o.devices.map((d) => `'${d}'`).join(", ") || "none"} · the system's: '${o.systemDevice}'${o.setting.mode === "shared" ? "" : ` · rates: ${o.rates.join(", ")} · buffers: ${o.buffers.join(", ")}`}`
        : "Audio output: the engine is not running",
      `Protection against cuts: ${s.protection} (${Object.entries(PROTECTION_LEVELS).map(([k, v]) => `${k} ${v} ms`).join(", ")})`,
      `MIDI port: ${s.midiPort ? `'${s.midiPort}'` : "none"} · there are: ${s.midiPorts.map((p) => `'${p}'`).join(", ") || "none"}`,
      plugins ? `Plugins: ${plugins.instruments} instruments and ${plugins.effects} effects${plugins.scannedAt ? `, last looked for on ${new Date(plugins.scannedAt).toISOString().slice(0, 16).replace("T", " ")} UTC` : ", never looked for"}${plugins.error ? ` · ${plugins.error}` : ""}` : "Plugins: the engine has not said yet",
      `Plugin folders: ${s.pluginFolders.system.join(", ") || "none"} (always) · the user's: ${s.pluginFolders.user.join(", ") || "none"}`,
      `Favourite sounds: ${s.favorites.join(", ") || "none"} · hidden plugins: ${s.hidden.join(", ") || "none"}${Object.keys(s.categories).length ? ` · moved: ${Object.entries(s.categories).map(([k, v]) => `${k} to ${v}`).join(", ")}` : ""}`,
      `Skills: ${s.skills.map((k) => `${k.name} ${k.enabled ? "on" : "off"}${k.origin === "user" ? " (the user's)" : ""}`).join(", ")}`,
      `Opinions: ${s.opinions} · what you write: ${s.writes === "proposal" ? "as proposals" : "direct"} · the user's name: ${s.userName || "not written"}`,
      `Folders: ${Object.entries(s.folders).map(([k, v]) => `${k} ${v}`).join(" · ")}`,
    ].join("\n");
  };

  const get_settings: Tool = async () => {
    const { folders, stars } = (await app().samples.all()).state;
    return `${settingsText(await ask("settings", {}))}\nSample folders: ${folders.map((f) => `${f.path} (${f.missing ? "not there now" : f.count})`).join(", ") || "none"} · samples with a star: ${stars.length} (find_samples, kind favourites)`;
  };

  const change_settings: Tool = async (_conn, args) => {
    const done: string[] = [];
    const c: SettingsChange = {};
    const output: NonNullable<SettingsChange["output"]> = {};
    const mode = oneOf(args, "output_mode", ["shared", "fast", "exclusive"] as const);
    if (mode) output.mode = mode;
    const device = text(args, "output_device");
    if (device) output.device = device;
    for (const [key, to] of [["output_rate", "rate"], ["output_buffer", "buffer"]] as const) {
      const v = args[key];
      if (v === undefined || v === null) continue;
      if (typeof v !== "number" || !(v >= 0)) throw new MusicError(`${key} is a number; 0 for the device's own`);
      output[to] = Math.round(v);
    }
    if (Object.keys(output).length) c.output = output;
    const protection = oneOf(args, "protection", Object.keys(PROTECTION_LEVELS) as ProtectionLevel[]);
    if (protection) c.protection = protection;
    const port = text(args, "midi_port");
    if (port) c.midiPort = /^none$/i.test(port) ? null : port;
    const names = [["favorite", "favorite"], ["unfavorite", "unfavorite"], ["hide", "hide"], ["unhide", "unhide"], ["skills_on", "skillsOn"], ["skills_off", "skillsOff"]] as const;
    for (const [key, to] of names) {
      const v = list(args, key);
      if (v?.length) c[to] = v;
    }
    const category = text(args, "category");
    if (category) {
      const m = /^(.+):\s*(\w+)$/.exec(category);
      if (!m || !(CATEGORIES as readonly string[]).includes(m[2]!.toLowerCase())) throw new MusicError(`category is '<sound>: <category>', with one of: ${CATEGORIES.join(", ")}`);
      c.category = { sound: m[1]!.trim(), category: m[2]!.toLowerCase() };
    }
    const opinions = oneOf(args, "opinions", ["direct", "gentle"] as const);
    if (opinions) c.opinions = opinions;
    const writes = oneOf(args, "writes", ["direct", "proposal"] as const);
    if (writes) c.writes = writes;
    const name = text(args, "user_name");
    if (name !== undefined) c.userName = name;
    const remove = text(args, "remove_plugin_folder");
    if (remove) c.removePluginFolder = remove;
    if (flag(args, "scan_plugins")) c.scanPlugins = true;
    const add = text(args, "add_plugin_folder");
    // The sample browser's: they are the main process's, not the window's.
    const { samples } = app();
    const folder = text(args, "add_sample_folder");
    if (folder) {
      if (!absolute(folder) || !app().exists(folder, true)) throw new MusicError(`There is no folder ${folder}: give its whole path`);
      samples.addFolder(folder);
      done.push(`sample folder ${folder} added: Four Hands is reading it`);
    }
    const out = text(args, "remove_sample_folder");
    if (out) {
      const { folders } = (await samples.all()).state;
      const found = folders.find((f) => fold(f.path) === fold(out));
      if (!found) throw new MusicError(`${out} is not one of the sample folders: ${folders.map((f) => f.path).join(", ") || "there are none"}`);
      samples.removeFolder(found.path);
      done.push(`sample folder ${found.path} out of the browser (its files stay where they are)`);
    }
    if (flag(args, "rescan_samples")) {
      samples.rescan();
      done.push("looking at the sample folders again");
    }
    const [star, unstar] = [list(args, "star_samples"), list(args, "unstar_samples")];
    if (star?.length || unstar?.length) {
      const { samples: all, state } = await samples.all();
      const unknown = [...(star ?? []), ...(unstar ?? [])].filter((id) => !all.some((s) => s.id === id) && !state.stars.includes(id));
      if (unknown.length) throw new MusicError(`These are not samples, with their whole path: ${unknown.join(", ")}`);
      samples.setStars([...new Set([...state.stars, ...(star ?? [])])].filter((id) => !unstar?.includes(id)));
      done.push([star?.length ? `${star.length} with a star` : "", unstar?.length ? `${unstar.length} without it` : ""].filter(Boolean).join(", "));
    }
    if (!done.length && !add && !Object.keys(c).length) throw new MusicError("Say what to change: get_settings shows every setting");
    if (add) {
      if (!absolute(add) || !app().exists(add, true)) throw new MusicError(`There is no folder ${add}: give its whole path`);
      app().addPluginFolder(add);
      done.push(`plugin folder ${add} added${c.scanPlugins ? "" : " (scan_plugins looks in it)"}`);
    }
    // Also with nothing left for the window: it shows the folders.
    const r = await ask("change", c);
    done.push(...r.done);
    const text2 = [...(done.length ? [`Changed: ${done.join("; ")}.`] : []), ...(r.problems.length ? [`Not changed: ${r.problems.join("; ")}.`] : [])].join("\n");
    if (!done.length) throw new MusicError(text2 || "Nothing was changed");
    return text2;
  };

  return { freeze_tracks, undo, resolve_proposal, playback, set_view, add_files, find_samples, preview_sample, use_sample, references, song_file, get_settings, change_settings };
}
