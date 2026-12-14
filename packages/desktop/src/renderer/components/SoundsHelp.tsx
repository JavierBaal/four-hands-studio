/**
 * Ajustes › Sonido: the protection against dropouts (P2), the built-in sound, the banks installed and "Get more
 * sounds" (14/10/2026): which formats work, three steps to install a bank and where to find
 * free ones.
 * Plus the short notice that confirms banks dropped onto the window.
 */
import { useSyncExternalStore } from "react";
import type { AudioLayer } from "../audio-layer.js";
import { useActions, useApp } from "../context.js";
import { PROTECTION_LEVELS, type ProtectionLevel } from "../../shared/engine.js";

const PROTECTION_ORDER: readonly ProtectionLevel[] = ["off", "low", "medium", "high"];
const PROTECTION_TEXT = { off: "protectOff", low: "protectLow", medium: "protectMedium", high: "protectHigh" } as const;

const LINKS = [
  { key: "soundsHelpFreepats", url: "https://freepats.zenvoid.org/" },
  { key: "soundsHelpFluid", url: "https://ftp.osuosl.org/pub/musescore/soundfont/" },
  { key: "soundsHelpList", url: "https://musescore.org/en/handbook/3/soundfonts-and-sfz-files#list" },
] as const;

export function SoundSettings({ audio }: { audio: AudioLayer }) {
  const { t } = useApp();
  useSyncExternalStore(audio.subscribe, audio.getVersion);
  const status = audio.status === "ready" ? t("setSoundReady") : audio.status === "loading" ? t("soundLoading") : audio.status === "none" ? t("soundMissing") : t("soundFailed");
  const engine = audio.engineStatus;
  const threads = engine.state === "ready" ? engine.audioThreads : undefined;
  const cores = engine.state === "ready" ? engine.cores : undefined;
  return (
    <div className="soundshelp">
      {/* P2 (docs/audio-engine.md, 13; sketch approved 14/12/2026): how far ahead the engine works. */}
      <div className="protect">
        <div className="mhead">{t("setPlayback")}</div>
        <p>
          <b>{t("protectTitle")}</b>
          <br />
          <span className="hint">{t("protectHint")}</span>
        </p>
        <div className="protlist" role="radiogroup" aria-label={t("protectTitle")}>
          {PROTECTION_ORDER.map((level) => (
            <button
              key={level}
              className={audio.protection === level ? "expopt on" : "expopt"}
              role="radio"
              aria-checked={audio.protection === level}
              data-protection={level}
              onClick={() => void audio.chooseProtection(level)}
            >
              <span className="expradio" />
              <span className="expt">{t(PROTECTION_TEXT[level])}</span>
              <span className="expm">{level === "off" ? t("protectOffMeta") : `+${PROTECTION_LEVELS[level]} ms`}</span>
            </button>
          ))}
        </div>
        <p className="hint">{t("protectKeyboard")}</p>
        {threads !== undefined && cores !== undefined && cores > 0 ? (
          <p className="setstatus">
            <span className="dot ok" />
            {threads <= 1 ? t("protectOneCore") : t("protectCores", { threads, cores })}
          </p>
        ) : null}
      </div>
      <p className="setstatus" role="status">
        <span className={audio.status === "ready" ? "dot ok" : "dot off"} />
        {status}
      </p>
      <div className="mhead">{t("setBanks")}</div>
      {audio.banks.length === 0 ? (
        <p className="hint">{t("soundsNone")}</p>
      ) : (
        <ul className="setlist">
          {audio.banks.map((b) => (
            <li key={b.id}>
              <span className="setname">{b.name}</span>
              <span className="setmeta mono">{t("setBankMeta", { presets: b.presets.length, mb: Math.round(b.bytes / 1048576) })}</span>
            </li>
          ))}
        </ul>
      )}
      <div className="mhead">{t("soundsHelpTitle")}</div>
      <p>{t("soundsHelpFormat")}</p>
      <ol>
        <li>{t("soundsHelpStep1")}</li>
        <li>{t("soundsHelpStep2")}</li>
        <li>{t("soundsHelpStep3")}</li>
      </ol>
      <div className="mhead">{t("soundsHelpWhere")}</div>
      <ul>
        {LINKS.map((l) => (
          <li key={l.url}>
            <a
              href={l.url}
              onClick={(e) => {
                e.preventDefault();
                audio.openLink(l.url);
              }}
            >
              {t(l.key)}
            </a>
          </li>
        ))}
      </ul>
      <p className="hint">{t("soundsHelpLicense")}</p>
      <p className="hint">{t("soundsHelpBig")}</p>
      <div className="qbtns">
        <button className="btn" onClick={() => audio.openSoundsFolder()}>
          {t("soundsFolder")}
        </button>
      </div>
    </div>
  );
}

/** A short message at the bottom of the window (banks added by dropping them). */
export function Notice() {
  const actions = useActions();
  if (!actions.notice) return null;
  return (
    <div className="notice" role="status">
      {actions.notice}
    </div>
  );
}
