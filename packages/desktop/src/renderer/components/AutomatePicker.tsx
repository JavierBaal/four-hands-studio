/**
 * "Automate…" (docs/design.md, "Automating by hand"): the parameters of a channel, or of one of its
 * effects, with a search. Four Hands' own come unfolded; plugins, folded with how many they have,
 * because some publish hundreds. Choosing one opens its lane at the value it has now.
 */
import { lanesOf } from "@fourhands/core";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { type AutomatableGroup, type AutomatableParam, automatableGroups, matchesParam, pluginParams } from "../../shared/automatable.js";
import type { AudioLayer } from "../audio-layer.js";
import { useActions, useApp, useSong } from "../context.js";

/** Rows drawn at most: a synth with thousands of parameters must not stall the window. */
const MAX_ROWS = 300;

export function AutomatePicker({ audio }: { audio: AudioLayer }) {
  const actions = useActions();
  const p = actions.picker;
  return p ? <Picker key={`${p.owner}|${p.only ?? ""}|${p.x}|${p.y}`} audio={audio} {...p} /> : null;
}

function Picker({ audio, owner, only, x, y }: { audio: AudioLayer; owner: string; only?: string; x: number; y: number }) {
  const { t, lang } = useApp();
  const actions = useActions();
  const song = useSong();
  const ref = useRef<HTMLDivElement>(null);
  const [query, setQuery] = useState("");
  // What each plugin publishes: undefined while it is being asked, null if it cannot say.
  const [asked, setAsked] = useState<Record<string, AutomatableParam[] | null | undefined>>({});
  const all = automatableGroups(song, owner, lang, t);
  const groups = (only ? all.filter((g) => g.id === only) : all).map((g) => (g.plugin ? { ...g, params: asked[g.id] ?? [] } : g));
  const [open, setOpen] = useState<ReadonlySet<string>>(() => new Set(groups.filter((g) => !g.plugin || only).map((g) => g.id)));
  const [pos, setPos] = useState({ left: x, top: y });
  const lanes = lanesOf(song, owner);

  useEffect(() => {
    let here = true;
    for (const g of groups) if (g.plugin) void audio.pluginParams(g.plugin).then((list) => here && setAsked((a) => ({ ...a, [g.id]: list && pluginParams(g.plugin!, list) })));
    return () => void (here = false);
  }, []);
  // Its height changes as it searches: it is placed by the most it can take, so it never jumps.
  useLayoutEffect(() => {
    const w = ref.current?.offsetWidth ?? 360;
    setPos({ left: Math.max(8, Math.min(x, innerWidth - w - 8)), top: Math.max(8, Math.min(y, innerHeight - 468)) });
  }, [x, y]);
  useEffect(() => {
    const down = (e: PointerEvent) => !ref.current?.contains(e.target as Node) && actions.closePicker();
    window.addEventListener("pointerdown", down, true);
    return () => window.removeEventListener("pointerdown", down, true);
  }, []);

  const row = (g: AutomatableGroup, p: AutomatableParam, full: boolean) => (
    <button key={(full ? "s" : "") + p.key} className="aprow" onClick={() => actions.startLane(owner, p.key, g.id === "mix" ? undefined : p.name, p.value)}>
      <span className="apname">
        {full && g.id !== "mix" && <span className="apof">{g.name}: </span>}
        {p.name}
      </span>
      <span className="mono apval">{p.text}</span>
      {lanes[p.key] && (
        <span className="cauto" title={t("autoSeeLane")}>
          A
        </span>
      )}
    </button>
  );
  const found = query.trim() ? groups.flatMap((g) => g.params.filter((p) => matchesParam(query, g.name, p)).map((p) => ({ g, p }))) : null;
  const moved = actions.lastMoved?.owner === owner ? groups.flatMap((g) => g.params.filter((p) => p.key === actions.lastMoved!.key).map((p) => ({ g, p })))[0] : undefined;
  const channel = owner === "master" ? t("autoMaster") : (song.tracks[owner]?.name ?? song.buses?.[owner]?.name ?? "");
  const waiting = groups.some((g) => g.plugin && asked[g.id] === undefined);

  return (
    <div
      className="autopick"
      ref={ref}
      role="dialog"
      aria-label={t("autoPickTitle", { name: channel })}
      style={pos}
      onKeyDown={(e) => {
        if (e.key === "Escape") {
          e.stopPropagation();
          actions.closePicker();
        } else if (e.key === "Enter" && (e.target as HTMLElement).tagName === "INPUT") {
          const first = found?.[0];
          if (first) actions.startLane(owner, first.p.key, first.g.id === "mix" ? undefined : first.p.name, first.p.value);
        }
      }}
    >
      <div className="aphead">
        {t("autoPickTitle", { name: channel })}
        {only && groups[0] && <span className="apof"> · {groups[0].name}</span>}
      </div>
      <input type="search" autoFocus value={query} placeholder={t("autoSearch")} aria-label={t("autoSearch")} onChange={(e) => setQuery(e.target.value)} />
      <div className="aplist">
        {found ? (
          <>
            {found.slice(0, MAX_ROWS).map(({ g, p }) => row(g, p, true))}
            {found.length > MAX_ROWS && <p className="apnote">{t("autoMore", { n: found.length - MAX_ROWS })}</p>}
            {!found.length && <p className="apnote">{t(waiting ? "autoAsking" : "autoNoMatch")}</p>}
          </>
        ) : (
          <>
            {moved && (
              <>
                <div className="mhead">{t("autoLastMoved")}</div>
                {row(moved.g, moved.p, true)}
                <div className="msep" />
              </>
            )}
            {groups.map((g) => {
              const on = open.has(g.id);
              const state = g.plugin ? asked[g.id] : g.params;
              return (
                <div key={g.id} className="apgroup">
                  <button className="aphdr" aria-expanded={on} onClick={() => setOpen(new Set(on ? [...open].filter((id) => id !== g.id) : [...open, g.id]))}>
                    <span className={on ? "chev open" : "chev"}>›</span>
                    <span className="apname">{g.name}</span>
                    <span className="mono apval">{state ? g.params.length : ""}</span>
                  </button>
                  {on && state === undefined && <p className="apnote">{t("autoAsking")}</p>}
                  {on && state === null && <p className="apnote">{t("autoNotLoaded")}</p>}
                  {on && state?.length === 0 && <p className="apnote">{t("autoNoParams")}</p>}
                  {on && g.params.slice(0, MAX_ROWS).map((p) => row(g, p, false))}
                  {on && g.params.length > MAX_ROWS && <p className="apnote">{t("autoMore", { n: g.params.length - MAX_ROWS })}</p>}
                </div>
              );
            })}
          </>
        )}
      </div>
    </div>
  );
}
