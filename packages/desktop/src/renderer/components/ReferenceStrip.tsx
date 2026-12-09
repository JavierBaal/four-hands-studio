/**
 * The reference track (F2.4, second part; ESTUDIO_MEZCLA_MASTER.md, 5): a strip beside the Master
 * with the active reference, its measurements and the A/B, the "Ref" button of the top bar, and
 * the user's library of references ("Tus referencias"), shared by all their songs. Sketch approved
 * by Fran on 09/12/2026 (bocetos/propuestas/referencia_*.png); the state comes from the main
 * process (main/references.ts).
 */
import { useState } from "react";
import type { ReferencesWindowState } from "../../shared/references.js";
import { matchedGain } from "../../shared/references.js";
import { useApp } from "../context.js";
import type { MenuItem } from "../editor.js";
import { useReferences } from "../references-store.js";
import { CloseIcon } from "./Icons.js";
import { ContextMenu } from "./Menus.js";

function num(v: number, lang: string): string {
  return v.toLocaleString(lang, { minimumFractionDigits: 1, maximumFractionDigits: 1 }).replace("-", "−");
}

/** The strip beside the Master: what is compared, how it measures, and A/B. */
export function ReferenceStrip() {
  const { t, lang, references } = useApp();
  const state = useReferences(references);
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
  const [cardOpen, setCardOpen] = useState(new URLSearchParams(location.search).get("ref") === "lista");
  if (!state) return null;
  const ref = state.library.find((r) => r.id === state.active) ?? null;
  const gainDb = ref && state.matched && state.mixLufs !== null ? 20 * Math.log10(matchedGain(state.mixLufs, ref.lufs)) : null;
  const items: MenuItem[] = [
    ...(state.inSong.length
      ? [
          { label: t("refInSong"), header: true },
          ...state.inSong.map((r) => {
            const known = state.library.find((e) => e.id === r.id);
            return { label: r.name, active: r.id === state.active, disabled: !r.known, ...(known ? { shortcut: `${num(known.lufs, lang)} LUFS` } : {}), run: () => void references.act({ kind: "choose", id: r.id }) };
          }),
          { separator: true },
        ]
      : []),
    { label: t("refAdd"), run: () => void references.act({ kind: "add" }) },
    { label: t("refFromLibrary"), disabled: !state.library.length, run: () => setCardOpen(true) },
    { label: t("refManage"), run: () => setCardOpen(true) },
    ...(ref ? [{ separator: true }, { label: t("refRemoveFromSong"), run: () => void references.act({ kind: "removeFromSong", id: ref.id }) }] : []),
  ];
  return (
    <>
      <div className={state.listening ? "cstrip refstrip on" : "cstrip refstrip"} data-track="reference">
        <div className="cband refband" />
        {ref ? (
          <>
            <button className="refname" title={ref.path} onClick={(e) => setMenu({ x: e.clientX, y: e.clientY })}>
              <span className="refnametext">{ref.name}</span>
              <span className="refchange">{t("refChange")}</span>
            </button>
            <div className="refmeas">
              <div className="refrow">
                <span className="refk">LUFS</span>
                <span className="refv mono">{num(ref.lufs, lang)}</span>
              </div>
              <div className="refrow">
                <span className="refk">{t("refRange")}</span>
                <span className="refv mono">{num(ref.range, lang)} LU</span>
              </div>
              <div className="refrow">
                <span className="refk">{t("refPeak")}</span>
                <span className="refv mono">{num(ref.truePeak, lang)}</span>
              </div>
            </div>
            <div className="cout">{t("refOutside")}</div>
            <button
              className={state.listening ? "refab on" : "refab"}
              aria-pressed={state.listening}
              disabled={ref.missing}
              title={t("refAbTip")}
              onClick={() => void references.act({ kind: "listen", on: !state.listening })}
            >
              {state.listening ? t("refHearingRef") : t("refHearingMix")}
            </button>
            <div className="cfaderzone refmeterzone" />
            <button className={state.matched ? "refmatch on" : "refmatch"} role="checkbox" aria-checked={state.matched} title={t("refMatchTip")} onClick={() => void references.act({ kind: "matched", on: !state.matched })}>
              <span className="expcheck">{state.matched && <Tick />}</span>
              <span>{t("refMatch")}</span>
            </button>
            <div className="cdb mono" title={state.matched && state.mixLufs === null ? t("refNoMix") : undefined}>
              {!state.matched ? "0,0 dB" : gainDb === null ? "—" : `${num(gainDb, lang)} dB`}
            </div>
          </>
        ) : (
          <div className="refempty">
            <button className="cslot add" onClick={(e) => setMenu({ x: e.clientX, y: e.clientY })}>
              + {t("refAddShort")}
            </button>
            <p>{state.busy ? t("refMeasuring") : t("refEmptyHint")}</p>
          </div>
        )}
        <div className="cname">
          <span className="ctitle">{t("refTitle")}</span>
        </div>
        <div className="cinst">{!ref ? t("refNotInMix") : ref.missing ? t("refMissing") : (ref.path.split(".").pop() ?? "").toUpperCase()}</div>
      </div>
      {menu && <ContextMenu x={menu.x} y={menu.y} items={items} onClose={() => setMenu(null)} />}
      {cardOpen && <ReferencesCard state={state} onClose={() => setCardOpen(false)} />}
    </>
  );
}

