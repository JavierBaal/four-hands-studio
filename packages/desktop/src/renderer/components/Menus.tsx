/**
 * Context menu (capture 07: 280 px, radius 10, 32 px rows, shortcuts in mono on the right) and
 * the quantize dialog, built with the same tokens.
 */
import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { REPEAT_MAX, repeatShifts } from "@fourhands/core";
import { useActions, useApp, useSong } from "../context.js";
import { barRange } from "../music.js";
import type { Editor, MenuItem, QuantizeSettings } from "../editor.js";
import type { GridValue } from "../roll/geometry.js";

/**
 * Keeps a floating card inside the window: it moves up or left if it would leave it, and a list
 * taller than the window scrolls (14/10/2026: the bank lists went off the bottom). Fits again
 * when its content changes (the palette and a bank's list open at the same point) and on resize.
 */
function useFit(x: number, y: number, content?: unknown): [React.RefObject<HTMLDivElement>, { left: number; top: number; maxHeight: number }] {
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState({ left: x, top: y, maxHeight: Math.max(120, innerHeight - 16) });
  useLayoutEffect(() => {
    const fit = () => {
      const el = ref.current;
      if (!el) return;
      const maxHeight = Math.max(120, innerHeight - 16);
      const r = el.getBoundingClientRect();
      const height = Math.min(el.scrollHeight + (r.height - el.clientHeight), maxHeight);
      setPos({ left: Math.max(8, Math.min(x, innerWidth - r.width - 8)), top: Math.max(8, Math.min(y, innerHeight - height - 8)), maxHeight });
    };
    ref.current?.scrollTo?.({ top: 0 });
    fit();
    window.addEventListener("resize", fit);
    return () => window.removeEventListener("resize", fit);
  }, [x, y, content]);
  return [ref, pos];
}

export function ContextMenu({ x, y, items, onClose }: { x: number; y: number; items: MenuItem[]; onClose(): void }) {
  const [ref, pos] = useFit(x, y, items);
  useEffect(() => {
    const down = (e: PointerEvent) => {
      if (!ref.current?.contains(e.target as Node)) onClose();
    };
    window.addEventListener("pointerdown", down, true);
    return () => window.removeEventListener("pointerdown", down, true);
  }, []);
  return (
    <div className="menu" ref={ref} role="menu" style={pos} onContextMenu={(e) => e.preventDefault()}>
      {items.map((it, i) =>
        it.separator ? (
          <div key={i} className="msep" role="separator" />
        ) : it.header ? (
          <div key={i} className="mhead">
            {it.label}
          </div>
        ) : (
          <button key={i} role="menuitem" className={it.active ? "mitem on" : "mitem"} disabled={it.disabled} onClick={it.run}>
            <span className={it.swatch ? "mlabel" : undefined}>
              {it.swatch && <span className="mswatch" style={{ background: it.swatch }} />}
              {it.label}
            </span>
            {it.shortcut && <span className="mkey">{it.shortcut}</span>}
          </button>
        ),
      )}
    </div>
  );
}

const VALUES: GridValue[] = ["1/4", "1/8", "1/16", "1/4t", "1/8t", "1/16t"];

export function QuantizeDialog({ editor, x, y }: { editor: Editor; x: number; y: number }) {
  const { t } = useApp();
  const [s, setS] = useState<QuantizeSettings>(editor.quantizeSettings);
  const [ref, pos] = useFit(x, y);
  const apply = () => {
    editor.setQuantizeSettings(s);
    editor.closeMenus();
    editor.quantizeSelection(s);
  };
  return (
    <div className="menu qdialog" ref={ref} role="dialog" aria-label={t("quantizeTitle")} style={pos}>
      <div className="mhead">{t("quantizeTitle")}</div>
      <label className="qrow">
        <span>{t("quantizeValue")}</span>
        <select value={s.grid} onChange={(e) => setS({ ...s, grid: e.target.value as GridValue })}>
          {VALUES.map((v) => (
            <option key={v} value={v}>
              {v}
            </option>
          ))}
        </select>
      </label>
      <label className="qrow">
        <span>{t("quantizeStrength")}</span>
        <input type="range" min={0} max={100} step={5} value={Math.round(s.strength * 100)} onChange={(e) => setS({ ...s, strength: Number(e.target.value) / 100 })} />
        <span className="mono qval">{Math.round(s.strength * 100)} %</span>
      </label>
      <label className="qrow">
        <input type="checkbox" checked={s.ends} onChange={(e) => setS({ ...s, ends: e.target.checked })} />
        <span>{t("quantizeEnds")}</span>
      </label>
      <div className="qbtns">
        <button className="btn" onClick={() => editor.closeMenus()}>
          {t("cancel")}
        </button>
        <button className="btn pri" onClick={apply}>
          {t("quantizeApply")}
        </button>
      </div>
    </div>
  );
}

