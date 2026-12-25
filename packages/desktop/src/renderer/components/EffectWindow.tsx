/**
 * The window of Four Hands' own effects (F2.2 part C2, 03/11/2026: «ventana flotante»).
 *
 * One at a time, over the app; dragged by its header, it stays where it was left and stays open
 * while you work (Esc or ✕ closes it). Every control is heard while it moves and is one undo step
 * on release; what the AI changes shows here at once.
 * - EQ: its response curve with a point per band (drag: frequency and gain; wheel on a bell: Q;
 *   double click: back to zero, or a cut off), and the values of each band below, typed with a click.
 * - Compressor: its transfer curve, how much it is reducing now, and its six parameters.
 * - Limiter: its three parameters and how much it is reducing now.
 * - Curves: its three curves, drawn (CurvesView.tsx).
 */
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { DYNAMIC_BANDS, pitchName, type Insert, type ParamDef, SIDECHAIN_KINDS, busList, findInsert, insertName, kindName, paramDefs, paramText, paramToUnit, parseParamValue, unitToParam, lanesOf, laneValueAt} from "@fourhands/core";
import { compressorOut, eqResponse, logFreqs } from "../../shared/effect-curves.js";
import type { AudioLayer } from "../audio-layer.js";
import { useActions, useApp, useSong } from "../context.js";
import { T, trackColor } from "../theme.js";
import { CurvesView } from "./CurvesView.js";
import { Fader } from "./Fader.js";
import { InlineEdit } from "./InlineEdit.js";
import { CloseIcon } from "./Icons.js";

type Params = Record<string, number>;

export function EffectWindow({ audio }: { audio: AudioLayer }) {
  const actions = useActions();
  const song = useSong();
  const open = actions.effectWindow;
  const found = open ? findInsert(song, open.id) : null;
  // The effect went (removed, undone): the window goes with it.
  useEffect(() => {
    if (open && !found) actions.closeEffectWindow();
  }, [open?.id, !!found]);
  if (!open || !found || found.insert.kind === "plugin") return null;
  return <Window key={found.insert.id} audio={audio} insert={found.insert} target={found.target} />;
}

function Window({ audio, insert, target }: { audio: AudioLayer; insert: Insert; target: string }) {
  const { t, lang } = useApp();
  const actions = useActions();
  const song = useSong();
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState(actions.effectWindowPos ?? { left: Math.max(16, innerWidth / 2 - 300), top: Math.max(16, innerHeight / 2 - 230) });
  // The values shown: the song's, and while a control moves, the moving ones on top.
  const [live, setLive] = useState<Params | null>(null);
  const params: Params = { ...(insert.params ?? {}), ...(live ?? {}) };
  const preview = (p: Params) => {
    const next = { ...(live ?? {}), ...p };
    setLive(next);
    actions.previewEffectParams(insert.id, next);
  };
  const commit = (p: Params) => {
    setLive(null);
    actions.setEffectParams(insert.id, p);
  };

  useLayoutEffect(() => {
    const r = ref.current?.getBoundingClientRect();
    if (!r) return;
    setPos((p) => ({ left: Math.max(8, Math.min(p.left, innerWidth - r.width - 8)), top: Math.max(8, Math.min(p.top, innerHeight - r.height - 8)) }));
  }, []);
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      const typing = (e.target as HTMLElement | null)?.tagName === "INPUT";
      if (e.key === "Escape" && !typing) {
        e.stopPropagation();
        actions.closeEffectWindow();
      }
    };
    window.addEventListener("keydown", key, true);
    return () => window.removeEventListener("keydown", key, true);
  }, []);

  const drag = useRef<{ x: number; y: number; left: number; top: number } | null>(null);
  // A track's or (part D) a bus's name and colour.
  const where = target === "master" ? t("consoleMaster") : (song.tracks[target]?.name ?? song.buses?.[target]?.name ?? "");
  const color = target === "master" ? "var(--text)" : trackColor(song.tracks[target]?.color ?? song.buses?.[target]?.color ?? 0);
  const name = insertName(insert, lang);
  return (
    <div className={`fxwin ${insert.kind}${insert.bypass ? " byp" : ""}`} ref={ref} role="dialog" aria-label={`${name} · ${where}`} style={pos}>
      <div
        className="fxhead"
        onPointerDown={(e) => {
          if ((e.target as HTMLElement).closest("button")) return;
          e.currentTarget.setPointerCapture(e.pointerId);
          drag.current = { x: e.clientX, y: e.clientY, left: pos.left, top: pos.top };
        }}
        onPointerMove={(e) => {
          const d = drag.current;
          if (!d) return;
          const r = ref.current!.getBoundingClientRect();
          const next = { left: Math.max(0, Math.min(innerWidth - r.width, d.left + e.clientX - d.x)), top: Math.max(0, Math.min(innerHeight - 40, d.top + e.clientY - d.y)) };
          setPos(next);
          actions.effectWindowPos = next;
        }}
        onPointerUp={() => (drag.current = null)}
      >
        <span className="dot sq" style={{ background: color }} />
        <span className="fxtitle">
          <b>{name}</b>
          {insert.name && <span className="fxkind"> · {kindName(insert, lang)}</span>}
          <span className="fxwhere"> · {where}</span>
        </span>
        <button className={insert.bypass ? "tgl" : "tgl on"} aria-pressed={!insert.bypass} onClick={() => actions.setEffectBypass(insert.id, !insert.bypass)}>
          {insert.bypass ? t("fxOff") : t("fxOn")}
        </button>
        <button className="ibtn" aria-label={t("close")} title={`${t("close")} (Esc)`} onClick={() => actions.closeEffectWindow()}>
          <CloseIcon />
        </button>
      </div>
      <AutoStrip audio={audio} insert={insert} owner={target} />
      <div className="fxbody">
        {SIDECHAIN_KINDS.includes(insert.kind) && (insert.kind !== "eq" || DYNAMIC_BANDS.some(([b]) => (params[`${b}Dyn`] ?? 0) >= 0.5) || insert.sidechain) && <DetectorBar insert={insert} />}
        {insert.kind === "eq" && <EqView audio={audio} id={insert.id} params={params} onPreview={preview} onCommit={commit} />}
        {insert.kind === "compressor" && <CompView audio={audio} id={insert.id} params={params} onPreview={preview} onCommit={commit} />}
        {insert.kind === "limiter" && <LimView audio={audio} id={insert.id} params={params} onPreview={preview} onCommit={commit} />}
        {insert.kind === "reverb" && <ReverbView params={params} onPreview={preview} onCommit={commit} />}
        {insert.kind === "delay" && <DelayView params={params} onPreview={preview} onCommit={commit} />}
        {insert.kind === "multiband" && <MultibandView audio={audio} id={insert.id} params={params} onPreview={preview} onCommit={commit} />}
        {insert.kind === "width" && <WidthView params={params} onPreview={preview} onCommit={commit} />}
        {insert.kind === "curves" && <CurvesView audio={audio} insert={insert} params={params} color={target === "master" ? T.text : color} onPreview={preview} onCommit={commit} />}
        {insert.kind === "saturation" && <SaturationView params={params} onPreview={preview} onCommit={commit} />}
      </div>
    </div>
  );
}

