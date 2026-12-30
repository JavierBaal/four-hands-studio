/**
 * What the user can automate on a channel, for the list that "Automate…" opens (approved by the
 * user on 30/12/2026; docs/design.md, "Automating by hand"): its fader, balance and sends, its effects and
 * the plugin that plays it. A plugin's parameters are only known to the engine, so its group says
 * whom to ask and the list fills it in.
 */
import { type AutomationOwner, type Song, SAMPLER_CONTROLS, insertName, isSampler, isTransitions, laneValueAt, laneValueText, lanesOf, paramDefs, parseLaneKey } from "@fourhands/core";
import { staticValue } from "./automation.js";
import type { Lang, Translate } from "./i18n.js";
import { paramLabel } from "./param-labels.js";
import { SAMPLER_INSTRUMENT, samplerLabel } from "./sampler.js";
import { TRANSITION_CONTROLS, transitionsName } from "./transitions.js";

/** A plugin of the song: an effect, or the instrument of a track. */
export type PluginRef = { insert: string } | { track: string };

/** A parameter as the engine lists it. */
export interface PluginParam {
  index: number;
  name: string;
  text: string;
  label: string;
  /** Normalised, 0–1. */
  value: number;
}

export interface AutomatableParam {
  key: string;
  name: string;
  /** Another name it can be found by (the English one, in Spanish). */
  also?: string;
  /** What it is now, as text. */
  text: string;
  /** Plugins only: its value now (0–1), where its lane starts. */
  value?: number;
}

export interface AutomatableGroup {
  id: string;
  name: string;
  /** Set for a plugin: `params` is empty until the engine says them. */
  plugin?: PluginRef;
  params: AutomatableParam[];
}

export function automatableGroups(song: Song, owner: AutomationOwner, lang: Lang, t: Translate): AutomatableGroup[] {
  const lanes = lanesOf(song, owner);
  const param = (key: string, name: string): AutomatableParam => {
    const base = staticValue(song, owner, key);
    return { key, name, text: laneValueText(song, key, lanes[key] ? laneValueAt(lanes[key]!.points, song.context.cursor, base) : base, lang, owner) };
  };
  const track = song.tracks[owner];
  const channel = track ?? song.buses?.[owner];
  const mix = [param("vol", t("autoVol"))];
  if (owner !== "master") mix.push(param("pan", t("autoPan")));
  for (const s of channel?.sends ?? []) mix.push(param(`send:${s.bus}`, t("autoSend", { bus: song.buses?.[s.bus]?.name ?? s.bus })));
  const out: AutomatableGroup[] = [{ id: "mix", name: t("autoGroupChannel"), params: mix }];
  for (const x of owner === "master" ? (song.masterInserts ?? []) : (channel?.inserts ?? [])) {
    const name = insertName(x, lang);
    if (x.kind === "plugin") out.push({ id: x.id, name, plugin: { insert: x.id }, params: [] });
    else out.push({ id: x.id, name, params: paramDefs(x.kind).map((d) => ({ ...param(`fx:${x.id}:${d.id}`, paramLabel(d, lang)), also: d.name })) });
  }
  if (track && isTransitions(track)) out.push({ id: "inst", name: transitionsName(lang), params: TRANSITION_CONTROLS.map((name, i) => param(`inst:#${i}`, name)) });
  else if (track && isSampler(track)) out.push({ id: "inst", name: SAMPLER_INSTRUMENT.name, params: SAMPLER_CONTROLS.filter((c) => c.moves).map((c) => ({ ...param(`inst:#${c.index}`, samplerLabel(c.id, t)), also: c.name })) });
  else if (track?.output === "plugin" && track.plugin) out.push({ id: "inst", name: track.plugin.name, plugin: { track: owner }, params: [] });
  return out;
}

/**
 * A plugin's parameters as the list shows them. The ones without a name are left out, and so are the
 * thousands ("MIDI CC 0|1") that some plugins publish only to hear MIDI controllers: they move
 * nothing the user knows by that name.
 */
export function pluginParams(ref: PluginRef, params: readonly PluginParam[]): AutomatableParam[] {
  const prefix = "insert" in ref ? `fx:${ref.insert}:#` : "inst:#";
  return params
    .filter((p) => p.name.trim() && !/^MIDI CC \d+\|\d+$/i.test(p.name.trim()))
    .map((p) => ({ key: `${prefix}${p.index}`, name: p.name.trim(), text: p.label && !p.text.toLowerCase().endsWith(p.label.toLowerCase()) ? `${p.text} ${p.label}` : p.text, value: p.value }));
}

const fold = (s: string) => s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();

/** Every word typed, in any order, in the parameter's names or its effect's. */
export function matchesParam(query: string, group: string, param: Pick<AutomatableParam, "name" | "also">): boolean {
  const where = fold(`${group} ${param.name} ${param.also ?? ""}`);
  return fold(query.trim()).split(/\s+/).every((w) => where.includes(w));
}

/** What the engine's strips call a plugin: "x7" (an effect), "#3" (the instrument in the engine's strip 3). */
export interface StripsInfo {
  texts: { hint: string; moved: string; automate: string; lane: string; all: string };
  automated: Array<{ who: string; indexes: number[] }>;
}

/** Which plugin parameters have a lane, by plugin. */
export function automatedPlugins(song: Song, stripOf: (track: string) => number): StripsInfo["automated"] {
  const out = new Map<string, number[]>();
  for (const owner of [...song.trackOrder, ...(song.busOrder ?? []), "master"])
    for (const key of Object.keys(lanesOf(song, owner))) {
      const k = parseLaneKey(key);
      if (k?.kind !== "plugin" && k?.kind !== "instrument") continue;
      const who = k.kind === "plugin" ? k.insert : `#${stripOf(owner)}`;
      out.set(who, [...(out.get(who) ?? []), k.index]);
    }
  return [...out].map(([who, indexes]) => ({ who, indexes }));
}
