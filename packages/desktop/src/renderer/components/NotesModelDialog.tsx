/**
 * A5a and A5b (ESTUDIO_PISTAS_AUDIO.md, 12 and 13): the first time the notes of a voice or of an
 * instrument are asked for, its model has to be downloaded once. This window says so, with its
 * size, and then shows the download (approved sketches notas_2, notas_3 and instrumento_2). When it is done, the notes of the clip come by themselves.
 */
import { useEffect, useRef, useSyncExternalStore } from "react";
import { useActions, useApp } from "../context.js";
import { megabytes } from "./ExportDialog.js";
import { CloseIcon } from "./Icons.js";

export function NotesModelDialog() {
  const { t, lang } = useApp();
  const actions = useActions();
  useSyncExternalStore(actions.subscribe, actions.getVersion);
  const m = actions.notesModel;
  const first = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!m) return;
    first.current?.focus();
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && actions.closeNotesModel();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [m?.stage]);
  if (!m) return null;
  const size = megabytes(m.total, lang);
  const title = t(m.kind === "instrument" ? "notesFromInstrument" : "notesModelTitle");
  return (
    <div className="setveil" onPointerDown={(e) => e.target === e.currentTarget && actions.closeNotesModel()}>
      <div className="expdlg" role="dialog" aria-label={title}>
        <div className="exphead">
          <h2>{title}</h2>
          <button className="ibtn" aria-label={t("close")} title={`${t("close")} (Esc)`} onClick={() => actions.closeNotesModel()}>
            <CloseIcon />
          </button>
        </div>
        <div className="expbody">
          <p className="exptext">{t(m.kind === "instrument" ? "notesInstrumentText" : "notesModelText", { size })}</p>
          {m.stage === "downloading" ? (
            <div className="expsec">
              <div className="exph">{t("notesDownloading", { done: megabytes(m.done, lang), total: size })}</div>
              <div className="expprog">
                <i style={{ width: `${Math.round((m.done / m.total) * 100)}%` }} />
              </div>
            </div>
          ) : (
            <p className="exphint">{t("notesModelWhere")}</p>
          )}
          {m.error && (
            <div className="expnote warn" role="alert">
              <span className="dot" />
              <span>{m.error}</span>
            </div>
          )}
        </div>
        <div className="expfoot">
          {m.stage === "downloading" ? (
            <button className="btn" ref={first} onClick={() => actions.closeNotesModel()}>
              {t("notesDownloadCancel")}
            </button>
          ) : (
            <>
              <button className="btn" onClick={() => actions.closeNotesModel()}>
                {t("notesNotNow")}
              </button>
              <button className="btn pri" ref={first} onClick={() => void actions.downloadNotesModel()}>
                {t("notesDownload")}
              </button>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
