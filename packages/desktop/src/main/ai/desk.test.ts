import type { AppControl, WindowAskKind, WindowAsks } from "../../shared/ai-control.js";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { type CommandData, PPQ, USER, barStart, formatNotes, notesOf, orderedTracks } from "@fourhands/core";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { AiState, PatchMessage, SoundBankInfo } from "../../shared/protocol.js";
import type { ExportResult } from "../../shared/export.js";
import { heardCommands, type ReadNotesResult } from "../../shared/heard.js";
import { type Sample, type SamplesState, describeSample } from "../../shared/samples.js";
import { translator } from "../../shared/i18n.js";
import { SongSession } from "../session.js";
import { AiDesk, type ToolReply } from "./desk.js";
import { SkillLibrary } from "./skills.js";
import { LibraryCatalogFile } from "../library-catalog.js";
import { TRACK_COLOR_NAMES } from "@fourhands/mcp-tools";
import { TRACK_PALETTE } from "../../shared/track-colors.js";

const DILATACION = path.resolve(__dirname, "../../../../core/test-data/Dilatacion.mid");
const REPO_SKILLS = path.resolve(__dirname, "../../../../../skills");

let root: string;
let session: SongSession;
let desk: AiDesk;
let clock: number;
let timers: { fn: () => void; at: number; done: boolean }[];
let states: AiState[];
let logs: Record<string, unknown>[];
let cards: LibraryCatalogFile | undefined;

const BANKS: SoundBankInfo[] = [
  {
    id: "Sonatina.sf2",
    name: "Sonatina Symphonic Orchestra",
    bytes: 1,
    inUserFolder: true,
    presets: [
      { program: 0, bankMSB: 0, name: "1st Violins Sustain" },
      { program: 12, bankMSB: 0, name: "Cello Sustain", profile: { low: 36, high: 72, attack: 0.3, release: 1.5, sustain: "holds", fade: null } },
      { program: 35, bankMSB: 0, name: "Mixed Choir", profile: { low: 43, high: 84, attack: 0.62, release: 1.25, sustain: "decays", fade: 8.82 } },
    ],
  },
];

/** F2.4: what export_audio asked for, and what the export answers. */
const exportCalls: unknown[] = [];
let exportAnswer: ExportResult = { ok: true, files: [], seconds: 0, lufs: -100, truePeak: -120 };
let tone: "direct" | "gentle" = "direct";
let apply: "direct" | "proposal" = "direct";
/** F2.4, second part: what analyze_mix with render asked to measure, and what the measurement answers. */
const measureCalls: unknown[] = [];
let measureAnswer: { ok: true; seconds: number; ms: number } | { ok: false; error: string } = { ok: false, error: "playing" };

/** 30/12/2026: the app besides the song (app-tools.test.ts has its own). */
let appControl: AppControl | undefined;

/** A5b: what get_clip_notes asked to read, and what the reading gives. */
const clipCalls: unknown[] = [];
let clipModel = true;
const downloads: string[] = [];
let clipAnswer: () => Promise<ReadNotesResult> = async () => ({ ok: true, tracks: [] });

async function open(file = DILATACION): Promise<void> {
  session = await SongSession.open(
    { songsDir: path.join(root, "Four Hands"), backupsDir: path.join(root, "copias"), untitledName: "Sin título", autosaveDelayMs: 5, now: () => clock },
    file,
  );
  desk = new AiDesk({
    session: () => session,
    banks: () => BANKS,
    plugins: () => [
      { id: "VST3-Kontakt 8-1", name: "Kontakt 8", vendor: "Native Instruments", category: "Instrument|Sampler", format: "VST3", instrument: true },
      { id: "VST3-Ozone 11-2", name: "Ozone 11", vendor: "iZotope", category: "Fx|Mastering", format: "VST3", instrument: false },
    ],
    builtInSounds: () => [
      { program: 52, bankMSB: 0, name: "Choir Aahs", profile: { low: 0, high: 96, attack: 0.01, release: 1.7, sustain: "holds", fade: null } },
      { program: 46, bankMSB: 0, name: "Harp", profile: { low: 0, high: 108, attack: 0, release: 9.6, sustain: "fades", fade: 10.2 } },
    ],
    samplerSound: async (source) => {
      const name = typeof source === "string" ? source.split(/[\\/]/).pop()! : source.name;
      return /roto/.test(name) ? { ok: false, name, error: "The file is not there" } : { ok: true, file: "aaaa.wav", name, seconds: /largo/.test(name) ? 95 : 2, root: { note: 52, from: "heard" } };
    },
    soundPeaks: async () => Uint8Array.from({ length: 200 }, (_, i) => (i % 50 < 10 ? 250 : 0)),
    clipFacts: async (_file, name) => (/voz/i.test(name) ? { tempo: null, key: null } : { tempo: { bpm: 106, from: "heard", loop: false }, key: { key: { fifths: 2, mode: "minor" }, from: "heard" } }),
    skills: new SkillLibrary({ builtIn: REPO_SKILLS, user: path.join(root, "Four Hands", "Skills") }),
    libraries: () => (cards ??= new LibraryCatalogFile(path.join(root, "libraries.json"))),
    now: () => clock,
    setTimer: (fn, ms) => {
      const t = { fn, at: clock + ms, done: false };
      timers.push(t);
      return t;
    },
    clearTimer: (t) => ((t as { done: boolean }).done = true),
    onState: (s) => states.push(s),
    tone: () => tone,
    apply: () => apply,
    log: (e) => logs.push(e),
    bandStats: async (ids) => Object.fromEntries(ids.map((id) => [id, [{ mean: 3.4, max: 7.1 }, { mean: 0.6, max: 2 }, { mean: 0, max: 0.2 }]])),
    exportAudio: async (choices) => {
      exportCalls.push(choices);
      return exportAnswer;
    },
    clipNotes: {
      model: () => ({ ready: clipModel, bytes: 111_723_080 }),
      download: async (kind) => (downloads.push(kind), (clipModel = true), { ok: true }),
      read: (kind, partId, file, offset, seconds) => {
        clipCalls.push({ kind, partId, file, offset, seconds });
        return clipAnswer();
      },
      commands: (song, clip, offset, tracks) => ({ ...heardCommands(song, clip, offset, tracks, translator("es"), "es"), label: "sacó las notas" }),
    },
    app: () => appControl,
    label: translator("es"),
    measureMix: async (bars) => {
      measureCalls.push(bars);
      return measureAnswer;
    },
    reference: (id) => (id === "r1" ? { name: "Orquestal", measure: { integrated: -11.8, shortMax: -9, range: 9.4, peak: -1, truePeak: -0.6, seconds: 5, frames: [] }, missing: false } : null),
  });
  desk.connect("c1", "claude-ai");
}

/** Advances the fake clock and fires the timers that are due. */
function advance(ms: number): void {
  clock += ms;
  for (const t of timers) if (!t.done && t.at <= clock) (t.done = true), t.fn();
}

function call(tool: string, args: Record<string, unknown> = {}, conn = "c1"): ToolReply {
  return desk.call(conn, tool, args);
}

function ok(tool: string, args: Record<string, unknown> = {}, conn = "c1"): string {
  const r = call(tool, args, conn);
  if (!r.ok) throw new Error(`${tool} failed: ${r.error}`);
  return r.text;
}

function fail(tool: string, args: Record<string, unknown> = {}, conn = "c1"): string {
  const r = call(tool, args, conn);
  if (r.ok) throw new Error(`${tool} should have failed: ${r.text}`);
  return r.error;
}

function begin(description = "Contramelodía de chelo", conn = "c1"): string {
  const text = ok("begin_intervention", { description, base_revision: `r${session.song.revision}` }, conn);
  return /Intervention (i\d+)/.exec(text)![1]!;
}

const trackByName = (name: string) => orderedTracks(session.song).find((t) => t.name.toLowerCase().includes(name.toLowerCase()))!;

beforeEach(async () => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "fh-desk-"));
  clock = 1_000_000;
  timers = [];
  states = [];
  logs = [];
  cards = undefined;
  apply = "direct";
  await open();
});

afterEach(async () => {
  desk.dispose();
  await session.flush();
  session.dispose();
  fs.rmSync(root, { recursive: true, force: true });
});

