/**
 * Exportar audio (F2.4, approved sketch bocetos/propuestas/exportar_audio.png, 24/11/2026): what to
 * export and how, then the progress, then the files with their loudness and true peak. File ›
 * Exportar audio… or Ctrl+E open it; Esc, the cross or a click outside close it (not while
 * exporting: the export goes on, and closing the window does not stop it).
 */
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { barAt, insertName, secondsBetween, type Song } from "@fourhands/core";
import { type ExportDefaults, type ExportProgress, type ExportRangeKind, type ExportResult, type ExportedStems, type WavQuality, WAV_QUALITIES, exportBaseName } from "../../shared/export.js";
import { type StemChoice, type StemKey, type SumCheck, checkSum, groupsChoice, stemChoices, stemsFolderName, tracksChoice } from "../../shared/stems.js";
import { trackColor } from "../theme.js";
import type { Translate } from "../../shared/i18n.js";
import { exportRange } from "../../audio/export-plan.js";
import type { AudioLayer } from "../audio-layer.js";
import { useActions, useApp, useSong } from "../context.js";
import { CloseIcon } from "./Icons.js";

type Stage = { kind: "choose"; problem?: string } | { kind: "running"; progress: ExportProgress | null; mp3: boolean; title: string } | { kind: "done"; result: ExportResult } | { kind: "failed"; cancelled: boolean; error?: string };

