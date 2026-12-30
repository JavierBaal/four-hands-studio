/**
 * Sonidos › Samples (docs/design.md, "Samples"; sketch approved by Fran on 30/12/2026): the files of
 * the folders the user chose, and under them the one being heard, at the song's tempo and in its key,
 * with the song or alone. Dragged to the arrangement, or with a double click, it goes in as heard.
 */
import { useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import type { KeySignature } from "@fourhands/core";
import { formatBpm, signed } from "../../shared/clip-fit.js";
import { type Sample, type SampleFilter, TEMPO_RANGES, type Times, fitting, loopBeats } from "../../shared/samples.js";
import type { AudioLayer } from "../audio-layer.js";
import { useActions, useApp, useSong } from "../context.js";
import type { MenuItem } from "../editor.js";
import { keyName } from "../music.js";
import { placeInSong } from "../samples-store.js";
import { SearchIcon, StarIcon } from "./Icons.js";

export const SAMPLE_DRAG = "application/x-fourhands-sample";
const ROW = 48;

const PlayIcon = () => (
  <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden="true">
    <path d="M3 1.8v8.4l7-4.2z" fill="currentColor" />
  </svg>
);
const StopIcon = () => (
  <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden="true">
    <rect x="2" y="2" width="8" height="8" rx="1" fill="currentColor" />
  </svg>
);

const levels = new Map<string, number[]>();
function levelsOf(shape: string): number[] {
  let out = levels.get(shape);
  if (!out) {
    out = [...atob(shape)].map((c) => c.charCodeAt(0) / 255);
    if (levels.size > 2000) levels.clear();
    levels.set(shape, out);
  }
  return out;
}

/** The waveform as bars; with `at`, what was already heard is lit. */
function Shape({ shape, bars, height, at }: { shape: string | undefined; bars: number; height: number; at?: number | undefined }) {
  const all = shape ? levelsOf(shape) : null;
  const width = bars * 3 - 1;
  const step = (all?.length ?? bars) / bars;
  return (
    <svg className={at === undefined ? "smpwave" : "smpwave big"} viewBox={`0 0 ${width} ${height}`} preserveAspectRatio="none" aria-hidden="true">
      {Array.from({ length: bars }, (_, i) => {
        const level = all ? Math.max(...all.slice(Math.floor(i * step), Math.max(Math.floor(i * step) + 1, Math.floor((i + 1) * step)))) : 0;
        const h = Math.max(1.5, level * height);
        return <rect key={i} x={i * 3} y={(height - h) / 2} width="2" height={h} rx="1" className={at !== undefined && i / bars < at ? "past" : undefined} />;
      })}
    </svg>
  );
}

/** "Fa♯ m", "Mi": as short as a row allows. */
export function shortKey(key: KeySignature, lang: "es" | "en"): string {
  const name = keyName(key, lang).replace(/ (mayor|major)$/, "").replace(/ (menor|minor)$/, " m");
  return name.replace("#", "♯").replace(/^(\p{L}+)b/u, "$1♭");
}

export function SamplesBrowser({ audio }: { audio: AudioLayer }) {
  const { t, lang } = useApp();
  const actions = useActions();
  const store = actions.samples;
  const song = useSong();
  useSyncExternalStore(store.subscribe, store.getVersion);
  useSyncExternalStore(audio.subscribe, audio.getVersion);
  useEffect(() => store.open(), []);
  // Another tab or another kind of sound: silence.
  useEffect(() => () => void (store.heard && store.stop()), []);
  const place = placeInSong(song);
  // The song's key or bar changed: it is heard in the new one.
  useEffect(() => store.again(), [place.key.fifths, place.barBeats]);
  if (store.known && (store.editing || (!store.state.folders.length && !store.state.scanning))) return <Folders />;
  return <List lang={lang} t={t} engine={audio.engineStatus.state} />;
}

type T = ReturnType<typeof useApp>["t"];

function List({ lang, t, engine }: { lang: "es" | "en"; t: T; engine: string }) {
  const actions = useActions();
  const store = actions.samples;
  const song = useSong();
  const { bridge } = useApp();
  const list = store.list();
  const f = store.filter;
  const stars = useMemo(() => new Set(store.state.stars), [store.state.stars]);
  const box = useRef<HTMLDivElement>(null);
  const [scroll, setScroll] = useState(0);
  const [height, setHeight] = useState(400);
  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    const watch = new ResizeObserver(() => setHeight(el.clientHeight));
    watch.observe(el);
    return () => watch.disconnect();
  }, []);
  const first = Math.max(0, Math.floor(scroll / ROW) - 3);
  const shown = list.slice(first, first + Math.ceil(height / ROW) + 6);
  // What is on the screen is listened to and drawn first.
  const [tagging, setTagging] = useState(false);
  const missing = shown.filter((s) => !s.shape).map((s) => s.id).join("\n");
  useEffect(() => {
    if (!missing) return;
    const id = setTimeout(() => bridge.lookSamples(missing.split("\n")), 120);
    return () => clearTimeout(id);
  }, [missing]);
  useEffect(() => {
    if (box.current) box.current.scrollTop = 0;
  }, [f]);

  const menu = (e: React.MouseEvent, items: MenuItem[]) => {
    const r = e.currentTarget.getBoundingClientRect();
    actions.menu(r.left, r.bottom + 4, items);
  };
  const pick = (label: string, change: Partial<SampleFilter>, active: boolean): MenuItem => ({ label, active, run: () => (actions.closeMenus(), store.setFilter(change)) });
  const tonics = Array.from({ length: 12 }, (_, i) => i);
  const tonicName = (i: number) => shortKey({ fifths: [0, -5, 2, -3, 4, -1, 6, 1, -4, 3, -2, 5][i]!, mode: "major" }, lang);
  const range = ([a, b]: readonly [number, number]) => (a === 0 ? t("smpUnder", { n: b }) : b === 999 ? t("smpOver", { n: a }) : `${a}–${b} BPM`);
  const folderName = (p: string) => p.split(/[\\/]/).filter(Boolean).pop() ?? p;
  const sorts = { fit: t("smpSortFit"), name: t("smpSortName"), tempo: t("smpSortTempo") } as const;

  const step = (by: number) => {
    if (!list.length) return;
    const at = list.findIndex((s) => s.id === store.chosen);
    const next = Math.max(0, Math.min(list.length - 1, at < 0 ? 0 : at + by));
    void store.play(list[next]!.id);
    const el = box.current;
    if (el && next * ROW < el.scrollTop) el.scrollTop = next * ROW;
    else if (el && (next + 1) * ROW > el.scrollTop + el.clientHeight) el.scrollTop = (next + 1) * ROW - el.clientHeight;
  };
  const rowMenu = (s: Sample, e: React.MouseEvent) => {
    e.preventDefault();
    store.choose(s.id);
    const close = (fn: () => void) => () => (actions.closeMenus(), fn());
    actions.menu(e.clientX, e.clientY, [
      { label: s.name, header: true },
      { label: t("smpAddHere"), run: close(() => void actions.addSample(s.id, actions.cursorPlace())) },
      { label: t("splPlayIn"), run: close(() => void actions.playInSampler(s.id)) },
      { label: stars.has(s.id) ? t("sndUnfavorite") : t("sndFavorite"), run: close(() => store.star(s.id, !stars.has(s.id))) },
      { label: t("smpReveal"), run: close(() => bridge.revealSample(s.id)) },
    ]);
  };
  const chosen = store.chosen ? store.samples.get(store.chosen) : undefined;
  const { state } = store;
  return (
    <div className="smp">
      <label className="sndsearch">
        <SearchIcon />
        <input type="search" value={f.query} placeholder={t("smpSearch")} aria-label={t("smpSearch")} onChange={(e) => store.setFilter({ query: e.target.value })} onKeyDown={(e) => {
          if (e.key === "Escape" && f.query) e.stopPropagation(), store.setFilter({ query: "" });
          if (e.key === "ArrowDown") e.preventDefault(), box.current?.focus(), step(store.chosen ? 1 : 0);
        }} />
      </label>
      <div className="sndfilters">
        {(["all", "loops", "hits", "stars"] as const).map((k) => (
          <button key={k} className={f.kind === k ? "sndchip on" : "sndchip"} aria-pressed={f.kind === k} onClick={() => store.setFilter({ kind: k })}>
            {t(({ all: "sndAll", loops: "smpLoops", hits: "smpHits", stars: "sndFavorites" } as const)[k])}
          </button>
        ))}
        <button className={f.key !== null ? "sndchip on" : "sndchip"} aria-haspopup="menu" onClick={(e) => menu(e, [pick(t("smpAny"), { key: null }, f.key === null), pick(t("smpKeySong"), { key: "song" }, f.key === "song"), { separator: true }, ...tonics.map((i) => pick(tonicName(i), { key: i }, f.key === i))])}>
          {f.key === null ? t("smpKey") : f.key === "song" ? t("smpKeySong") : tonicName(f.key)} ▾
        </button>
        <button className={f.tempo !== null ? "sndchip on" : "sndchip"} aria-haspopup="menu" onClick={(e) => menu(e, [pick(t("smpAny"), { tempo: null }, f.tempo === null), pick(t("smpTempoSong"), { tempo: "song" }, f.tempo === "song"), { separator: true }, ...TEMPO_RANGES.map((r) => pick(range(r), { tempo: r }, f.tempo === r))])}>
          {f.tempo === null ? t("smpTempo") : f.tempo === "song" ? t("smpTempoSong") : range(f.tempo)} ▾
        </button>
        {state.folders.length > 1 && (
          <button className={f.folder !== null ? "sndchip on" : "sndchip"} aria-haspopup="menu" onClick={(e) => menu(e, [pick(t("smpAny"), { folder: null }, f.folder === null), { separator: true }, ...state.folders.map((x) => pick(folderName(x.path), { folder: x.path }, f.folder === x.path))])}>
            {f.folder === null ? t("smpFolder") : folderName(f.folder)} ▾
          </button>
        )}
        {(store.tagged || f.tags.length > 0) && (
          <button className={f.tags.length ? "sndchip on smptagbtn" : "sndchip smptagbtn"} aria-haspopup="dialog" aria-expanded={tagging} onClick={() => setTagging(!tagging)}>
            {t("smpTags")}
            {f.tags.length > 0 && ` · ${f.tags.length}`} ▾
          </button>
        )}
      </div>
      {/* Not while choosing: the list would move under the mouse. */}
      {f.tags.length > 0 && !tagging && (
        <div className="sndfilters">
          {f.tags.map((tag) => (
            <button key={tag} className="sndchip on" title={t("smpTagOff", { tag })} aria-label={t("smpTagOff", { tag })} onClick={() => store.setTag(tag, false)}>
              {tag} <span aria-hidden="true">×</span>
            </button>
          ))}
          <button className="linkbtn smptagsoff" onClick={() => store.setFilter({ tags: [] })}>
            {t("smpTagsOff")}
          </button>
        </div>
      )}
      <div className="sndby">
        <span className="hint">
          {t("smpCount", { n: list.length.toLocaleString(lang === "es" ? "es-ES" : "en-GB") })} ·{" "}
          <button className="linkbtn" onClick={() => store.edit(true)}>
            {state.folders.length === 1 ? t("smpFolderOne") : t("smpFolderCount", { n: state.folders.length })}
          </button>
        </span>
        <button className="smpsort" aria-haspopup="menu" onClick={(e) => menu(e, (["fit", "name", "tempo"] as const).map((s) => pick(sorts[s], { sort: s }, f.sort === s)))}>
          {sorts[f.sort]} ▾
        </button>
        {tagging && <Tags close={() => setTagging(false)} />}
      </div>
      <div
        className="smplist"
        ref={box}
        tabIndex={0}
        role="listbox"
        aria-label={t("sndSamples")}
        aria-activedescendant={store.chosen ? `smp-${list.findIndex((s) => s.id === store.chosen)}` : undefined}
        onScroll={(e) => setScroll(e.currentTarget.scrollTop)}
        onKeyDown={(e) => {
          if (e.key === "ArrowDown" || e.key === "ArrowUp") {
            // The list's: not the piano roll's transposition.
            e.preventDefault();
            e.stopPropagation();
            e.nativeEvent.stopImmediatePropagation();
            step(e.key === "ArrowDown" ? 1 : -1);
          } else if (e.key === "Enter" && store.chosen) {
            e.preventDefault();
            void actions.addSample(store.chosen, null);
          } else if (e.key === "Escape" && store.heard) {
            e.stopPropagation();
            store.stop();
          }
        }}
      >
        <div style={{ height: list.length * ROW, position: "relative" }}>
          {shown.map((s, i) => {
            const on = s.id === store.chosen;
            const heard = store.heard?.id === s.id;
            return (
              <div
                key={s.id}
                id={`smp-${first + i}`}
                role="option"
                aria-selected={on}
                className={on ? "smprow on" : "smprow"}
                style={{ top: (first + i) * ROW }}
                title={s.id}
                draggable
                onDragStart={(e) => {
                  store.choose(s.id);
                  e.dataTransfer.setData(SAMPLE_DRAG, s.id);
                  e.dataTransfer.effectAllowed = "copy";
                }}
                onClick={() => (heard ? store.stop() : void store.play(s.id))}
                onDoubleClick={() => void actions.addSample(s.id, null)}
                onContextMenu={(e) => rowMenu(s, e)}
              >
                <span className="smpplay">{heard ? <StopIcon /> : <PlayIcon />}</span>
                <span className="smptext">
                  <span className="smpnm">{s.name}</span>
                  <span className="smpmeta">
                    <Shape shape={s.shape} bars={32} height={14} />
                    {s.bpm !== undefined ? <Said text={`${formatBpm(s.bpm, lang)} BPM`} heard={s.bpmFrom === "heard"} t={t} /> : !s.loop ? <span>{t("smpHit")}</span> : null}
                    {s.key && <Said text={shortKey(s.key, lang)} heard={s.keyFrom === "heard"} t={t} />}
                  </span>
                </span>
                <button
                  className={stars.has(s.id) ? "st on" : "st"}
                  aria-pressed={stars.has(s.id)}
                  aria-label={stars.has(s.id) ? t("sndUnfavorite") : t("sndFavorite")}
                  title={stars.has(s.id) ? t("sndUnfavorite") : t("sndFavorite")}
                  onClick={(e) => (e.stopPropagation(), store.star(s.id, !stars.has(s.id)))}
                  onDoubleClick={(e) => e.stopPropagation()}
                >
                  <StarIcon on={stars.has(s.id)} />
                </button>
              </div>
            );
          })}
        </div>
        {!list.length && <p className="hint smpnone">{!store.known || state.scanning ? t("smpScanning") : store.samples.size ? t("sndNothing") : t("smpEmpty")}</p>}
      </div>
      {chosen && engine !== "missing" && <Ear sample={chosen} song={song} />}
      {engine === "missing" && <p className="sndnote">{t("sndNoEngine")}</p>}
      {store.problem && <p className="sndnote" role="status">{t("smpProblem", { error: store.problem })}</p>}
    </div>
  );
}