/**
 * «Repeat…» (A2, ESTUDIO_PISTAS_AUDIO.md, 15): how many times more. The arrangement shows the copies
 * where they would go while it is open.
 */
export function RepeatDialog() {
  const actions = useActions();
  useSyncExternalStore(actions.subscribe, actions.getVersion);
  const r = actions.repeating;
  return r ? <RepeatCard key={r.ids.join()} ids={r.ids} times={r.times} x={r.x} y={r.y} /> : null;
}

function RepeatCard({ ids, times, x, y }: { ids: string[]; times: number; x: number; y: number }) {
  const { t } = useApp();
  const actions = useActions();
  const song = useSong();
  const [ref, pos] = useFit(x, y);
  const [typed, setTyped] = useState<string | null>(null);
  const parts = ids.flatMap((id) => song.parts?.[id] ?? []);
  const gone = parts.length < ids.length;
  useEffect(() => {
    // The parts went while it was open (undone, or the AI took them away).
    if (gone) actions.closeRepeat();
  }, [gone]);
  useEffect(() => {
    const down = (e: PointerEvent) => {
      if (!ref.current?.contains(e.target as Node)) actions.closeRepeat();
    };
    const key = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.stopImmediatePropagation();
      actions.closeRepeat();
    };
    window.addEventListener("pointerdown", down, true);
    window.addEventListener("keydown", key, true);
    return () => {
      window.removeEventListener("pointerdown", down, true);
      window.removeEventListener("keydown", key, true);
    };
  }, []);
  if (gone) return null;
  const start = Math.min(...parts.map((p) => p.start));
  // Where one more copy would start is where the last one ends.
  const end = start + repeatShifts(song, ids, times + 1).at(-1)!;
  const step = (by: number) => {
    setTyped(null);
    actions.setRepeatTimes(times + by);
  };
  return (
    <form
      className="menu qdialog repeatcard"
      ref={ref as unknown as React.RefObject<HTMLFormElement>}
      role="dialog"
      aria-label={t("partRepeat")}
      style={pos}
      onSubmit={(e) => {
        e.preventDefault();
        void actions.repeatParts();
      }}
    >
      <div className="mhead">{parts.length > 1 ? t("repeatTitleMany", { n: parts.length }) : t("repeatTitle", { name: parts[0]!.name })}</div>
      <label className="qrow">
        <span>{t("repeatTimes")}</span>
        <span className="fitfield">
          <button type="button" className="btn" aria-label={t("repeatLess")} title={t("repeatLess")} disabled={times <= 1} onClick={() => step(-1)}>
            −
          </button>
          <input
            className="mono"
            inputMode="numeric"
            autoFocus
            value={typed ?? String(times)}
            onFocus={(e) => e.currentTarget.select()}
            onChange={(e) => {
              const text = e.currentTarget.value.replace(/\D/g, "").slice(0, 2);
              setTyped(text);
              if (Number(text)) actions.setRepeatTimes(Number(text));
            }}
            onBlur={() => setTyped(null)}
          />
          <button type="button" className="btn" aria-label={t("repeatMore")} title={t("repeatMore")} disabled={times >= REPEAT_MAX} onClick={() => step(1)}>
            +
          </button>
        </span>
      </label>
      <p className="repeatbars">{t("repeatBars", { bars: barRange(song.meter, start, end) })}</p>
      <div className="qbtns">
        <button type="button" className="btn" onClick={() => actions.closeRepeat()}>
          {t("cancel")}
        </button>
        <button type="submit" className="btn pri">
          {t("repeatDo")}
        </button>
      </div>
    </form>
  );
}
