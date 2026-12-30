/**
 * What the user's AI asks of the window (30/12/2026; docs/architecture.md, 6.4): the same methods the
 * buttons, the menus and the keys call, so both do exactly the same. The desk already read and checked
 * the words (main/ai/app-tools.ts); here only what the window knows is checked.
 */
import type { PlaybackAsk, PlaybackNow, SettingsChange, SettingsNow, ViewAsk, WindowAnswer, WindowAskKind, WindowAsks } from "../shared/ai-control.js";
import { OUTPUT_MODES, outputSetting } from "../shared/engine.js";
import type { Lang } from "../shared/i18n.js";
import type { FolderKind, ToolKind } from "../shared/protocol.js";
import { type SoundCategory, pluginKey } from "../shared/sound-catalog.js";
import type { AudioLayer } from "./audio-layer.js";
import type { Bridge } from "./bridge.js";
import type { Replica } from "./replica.js";
import { GRID_VALUES, type GridValue, stepRow } from "./roll/geometry.js";
import type { SettingsSection, SongActions } from "./song-actions.js";
import { LAYOUT_DEFAULTS, type ViewState, type ViewStore } from "./view.js";

export interface WindowParts {
  audio: AudioLayer;
  actions: SongActions;
  replica: Replica;
  view: ViewStore;
  bridge: Bridge;
  lang: Lang;
  /** Shows these ticks in the piano roll, and the notes of the active track there. */
  show(start: number, end: number): void;
}

const fold = (s: string) => s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().trim();

const FREEZE_SAID = {
  engine: "The audio engine is not running",
  plugins: "Their plugins did not finish loading",
  busy: "Something is already being frozen",
  changed: "Their music changed while they were being rendered, so nothing was frozen: try again",
  cancelled: "The user cancelled it",
  failed: "The render failed",
} as const;

async function playback(p: WindowParts, a: PlaybackAsk): Promise<PlaybackNow> {
  const { audio, replica } = p;
  let problem: string | undefined;
  if (a.metronome !== undefined && a.metronome !== audio.player.metronome) audio.toggleMetronome();
  if (a.keyboard !== undefined && a.keyboard !== audio.pianoMode) audio.togglePiano();
  if (a.listen) {
    const proposal = replica.undo.proposals?.some((x) => !x.stale);
    if (proposal) audio.setProposalListen(a.listen);
    else {
      await audio.setCompare(a.listen);
      if (audio.compare !== a.listen) problem = "There is no last change of an AI to hear the song without: it has to be the last step";
    }
  }
  if (a.action === "stop") audio.stop();
  else if (a.action === "record") {
    if (audio.take) problem = "It was already recording";
    else {
      audio.toggleRecord();
      if (!audio.take) problem = "It could not start recording: the active track takes no notes now (frozen, or there is none), or something is being frozen";
    }
  } else if (a.action === "play" || (a.from !== undefined && audio.player.playing)) {
    if (audio.take) problem = "It is recording: stop it first";
    else if (audio.freezing) problem = "A track is being frozen: nothing plays until it ends";
    else {
      if (audio.player.playing) audio.stop();
      audio.player.play(a.from ?? replica.song.context.cursor);
      if (!audio.player.playing) problem = "It did not start: the sounds may still be loading, or an export is under way";
    }
  }
  return {
    playing: audio.player.playing,
    recording: !!audio.take,
    metronome: audio.player.metronome,
    keyboard: audio.pianoMode,
    listen: replica.undo.proposals?.some((x) => !x.stale) ? audio.proposalListen : audio.compare,
    ...(problem ? { problem } : {}),
  };
}