/** The tags to filter by, over the list: they come from the library's own app. */
function Tags({ close }: { close: () => void }) {
  const { t, lang } = useApp();
  const store = useActions().samples;
  const [query, setQuery] = useState("");
  const box = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => {
    input.current?.focus();
    const outside = (e: PointerEvent) => {
      const at = e.target as Element;
      // Its own button closes it by itself.
      if (!box.current?.contains(at) && !at.closest(".smptagbtn")) close();
    };
    window.addEventListener("pointerdown", outside, true);
    return () => window.removeEventListener("pointerdown", outside, true);
  }, []);
  const all = store.tagChoices();
  const q = query.trim().toLowerCase();
  const some = q ? all.filter((x) => x.tag.toLowerCase().includes(q)) : all;
  return (
    <div className="smptags" ref={box} role="dialog" aria-label={t("smpTags")} onKeyDown={(e) => e.key === "Escape" && (e.stopPropagation(), close())}>
      <label className="sndsearch">
        <SearchIcon />
        <input ref={input} type="search" value={query} placeholder={t("smpTagSearch", { n: all.length })} aria-label={t("smpTagSearch", { n: all.length })} onChange={(e) => setQuery(e.target.value)} />
      </label>
      <div className="smptaglist">
        {some.map((x) => (
          <button key={x.tag} role="checkbox" aria-checked={x.on} className={x.on ? "smptag on" : "smptag"} onClick={() => store.setTag(x.tag, !x.on)}>
            <i aria-hidden="true">{x.on ? "✓" : ""}</i>
            <span>{x.tag}</span>
            <span className="n">{x.count.toLocaleString(lang === "es" ? "es-ES" : "en-GB")}</span>
          </button>
        ))}
        {!some.length && <p className="hint">{t("sndNothing")}</p>}
      </div>
      <span className="hint">{t("smpTagsAll")}</span>
    </div>
  );
}

