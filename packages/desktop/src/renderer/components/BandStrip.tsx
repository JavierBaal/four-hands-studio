/**
 * The bands a curve acts on (FX5; docs/design.md, "Curves window"): the lows, the mids and the highs
 * along the frequencies, lit in the track's colour where the curve acts. A click turns one on or
 * off; the two cuts are dragged, or typed with a click. For the noise they are the bands it listens to.
 */
import { useRef, useState } from "react";
import { paramDefs, paramText, parseParamValue } from "@fourhands/core";
import { useApp } from "../context.js";
import { InlineEdit } from "./InlineEdit.js";

const CUTS = ["cross1", "cross2"] as const;
const def = (id: string) => paramDefs("curves").find((d) => d.id === id)!;
/** From 20 Hz to 20 kHz, 0 to 1. */
const placeOf = (hz: number) => Math.log(hz / 20) / Math.log(1000);
const hzAt = (x: number) => 20 * 1000 ** Math.max(0, Math.min(1, x));
/** What a cut can be next to the other: they never cross (the engine keeps them apart too). */
function cutAt(i: 0 | 1, hz: number, cuts: readonly [number, number]): number {
  const { min, max } = def(CUTS[i]);
  const kept = i === 0 ? Math.min(hz, cuts[1] / 1.5) : Math.max(hz, cuts[0] * 1.5);
  const inside = Math.max(min, Math.min(max, kept));
  return inside < 1000 ? Math.round(inside) : Math.round(inside / 10) * 10;
}

export function BandStrip({ hears = false, on, cuts, onToggle, onPreview, onCommit }: { hears?: boolean; on: readonly boolean[]; cuts: readonly [number, number]; onToggle(on: boolean[]): void; onPreview(p: Record<string, number>): void; onCommit(p: Record<string, number>): void }) {
  const { t, lang } = useApp();
  const strip = useRef<HTMLDivElement>(null);
  const drag = useRef<{ x: number; from: number; moved: boolean; hz: number } | null>(null);
  const [typing, setTyping] = useState<0 | 1 | null>(null);
  const names = [t("fxCurvesLows"), t("fxCurvesMids"), t("fxCurvesHighs")];
  const edges = [0, placeOf(cuts[0]), placeOf(cuts[1]), 1];
  const toggle = (i: number) => {
    const next = on.map((x, k) => (k === i ? !x : x));
    // A curve that acts nowhere is no use: turning the last one off turns them all on.
    onToggle(next.some(Boolean) ? next : [true, true, true]);
  };
  return (
    <div className="cvbands">
      <span className="fxlabel">{t(hears ? "fxCurvesHears" : "fxCurvesActs")}</span>
      <div className="cvzones" ref={strip} title={t(hears ? "fxCurvesHearsHint" : "fxCurvesActsHint")}>
        {names.map((name, i) => (
          <button key={name} className={`cvzone${on[i] ? " on" : ""}${i === 2 ? " last" : ""}`} aria-pressed={!!on[i]} style={{ left: `${edges[i]! * 100}%`, width: `${(edges[i + 1]! - edges[i]!) * 100}%` }} onClick={() => toggle(i)}>
            {name}
          </button>
        ))}
        {([0, 1] as const).map((i) => {
          const d = def(CUTS[i]);
          const text = paramText(d, cuts[i], lang);
          const title = t("fxCurvesCut", { low: names[i]!, high: names[i + 1]! });
          return (
            <span key={i} className="cvcut" style={{ left: `${edges[i + 1]! * 100}%` }}>
              {typing === i ? (
                <InlineEdit
                  className="fxval"
                  value={text.replace(/ Hz$/, "")}
                  maxLength={10}
                  title={title}
                  onCommit={(v) => {
                    setTyping(null);
                    const hz = parseParamValue(d, v);
                    if (hz !== null) onCommit({ [CUTS[i]]: cutAt(i, hz, cuts) });
                  }}
                  onCancel={() => setTyping(null)}
                />
              ) : (
                <button
                  role="slider"
                  aria-label={title}
                  aria-valuemin={d.min}
                  aria-valuemax={d.max}
                  aria-valuenow={Math.round(cuts[i])}
                  aria-valuetext={text}
                  title={title}
                  onPointerDown={(e) => {
                    if (e.button !== 0) return;
                    e.currentTarget.setPointerCapture(e.pointerId);
                    drag.current = { x: e.clientX, from: cuts[i], moved: false, hz: cuts[i] };
                  }}
                  onPointerMove={(e) => {
                    const at = drag.current;
                    if (!at || (!at.moved && Math.abs(e.clientX - at.x) < 3)) return;
                    at.moved = true;
                    at.hz = cutAt(i, hzAt(placeOf(at.from) + (e.clientX - at.x) / strip.current!.getBoundingClientRect().width), cuts);
                    onPreview({ [CUTS[i]]: at.hz });
                  }}
                  onPointerUp={() => {
                    const at = drag.current;
                    drag.current = null;
                    if (at?.moved) onCommit({ [CUTS[i]]: at.hz });
                    else if (at) setTyping(i);
                  }}
                  onPointerCancel={() => {
                    if (drag.current?.moved) onCommit({ [CUTS[i]]: drag.current.hz });
                    drag.current = null;
                  }}
                  onKeyDown={(e) => {
                    if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
                    e.preventDefault();
                    e.stopPropagation();
                    onCommit({ [CUTS[i]]: cutAt(i, cuts[i] * (e.key === "ArrowRight" ? 1.06 : 1 / 1.06), cuts) });
                  }}
                >
                  {text}
                </button>
              )}
            </span>
          );
        })}
      </div>
    </div>
  );
}