/** "Ref" in the top bar: the same A/B as the strip, wherever you are. */
export function RefButton() {
  const { t, references } = useApp();
  const state = useReferences(references);
  if (!state?.active) return null;
  return (
    <button className={state.listening ? "ibtn refbtn on" : "ibtn refbtn"} aria-pressed={state.listening} title={t("refAbTip")} onClick={() => references.toggleListening()}>
      Ref
    </button>
  );
}

/** "Tus referencias": the library, shared by every song, with the default ones for new songs. */
export function ReferencesCard({ state, onClose }: { state: ReferencesWindowState; onClose(): void }) {
  const { t, lang, references } = useApp();
  const inSong = new Set(state.inSong.map((r) => r.id));
  return (
    <div className="setveil" onPointerDown={(e) => e.target === e.currentTarget && onClose()} onKeyDown={(e) => e.key === "Escape" && onClose()}>
      <div className="expdlg refdlg" role="dialog" aria-label={t("refLibrary")}>
        <div className="exphead">
          <h2>{t("refLibrary")}</h2>
          <button className="ibtn" aria-label={t("close")} title={`${t("close")} (Esc)`} onClick={onClose}>
            <CloseIcon />
          </button>
        </div>
        <div className="expbody">
          <p className="exphint">{t("refLibraryHint")}</p>
          {state.library.length > 0 && (
            <ul className="reflist">
              {state.library.map((r) => (
                <li key={r.id} className={r.missing ? "missing" : ""}>
                  <button
                    className={inSong.has(r.id) ? "expcheck on" : "expcheck"}
                    role="checkbox"
                    aria-checked={inSong.has(r.id)}
                    title={t("refInThisSong")}
                    onClick={() => void references.act({ kind: "inSong", id: r.id, on: !inSong.has(r.id) })}
                  >
                    {inSong.has(r.id) && <Tick />}
                  </button>
                  <span className="refli">
                    <span className="reflname">{r.name}</span>
                    <span className="reflpath" title={r.path}>
                      {r.missing ? t("refMissingLong") : r.path}
                    </span>
                  </span>
                  <span className="refv mono">{num(r.lufs, lang)} LUFS</span>
                  <button className={r.byDefault ? "refdef on" : "refdef"} aria-pressed={r.byDefault} title={t("refDefaultTip")} onClick={() => void references.act({ kind: "default", id: r.id, on: !r.byDefault })}>
                    {r.byDefault ? t("refDefaultOn") : t("refDefault")}
                  </button>
                </li>
              ))}
            </ul>
          )}
          <p className="exphint">{t("refPrivacy")}</p>
        </div>
        <div className="expfoot">
          <button className="btn" onClick={() => void references.act({ kind: "add" })}>
            {t("refAdd")}
          </button>
          <button className="btn pri" onClick={onClose}>
            {t("refDone")}
          </button>
        </div>
      </div>
    </div>
  );
}

/** The tick of the export window's checkboxes. */
function Tick() {
  return (
    <svg viewBox="0 0 12 12" aria-hidden="true">
      <path d="M2.5 6.2l2.3 2.3 4.7-5" />
    </svg>
  );
}