/**
 * What the song's automation moves in this effect. Its control does nothing while the lane exists,
 * and the window did not say so (Fran spent ten minutes on one that was at 0 %, 25/12/2026): which
 * one it is, where it is now, and how to see it or take it away.
 */
function AutoStrip({ audio, insert, owner }: { audio: AudioLayer; insert: Insert; owner: string }) {
  const { t, lang } = useApp();
  const actions = useActions();
  const song = useSong();
  const [, tick] = useState(0);
  const prefix = `fx:${insert.id}:`;
  const lanes = Object.entries(lanesOf(song, owner)).filter(([key]) => key.startsWith(prefix));
  const any = lanes.length > 0;
  useEffect(() => {
    if (!any) return;
    const timer = setInterval(() => audio.player.playing && tick((n) => n + 1), 200);
    return () => clearInterval(timer);
  }, [any, audio]);
  if (!any || insert.kind === "plugin") return null;
  const at = (audio.player.playing ? audio.player.position() : null) ?? song.context.cursor;
  return (
    <div className="fxauto">
      {lanes.map(([key, lane]) => {
        const def = paramDefs(insert.kind as Exclude<Insert["kind"], "plugin">).find((d) => d.id === key.slice(prefix.length));
        if (!def) return null;
        const now = paramText(def, laneValueAt(lane.points, at, insert.params?.[def.id] ?? def.default), lang);
        return (
          <div key={key}>
            <span className="cauto">A</span>
            <span className="fxautotext">{t("fxAutomated", { param: paramLabel(def, lang), value: now })}</span>
            <button className="tgl" onClick={() => actions.openLanes(owner)}>
              {t("fxAutoShow")}
            </button>
            <button className="tgl" onClick={() => actions.setLane(owner, key, [], "hAutoClear")}>
              {t("fxAutoClear")}
            </button>
          </div>
        );
      })}
    </div>
  );
}

interface ViewProps {
  params: Params;
  onPreview(p: Params): void;
  onCommit(p: Params): void;
}

const defOf = (kind: Exclude<Insert["kind"], "plugin">, id: string): ParamDef => paramDefs(kind).find((d) => d.id === id)!;

/** A value shown as text that becomes a field with one click; out of range or unreadable, it stays open. */
function TypedValue({ def, value, onCommit }: { def: ParamDef; value: number; onCommit(v: number): void }) {
  const { t, lang } = useApp();
  const [open, setOpen] = useState(false);
  const [bad, setBad] = useState(false);
  if (open)
    return (
      <InlineEdit
        className={bad ? "fxval bad" : "fxval"}
        value={paramText(def, value, lang).replace(/ (Hz|dBTP|dB|ms)$/, "")}
        maxLength={12}
        title={`${def.name}: ${paramText(def, def.min, lang)} – ${paramText(def, def.max, lang)}`}
        onCommit={(text) => {
          const v = parseParamValue(def, text);
          if (v === null) {
            setBad(true);
            setOpen(false);
            setTimeout(() => setOpen(true), 0);
            return;
          }
          setBad(false);
          setOpen(false);
          onCommit(v);
        }}
        onCancel={() => (setBad(false), setOpen(false))}
      />
    );
  return (
    <button className="fxval" title={t("fxTypeHint")} onClick={() => setOpen(true)}>
      {paramText(def, value, lang)}
    </button>
  );
}

/** A labelled fader for one parameter (log where it should be), with its value typed with a click. */
export function ParamRow({ def, value, label, onPreview, onCommit }: { def: ParamDef; value: number; label?: string; onPreview(v: number): void; onCommit(v: number): void }) {
  const { lang } = useApp();
  return (
    <div className="fxrow">
      <span className="fxlabel">{label ?? paramLabel(def, lang)}</span>
      <Fader
        className="fxfader"
        value={paramToUnit(def, value)}
        min={0}
        max={1}
        reset={paramToUnit(def, def.default)}
        label={label ?? paramLabel(def, lang)}
        valueText={paramText(def, value, lang)}
        onInput={(u) => onPreview(unitToParam(def, u))}
        onCommit={(u) => onCommit(unitToParam(def, u))}
      />
      <TypedValue def={def} value={value} onCommit={onCommit} />
    </div>
  );
}

/** Spanish names for the parameters (the AI and the file keep the English ids). */
const ES_LABELS: Record<string, string> = {
  threshold: "Umbral",
  ratio: "Ratio",
  attack: "Ataque",
  release: "Relajación",
  knee: "Rodilla",
  makeup: "Ganancia",
  gain: "Entrada",
  ceiling: "Techo",
  // Reverb (F2.2 part D) and delay.
  mix: "Mezcla",
  sync: "Al tempo",
  note: "Figura",
  feedback: "Repeticiones",
  lowCut: "Corte graves",
  highCut: "Corte agudos",
  pingPong: "Ping-pong",
  time: "Tiempo",
  tone: "Brillo",
  preDelay: "Predelay",
  // Mastering effects (ESTUDIO_EFECTOS_MASTER.md).
  output: "Salida",
  drive: "Impulso",
  character: "Carácter",
  autoGain: "Volumen igualado",
  monoBelow: "Mono por debajo",
  monoFreq: "Hasta",
  range: "Rango",
  hold: "Retención",
  detector: "Medida",
  band4: "4 bandas",
  // Curves (the window has its own shorter names; these say which curve).
  timeEvery: "Largo de la curva de tiempo",
  timeAmount: "Cantidad de tiempo",
  timeBands: "Bandas del tiempo",
  bitsEvery: "Largo de la curva de bits",
  bitsAmount: "Cantidad de bits",
  bitsBands: "Bandas de los bits",
  bitsRate: "Muestreo de los bits",
  bitsDepth: "Bits que quedan",
  distortionEvery: "Largo de la curva de distorsión",
  distortionAmount: "Cantidad de distorsión",
  distortionBands: "Bandas de la distorsión",
  distortionType: "Carácter de la distorsión",
  distortionDrive: "Impulso de la distorsión",
  distortionTone: "Tono de la distorsión",
  filterEvery: "Largo de la curva de filtro",
  filterAmount: "Cantidad de filtro",
  filterBands: "Bandas del filtro",
  filterType: "Lo que deja pasar el filtro",
  filterFrom: "Filtro, abajo",
  filterTo: "Filtro, arriba",
  filterResonance: "Resonancia del filtro",
  filterDrive: "Impulso del filtro",
  noiseEvery: "Largo de la curva de ruido",
  noiseAmount: "Cantidad de ruido",
  noiseBands: "Bandas que escucha el ruido",
  noiseFrom: "Ruido, abajo",
  noiseTo: "Ruido, arriba",
  noiseFollows: "Lo que sigue el ruido",
  volumeEvery: "Largo de la curva de volumen",
  volumeAmount: "Cantidad de volumen",
  volumeBands: "Bandas del volumen",
  widthEvery: "Largo de la curva de anchura",
  widthAmount: "Cantidad de anchura",
  widthBands: "Bandas de la anchura",
  panEvery: "Largo de la curva de paneo",
  panAmount: "Cantidad de paneo",
  panBands: "Bandas del paneo",
  cross1: "Corte entre graves y medios",
  cross2: "Corte entre medios y agudos",
  repeat: "Se repite",
};
function paramLabel(def: ParamDef, lang: "es" | "en"): string {
  return lang === "es" ? (ES_LABELS[def.id] ?? def.name) : def.name;
}

