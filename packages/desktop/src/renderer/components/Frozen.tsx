/**
 * Frozen tracks (core frozen.ts; docs/design.md, "Frozen tracks"; approved sketches congelar_1 to
 * congelar_6): the bar over a frozen track's piano roll, and «Congelar varias pistas».
 */
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import type { AudioLayer } from "../audio-layer.js";
import { activeTrack, useActions, useApp, useSong } from "../context.js";
import { trackColor } from "../theme.js";
import { FrozenIcon } from "./Icons.js";

/** The score is there to be read. Lights up when someone tries to change it. */
export function FrozenBar({ audio }: { audio: AudioLayer }) {
  const { t } = useApp();
  const actions = useActions();
  const song = useSong();
  useSyncExternalStore(actions.subscribe, actions.getVersion);
  const track = activeTrack(song);
  if (!track?.frozen) return null;
  const tried = actions.frozenTried;
  return (
    <div className="frzbar" data-tried={tried > 0} key={tried}>
      <FrozenIcon />
      <p role="status">{t(tried > 0 ? "frozenBarEdit" : "frozenBar")}</p>
      <button className="btn" disabled={!!audio.freezing} onClick={() => void actions.unfreeze(track.id)}>
        {t("unfreeze")}
      </button>
    </div>
  );
}

export function FreezeDialog({ audio }: { audio: AudioLayer }) {
  const actions = useActions();
  useSyncExternalStore(actions.subscribe, actions.getVersion);
  return actions.freezeOpen ? <FreezeCard audio={audio} /> : null;
}

/** How many come ticked: the ones that give the engine most work. */
const FIRST_PICKED = 3;

function FreezeCard({ audio }: { audio: AudioLayer }) {
  const { t } = useApp();
  const actions = useActions();
  const song = useSong();
  useSyncExternalStore(audio.subscribe, audio.getVersion);
  const shares = audio.workShares;
  const share = (id: string) => shares?.get(id) ?? 0;
  const [order] = useState(() => actions.freezable().sort((a, b) => share(b.id) - share(a.id)).map((x) => x.id));
  const tracks = order.map((id) => song.tracks[id]).filter((x) => x !== undefined);
  const [picked, setPicked] = useState<ReadonlySet<string>>(() => new Set(shares ? tracks.filter((x) => !x.frozen && share(x.id) > 0).slice(0, FIRST_PICKED).map((x) => x.id) : []));
  const [fxOut, setFxOut] = useState(false);
  const go = useRef<HTMLButtonElement>(null);
  const close = () => actions.openFreeze(false);
  useEffect(() => {
    go.current?.focus();
    const key = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.stopImmediatePropagation();
      close();
    };
    window.addEventListener("keydown", key, true);
    return () => window.removeEventListener("keydown", key, true);
  }, []);
  const chosen = tracks.filter((x) => picked.has(x.id) && !x.frozen);
  const most = Math.max(...tracks.map((x) => share(x.id)), 1e-9);
  const percent = (x: number) => Math.round(x * 100);
  const toggle = (id: string) => {
    const next = new Set(picked);
    if (!next.delete(id)) next.add(id);
    setPicked(next);
  };
  const some = chosen.length === 1 ? t("freezeOne") : t("freezeSome", { n: chosen.length });
  const freed = `${percent(chosen.reduce((sum, x) => sum + share(x.id), 0))}`;
  const [before, after] = t(fxOut ? "freezeLessUpTo" : "freezeLess", { tracks: some, percent: "\n" }).split("\n");
  return (
    <div className="setveil" onPointerDown={(e) => e.target === e.currentTarget && close()}>
      <form
        className="frzdlg"
        role="dialog"
        aria-label={t("freezeTitle")}
        onSubmit={(e) => {
          e.preventDefault();
          close();
          void actions.freeze(chosen.map((x) => x.id), !fxOut);
        }}
      >
        <h2>{t("freezeTitle")}</h2>
        <p>{t(shares ? "freezeLead" : "freezeLeadNone")}</p>
        <div className="frzlist">
          {tracks.map((x) => (
            <label key={x.id} className={x.frozen ? "off" : ""}>
              <input type="checkbox" checked={!!x.frozen || picked.has(x.id)} disabled={!!x.frozen} onChange={() => toggle(x.id)} />
              <span className="frzname">{x.frozen ? t("freezeAlready", { name: x.name }) : x.name}</span>
              {shares && (
                <>
                  <i>
                    <b style={{ width: `${(share(x.id) / most) * 100}%`, background: trackColor(x.color) }} />
                  </i>
                  <span className="mono">{percent(share(x.id))} %</span>
                </>
              )}
            </label>
          ))}
        </div>
        <label className="frzfx">
          <input type="checkbox" checked={fxOut} onChange={() => setFxOut(!fxOut)} />
          <span>
            {t("freezeFxOut")}
            <small>{t("freezeFxOutHint")}</small>
          </span>
        </label>
        <div className="frzfoot">
          <p>
            {!chosen.length ? t("freezePick") : !shares ? some : (
              <>
                {before}
                <b>{freed}{/^ ?%/.exec(after ?? "")?.[0]}</b>
                {after?.replace(/^ ?%/, "")}
              </>
            )}
          </p>
          <button type="button" className="btn" onClick={close}>
            {t("cancel")}
          </button>
          <button className="btn pri" ref={go} disabled={!chosen.length || !!audio.freezing}>
            {t("freezeGo")}
          </button>
        </div>
      </form>
    </div>
  );
}