/** What Four Hands heard and the name does not say goes with a "~": it can be wrong. */
function Said({ text, heard, t }: { text: string; heard: boolean; t: T }) {
  return heard ? (
    <span className="guess" title={t("smpHeardBy")}>
      ~ {text}
    </span>
  ) : (
    <span>{text}</span>
  );
}

/** The sample being heard: its waveform, and how it fits. */
function Ear({ sample: s, song }: { sample: Sample; song: Parameters<typeof placeInSong>[0] }) {
  const { t, lang } = useApp();
  const store = useActions().samples;
  const place = placeInSong(song);
  const { how, tuning } = store;
  const heard = store.heard?.id === s.id;
  const fit = fitting(s, how, tuning, place);
  const bars = s.loop && s.bpm !== undefined && s.seconds ? loopBeats(s.seconds, s.bpm * fit.times, place.barBeats) / place.barBeats : null;
  const length = bars !== null && Number.isInteger(bars) ? t(bars === 1 ? "smpBar" : "smpBars", { n: bars }) : s.seconds ? `${formatBpm(Math.round(s.seconds * 10) / 10, lang)} s` : "";
  const toggle = (on: boolean, label: string, change: () => void, disabled = false) => (
    <button role="switch" aria-checked={on && !disabled} disabled={disabled} className={on && !disabled ? "smpsw on" : "smpsw"} onClick={change}>
      <i />
      {label}
    </button>
  );
  return (
    <div className="smpear">
      <div className="smphead">
        <b title={s.name}>{s.name}</b>
        <span className="hint">{length}</span>
      </div>
      <Shape shape={s.shape} bars={96} height={44} at={heard ? store.heard!.at : 0} />
      {!!s.tags?.length && (
        <div className="smpeartags">
          {s.tags.map((tag) => (
            <button key={tag} aria-pressed={store.filter.tags.includes(tag)} title={t("smpTagOnly", { tag })} onClick={() => store.setTag(tag, !store.filter.tags.includes(tag))}>
              {tag}
            </button>
          ))}
        </div>
      )}
      <div className="smpgo">
        <button className={heard ? "ibtn on" : "ibtn"} aria-label={heard ? t("stop") : t("smpListen")} title={heard ? t("stop") : t("smpListen")} onClick={() => (heard ? store.stop() : void store.play(s.id, tuning))}>
          {heard ? <StopIcon /> : <PlayIcon />}
        </button>
        <button className={how.loop ? "tgl on" : "tgl"} aria-pressed={how.loop} onClick={() => store.setHow({ loop: !how.loop })}>
          {t("smpLoop")}
        </button>
        <button className={how.withSong ? "tgl on" : "tgl"} aria-pressed={how.withSong} title={t("smpWithSongTitle")} onClick={() => store.setHow({ withSong: !how.withSong })}>
          {t("smpWithSong")}
        </button>
      </div>
      {s.loop && (
        <div className="smpch">
          {toggle(how.toTempo, t("smpToTempo"), () => store.setHow({ toTempo: !how.toTempo }), s.bpm === undefined)}
          {s.bpm === undefined ? (
            <span className="smpv">{t("smpNoTempo")}</span>
          ) : (
            <span className="smpr">
              <span className="smpstep" role="radiogroup" aria-label={t("smpTimes")} title={t("smpTimes")}>
                {([0.5, 1, 2] as Times[]).map((x) => (
                  <button key={x} role="radio" aria-checked={fit.times === x} className={fit.times === x ? "on" : ""} disabled={!how.toTempo} onClick={() => store.setTuning({ times: x })}>
                    {x === 0.5 ? "½×" : `${x}×`}
                  </button>
                ))}
              </span>
              <span className="smpv">
                {formatBpm(s.bpm * fit.times, lang)} → <b>{formatBpm(place.bpm, lang)}</b>
              </span>
            </span>
          )}
        </div>
      )}
      <div className="smpch">
        {toggle(how.toKey, t("smpToKey"), () => store.setHow({ toKey: !how.toKey }), !s.key)}
        <span className="smpv">
          {s.key ? (
            <>
              {shortKey(s.key, lang)} → <b>{shortKey(place.key, lang)}</b>
              {how.toKey ? ` · ${signed(fit.shift)}` : ""}
            </>
          ) : (
            t("smpNoKey")
          )}
        </span>
      </div>
      <div className="smpch">
        <span>{t("smpSemitones")}</span>
        <span className="smpstep">
          <button aria-label={t("smpDown")} disabled={tuning.semitones <= -12} onClick={() => store.setTuning({ semitones: tuning.semitones - 1 })}>−</button>
          <span className="on mono">{signed(tuning.semitones)}</span>
          <button aria-label={t("smpUp")} disabled={tuning.semitones >= 12} onClick={() => store.setTuning({ semitones: tuning.semitones + 1 })}>+</button>
        </span>
      </div>
      <div className="smpch">
        <span>{t("smpVolume")}</span>
        <span className="smpstep">
          <button aria-label={t("smpQuieter")} title={t("smpQuieter")} disabled={how.gain <= -36} onClick={() => store.setHow({ gain: Math.max(-36, how.gain - 3) })}>−</button>
          <span className="on mono">{signed(how.gain)} dB</span>
          <button aria-label={t("smpLouder")} title={t("smpLouder")} disabled={how.gain >= 6} onClick={() => store.setHow({ gain: Math.min(6, how.gain + 3) })}>+</button>
        </span>
      </div>
    </div>
  );
}