async function changeView(p: WindowParts, a: ViewAsk): Promise<{ problem?: string }> {
  const { audio, actions, view, bridge } = p;
  const next: Partial<ViewState> = {};
  if (a.resetLayout) Object.assign(next, { ...LAYOUT_DEFAULTS, arrZoom: null, panelPeek: false });
  if (a.open?.what === "samples") a = { ...a, side: "sounds" };
  if (a.main) next.bottom = a.main === "console" ? "mix" : "editor";
  if (a.main === "piano_roll" || a.main === "sampler") next.rollTab = a.main === "sampler" ? "sampler" : "notes";
  if (a.console === "wide" || a.console === "narrow") next.mixNarrow = a.console === "narrow";
  else if (a.console) next.mixMax = a.console === "full";
  if (a.side === "closed") Object.assign(next, { panelOpen: false, compactPanel: false, panelPeek: false });
  else if (a.side) Object.assign(next, { panelOpen: true, compactPanel: true, panelPeek: false, panelTab: a.side });
  if (a.tool) next.tool = a.tool;
  if (a.grid === "off" || a.grid === "on") next.gridOn = a.grid === "on";
  else if (a.grid && (GRID_VALUES as readonly string[]).includes(a.grid)) Object.assign(next, { gridOn: true, grid: a.grid as GridValue });
  if (a.lane) next.lane = a.lane;
  if (a.authorship !== undefined) next.authorship = a.authorship;
  if (a.scale !== undefined) next.scale = a.scale;
  if (a.noteNames) next.noteNames = a.noteNames;
  if (a.automationLanes) {
    next.autoOpen = a.automationLanes;
    if (a.automationLanes.some((o) => p.replica.song.buses?.[o])) next.busesOpen = true;
  }
  if (a.arrangement !== undefined) next.arrZoom = a.arrangement && { start: a.arrangement.start, span: Math.max(1, a.arrangement.end - a.arrangement.start) };
  if (a.rows) next.rowHeight = stepRow(view.state.rowHeight, a.rows === "taller" ? 1 : -1);
  view.set(next);
  if (a.parts) actions.selectParts(a.parts);
  if (a.keyboardGuide !== undefined && a.keyboardGuide !== audio.keyGuide) audio.toggleGuide();
  if (a.show) p.show(a.show.start, a.show.end);
  const open = a.open;
  if (!open) return {};
  switch (open.what) {
    case "instrument":
      return (await audio.showPlugin(open.id)) ? {} : { problem: "The plugin's window did not open: it may still be loading, or the engine is not running" };
    case "effect": {
      const { insert } = actions.effectAt(open.id) ?? {};
      if (insert?.kind === "plugin") return (await audio.showInsert(open.id)) ? {} : { problem: "The effect's window did not open: it may still be loading, or its track is frozen" };
      actions.openEffectWindow(open.id);
      return {};
    }
    case "settings":
      actions.openSettings(open.section as SettingsSection);
      return {};
    case "samples":
      actions.setSoundsMode("samples");
      return {};
    case "export":
      actions.openExport(true);
      return {};
    case "freeze":
      actions.openFreeze(true);
      return {};
    case "folder":
      bridge.openFolder(open.folder as FolderKind);
      return {};
    case "tool":
      bridge.openTool(open.tool as ToolKind);
      return {};
    case "nothing":
      actions.closeMenus();
      actions.openSettings(null);
      actions.openExport(false);
      actions.openFreeze(false);
      actions.closeEffectWindow();
      actions.closeMixer();
      actions.closePicker();
      actions.openSoundsHelp(false);
      return {};
  }
}

/** Every sound, plugin and effect by its name, hidden ones too. */
function soundNames(p: WindowParts): Map<string, string> {
  const out = new Map<string, string>();
  for (const x of p.audio.pluginList?.plugins ?? []) out.set(pluginKey(x.id), x.name);
  for (const i of [...p.audio.effectCatalog(p.lang, ""), ...p.audio.soundCatalog(p.lang, "")]) out.set(i.key, i.name);
  return out;
}

async function settings(p: WindowParts): Promise<SettingsNow> {
  const { audio, bridge } = p;
  if (!audio.pluginList && !audio.pluginScan && audio.engineStatus.state !== "missing") await audio.loadPlugins(false);
  const [output, protection, folders, skills, opinions, writes, userName, pluginFolders] = await Promise.all([
    bridge.outputs(), bridge.protection(), bridge.folders(), bridge.skills(), bridge.aiTone(), bridge.aiApply(), bridge.userName(), bridge.pluginFolders(),
  ]);
  const names = soundNames(p);
  const name = (key: string) => names.get(key) ?? key;
  const found = audio.pluginList;
  const instruments = found?.plugins.filter((x) => x.instrument).length ?? 0;
  return {
    output,
    protection,
    midiPort: audio.outName,
    midiPorts: audio.outPorts,
    pluginFolders,
    plugins: found && { instruments, effects: found.plugins.length - instruments, scannedAt: found.scannedAt ?? null, ...(found.error ? { error: found.error } : {}) },
    favorites: audio.soundPrefs.favorites.map(name),
    hidden: audio.soundPrefs.hidden.map(name),
    categories: Object.fromEntries(Object.entries(audio.soundPrefs.categories).map(([k, v]) => [name(k), v])),
    skills,
    opinions,
    writes,
    userName,
    folders,
  };
}