/** 72 s → "1:12". */
export function clock(seconds: number): string {
  const s = Math.max(0, Math.round(seconds));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

/** 21 700 000 → "21 MB"; under 10 MB with one decimal. */
export function megabytes(bytes: number, lang: string): string {
  const mb = bytes / 1_000_000;
  return `${mb < 10 ? mb.toLocaleString(lang, { maximumFractionDigits: 1 }) : Math.round(mb).toLocaleString(lang)} MB`;
}

const qualityLabel = (t: Translate, q: WavQuality, lang: string) => t("expQuality", { khz: (q.rate / 1000).toLocaleString(lang), bits: q.bits });

/** "Documentos › Four Hands › Exportaciones": the last three folders of a path. */
function folderLabel(folder: string): string {
  return folder.split(/[\\/]+/).filter(Boolean).slice(-3).join(" › ");
}

const Check = () => (
  <svg viewBox="0 0 12 12" aria-hidden="true">
    <path d="M2.5 6.2l2.3 2.3 4.7-5" />
  </svg>
);

export function ExportDialog({ audio }: { audio: AudioLayer }) {
  const { t, bridge, lang } = useApp();
  const actions = useActions();
  const song = useSong();
  useSyncExternalStore(audio.subscribe, audio.getVersion);
  const open = actions.exportOpen;
  const [defaults, setDefaults] = useState<ExportDefaults | null>(null);
  const [range, setRange] = useState<ExportRangeKind>("song");
  const [wav, setWav] = useState<WavQuality>(WAV_QUALITIES[0]!);
  const [wavOn, setWavOn] = useState(true);
  const [mp3, setMp3] = useState(true);
  const [title, setTitle] = useState("");
  const [artist, setArtist] = useState("");
  const [folder, setFolder] = useState("");
  const [stage, setStage] = useState<Stage>({ kind: "choose" });
  // Stems (F2.4, second part): remembered while the app is open; each opening ticks the groups again.
  const [stemsOn, setStemsOn] = useState(false);
  const [picked, setPicked] = useState<ReadonlySet<StemKey>>(new Set());
  const [withMix, setWithMix] = useState(true);
  const running = stage.kind === "running";
  const first = useRef<HTMLButtonElement>(null);
  /** Export waiting for the clips to be adjusted: closing the dialog gives it up. */
  const waiting = useRef<number | undefined>(undefined);
  useEffect(() => {
    if (!open) window.clearTimeout(waiting.current);
  }, [open]);

  // Opening: as it was left, with the song's title.
  useEffect(() => {
    if (!open || running) return;
    setStage({ kind: "choose" });
    setTitle(song.title || t("untitled"));
    setPicked(new Set(groupsChoice(song)));
    if (!song.context.loop) setRange("song");
    void bridge.exportDefaults().then((d) => {
      setDefaults(d);
      setWavOn(d.wav !== null);
      if (d.wav) setWav(d.wav);
      setMp3(d.mp3);
      setArtist(d.artist);
      setFolder(d.folder);
    });
  }, [open]);
  useEffect(() => bridge.onExportProgress((p) => setStage((s) => (s.kind === "running" ? { ...s, progress: p } : s))), []);
  // The AI's export_audio (F2.4, E3): the main process asks for what the engine plays.
  useEffect(
    () =>
      bridge.onExportPlanRequest(({ id, range, stems, measure }) => {
        // F2.4, second part: the AI measures without playing; the same plan, never while playing.
        const made = measure ? audio.measurePlan(measure.from !== undefined && measure.to !== undefined ? { from: measure.from, to: measure.to } : undefined) : audio.exportPlan(range, stems ? { keys: stems, builtInName: t("expStemsBuiltInName") } : undefined);
        const error = "plan" in made ? undefined : made.error === "plugins" ? `plugins still loading: ${(made.tracks ?? []).join(", ")}` : made.error === "clips" ? `clips still loading: ${(made.tracks ?? []).join(", ")}` : made.error === "clipsFailed" ? `these clips could not be adjusted to the song's tempo: ${(made.tracks ?? []).join(", ")}` : made.error;
        if (!("plan" in made)) return bridge.exportPlanReply({ id, plan: null, error });
        bridge.exportPlanReply("measureFrom" in made ? { id, plan: made.plan, measureFrom: made.measureFrom as number } : { id, plan: made.plan });
      }),
    [],
  );
  useEffect(() => {
    if (open) first.current?.focus();
  }, [open, stage.kind]);
  useEffect(() => {
    if (!open) return;
    const key = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.stopPropagation();
      actions.openExport(false);
    };
    window.addEventListener("keydown", key, true);
    return () => window.removeEventListener("keydown", key, true);
  }, [open]);
  if (!open) return null;

  const close = () => actions.openExport(false);
  const lengthOf = (kind: ExportRangeKind) => {
    const r = exportRange(song, kind);
    return r ? { bars: t("expBars", { from: barAt(song.meter, r.from), to: barAt(song.meter, Math.max(r.from, r.to - 1)) }), seconds: secondsBetween(song, r.from, r.to) } : null;
  };
  const whole = lengthOf("song");
  const loop = lengthOf("loop");
  const engine = audio.engineStatus.state;
  const base = exportBaseName(title);
  const mixOn = !stemsOn || withMix;
  const names = mixOn ? [...(wavOn ? [`${base}.wav`] : []), ...(mp3 ? [`${base}.mp3`] : [])] : [];
  const stemSum = stemsOn ? checkSum(song, picked) : null;

  const start = async () => {
    window.clearTimeout(waiting.current);
    if ((!stemsOn || withMix) && !wavOn && !mp3) return setStage({ kind: "choose", problem: t("expNeedFormat") });
    if (stemsOn && picked.size === 0) return setStage({ kind: "choose", problem: t("expStemsEmpty") });
    const made = audio.exportPlan(range, stemsOn ? { keys: [...picked], builtInName: t("expStemsBuiltInName") } : undefined);
    if ("error" in made) {
      // A4a: the clips are being taken to the song's tempo: it goes on by itself when they are ready.
      if (made.error === "clips") {
        setStage({ kind: "choose", problem: t("expWaitClips", { clips: (made.tracks ?? []).join(", ") }) });
        waiting.current = window.setTimeout(() => void start(), 300);
        return;
      }
      const problem = made.error === "clipsFailed" ? t("expClipsFailed", { clips: (made.tracks ?? []).join(", ") }) : made.error === "plugins" ? t("expWaitPlugins", { tracks: (made.tracks ?? []).join(", ") }) : made.error === "sounds" ? t("expWaitSounds") : made.error === "empty" ? t("expEmpty") : t("expEngineOff");
      return setStage({ kind: "choose", problem });
    }
    setStage({ kind: "running", progress: null, mp3, title: title.trim() || base });
    const result = await bridge.exportAudio({
      range,
      wav: wavOn ? wav : null,
      mp3: mp3 && mixOn,
      // Stems are WAV, at the quality chosen for WAV.
      stems: stemsOn ? { keys: [...picked], mix: withMix, quality: wav } : undefined,
      title: title.trim(),
      artist: artist.trim(),
      folder: defaults && folder === defaults.defaultFolder ? undefined : folder,
      plan: made.plan,
    });
    const error = result.error === "An export is already under way" ? t("expBusy") : /engine (stopped|is not running)/i.test(result.error ?? "") ? t("expEngineFailed") : result.error;
    setStage(result.ok ? { kind: "done", result } : { kind: "failed", cancelled: !!result.cancelled, ...(error ? { error } : {}) });
  };

  return (
    <div className="setveil" onPointerDown={(e) => e.target === e.currentTarget && close()}>
      <div className="expdlg" role="dialog" aria-label={t("expTitle")} data-stage={stage.kind}>
        <div className="exphead">
          <h2>{stage.kind === "running" ? t("expRunning", { title: stage.title }) : stage.kind === "done" ? t("expDone") : t("expTitle")}</h2>
          <button className="ibtn" aria-label={t("close")} title={`${t("close")} (Esc)`} onClick={close}>
            <CloseIcon />
          </button>
        </div>

        {stage.kind === "choose" && (
          <>
            <div className="expbody">
              <div className="expsec" role="radiogroup" aria-label={t("expWhat")}>
                <div className="exph">{t("expWhat")}</div>
                <button className={range === "song" ? "expopt on" : "expopt"} role="radio" aria-checked={range === "song"} onClick={() => setRange("song")} ref={first}>
                  <span className="expradio" />
                  <span className="expt">{t("expSong")}</span>
                  {whole && <span className="expm mono">{`${whole.bars} · ${clock(whole.seconds)}`}</span>}
                </button>
                <button className={range === "loop" ? "expopt on" : "expopt"} role="radio" aria-checked={range === "loop"} disabled={!loop} onClick={() => setRange("loop")}>
                  <span className="expradio" />
                  <span className="expt">{t("expLoop")}</span>
                  <span className={loop ? "expm mono" : "expm"}>{loop ? `${loop.bars} · ${clock(loop.seconds)}` : t("expNoLoop")}</span>
                </button>
              </div>

              <StemsSection song={song} on={stemsOn} setOn={setStemsOn} picked={picked} setPicked={setPicked} withMix={withMix} setWithMix={setWithMix} check={stemSum} />

              <div className="expsec">
                <div className="exph">{t("expFormat")}</div>
                <div className={wavOn ? "expcol on" : "expcol"}>
                  <button className="exptop" role="checkbox" aria-checked={wavOn} onClick={() => setWavOn(!wavOn)}>
                    <span className="expcheck">{wavOn && <Check />}</span>
                    <span className="expt">WAV</span>
                  </button>
                  {wavOn && (
                    <>
                      <div className="expseg" role="radiogroup" aria-label="WAV">
                        {WAV_QUALITIES.map((q) => (
                          <button key={q.rate} role="radio" aria-checked={q.rate === wav.rate} className={q.rate === wav.rate ? "expsegb on" : "expsegb"} onClick={() => setWav(q)}>
                            {qualityLabel(t, q, lang)}
                          </button>
                        ))}
                      </div>
                      <p className="exphint">{t("expWavHint")}</p>
                    </>
                  )}
                </div>
                <button className={mp3 && mixOn ? "expopt on" : "expopt"} role="checkbox" aria-checked={mp3 && mixOn} disabled={!mixOn} onClick={() => setMp3(!mp3)}>
                  <span className="expcheck">{mp3 && mixOn && <Check />}</span>
                  <span className="expt">MP3</span>
                  <span className="expm">{stemsOn ? `320 kbps · ${t("expStemsMp3")}` : "320 kbps"}</span>
                </button>
              </div>

              <div className="expsec">
                <div className="exptwo">
                  <label className="expsec">
                    <span className="exph">{t("expTitleField")}</span>
                    <input className="expinput" value={title} onChange={(e) => setTitle(e.target.value)} spellCheck={false} />
                  </label>
                  <label className="expsec">
                    <span className="exph">{t("expArtist")}</span>
                    <input className="expinput" value={artist} placeholder={t("expArtistPlaceholder")} onChange={(e) => setArtist(e.target.value)} spellCheck={false} />
                  </label>
                </div>
                <p className="exphint">{t("expMetaHint")}</p>
              </div>

              <div className="expsec">
                <div className="exph">{t("expWhere")}</div>
                <div className="expwhere">
                  <span className="exppath" title={folder}>
                    {folderLabel(folder)}
                  </span>
                  <button className="btn" onClick={() => void bridge.exportPickFolder(folder).then((f) => f && setFolder(f))}>
                    {t("expChange")}
                  </button>
                </div>
                {names.length > 0 && <p className="exphint">{t("expSaveAs", { files: names.length === 2 ? t("expAnd", { a: names[0]!, b: names[1]! }) : names[0]! })}</p>}
                {stemsOn && <p className="exphint">{t("expStemsWhere", { folder: stemsFolderName(base) })}</p>}
              </div>

              {engine !== "ready" ? (
                <div className="expnote warn">
                  <span className="dot" />
                  <span>{engine === "missing" ? t("expEngineMissing") : engine === "starting" ? t("expEngineStarting") : engine === "failed" ? t("expEngineFailed") : t("expEngineOff")}</span>
                </div>
              ) : stage.problem ? (
                <div className="expnote warn">
                  <span className="dot" />
                  <span>{stage.problem}</span>
                </div>
              ) : (
                <div className="expnote">
                  <span className="dot" />
                  <span>{t("expNote")}</span>
                </div>
              )}
            </div>
            <div className="expfoot">
              <button className="btn" onClick={close}>
                {t("cancel")}
              </button>
              {engine === "ready" ? (
                <button className="btn pri" disabled={!whole || (stemsOn && picked.size === 0) || (mixOn && !wavOn && !mp3)} onClick={() => void start()}>
                  {t("expGo")}
                </button>
              ) : (
                <button className="btn pri" disabled={engine === "missing" || engine === "starting"} onClick={() => audio.startEngine()}>
                  {t("expStartEngine")}
                </button>
              )}
            </div>
          </>
        )}

        {stage.kind === "running" && (
          <>
            <div className="expbody">
              <div className="expsec">
                <div className="expprog" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(overall(stage) * 100)}>
                  <i style={{ width: `${overall(stage) * 100}%` }} />
                </div>
                <div className="exppline">
                  <span>
                    <b className="mono">{clock(stage.progress?.phase === "render" ? stage.progress.seconds : stage.progress?.total ?? 0)}</b>{" "}
                    <span>{t("expOf", { total: clock(stage.progress?.total ?? whole?.seconds ?? 0) })}</span>
                  </span>
                  {stage.mp3 && wavOn && <span>{t("expThenMp3")}</span>}
                </div>
              </div>
              <ul className="expsteps">
                <li className={step(stage) === 0 ? "now" : step(stage) > 0 ? "past" : ""}>
                  <span className="exps" />
                  {t("expStepRender")}
                </li>
                <li className={step(stage) === 1 ? "now" : step(stage) > 1 ? "past" : ""}>
                  <span className="exps" />
                  {t("expStepMeasure")}
                </li>
                {stage.mp3 && (
                  <li className={step(stage) === 2 ? "now" : ""}>
                    <span className="exps" />
                    {t("expStepMp3")}
                  </li>
                )}
              </ul>
              <p className="exphint">{t("expRunningHint")}</p>
            </div>
            <div className="expfoot">
              <button className="btn" onClick={() => bridge.exportCancel()} ref={first}>
                {t("expCancel")}
              </button>
            </div>
          </>
        )}

        {stage.kind === "done" && (
          <>
            <div className="expbody">
              <ul className="expfiles">
                {stage.result.files.map((f) => (
                  <li key={f.path}>
                    <span className="expname" title={f.path}>
                      {f.path.split(/[\\/]/).pop()}
                    </span>
                    <span className="expm mono">{`${f.format === "wav" ? qualityLabel(t, wav, lang) : "320 kbps"} · ${megabytes(f.bytes, lang)}`}</span>
                  </li>
                ))}
              </ul>
              {stage.result.stems && <StemsDone stems={stage.result.stems} lang={lang} />}
              {stage.result.files.length > 0 && <div className="expmeas">
                <div className="expmcard">
                  <div className="expv mono">
                    {stage.result.lufs.toLocaleString(lang, { minimumFractionDigits: 1, maximumFractionDigits: 1 }).replace("-", "−")}
                    <small>LUFS</small>
                  </div>
                  <div className="expk">{t("expLoudness")}</div>
                </div>
                <div className="expmcard">
                  <div className="expv mono">
                    {stage.result.truePeak.toLocaleString(lang, { minimumFractionDigits: 1, maximumFractionDigits: 1 }).replace("-", "−")}
                    <small>dBTP</small>
                  </div>
                  <div className="expk">{t("expPeak")}</div>
                </div>
              </div>}
              {stage.result.files.length > 0 && <p className="exphint">{t("expRefHint")}</p>}
            </div>
            <div className="expfoot">
              <button className="btn" onClick={close}>
                {t("close")}
              </button>
              <button className="btn pri" ref={first} onClick={() => {
                const shown = stage.result.files[0]?.path ?? stage.result.stems?.files.find((f) => !f.silent)?.path;
                if (shown) bridge.exportShow(shown);
              }}>
                {t("expShow")}
              </button>
            </div>
          </>
        )}

        {stage.kind === "failed" && (
          <>
            <div className="expbody">
              <div className="expnote warn">
                <span className="dot" />
                <span>{stage.cancelled ? t("expCancelled") : `${t("expFailed")}${stage.error ? `: ${stage.error}` : ""}`}</span>
              </div>
            </div>
            <div className="expfoot">
              <button className="btn" onClick={close}>
                {t("close")}
              </button>
              <button className="btn pri" ref={first} onClick={() => setStage({ kind: "choose" })}>
                {t("expTryAgain")}
              </button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}

/** 0: rendering, 1: measuring (the tail and the last readings), 2: the MP3. */
function step(s: Extract<Stage, { kind: "running" }>): number {
  if (s.progress?.phase === "mp3") return 2;
  return s.progress && s.progress.fraction >= 0.99 ? 1 : 0;
}

/** One bar for both phases: the render is most of it, the MP3 the last part. */
function overall(s: Extract<Stage, { kind: "running" }>): number {
  const p = s.progress;
  if (!p) return 0;
  const renderShare = s.mp3 ? 0.85 : 1;
  return p.phase === "render" ? p.fraction * renderShare : renderShare + p.fraction * (1 - renderShare);
}


/** Why the chosen stems do not add up to the mix, or that they do. */
function sumText(t: Translate, check: SumCheck, song: Song, lang: "es" | "en"): string {
  if (check.sums) return t("expStemsSums");
  if (check.reason === "twice") return t("expStemsTwice", { inner: check.inner, outer: check.outer });
  if (check.reason === "missing") return t("expStemsMissing", { name: check.name });
  if (check.reason === "changed") {
    const fx = (song.buses?.[check.busId]?.inserts ?? []).filter((x) => !x.bypass).map((x) => insertName(x, lang));
    if (!fx.length) return t("expStemsChanged", { name: check.name, bus: check.bus });
    return t("expStemsChangedFx", { bus: check.bus, fx: fx.join(", ") }) + (check.group ? ` ${t("expStemsGroupNormal")}` : "");
  }
  return t("expStemsEmpty");
}

/**
 * The Stems option (F2.4, second part; ESTUDIO_MEZCLA_MASTER.md, S1–S2): ticks for tracks and for
 * buses, as in Studio One, the shortcut that picks what adds up to the mix, and the mix itself.
 */
function StemsSection(props: {
  song: Song;
  on: boolean;
  setOn: (on: boolean) => void;
  picked: ReadonlySet<StemKey>;
  setPicked: (next: ReadonlySet<StemKey> | ((before: ReadonlySet<StemKey>) => ReadonlySet<StemKey>)) => void;
  withMix: boolean;
  setWithMix: (on: boolean) => void;
  check: SumCheck | null;
}) {
  const { t, lang } = useApp();
  const { song, on, picked, setPicked, check } = props;
  const { tracks, buses } = stemChoices(song);
  const builtIn = song.trackOrder.some((id) => song.tracks[id] && !song.tracks[id]!.output);
  const masterFx = (song.masterInserts ?? []).filter((x) => !x.bypass).map((x) => insertName(x, lang === "es" ? "es" : "en"));
  // From the latest choice, not the one this render saw: two quick clicks both count.
  const toggle = (k: StemKey) =>
    setPicked((before) => {
      const next = new Set(before);
      if (!next.delete(k)) next.add(k);
      return next;
    });
  const setGroup = (group: StemChoice[], all: boolean) =>
    setPicked((before) => {
      const next = new Set(before);
      for (const c of group) all ? next.add(c.key) : next.delete(c.key);
      return next;
    });
  const count = picked.size + (builtIn ? 1 : 0) + (props.withMix ? 1 : 0);
  const group = (label: string, items: StemChoice[], allLabel: string, noneLabel: string) =>
    items.length > 0 && (
      <div className="expstemg">
        <div className="expstemh">
          <span>{label}</span>
          <span className="expm mono">{t("expStemsOf", { n: items.filter((c) => picked.has(c.key)).length, total: items.length })}</span>
          <span className="expstemlinks">
            <button className="explink" onClick={() => setGroup(items, true)}>{allLabel}</button>
            <button className="explink" onClick={() => setGroup(items, false)}>{noneLabel}</button>
          </span>
        </div>
        <div className="expstems" role="group" aria-label={label}>
          {items.map((c) => (
            <button key={c.key} className={picked.has(c.key) ? "expstem on" : "expstem"} role="checkbox" aria-checked={picked.has(c.key)} onClick={() => toggle(c.key)}>
              <span className="expcheck">{picked.has(c.key) && <Check />}</span>
              <span className="expchip" style={{ background: trackColor(c.color) }} />
              <span className="expt">{c.name}</span>
              {c.silent && <span className="expm">{t("expStemsSilent")}</span>}
              <span className="expm expto">{`→ ${c.to ?? t("expStemsToMaster")}`}</span>
            </button>
          ))}
        </div>
      </div>
    );
  return (
    <div className="expsec">
      <div className="exph">{t("expApart")}</div>
      <div className={on ? "expcol on" : "expcol"}>
        <button className="exptop" role="checkbox" aria-checked={on} onClick={() => props.setOn(!on)}>
          <span className="expcheck">{on && <Check />}</span>
          <span className="expt">{t("expStems")}</span>
          {on && <span className="expm mono">{t("expStemsCount", { n: count })}</span>}
        </button>
        {!on && <p className="exphint">{t("expStemsHint")}</p>}
        {on && (
          <div className="expstembox">
            <div className="expquick">
              <button className="btn sm" title={t("expStemsGroupsTip")} onClick={() => setPicked(new Set(groupsChoice(song)))}>
                {t("expStemsGroups")}
              </button>
              <button className="btn sm" title={t("expStemsTracksTip")} onClick={() => setPicked(new Set(tracksChoice(song)))}>
                {t("expStemsByTracks")}
              </button>
            </div>
            {group(t("expStemsTracks"), tracks, t("expStemsAll"), t("expStemsNone"))}
            {group(t("expStemsBuses"), buses, t("expStemsAllBuses"), t("expStemsNoneBuses"))}
            <button className={props.withMix ? "expstem mix on" : "expstem mix"} role="checkbox" aria-checked={props.withMix} onClick={() => props.setWithMix(!props.withMix)}>
              <span className="expcheck">{props.withMix && <Check />}</span>
              <span className="expt">{t("expStemsMix")}</span>
            </button>
            {check && (
              <div className={check.sums ? "expnote ok" : "expnote warn"}>
                <span className="dot" />
                <span>
                  {sumText(t, check, song, lang === "es" ? "es" : "en")}
                  {masterFx.length > 0 && ` ${t("expStemsMaster", { fx: masterFx.join(", ") })}`}
                  {builtIn && ` ${t("expStemsBuiltIn")}`}
                </span>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

/** After exporting: the folder, each stem with its loudness, and the sum check. */
function StemsDone({ stems, lang }: { stems: ExportedStems; lang: string }) {
  const { t } = useApp();
  const written = stems.files.filter((f) => !f.silent);
  const db = (v: number) => v.toLocaleString(lang, { minimumFractionDigits: 1, maximumFractionDigits: 1 }).replace("-", "−");
  return (
    <div className="expsec">
      <div className="exph">{t("expStemsFolder", { n: written.length, folder: folderLabel(stems.folder) })}</div>
      <ul className="expfiles expstemfiles">
        {stems.files.map((f) => (
          <li key={f.path} className={f.silent ? "off" : ""}>
            <span className="expname" title={f.path}>
              {f.path.split(/[\\/]/).pop()}
            </span>
            <span className="expm mono">{f.silent ? t("expStemsNoSound") : f.lufs !== null ? `${db(f.lufs)} LUFS · ${db(f.peak)} dB` : `${db(f.peak)} dB`}</span>
          </li>
        ))}
      </ul>
      {stems.sums && stems.residual !== null && (
        <div className="expnote ok">
          <span className="dot" />
          <span>{t("expStemsResult", { db: db(stems.residual) })}</span>
        </div>
      )}
    </div>
  );
}
