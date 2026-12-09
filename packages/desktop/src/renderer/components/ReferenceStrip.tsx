/**
 * The reference track (F2.4, second part; ESTUDIO_MEZCLA_MASTER.md, 5): a strip beside the Master
 * with the active reference, its measurements and the A/B, the "Ref" button of the top bar, and
 * the user's library of references ("Tus referencias"), shared by all their songs.
 *
 * SKETCH (09/12/2026), pending Fran's approval: the data come from `harnessReferences()` (`?ref=`).
 * Nothing here is wired to the song or the engine yet.
 */
import { useState } from "react";
import { useApp } from "../context.js";
import type { MenuItem } from "../editor.js";
import { CloseIcon } from "./Icons.js";
import { ContextMenu } from "./Menus.js";

export interface ReferenceView {
  id: string;
  name: string;
  /** Where the file is on the user's disk. */
  path: string;
  lufs: number;
  range: number;
  truePeak: number;
  /** New songs start with it. */
  byDefault: boolean;
  /** The file is no longer where it was: Claude still compares with its measurements. */
  missing?: boolean;
}

export interface ReferenceState {
  library: ReferenceView[];
  /** The references of this song, and the one being compared. */
  inSong: string[];
  active: string | null;
  /** What you hear: the mix (false) or the reference (true). */
  listening: boolean;
  /** Played at the mix's loudness (on by default: the louder one always seems better). */
  matched: boolean;
  /** The mix's loudness, to say how much the reference is turned down or up. */
  mixLufs: number | null;
}

/** `?ref=on | empty | ab | lista`: the sketch's data. */
export function harnessReferences(): ReferenceState | null {
  const mode = new URLSearchParams(location.search).get("ref");
  if (!mode) return null;
  const library: ReferenceView[] = [
    { id: "r1", name: "Referencia orquestal", path: "D:\\Música\\Referencias\\Referencia orquestal.wav", lufs: -11.8, range: 9.4, truePeak: -0.6, byDefault: true },
    { id: "r2", name: "Tráiler épico", path: "D:\\Música\\Referencias\\Trailer epico.mp3", lufs: -8.9, range: 5.1, truePeak: -0.2, byDefault: false },
    { id: "r3", name: "Piano íntimo", path: "D:\\Música\\Referencias\\Piano intimo.flac", lufs: -17.3, range: 11.2, truePeak: -1.9, byDefault: false },
    { id: "r4", name: "Cuerdas lentas", path: "E:\\Antiguo\\Cuerdas lentas.wav", lufs: -15.6, range: 12.8, truePeak: -1.2, byDefault: false, missing: true },
  ];
  if (mode === "empty") return { library, inSong: [], active: null, listening: false, matched: true, mixLufs: -14.0 };
  return { library, inSong: ["r1", "r2"], active: "r1", listening: mode === "ab", matched: true, mixLufs: -14.0 };
}

function num(v: number, lang: string): string {
  return v.toLocaleString(lang, { minimumFractionDigits: 1, maximumFractionDigits: 1 }).replace("-", "−");
}

/** The strip beside the Master: what is compared, how it measures, and A/B. */
export function ReferenceStrip({ state }: { state: ReferenceState }) {
  const { t, lang } = useApp();
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
  const [cardOpen, setCardOpen] = useState(new URLSearchParams(location.search).get("ref") === "lista");
  const ref = state.library.find((r) => r.id === state.active) ?? null;
  const gain = ref && state.mixLufs !== null && state.matched ? state.mixLufs - ref.lufs : 0;
  const items: MenuItem[] = [
    { label: t("refInSong"), header: true },
    ...state.inSong.map((id) => state.library.find((r) => r.id === id)!).map((r) => ({ label: r.name, active: r.id === state.active, shortcut: `${num(r.lufs, lang)} LUFS` })),
    { separator: true },
    { label: t("refAdd") },
    { label: t("refFromLibrary") },
    { label: t("refManage") },
    { separator: true },
    { label: t("refRemoveFromSong"), disabled: !ref },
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
            <button className={state.listening ? "refab on" : "refab"} aria-pressed={state.listening} title={t("refAbTip")}>
              {state.listening ? t("refHearingRef") : t("refHearingMix")}
            </button>
            <div className="cfaderzone refmeterzone">
              <div className="refmeter" aria-hidden="true">
                <div className="cbar">
                  <div className="crms" style={{ height: state.listening ? "62%" : "0%" }} />
                </div>
                <div className="cbar">
                  <div className="crms" style={{ height: state.listening ? "58%" : "0%" }} />
                </div>
              </div>
            </div>
            <button className={state.matched ? "refmatch on" : "refmatch"} role="checkbox" aria-checked={state.matched} title={t("refMatchTip")}>
              <span className="expcheck">{state.matched && <Tick />}</span>
              <span>{t("refMatch")}</span>
            </button>
            <div className="cdb mono">{state.matched ? `${num(gain, lang)} dB` : "0,0 dB"}</div>
          </>
        ) : (
          <div className="refempty">
            <button className="cslot add" onClick={(e) => setMenu({ x: e.clientX, y: e.clientY })}>
              + {t("refAddShort")}
            </button>
            <p>{t("refEmptyHint")}</p>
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
export function RefButton({ state }: { state: ReferenceState }) {
  const { t } = useApp();
  if (!state.active) return null;
  return (
    <button className={state.listening ? "ibtn refbtn on" : "ibtn refbtn"} aria-pressed={state.listening} title={`${t("refAbTip")} (Mayús+R)`}>
      Ref
    </button>
  );
}

/** "Tus referencias": the library, shared by every song, with the default ones for new songs. */
export function ReferencesCard({ state, onClose }: { state: ReferenceState; onClose(): void }) {
  const { t, lang } = useApp();
  return (
    <div className="setveil" onPointerDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="expdlg refdlg" role="dialog" aria-label={t("refLibrary")}>
        <div className="exphead">
          <h2>{t("refLibrary")}</h2>
          <button className="ibtn" aria-label={t("close")} title={`${t("close")} (Esc)`} onClick={onClose}>
            <CloseIcon />
          </button>
        </div>
        <div className="expbody">
          <p className="exphint">{t("refLibraryHint")}</p>
          <ul className="reflist">
            {state.library.map((r) => (
              <li key={r.id} className={r.missing ? "missing" : ""}>
                <span className={state.inSong.includes(r.id) ? "expcheck on" : "expcheck"} title={t("refInThisSong")}>
                  {state.inSong.includes(r.id) && <Tick />}
                </span>
                <span className="refli">
                  <span className="reflname">{r.name}</span>
                  <span className="reflpath" title={r.path}>
                    {r.missing ? t("refMissingLong") : r.path}
                  </span>
                </span>
                <span className="refv mono">{num(r.lufs, lang)} LUFS</span>
                <button className={r.byDefault ? "refdef on" : "refdef"} aria-pressed={r.byDefault} title={t("refDefaultTip")}>
                  {r.byDefault ? t("refDefaultOn") : t("refDefault")}
                </button>
              </li>
            ))}
          </ul>
          <p className="exphint">{t("refPrivacy")}</p>
        </div>
        <div className="expfoot">
          <button className="btn">{t("refAdd")}</button>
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