async function change(p: WindowParts, c: SettingsChange): Promise<{ done: string[]; problems: string[] }> {
  const { audio, bridge, actions } = p;
  const done: string[] = [];
  const problems: string[] = [];

  if (c.output) {
    const now = await bridge.outputs();
    const { mode, device, rate, buffer } = c.output;
    if (!now) problems.push("the audio output: the engine is not running");
    else if (mode && !now.modes.includes(mode)) problems.push(`the audio output: this computer has no '${mode}' mode (${now.modes.join(", ")})`);
    else {
      let next = outputSetting({ ...now.setting, ...(mode ? { mode } : {}), ...(rate === undefined ? {} : { rate }), ...(buffer === undefined ? {} : { buffer }) });
      // The devices are those of a mode: with another mode they are read once it is chosen.
      let info = now;
      if (mode && mode !== now.setting.mode && OUTPUT_MODES.includes(mode)) {
        await audio.chooseOutput(next);
        info = audio.outputs ?? now;
      }
      const wanted = device === undefined || /^system$/i.test(device) ? null : info.devices.find((d) => fold(d) === fold(device)) ?? info.devices.filter((d) => fold(d).includes(fold(device)))[0];
      if (wanted === undefined) problems.push(`the audio output: there is no device '${device}' (${info.devices.join(", ")})`);
      else {
        if (device !== undefined) next = { ...next, device: wanted };
        await audio.chooseOutput(next);
        const after = audio.outputs;
        if (after?.problem) problems.push(`the audio output: ${after.problem}`);
        else done.push(`audio output ${after?.deviceText || after?.device || next.mode}`);
      }
      if (next.mode === "shared" && (rate || buffer)) problems.push("the rate and the buffer: in shared mode the system sets them");
    }
  }
  if (c.protection) {
    await audio.chooseProtection(c.protection);
    done.push(`protection ${c.protection}`);
  }
  if (c.midiPort !== undefined) {
    const port = c.midiPort === null ? null : audio.outPorts.find((x) => fold(x) === fold(c.midiPort!));
    if (port === undefined) problems.push(`the MIDI port: there is no '${c.midiPort}' (${audio.outPorts.join(", ") || "none"})`);
    else {
      await audio.chooseOutPort(port);
      done.push(`MIDI port ${port ?? "none"}`);
    }
  }
  if (c.removePluginFolder) {
    const dir = (await bridge.pluginFolders()).user.find((d) => fold(d) === fold(c.removePluginFolder!));
    if (!dir) problems.push(`the plugin folder: '${c.removePluginFolder}' is not one the user added`);
    else {
      await bridge.removePluginFolder(dir);
      done.push(`plugin folder ${dir} removed`);
    }
  }
  if (c.scanPlugins) {
    if (audio.pluginScan) problems.push("looking for plugins: it is already looking");
    else {
      await audio.loadPlugins(true);
      const found = audio.pluginList;
      if (!found || found.error) problems.push(`looking for plugins: ${found?.error ?? "the engine did not answer"}`);
      else done.push(`${found.plugins.length} plugins found, ${found.plugins.filter((x) => x.instrument).length} of them instruments`);
    }
  }
  if (c.favorite || c.unfavorite || c.hide || c.unhide || c.category) {
    if (!audio.pluginList) await audio.loadPlugins(false);
    const names = soundNames(p);
    /** The keys with these names; what is not there, as a problem. */
    const keys = (wanted: readonly string[], ok: (key: string) => boolean = () => true): string[] =>
      wanted.flatMap((w) => {
        const all = [...names].filter(([k, n]) => ok(k) && (k === w || fold(n) === fold(w))).map(([k]) => k);
        if (!all.length) problems.push(`there is no '${w}'`);
        return all.slice(0, 1);
      });
    const isPlugin = (k: string) => k.startsWith("plugin:");
    for (const [ask, field, on, said] of [[c.favorite, "favorites", true, "favourites"], [c.unfavorite, "favorites", false, "no longer favourites"], [c.hide, "hidden", true, "hidden"], [c.unhide, "hidden", false, "shown again"]] as const) {
      if (!ask) continue;
      const some = keys(ask, field === "hidden" ? isPlugin : undefined);
      if (!some.length) continue;
      audio.updateSoundPrefs((x) => ({ ...x, [field]: on ? [...new Set([...x[field], ...some])] : x[field].filter((k) => !some.includes(k)) }));
      done.push(`${said}: ${some.map((k) => names.get(k)).join(", ")}`);
    }
    if (c.category) {
      const { sound, category } = c.category;
      const [key] = keys([sound]);
      if (key) {
        audio.updateSoundPrefs((x) => ({ ...x, categories: { ...x.categories, [key]: category as SoundCategory } }));
        done.push(`${names.get(key)} in ${category}`);
      }
    }
  }
  for (const [ask, on] of [[c.skillsOn, true], [c.skillsOff, false]] as const) {
    if (!ask) continue;
    const all = await bridge.skills();
    for (const name of ask) {
      const skill = all.find((s) => fold(s.name) === fold(name));
      if (!skill) problems.push(`there is no skill '${name}'`);
      else {
        await bridge.setSkillEnabled(skill.name, on);
        done.push(`skill ${skill.name} ${on ? "on" : "off"}`);
      }
    }
  }
  if (c.opinions) done.push(`opinions ${await bridge.setAiTone(c.opinions)}`);
  if (c.writes) done.push(`what you write: ${(await bridge.setAiApply(c.writes)) === "proposal" ? "as proposals" : "direct"}`);
  if (c.userName !== undefined) done.push(`the user's name: ${(await bridge.setUserName(c.userName)) || "none"}`);
  actions.settingsChanged();
  return { done, problems };
}