/** How much it reduces now, polled from the engine while the window is open. */
function useReduction(audio: AudioLayer, id: string): number {
  const [db, setDb] = useState(0);
  useEffect(() => {
    let busy = false;
    const timer = setInterval(() => {
      if (busy) return;
      busy = true;
      void audio
        .reductions([id])
        .then((r) => setDb(r?.[id] ?? 0))
        .finally(() => (busy = false));
    }, 66);
    return () => clearInterval(timer);
  }, [audio, id]);
  return db;
}

/** A vertical meter of gain reduction, 0 to -24 dB from the top. */
function ReductionMeter({ db }: { db: number }) {
  const { t, lang } = useApp();
  const frac = Math.max(0, Math.min(1, db / 24));
  return (
    <div className="fxgr" title={`${t("fxReduction")}: ${db.toFixed(1).replace(".", lang === "es" ? "," : ".")} dB`}>
      <span className="fxgrlbl">{t("fxReduction")}</span>
      <div className="fxgrbar">
        <div style={{ height: `${frac * 100}%` }} />
      </div>
      <span className="fxgrval">{db >= 0.05 ? `−${db.toFixed(1)}`.replace(".", lang === "es" ? "," : ".") : lang === "es" ? "0,0" : "0.0"}</span>
    </div>
  );
}

// --- EQ ------------------------------------------------------------------------------------------

const EQ_W = 760;
const EQ_H = 210;
const EQ_DB = 18;
const F_LO = 20;
const F_HI = 20000;
const xOf = (f: number) => (Math.log(f / F_LO) / Math.log(F_HI / F_LO)) * EQ_W;
const fOf = (x: number) => F_LO * Math.pow(F_HI / F_LO, Math.max(0, Math.min(1, x / EQ_W)));
const yOf = (db: number) => EQ_H / 2 - (db / EQ_DB) * (EQ_H / 2 - 12);
const dbOf = (y: number) => ((EQ_H / 2 - y) / (EQ_H / 2 - 12)) * EQ_DB;

interface Band {
  key: string;
  label: { es: string; en: string };
  freq: string;
  gain?: string;
  q?: string;
  on?: string;
  /** The prefix of its dynamic parameters (ESTUDIO_DINAMICAS.md, 4.1): gain bands only. */
  dyn?: string;
}
const BANDS: Band[] = [
  { key: "lc", label: { es: "Corte grave", en: "Low cut" }, freq: "lowCutFreq", on: "lowCut" },
  { key: "ls", label: { es: "Graves", en: "Low shelf" }, freq: "lowFreq", gain: "lowGain", dyn: "low" },
  { key: "lm", label: { es: "Medios graves", en: "Low-mid" }, freq: "lowMidFreq", gain: "lowMidGain", q: "lowMidQ", dyn: "lowMid" },
  { key: "hm", label: { es: "Medios agudos", en: "High-mid" }, freq: "highMidFreq", gain: "highMidGain", q: "highMidQ", dyn: "highMid" },
  { key: "hs", label: { es: "Agudos", en: "High shelf" }, freq: "highFreq", gain: "highGain", dyn: "high" },
  { key: "hc", label: { es: "Corte agudo", en: "High cut" }, freq: "highCutFreq", on: "highCut" },
];