/** The list of folders, and the empty browser of the first time. */
function Folders() {
  const { t, bridge, lang } = useApp();
  const store = useActions().samples;
  const { state } = store;
  const num = (n: number) => n.toLocaleString(lang === "es" ? "es-ES" : "en-GB");
  return (
    <div className="smp folders">
      <div className="sndby">
        <b>{t("smpFolders")}</b>
        {state.folders.length > 0 && (
          <button className="linkbtn" onClick={() => store.edit(false)}>
            {t("smpBack")}
          </button>
        )}
      </div>
      <p className="hint">{t("smpFoldersHint")}</p>
      {state.folders.map((f) => (
        <div key={f.path} className="smpfold">
          <div className="smpch">
            <b>{f.path.split(/[\\/]/).filter(Boolean).pop() ?? f.path}</b>
            <button className="linkbtn" onClick={() => void bridge.removeSampleFolder(f.path)}>
              {t("setRemove")}
            </button>
          </div>
          <div className="setpath mono">{f.path}</div>
          <div className="hint">{f.missing ? t("smpMissing") : t("smpCount", { n: num(f.count) })}</div>
        </div>
      ))}
      {state.scanning ? (
        <p className="hint" role="status">{t("smpScanning")}</p>
      ) : (
        state.pending > 0 && (
          <div role="status">
            <div className="setprog">
              <i style={{ width: `${Math.round(100 * (1 - state.pending / Math.max(1, state.of)))}%` }} />
            </div>
            <p className="hint">{t("smpHearing", { done: num(state.of - state.pending), all: num(state.of) })}</p>
          </div>
        )
      )}
      <div className="qbtns left">
        <button className={state.folders.length ? "btn" : "btn pri"} onClick={() => void bridge.addSampleFolder()}>
          {t("smpAddFolder")}
        </button>
        {state.folders.length > 0 && (
          <button className="btn" disabled={state.scanning} onClick={() => void bridge.rescanSamples()}>
            {t("smpRescan")}
          </button>
        )}
      </div>
    </div>
  );
}
