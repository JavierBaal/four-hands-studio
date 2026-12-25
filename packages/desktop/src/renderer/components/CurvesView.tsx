/**
 * The inside of the window of «Curves» (FX4, sketch approved on 25/12/2026; docs/design.md, "The
 * Curves window"): a card per curve, the one being drawn with its tools, the bands it acts on (FX5,
 * two sketches approved the same day) and its parameters.
 *
 * What each gesture does to the points is in roll/curve-edit.ts; the sound behind the curve comes
 * from the engine while the window is open (roll/curve-scope.ts). Every gesture is heard as it goes
 * and is one undo step when it ends.
 */
import { useEffect, useMemo, useRef, useState } from "react";
import {
  CURVE_LENGTHS,
  CURVE_MODULES,
  CURVE_SHAPES,
  CURVE_TOP,
  bandsIndex,
  bandsOf,
  curveAt,
  curveEase,
  curvePlace,
  curvePreset,
  curvePresets,
  isBent,
  isCentred,
  isCounted,
  paramDefs,
  paramText,
  parseParamValue,
  type CurveModule,
  type CurvePoint,
  type CurveShape,
  type Insert,
  type ParamDef,
} from "@fourhands/core";
import type { Strings } from "../../shared/i18n.js";
import type { AudioLayer } from "../audio-layer.js";
import { useActions, useApp, useSong } from "../context.js";
import { addPoint, bendBy, bendPlace, flipHorizontal, flipVertical, movePoint, paintCell, parsePlace, removePoint, setAmount, setShape, snapTo, twice } from "../roll/curve-edit.js";
import { CurveScope } from "../roll/curve-scope.js";
import { T } from "../theme.js";
import { ParamRow } from "./EffectWindow.js";
import { ArrowToolIcon, EraserIcon, FlipHorizontalIcon, FlipVerticalIcon, PencilIcon } from "./Icons.js";
import { InlineEdit } from "./InlineEdit.js";
import { BandStrip } from "./BandStrip.js";

const W = 760;
const H = 248;
/** The labels of the values on the left; the beats below. */
const LEFT = 58;
const RIGHT = 12;
const TOP = 14;
const BOTTOM = 24;
const GRIDS = [4, 6, 8, 12, 16, 32];
/** One column of sound every two pixels. */
const BINS = Math.floor((W - LEFT - RIGHT) / 2);

type UiKey = keyof Strings;
type Tool = "arrow" | "pencil" | "eraser";
const NAMES: Record<CurveModule, UiKey> = { time: "fxCurvesTime", bits: "fxCurvesBits", distortion: "fxCurvesDistortion", filter: "fxCurvesFilter", noise: "fxCurvesNoise", volume: "fxCurvesVolume", width: "fxCurvesWidth", pan: "fxCurvesPan" };
const SHAPE_NAMES: Record<CurveShape, UiKey> = { line: "shapeLine", curve: "shapeCurve", s: "shapeS", sine: "shapeSine", hold: "shapeHold", pulse: "shapePulse", wave: "shapeWave", stairs: "shapeStairs" };

type Drag = { kind: "point" } | { kind: "bend"; index: number; y: number; start: number } | { kind: "paint" } | { kind: "erase" };
type Hit = { kind: "point" | "bend"; index: number } | null;

const def = (id: string): ParamDef => paramDefs("curves").find((d) => d.id === id)!;
const capital = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/** "1/8 con puntillo", "2 compases": the length of a curve, short. */
function lengthName(index: number, lang: "es" | "en"): string {
  const l = CURVE_LENGTHS[Math.max(0, Math.min(CURVE_LENGTHS.length - 1, Math.round(index)))]!;
  if (l.bars) return l[lang];
  return l.id.replace(/T$/, lang === "es" ? " tresillo" : " triplet").replace(/D$/, lang === "es" ? " con puntillo" : " dotted");
}

/** The line of a curve as an SVG path. */
function pathOf(points: readonly CurvePoint[], top: number, w: number, h: number): string {
  let d = "";
  for (let i = 0; i <= w * 2; i++) {
    const x = i / (w * 2);
    d += `${i ? "L" : "M"}${(x * w).toFixed(1)} ${((1 - curveAt(points, x, x === 1) / top) * (h - 4) + 2).toFixed(1)}`;
  }
  return d;
}