function EqView({ audio, id, params, onPreview, onCommit }: ViewProps & { audio: AudioLayer; id: string }) {
  const { t, lang } = useApp();
  const canvas = useRef<HTMLCanvasElement>(null);
  const [drag, setDrag] = useState<{ band: Band; changes: Params; range?: boolean } | null>(null);
  const isDyn = (b: Band) => !!b.dyn && (params[`${b.dyn}Dyn`] ?? 0) >= 0.5;
  const dynBands = BANDS.filter(isDyn);
  // How far each dynamic band has moved now (dB, signed), polled from the engine while it plays.
  const moving = useBandGains(audio, id, dynBands.map((b) => b.dyn!));
  // Where a dynamic band's range takes it: its gain plus its range (the second point, dragged up and down).
  const rangePoint = (b: Band) => ({ x: xOf(value(b.freq)), y: yOf(value(b.gain!) + value(`${b.dyn}Range`)) });
  const [hover, setHover] = useState<string | null>(null);
  const freqs = useMemo(() => logFreqs(240), []);
  const value = (id: string) => params[id] ?? defOf("eq", id).default;
  const point = (b: Band) => ({ x: xOf(value(b.freq)), y: b.gain ? yOf(value(b.gain)) : yOf(0), off: b.on ? value(b.on) < 0.5 : false });

  useEffect(() => {
    const c = canvas.current;
    if (!c) return;
    const dpr = window.devicePixelRatio || 1;
    c.width = EQ_W * dpr;
    c.height = EQ_H * dpr;
    const g = c.getContext("2d")!;
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.clearRect(0, 0, EQ_W, EQ_H);
    // Grid: frequencies and dB.
    g.lineWidth = 1;
    g.font = "10px 'IBM Plex Mono', monospace";
    g.fillStyle = T.text2;
    for (const f of [50, 100, 200, 500, 1000, 2000, 5000, 10000]) {
      g.strokeStyle = T.lineSoft;
      g.beginPath();
      g.moveTo(Math.round(xOf(f)) + 0.5, 0);
      g.lineTo(Math.round(xOf(f)) + 0.5, EQ_H);
      g.stroke();
      g.fillText(f >= 1000 ? `${f / 1000}k` : String(f), xOf(f) + 3, EQ_H - 4);
    }
    for (const db of [-12, -6, 0, 6, 12]) {
      g.strokeStyle = db === 0 ? T.lineStrong : T.lineSoft;
      g.beginPath();
      g.moveTo(0, Math.round(yOf(db)) + 0.5);
      g.lineTo(EQ_W, Math.round(yOf(db)) + 0.5);
      g.stroke();
      if (db !== 0) g.fillText(`${db > 0 ? "+" : "−"}${Math.abs(db)}`, 4, yOf(db) - 3);
    }
    // The curve, and the area to 0 dB.
    const resp = eqResponse(params, freqs);
    g.beginPath();
    freqs.forEach((f, i) => {
      const y = Math.max(-2, Math.min(EQ_H + 2, yOf(resp[i]!)));
      if (i === 0) g.moveTo(xOf(f), y);
      else g.lineTo(xOf(f), y);
    });
    g.strokeStyle = T.text;
    g.lineWidth = 1.75;
    g.stroke();
    g.lineTo(EQ_W, yOf(0));
    g.lineTo(0, yOf(0));
    g.closePath();
    g.fillStyle = "rgba(127,161,150,0.16)";
    g.fill();
    // ESTUDIO_DINAMICAS.md, 6: with dynamic bands, where their range can take the curve (dashed,
    // the band between shaded) and where it is now (while it plays).
    if (dynBands.length) {
      const atRange = { ...params };
      const now = { ...params };
      for (const b of dynBands) {
        atRange[b.gain!] = value(b.gain!) + value(`${b.dyn}Range`);
        now[b.gain!] = value(b.gain!) + (moving[b.dyn!] ?? 0);
      }
      const far = eqResponse(atRange, freqs);
      g.beginPath();
      freqs.forEach((f, i) => {
        const y = Math.max(-2, Math.min(EQ_H + 2, yOf(far[i]!)));
        if (i === 0) g.moveTo(xOf(f), y);
        else g.lineTo(xOf(f), y);
      });
      for (let i = freqs.length - 1; i >= 0; i--) g.lineTo(xOf(freqs[i]!), Math.max(-2, Math.min(EQ_H + 2, yOf(resp[i]!))));
      g.closePath();
      g.fillStyle = "rgba(127,161,150,0.30)";
      g.fill();
      g.beginPath();
      freqs.forEach((f, i) => {
        const y = Math.max(-2, Math.min(EQ_H + 2, yOf(far[i]!)));
        if (i === 0) g.moveTo(xOf(f), y);
        else g.lineTo(xOf(f), y);
      });
      g.setLineDash([4, 3]);
      g.strokeStyle = T.text2;
      g.lineWidth = 1.25;
      g.stroke();
      g.setLineDash([]);
      if (dynBands.some((b) => Math.abs(moving[b.dyn!] ?? 0) > 0.05)) {
        const live = eqResponse(now, freqs);
        g.beginPath();
        freqs.forEach((f, i) => {
          const y = Math.max(-2, Math.min(EQ_H + 2, yOf(live[i]!)));
          if (i === 0) g.moveTo(xOf(f), y);
          else g.lineTo(xOf(f), y);
        });
        g.strokeStyle = T.rec;
        g.lineWidth = 1.5;
        g.stroke();
      }
    }
  });

  const local = (e: React.PointerEvent | React.WheelEvent | React.MouseEvent) => {
    const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
    return { x: ((e.clientX - r.left) / r.width) * EQ_W, y: ((e.clientY - r.top) / r.height) * EQ_H };
  };
  const nearest = (x: number, y: number) => nearestHit(x, y)?.band ?? null;
  /** The point under the mouse: a band's own, or a dynamic band's range point. */
  const nearestHit = (x: number, y: number): { band: Band; range: boolean } | null => {
    let best: { band: Band; range: boolean } | null = null;
    let dist = 18;
    for (const b of BANDS) {
      const p = point(b);
      const d = Math.hypot(p.x - x, p.y - y);
      if (d < dist) (best = { band: b, range: false }), (dist = d);
      if (isDyn(b)) {
        const r = rangePoint(b);
        const dr = Math.hypot(r.x - x, r.y - y);
        if (dr < dist) (best = { band: b, range: true }), (dist = dr);
      }
    }
    return best;
  };
  /** Dragging the range point: only the range moves, up and down. */
  const rangeAt = (b: Band, y: number): Params => {
    const rd = defOf("eq", `${b.dyn}Range`);
    return { [`${b.dyn}Range`]: Math.round(Math.max(rd.min, Math.min(rd.max, dbOf(y) - value(b.gain!))) * 10) / 10 };
  };
  const changesAt = (b: Band, x: number, y: number): Params => {
    const fd = defOf("eq", b.freq);
    const out: Params = { [b.freq]: unitToParam(fd, paramToUnit(fd, fOf(x))) };
    if (b.gain) {
      const gd = defOf("eq", b.gain);
      out[b.gain] = Math.round(Math.max(gd.min, Math.min(gd.max, dbOf(y))) * 10) / 10;
    }
    // Dragging a cut that is off turns it on.
    if (b.on && value(b.on) < 0.5) out[b.on] = 1;
    return out;
  };

  return (
    <div className="fxeq">
      <div className="fxcurve" title={t("fxEqHint")}>
        <canvas
          ref={canvas}
          style={{ width: EQ_W, height: EQ_H }}
          onPointerDown={(e) => {
            const { x, y } = local(e);
            const hit = nearestHit(x, y);
            if (!hit) return;
            e.currentTarget.setPointerCapture(e.pointerId);
            const changes = hit.range ? rangeAt(hit.band, y) : changesAt(hit.band, x, y);
            setDrag({ band: hit.band, changes, range: hit.range });
            onPreview(changes);
          }}
          onPointerMove={(e) => {
            const { x, y } = local(e);
            if (!drag) return setHover(nearest(x, y)?.key ?? null);
            const changes = drag.range ? rangeAt(drag.band, y) : changesAt(drag.band, x, y);
            setDrag({ band: drag.band, changes, range: drag.range === true });
            onPreview(changes);
          }}
          onPointerUp={() => {
            if (drag) onCommit(drag.changes);
            setDrag(null);
          }}
          onDoubleClick={(e) => {
            const { x, y } = local(e);
            const b = nearest(x, y);
            if (!b) return;
            if (b.gain) onCommit({ [b.gain]: 0 });
            else if (b.on) onCommit({ [b.on]: value(b.on) >= 0.5 ? 0 : 1 });
          }}
          onWheel={(e) => {
            const { x, y } = local(e);
            const b = nearest(x, y);
            if (!b?.q) return;
            const qd = defOf("eq", b.q);
            const next = unitToParam(qd, paramToUnit(qd, value(b.q)) + (e.deltaY < 0 ? 0.04 : -0.04));
            onCommit({ [b.q]: next });
          }}
          onPointerLeave={() => setHover(null)}
        />
        {BANDS.map((b) => {
          const p = point(b);
          return (
            <span
              key={b.key}
              className={`fxpt${p.off ? " off" : ""}${hover === b.key || drag?.band.key === b.key ? " hot" : ""}`}
              style={{ left: `${(p.x / EQ_W) * 100}%`, top: `${(p.y / EQ_H) * 100}%` }}
              aria-hidden="true"
            >
              {BANDS.indexOf(b) + 1}
            </span>
          );
        })}
        {dynBands.map((b) => {
          const r = rangePoint(b);
          return <span key={`r${b.key}`} className="fxrangept" style={{ left: `${(r.x / EQ_W) * 100}%`, top: `${(Math.max(0, Math.min(EQ_H, r.y)) / EQ_H) * 100}%` }} aria-hidden="true" />;
        })}
      </div>
      <div className="fxbands">
        {BANDS.map((b, i) => (
          <div key={b.key} className={`fxband${b.on && value(b.on) < 0.5 ? " off" : ""}`}>
            <div className="fxbandhead">
              <span className="fxbandn">{i + 1}</span>
              <span className="fxbandname">{b.label[lang]}</span>
              {b.on && (
                <button className={value(b.on) >= 0.5 ? "fxon on" : "fxon"} aria-pressed={value(b.on) >= 0.5} title={t("fxBandOn")} onClick={() => onCommit({ [b.on!]: value(b.on!) >= 0.5 ? 0 : 1 })}>
                  {value(b.on) >= 0.5 ? "on" : "off"}
                </button>
              )}
              {b.dyn && (
                <button className={isDyn(b) ? "fxon dyn on" : "fxon dyn"} aria-pressed={isDyn(b)} title={t("fxDyn")} onClick={() => onCommit({ [`${b.dyn}Dyn`]: isDyn(b) ? 0 : 1 })}>
                  D
                </button>
              )}
            </div>
            <TypedValue def={defOf("eq", b.freq)} value={value(b.freq)} onCommit={(v) => onCommit({ [b.freq]: v })} />
            {b.gain ? <TypedValue def={defOf("eq", b.gain)} value={value(b.gain)} onCommit={(v) => onCommit({ [b.gain!]: v })} /> : <span className="fxval dim">12 dB/oct</span>}
            {b.q ? <TypedValue def={defOf("eq", b.q)} value={value(b.q)} onCommit={(v) => onCommit({ [b.q!]: v })} /> : <span className="fxval dim" />}
            {isDyn(b) && <DynamicBand band={b} value={value} moved={moving[b.dyn!] ?? 0} onCommit={onCommit} />}
          </div>
        ))}
      </div>
    </div>
  );
}