describe("reading (route 1: the AI reads the song without the user describing it)", () => {
  it("gives an overview of Dilatación", () => {
    const text = ok("get_song_overview");
    expect(text).toMatch(/^Four Hands · r\d+ · "/);
    expect(text).toContain("Tempo 72 BPM · 4/4 · A minor · 52 bars");
    expect(text).toMatch(/Form: s\d+ Intro 1-8/);
    expect(text).toMatch(/Puente/);
    for (const t of orderedTracks(session.song)) expect(text).toContain(`${t.id} ${t.name}`);
    expect(text).toMatch(/all by the user/);
    expect(text).toContain("Open interventions: none");
    // Parts (16/12/2026): a song from before them opens with one per section where a track plays.
    expect(text).toMatch(/parts: p\d+ Intro 1–8, p\d+ /);
    expect(text.length).toBeLessThan(6000);
  });

  it("tells the AI which parts the user selected in the arrangement (16/12/2026)", () => {
    const cello = trackByName("cello");
    const part = Object.values(session.song.parts!).find((p) => p.trackId === cello.id)!;
    desk.setWindow({ noteNames: "letters", authorship: true, visible: null, partsSelected: [part.id] });
    const text = ok("get_user_context");
    expect(text).toContain(`Parts selected in the arrangement: ${part.id} ${part.name} on ${cello.name} (${cello.id}), c. `);
  });

  it("names an audio track's clips and tells the AI it has no notes (A1)", () => {
    session.handle({
      type: "run",
      label: "añadiste Voz.wav en una pista nueva",
      commands: [{ type: "addTrack", spec: { name: "Voz guía", kind: "audio", guide: true, clips: { at: 3840 * 8, files: [{ file: "a1b2c3d4e5f60718.wav", name: "Voz.wav", length: 41 }] } } }],
    });
    const voz = trackByName("Voz guía");
    const text = ok("get_song_overview");
    expect(text).toContain(`${voz.id} Voz guía · audio track (it plays audio files the user added; it has no notes`);
    expect(text).toMatch(/clips: p\d+ Voz 9–\d+ \(41\.0 s of «Voz\.wav» from 0:00\.0; at its own speed\) · /);
    expect(text).toContain("shown over the piano roll");
    const clip = Object.values(session.song.parts!).find((p) => p.trackId === voz.id)!;
    desk.setWindow({ noteNames: "letters", authorship: true, visible: null, partsSelected: [clip.id] });
    expect(ok("get_user_context")).toContain("(an audio clip of «Voz.wav»: no notes; get_clip_notes writes them down)");
    const iv = begin("Probar la pista de audio");
    expect(fail("add_notes", { intervention_id: iv, track: voz.id, notes: "C4 1.1 1/4" })).toMatch(/audio track/);
    ok("end_intervention", { intervention_id: iv });
  });

  it("reads a section of some tracks, and pages long reads", () => {
    const cello = trackByName("cello");
    const text = ok("read_notes", { range: "section:Puente", tracks: [cello.name] });
    expect(text).toContain(`${cello.name} (${cello.id})`);
    expect(text).toMatch(/notes? in Puente \(c\. \d+–\d+\)\./);
    const all = ok("read_notes", { range: "all" });
    expect(all).toMatch(/Page 1 of 2 \(800 of \d+ notes/);
    expect(all).toContain("Next: read_notes with page 2.");
    const second = ok("read_notes", { range: "all", page: 2 });
    expect(second).toMatch(/Page 2 of 2/);
    const lines = (all + second).split("\n").filter((l) => /^n\d+ /.test(l));
    expect(new Set(lines.map((l) => l.split(" ")[0])).size).toBe(Object.keys(session.song.notes).length);
  });

  it("analyzes what it wrote: the low clash it creates is found, with its notes", () => {
    const whole = ok("analyze");
    expect(whole).toMatch(/^Analysis of whole song \(c\. 1–52\), all tracks/);
    expect(whole).toMatch(/cannot hear sounds/);
    const iv = begin("Pedal grave de Si bemol");
    const added = ok("add_notes", { intervention_id: iv, track: "Organo", notes: "A#1 5.1 1/1 v60" });
    ok("end_intervention", { intervention_id: iv });
    const id = /n\d+/.exec(added)![0];
    const text = ok("analyze", { range: "5", tracks: ["Organo"] });
    expect(text).toMatch(/Analysis of c\. 5, Organo/);
    expect(text).toContain(id);
    expect(text).toMatch(/Low register/);
    expect(fail("analyze", { range: "90" })).toBe("Bar 90 does not exist: the song has 52 bars.");
  });

  it("explains impossible ranges in musical terms", () => {
    expect(fail("read_notes", { range: "90" })).toBe("Bar 90 does not exist: the song has 52 bars.");
    expect(fail("read_notes", { range: "1-4", tracks: ["Trompeta"] })).toMatch(/^There is no track 'Trompeta'\. Tracks: t\d+/);
  });

  it("reads what the user is looking at", () => {
    const ids = notesOf(session.song, trackByName("cello").id).slice(0, 3).map((n) => n.id);
    session.document.setContext({ selection: ids, loop: { start: barStart(session.song.meter, 17), end: barStart(session.song.meter, 21) }, cursor: barStart(session.song.meter, 17) });
    desk.setWindow({ noteNames: "solfege", authorship: true, visible: { start: 0, end: barStart(session.song.meter, 9) } });
    const text = ok("get_user_context");
    expect(text).toContain(`Selection: 3 notes`);
    expect(text).toContain(ids.join(" "));
    expect(text).toContain("Loop: c. 17–20 (range 'loop')");
    expect(text).toContain("Cursor: 17.1");
    expect(text).toContain("Visible in the piano roll: c. 1–8");
    expect(text).toContain("Do Re Mi");
    expect(text).toContain("middle C = Do4");
    expect(ok("read_notes", { range: "selection" }).split("\n").filter((l) => /^n\d+ /.test(l))).toHaveLength(3);
  });

  it("tells the AI how the user wants opinions, and that only the delivery changes (H4)", () => {
    expect(ok("get_user_context")).toMatch(/Opinions: direct \(the user's setting\)\. Lead with the problem/);
    tone = "gentle";
    const text = ok("get_user_context");
    tone = "direct";
    expect(text).toMatch(/Opinions: with tact/);
    expect(text).toContain("every problem still said");
    expect(text).toContain("Never soften what is wrong");
  });

  it("Con / Sin: after an intervention ends, the window can hear the song without it (H4)", () => {
    const messages: PatchMessage[] = [];
    const off = session.onPatch((m) => messages.push(m));
    const before = Object.keys(session.song.notes).length;
    const iv = begin("Dos notas de chelo");
    ok("add_notes", { intervention_id: iv, track: trackByName("cello").id, notes: "C3 1.1 1/4\nD3 1.2 1/4" });
    expect(messages.at(-1)?.lastAi).toBeNull(); // still writing
    expect(session.songBefore()).toBeNull();
    ok("end_intervention", { intervention_id: iv });
    off();
    expect(messages.at(-1)?.lastAi).toMatchObject({ label: "Dos notas de chelo", client: "claude-ai" });
    expect(Object.keys(session.songBefore()!.notes)).toHaveLength(before);
    expect(Object.keys(session.song.notes)).toHaveLength(before + 2);
  });

  it("tells the AI what the user changed since its last call, and shows it with get_changes_since (H4)", () => {
    expect(ok("get_user_context")).not.toContain("Since your last call"); // its first call
    expect(ok("get_changes_since")).toContain("Nothing changed.");
    const cello = trackByName("cello").id;
    const iv = begin("Dos notas");
    ok("add_notes", { intervention_id: iv, track: cello, notes: "C3 1.1 1/4\nD3 1.2 1/4" });
    ok("end_intervention", { intervention_id: iv });
    // Its own writing is not news.
    expect(ok("get_user_context")).toContain("Since your last call: nothing changed.");
    const mine = notesOf(session.song, cello).filter((n) => n.shapedBy.by === "ai").map((n) => n.id);
    session.handle({ type: "run", label: "borraste 1 nota (c. 1)", commands: [{ type: "deleteNotes", ids: [mine[0]!] }] });
    const context = ok("get_user_context");
    expect(context).toMatch(/Since your last call \(r\d+\): 1 change by the user \(borraste 1 nota \(c\. 1\)\)\. Call get_changes_since before writing\./);
    const changes = ok("get_changes_since");
    expect(changes).toContain("user · borraste 1 nota (c. 1)");
    expect(changes).toMatch(/1 removed c\. 1/);
    expect(changes).toMatch(/- n\d+ C3 1\.1 1\/4 v\d+ @ai/);
    // Asked again, nothing new.
    expect(ok("get_changes_since")).toContain("Nothing changed.");
    const rev = /last call \(r(\d+)\)/.exec(context)![1];
    expect(ok("get_changes_since", { since: `r${rev}` })).toContain("1 removed");
    // More than twelve versions later, the oldest copies are gone: only the history is left.
    for (let i = 0; i < 14; i++) {
      session.handle({ type: "run", label: `tempo ${i}`, commands: [{ type: "setSongProperties", props: { tempo: 800_000 + i } }] });
      ok("get_changes_since");
    }
    expect(ok("get_changes_since", { since: `r${rev}` })).toMatch(/No copy of r\d+ is kept/);
    expect(fail("get_changes_since", { since: "ayer" })).toMatch(/not a revision/);
  });

  it("gives the signed history newest first, and a summary by section (H4)", () => {
    const iv = begin("Contracanto");
    ok("add_notes", { intervention_id: iv, track: trackByName("cello").id, notes: "C3 1.1 1/4" });
    ok("end_intervention", { intervention_id: iv });
    const history = ok("get_history", { limit: 5 });
    expect(history.split("\n")[1]).toMatch(/^r\d+ Claude \(claude-ai\) · Contracanto$/);
    const summary = ok("summarize", { range: "section:Intro" });
    expect(summary).toMatch(/summary · c\. 1–8/);
    expect(summary).toMatch(/Intro c\. 1–8 · /);
    expect(summary).toMatch(/: silent|· user/);
  });

  it("writes expression ramps and modulation levels, reads them back as ramps, and undoes in one step (H4)", () => {
    const cello = trackByName("cello").id;
    const iv = begin("Crescendo del chelo");
    const reply = ok("write_expression", { intervention_id: iv, track: cello, curve: "expression", lines: "17-20 40>100\n21 100" });
    expect(reply).toMatch(/^Expression \(CC11\) of .* in c\. 17–21: 17\.1→20\.4\+3\/4 40→100 · 21\.1 100\./);
    const points = session.song.tracks[cello]!.curves!.expression!;
    expect(points[0]).toEqual({ tick: barStart(session.song.meter, 17), value: 40 });
    expect(points.find((p) => p.tick === barStart(session.song.meter, 21))?.value).toBe(100);
    ok("write_expression", { intervention_id: iv, track: cello, curve: "modulation", lines: "17-18 30", step: "1/8" });
    ok("end_intervention", { intervention_id: iv });
    const read = ok("read_notes", { range: "17-20", tracks: [cello] });
    expect(read).toContain("expression CC11: 17.1→20.4+3/4 40→100");
    expect(read).toContain("modulation CC1: 17.1 30");
    expect(ok("get_song_overview")).toContain("expression curve (CC11)");
    expect(fail("write_expression", { intervention_id: begin("x"), track: cello, curve: "expression", lines: "17-20 40>200" })).toMatch(/0 to 127/);
    session.handle({ type: "undo" });
    session.handle({ type: "undo" });
    expect(session.song.tracks[cello]!.curves).toBeUndefined();
  });

  it("lists the interventions it finished on this song for the activity panel, newest first (H4)", () => {
    const cello = trackByName("cello").id;
    const a = begin("Primera");
    ok("add_notes", { intervention_id: a, track: cello, notes: "C3 1.1 1/4\nD3 1.2 1/4" });
    ok("end_intervention", { intervention_id: a });
    const b = begin("Vacía");
    ok("end_intervention", { intervention_id: b });
    const c = begin("Segunda");
    ok("add_notes", { intervention_id: c, track: cello, notes: "E3 3.1 1/2" });
    ok("end_intervention", { intervention_id: c });
    const recent = desk.state().recent!;
    expect(recent.map((r) => r.description)).toEqual(["Segunda", "Primera"]); // the empty one is not listed
    expect(recent[1]).toMatchObject({ name: "Claude", added: 2, changed: 0, removed: 0, trackIds: [cello], start: 0 });
    desk.songChanged();
    expect(desk.state().recent).toEqual([]);
  });

  it("tells the AI which tracks sound outside Four Hands (H4, MIDI out)", () => {
    const cello = trackByName("cello").id;
    session.handle({ type: "run", label: "chelo a Studio One", commands: [{ type: "updateTrack", id: cello, changes: { output: "external" } }] });
    expect(ok("get_song_overview")).toMatch(/sounds outside Four Hands \(MIDI out/);
  });

  it("lists instruments with their ranges and the installed banks", () => {
    const text = ok("list_instruments");
    expect(text).toContain("Cellos / Chelos · program 42 · C2–A5");
    expect(text).toContain("Sonatina.sf2");
    expect(ok("list_instruments", { bank: "sonatina" })).toContain("Cello Sustain");
  });

  it("shows the window that the AI is reading, for a moment", () => {
    ok("get_song_overview");
    expect(states.at(-1)?.reading).toBe("Claude");
    advance(3000);
    expect(states.at(-1)?.reading).toBe(null);
  });
});

describe("interventions: one intervention = one undo step", () => {
  it("writes live, signs the history and undoes in one step", () => {
    const cello = trackByName("cello");
    const notesText = () => formatNotes(session.song).replace(/ · r\d+ · /g, " · ");
    const before = notesText();
    const revision = session.song.revision;
    const id = begin();
    const a = ok("add_notes", { intervention_id: id, track: cello.name, notes: "E3 17.1 1/2 v70\nF3 17.3 1/4" });
    expect(a).toMatch(/^Added 2 notes to .* c\. 17: n\d+ n\d+ · r\d+$/);
    expect(session.song.revision).toBe(revision + 1); // live: the window already has it
    expect(states.at(-1)?.writing[0]).toMatchObject({ id, name: "Claude", description: "Contramelodía de chelo", notes: 2, trackIds: [cello.id] });
    ok("add_notes", { intervention_id: id, track: cello.id, notes: "G3 18.1 1/1 v64" });
    const [, , third] = a.match(/n\d+/g)!;
    void third;
    const added = notesOf(session.song, cello.id).filter((n) => n.shapedBy.by === "ai");
    expect(added).toHaveLength(3);
    expect(added.every((n) => n.shapedBy.by === "ai" && n.shapedBy.client === "claude-ai")).toBe(true);
    const end = ok("end_intervention", { intervention_id: id });
    expect(end).toMatch(/closed: 3 notes added \(c\. 17–18, .*\)\. It is one undo step/);
    expect(session.history.at(-1)).toMatchObject({ label: "Contramelodía de chelo", actor: { by: "ai", client: "claude-ai" } });
    expect(session.history.filter((h) => h.label === "Contramelodía de chelo")).toHaveLength(1);
    session.handle({ type: "undo" });
    expect(notesText()).toBe(before);
    expect(states.at(-1)?.writing).toEqual([]);
  });

  it("refuses writes without an open intervention, and says why", () => {
    expect(fail("add_notes", { intervention_id: "i99", track: "t1", notes: "C4 1.1 1/4" })).toMatch(/There is no intervention i99\. Start one with begin_intervention/);
    const id = begin();
    expect(fail("begin_intervention", { description: "otra", base_revision: "r1" })).toMatch(/is still open/);
    ok("end_intervention", { intervention_id: id });
    expect(fail("add_notes", { intervention_id: id, track: "t1", notes: "C4 1.1 1/4" })).toMatch(/is closed\. You closed it/);
  });

  it("closes by itself after 5 minutes without calls, and each call restarts the count", () => {
    const id = begin();
    advance(4 * 60_000);
    ok("add_notes", { intervention_id: id, track: "t1", notes: "C4 60.1 1/4" });
    advance(4 * 60_000);
    ok("add_notes", { intervention_id: id, track: "t1", notes: "D4 60.2 1/4" });
    advance(5 * 60_000);
    expect(fail("add_notes", { intervention_id: id, track: "t1", notes: "E4 60.3 1/4" })).toMatch(/closed by itself after 5 minutes/);
    expect(logs.some((l) => l.type === "ai_intervention_closed" && l.how === "timeout")).toBe(true);
  });

  it("the user can close it from the app", () => {
    const id = begin();
    ok("add_notes", { intervention_id: id, track: "t1", notes: "C4 60.1 1/4" });
    desk.closeByUser(id);
    expect(states.at(-1)?.writing).toEqual([]);
    expect(fail("add_notes", { intervention_id: id, track: "t1", notes: "D4 60.2 1/4" })).toMatch(/The user closed it/);
  });

  it("rejects a whole call when one line is wrong, and writes nothing", () => {
    const id = begin();
    const revision = session.song.revision;
    expect(fail("add_notes", { intervention_id: id, track: "t1", notes: "C4 17.1 1/4\nG#9 17.2 1/4" })).toBe(
      'Line 2 ("G#9 17.2 1/4"): \'G#9\' is outside the MIDI range (C-1 to G9). Nothing was written.',
    );
    expect(session.song.revision).toBe(revision);
  });

  it("if the user edits in the middle, the intervention becomes more than one step but undo stays correct", () => {
    const id = begin("Bajo del verso");
    ok("add_notes", { intervention_id: id, track: "t1", notes: "C3 60.1 1/4" });
    const user = notesOf(session.song, "t1")[0]!;
    session.run("moviste 1 nota", [{ type: "moveNotes", ids: [user.id], ticks: PPQ }]);
    ok("add_notes", { intervention_id: id, track: "t1", notes: "D3 60.2 1/4" });
    expect(session.history.slice(-3).map((h) => h.label)).toEqual(["Bajo del verso", "moviste 1 nota", "Bajo del verso"]);
  });
});

describe("the user's notes are protected (docs/mcp.md, 5.2)", () => {
  it("refuses to change a note the user changed after the AI read it", () => {
    const note = notesOf(session.song, "t1")[0]!;
    const id = begin();
    session.run("subiste 1 nota", [{ type: "moveNotes", ids: [note.id], semitones: 1 }]);
    const error = fail("edit_notes", { intervention_id: id, changes: `${note.id} v40` });
    expect(error).toMatch(new RegExp(`^${note.id} has changed since r\\d+ \\(the user made it: ${note.id} \\S+ .*\\)\\. Read it again with read_notes; then pass base_revision\\. Nothing was written\\.$`));
    // After reading again, with the new revision, it is allowed.
    ok("edit_notes", { intervention_id: id, changes: `${note.id} v40`, base_revision: `r${session.song.revision}` });
    expect(session.song.notes[note.id]?.velocity).toBe(40);
  });

  it("says when the user deleted the note", () => {
    const note = notesOf(session.song, "t1")[0]!;
    const id = begin();
    session.run("borraste 1 nota", [{ type: "deleteNotes", ids: [note.id] }]);
    expect(fail("delete_notes", { intervention_id: id, note_ids: [note.id] })).toMatch(/^The user deleted n\d+ after r\d+/);
  });

  it("the AI's own changes do not block it", () => {
    const note = notesOf(session.song, "t1")[0]!;
    const id = begin();
    ok("edit_notes", { intervention_id: id, changes: `${note.id} v41` });
    ok("edit_notes", { intervention_id: id, changes: `${note.id} v42` });
    expect(session.song.notes[note.id]?.velocity).toBe(42);
  });
});

describe("route 3: my rhythm, your pitches", () => {
  it("changes only pitches; rhythm, durations, velocities and deviations stay exact", () => {
    const t = session.run("Nueva pista", [{ type: "addTrack", spec: { name: "Violines", program: 40, channel: 12 } }])[0] as string;
    // The user draws a rhythm on one pitch, slightly off the grid as a hand does.
    const bar = barStart(session.song.meter, 30);
    const drawn = [
      { pitch: 72, start: bar + 7, duration: 470, velocity: 70 },
      { pitch: 72, start: bar + PPQ - 5, duration: 230, velocity: 64 },
      { pitch: 72, start: bar + 1.5 * PPQ + 12, duration: 250, velocity: 66 },
      { pitch: 72, start: bar + 2 * PPQ, duration: 2 * PPQ - 30, velocity: 72 },
    ];
    const ids = session.run("dibujaste 4 notas", [{ type: "addNotes", trackId: t, notes: drawn }])[0] as string[];
    const before = ids.map((id) => ({ ...session.song.notes[id]! }));
    const read = ok("read_notes", { range: "30", tracks: ["Violines"] });
    expect(read).toMatch(/~s\+0\.01|~s-0\.01/);
    const id = begin("Alturas para tu ritmo");
    const text = ok("repitch_notes", { intervention_id: id, pitches: ids.map((n, i) => `${n} ${["E5", "D5", "C5", "B4"][i]}`).join("\n") });
    expect(text).toMatch(/rhythm, durations, velocities and deviations untouched/);
    ids.forEach((nid, i) => {
      const after = session.song.notes[nid]!;
      expect(after.start).toBe(before[i]!.start);
      expect(after.duration).toBe(before[i]!.duration);
      expect(after.velocity).toBe(before[i]!.velocity);
      expect(after.pitch).toBe([76, 74, 72, 71][i]);
      // Authorship rule: whoever decided the pitch now shapes the note; it was created by the user.
      // The third one already was C5: nothing changed, so it stays the user's.
      expect(after.createdBy.by).toBe("user");
      expect(after.shapedBy.by).toBe(i === 2 ? "user" : "ai");
    });
    expect(fail("repitch_notes", { intervention_id: id, pitches: `${ids[0]} E5 30.2` })).toMatch(/only changes pitches/);
  });
});

describe("route 6: play and polish", () => {
  it("writes a counter-melody without quantizing or touching what the user played", () => {
    // The user records a rubato piano phrase (no quantize).
    const bar = barStart(session.song.meter, 53);
    const played = [0, 1, 2, 3, 4, 5].map((i) => ({ pitch: 64 + i, start: bar + i * PPQ + [13, -21, 37, 8, -30, 55][i]!, duration: PPQ - [40, 10, 70, 0, 25, 90][i]!, velocity: 60 + i }));
    const ids = session.run("grabaste 6 notas", [{ type: "addNotes", trackId: "t1", notes: played }])[0] as string[];
    const snapshot = ids.map((id) => JSON.stringify(session.song.notes[id]));
    const id = begin("Contramelodía de chelo que respira contigo");
    ok("add_track", { intervention_id: id, name: "Chelo", instrument: "cello" });
    const cello = trackByName("Chelo");
    expect(cello.program).toBe(42);
    const added = ok("add_notes", { intervention_id: id, track: "Chelo", notes: "A2 53.1 1/2 ~s+0.02\nB2 53.3 1/4.\nC3 54.1 1/2 v58 ~d-0.10" });
    expect(added).toMatch(/Added 3 notes/);
    ok("end_intervention", { intervention_id: id });
    expect(ids.map((nid) => JSON.stringify(session.song.notes[nid]))).toEqual(snapshot);
    const celloNotes = notesOf(session.song, cello.id);
    expect(celloNotes[0]!.start).toBe(bar + Math.round(0.02 * PPQ));
    expect(celloNotes[2]!.duration).toBe(2 * PPQ - Math.round(0.1 * PPQ));
  });
});

describe("transformations keep the played feel", () => {
  it("move_notes keeps each note's deviation, by time and by scale degree", () => {
    const bar = barStart(session.song.meter, 53);
    const ids = session.run("grabaste", [{ type: "addNotes", trackId: "t1", notes: [{ pitch: 69, start: bar + 17, duration: PPQ, velocity: 70 }, { pitch: 72, start: bar + PPQ - 9, duration: PPQ, velocity: 70 }] }])[0] as string[];
    const id = begin("Mover");
    ok("move_notes", { intervention_id: id, note_ids: ids, by_time: "+1 bar", by_degrees: 2, base_revision: `r${session.song.revision}` });
    expect(session.song.notes[ids[0]!]).toMatchObject({ start: bar + 4 * PPQ + 17, pitch: 72 });
    expect(session.song.notes[ids[1]!]).toMatchObject({ start: bar + 5 * PPQ - 9, pitch: 76 });
  });

  it("copy_notes copies deviations and quantize_notes only does what it is told", () => {
    const bar = barStart(session.song.meter, 53);
    const ids = session.run("grabaste", [{ type: "addNotes", trackId: "t1", notes: [{ pitch: 69, start: bar + 20, duration: PPQ - 20, velocity: 70 }] }])[0] as string[];
    const id = begin("Copiar");
    const copy = ok("copy_notes", { intervention_id: id, note_ids: ids, to: "55.1" });
    const newId = /n\d+/.exec(copy.split(":")[1]!)![0];
    expect(session.song.notes[newId]!.start).toBe(barStart(session.song.meter, 55) + 20);
    ok("quantize_notes", { intervention_id: id, note_ids: [newId], grid: "1/16", strength: 50, base_revision: `r${session.song.revision}` });
    expect(session.song.notes[newId]!.start).toBe(barStart(session.song.meter, 55) + 10);
  });

  it("shape_velocities: set, crescendo and accents", () => {
    const bar = barStart(session.song.meter, 53);
    const ids = session.run("notas", [{ type: "addNotes", trackId: "t1", notes: [0, 1, 2, 3].map((i) => ({ pitch: 60, start: bar + i * PPQ, duration: PPQ, velocity: 50 })) }])[0] as string[];
    const id = begin("Dinámica");
    const base = `r${session.song.revision}`;
    ok("shape_velocities", { intervention_id: id, note_ids: ids, from: 40, to: 100, base_revision: base });
    expect(ids.map((n) => session.song.notes[n]!.velocity)).toEqual([40, 60, 80, 100]);
    ok("shape_velocities", { intervention_id: id, note_ids: ids, accent: 10, every_beats: 2, base_revision: base });
    expect(ids.map((n) => session.song.notes[n]!.velocity)).toEqual([50, 60, 90, 100]);
    expect(fail("shape_velocities", { intervention_id: id, note_ids: ids, velocity: 10, accent: 5 })).toMatch(/Use one of/);
  });
});

describe("form, harmony, pedal, properties, tracks and annotations", () => {
  it("writes them inside the same undo step", () => {
    const before = JSON.stringify({ ...session.song, revision: 0, counters: null });
    const id = begin("Preparo el final");
    ok("set_harmony", { intervention_id: id, chords: "53 Am\n53.3 F/A\n54 E7sus4" });
    expect(session.song.harmony[String(barStart(session.song.meter, 53) + 2 * PPQ)]).toBe("F/A");
    ok("set_sections", { intervention_id: id, sections: "Coda 53-56" });
    ok("write_pedal", { intervention_id: id, track: "t1", spans: "53.1-53.4+1/2\n54-55" });
    expect(session.song.tracks.t1!.pedal.at(-1)).toEqual({ start: barStart(session.song.meter, 54), end: barStart(session.song.meter, 55) });
    ok("set_song_properties", { intervention_id: id, title: "Dilatación (a cuatro manos)", tempo: 70 });
    ok("annotate", { intervention_id: id, range: "53-56", text: "Aquí respira" });
    ok("update_track", { intervention_id: id, track: "t1", volume: 70, pan: -20 });
    expect(ok("get_song_overview")).toMatch(/Coda 53-56/);
    const end = ok("end_intervention", { intervention_id: id });
    expect(end).toMatch(/chords, sections, pedal of .*, title/);
    session.handle({ type: "undo" });
    expect(JSON.stringify({ ...session.song, revision: 0, counters: null })).toBe(before);
  });

  it("rewrites and removes its own annotations, never the user's (the Severance sessions, 20/10/2026)", () => {
    session.document.transact({ actor: USER, label: "nota" }, (tx) => {
      tx.set(["annotations", "a900"], { id: "a900", start: 0, end: 3840, trackIds: [], text: "mía", author: USER });
    });
    const id = begin("Notas");
    const first = ok("annotate", { intervention_id: id, range: "1-4", text: "Versión 1" });
    const a = /Annotation (a\d+)/.exec(first)![1]!;
    ok("annotate", { intervention_id: id, range: "5-8", text: "Versión 1, otra" });
    expect(ok("annotate", { intervention_id: id, id: a, text: "Versión 2", range: "1-2" })).toMatch(/rewritten on c\. 1–2: "Versión 2" \(was "Versión 1"\)/);
    expect(session.song.annotations[a]!.text).toBe("Versión 2");
    expect(fail("annotate", { intervention_id: id, id: "a900", text: "x" })).toMatch(/is the user's/);
    expect(fail("remove_annotations", { intervention_id: id, ids: ["a900"] })).toMatch(/is the user's/);
    expect(ok("remove_annotations", { intervention_id: id, range: "all" })).toMatch(/^Removed a\d+ a\d+\. The user's annotations stay/);
    expect(Object.keys(session.song.annotations)).toEqual(["a900"]);
    ok("end_intervention", { intervention_id: id });
    session.handle({ type: "undo" });
    expect(Object.keys(session.song.annotations).length).toBe(1);
  });

  it("finds instruments and installed sounds by name", () => {
    const id = begin("Pistas");
    ok("add_track", { intervention_id: id, name: "Violas", instrument: "Violas" });
    expect(trackByName("Violas").program).toBe(41);
    ok("add_track", { intervention_id: id, name: "Chelos Sonatina", instrument: "Chelos", sound: "Sonatina.sf2 / cello sus" });
    expect(trackByName("Chelos Sonatina").sound).toEqual({ bank: "Sonatina.sf2", program: 12, bankMSB: 0, name: "Cello Sustain" });
    expect(fail("add_track", { intervention_id: id, name: "X", instrument: "theremin" })).toMatch(/not an instrument I know/);
    ok("update_track", { intervention_id: id, track: "Chelos Sonatina", sound: "default" });
    expect(trackByName("Chelos Sonatina").sound).toBeUndefined();
  });

  it("puts Four Hands' own transitions on a track, by name, and says what each key is", () => {
    expect(ok("list_instruments")).toMatch(/36 \(C2\) Impact \/ Impacto/);
    const id = begin("Transiciones");
    ok("add_track", { intervention_id: id, name: "FX", sound: "Transitions" });
    expect(trackByName("FX")).toMatchObject({ output: "plugin", plugin: { id: "fourhands:transitions", name: "Transitions" } });
    ok("add_track", { intervention_id: id, name: "FX 2", sound: "plugin / transiciones" });
    expect(trackByName("FX 2").plugin?.id).toBe("fourhands:transitions");
    expect(ok("get_song_overview")).toMatch(/FX.*Four Hands' own transitions: a kit.*41 Riser/);
    expect(ok("get_song_overview")).toMatch(/ FX · Transitions · /);
    // A key that is not of the kit would not sound: it says so.
    expect(ok("add_notes", { intervention_id: id, track: "FX", notes: "C5 1.1 1/4 v90" })).toMatch(/outside the keys of the transitions/);
  });

  it("puts plugins on tracks (phase 2): one sound per track", () => {
    expect(ok("list_instruments")).toMatch(/Kontakt 8 · Native Instruments · Instrument\|Sampler/);
    // An effect plugin is not an instrument: it is listed apart, for add_effect (F2.2 part C).
    expect(ok("list_instruments").split("Effect plugins")[0]).not.toMatch(/Ozone/);
    const id = begin("Kontakt");
    ok("add_track", { intervention_id: id, name: "Cuerdas Kontakt", sound: "plugin / kontakt" });
    expect(trackByName("Cuerdas Kontakt")).toMatchObject({ output: "plugin", plugin: { id: "VST3-Kontakt 8-1", name: "Kontakt 8" } });
    expect(fail("update_track", { intervention_id: id, track: "Cuerdas Kontakt", sound: "plugin / Ozone 11" })).toMatch(/no instrument plugin 'Ozone 11'/);
    ok("update_track", { intervention_id: id, track: "Cuerdas Kontakt", instrument: "Violines" });
    const back = trackByName("Cuerdas Kontakt");
    expect(back.output).toBeUndefined();
    expect(back.plugin).toBeUndefined();
    expect(back.program).toBe(40);
  });

  it("adds tracks past 15, sharing MIDI channels but never the drums' or the metronome's (A2, 03/11/2026)", () => {
    const id = begin("Orquesta grande");
    for (let i = 0; i < 20; i++) ok("add_track", { intervention_id: id, name: `Atril ${i + 1}`, instrument: "Violines" });
    expect(session.song.trackOrder.length).toBeGreaterThan(16);
    const channels = Array.from({ length: 20 }, (_, i) => trackByName(`Atril ${i + 1}`).channel);
    expect(channels.filter((c) => c === 9 || c === 15)).toEqual([]);
    ok("end_intervention", { intervention_id: id });
  });

  it("warns, without refusing, when notes leave the instrument's range", () => {
    const id = begin("Grave");
    ok("add_track", { intervention_id: id, name: "Chelo", instrument: "Chelos" });
    expect(ok("add_notes", { intervention_id: id, track: "Chelo", notes: "C1 53.1 1/4" })).toMatch(/outside the usual range of Cellos \(C2–A5\)/);
  });
});

describe("several AIs and pointing", () => {
  it("keeps one intervention per AI and does not let one write in another's", () => {
    desk.connect("c2", "local-agent-mode-Four Hands Studio");
    const a = begin("Desde el escritorio", "c1");
    const b = begin("Desde la web", "c2");
    expect(a).not.toBe(b);
    expect(fail("add_notes", { intervention_id: a, track: "t1", notes: "C4 53.1 1/4" }, "c2")).toMatch(/belongs to another AI/);
    expect(desk.state().writing.map((w) => w.description)).toEqual(["Desde el escritorio", "Desde la web"]);
    expect(desk.state().clients).toHaveLength(2);
  });

  it("point_to leaves a mark without touching the song", () => {
    const revision = session.song.revision;
    const text = ok("point_to", { range: "23", tracks: ["t1"], reason: "aquí el chelo cruza a la viola" });
    expect(text).toMatch(/Pointed to c\. 23 .*their view did not move/);
    expect(session.song.revision).toBe(revision);
    expect(desk.state().mark).toMatchObject({ name: "Claude", reason: "aquí el chelo cruza a la viola", trackIds: ["t1"], start: barStart(session.song.meter, 23) });
    desk.markSeen(desk.state().mark!.id);
    expect(desk.state().mark).toBeNull();
  });

  it("opening another song closes everything", async () => {
    const id = begin();
    await session.newSong();
    desk.songChanged();
    expect(desk.state().writing).toEqual([]);
    expect(fail("add_notes", { intervention_id: id, track: "t1", notes: "C4 1.1 1/4" })).toMatch(/There is no intervention/);
    // The new song's patches are still followed.
    void USER;
  });
});

describe("H3.1: the mix and the track list", () => {
  it("the overview shows each track's mix and average velocity", () => {
    const text = ok("get_song_overview");
    expect(text).toMatch(/t1 .* avg v\d+ .*mix vol 80 pan C/);
  });

  it("set_mix balances several tracks in one undo step", () => {
    const before = orderedTracks(session.song).map((t) => ({ v: t.volume, p: t.pan, m: t.mute }));
    const id = begin("Equilibro la mezcla");
    const text = ok("set_mix", { intervention_id: id, mix: "t1 vol 65 pan -40\nPiano ostinato vol 70 pan R25\nBateria mute\nt3 pan C vol 85" });
    expect(text).toContain("t1 Organo · mix vol 65 pan L40");
    expect(text).toMatch(/Piano ostinato · mix vol 70 pan R25/);
    expect(text).toMatch(/Bateria · mix vol 80 pan C muted/);
    expect(session.song.tracks.t3).toMatchObject({ volume: 0.85, pan: 0 });
    // Velocities, notes and authorship untouched: the mix is not the music.
    expect(Object.values(session.song.notes).every((n) => n.shapedBy.by === "user")).toBe(true);
    expect(ok("end_intervention", { intervention_id: id })).toMatch(/the mix/);
    session.handle({ type: "undo" });
    expect(orderedTracks(session.song).map((t) => ({ v: t.volume, p: t.pan, m: t.mute }))).toEqual(before);
  });

  it("reverb is a bus and a send, not a track setting (04/11/2026)", () => {
    const id = begin("Los violines más lejos");
    expect(fail("set_mix", { intervention_id: id, mix: "t1 rev 35" })).toMatch(/write the track or bus first/);
    ok("add_bus", { intervention_id: id, name: "Reverb", reverb: true });
    const text = ok("set_mix", { intervention_id: id, mix: "t1 send Reverb 35\nt2 vol 70 send Reverb 20" });
    expect(text).toContain("t1 Organo · mix vol 80 pan C send Reverb 35");
    expect(session.song.tracks.t2).toMatchObject({ volume: 0.7, sends: [{ bus: "b1", level: 0.2 }] });
    expect(ok("get_song_overview")).toMatch(/t2 .*mix vol 70 pan C send Reverb 20/);
    ok("end_intervention", { intervention_id: id });
  });

  it("set_tempo_changes and set_key_changes write the maps in one undo step; the overview shows them (H4)", () => {
    const id = begin("Ritardando final y modulación");
    const before = ok("get_song_overview");
    // Dilatación already ends with a ritardando: it shows, and it is what undo brings back.
    expect(before).toContain("Tempo changes: 51.1 66 · 52.1 58");
    const original = structuredClone(session.song.tempoChanges);
    const text = ok("set_tempo_changes", { intervention_id: id, changes: "49.1 rit 60\n52.3 fermata" });
    expect(text).toMatch(/^Tempo changes: 49\.1 rit 60 · 52\.3 30 · 52\.4 60\. The music lasts \d+:\d\d \(was \d+:\d\d\)/);
    expect(session.song.tempoChanges).toHaveLength(3);
    expect(ok("set_key_changes", { intervention_id: id, changes: "Coro C major" })).toContain("Key changes: c. 37 C major");
    expect(fail("set_tempo_changes", { intervention_id: id, changes: "3.1 accel 30" })).toMatch(/Line 1.*accelerando/);
    expect(fail("set_key_changes", { intervention_id: id, changes: "1 C major" })).toMatch(/set_song_properties/);
    const overview = ok("get_song_overview");
    expect(overview).toContain("Tempo changes: 49.1 rit 60 · 52.3 30 · 52.4 60");
    expect(overview).toContain("Key changes: c. 37 C major");
    expect(overview).not.toBe(before);
    ok("end_intervention", { intervention_id: id });
    session.handle({ type: "undo" });
    expect(session.song.tempoChanges).toEqual(original);
    expect("keyChanges" in session.song).toBe(false);
  });

  it("logs which intervention corrects which (H4): notes of an earlier one changed or removed", () => {
    const cello = trackByName("cello").id;
    const first = begin("Contracanto");
    const added = ok("add_notes", { intervention_id: first, track: cello, notes: "C3 1.1 1/4\nD3 1.2 1/4\nE3 1.3 1/4" });
    ok("end_intervention", { intervention_id: first });
    const [a, b] = [...added.matchAll(/\b(n\d+)\b/g)].map((m) => m[1]!);
    expect(logs.find((l) => l.type === "ai_intervention_closed" && l.id === first)).not.toHaveProperty("corrects");
    const second = begin("Limpio el contracanto");
    ok("edit_notes", { intervention_id: second, changes: `${a} B2` });
    ok("delete_notes", { intervention_id: second, note_ids: [b] });
    ok("add_notes", { intervention_id: second, track: cello, notes: "G2 1.4 1/4" });
    ok("end_intervention", { intervention_id: second });
    expect(logs.find((l) => l.type === "ai_intervention_closed" && l.id === second)).toMatchObject({ corrects: [{ id: first, notes: 2 }] });
  });

  it("proposal mode (H4): the intervention leaves the song when it ends, and comes back when the user accepts it", () => {
    apply = "proposal";
    const cello = trackByName("cello").id;
    const before = Object.keys(session.song.notes).length;
    const id = begin("Contracanto");
    ok("add_notes", { intervention_id: id, track: cello, notes: "C3 1.1 1/4\nD3 1.2 1/4" });
    expect(Object.keys(session.song.notes)).toHaveLength(before + 2);
    expect(ok("end_intervention", { intervention_id: id })).toMatch(/it left the song and waits/);
    expect(Object.keys(session.song.notes)).toHaveLength(before);
    expect(session.document.proposals.map((p) => p.id)).toEqual([id]);
    expect(ok("get_user_context")).toMatch(new RegExp(`Changes: as proposals[\\s\\S]*Pending proposals: ${id} "Contracanto"`));
    expect(logs.find((l) => l.type === "ai_intervention_closed" && l.id === id)).toMatchObject({ proposal: true });
    expect(session.handle({ type: "acceptProposal", id, label: "aceptaste la propuesta: Contracanto" }).ok).toBe(true);
    expect(Object.keys(session.song.notes)).toHaveLength(before + 2);
    expect(session.history.at(-1)).toMatchObject({ actor: { by: "user" }, author: { by: "ai", client: "claude-ai" } });
    expect(ok("get_user_context")).not.toMatch(/Pending proposals/);
  });

  it("proposal mode: a discarded proposal never touches the song; a stale one cannot be accepted", () => {
    apply = "proposal";
    const cello = trackByName("cello").id;
    const first = notesOf(session.song, cello)[0]!;
    const id = begin("Más fuerte");
    ok("shape_velocities", { intervention_id: id, range: "all", tracks: [cello], velocity: 110 });
    ok("end_intervention", { intervention_id: id });
    const rev = session.song.revision;
    expect(session.handle({ type: "discardProposal", id }).ok).toBe(true);
    expect(session.song.revision).toBe(rev);
    expect(session.document.proposals).toHaveLength(0);
    // Again, and this time the user edits a note it touches.
    const id2 = begin("Más fuerte otra vez");
    ok("shape_velocities", { intervention_id: id2, range: "all", tracks: [cello], velocity: 110 });
    ok("end_intervention", { intervention_id: id2 });
    session.run("muevo", [{ type: "moveNotes", ids: [first.id], semitones: 1 }]);
    expect(session.document.proposals[0]!.stale).toBe(true);
    expect(session.handle({ type: "acceptProposal", id: id2, label: "x" })).toMatchObject({ ok: false });
  });

  it("set_mix rejects the whole call when a line is wrong", () => {
    const id = begin("Mezcla");
    const revision = session.song.revision;
    expect(fail("set_mix", { intervention_id: id, mix: "t1 vol 65\nt2 vol 140" })).toMatch(/^Line 2 \("t2 vol 140"\): volume goes from 0 to 100\. Nothing was written\.$/);
    expect(fail("set_mix", { intervention_id: id, mix: "solo" })).toMatch(/write the track or bus first/);
    expect(fail("set_mix", { intervention_id: id, mix: "t1 vol 60\nt1 pan L10" })).toMatch(/appears twice/);
    expect(fail("set_mix", { intervention_id: id, mix: "t1 pan X9" })).toMatch(/is not a pan/);
    expect(session.song.revision).toBe(revision);
  });

  // 30/12/2026, Fran's rule: the AI can do whatever the app offers, solo included.
  it("set_mix puts tracks and buses in solo and takes them off", () => {
    const id = begin("Escucho el órgano");
    expect(ok("set_mix", { intervention_id: id, mix: "t1 solo" })).toMatch(/ solo/);
    expect(session.song.tracks.t1!.solo).toBe(true);
    ok("set_mix", { intervention_id: id, mix: "t1 unsolo" });
    expect(session.song.tracks.t1!.solo).toBe(false);
  });

  it("update_track mutes", () => {
    const id = begin("El órgano calla");
    ok("update_track", { intervention_id: id, track: "t1", mute: true });
    expect(session.song.tracks.t1!.mute).toBe(true);
    expect(fail("update_track", { intervention_id: id, track: "t1", mute: "yes" })).toMatch(/true or false/);
  });

  it("move_track reorders and remove_track removes, each undone in one step", () => {
    const id = begin("Ordeno las pistas");
    const order = [...session.song.trackOrder];
    expect(ok("move_track", { intervention_id: id, track: "t5", position: 1 })).toMatch(/^Tracks now: 1\. Bajo \(contrabajo\) \(t5\)/);
    expect(fail("move_track", { intervention_id: id, track: "t5", position: 9 })).toMatch(/position goes from 1 to 6/);
    const notes = notesOf(session.song, "t6").length;
    expect(ok("remove_track", { intervention_id: id, track: "Bateria" })).toMatch(new RegExp(`removed, with its ${notes} notes`));
    expect(session.song.tracks.t6).toBeUndefined();
    ok("end_intervention", { intervention_id: id });
    session.handle({ type: "undo" });
    expect(session.song.trackOrder).toEqual(order);
    expect(notesOf(session.song, "t6")).toHaveLength(notes);
  });

  it("remove_track is refused if the user changed that track after the AI read it", () => {
    const id = begin("Quito la percusión");
    const note = notesOf(session.song, "t6")[0]!;
    session.run("moviste 1 nota", [{ type: "moveNotes", ids: [note.id], ticks: PPQ }]);
    expect(fail("remove_track", { intervention_id: id, track: "t6" })).toMatch(new RegExp(`^${note.id} has changed since`));
    expect(session.song.tracks.t6).toBeDefined();
  });
});

describe("H3.2: track colours", () => {
  it("the overview names each track's colour", () => {
    expect(ok("get_song_overview")).toMatch(/t1 .*mix vol 80 pan C · color lavender/);
  });

  it("add_track and update_track take a colour by name, in English or Spanish", () => {
    const id = begin("Colores");
    expect(ok("add_track", { intervention_id: id, name: "Arpa", instrument: "46", color: "moss" })).toMatch(/color moss/);
    const harp = orderedTracks(session.song).at(-1)!;
    expect(harp.color).toBe(7);
    expect(ok("update_track", { intervention_id: id, track: "t1", color: "Ciruela" })).toMatch(/color plum/);
    expect(session.song.tracks.t1!.color).toBe(6);
    expect(fail("update_track", { intervention_id: id, track: "t1", color: "rojo" })).toMatch(/There is no colour 'rojo'. Colours: lavender, sand/);
    ok("end_intervention", { intervention_id: id });
    session.handle({ type: "undo" });
    expect(session.song.tracks.t1!.color).toBe(0);
  });

  it("the tool descriptions list the same colour names as the app's palette", () => {
    expect([...TRACK_COLOR_NAMES]).toEqual(TRACK_PALETTE.map((c) => c.id));
  });
});

describe("skills served by the app", () => {
  it("list_skills lists the built-in skills, the basics first, and the overview points to them", () => {
    const text = ok("list_skills");
    expect(text).toMatch(/^Skills \(\d+\)\. Load with load_skill/);
    expect(text.split("\n")[1]).toMatch(/^- four-hands-basics \(built in\): /);
    for (const name of ["feelings-to-music", "listening-review", "orchestration-register", "styles"]) expect(text).toContain(`- ${name} (built in`);
    expect(text).toMatch(/styles \(built in, 3 reference files\)/);
    expect(ok("get_song_overview")).toMatch(/\nSkills \(list_skills\): four-hands-basics, .*Load four-hands-basics before you write anything/);
  });

  it("load_skill returns the instructions without the front matter, and its references on request", () => {
    const basics = ok("load_skill", { name: "four-hands-basics" });
    expect(basics).toMatch(/^Skill four-hands-basics \(built in\)\. Follow it\./);
    expect(basics).not.toMatch(/^---$/m);
    const styles = ok("load_skill", { name: "Styles" });
    expect(styles).toContain("Reference files (load_skill with file when the instructions point to them): references/cinematic-hybrid.md, references/dark-synth.md, references/title-experimental.md");
    expect(ok("load_skill", { name: "styles", file: "references/dark-synth.md" })).toMatch(/^Skill styles, file references\/dark-synth\.md:\n\n# /);
    expect(ok("load_skill", { name: "styles", file: "dark-synth.md" })).toMatch(/file dark-synth\.md/);
  });

  it("refuses unknown skills and files outside the skill, saying what there is", () => {
    expect(fail("load_skill", { name: "jazz" })).toMatch(/^There is no skill 'jazz'\. Skills: four-hands-basics, /);
    expect(fail("load_skill", { name: "styles", file: "../four-hands-basics/SKILL.md" })).toMatch(/has no file .*Files: references\/cinematic-hybrid\.md/);
    expect(fail("load_skill", {})).toMatch(/Missing 'name'/);
    expect(fail("load_skill", { name: "jazz" })).not.toMatch(/Nothing was written/);
  });

  it("a skill in the user's folder shows up at once and wins over a built-in one with its name", () => {
    const user = path.join(root, "Four Hands", "Skills");
    fs.mkdirSync(path.join(user, "mi-armonia"), { recursive: true });
    fs.writeFileSync(path.join(user, "mi-armonia", "SKILL.md"), "---\nname: mi-armonia\ndescription: Cómo armonizo: nunca dobles la tercera.\n---\n\n# Mi armonía\n\nNunca dobles la tercera.\n");
    fs.mkdirSync(path.join(user, "styles"), { recursive: true });
    fs.writeFileSync(path.join(user, "styles", "SKILL.md"), "---\nname: styles\ndescription: Mis estilos.\n---\nSolo los míos.");
    const text = ok("list_skills");
    expect(text).toContain("- mi-armonia (the user's): Cómo armonizo: nunca dobles la tercera.");
    expect(text).toContain("- styles (the user's): Mis estilos.");
    expect(text).not.toContain("styles (built in");
    expect(ok("load_skill", { name: "mi-armonia" })).toMatch(/\(the user's\)\. Follow it\.\n\n# Mi armonía/);
    expect(ok("load_skill", { name: "styles" })).toMatch(/Solo los míos\.$/);
  });

  it("the window learns which skills an AI loaded", () => {
    ok("load_skill", { name: "jury" });
    ok("load_skill", { name: "styles", file: "references/dark-synth.md" });
    expect(desk.state().skillsUsed).toEqual(["jury", "styles"]);
  });

  it("need no intervention and don't show the AI reading the song", () => {
    states.length = 0;
    ok("list_skills");
    ok("load_skill", { name: "listening-review" });
    expect(states.every((s) => !s.reading)).toBe(true);
    expect(logs.at(-1)).toMatchObject({ type: "ai_call", tool: "load_skill", ok: true });
  });
});

describe("sound profiles", () => {
  it("list_instruments says how each built-in sound behaves, from the default bank's data", () => {
    const text = ok("list_instruments");
    expect(text).toMatch(/Choir \/ Coro · program 52 · E2–A5 · sung 'aah' vowels: no words, no consonants · fast attack, holds long notes, rings 1\.7 s after the note ends/);
    expect(text).toMatch(/Harp \/ Arpa · program 46 · B0–G#7 · fast attack, fades away in about 10\.2 s even when held, rings 9\.6 s/);
    expect(text).toMatch(/General MIDI 120-127 .* sound effects/);
  });

  it("a bank's sounds come with the keys they have samples for and their attack", () => {
    const text = ok("list_instruments", { bank: "sonatina" });
    expect(text).toContain("Mixed Choir · plays G2–C6 (silent outside), slow attack 0.62 s: sounds late, not for short hits; write it early, no loop: dies out after about 8.8 s, re-strike long notes, rings 1.3 s after the note ends");
    expect(text).toContain("Cello Sustain · plays C2–C5 (silent outside), slow attack 0.3 s");
  });

  it("writing or analysing outside a bank sound's samples is reported", () => {
    const id = begin("Chelos de Sonatina");
    ok("add_track", { intervention_id: id, name: "Chelos Sonatina", instrument: "Chelos", sound: "Sonatina.sf2 / cello sus" });
    const track = trackByName("Chelos Sonatina");
    const written = ok("add_notes", { intervention_id: id, track: track.id, notes: "C2 1.1 1/2\nB1 1.3 1/2" });
    expect(written).toMatch(/1 note is outside the keys "Cello Sustain" has samples for \(C2–C5\)/);
    ok("end_intervention", { intervention_id: id });
    expect(ok("analyze", { range: "1", tracks: [track.id] })).toMatch(/Outside the instrument's usual range \(or the keys a bank's sound has samples for\):\n.*B1/);
  });
});

describe("the song concept", () => {
  it("the overview says there is none and how to write one, then shows it with its author", () => {
    expect(ok("get_song_overview").split("\n")[2]).toMatch(/^Concept: none yet\. For a new piece, write one with set_song_properties concept/);
    const id = begin("Concepto");
    expect(ok("set_song_properties", { intervention_id: id, concept: "Dilatación: el tiempo se estira. Dura 2:20." })).toMatch(/^Song: concept rewritten\./);
    ok("end_intervention", { intervention_id: id });
    expect(session.song.concept).toEqual({ text: "Dilatación: el tiempo se estira. Dura 2:20.", author: { by: "ai", client: "claude-ai" } });
    expect(ok("get_song_overview").split("\n")[2]).toBe("Concept (by an AI; reread it before changing anything): Dilatación: el tiempo se estira. Dura 2:20.");
    expect(ok("analyze")).toMatch(/Against the limits in the song concept:\n  the concept says 2:20; the music lasts/);
  });

  it("'' removes it, and it is one undo step with the rest of the intervention", () => {
    const id = begin("Concepto");
    ok("set_song_properties", { intervention_id: id, concept: "Algo" });
    ok("set_song_properties", { intervention_id: id, concept: "" });
    ok("end_intervention", { intervention_id: id });
    expect(session.song.concept).toBeUndefined();
    expect(fail("set_song_properties", { intervention_id: begin("x"), concept: 3 })).toMatch(/'concept' must be text/);
  });
});

describe("get_levels (F2.2, 03/11/2026)", () => {
  it("reads the last playback's levels per track, says what is silent and that it is a meter", async () => {
    const { levelsText } = await import("./texts.js");
    const channels = Array.from({ length: 16 }, () => ({ peak: 0, rms: 0, clips: 0 }));
    channels[0] = { peak: 0.5, rms: 0.1, clips: 0 };
    channels[1] = { peak: 1.2, rms: 0.3, clips: 12 };
    const text = levelsText({ channels, master: { peak: 1.2, rms: 0.35, clips: 12 } }, [{ name: "Piano", channel: 0 }, { name: "Cuerdas", channel: 1 }, { name: "Cello", channel: 2 }], Date.UTC(2026, 10, 3, 13, 5));
    expect(text).toContain("- Piano: -6.0 / -20.0");
    expect(text).toContain("- Cuerdas: 1.6 / -10.5, CLIPPING (12 samples over 0 dBFS)");
    expect(text).toContain("Silent in that playback (muted, not playing there, or no notes): Cello.");
    expect(text).toMatch(/meter, not hearing/);
    expect(levelsText(null, [], null)).toMatch(/Ask the user to play/);
  });

  it("says the master's fader and the engine's load, and when the audio was cut (part B)", async () => {
    const { levelsText } = await import("./texts.js");
    const channels = [{ peak: 0.5, rms: 0.1, clips: 0 }];
    const text = levelsText({ channels, master: { peak: 0.5, rms: 0.1, clips: 0 } }, [{ name: "Piano", channel: 0 }], null, { masterVolume: 0.9, load: { avgLoad: 0.23, maxLoad: 0.4, dropouts: 0 } });
    expect(text).toContain("- Master (after its fader, vol 90): -6.0 / -20.0");
    expect(text).toContain("Engine load: 23 % average, 40 % peak of each audio block's time; no audio cut.");
    const cut = levelsText(null, [], null, { load: { avgLoad: 0.95, maxLoad: 1.3, dropouts: 2 } });
    expect(cut).toMatch(/Ask the user to play/);
    expect(cut).toMatch(/audio was CUT 2 time/);
  });
});

describe("the master fader for the AI (F2.2 part B)", () => {
  it("set_mix takes a 'master vol' line in the same undo step, and the overview shows the master", () => {
    expect(ok("get_song_overview")).toContain("Master: vol 100 (0 dB)");
    const id = begin("Bajo el máster");
    const text = ok("set_mix", { intervention_id: id, mix: "t1 vol 70\nmaster vol 90" });
    expect(text).toContain("Master · vol 90");
    expect(session.song.masterVolume).toBe(0.9);
    expect(session.song.tracks.t1!.volume).toBe(0.7);
    expect(ok("get_song_overview")).toContain("Master: vol 90");
    expect(fail("set_mix", { intervention_id: id, mix: "máster pan L20" })).toMatch(/the master only has 'vol'/);
    expect(fail("set_mix", { intervention_id: id, mix: "master vol 120" })).toMatch(/volume goes from 0 to 100/);
    ok("end_intervention", { intervention_id: id });
    session.handle({ type: "undo" });
    expect(session.song.masterVolume).toBeUndefined();
    expect(session.song.tracks.t1!.volume).toBe(0.8);
  });
});

describe("a frozen track (docs/architecture.md, 4.6)", () => {
  it("the AI sees that it is, is told why its notes do not change, and can still mix it", () => {
    const id = session.document.song.trackOrder[0]!;
    const run = (commands: CommandData[]) => session.handle({ type: "run", label: "x", commands });
    run([{ type: "updateTrack", id, changes: { output: "plugin", plugin: { id: "k", name: "Kontakt 8" } } }]);
    expect(run([{ type: "freezeTracks", tracks: [{ id, file: "abc.wav", seconds: 10, effects: true }] }]).ok).toBe(true);
    expect(ok("get_song_overview")).toMatch(/frozen \(it plays rendered audio with its effects inside/);
    const iv = /i\d+/.exec(ok("begin_intervention", { description: "notas", base_revision: `r${session.song.revision}` }))![0];
    const notes = JSON.stringify(session.document.song.notes);
    expect(fail("add_notes", { intervention_id: iv, track: id, notes: "C4 1.1 1/4 v80" })).toMatch(/is frozen.*Unfreeze it first \(freeze_tracks/);
    expect(JSON.stringify(session.document.song.notes)).toBe(notes);
    ok("set_mix", { intervention_id: iv, mix: `${id} vol 40` });
  });
});

describe("export_audio (F2.4)", () => {
  it("exports with the window's choices, says where and how loud, and refuses what cannot be", async () => {
    exportCalls.length = 0;
    exportAnswer = {
      ok: true,
      files: [
        { path: "C:\\Users\\fran\\Documents\\Four Hands\\Exportaciones\\Dilatacion.wav", format: "wav", bytes: 21_869_818 },
        { path: "C:\\Users\\fran\\Documents\\Four Hands\\Exportaciones\\Dilatacion.mp3", format: "mp3", bytes: 3_038_529 },
      ],
      seconds: 75.94,
      lufs: -14.24,
      truePeak: -1.05,
    };
    const r = await desk.callAsync("c1", "export_audio", {});
    if (!r.ok) throw new Error(r.error);
    expect(exportCalls[0]).toEqual({ range: "song", wav: { rate: 48000, bits: 24 }, mp3: true, title: undefined });
    expect(r.text).toMatch(/whole song \(1:16 with the tail\)/);
    expect(r.text).toMatch(/Dilatacion\.wav \(WAV, 21\.9 MB\)/);
    expect(r.text).toMatch(/Dilatacion\.mp3 \(MP3 320 kbps, 3\.0 MB\)/);
    expect(r.text).toMatch(/-14\.2 LUFS, true peak -1\.1 dBTP\. Not normalised/);

    await desk.callAsync("c1", "export_audio", { range: "loop", format: "wav", quality: "cd", title: "Toma 2" });
    expect(exportCalls[1]).toEqual({ range: "loop", wav: { rate: 44100, bits: 16 }, mp3: false, title: "Toma 2" });
    await desk.callAsync("c1", "export_audio", { format: "mp3" });
    expect(exportCalls[2]).toMatchObject({ wav: null, mp3: true });

    const bad = await desk.callAsync("c1", "export_audio", { format: "flac" });
    expect(bad.ok).toBe(false);
    expect(exportCalls).toHaveLength(3);
    exportAnswer = { ok: false, cancelled: true, files: [], seconds: 0, lufs: -100, truePeak: -120 };
    const cancelled = await desk.callAsync("c1", "export_audio", {});
    expect(cancelled.ok ? "" : cancelled.error).toMatch(/cancelled the export\. Nothing was written\.$/);
    exportAnswer = { ok: false, error: "The audio engine is not running", files: [], seconds: 0, lufs: -100, truePeak: -120 };
    const off = await desk.callAsync("c1", "export_audio", {});
    expect(off.ok ? "" : off.error).toMatch(/ask the user to play the song once/);
    // Exporting does not touch the song.
    expect(session.handle({ type: "undo" })).toBeDefined();
  });

  it("writes stems: a shortcut or names, and says where, how loud and whether they add up (F2.4, second part)", async () => {
    exportCalls.length = 0;
    const first = session.song.tracks[session.song.trackOrder[0]!]!;
    const folder = "C:\\Users\\fran\\Documents\\Four Hands\\Exportaciones\\Dilatacion - stems";
    exportAnswer = {
      ok: true,
      files: [],
      seconds: 75.94,
      lufs: -14.2,
      truePeak: -1.1,
      stems: {
        folder,
        files: [
          { name: first.name, path: `${folder}\\01 ${first.name}.wav`, lufs: -19.25, peak: -4.2, silent: false },
          { name: "Reverb de los sonidos de serie", path: `${folder}\\02 Reverb de los sonidos de serie.wav`, lufs: null, peak: -22.4, silent: false },
          { name: "Mudo", path: `${folder}\\03 Mudo.wav`, lufs: null, peak: -120, silent: true },
        ],
        sums: true,
        residual: -142.3,
      },
    };
    const r = await desk.callAsync("c1", "export_audio", { stems: "groups", with_mix: false, format: "mp3" });
    if (!r.ok) throw new Error(r.error);
    expect(exportCalls[0]).toMatchObject({ wav: null, mp3: true, stems: { mix: false, quality: { rate: 48000, bits: 24 } } });
    expect((exportCalls[0] as { stems: { keys: string[] } }).stems.keys.length).toBeGreaterThan(0);
    expect(r.text).toMatch(/2 stems \(WAV, lined up from the start, without the Master's effects\) in .*Dilatacion - stems:/);
    expect(r.text).toMatch(/-19\.3 LUFS, peak -4\.2 dBFS/);
    expect(r.text).toMatch(/Not written \(they never sounded\): Mudo\./);
    expect(r.text).toMatch(/They add up to the mix before the Master \(largest difference -142\.3 dB\)\./);
    expect(r.text).not.toMatch(/Integrated loudness/);

    await desk.callAsync("c1", "export_audio", { stems: [first.name.toUpperCase()] });
    expect(exportCalls[1]).toMatchObject({ stems: { keys: [`t:${first.id}`], mix: true } });
    const unknown = await desk.callAsync("c1", "export_audio", { stems: ["Trompas de Jericó"] });
    expect(unknown.ok ? "" : unknown.error).toMatch(/No track or bus called 'Trompas de Jericó'\. Tracks: /);
    expect(exportCalls).toHaveLength(2);
  });
});

describe("insert effects for the AI (F2.2 part C)", () => {
  it("adds an own effect with settings, shows it in the overview, and undoes it in one step", () => {
    const id = begin("Limpio el órgano");
    const text = ok("add_effect", { intervention_id: id, track: "t1", effect: "ecualizador", settings: "Low cut: on\nLow cut freq: 120 Hz\nHigh-mid gain: -3 dB" });
    expect(text).toMatch(/Added x1 EQ \(low cut on, low cut freq 120 Hz, high-mid gain −3.0 dB\) to Organo \(t1\)/);
    expect(session.song.tracks.t1!.inserts![0]!.params!.lowCutFreq).toBe(120);
    expect(ok("get_song_overview")).toMatch(/t1 .*effects: x1 EQ \(low cut on/);
    ok("end_intervention", { intervention_id: id });
    session.handle({ type: "undo" });
    expect(session.song.tracks.t1!.inserts).toBeUndefined();
  });

  it("puts a limiter on the Master, adjusts and moves effects, and refuses what does not exist", async () => {
    const aok = async (tool: string, args: Record<string, unknown>) => {
      const r = await desk.callAsync("c1", tool, args);
      if (!r.ok) throw new Error(`${tool} failed: ${r.error}`);
      return r.text;
    };
    const afail = async (tool: string, args: Record<string, unknown>) => {
      const r = await desk.callAsync("c1", tool, args);
      if (r.ok) throw new Error(`${tool} should have failed`);
      return r.error;
    };
    const id = begin("Máster");
    ok("add_effect", { intervention_id: id, track: "master", effect: "limiter" });
    ok("add_effect", { intervention_id: id, track: "master", effect: "compresor", position: 1 });
    expect(session.song.masterInserts!.map((x) => x.kind)).toEqual(["compressor", "limiter"]);
    expect(await aok("set_effect", { intervention_id: id, effect: "x1", settings: "Ceiling: -1.5 dB\nBypass: off" })).toMatch(/Limiter \(ceiling −1.5 dBTP\)/);
    expect(await aok("set_effect", { intervention_id: id, effect: "x2", settings: "ratio 4:1\nattack 5 ms" })).toMatch(/ratio 4:1, attack 5.0 ms/);
    ok("move_effect", { intervention_id: id, effect: "x2", position: 2 });
    expect(session.song.masterInserts!.map((x) => x.id)).toEqual(["x1", "x2"]);
    expect(ok("get_song_overview")).toMatch(/Master: vol 100 \(0 dB\) · effects: x1 Limiter/);
    expect(await afail("set_effect", { intervention_id: id, effect: "x1", settings: "Ceiling: -30 dB" })).toMatch(/Ceiling goes from −12.0 dBTP to 0.0 dBTP/);
    expect(await afail("set_effect", { intervention_id: id, effect: "x1", settings: "Drive: 3" })).toMatch(/has no 'Drive'/);
    expect(fail("add_effect", { intervention_id: id, track: "t1", effect: "Valhalla" })).toMatch(/There is no effect 'Valhalla'/);
    expect(fail("remove_effect", { intervention_id: id, effect: "x9" })).toMatch(/There is no effect x9/);
    ok("remove_effect", { intervention_id: id, effect: "x2" });
    expect(session.song.masterInserts!.map((x) => x.id)).toEqual(["x1"]);
    ok("end_intervention", { intervention_id: id });
  });

  it("draws curves as text: a pump, a tape stop in one bar, a gate that speeds up, a filter with the kick (FX3)", async () => {
    const aok = async (tool: string, args: Record<string, unknown>) => {
      const r = await desk.callAsync("c1", tool, args);
      if (!r.ok) throw new Error(`${tool} failed: ${r.error}`);
      return r.text;
    };
    const afail = async (tool: string, args: Record<string, unknown>) => {
      const r = await desk.callAsync("c1", tool, args);
      if (r.ok) throw new Error(`${tool} should have failed`);
      return r.error;
    };
    const id = begin("Movimiento");
    const added = await aok("add_effect", { intervention_id: id, track: "t1", effect: "curvas", settings: "Volume curve: pump\nVolume every: 1/8\nTime curve: tape stop\nTime amount: 0" });
    expect(added).toMatch(/Added x1 Curves \(time every 1 bar: tape stop, volume every 1\/8: pump, time amount 0 %\) to/);
    const fx = () => session.song.tracks.t1!.inserts![0]!;
    expect(Object.keys(fx().curves!)).toEqual(["time", "volume"]);
    // The tape stop only in bar 2; the volume's length by steps, never sliding.
    expect(await aok("automate", { intervention_id: id, channel: "t1", parameter: "x1: Time amount", lines: "2 100" })).toMatch(/0 % → 100 %/);
    expect(await aok("automate", { intervention_id: id, channel: "t1", parameter: "x1: Volume every", lines: "1 1/8\n2 1/16\n3 1 bar" })).toMatch(/1\/8 → 1\/16/);
    expect(await afail("automate", { intervention_id: id, channel: "t1", parameter: "x1: Volume every", lines: "1-4 1/8>1/32" })).toMatch(/no values in between/);
    // Its own points, read back the same; one curve changes and the other stays.
    expect(await aok("set_effect", { intervention_id: id, effect: "x1", settings: "Volume curve: 0 100% hold, 3/4 20% s 40, 1 100%\nFilter curve: open and close" })).toMatch(/volume every 1\/8: \[0 100% hold, 3\/4 20% s 40, 1 100%\]/);
    expect(Object.keys(fx().curves!).sort()).toEqual(["filter", "time", "volume"]);
    const read = await aok("list_effect_parameters", { effect: "x1" });
    expect(read).toMatch(/Time curve: tape stop = 0 0% curve 14, 1 50% \(ready-made: 'tape stop'/);
    expect(read).toMatch(/Volume every: 1\/8 \(1\/64 or 1\/32 or/);
    await aok("set_effect", { intervention_id: id, effect: "x1", settings: "Filter curve: none" });
    expect(Object.keys(fx().curves!)).toEqual(["time", "volume"]);
    // With the kick of another track.
    ok("add_track", { intervention_id: id, name: "Percusión" });
    const drums = Object.values(session.song.tracks).find((t) => t.name === "Percusión")!;
    expect(await aok("set_effect", { intervention_id: id, effect: "x1", settings: "Listen to: notes of Percusión, note 36" })).toMatch(new RegExp(`its curves start with the C\\d notes of ${drums.id}`));
    expect(fx().sidechain).toEqual({ from: drums.id, by: "notes", note: 36 });
    // FX5: a distortion, and only some of the bands.
    expect(await aok("set_effect", { intervention_id: id, effect: "x1", settings: "Distortion curve: hit\nDistortion type: Fold\nDistortion drive: 12 dB\nDistortion bands: high, mid\nVolume bands: low\nLow/Mid crossover: 150 Hz" })).toMatch(
      /time every 1 bar: tape stop, distortion every 1 bar: hit, volume every.*distortion bands mid \+ high, distortion type fold, distortion drive \+?12.*volume bands low, low\/mid crossover 150 Hz/i,
    );
    expect(fx().params).toMatchObject({ distortionBands: 6, distortionType: 2, volumeBands: 1, cross1: 150 });
    expect(await aok("list_effect_parameters", { effect: "x1" })).toMatch(/Distortion curve: hit = 0 100% curve -9, 1 0% \(ready-made: 'hit'/);
    // The four that came last, by their name or by points.
    expect(await aok("set_effect", { intervention_id: id, effect: "x1", settings: "Bits curve: hit\nBits depth: 4 bits\nBits rate: 3 kHz\nNoise curve: rising hits\nNoise follows: Overall level\nWidth curve: open\nPan curve: 0 50%, 1/2 100% hold, 1 50%" })).toMatch(
      /tape stop, bits every 1 bar: hit, distortion.*noise every 2 bars: rising hits, volume.*width every 2 bars: open, pan every 1 bar: \[0 50%, 1\/2 100% hold, 1 50%\]/i,
    );
    expect(fx().params).toMatchObject({ bitsDepth: 4, bitsRate: 3000, noiseFollows: 1 });
    expect(fx().curves!.pan).toEqual([{ x: 0, y: 0.5 }, { x: 0.5, y: 1, shape: "hold" }, { x: 1, y: 0.5 }]);
    expect(await afail("set_effect", { intervention_id: id, effect: "x1", settings: "Volume bands: treble" })).toMatch(/Volume bands is one of: All, Low, Mid, High/);
    // What is wrong says how it goes.
    expect(await afail("set_effect", { intervention_id: id, effect: "x1", settings: "Volume curve: tape stop" })).toMatch(/'pump' \(drops on the beat/);
    expect(await afail("set_effect", { intervention_id: id, effect: "x1", settings: "Time every: 8 bars" })).toMatch(/Time every is one of: 1\/64/);
    ok("end_intervention", { intervention_id: id });
  });

  it("puts the mastering effects on the Master: multiband, width and saturation (ESTUDIO_EFECTOS_MASTER.md)", async () => {
    const id = begin("Máster");
    ok("add_effect", { intervention_id: id, track: "master", effect: "compresor multibanda", settings: "4 bands: on\nLow threshold: -24 dB\nLow ratio: 2" });
    ok("add_effect", { intervention_id: id, track: "master", effect: "imagen estéreo", settings: "Low width: 60 %\nMono below: on" });
    ok("add_effect", { intervention_id: id, track: "master", effect: "saturation", settings: "Character: Tube\nDrive: 4 dB" });
    const [mb, wd, sat] = session.song.masterInserts!;
    expect([mb!.kind, wd!.kind, sat!.kind]).toEqual(["multiband", "width", "saturation"]);
    expect(mb!.params).toMatchObject({ band4: 1, threshold1: -24, ratio1: 2 });
    expect(wd!.params).toMatchObject({ widthLow: 60, monoBelow: 1 });
    expect(sat!.params).toMatchObject({ character: 1, drive: 4 });
    const r = await desk.callAsync("c1", "list_effect_parameters", { effect: sat!.id });
    expect(r.ok && r.text).toMatch(/Character: Tube \(Tape or Tube\)/);
    const bad = await desk.callAsync("c1", "set_effect", { intervention_id: id, effect: sat!.id, settings: "Character: Valve amp" });
    expect(!bad.ok && bad.error).toMatch(/Character is one of: Tape, Tube/);
    // DI (ESTUDIO_DINAMICAS.md): a dynamic EQ band and a compressor listening to another track's notes.
    ok("add_track", { intervention_id: id, name: "Pad" });
    ok("add_track", { intervention_id: id, name: "Melodía" });
    ok("add_effect", { intervention_id: id, track: "Pad", effect: "compressor", settings: "Listen to: notes of Melodía\nRange: 3 dB\nDetector: RMS" });
    ok("add_effect", { intervention_id: id, track: "Pad", effect: "eq", settings: "Low-mid dynamic: on\nLow-mid range: -4 dB" });
    const pad = Object.values(session.song.tracks).find((t) => t.name === "Pad")!;
    const melody = Object.values(session.song.tracks).find((t) => t.name === "Melodía")!;
    expect(pad.inserts![0]!.sidechain).toEqual({ from: melody.id, by: "notes" });
    const overview = await desk.callAsync("c1", "get_song_overview", {});
    expect(overview.ok && overview.text).toMatch(/Compressor \(range \+3\.0 dB, detector RMS, listens to the notes of t\d+\)/);
    expect(overview.ok && overview.text).toMatch(/low-mid dynamic on, low-mid range −4\.0 dB/);
    const notReverb = await desk.callAsync("c1", "add_effect", { intervention_id: id, track: "Pad", effect: "reverb", settings: "Listen to: Melodía" });
    expect(!notReverb.ok && notReverb.error).toMatch(/only a compressor or an EQ/);
    // MA5: analyze_mix says how much each multiband pressed per band.
    const mix = await desk.callAsync("c1", "analyze_mix", {});
    expect(mix.ok && mix.text).toMatch(/x\d+ Multiband on the Master: low 3.4 dB \(most 7.1\), mid 0.6 dB \(most 2.0\), high 0.0 dB/);
    expect(mix.ok && mix.text).toMatch(/Compressor on Pad \(t\d+\): reduction 3.4 dB on average \(most 7.1\) while t\d+ played/);
    expect(mix.ok && mix.text).toMatch(/EQ on Pad \(t\d+\): low-mid moved \+0.6 dB on average/);
    ok("end_intervention", { intervention_id: id });
  });

  it("names effects, and the overview says the name with what it is (04/11/2026)", async () => {
    const id = begin("Tres EQ");
    ok("add_effect", { intervention_id: id, track: "t1", effect: "eq", name: "EQ graves" });
    ok("add_effect", { intervention_id: id, track: "t1", effect: "eq" });
    const r = await desk.callAsync("c1", "set_effect", { intervention_id: id, effect: "x2", settings: "Name: EQ medios\nHigh-mid gain: -2 dB" });
    expect(r.ok && r.text).toMatch(/"EQ medios" \(EQ, high-mid gain −2.0 dB\)/);
    expect(ok("get_song_overview")).toMatch(/effects: x1 "EQ graves" \(EQ, neutral\) → x2 "EQ medios"/);
    ok("end_intervention", { intervention_id: id });
  });

  it("lists an own effect's parameters with their ranges", async () => {
    const id = begin("Compresor");
    ok("add_effect", { intervention_id: id, track: "t2", effect: "compressor" });
    const r = await desk.callAsync("c1", "list_effect_parameters", { effect: "x1" });
    expect(r.ok && r.text).toMatch(/Threshold: −18.0 dB \(−60.0 dB to 0.0 dB\)/);
    const s = await desk.callAsync("c1", "list_effect_parameters", { effect: "x1", search: "att" });
    expect(s.ok && s.text.split("\n").length).toBe(2);
    ok("end_intervention", { intervention_id: id });
  });

  it("adds a plugin effect by name; its parameters go through the engine, into the song for undo", async () => {
    const params = [
      { index: 0, name: "Input Gain", text: "0.0 dB", label: "dB", value: 0.5 },
      { index: 1, name: "Output Ceiling", text: "-0.3 dB", label: "dB", value: 0.97 },
    ];
    const set: Array<[string, number, string]> = [];
    await open();
    (desk as unknown as { options: Record<string, unknown> }).options.effectParams = async () => params;
    (desk as unknown as { options: Record<string, unknown> }).options.setEffectParam = async (id: string, index: number, text: string) => (set.push([id, index, text]), { ok: true, text: "-1.0 dB", value: 0.9 });
    const id = begin("Ozone en el máster");
    expect(ok("add_effect", { intervention_id: id, track: "master", effect: "ozone" })).toMatch(/Added x1 Ozone 11 to the Master/);
    const list = await desk.callAsync("c1", "list_effect_parameters", { effect: "x1", search: "ceiling" });
    expect(list.ok && list.text).toContain("Output Ceiling: -0.3 dB");
    const r = await desk.callAsync("c1", "set_effect", { intervention_id: id, effect: "x1", settings: "Output Ceiling: -1 dB" });
    expect(r.ok && r.text).toMatch(/Output Ceiling: -1.0 dB/);
    expect(set).toEqual([["x1", 1, "-1 dB"]]);
    expect(session.song.masterInserts![0]!.pluginParams).toEqual({ "1": 0.9 });
    expect(session.song.masterInserts![0]!.pluginBase).toEqual({ "1": 0.97 });
    const bad = await desk.callAsync("c1", "set_effect", { intervention_id: id, effect: "x1", settings: "Drive: 3" });
    expect(!bad.ok && bad.error).toMatch(/has no parameter 'Drive'/);
    ok("end_intervention", { intervention_id: id });
    expect(ok("list_instruments")).toMatch(/Effect plugins on this computer[^\n]*\n  Ozone 11 · iZotope/);
  });

  it("a value the plugin has nothing like is refused with what it can be; what it took stays in the song", async () => {
    const params = [
      { index: 2, name: "Bypass Mode", text: "Soft", label: "", value: 0 },
      { index: 3, name: "Master Mix", text: "1.00", label: "", value: 1 },
      { index: 16, name: "VolumeShaper On", text: "0.00", label: "", value: 0 },
    ];
    await open();
    const options = (desk as unknown as { options: Record<string, unknown> }).options;
    options.effectParams = async () => params;
    options.setEffectParam = async (_id: string, index: number, text: string) =>
      index === 16 ? { ok: true, text: "1.00", value: 1 } : index === 3 ? { ok: false, text: "", value: 0, range: "0.00 to 1.00" } : { ok: false, text: "", value: 0, got: text };
    const id = begin("ShaperBox en el máster");
    ok("add_effect", { intervention_id: id, track: "master", effect: "ozone" });
    const some = await desk.callAsync("c1", "set_effect", { intervention_id: id, effect: "x1", settings: "Master Mix: 7\nVolumeShaper On: 1" });
    expect(some.ok && some.text).toMatch(/VolumeShaper On: 1\.00\nIt did not take 'Master Mix: 7' \(it goes from 0\.00 to 1\.00\)/);
    expect(session.song.masterInserts![0]!.pluginParams).toEqual({ "16": 1 });
    expect(session.song.masterInserts![0]!.pluginBase).toEqual({ "16": 0 });
    const none = await desk.callAsync("c1", "set_effect", { intervention_id: id, effect: "x1", settings: "Bypass Mode: Hard" });
    expect(!none.ok && none.error).toMatch(/did not take 'Bypass Mode: Hard' \(it reads 'Soft' now/);
    expect(session.song.masterInserts![0]!.pluginParams).toEqual({ "16": 1 });
    ok("end_intervention", { intervention_id: id });
  });

  it("says when the engine cannot give a plugin's parameters", async () => {
    const id = begin("Ozone");
    ok("add_effect", { intervention_id: id, track: "t1", effect: "Ozone 11" });
    const r = await desk.callAsync("c1", "list_effect_parameters", { effect: "x1" });
    expect(!r.ok && r.error).toMatch(/engine is not running/);
    ok("end_intervention", { intervention_id: id });
  });
});

describe("buses for the AI (F2.2 part D)", () => {
  it("a song starts without buses; the overview shows them with what goes into them", () => {
    expect(ok("get_song_overview")).toMatch(/Buses: none yet/);
    const id = begin("Profundidad");
    ok("add_bus", { intervention_id: id, name: "Reverb", reverb: true });
    ok("set_mix", { intervention_id: id, mix: "t1 send Reverb 30" });
    ok("end_intervention", { intervention_id: id });
    const text = ok("get_song_overview");
    expect(text).toMatch(/Buses \(/);
    expect(text).toMatch(/b1 Reverb · vol 100 pan C · effects: x1 Reverb \(neutral\) · sends from Organo/);
  });

  it("add_bus makes a subgroup with its tracks, set_mix routes and sends, one undo step each", () => {
    const id = begin("Subgrupo de cuerdas");
    const made = ok("add_bus", { intervention_id: id, name: "Cuerdas", tracks: ["t3", "t4"] });
    expect(made).toMatch(/^Bus b1 Cuerdas → Master\. Now going into it: Melodia \(cuerdas\), Contramelodia/);
    expect(session.song.tracks.t3!.bus).toBe("b1");
    ok("add_bus", { intervention_id: id, name: "Mix bus" });
    ok("add_bus", { intervention_id: id, name: "Delay", reverb: true });
    const text = ok("set_mix", { intervention_id: id, mix: "Cuerdas vol 85 to Mix bus\nt1 send Delay 25 pre\nt2 to Mix bus send Delay 10" });
    expect(text).toContain("b1 Cuerdas · mix vol 85 pan C → Mix bus");
    expect(text).toContain("t1 Organo · mix vol 80 pan C send Delay 25 pre");
    expect(session.song.buses!.b1!.bus).toBe("b2");
    expect(session.song.tracks.t2).toMatchObject({ bus: "b2", sends: [{ bus: "b3", level: 0.1 }] });
    expect(session.song.buses!.b3!.inserts![0]!.kind).toBe("reverb");
    // Loops and unknown buses are refused, and nothing is written.
    expect(fail("set_mix", { intervention_id: id, mix: "Mix bus to Cuerdas" })).toMatch(/loop/);
    expect(fail("set_mix", { intervention_id: id, mix: "t1 to Nada" })).toMatch(/There is no bus 'Nada'/);
    ok("set_mix", { intervention_id: id, mix: "t1 nosend Delay\nt2 to master" });
    expect("sends" in session.song.tracks.t1!).toBe(false);
    expect("bus" in session.song.tracks.t2!).toBe(false);
    // Effects go on a bus by its name.
    expect(ok("add_effect", { intervention_id: id, track: "Cuerdas", effect: "compressor" })).toMatch(/to the bus Cuerdas \(b1\)/);
    ok("end_intervention", { intervention_id: id });
    session.handle({ type: "undo" });
    expect(session.song.busOrder).toBeUndefined();
    expect("bus" in session.song.tracks.t3!).toBe(false);
  });

  it("remove_bus says what moved where", () => {
    const id = begin("Buses");
    ok("add_bus", { intervention_id: id, name: "Mix bus" });
    ok("add_bus", { intervention_id: id, name: "Voces", tracks: ["t1"], to: "Mix bus" });
    ok("set_mix", { intervention_id: id, mix: "t2 send Voces 40" });
    const text = ok("remove_bus", { intervention_id: id, bus: "Voces" });
    expect(text).toMatch(/Removed the bus Voces \(b2\)\. Organo went through it and now go to Mix bus\. The sends of Piano ostinato to it are gone\./);
    expect(session.song.tracks.t1!.bus).toBe("b1");
    expect(fail("remove_bus", { intervention_id: id, bus: "Voces" })).toMatch(/There is no bus/);
    ok("end_intervention", { intervention_id: id });
  });

  it("get_levels reads the buses too", async () => {
    const { levelsText } = await import("./texts.js");
    const text = levelsText(
      { channels: [{ peak: 0.5, rms: 0.1, clips: 0 }], master: { peak: 0.5, rms: 0.1, clips: 0 }, buses: [{ peak: 0.25, rms: 0.05, clips: 0 }, { peak: 0, rms: 0, clips: 0 }] },
      [{ name: "Piano", channel: 0 }],
      null,
      { buses: [{ name: "Reverb", index: 0 }, { name: "Voces", index: 1 }] },
    );
    expect(text).toContain("- bus Reverb: -12.0 / -26.0");
    expect(text).toContain("Silent in that playback (muted, not playing there, or no notes): bus Voces.");
  });
});

describe("Four Hands' delay for the AI (04/11/2026)", () => {
  it("makes a delay return in time with the song and sets its note value in words", async () => {
    const a = async (tool: string, args: Record<string, unknown>) => desk.callAsync("c1", tool, args);
    const id = begin("Eco en la melodía");
    const made = ok("add_bus", { intervention_id: id, name: "Delay", delay: true });
    expect(made).toMatch(/effects: x1 Delay \(neutral\)/);
    ok("set_mix", { intervention_id: id, mix: "t3 send Delay 25" });
    const set = await a("set_effect", { intervention_id: id, effect: "x1", settings: "Note: 1/8 dotted\nFeedback: 45 %\nPing-pong: on" });
    expect(set.ok && set.text).toContain("x1 Delay (note 1/8 dotted, feedback 45 %, ping-pong on)");
    const bad = await a("set_effect", { intervention_id: id, effect: "x1", settings: "Note: 1/7" });
    expect(!bad.ok && bad.error).toMatch(/not a note value\. Use one of: 1\/32, 1\/16 triplet/);
    const list = await a("list_effect_parameters", { effect: "x1" });
    expect(list.ok && list.text).toMatch(/Note: 1\/8 dotted \(1\/32 to 1\/1\)/);
    ok("end_intervention", { intervention_id: id });
  });
});

describe("analyze_mix for the AI (F2.3)", () => {
  it("says to play first, and refuses targets and bars it cannot read", () => {
    expect(ok("analyze_mix")).toMatch(/Nothing measured yet/);
    expect(fail("analyze_mix", { target: "vinilo" })).toMatch(/Unknown target 'vinilo'/);
    expect(fail("analyze_mix", { bars: "por ahí" })).toMatch(/is not bars/);
    expect(fail("analyze_mix", { lufs: -2 })).toMatch(/lufs goes from -40 to -5/);
  });

  it("measures without playing: the song or some bars, never while the user plays (F2.4, second part)", async () => {
    measureCalls.length = 0;
    measureAnswer = { ok: false, error: "playing" };
    const playing = await desk.callAsync("c1", "analyze_mix", { render: true, bars: "9-12" });
    expect(playing.ok ? "" : playing.error).toMatch(/The user is playing or recording: measuring takes the sound card/);
    expect(measureCalls).toEqual([{ from: 9, to: 12 }]);
    // The window said it while measuring, and stops saying it after.
    expect(states.some((s) => !!s.measuring)).toBe(true);
    expect(states.at(-1)!.measuring).toBeNull();
    measureAnswer = { ok: true, seconds: 76, ms: 3100 };
    // Measured, the report reads the current measurement (none in this test: it says so).
    const whole = await desk.callAsync("c1", "analyze_mix", { render: true });
    expect(whole.ok && whole.text).toMatch(/Nothing measured yet/);
    expect(measureCalls[1]).toBeUndefined();
    // Without render, nothing is rendered.
    await desk.callAsync("c1", "analyze_mix", {});
    expect(measureCalls).toHaveLength(2);
    const bad = await desk.callAsync("c1", "analyze_mix", { render: true, bars: "por ahí" });
    expect(bad.ok ? "" : bad.error).toMatch(/is not bars/);
    expect(measureCalls).toHaveLength(2);
  });
});

describe("library cards (05/11/2026)", () => {
  it("fills a plugin track's card in the user's catalog, links it, shows it in the overview and warns of notes outside its range", () => {
    const id = begin("Ficha de las violas");
    ok("add_track", { intervention_id: id, name: "Violas K", sound: "plugin / kontakt" });
    expect(ok("get_song_overview")).toMatch(/Violas K.*no library card yet \(set_library_card/);
    expect(fail("set_library_card", { intervention_id: id, track: "Violas K", velocity: "weak" })).toMatch(/has no library card yet: give it a 'name'/);
    expect(fail("set_library_card", { intervention_id: id, track: "Violas K", name: "Violas", velocity: "loud" })).toMatch(/start with yes, weak, no or untested/);
    const text = ok("set_library_card", {
      intervention_id: id,
      track: "Violas K",
      name: "Symphonic Strings · Violas",
      velocity: "weak: mostly from v80 up",
      expression: "yes",
      range: "C2-C6",
      keyswitches: "C1 Sustain, C#1 Staccato",
      own_reverb: "off",
      why: "after the dynamics test",
    });
    expect(text).toContain("library card 'Symphonic Strings · Violas': velocity responds weakly (mostly from v80 up); expression CC11 responds; modulation CC1 untested; plays C2–C6: nothing outside");
    expect(text).toContain("Linked to the track (one undo step)");
    const track = trackByName("Violas K");
    expect(track.library?.name).toBe("Symphonic Strings · Violas");
    const saved = cards!.card(track.library!.id)!;
    expect(saved).toMatchObject({ host: "Kontakt 8", keyswitches: [{ pitch: 24, name: "Sustain" }, { pitch: 25, name: "Staccato" }], updated: { by: "ai", why: "after the dynamics test" } });
    expect(ok("get_song_overview")).toMatch(/Violas K.*plays through the plugin Kontakt 8 \(hosted by Four Hands\) · library card 'Symphonic Strings · Violas'/);
    // Only what is passed changes; it is not linked again.
    const second = ok("set_library_card", { intervention_id: id, track: "Violas K", modulation: "no" });
    expect(second).toContain("modulation CC1 does not respond");
    expect(second).not.toContain("Linked");
    expect(cards!.card(track.library!.id)!.velocity.state).toBe("weak");
    // Notes outside the range warn; keyswitches do not.
    const added = ok("add_notes", { intervention_id: id, track: "Violas K", notes: "C1 1.1 1/4\nC7 1.2 1/4\nE4 1.3 1/4" });
    expect(added).toMatch(/1 note is outside the range of its library card 'Symphonic Strings · Violas' \(they will not sound\) \(C2–C6\)/);
  });

  it("links an existing card by its name in another track, and refuses tracks without a plugin", () => {
    const id = begin("Fichas");
    ok("add_track", { intervention_id: id, name: "Violas A", sound: "plugin / kontakt" });
    ok("add_track", { intervention_id: id, name: "Violas B", sound: "plugin / kontakt" });
    ok("set_library_card", { intervention_id: id, track: "Violas A", name: "Symphonic Strings · Violas", expression: "yes" });
    expect(fail("set_library_card", { intervention_id: id, track: "Violas B", use: "Cellos" })).toMatch(/No card called 'Cellos'.*'Symphonic Strings · Violas'/);
    expect(ok("set_library_card", { intervention_id: id, track: "Violas B", use: "symphonic strings · violas" })).toContain("Linked to the track");
    expect(trackByName("Violas B").library).toEqual(trackByName("Violas A").library);
    expect(cards!.read().cards).toHaveLength(1);
    expect(fail("set_library_card", { intervention_id: id, track: orderedTracks(session.song)[0]!.name, name: "x" })).toMatch(/does not sound through a plugin/);
  });

  it("compare_reference: says when the song has none, and which ones it has (F2.4, second part)", () => {
    const none = desk.call("c1", "compare_reference", {});
    expect(none.ok ? "" : none.error).toMatch(/This song has no reference track/);
    session.handle({ type: "run", label: "ref", commands: [{ type: "setReferences", list: [{ id: "r1", name: "Orquestal" }, { id: "r9", name: "Otra" }], active: "r1" }] });
    const r = desk.call("c1", "compare_reference", {});
    expect(r.ok && r.text).toMatch(/Nothing of the mix measured yet to compare with Orquestal/);
    const other = desk.call("c1", "compare_reference", { reference: "otra" });
    expect(other.ok ? "" : other.error).toMatch(/not in this computer's library/);
    const missing = desk.call("c1", "compare_reference", { reference: "Trailer" });
    expect(missing.ok ? "" : missing.error).toMatch(/No reference called 'Trailer'.*Orquestal, Otra/);
    expect(desk.call("c1", "get_song_overview", {}).ok && (desk.call("c1", "get_song_overview", {}) as { text: string }).text).toMatch(/Reference track: Orquestal \(also: Otra\)/);
    session.handle({ type: "undo" });
  });
});

describe("set_clip: an audio clip and the song's tempo and key (A4a, A4b, ESTUDIO_PISTAS_AUDIO.md, 14.2)", () => {
  let ids: string[] = [];
  let iv = "";
  beforeEach(() => {
    const [audio] = session.run("pista", [{ type: "addTrack", spec: { name: "Maqueta", kind: "audio" } }]) as [string];
    ids = (session.run("audio", [
      {
        type: "addClips",
        trackId: audio,
        at: 0,
        files: ["Piano.wav", "Cuerdas.wav", "Voz.wav"].map((name, i) => ({ file: `${i}.wav`, name, length: 10 })),
      },
    ]) as [string[]])[0];
    iv = begin("Encajar el audio");
  });
  const set = (args: Record<string, unknown>) => desk.callAsync("c1", "set_clip", { intervention_id: iv, ...args });
  const audioOf = (i: number) => session.song.parts![ids[i]!]!.audio!;

  it("follows the tempo with what Four Hands hears, says it, and is one undo step", async () => {
    const r = await set({ clips: [ids[0], "Cuerdas"], follow_tempo: true });
    expect(r.ok ? r.text : r.error).toMatch(/own tempo 106 BPM, heard by Four Hands; follows the song's tempo.*adjusting the audio now/s);
    expect([audioOf(0), audioOf(1)]).toEqual([expect.objectContaining({ bpm: 106, bpmFrom: "heard", follow: true }), expect.objectContaining({ follow: true })]);
    expect(ok("get_song_overview")).toMatch(/own tempo 106 BPM/);
    session.handle({ type: "undo" });
    expect(audioOf(0).follow).toBeUndefined();
  });

  it("turns clips round, and puts a reversed copy before them (FX5)", async () => {
    const bar = 4 * 960;
    const r = await set({ clips: ["Piano"], reverse: true, fade_in: 2 });
    expect(r.ok ? r.text : r.error).toMatch(/from 0:00\.0, played backwards; .*fades in over 2 s/);
    expect(audioOf(0)).toMatchObject({ reverse: true, fadeIn: 2 });
    await set({ clips: ["Piano"], reverse: false });
    expect(audioOf(0).reverse).toBeUndefined();
    expect(audioOf(0).fadeOut).toBe(2);
    // At the start of the song there is no room; further on, it ends where the clip starts.
    const none = await set({ clips: ["Piano"], reversed_copy_before: true });
    expect(none.ok ? "" : none.error).toMatch(/no room before the clip/);
    session.run("mover", [{ type: "removeParts", ids: [ids[1]!, ids[2]!] }, { type: "moveParts", ids: [ids[0]!], by: { ticks: 8 * bar } }]);
    const made = await set({ clips: ["Piano"], reversed_copy_before: true });
    const copy = Object.values(session.song.parts!).find((p) => p.audio?.reverse)!;
    expect(made.ok ? made.text : made.error).toMatch(new RegExp(`Reversed copies before: ${copy.id} Piano`));
    expect([copy.end, copy.audio!.fadeIn]).toEqual([session.song.parts![ids[0]!]!.start, 2]);
    expect(audioOf(0).reverse).toBeUndefined();
    const nothing = await set({ clips: ["Voz"], reversed_copy_before: false });
    expect(nothing.ok).toBe(false);
  });

  it("without a beat to hear it asks for the tempo and changes nothing; given one, it is the AI's", async () => {
    const r = await set({ clips: [ids[0], "Voz"], follow_tempo: true });
    expect(r.ok ? "" : r.error).toMatch(/hears no beat in p\d+ «Voz»: give 'bpm'/);
    expect(audioOf(0).follow).toBeUndefined();
    await set({ clips: ids, follow_tempo: true, bpm: 106 });
    expect(audioOf(2)).toMatchObject({ bpm: 106, bpmFrom: "ai", follow: true });
    await set({ clips: ids, follow_tempo: false });
    expect(audioOf(2)).toMatchObject({ bpm: 106 });
    expect(audioOf(2).follow).toBeUndefined();
  });

  it("fits the key with what Four Hands hears, says where it goes, and that the notes stay (A4b)", async () => {
    const r = await set({ clips: [ids[0]], fit_key: true, semitones: 1 }); // Dilatacion is in A minor
    expect(r.ok ? r.text : r.error).toMatch(/own key B minor, heard by Four Hands; fitted to the song's key; sounds -1 semitone from its file \(\+1 by hand\)/);
    expect(r.ok ? r.text : "").toMatch(/The MIDI notes stay where they are/);
    expect(audioOf(0)).toMatchObject({ key: { fifths: 2, mode: "minor" }, keyFrom: "heard", toKey: true, semitones: 1 });
    const deaf = await set({ clips: [ids[0], "Voz"], fit_key: true, follow_tempo: true });
    expect(deaf.ok ? "" : deaf.error).toMatch(/hears no beat in p\d+ «Voz».*hears no clear key in p\d+ «Voz».*Nothing was changed/);
    await set({ clips: ["Voz"], fit_key: true, key: "E minor" });
    expect(audioOf(2)).toMatchObject({ key: { fifths: 1, mode: "minor" }, keyFrom: "ai", toKey: true });
    expect(ok("get_song_overview")).toMatch(/own key E minor, set by an AI/);
    await set({ clips: ids, fit_key: false, semitones: 0 });
    expect(ids.map((_, i) => audioOf(i).toKey ?? audioOf(i).semitones)).toEqual([undefined, undefined, undefined]);
  });

  it("sets a clip's volume and fades without touching its tempo or key, says them, and nothing is adjusted (A2)", async () => {
    const r = await set({ clips: [ids[0], "Voz"], gain_db: -4.5, fade_in: 1.5, fade_out: 3 });
    expect(r.ok ? r.text : r.error).toMatch(/its own volume -4\.5 dB; fades in over 1\.5 s and out over 3 s/);
    expect(r.ok ? r.text : "").not.toMatch(/adjusting|MIDI notes/);
    expect(audioOf(0)).toMatchObject({ gain: -4.5, fadeIn: 1.5, fadeOut: 3 });
    expect(audioOf(0).bpm).toBeUndefined();
    expect(ok("get_song_overview")).toMatch(/its own volume -4\.5 dB/);
    const long = await set({ clips: ["Voz"], fade_in: 9 });
    expect(long.ok ? "" : long.error).toMatch(/lasts 10\.00 s: its fades do not fit/);
    await set({ clips: ids, gain_db: 0, fade_in: 0, fade_out: 0 });
    expect([audioOf(0).gain, audioOf(0).fadeIn, audioOf(2).fadeOut]).toEqual([undefined, undefined, undefined]);
  });

  it("refuses what it cannot do", async () => {
    for (const [args, why] of [
      [{ clips: ids, gain_db: 20 }, /from -24 to 12/],
      [{ clips: ids, fade_in: -1 }, /number of seconds/],
      [{ clips: ids, semitones: 13 }, /whole number from -12 to 12/],
      [{ clips: ids, key: "H minor" }, /key/i],
      [{ clips: ids }, /Say what to change/],
      [{ clips: ids, bpm: 1000 }, /from 20 to 400/],
      [{ clips: ["Bajo"], follow_tempo: true }, /no audio clip 'Bajo'/],
      [{ clips: [], follow_tempo: true }, /list of clip ids/],
    ] as const) {
      const r = await set(args);
      expect(r.ok ? "" : r.error).toMatch(why);
    }
  });
});

describe("get_clip_notes: the notes of an audio clip (A5b, ESTUDIO_PISTAS_AUDIO.md, 13.7)", () => {
  const PIANO_AND_STRINGS: ReadNotesResult = {
    ok: true,
    tracks: [
      { instrument: "piano", program: 0, notes: [{ pitch: 60, start: 0, end: 1, velocity: 70 }, { pitch: 64, start: 1, end: 2, velocity: 50 }] },
      { instrument: "string_ensemble", program: 48, notes: [{ pitch: 48, start: 0, end: 4, velocity: 90 }] },
    ],
  };
  let clip = "";
  let audio = "";
  beforeEach(() => {
    clipCalls.length = 0;
    clipModel = true;
    clipAnswer = async () => PIANO_AND_STRINGS;
    [audio] = session.run("pista", [{ type: "addTrack", spec: { name: "Maqueta", kind: "audio" } }]) as [string];
    [clip] = (session.run("audio", [{ type: "addClips", trackId: audio, at: barStart(session.song.meter, 9), files: [{ file: "a.wav", name: "Maqueta.wav", length: 10 }] }]) as [string[]])[0] as [string];
  });
  const ask = (args: Record<string, unknown>) => desk.callAsync("c1", "get_clip_notes", args);

  it("puts a track per instrument under the clip, the user's notes, and the history says the AI took them out", async () => {
    const before = session.song.trackOrder.length;
    const r = await ask({ clip, source: "instrument" });
    expect(r.ok ? r.text : r.error).toMatch(/3 notes of p\d+ «Maqueta.*» in 2 new tracks under it, in one undo step/);
    expect(r.ok ? r.text : "").toMatch(/a tempo change moves them apart/);
    expect(clipCalls).toEqual([{ kind: "instrument", partId: clip, file: "a.wav", offset: 0, seconds: 10 }]);
    const at = session.song.trackOrder.indexOf(audio);
    const made = session.song.trackOrder.slice(at + 1, at + 3).map((id) => session.song.tracks[id]!);
    expect(made.map((k) => k.name)).toEqual([`${session.song.parts![clip]!.name} · Piano`, `${session.song.parts![clip]!.name} · Cuerdas`]);
    const notes = notesOf(session.song, made[0]!.id);
    expect(notes.map((n) => [n.pitch, n.velocity, n.createdBy.by])).toEqual([
      [60, 70, "user"],
      [64, 50, "user"],
    ]);
    expect(notes[0]!.start).toBe(barStart(session.song.meter, 9));
    const last = session.history.at(-1)!;
    expect([last.actor.by, last.author.by, last.label]).toEqual(["ai", "user", "sacó las notas"]);
    session.handle({ type: "undo" });
    expect(session.song.trackOrder.length).toBe(before);
  });

  it("the log says how long the reading took, not how long the answer did", async () => {
    clipAnswer = async () => ((clock += 90_000), PIANO_AND_STRINGS);
    await ask({ clip, source: "instrument" });
    expect(logs.at(-1)).toMatchObject({ type: "ai_call", tool: "get_clip_notes", ok: true, ms: 90_000 });
  });

  it("downloads the model only when told that the user agreed", async () => {
    clipModel = false;
    const r = await ask({ clip, source: "voice" });
    expect(r.ok ? "" : r.error).toMatch(/one download of 112 MB: tell the user, and if they agree call this again with download_model true/);
    expect(clipCalls).toEqual([]);
    expect(downloads).toEqual([]);
    expect((await ask({ clip, source: "voice", download_model: true })).ok).toBe(true);
    expect(downloads).toEqual(["voice"]);
  });

  it("finds the clip by name, and says what is wrong with what it cannot read", async () => {
    expect((await ask({ clip: session.song.parts![clip]!.name.toUpperCase(), source: "voice" })).ok).toBe(true);
    const text = async (args: Record<string, unknown>) => ((r) => (r.ok ? "" : r.error))(await ask(args));
    expect(await text({ clip: "p999", source: "voice" })).toMatch(/There is no audio clip 'p999'. Clips: p\d+/);
    expect(await text({ clip, source: "drums" })).toMatch(/source is 'voice'/);
    const midi = Object.values(session.song.parts!).find((p) => !p.audio)!;
    expect(await text({ clip: midi.id, source: "voice" })).toMatch(/its notes are already notes/);
    clipAnswer = async () => ({ ok: false, error: "busy" });
    expect(await text({ clip, source: "voice" })).toMatch(/one at a time.*Nothing was written/);
  });

  it("does not split an open intervention in two undo steps", async () => {
    begin();
    const r = await ask({ clip, source: "voice" });
    expect(r.ok ? "" : r.error).toMatch(/is open.*end_intervention first/);
    expect(clipCalls).toEqual([]);
  });

  it("writes nothing when nothing was heard, or the clip or the song are gone when it ends", async () => {
    const revision = session.song.revision;
    clipAnswer = async () => ({ ok: true, tracks: [] });
    const none = await ask({ clip, source: "voice" });
    expect(none.ok ? none.text : "").toMatch(/heard no notes/);
    expect(session.song.revision).toBe(revision);
    clipAnswer = async () => (session.run("borrar", [{ type: "removeTrack", id: audio }]), PIANO_AND_STRINGS);
    const gone = await ask({ clip, source: "voice" });
    expect(gone.ok ? "" : gone.error).toMatch(/deleted the clip/);
    session.handle({ type: "undo" });
    clipAnswer = async () => (await session.newSong(), PIANO_AND_STRINGS);
    const other = await ask({ clip, source: "voice" });
    expect(other.ok ? "" : other.error).toMatch(/opened another song/);
    expect(Object.keys(session.song.notes)).toEqual([]);
  });
});

describe("parts and clips in the AI's hands, and a track again (tools version 43)", () => {
  const BAR = 4 * PPQ;
  let voice = "";
  let clip = "";
  let iv = "";
  beforeEach(() => {
    voice = (session.run("voz", [{ type: "addTrack", spec: { name: "Voz", kind: "audio", clips: { at: 0, files: [{ file: "v.wav", name: "Voz.wav", length: 60 }] } } }]) as [string])[0];
    clip = Object.values(session.song.parts!).find((p) => p.trackId === voice)!.id;
    iv = begin("Recolocar");
  });
  const partsOf = (trackId: string) => Object.values(session.song.parts!).filter((p) => p.trackId === trackId).sort((a, b) => a.start - b.start);

  it("cuts a voice and moves a piece, the file's place with it", () => {
    const text = ok("split_part", { intervention_id: iv, part: clip, at: ["5.1", "3.1"] });
    expect(text).toMatch(/Split in 3: .*1\.1–3\.1; .*3\.1–5\.1; .*What sounds is the same/);
    const [, middle] = partsOf(voice);
    const { offset, seconds } = middle!.audio!;
    ok("move_parts", { intervention_id: iv, parts: [middle!.id], to: "41.1" });
    const moved = session.song.parts![middle!.id]!;
    expect([moved.start, moved.audio!.offset, moved.audio!.seconds]).toEqual([40 * BAR, offset, seconds]);
    ok("remove_parts", { intervention_id: iv, parts: [middle!.id] });
    expect(partsOf(voice)).toHaveLength(2);
    ok("end_intervention", { intervention_id: iv });
    session.handle({ type: "undo" });
    expect(partsOf(voice).map((p) => p.id)).toEqual([clip]);
    expect(fail("split_part", { intervention_id: begin(), part: clip, at: ["300.1"] })).toMatch(/300\.1 is not inside .*nothing was cut/);
  });

  it("copies a phrase to another track, or after itself several times", () => {
    const cello = trackByName("cello");
    const empty = (session.run("p", [{ type: "addTrack", spec: { name: "Violas" } }]) as [string])[0];
    const phrase = partsOf(cello.id)[0]!;
    const notes = notesOf(session.song, cello.id).filter((n) => n.start >= phrase.start && n.start < phrase.end);
    expect(ok("move_parts", { intervention_id: iv, parts: [phrase.id], to_track: "Violas", copy: true, times: 3 })).toMatch(/Copied 1 part, 3 times/);
    const got = notesOf(session.song, empty);
    expect(got).toHaveLength(notes.length * 3);
    expect(got.slice(0, notes.length).map((n) => [n.pitch, n.start])).toEqual(notes.map((n) => [n.pitch, n.start]));
    expect(partsOf(empty).map((p) => p.start)).toEqual([0, 1, 2].map((k) => phrase.start + k * (phrase.end - phrase.start)));
    expect(notesOf(session.song, cello.id).length).toBeGreaterThanOrEqual(notes.length);
    expect(got.every((n) => n.createdBy.by === "ai")).toBe(true);
    expect(ok("end_intervention", { intervention_id: iv })).toMatch(new RegExp(`${notes.length * 3} notes? added`));
  });

  it("does not cover music unless told to, says what is there, and never what the user just changed", () => {
    const cello = trackByName("cello");
    const [a, b] = partsOf(cello.id);
    const where = `${Math.round(b!.start / BAR) + 1}.1`;
    const revision = session.song.revision;
    expect(fail("move_parts", { intervention_id: iv, parts: [a!.id], to: where })).toMatch(new RegExp(`already something there: ${b!.id} .*Nothing was changed`));
    expect(session.song.revision).toBe(revision);
    const under = notesOf(session.song, cello.id).find((n) => n.start >= b!.start && n.start < b!.end)!;
    session.run("mover", [{ type: "updateNotes", changes: [{ id: under.id, velocity: 33 }] }]);
    expect(fail("move_parts", { intervention_id: iv, parts: [a!.id], to: where, replace: true })).toMatch(/has changed since/);
    ok("move_parts", { intervention_id: iv, parts: [a!.id], to: where, replace: true, base_revision: `r${session.song.revision}` });
    expect(session.song.notes[under.id]).toBeUndefined();
  });

  it("says what is wrong with what it cannot do", () => {
    const cello = partsOf(trackByName("cello").id)[0]!;
    const move = (args: Record<string, unknown>) => fail("move_parts", { intervention_id: iv, parts: [cello.id], ...args });
    expect(move({})).toMatch(/Say where they go/);
    expect(move({ to: "9.1", by: "+1 bar" })).toMatch(/not both/);
    expect(move({ to: "1.1", times: 2 })).toMatch(/copy true/);
    expect(move({ by: "-400 bars" })).toMatch(/before the beginning/);
    expect(move({ to: "200.1", to_track: "Voz" })).toMatch(/only audio goes there/);
    expect(move({ parts: ["p999"] })).toMatch(/There is no part 'p999'/);
    expect(session.history.at(-1)!.actor.by).toBe("user");
  });

  it("duplicates a track with its chain and what its plugins hold", async () => {
    const cello = trackByName("cello").id;
    session.run("k", [{ type: "updateTrack", id: cello, changes: { output: "plugin", plugin: { id: "VST3-Kontakt 8-1", name: "Kontakt 8" } } }, { type: "addInsert", target: cello, spec: { kind: "eq" } }]);
    session.keepPluginState(cello, "VST3-Kontakt 8-1", "cello.nki");
    const r = await desk.callAsync("c1", "duplicate_track", { intervention_id: iv, track: "Contramelodia (cello)", name: "Violas" });
    if (!r.ok) throw new Error(r.error);
    expect(r.text).toMatch(/"Violas" created under .*, empty, playing Kontakt 8 with what the original has in it · effects:/);
    const id = trackByName("Violas").id;
    expect(session.song.trackOrder.indexOf(id)).toBe(session.song.trackOrder.indexOf(cello) + 1);
    expect(session.pluginState(id, "VST3-Kontakt 8-1")).toBe("cello.nki");
    expect(notesOf(session.song, id)).toEqual([]);
    const full = await desk.callAsync("c1", "duplicate_track", { intervention_id: iv, track: cello, with_content: true });
    expect(full.ok && full.text).toMatch(/with its music/);
    expect((await desk.callAsync("c1", "duplicate_track", { intervention_id: iv, track: "Nada" })).ok).toBe(false);
  });
});

// 30/12/2026, Fran's rule: whatever the app offers, the AI can do (docs/mcp.md, 7.1).
describe("the rest of the app (app-tools.ts)", () => {
  let asked: Array<[string, unknown]>;
  let answers: Partial<{ [K in WindowAskKind]: (ask: WindowAsks[K]["ask"]) => WindowAsks[K]["answer"] | string }>;
  let did: string[];
  const NOW = { playing: true, recording: false, metronome: false, keyboard: false, listen: "with" as const };
  const go = async (tool: string, args: Record<string, unknown> = {}) => {
    const r = await desk.callAsync("c1", tool, args);
    if (!r.ok) throw new Error(r.error);
    return r.text;
  };
  const no = async (tool: string, args: Record<string, unknown> = {}) => {
    const r = await desk.callAsync("c1", tool, args);
    if (r.ok) throw new Error(`should have failed: ${r.text}`);
    return r.error;
  };
  const plugin = (id: string) => session.handle({ type: "run", label: "Kontakt", commands: [{ type: "updateTrack", id, changes: { output: "plugin", plugin: { id: "k", name: "Kontakt 8" } } }] });

  beforeEach(() => {
    asked = [];
    did = [];
    answers = {
      freeze: ({ ids, effects }) => ({ frozen: ids.map((id) => ({ id, file: `${id}.wav`, seconds: 10, ...(effects ? { effects: true } : {}) })), silent: [] }),
      playback: () => NOW,
      view: () => ({}),
      change: () => ({ done: ["protection high"], problems: [] }),
      refresh: () => ({}),
    };
    appControl = {
      window: async (kind, ask) => {
        asked.push([kind, ask]);
        const a = (answers[kind] as ((x: unknown) => unknown) | undefined)?.(ask);
        return (typeof a === "string" ? { ok: false, error: a } : { ok: true, value: a }) as never;
      },
      addAudio: async (paths) => paths.map((p) => (/roto/.test(p) ? { ok: false as const, name: path.basename(p), error: "not audio" } : { ok: true as const, file: "abc.wav", name: path.basename(p), length: 4, rate: 48000, channels: 2 })),
      read: async (file) => new Uint8Array(fs.readFileSync(file)),
      exists: (file, folder = false) => fs.existsSync(file) && fs.statSync(file).isDirectory() === folder,
      addBanks: async (paths) => paths.map((p) => path.basename(p)),
      addSkills: () => ({ added: [{ name: "mia", replaced: false }], failed: [] }),
      addPluginFolder: (dir) => void did.push(`folder ${dir}`),
      references: () => ({ library: [{ id: "r1", name: "Orquestal", path: "x", lufs: -11.8, range: 9, truePeak: -0.6, byDefault: false, missing: false }], inSong: [], active: null, listening: false, matched: true, mixLufs: null, busy: false }),
      reference: async (a, client) => (did.push(`${a.kind} ${"id" in a ? a.id : ""} by ${client}`), { ok: true }),
      songs: {
        folder: path.join(root, "Four Hands"),
        list: () => ["Dilatación"],
        state: () => session.fileState(),
        create: () => session.newSong(),
        open: (f) => session.load(f),
        demo: async () => {},
        save: () => session.saveNow(),
        saveAs: (f) => session.saveAs(f),
        exportMidi: (f) => session.exportMidi(f),
        reveal: () => void did.push("reveal"),
      },
    };
  });
  afterEach(() => (appControl = undefined));

  it("freezes, unfreezes and freezes again, each one an undo step of the AI's", async () => {
    expect(await no("freeze_tracks", { action: "freeze", tracks: ["t1"] })).toMatch(/Only tracks that play through a plugin.*t1/);
    plugin("t1");
    const iv = begin();
    expect(await no("freeze_tracks", { action: "freeze", tracks: ["t1"] })).toMatch(/is open.*end_intervention first/);
    ok("end_intervention", { intervention_id: iv });
    expect(await go("freeze_tracks", { action: "freeze", tracks: ["t1"] })).toMatch(/^Frozen: .*\(t1\), with their effects inside/);
    expect(session.song.tracks.t1!.frozen).toMatchObject({ file: "t1.wav", effects: true });
    expect(session.history.at(-1)).toMatchObject({ actor: { by: "ai" }, label: expect.stringMatching(/^congelar /) });
    expect(await no("freeze_tracks", { action: "freeze", tracks: ["t1"] })).toMatch(/Already frozen/);
    await go("freeze_tracks", { action: "refreeze", tracks: ["t1"] });
    expect(session.song.tracks.t1!.frozen).toBeDefined();
    await go("freeze_tracks", { action: "unfreeze", tracks: ["t1"] });
    expect(session.song.tracks.t1!.frozen).toBeUndefined();
    session.handle({ type: "undo" });
    expect(session.song.tracks.t1!.frozen).toBeDefined();
  });

  it("turns a frozen track into audio, and says why the window could not render", async () => {
    plugin("t1");
    const tracks = session.song.trackOrder.length;
    expect(await go("freeze_tracks", { action: "to_audio", tracks: ["t1"] })).toMatch(/New audio tracks: t\d+/);
    expect(session.song.trackOrder.length).toBe(tracks + 1);
    plugin("t2");
    answers.freeze = () => "The audio engine is not running";
    expect(await no("freeze_tracks", { action: "freeze", tracks: ["t2"] })).toBe("The audio engine is not running. Nothing was written.");
    expect(session.song.tracks.t2!.frozen).toBeUndefined();
  });

  it("undoes, redoes and goes to a step, says whose it was, and never under an open intervention", async () => {
    const start = session.song.revision;
    const iv = begin("Órgano más bajo");
    ok("set_mix", { intervention_id: iv, mix: "t1 vol 30" });
    expect(await no("undo", { action: "undo" })).toMatch(/is open/);
    ok("end_intervention", { intervention_id: iv });
    session.handle({ type: "run", label: "cambiaste el volumen", commands: [{ type: "updateTrack", id: "t2", changes: { volume: 0.1 } }] });
    expect(await go("undo", { action: "undo", steps: 2 })).toMatch(/2 steps: undid «cambiaste el volumen» \(the user's\); undid «Órgano más bajo» \(Claude's\)/);
    expect(session.song.tracks.t1!.volume).toBe(0.8);
    expect(await go("undo", { action: "redo" })).toMatch(/redid «Órgano más bajo»/);
    expect(await go("undo", { action: "go_to", revision: "r0" })).toMatch(/1 step/);
    expect(await go("undo", { action: "undo" })).toMatch(/nothing to undo/);
    expect(session.song.revision).toBeGreaterThan(start);
  });

  it("does not undo while another AI is writing", async () => {
    desk.connect("c2", "otra-ia");
    begin("Bajo", "c2");
    expect(await no("undo", { action: "undo" })).toMatch(/is writing now \(«Bajo»\)/);
  });

  it("accepts and discards proposals", async () => {
    apply = "proposal";
    const propose = (vol: number) => {
      const iv = begin(`Volumen ${vol}`);
      ok("set_mix", { intervention_id: iv, mix: `t1 vol ${vol}` });
      ok("end_intervention", { intervention_id: iv });
    };
    propose(30);
    expect(session.song.tracks.t1!.volume).toBe(0.8);
    expect(await go("resolve_proposal", { action: "accept" })).toMatch(/Accepted: «Volumen 30»/);
    expect(session.song.tracks.t1!.volume).toBe(0.3);
    propose(50);
    expect(await go("resolve_proposal", { action: "discard" })).toMatch(/Discarded/);
    expect(session.document.proposals).toEqual([]);
    expect(session.song.tracks.t1!.volume).toBe(0.3);
    expect(await no("resolve_proposal", { action: "accept" })).toMatch(/no pending proposals/);
  });

  it("plays from a place with a loop, and passes on what the window could not do", async () => {
    expect(await go("playback", { action: "play", from: "9.1", loop: "9-12", metronome: true })).toMatch(/^Playing · cursor 9\.1 · loop 9\.1–13\.1/);
    expect(asked).toEqual([["playback", { action: "play", from: 8 * 3840, metronome: true }]]);
    expect(session.song.context.loop).toEqual({ start: 8 * 3840, end: 12 * 3840 });
    answers.playback = () => ({ ...NOW, playing: false, problem: "It did not start" });
    expect(await go("playback", { action: "play", loop: "off" })).toMatch(/^It did not start\nStopped .*no loop/);
    expect(await no("playback")).toMatch(/Say what to do/);
  });

  it("moves the view: track, selection, cursor, bars, lanes and windows", async () => {
    await go("set_view", { track: "t2", select: "all", cursor: "5.1", show: "5-8", automation_lanes: ["t1", "master"], main: "console", rows: "taller" });
    const { context } = session.song;
    expect(context.activeTrackId).toBe("t2");
    expect(context.selection.length).toBe(notesOf(session.song, "t2").length);
    expect(context.cursor).toBe(4 * 3840);
    expect(asked).toEqual([["view", { show: { start: 4 * 3840, end: 8 * 3840 }, automationLanes: ["t1", "master"], main: "console", rows: "taller" }]]);
    expect(await no("set_view", { open: "instrument t1" })).toMatch(/does not play through a plugin/);
    expect(await no("set_view", { open: "nevera" })).toMatch(/not something to open/);
    await go("set_view", { open: "settings sound" });
    expect(asked.at(-1)).toEqual(["view", { open: { what: "settings", section: "sound" } }]);
    await go("set_view", { open: "song folder" });
    expect(did).toEqual(["reveal"]);
  });

  it("brings audio in as clips, on a new track or on one, in one step of the AI's", async () => {
    const wav = path.join(root, "voz.wav");
    fs.writeFileSync(wav, "x");
    expect(await no("add_files", { paths: ["voz.wav"] })).toMatch(/not a whole path/);
    expect(await no("add_files", { paths: [path.join(root, "nada.wav")] })).toMatch(/There is no file/);
    expect(await no("add_files", { paths: [wav], track: "t1" })).toMatch(/not an audio track/);
    const id = /New audio tracks: (t\d+)/.exec(await go("add_files", { paths: [wav], at: "3.1" }))![1]!;
    expect(session.song.tracks[id]).toMatchObject({ kind: "audio", guide: true });
    expect(Object.values(session.song.parts!).filter((p) => p.trackId === id)).toMatchObject([{ start: 2 * 3840 }]);
    expect(await go("add_files", { paths: [wav], track: id, at: "20.1" })).toMatch(/^Clips p\d+/);
    expect(session.history.at(-1)).toMatchObject({ actor: { by: "ai" }, label: "archivos añadidos: voz.wav" });
  });

  describe("the sample browser", () => {
    const at = (name: string, facts = {}) => describeSample(`D:\\Packs\\${name}.wav`, "D:\\Packs", "", name, facts);
    let list: Sample[];
    let state: SamplesState;
    beforeEach(() => {
      list = [at("Dark_loop_120bpm_Amin", { seconds: 8 }), at("Far_loop_97bpm_F#min", { seconds: 8 }), at("Deep Kick One Shot", { seconds: 0.5 })];
      state = { folders: [{ path: "D:\\Packs", count: 3 }], scanning: false, pending: 0, of: 0, stars: [] };
      appControl!.samples = {
        all: async () => ({ state, samples: list, all: true }),
        know: async (id) => list.find((s) => s.id === id) ?? null,
        addFolder: (d) => void did.push(`+${d}`),
        removeFolder: (d) => void did.push(`-${d}`),
        rescan: () => void did.push("rescan"),
        setStars: (ids) => void (state.stars = ids),
      };
      answers.sample = () => ({ how: { loop: true, withSong: true, toTempo: true, toKey: true, gain: -6 } });
    });

    it("finds by words, kind, key and tempo, and says when there are no folders", async () => {
      expect(await go("find_samples", { kind: "loops", tempo: "118-124" })).toMatch(/^1 of 3 samples.*\nDark_loop_120bpm_Amin · loop · 120 BPM.* · A minor.* · 8 s · D:\\Packs/);
      expect(await go("find_samples", { search: "kick" })).toMatch(/Deep Kick One Shot · one-shot · key unknown/);
      expect(await go("find_samples", { key: "F# minor" })).toMatch(/^1 of 3.*\nFar_loop/);
      expect(await go("find_samples", { key: "F# major" })).toMatch(/^0 of 3/);
      list[0] = { ...list[0]!, tags: ["cinematic", "dark"] };
      expect(await go("find_samples", { tags: ["Cinematic", "dark"] })).toMatch(/^1 of 3.*\nDark_loop.*cinematic, dark/);
      expect(await no("find_samples", { tags: ["polka"] })).toMatch(/No sample has the tag polka\. The most used: cinematic, dark/);
      expect(await no("find_samples", { tempo: "rápido" })).toMatch(/tempo is 'song'/);
      state.folders = [];
      expect(await no("find_samples")).toMatch(/not chosen any sample folder/);
    });

    it("lets the user hear one without touching the song", async () => {
      const r = session.song.revision;
      expect(await go("preview_sample", { sample: "Dark_loop_120bpm_Amin", semitones: 1, loop: true })).toMatch(/The user hears Dark_loop.*use_sample puts it there/);
      expect(asked.at(-1)).toEqual(["sample", { id: list[0]!.id, tuning: { times: null, semitones: 1 }, loop: true }]);
      expect(session.song.revision).toBe(r);
      answers.sample = () => ({ how: { loop: true, withSong: true, toTempo: true, toKey: true, gain: -6 }, problem: "The file is not there" });
      expect(await no("preview_sample", { sample: list[0]!.id })).toMatch(/not there/);
      expect(await no("preview_sample", { sample: "nada" })).toMatch(/find_samples looks/);
    });

    it("puts one in the song as it was heard, in one step", async () => {
      const steps = session.history.length;
      const said = await go("use_sample", { sample: list[0]!.id, at: "5.1", semitones: -2, count_tempo: "half" });
      expect(said).toMatch(/^New audio track t\d+ .*from 5\.1, from 60 BPM/);
      expect(session.history.length).toBe(steps + 1);
      expect(session.history.at(-1)).toMatchObject({ actor: { by: "ai" } });
      const clip = Object.values(session.song.parts!).find((p) => p.audio)!;
      expect(clip).toMatchObject({ start: 4 * 3840, audio: { follow: true, bpm: 60, bpmFrom: "ai", toKey: true, semitones: -2 } });
      expect(await go("use_sample", { sample: list[2]!.id, track: clip.trackId, at: "30.1", to_key: false })).toMatch(/^Clip p\d+ .*its own speed \(one-shot\)/);
      expect(await no("use_sample", { sample: list[2]!.id, track: "t1" })).toMatch(/not an audio track/);
    });

    it("changes the folders and the stars", async () => {
      await go("change_settings", { add_sample_folder: root });
      await go("change_settings", { remove_sample_folder: "d:\\packs", rescan_samples: true });
      expect(did).toEqual([`+${root}`, "-D:\\Packs", "rescan"]);
      await go("change_settings", { star_samples: [list[2]!.id] });
      expect(await go("find_samples", { kind: "favourites" })).toMatch(/^1 of 3.*\n★ Deep Kick/);
      expect(await no("change_settings", { star_samples: ["nada"] })).toMatch(/not samples/);
      expect(await no("change_settings", { remove_sample_folder: "E:\\x" })).toMatch(/not one of the sample folders/);
    });
  });

  it("brings MIDI in as the user's notes, and nothing if a file is not MIDI", async () => {
    const before = Object.keys(session.song.notes).length;
    const bad = path.join(root, "malo.mid");
    fs.writeFileSync(bad, "esto no es MIDI");
    expect(await no("add_files", { paths: [DILATACION, bad] })).toMatch(/malo\.mid is not a MIDI file/);
    expect(Object.keys(session.song.notes).length).toBe(before);
    expect(await go("add_files", { paths: [DILATACION] })).toMatch(/new tracks.*They are the user's notes/);
    const added = Object.values(session.song.notes).slice(before);
    expect(added.length).toBeGreaterThan(0);
    expect(added.every((n) => n.createdBy.by === "user")).toBe(true);
  });

  it("opens and saves songs, and never writes over a file", async () => {
    const folder = path.join(root, "Four Hands");
    await go("song_file", { action: "save_as", path: "Marea" });
    expect(session.path).toBe(path.join(folder, "Marea.fourhands"));
    expect(await no("song_file", { action: "save_as", path: "Marea" })).toMatch(/already exists/);
    expect(await no("song_file", { action: "save_as", path: "../fuera" })).toMatch(/neither a whole path nor a name/);
    expect(await go("song_file", { action: "export_midi", path: "Marea" })).toMatch(/Marea\.mid$/);
    expect(await no("song_file", { action: "open", path: "Otra" })).toMatch(/There is no song/);
    const iv = begin();
    expect(await no("song_file", { action: "new" })).toMatch(/is open/);
    ok("end_intervention", { intervention_id: iv });
    expect(await go("song_file", { action: "new" })).toMatch(/It is another song/);
    expect(session.path).not.toContain("Marea");
  });

  it("references and settings: by name, and what cannot be is said", async () => {
    await go("references", { action: "choose", reference: "orquestal" });
    expect(did).toEqual(["choose r1 by claude-ai"]);
    expect(await no("references", { action: "listen" })).toMatch(/has no reference/);
    expect(await go("change_settings", { protection: "high" })).toBe("Changed: protection high.");
    expect(asked.at(-1)).toEqual(["change", { protection: "high" }]);
    expect(await no("change_settings", {})).toMatch(/Say what to change/);
    expect(await no("change_settings", { protection: "máxima" })).toMatch(/protection is one of/);
    expect(await no("change_settings", { add_plugin_folder: path.join(root, "nada") })).toMatch(/There is no folder/);
    await go("change_settings", { add_plugin_folder: root });
    expect(did.at(-1)).toBe(`folder ${root}`);
  });

  it("edits parts and buses, sends a track to the MIDI port, and removes the user's annotations only when told", () => {
    const iv = begin("Orden");
    const part = Object.values(session.song.parts!)[0]!;
    ok("edit_parts", { intervention_id: iv, action: "rename", parts: [part.id], name: "Entrada" });
    expect(session.song.parts![part.id]!.name).toBe("Entrada");
    expect(ok("edit_parts", { intervention_id: iv, action: "add", track: "t1", start: "90.1", end: "94.1", name: "Coda" })).toMatch(/«Coda».*90\.1–94\.1/);
    ok("add_bus", { intervention_id: iv, name: "Uno" });
    ok("add_bus", { intervention_id: iv, name: "Dos" });
    expect(ok("update_bus", { intervention_id: iv, bus: "Dos", name: "Cuerdas", position: 1 })).toMatch(/^Buses now: 1\. Cuerdas \(b\d+\) · 2\. Uno/);
    ok("update_track", { intervention_id: iv, track: "t1", output: "midi_out" });
    expect(session.song.tracks.t1!.output).toBe("external");
    ok("update_track", { intervention_id: iv, track: "t1", output: "here" });
    expect(session.song.tracks.t1!.output ?? "internal").toBe("internal");
    session.handle({ type: "run", label: "anotaste", commands: [{ type: "addAnnotation", spec: { start: 0, end: 3840, trackIds: [], text: "que respire" } }] });
    const mine = Object.values(session.song.annotations).find((a) => a.text === "que respire")!.id;
    expect(fail("remove_annotations", { intervention_id: iv, ids: [mine] })).toMatch(/is the user's/);
    ok("remove_annotations", { intervention_id: iv, ids: [mine], the_users: true });
    expect(session.song.annotations[mine]).toBeUndefined();
  });

  it("says so in a copy without the app", async () => {
    appControl = undefined;
    expect(await no("playback", { action: "play" })).toMatch(/cannot do that from here/);
  });
});

describe("set_sampler: a sound played with the keys (SA2, docs/architecture.md, 4.8)", () => {
  let iv = "";
  beforeEach(() => void (iv = begin("Un sampler")));
  const set = async (args: Record<string, unknown>) => {
    const r = await desk.callAsync("c1", "set_sampler", { intervention_id: iv, ...args });
    return r.ok ? r.text : `REFUSED ${r.error}`;
  };

  it("makes a track with a file, says its note and its shape, and is one undo step", async () => {
    const said = await set({ sound: "C:\\Sonidos\\Madre.wav", mode: "loop", loop_size: 400, tune: -5 });
    expect(said).toMatch(/^Track t\d+ "Madre", sampler: «Madre\.wav» \(2 s\), loop of 400 ms at 35 %, root E3 \(heard: it can be wrong\), tune −5 st\. r\d+/);
    expect(said).toMatch(/The whole sound: level in 32 equal steps.*hits at 0% \(0 s\), 25%/);
    expect(trackByName("Madre")).toMatchObject({ plugin: { id: "fourhands:sampler" }, sampler: { mode: "loop", controls: { size: 400, tune: -5, root: 52 } } });
    expect(ok("get_song_overview")).toMatch(/Madre · Sampler \(set_sampler\): «Madre\.wav»/);
    expect(ok("get_song_overview")).not.toMatch(/plays through the plugin Sampler/);
    session.handle({ type: "undo" });
    expect(Object.values(session.song.tracks).some((t) => t.name === "Madre")).toBe(false);
  });

  it("changes only what it is given, and minds the keys of the slices", async () => {
    await set({ sound: "/x/Golpes.wav", name: "Batería rota", mode: "slices", slices: 4 });
    expect(await set({ track: "Batería rota", reverse: true, root: "F#3" })).toMatch(/4 slices, one per key from C3 to D#3, backwards/);
    expect(trackByName("Batería rota").sampler).toMatchObject({ rootFrom: "ai", controls: { slices: 4, root: 54 }, reverse: true });
    expect(ok("add_notes", { intervention_id: iv, track: "Batería rota", notes: "C3 1.1 1/8 v100\nE3 1.2 1/8 v100" })).toMatch(/outside the keys of its slices/);
  });

  it("takes what a clip of the song plays", async () => {
    const [audio] = session.run("pista", [{ type: "addTrack", spec: { name: "Voz", kind: "audio" } }]) as [string];
    const [[clip]] = session.run("audio", [{ type: "addClips", trackId: audio, at: 0, files: [{ file: "v.wav", name: "Voz.wav", length: 10 }] }]) as [string[]];
    session.run("recorte", [{ type: "updatePart", id: clip!, changes: { end: 1920 } }]);
    const { seconds } = session.song.parts![clip!]!.audio!;
    const said = await set({ sound: clip });
    expect(said).toMatch(/to \d+(\.\d)? %/);
    expect(orderedTracks(session.song).at(-1)!.sampler!.controls!.end).toBeCloseTo(seconds * 10, 1);
  });

  it("refuses what it cannot do, and changes nothing", async () => {
    const before = session.song.trackOrder.length;
    expect(await set({ mode: "loop" })).toMatch(/Say the 'track'.*or the 'sound'/);
    expect(await set({ sound: "Madre.wav" })).toMatch(/whole path/);
    expect(await set({ sound: "/x/roto.wav" })).toMatch(/could not be read.*Nothing was changed/);
    expect(await set({ track: "t1", mode: "loop" })).toMatch(/does not play through a sampler/);
    expect(await set({ sound: "/x/a.wav", start: 80, end: 20 })).toMatch(/end must come after/);
    expect(session.song.trackOrder.length).toBe(before);
    expect(await set({ sound: "/x/largo.wav" })).toMatch(/lasts 95 s: the sampler keeps its first 60/);
  });

  it("automates its controls without the engine", async () => {
    await set({ sound: "/x/Madre.wav" });
    const auto = (parameter: string, lines: string) => desk.callAsync("c1", "automate", { intervention_id: iv, channel: "Madre", parameter, lines });
    const r = await auto("instrument: Filter", "1-4 200>1.5 kHz");
    expect(r.ok ? r.text : r.error).toMatch(/Filter/);
    const points = trackByName("Madre").automation!["inst:#1"]!.points;
    expect(points.some((p) => Math.abs(p.value - 0.5) < 1e-6)).toBe(true);
    const no = await auto("instrument: Slices", "1-4 2>8");
    expect(no.ok ? "" : no.error).toMatch(/cannot be automated.*Tune, Filter/);
  });
});