type Handlers = { [K in WindowAskKind]: (p: WindowParts, ask: WindowAsks[K]["ask"]) => Promise<WindowAsks[K]["answer"]> };
const HANDLERS: Handlers = {
  freeze: async ({ audio }, { ids, effects }) => {
    const r = await audio.renderFrozen(ids, effects);
    if (!r.ok) throw new Error(`${FREEZE_SAID[r.error]}${r.detail ? `: ${r.detail}` : ""}`);
    return { frozen: r.frozen, silent: r.silent };
  },
  cancelFreeze: async ({ audio }) => {
    const was = !!audio.freezing;
    if (was) audio.cancelFreeze();
    return { was };
  },
  playback,
  view: changeView,
  settings,
  sample: async ({ actions, view }, ask) => {
    const { samples } = actions;
    if ("stop" in ask) {
      if (samples.heard) samples.stop();
      return { how: samples.how };
    }
    const { id, tuning, ...how } = ask;
    // On their screen, with its row and its waveform: they can go on from there.
    actions.setSoundsMode("samples");
    view.set({ panelOpen: true, compactPanel: true, panelPeek: false, panelTab: "sounds" });
    samples.open();
    samples.edit(false);
    samples.setHow(how);
    await samples.play(id, tuning);
    // Until it sounds, or says why not.
    for (let i = 0; i < 100 && samples.heard?.id === id && samples.heard.loading; i++) await new Promise((r) => setTimeout(r, 100));
    const sounds = samples.heard?.id === id && !samples.heard.loading;
    return { how: samples.how, ...(sounds ? {} : { problem: samples.problem ?? "It does not sound yet" }) };
  },
  change,
  refresh: async ({ audio, actions }) => {
    await audio.refreshBanks();
    actions.settingsChanged();
    return {};
  },
};

export async function answerAi<K extends WindowAskKind>(p: WindowParts, kind: K, ask: WindowAsks[K]["ask"]): Promise<WindowAnswer<K>> {
  try {
    return { ok: true, value: await HANDLERS[kind](p, ask) };
  } catch (error) {
    return { ok: false, error: (error as Error).message };
  }
}