/**
 * A dynamic band's own controls (ESTUDIO_DINAMICAS.md, 4.1 and 6): its range and how much it moves
 * now; «Auto» (threshold, attack and release follow the band) or the three by hand; the trigger on
 * the band or free, with its own cuts.
 */
function DynamicBand({ band, value, moved, onCommit }: { band: Band; value(id: string): number; moved: number; onCommit(p: Params): void }) {
  const { t } = useApp();
  const k = band.dyn!;
  const auto = value(`${k}Auto`) >= 0.5;
  const free = value(`${k}Free`) >= 0.5;
  const range = value(`${k}Range`);
  const def = (id: string) => defOf("eq", `${k}${id}`);
  return (
    <div className="fxdynband">
      <div className="fxmbrow">
        <span className="fxlabel">{t("fxDynRange")}</span>
        <TypedValue def={def("Range")} value={range} onCommit={(v) => onCommit({ [`${k}Range`]: v })} />
      </div>
      <div className="fxdynmeter" title={`${moved.toFixed(1)} dB`}>
        <div className="range" style={rangeBar(range, range)} />
        <div className="now" style={rangeBar(moved, range)} />
      </div>
      <button className={auto ? "tgl on" : "tgl"} aria-pressed={auto} title={t("fxDynAutoHint")} onClick={() => onCommit({ [`${k}Auto`]: auto ? 0 : 1 })}>
        {t("fxDynAuto")}
      </button>
      {!auto &&
        (["Threshold", "Attack", "Release"] as const).map((p) => (
          <div key={p} className="fxmbrow">
            <span className="fxlabel">{t(p === "Threshold" ? "fxDynThreshold" : p === "Attack" ? "fxDynAttack" : "fxDynRelease")}</span>
            <TypedValue def={def(p)} value={value(`${k}${p}`)} onCommit={(v) => onCommit({ [`${k}${p}`]: v })} />
          </div>
        ))}
      <span className="fxseg small" title={t("fxDynTrigger")}>
        <button className={free ? "tgl" : "tgl on"} aria-pressed={!free} onClick={() => onCommit({ [`${k}Free`]: 0 })}>
          {t("fxDynBand")}
        </button>
        <button className={free ? "tgl on" : "tgl"} aria-pressed={free} onClick={() => onCommit({ [`${k}Free`]: 1 })}>
          {t("fxDynFree")}
        </button>
      </span>
      {free && (
        <>
          <div className="fxmbrow">
            <span className="fxlabel">{t("fxDynFrom")}</span>
            <TypedValue def={def("TrigLow")} value={value(`${k}TrigLow`)} onCommit={(v) => onCommit({ [`${k}TrigLow`]: v })} />
          </div>
          <div className="fxmbrow">
            <span className="fxlabel">{t("fxDynTo")}</span>
            <TypedValue def={def("TrigHigh")} value={value(`${k}TrigHigh`)} onCommit={(v) => onCommit({ [`${k}TrigHigh`]: v })} />
          </div>
        </>
      )}
    </div>
  );
}

/** A bar from the middle (0 dB) towards a signed value, on a ±18 dB scale. */
function rangeBar(db: number, range: number): React.CSSProperties {
  const span = Math.max(1, Math.abs(range)) <= 18 ? 18 : Math.abs(range);
  const w = (Math.min(Math.abs(db), span) / span) * 50;
  return db < 0 ? { left: `${50 - w}%`, width: `${w}%` } : { left: "50%", width: `${w}%` };
}

/** How much each dynamic band of an EQ moves now (keys "x7/lowMid"…), in dB. */
function useBandGains(audio: AudioLayer, id: string, bands: string[]): Record<string, number> {
  const [gains, setGains] = useState<Record<string, number>>({});
  const key = bands.join(",");
  useEffect(() => {
    if (!key) return;
    let busy = false;
    const keys = key.split(",").map((b) => `${id}/${b}`);
    const timer = setInterval(() => {
      if (busy) return;
      busy = true;
      void audio
        .reductions(keys)
        .then((r) => setGains(Object.fromEntries(key.split(",").map((b) => [b, r?.[`${id}/${b}`] ?? 0]))))
        .finally(() => (busy = false));
    }, 66);
    return () => clearInterval(timer);
  }, [audio, id, key]);
  return gains;
}

/**
 * Where an effect's detector listens (ESTUDIO_DINAMICAS.md, 4.2 and 6): its own input, the notes
 * of another track (anticipating them) or the sound of another track or bus.
 */
function DetectorBar({ insert }: { insert: Insert }) {
  const { t } = useApp();
  const song = useSong();
  const actions = useActions();
  const found = findInsert(song, insert.id);
  const own = found?.target;
  const tracks = song.trackOrder.map((id) => song.tracks[id]!).filter((x) => x.id !== own);
  const again = (insert.params?.repeat ?? 0) >= 0.5;
  const value = insert.sidechain ? `${insert.sidechain.by}:${insert.sidechain.from}` : "";
  return (
    <div className="fxdetector" title={t(insert.kind === "curves" ? "fxCurvesStartHint" : "fxDetectorHint")}>
      <span className="fxlabel">{t(insert.kind === "curves" ? "fxCurvesStart" : "fxDetector")}</span>
      <select
        value={value}
        onChange={(e) => {
          const [by, from] = e.target.value.split(":");
          actions.setEffectSidechain(insert.id, by && from ? { by: by as "notes" | "audio", from } : null);
        }}
      >
        <option value="">{t(insert.kind === "curves" ? "fxCurvesSong" : "fxDetectorOwn")}</option>
        <optgroup label={t("fxDetectorNotes")}>
          {tracks.map((x) => (
            <option key={`n${x.id}`} value={`notes:${x.id}`}>
              {`${t("fxDetectorNotes")} ${x.name}`}
            </option>
          ))}
        </optgroup>
        {/* DI3b (listening to another track's sound) comes later: only notes for now. */}
      </select>
      {insert.kind === "curves" ? (
        <>
          {insert.sidechain?.note !== undefined && <span className="fxdetnote">{pitchName(insert.sidechain.note)}</span>}
          {insert.sidechain && (
            <button className={again ? "tgl on" : "tgl"} aria-pressed={again} onClick={() => actions.setEffectParams(insert.id, { repeat: again ? 0 : 1 })}>
              {t("fxCurvesRepeat")}
            </button>
          )}
          <span className="fxdetnote">{t(!insert.sidechain ? "fxCurvesFromSong" : again ? "fxCurvesAgain" : "fxCurvesOnce")}</span>
        </>
      ) : (
        insert.sidechain?.by === "notes" && <span className="fxdetnote">{t("fxDetectorAhead")}</span>
      )}
    </div>
  );
}