function MiniCurve({ points, module, w, h }: { points: readonly CurvePoint[]; module: CurveModule; w: number; h: number }) {
  return (
    <svg className="cvmini" viewBox={`0 0 ${w} ${h}`} preserveAspectRatio="none" aria-hidden="true">
      <path d={pathOf(points, CURVE_TOP[module], w, h)} fill="none" stroke="currentColor" strokeWidth="1.5" vectorEffect="non-scaling-stroke" />
    </svg>
  );
}

function ShapeIcon({ shape }: { shape: CurveShape }) {
  let d = "";
  for (let i = 0; i <= 44; i++) {
    const t = i / 44;
    const v = i === 44 && shape === "hold" ? 1 : curveEase(shape, isCounted(shape) ? 3 : 40, i === 44 ? 0.9999 : t);
    d += `${i ? "L" : "M"}${(2 + t * 18).toFixed(1)} ${(13 - v * 10).toFixed(1)}`;
  }
  return (
    <svg width="22" height="16" viewBox="0 0 22 16" aria-hidden="true">
      <path d={d} fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round" />
    </svg>
  );
}

/** How each character bends a wave: what comes in across, what leaves up. */
function BendIcon({ type }: { type: number }) {
  const bend = [(u: number) => Math.tanh(u * 2.4), (u: number) => Math.max(-1, Math.min(1, u * 1.9)), (u: number) => Math.sin(u * 2.6 * (Math.PI / 2)), (u: number) => Math.tanh(Math.abs(u) * 3)][type]!;
  let d = "";
  for (let i = 0; i <= 36; i++) d += `${i ? "L" : "M"}${(1 + i * 0.5).toFixed(1)} ${(7 - bend(i / 18 - 1) * 5.2).toFixed(1)}`;
  return (
    <svg width="20" height="14" viewBox="0 0 20 14" aria-hidden="true">
      <path d={d} fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinejoin="round" />
    </svg>
  );
}

/** A value of the point that is typed with a click; unreadable, it stays as it was. */
function Typed({ text, edit, title, onText }: { text: string; edit: string; title: string; onText(text: string): void }) {
  const [open, setOpen] = useState(false);
  if (open)
    return (
      <InlineEdit
        className="fxval"
        value={edit}
        maxLength={12}
        title={title}
        onCommit={(v) => {
          setOpen(false);
          onText(v);
        }}
        onCancel={() => setOpen(false)}
      />
    );
  return (
    <button className="fxval" title={title} onClick={() => setOpen(true)}>
      {text}
    </button>
  );
}