// --- Compressor ------------------------------------------------------------------------------------

const TC = 180;

function CompView({ audio, id, params, onPreview, onCommit }: ViewProps & { audio: AudioLayer; id: string }) {
  const { t } = useApp();
  const canvas = useRef<HTMLCanvasElement>(null);
  const reduction = useReduction(audio, id);
  const value = (k: string) => params[k] ?? defOf("compressor", k).default;
  useEffect(() => {
    const c = canvas.current;
    if (!c) return;
    const dpr = window.devicePixelRatio || 1;
    c.width = TC * dpr;
    c.height = TC * dpr;
    const g = c.getContext("2d")!;
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.clearRect(0, 0, TC, TC);
    const pos = (db: number) => ((db + 60) / 60) * TC;
    g.strokeStyle = T.lineSoft;
    g.lineWidth = 1;
    for (const db of [-48, -36, -24, -12]) {
      g.beginPath();
      g.moveTo(pos(db) + 0.5, 0);
      g.lineTo(pos(db) + 0.5, TC);
      g.moveTo(0, TC - pos(db) + 0.5);
      g.lineTo(TC, TC - pos(db) + 0.5);
      g.stroke();
    }
    // 1:1 for reference, then the curve; the threshold marked.
    g.strokeStyle = T.lineStrong;
    g.setLineDash([3, 3]);
    g.beginPath();
    g.moveTo(0, TC);
    g.lineTo(TC, 0);
    g.stroke();
    g.setLineDash([]);
    const p = { threshold: value("threshold"), ratio: value("ratio"), knee: value("knee") };
    g.beginPath();
    for (let i = 0; i <= 120; i++) {
      const inDb = -60 + i / 2;
      const out = compressorOut(p, inDb) + value("makeup");
      const x = pos(inDb);
      const y = TC - Math.max(-2, Math.min(TC + 2, pos(out)));
      if (i === 0) g.moveTo(x, y);
      else g.lineTo(x, y);
    }
    g.strokeStyle = T.text;
    g.lineWidth = 1.75;
    g.stroke();
    g.fillStyle = T.text2;
    g.beginPath();
    g.arc(pos(p.threshold), TC - pos(compressorOut(p, p.threshold) + value("makeup")), 3.5, 0, Math.PI * 2);
    g.fill();
  });
  return (
    <div className="fxdyn">
      <div className="fxgraph">
        <canvas ref={canvas} style={{ width: TC, height: TC }} aria-hidden="true" />
        <div className="fxaxes">
          <span>{t("fxIn")} →</span>
          <span>↑ {t("fxOut")}</span>
        </div>
      </div>
      <ReductionMeter db={reduction} />
      <div className="fxrows">
        {paramDefs("compressor").map((d) =>
          d.unit === "choice" ? (
            <ChoiceRow key={d.id} def={d} value={value(d.id)} onCommit={(v) => onCommit({ [d.id]: v })} />
          ) : (
            <ParamRow key={d.id} def={d} value={value(d.id)} onPreview={(v) => onPreview({ [d.id]: v })} onCommit={(v) => onCommit({ [d.id]: v })} />
          ),
        )}
      </div>
    </div>
  );
}

// --- Limiter ---------------------------------------------------------------------------------------

function LimView({ audio, id, params, onPreview, onCommit }: ViewProps & { audio: AudioLayer; id: string }) {
  const reduction = useReduction(audio, id);
  const value = (k: string) => params[k] ?? defOf("limiter", k).default;
  return (
    <div className="fxdyn lim">
      <ReductionMeter db={reduction} />
      <div className="fxrows">
        {paramDefs("limiter").map((d) => (
          <ParamRow key={d.id} def={d} value={value(d.id)} onPreview={(v) => onPreview({ [d.id]: v })} onCommit={(v) => onCommit({ [d.id]: v })} />
        ))}
      </div>
    </div>
  );
}

// --- Reverb (F2.2 part D) -------------------------------------------------------------------------

/** Four Hands' reverb: its four parameters in rows (all wet on a bus; lower «Mix» on a track). */
function ReverbView({ params, onPreview, onCommit }: ViewProps) {
  const value = (k: string) => params[k] ?? defOf("reverb", k).default;
  return (
    <div className="fxdyn rev">
      <div className="fxrows">
        {paramDefs("reverb").map((d) => (
          <ParamRow key={d.id} def={d} value={value(d.id)} onPreview={(v) => onPreview({ [d.id]: v })} onCommit={(v) => onCommit({ [d.id]: v })} />
        ))}
      </div>
    </div>
  );
}

// --- Delay (04/11/2026) ----------------------------------------------------------------------

/** An on/off parameter as a button, like «Activo» in the header. */
function ToggleRow({ def, value, onCommit }: { def: ParamDef; value: number; onCommit(v: number): void }) {
  const { lang, t } = useApp();
  const on = value >= 0.5;
  return (
    <div className="fxrow">
      <span className="fxlabel">{paramLabel(def, lang)}</span>
      <span className="fxtoggle">
        <button className={on ? "tgl on" : "tgl"} aria-pressed={on} onClick={() => onCommit(on ? 0 : 1)}>
          {on ? t("fxYes") : t("fxNo")}
        </button>
      </span>
    </div>
  );
}

/**
 * Four Hands' delay: in time with the song (a note value) or in ms, the repeats, the mix, the cuts
 * that darken the repeats, and ping-pong.
 */
function DelayView({ params, onPreview, onCommit }: ViewProps) {
  const value = (k: string) => params[k] ?? defOf("delay", k).default;
  const sync = value("sync") >= 0.5;
  const row = (id: string) => {
    const d = defOf("delay", id);
    if (d.unit === "on") return <ToggleRow key={id} def={d} value={value(id)} onCommit={(v) => onCommit({ [id]: v })} />;
    return <ParamRow key={id} def={d} value={value(id)} onPreview={(v) => onPreview({ [id]: v })} onCommit={(v) => onCommit({ [id]: v })} />;
  };
  return (
    <div className="fxdyn delay">
      <div className="fxrows">{["sync", sync ? "note" : "time", "feedback", "mix", "lowCut", "highCut", "pingPong"].map(row)}</div>
    </div>
  );
}

// --- Mastering effects (ESTUDIO_EFECTOS_MASTER.md, 6) ---------------------------------------------

const BAND_NAMES = [
  { es: "Graves", en: "Low" },
  { es: "Medios", en: "Mid" },
  { es: "Agudos", en: "High" },
  { es: "Aire", en: "Air" },
];

/** How much each band reduces now (keys "x7/1"…), polled from the engine while the window is open. */
function useBandReductions(audio: AudioLayer, id: string, bands: number): number[] {
  const [dbs, setDbs] = useState<number[]>([]);
  useEffect(() => {
    let busy = false;
    const keys = Array.from({ length: bands }, (_, i) => `${id}/${i + 1}`);
    const timer = setInterval(() => {
      if (busy) return;
      busy = true;
      void audio
        .reductions(keys)
        .then((r) => setDbs(keys.map((k) => r?.[k] ?? 0)))
        .finally(() => (busy = false));
    }, 66);
    return () => clearInterval(timer);
  }, [audio, id, bands]);
  return dbs;
}

const XW = 760;
const XH = 120;

/**
 * The spectrum split by crossovers: each band a region, each crossover a line dragged sideways.
 * `fill(i)` gives how high to draw band i (0–1): a multiband's reduction, a width.
 */
function Crossovers({ kind, ids, params, bands, fill, onPreview, onCommit }: { kind: "multiband" | "width"; ids: string[]; params: Params; bands: number; fill(i: number): number; onPreview(p: Params): void; onCommit(p: Params): void }) {
  const { lang } = useApp();
  const canvas = useRef<HTMLCanvasElement>(null);
  const [drag, setDrag] = useState<{ id: string; value: number } | null>(null);
  const value = (id: string) => params[id] ?? defOf(kind, id).default;
  const used = ids.slice(0, bands - 1);
  const xs = used.map((id) => xOf(value(id)) * (XW / EQ_W));
  useEffect(() => {
    const c = canvas.current;
    if (!c) return;
    const dpr = window.devicePixelRatio || 1;
    c.width = XW * dpr;
    c.height = XH * dpr;
    const g = c.getContext("2d")!;
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.clearRect(0, 0, XW, XH);
    g.font = "10px 'IBM Plex Mono', monospace";
    g.fillStyle = T.text2;
    g.strokeStyle = T.lineSoft;
    for (const f of [50, 100, 200, 500, 1000, 2000, 5000, 10000]) {
      const x = Math.round(xOf(f) * (XW / EQ_W)) + 0.5;
      g.beginPath();
      g.moveTo(x, 0);
      g.lineTo(x, XH);
      g.stroke();
      g.fillText(f >= 1000 ? `${f / 1000}k` : String(f), x + 3, XH - 4);
    }
    const edges = [0, ...xs, XW];
    for (let i = 0; i < bands; i++) {
      const w = edges[i + 1]! - edges[i]!;
      const amount = Math.max(0, Math.min(1, fill(i)));
      if (kind === "width") {
        // The band's width, from the bottom (100 % at half height).
        const h = amount * (XH - 46);
        g.fillStyle = i % 2 ? "rgba(127,161,150,0.16)" : "rgba(127,161,150,0.24)";
        g.fillRect(edges[i]!, XH - 18 - h, w, h);
      } else {
        // Each band a quiet region; how much it reduces now hangs from the top, like a meter.
        g.fillStyle = i % 2 ? "rgba(127,161,150,0.06)" : "rgba(127,161,150,0.11)";
        g.fillRect(edges[i]!, 0, w, XH - 18);
        g.fillStyle = T.rec;
        g.globalAlpha = 0.55;
        g.fillRect(edges[i]!, 0, w, amount * (XH - 18));
        g.globalAlpha = 1;
      }
      g.fillStyle = T.text2;
      g.font = "11px 'IBM Plex Sans', sans-serif";
      g.fillText(BAND_NAMES[i]![lang], edges[i]! + 8, 44);
      g.font = "10px 'IBM Plex Mono', monospace";
    }
    g.strokeStyle = T.text;
    g.lineWidth = 1.5;
    for (const x of xs) {
      g.beginPath();
      g.moveTo(Math.round(x) + 0.5, 0);
      g.lineTo(Math.round(x) + 0.5, XH);
      g.stroke();
    }
  });
  const at = (e: React.PointerEvent) => {
    const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
    return ((e.clientX - r.left) / r.width) * XW;
  };
  const valueAt = (id: string, x: number) => {
    const d = defOf(kind, id);
    return unitToParam(d, paramToUnit(d, fOf(x * (EQ_W / XW))));
  };
  return (
    <div className="fxcurve fxcross">
      <canvas
        ref={canvas}
        style={{ width: XW, height: XH }}
        onPointerDown={(e) => {
          const x = at(e);
          let best = -1;
          let dist = 10;
          xs.forEach((cx, i) => {
            if (Math.abs(cx - x) < dist) (best = i), (dist = Math.abs(cx - x));
          });
          if (best < 0) return;
          e.currentTarget.setPointerCapture(e.pointerId);
          setDrag({ id: used[best]!, value: value(used[best]!) });
        }}
        onPointerMove={(e) => {
          if (!drag) return;
          const v = valueAt(drag.id, at(e));
          setDrag({ id: drag.id, value: v });
          onPreview({ [drag.id]: v });
        }}
        onPointerUp={() => {
          if (drag) onCommit({ [drag.id]: drag.value });
          setDrag(null);
        }}
      />
      {used.map((id, i) => (
        <span key={id} className="fxxval" style={{ left: `${(xs[i]! / XW) * 100}%` }}>
          <TypedValue def={defOf(kind, id)} value={value(id)} onCommit={(v) => onCommit({ [id]: v })} />
        </span>
      ))}
    </div>
  );
}

/** A small on/off button with a letter (S for solo, B for bypass), as on a console strip. */
function Letter({ on, letter, title, onClick }: { on: boolean; letter: string; title: string; onClick(): void }) {
  return (
    <button className={on ? "fxon on" : "fxon"} aria-pressed={on} title={title} onClick={onClick}>
      {letter}
    </button>
  );
}

/**
 * MA2: the multiband compressor. The spectrum with its crossovers above (how much each band reduces
 * now fills it); a column per band below with its reduction and its five values, solo and bypass.
 */
function MultibandView({ audio, id, params, onPreview, onCommit }: ViewProps & { audio: AudioLayer; id: string }) {
  const { t, lang } = useApp();
  const value = (k: string) => params[k] ?? defOf("multiband", k).default;
  const bands = value("band4") >= 0.5 ? 4 : 3;
  const reductions = useBandReductions(audio, id, bands);
  return (
    <div className="fxeq fxmb">
      <Crossovers kind="multiband" ids={["cross1", "cross2", "cross3"]} params={params} bands={bands} fill={(i) => (reductions[i] ?? 0) / 12} onPreview={onPreview} onCommit={onCommit} />
      <div className="fxbands" style={{ gridTemplateColumns: `repeat(${bands}, 1fr)` }}>
        {Array.from({ length: bands }, (_, i) => {
          const b = i + 1;
          const off = value(`off${b}`) >= 0.5;
          const db = reductions[i] ?? 0;
          return (
            <div key={b} className={`fxband fxmbband${off ? " off" : ""}`}>
              <div className="fxbandhead">
                <span className="fxbandname">{BAND_NAMES[i]![lang]}</span>
                <Letter on={value(`solo${b}`) >= 0.5} letter="S" title={t("fxSolo")} onClick={() => onCommit({ [`solo${b}`]: value(`solo${b}`) >= 0.5 ? 0 : 1 })} />
                <Letter on={off} letter="B" title={t("fxBandBypass")} onClick={() => onCommit({ [`off${b}`]: off ? 0 : 1 })} />
              </div>
              <div className="fxmbgr" title={`${t("fxReduction")}: ${db.toFixed(1)} dB`}>
                <div style={{ width: `${Math.min(1, db / 12) * 100}%` }} />
              </div>
              {["threshold", "ratio", "attack", "release", "gain"].map((k) => (
                <div key={k} className="fxmbrow">
                  <span className="fxlabel">{paramLabel({ ...defOf("multiband", `${k}${b}`), id: k === "gain" ? "makeup" : k }, lang).replace(/^(Low|Mid|High|Air) /, "")}</span>
                  <TypedValue def={defOf("multiband", `${k}${b}`)} value={value(`${k}${b}`)} onCommit={(v) => onCommit({ [`${k}${b}`]: v })} />
                </div>
              ))}
            </div>
          );
        })}
      </div>
      <div className="fxfoot">
        <ToggleRow def={defOf("multiband", "band4")} value={value("band4")} onCommit={(v) => onCommit({ band4: v })} />
        <ParamRow def={defOf("multiband", "output")} value={value("output")} onPreview={(v) => onPreview({ output: v })} onCommit={(v) => onCommit({ output: v })} />
      </div>
    </div>
  );
}