export function CurvesView({
  audio,
  insert,
  params,
  color,
  onPreview,
  onCommit,
}: {
  audio: AudioLayer;
  insert: Insert;
  params: Record<string, number>;
  color: string;
  onPreview(p: Record<string, number>): void;
  onCommit(p: Record<string, number>): void;
}) {
  const { t, lang } = useApp();
  const actions = useActions();
  const song = useSong();
  // It opens on the first curve there is, the volume if there is none.
  const [module, setModule] = useState<CurveModule>(() => CURVE_MODULES.find((m) => insert.curves?.[m]) ?? "volume");
  const [tool, setTool] = useState<Tool>("arrow");
  const [grid, setGrid] = useState(8);
  const [selected, setSelected] = useState(0);
  const [menu, setMenu] = useState(false);
  // While a gesture goes on, the curve as it is being left; the song's otherwise.
  const [draft, setDraft] = useState<CurvePoint[] | null>(null);
  const drag = useRef<Drag | null>(null);
  const hover = useRef<Hit>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const body = useRef<HTMLDivElement>(null);
  const scope = useMemo(() => new CurveScope(BINS), []);

  const value = (id: string) => params[id] ?? def(id).default;
  const top = CURVE_TOP[module];
  const points = draft ?? insert.curves?.[module] ?? null;
  const index = points ? Math.min(selected, points.length - 1) : 0;
  const point = points?.[index];
  const every = value(`${module}Every`);

  const commit = (next: CurvePoint[] | null, select?: number) => {
    setDraft(null);
    if (select !== undefined) setSelected(select);
    actions.setEffectCurve(insert.id, module, next);
  };
  const live = (next: CurvePoint[]) => {
    setDraft(next);
    actions.previewEffectCurve(insert.id, module, next);
  };

  // --- Values as text -------------------------------------------------------------------------

  const hz = (y: number) => value("filterFrom") * (value("filterTo") / value("filterFrom")) ** y;
  const valueText = (y: number): string => {
    if (module === "filter") return paramText(def("filterFrom"), hz(y), lang);
    if (module === "distortion") return paramText(def("distortionDrive"), y * value("distortionDrive"), lang);
    if (module === "width") return `${Math.round(y * 200)} %`;
    if (module === "pan") return Math.abs(y - 0.5) < 0.0025 ? t("fxCurvesCentre") : `${t(y < 0.5 ? "fxCurvesLeft" : "fxCurvesRight")} ${Math.round(Math.abs(y - 0.5) * 200)} %`;
    return `${Math.round(y * 100)} %`;
  };
  /** What the field starts with when a value is typed: the pan, from -100 (left) to 100 (right). */
  const valueEdit = (y: number) => (module === "pan" ? String(Math.round((y - 0.5) * 200)) : valueText(y).replace(/ (%|Hz|dB)$/, ""));
  const placeText = (x: number) => (lang === "es" ? curvePlace(Math.round(x * 1e6) / 1e6).replace(".", ",") : curvePlace(Math.round(x * 1e6) / 1e6));
  const typeValue = (text: string) => {
    if (!points || !point) return;
    let y: number;
    if (module === "filter") {
      const f = parseParamValue(def("filterFrom"), text);
      const reach = Math.log(value("filterTo") / value("filterFrom"));
      if (f === null || !reach) return;
      y = Math.log(f / value("filterFrom")) / reach;
    } else if (module === "distortion") {
      const push = parseParamValue(def("distortionDrive"), text);
      if (push === null || !value("distortionDrive")) return;
      y = push / value("distortionDrive");
    } else {
      const m = /^\s*([-−]?\d+(?:[.,]\d+)?)\s*%?\s*$/.exec(text);
      if (!m) return;
      const n = Number(m[1]!.replace(",", ".").replace("−", "-"));
      y = module === "pan" ? 0.5 + n / 200 : module === "width" ? n / 200 : n / 100;
    }
    commit(movePoint(points, index, point.x, Math.max(0, Math.min(top, y))));
  };

  // --- Drawing --------------------------------------------------------------------------------

  const px = (x: number) => LEFT + x * (W - LEFT - RIGHT);
  const py = (y: number) => H - BOTTOM - (y / top) * (H - BOTTOM - TOP);
  const toX = (v: number) => Math.max(0, Math.min(1, (v - LEFT) / (W - LEFT - RIGHT)));
  const toY = (v: number) => Math.max(0, Math.min(top, ((H - BOTTOM - v) / (H - BOTTOM - TOP)) * top));

  /** The beats of the curve, or parts of it when it is shorter than one. */
  const beats = (): Array<[number, string]> => {
    const { numerator, denominator } = song.meter;
    const beat = 4 / denominator;
    const l = CURVE_LENGTHS[Math.round(every)]!;
    const n = l.bars ? l.bars * numerator : l.beats! / beat;
    if (l.bars && l.bars > 2) return Array.from({ length: l.bars }, (_, i) => [i / l.bars!, String(i + 1)]);
    if (n > 1) return Array.from({ length: Math.ceil(n - 1e-9) }, (_, i) => [i / n, l.bars === 2 ? `${Math.floor(i / numerator) + 1}.${(i % numerator) + 1}` : String(i + 1)]);
    return [[0, "0"], [0.25, "1/4"], [0.5, "1/2"], [0.75, "3/4"]];
  };

  const draw = () => {
    const c = canvas.current;
    if (!c || !points) return;
    const dpr = window.devicePixelRatio || 1;
    if (c.width !== W * dpr) {
      c.width = W * dpr;
      c.height = H * dpr;
    }
    const g = c.getContext("2d")!;
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.clearRect(0, 0, W, H);
    g.lineWidth = 1;
    const x0 = px(0);
    const x1 = px(1);
    for (let i = 0; i <= grid; i++) {
      g.strokeStyle = Number.isInteger((i * 4) / grid) ? T.lineControl : T.bgControl;
      g.beginPath();
      g.moveTo(Math.round(px(i / grid)) + 0.5, 8);
      g.lineTo(Math.round(px(i / grid)) + 0.5, H - 22);
      g.stroke();
    }
    g.strokeStyle = T.lineSoft;
    for (const v of [0, 0.5, 1]) {
      const y = Math.round(py(v * top)) + 0.5;
      g.beginPath();
      g.moveTo(x0, y);
      g.lineTo(x1, y);
      g.stroke();
    }
    // What comes in, grey; what leaves, in the track's colour. On a square root scale, so what is
    // quiet can be seen too.
    const middle = (py(0) + py(top)) / 2;
    const tall = (H - 60) / 2;
    const wide = (x1 - x0) / BINS;
    const wave = (over: Float32Array, under: Float32Array, style: string, alpha: number) => {
      g.fillStyle = style;
      g.globalAlpha = alpha;
      for (let i = 0; i < BINS; i++) {
        const up = Math.min(1, Math.sqrt(over[i]!)) * tall;
        const down = Math.min(1, Math.sqrt(under[i]!)) * tall;
        if (up + down > 0) g.fillRect(x0 + i * wide, middle - up, wide - 0.3, up + down);
      }
      g.globalAlpha = 1;
    };
    wave(scope.came, scope.came, T.text2, 0.1);
    wave(scope.over, scope.under, color, 0.3);
    g.font = "10px 'IBM Plex Mono', monospace";
    g.fillStyle = T.text2;
    g.textAlign = "right";
    // On the axis, no more digits than it needs: "+24 dB", "3,8 kHz".
    const short = (text: string) => text.replace(/([.,]\d)\d+(?= kHz)/, "$1").replace(/[.,]0(?= )/, "");
    const ends: Partial<Record<CurveModule, Array<UiKey | null>>> = {
      bits: ["fxCurvesClean", null, "fxCurvesBroken"],
      distortion: ["fxCurvesClean", null, null],
      noise: ["fxCurvesNothing", null, null],
      width: ["fxCurvesMono", "fxCurvesNormal", "fxCurvesWide"],
      pan: ["fxCurvesLeft", "fxCurvesCentre", "fxCurvesRight"],
    };
    const axis = module === "time" ? [t("fxCurvesNow"), t("fxCurvesBack", { n: "1" }), t("fxCurvesBack", { n: "2" })] : [0, 0.5, 1].map((v, i) => (ends[module]?.[i] ? t(ends[module]![i]!) : short(valueText(v))));
    axis.forEach((text, i) => g.fillText(text, x0 - 10, py((i / 2) * top) + 3.5));
    g.textAlign = "left";
    for (const [x, text] of beats()) g.fillText(text, px(x) + 3, H - 8);
    // The curve.
    g.beginPath();
    const steps = Math.round(x1 - x0) * 2;
    for (let i = 0; i <= steps; i++) {
      const x = i / steps;
      g.lineTo(px(x), py(curveAt(points, x, i === steps)));
    }
    g.strokeStyle = T.text;
    g.lineWidth = 1.75;
    g.stroke();
    points.forEach((_, i) => {
      const at = bendPlace(points, i);
      if (!at) return;
      const hot = hover.current?.kind === "bend" && hover.current.index === i;
      g.beginPath();
      g.arc(px(at.x), py(at.y), hot ? 5 : 3.5, 0, Math.PI * 2);
      g.fillStyle = T.bgCard;
      g.fill();
      g.strokeStyle = T.text2;
      g.lineWidth = 1.5;
      g.stroke();
    });
    points.forEach((p, i) => {
      g.beginPath();
      g.arc(px(p.x), py(p.y), i === index ? 7 : 5.5, 0, Math.PI * 2);
      g.fillStyle = i === index ? T.text : T.bgControlOn;
      g.fill();
      g.strokeStyle = T.text;
      g.lineWidth = 1.5;
      g.stroke();
    });
    if (scope.place >= 0) {
      const x = px(scope.place);
      g.strokeStyle = T.playhead;
      g.lineWidth = 1;
      g.globalAlpha = 0.8;
      g.beginPath();
      g.moveTo(x, 8);
      g.lineTo(x, H - 22);
      g.stroke();
      g.globalAlpha = 1;
      g.fillStyle = color;
      g.beginPath();
      g.arc(x, py(curveAt(points, scope.place)), 4, 0, Math.PI * 2);
      g.fill();
    }
    if (drag.current?.kind === "point" && point) {
      const text = `${placeText(point.x)} · ${valueText(point.y)}`;
      g.font = "11px 'IBM Plex Mono', monospace";
      const w = g.measureText(text).width + 12;
      const bx = Math.min(px(point.x) + 12, W - w - 6);
      const by = Math.max(8, py(point.y) - 28);
      g.fillStyle = T.bgControl;
      g.strokeStyle = T.lineStrong;
      g.lineWidth = 1;
      g.beginPath();
      g.roundRect(bx, by, w, 20, 5);
      g.fill();
      g.stroke();
      g.fillStyle = T.text;
      g.fillText(text, bx + 6, by + 14);
    }
  };
  useEffect(draw);

  // The sound behind it: asked for while the window is open, drawn at the screen's pace.
  const now = useRef({ draw, module, drawn: !!points });
  now.current = { draw, module, drawn: !!points };
  useEffect(() => {
    scope.clear();
    now.current.draw();
  }, [module, every, insert.id, insert.sidechain?.from, points === null]);
  useEffect(() => {
    let busy = false;
    let frame = 0;
    let last = 0;
    let quiet = 0;
    const paint = (time: number) => {
      const going = scope.advance(Math.min(0.25, (time - last) / 1000), now.current.module);
      last = time;
      quiet = going ? 0 : quiet + 1;
      // Nothing has come for a while: the song stopped.
      if (quiet > 20) scope.rest();
      now.current.draw();
      frame = quiet > 20 ? 0 : requestAnimationFrame(paint);
    };
    const timer = setInterval(() => {
      if (busy || !now.current.drawn) return;
      busy = true;
      void audio
        .curveSlices(insert.id)
        .then((news) => {
          if (!news?.slices.length) return;
          scope.take(news);
          if (!frame) {
            quiet = 0;
            last = performance.now();
            frame = requestAnimationFrame(paint);
          }
        })
        .finally(() => (busy = false));
    }, 33);
    return () => {
      clearInterval(timer);
      cancelAnimationFrame(frame);
    };
  }, [audio, insert.id]);

  // --- Gestures -------------------------------------------------------------------------------

  const place = (e: React.PointerEvent) => {
    const r = canvas.current!.getBoundingClientRect();
    return { x: ((e.clientX - r.left) * W) / r.width, y: ((e.clientY - r.top) * H) / r.height };
  };
  const hit = (q: { x: number; y: number }): Hit => {
    let best: Hit = null;
    let near = 14;
    points?.forEach((p, i) => {
      const d = Math.hypot(px(p.x) - q.x, py(p.y) - q.y);
      if (d < near) {
        near = d;
        best = { kind: "point", index: i };
      }
    });
    if (best) return best;
    points?.forEach((_, i) => {
      const at = bendPlace(points, i);
      if (at && Math.hypot(px(at.x) - q.x, py(at.y) - q.y) < 11) best = { kind: "bend", index: i };
    });
    return best;
  };
  /** A height as it is dragged: whole hundredths, and the middle draws it in where it means something. */
  const heightAt = (e: React.PointerEvent, q: { y: number }) => {
    const y = toY(q.y);
    return e.altKey ? y : isCentred(module) && Math.abs(y - 0.5) < 0.03 ? 0.5 : Math.round(y * 100) / 100;
  };
  const toolNow = (e: React.PointerEvent): Tool => (e.ctrlKey || e.metaKey ? "pencil" : tool);
  const paint = (from: CurvePoint[], q: { x: number; y: number }) => {
    const cell = Math.min(grid - 1, Math.floor(toX(q.x) * grid));
    const painted = paintCell(from, grid, cell, Math.round(toY(q.y) * 20) / 20);
    if (!painted) return;
    setSelected(painted.index);
    live(painted.points);
  };
  const erase = (from: CurvePoint[], i: number) => {
    const next = removePoint(from, i);
    setSelected(Math.min(i, next.length - 1));
    live(next);
  };
  const down = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (!points || e.button !== 0) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    const q = place(e);
    const h = hit(q);
    const now = toolNow(e);
    const start = [...points];
    if (now === "eraser") {
      drag.current = { kind: "erase" };
      if (h?.kind === "point") erase(start, h.index);
      else setDraft(start);
    } else if (now === "pencil") {
      drag.current = { kind: "paint" };
      paint(start, q);
    } else if (h?.kind === "bend") {
      setSelected(h.index);
      drag.current = { kind: "bend", index: h.index, y: q.y, start: points[h.index]!.amount ?? 0 };
      setDraft(start);
    } else if (h) {
      setSelected(h.index);
      drag.current = { kind: "point" };
      setDraft(start);
    } else {
      const x = e.altKey ? toX(q.x) : snapTo(toX(q.x), grid);
      const added = addPoint(points, x, heightAt(e, q));
      if (!added) return;
      setSelected(added.index);
      drag.current = { kind: "point" };
      live(added.points);
    }
  };
  const move = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const q = place(e);
    const d = drag.current;
    if (!d) {
      const h = hit(q);
      const now = toolNow(e);
      e.currentTarget.style.cursor = now !== "arrow" ? "crosshair" : h?.kind === "bend" ? "ns-resize" : h ? "grab" : "copy";
      if (h?.kind !== hover.current?.kind || h?.index !== hover.current?.index) {
        hover.current = h;
        draw();
      }
      return;
    }
    if (!draft) return;
    if (d.kind === "paint") paint(draft, q);
    else if (d.kind === "erase") {
      const h = hit(q);
      if (h?.kind === "point") erase(draft, h.index);
    } else if (d.kind === "bend") live(bendBy(draft, d.index, d.start, d.y - q.y));
    else live(movePoint(draft, index, e.altKey ? toX(q.x) : snapTo(toX(q.x), grid), heightAt(e, q)));
  };
  const up = () => {
    if (!drag.current) return;
    drag.current = null;
    if (draft) commit(draft);
  };

  // 1, 2 and 3 and Supr are this window's while the last click was in it; the piano roll's if not.
  const keys = useRef<(e: KeyboardEvent) => boolean>(() => false);
  keys.current = (e) => {
    if (menu && e.key === "Escape") return setMenu(false), true;
    if (e.ctrlKey || e.metaKey || e.altKey) return false;
    const chosen = ({ Digit1: "arrow", Numpad1: "arrow", Digit2: "pencil", Numpad2: "pencil", Digit3: "eraser", Numpad3: "eraser" } as Record<string, Tool>)[e.code];
    if (chosen) return setTool(chosen), true;
    if (e.key === "Delete" || e.key === "Backspace") {
      if (points && !drag.current) commit(removePoint(points, index), Math.max(0, Math.min(index, points.length - 2)));
      return true;
    }
    return false;
  };
  useEffect(() => {
    let mine = false;
    const pressed = (e: PointerEvent) => {
      mine = !!body.current?.closest(".fxwin")?.contains(e.target as Node);
      if (!(e.target as HTMLElement).closest(".cvmenu, .cvready")) setMenu(false);
    };
    const key = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement | null)?.tagName ?? "";
      if (!mine || /^(INPUT|SELECT|TEXTAREA)$/.test(tag) || !keys.current(e)) return;
      e.preventDefault();
      e.stopImmediatePropagation();
    };
    window.addEventListener("pointerdown", pressed, true);
    window.addEventListener("keydown", key, true);
    return () => {
      window.removeEventListener("pointerdown", pressed, true);
      window.removeEventListener("keydown", key, true);
    };
  }, []);

  // --- The window -----------------------------------------------------------------------------

  const ready = curvePresets(module, lang);
  const toolButton = (id: Tool, name: string, key: string, icon: React.ReactNode) => (
    <button className={tool === id ? "cvtool on" : "cvtool"} aria-pressed={tool === id} aria-label={name} title={`${name} (${key})`} onClick={() => setTool(id)}>
      {icon}
      <kbd>{key}</kbd>
    </button>
  );
  const row = (id: string, label: UiKey) => <ParamRow def={def(id)} label={t(label)} value={value(id)} onPreview={(v) => onPreview({ [id]: v })} onCommit={(v) => onCommit({ [id]: v })} />;
  // What follows the last point is the first one of the next time; at the very end, there is no way.
  const goes = !!points && !!point && (index < points.length - 1 || point.x < 1);
  const shape: CurveShape = point?.shape ?? "line";
  return (
    <div className="fxcurves" ref={body} style={{ ["--strip" as string]: color }}>
      <div className="cvmods">
        {CURVE_MODULES.map((m) => {
          const drawn = m === module ? points : insert.curves?.[m];
          return (
            <button key={m} className={`cvmod${m === module ? " on" : ""}${drawn ? "" : " none"}`} aria-pressed={m === module} onClick={() => (setDraft(null), setModule(m), setSelected(0), setMenu(false))}>
              <b>{t(NAMES[m])}</b>
              {drawn ? <MiniCurve points={drawn} module={m} w={200} h={24} /> : <i />}
              <span>{drawn ? lengthName(value(`${m}Every`), lang) : t("fxCurvesAdd")}</span>
            </button>
          );
        })}
      </div>
      <div className="cvrow tools">
        {points && (
          <>
            {toolButton("arrow", t("arrow"), "1", <ArrowToolIcon />)}
            {toolButton("pencil", t("pencil"), "2", <PencilIcon />)}
            {toolButton("eraser", t("eraser"), "3", <EraserIcon />)}
            <label className="cvsel">
              <span className="fxlabel">{t("fxCurvesLength")}</span>
              <select value={Math.round(every)} onChange={(e) => onCommit({ [`${module}Every`]: Number(e.target.value) })}>
                {(def(`${module}Every`).choices ?? []).map((l, i) => (
                  <option key={l.id} value={i}>
                    {lengthName(i, lang)}
                  </option>
                ))}
              </select>
            </label>
            <label className="cvsel">
              <span className="fxlabel">{t("fxCurvesGrid")}</span>
              <select value={grid} onChange={(e) => setGrid(Number(e.target.value))}>
                {GRIDS.map((n) => (
                  <option key={n} value={n}>
                    {t("fxCurvesParts", { n: String(n) })}
                  </option>
                ))}
              </select>
            </label>
            <span className="cvgap" />
            <button className="cvtool" aria-label={t("fxCurvesFlipH")} title={t("fxCurvesFlipH")} onClick={() => commit(flipHorizontal(points), 0)}>
              <FlipHorizontalIcon />
            </button>
            <button className="cvtool" aria-label={t("fxCurvesFlipV")} title={t("fxCurvesFlipV")} onClick={() => commit(flipVertical(points, top))}>
              <FlipVerticalIcon />
            </button>
            <button
              className="cvtool"
              title={t("fxCurvesTwice")}
              aria-label={t("fxCurvesTwice")}
              disabled={twice(points) === null}
              onClick={() => {
                const two = twice(points);
                if (two) commit(two, 0);
              }}
            >
              ×2
            </button>
            <button className="cvtool cvready" title={t("fxCurvesReady")} aria-haspopup="menu" aria-expanded={menu} onClick={() => setMenu(!menu)}>
              <span>{capital(curvePreset(module, points, lang) ?? t("fxCurvesOwn"))}</span> ▾
            </button>
            {menu && (
              <div className="cvmenu" role="menu">
                {ready.map((p) => (
                  <button key={p.name} role="menuitem" onClick={() => (setMenu(false), commit(p.points, 0))}>
                    <MiniCurve points={p.points} module={module} w={52} h={22} />
                    {capital(p.name)}
                  </button>
                ))}
                <hr />
                <button role="menuitem" onClick={() => (setMenu(false), commit(null, 0))}>
                  <i />
                  {t("fxCurvesRemove")}
                </button>
              </div>
            )}
          </>
        )}
      </div>
      <div className="cved">
        {points ? (
          <canvas ref={canvas} style={{ width: W, height: H }} aria-label={t("fxCurvesDraw", { module: t(NAMES[module]) })} onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={up} />
        ) : (
          <div className="cvnone">
            <span>{t("fxCurvesNone", { module: t(NAMES[module]) })}</span>
            <div className="cvrow">
              {ready.slice(0, 4).map((p) => (
                <button key={p.name} className="cvtool" onClick={() => commit(p.points, 0)}>
                  {capital(p.name)}
                </button>
              ))}
            </div>
          </div>
        )}
      </div>
      <div className="cvrow point">
        {points && point && (
          <>
            <span className="fxlabel">{t("fxCurvesPoint")}</span>
            <Typed
              key={`x${index}`}
              text={placeText(point.x)}
              edit={placeText(point.x)}
              title={t("fxCurvesPlace")}
              onText={(text) => {
                const x = parsePlace(text);
                if (x !== null) commit(movePoint(points, index, x, point.y));
              }}
            />
            <Typed key={`y${index}`} text={valueText(point.y)} edit={valueEdit(point.y)} title={t("fxCurvesValue")} onText={typeValue} />
            <span className="fxlabel cvnext">{t("fxCurvesNext")}</span>
            {CURVE_SHAPES.map((s) => (
              <button key={s} className={goes && shape === s ? "tgl on" : "tgl"} aria-pressed={goes && shape === s} aria-label={t(SHAPE_NAMES[s])} title={t(SHAPE_NAMES[s])} disabled={!goes} onClick={() => commit(setShape(points, index, s))}>
                <ShapeIcon shape={s} />
              </button>
            ))}
            {goes && (isBent(shape) || isCounted(shape)) && (
              <>
                <span className="fxlabel cvnext">{t(isCounted(shape) ? "fxCurvesTimes" : "fxCurvesBend")}</span>
                <Typed
                  key={`a${index}`}
                  text={String(point.amount ?? 0).replace(".", lang === "es" ? "," : ".")}
                  edit={String(point.amount ?? 0)}
                  title={t(isCounted(shape) ? "fxCurvesTimes" : "fxCurvesBend")}
                  onText={(text) => {
                    const v = Number(text.trim().replace(",", ".").replace("−", "-"));
                    if (text.trim() && Number.isFinite(v)) commit(setAmount(points, index, v));
                  }}
                />
              </>
            )}
          </>
        )}
      </div>
      {points ? <BandStrip hears={module === "noise"} on={bandsOf(value(`${module}Bands`))} cuts={[value("cross1"), value("cross2")]} onToggle={(on) => onCommit({ [`${module}Bands`]: bandsIndex(on) })} onPreview={onPreview} onCommit={onCommit} /> : <div className="cvbands" />}
      <div className="cvpars">
        {points && row(`${module}Amount`, "fxCurvesAmount")}
        {points && module === "bits" && (
          <>
            {row("bitsRate", "fxCurvesRate")}
            {row("bitsDepth", "fxCurvesDepth")}
          </>
        )}
        {points && module === "noise" && (
          <>
            {row("noiseFrom", "fxCurvesLow")}
            {row("noiseTo", "fxCurvesHigh")}
            <div className="fxrow kind wide">
              <span className="fxlabel">{t("fxCurvesFollows")}</span>
              <span className="fxseg">
                {(["fxCurvesHits", "fxCurvesLevel"] as const).map((k, i) => (
                  <button key={k} className={Math.round(value("noiseFollows")) === i ? "tgl on" : "tgl"} aria-pressed={Math.round(value("noiseFollows")) === i} onClick={() => onCommit({ noiseFollows: i })}>
                    {t(k)}
                  </button>
                ))}
              </span>
            </div>
          </>
        )}
        {points && module === "distortion" && (
          <>
            {row("distortionDrive", "fxCurvesDrive")}
            {row("distortionTone", "fxCurvesTone")}
            <div className="fxrow kind wide">
              <span className="fxlabel">{t("fxCurvesCharacter")}</span>
              <span className="fxseg">
                {(["fxCurvesSoft", "fxCurvesHard", "fxCurvesFold", "fxCurvesRectify"] as const).map((k, i) => (
                  <button key={k} className={Math.round(value("distortionType")) === i ? "tgl on" : "tgl"} aria-pressed={Math.round(value("distortionType")) === i} onClick={() => onCommit({ distortionType: i })}>
                    <BendIcon type={i} />
                    {t(k)}
                  </button>
                ))}
              </span>
            </div>
          </>
        )}
        {points && module === "filter" && (
          <>
            {row("filterFrom", "fxCurvesLow")}
            {row("filterTo", "fxCurvesHigh")}
            {row("filterResonance", "fxCurvesResonance")}
            {row("filterDrive", "fxCurvesDrive")}
            <div className="fxrow kind">
              <span className="fxlabel">{t("fxCurvesType")}</span>
              <span className="fxseg">
                {(["fxCurvesTypeLow", "fxCurvesTypeHigh", "fxCurvesTypeBand"] as const).map((k, i) => (
                  <button key={k} className={Math.round(value("filterType")) === i ? "tgl on" : "tgl"} aria-pressed={Math.round(value("filterType")) === i} onClick={() => onCommit({ filterType: i })}>
                    {t(k)}
                  </button>
                ))}
              </span>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