/** MA3: stereo width in three bands, and the lows summed to mono below a frequency. */
function WidthView({ params, onPreview, onCommit }: ViewProps) {
  const { lang } = useApp();
  const value = (k: string) => params[k] ?? defOf("width", k).default;
  const ids = ["widthLow", "widthMid", "widthHigh"];
  const mono = value("monoBelow") >= 0.5;
  return (
    <div className="fxeq fxwidth">
      <Crossovers kind="width" ids={["cross1", "cross2"]} params={params} bands={3} fill={(i) => value(ids[i]!) / 200} onPreview={onPreview} onCommit={onCommit} />
      <div className="fxbands" style={{ gridTemplateColumns: "repeat(3, 1fr)" }}>
        {ids.map((k, i) => {
          const d = defOf("width", k);
          return (
            <div key={k} className="fxband">
              <div className="fxbandhead">
                <span className="fxbandname">{BAND_NAMES[i]![lang]}</span>
                <TypedValue def={d} value={value(k)} onCommit={(v) => onCommit({ [k]: v })} />
              </div>
              <Fader className="fxfader" value={paramToUnit(d, value(k))} min={0} max={1} reset={paramToUnit(d, d.default)} label={BAND_NAMES[i]![lang]} valueText={paramText(d, value(k), lang)} onInput={(u) => onPreview({ [k]: unitToParam(d, u) })} onCommit={(u) => onCommit({ [k]: unitToParam(d, u) })} />
              <div className="fxscale">
                <span>mono</span>
                <span>100 %</span>
                <span>200 %</span>
              </div>
            </div>
          );
        })}
      </div>
      <div className="fxfoot">
        <ToggleRow def={defOf("width", "monoBelow")} value={value("monoBelow")} onCommit={(v) => onCommit({ monoBelow: v })} />
        <div className={mono ? "" : "fxdim"}>
          <ParamRow def={defOf("width", "monoFreq")} value={value("monoFreq")} onPreview={(v) => onPreview({ monoFreq: v })} onCommit={(v) => onCommit({ monoFreq: v })} />
        </div>
      </div>
    </div>
  );
}

const SC = 180;

/** The saturation's curve, input to output, as `saturate` in the engine draws it (for the window). */
export function saturationCurve(character: number, driveDb: number, x: number): number {
  const k = Math.pow(10, driveDb / 20);
  if (character < 0.5) return Math.tanh(k * x) / Math.tanh(k);
  // Tube: asymmetric, the positive half rounds sooner (even harmonics). 1 still gives 1.
  const pos = 1.25;
  const neg = 0.8;
  const y = x >= 0 ? Math.tanh(k * pos * x) / pos : Math.tanh(k * neg * x) / neg;
  return y / (Math.tanh(k * pos) / pos);
}

/** A choice as a segmented control (the saturation's character, the compressor's detector). */
function ChoiceRow({ def, value, onCommit }: { def: ParamDef; value: number; onCommit(v: number): void }) {
  const { lang } = useApp();
  return (
    <div className="fxrow">
      <span className="fxlabel">{paramLabel(def, lang)}</span>
      <span className="fxseg">
        {(def.choices ?? []).map((c, i) => (
          <button key={c.id} className={Math.round(value) === i ? "tgl on" : "tgl"} aria-pressed={Math.round(value) === i} onClick={() => onCommit(i)}>
            {lang === "es" ? c.es : c.en}
          </button>
        ))}
      </span>
    </div>
  );
}

/** MA4: saturation, tape or tube, with its curve; drive, tone, mix, output and auto gain. */
function SaturationView({ params, onPreview, onCommit }: ViewProps) {
  const { t, lang } = useApp();
  const canvas = useRef<HTMLCanvasElement>(null);
  const value = (k: string) => params[k] ?? defOf("saturation", k).default;
  const character = defOf("saturation", "character");
  useEffect(() => {
    const c = canvas.current;
    if (!c) return;
    const dpr = window.devicePixelRatio || 1;
    c.width = SC * dpr;
    c.height = SC * dpr;
    const g = c.getContext("2d")!;
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.clearRect(0, 0, SC, SC);
    g.strokeStyle = T.lineSoft;
    g.lineWidth = 1;
    g.beginPath();
    g.moveTo(SC / 2 + 0.5, 0);
    g.lineTo(SC / 2 + 0.5, SC);
    g.moveTo(0, SC / 2 + 0.5);
    g.lineTo(SC, SC / 2 + 0.5);
    g.stroke();
    g.strokeStyle = T.lineStrong;
    g.setLineDash([3, 3]);
    g.beginPath();
    g.moveTo(0, SC);
    g.lineTo(SC, 0);
    g.stroke();
    g.setLineDash([]);
    g.beginPath();
    for (let i = 0; i <= 120; i++) {
      const x = -1 + i / 60;
      const y = saturationCurve(value("character"), value("drive"), x);
      const px = ((x + 1) / 2) * SC;
      const py = SC - ((Math.max(-1.05, Math.min(1.05, y)) + 1) / 2) * SC;
      if (i === 0) g.moveTo(px, py);
      else g.lineTo(px, py);
    }
    g.strokeStyle = T.text;
    g.lineWidth = 1.75;
    g.stroke();
  });
  return (
    <div className="fxdyn sat">
      <div className="fxgraph">
        <canvas ref={canvas} style={{ width: SC, height: SC }} aria-hidden="true" />
        <div className="fxaxes">
          <span>{t("fxIn")} →</span>
          <span>↑ {t("fxOut")}</span>
        </div>
      </div>
      <div className="fxrows">
        <div className="fxrow">
          <span className="fxlabel">{paramLabel(character, lang)}</span>
          <span className="fxseg">
            {(character.choices ?? []).map((c, i) => (
              <button key={c.id} className={Math.round(value("character")) === i ? "tgl on" : "tgl"} aria-pressed={Math.round(value("character")) === i} onClick={() => onCommit({ character: i })}>
                {lang === "es" ? c.es : c.en}
              </button>
            ))}
          </span>
        </div>
        {["drive", "tone", "mix", "output"].map((k) => (
          <ParamRow key={k} def={defOf("saturation", k)} value={value(k)} onPreview={(v) => onPreview({ [k]: v })} onCommit={(v) => onCommit({ [k]: v })} />
        ))}
        <ToggleRow def={defOf("saturation", "autoGain")} value={value("autoGain")} onCommit={(v) => onCommit({ autoGain: v })} />
      </div>
    </div>
  );
}
