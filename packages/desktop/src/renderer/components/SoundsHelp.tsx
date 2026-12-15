/**
 * Ajustes › Sonido: the audio output (P5), the protection against dropouts (P2), the built-in sound, the banks installed and "Get more
 * sounds" (14/10/2026): which formats work, three steps to install a bank and where to find
 * free ones.
 * Plus the short notice that confirms banks dropped onto the window.
 */
import { useEffect, useSyncExternalStore } from "react";
import type { AudioLayer } from "../audio-layer.js";
import { useActions, useApp } from "../context.js";
import { PROTECTION_LEVELS, type OutputMode, type OutputSetting, type OutputsInfo, type ProtectionLevel } from "../../shared/engine.js";
import type { Lang, Translate } from "../../shared/i18n.js";

const PROTECTION_ORDER: readonly ProtectionLevel[] = ["off", "low", "medium", "high"];
const PROTECTION_TEXT = { off: "protectOff", low: "protectLow", medium: "protectMedium", high: "protectHigh" } as const;

const LINKS = [
  { key: "soundsHelpFreepats", url: "https://freepats.zenvoid.org/" },
  { key: "soundsHelpFluid", url: "https://ftp.osuosl.org/pub/musescore/soundfont/" },
  { key: "soundsHelpList", url: "https://musescore.org/en/handbook/3/soundfonts-and-sfz-files#list" },
] as const;

const MODE_TEXT = {
  shared: ["outShared", "outSharedMeta"],
  fast: ["outFast", "outFastMeta"],
  exclusive: ["outExclusive", "outExclusiveMeta"],
} as const;

/**
 * P5 (docs/audio-engine.md, 15; sketch approved by Fran on 15/12/2026): which output, which mode,
 * and in the modes that allow it the block and the rate; then how far behind what is heard goes.
 */
function OutputBlock({ audio, info, t, lang }: { audio: AudioLayer; info: OutputsInfo; t: Translate; lang: Lang }) {
  const s = info.setting;
  const windows = info.modes.length > 1;
  const choose = (change: Partial<OutputSetting>) => {
    const next = { ...s, ...change };
    // Shared: Windows sets the rate and the block; another mode starts from the device's own.
    if (change.mode) Object.assign(next, { rate: 0, buffer: 0 });
    void audio.chooseOutput(next);
  };
  const ms = (seconds: number, digits = 0) => (seconds * 1000).toLocaleString(lang, { maximumFractionDigits: digits, minimumFractionDigits: digits });
  const own = s.mode !== "shared";
  const devices = s.device && !info.devices.includes(s.device) ? [...info.devices, s.device] : info.devices;
  const parts = [t("outPartCard", { ms: ms(info.outputLatency) })];
  if (info.protection > 0.0005) parts.push(t("outPartProtection", { ms: ms(info.protection) }));
  if (info.plugins > 0.0005) parts.push(t("outPartPlugins", { ms: ms(info.plugins) }));
  const list = parts.length > 1 ? `${parts.slice(0, -1).join(", ")} ${t("outAnd")} ${parts[parts.length - 1]}` : parts[0]!;
  return (
    <div className="outblock">
      <div className="mhead">{t("outTitle")}</div>
      <div className="outrow">
        <label htmlFor="out-device">{t("outDevice")}</label>
        <select id="out-device" value={s.device ?? ""} onChange={(e) => choose({ device: e.target.value || null })}>
          <option value="">{t(windows ? "outSystemWindows" : "outSystem", { device: info.systemDevice })}</option>
          {devices.map((d) => (
            <option key={d} value={d}>
              {info.devices.includes(d) ? d : t("outMissing", { device: d })}
            </option>
          ))}
        </select>
      </div>
      {windows ? (
        <div className="protlist" role="radiogroup" aria-label={t("outTitle")}>
          {info.modes.map((mode: OutputMode) => (
            <button key={mode} className={s.mode === mode ? "expopt on" : "expopt"} role="radio" aria-checked={s.mode === mode} data-output-mode={mode} onClick={() => s.mode !== mode && choose({ mode })}>
              <span className="expradio" />
              <span className="expt">{t(MODE_TEXT[mode][0])}</span>
              <span className="expm">{t(MODE_TEXT[mode][1])}</span>
            </button>
          ))}
        </div>
      ) : null}
      <div className="outrow">
        <label htmlFor="out-buffer">{t("outBuffer")}</label>
        <select id="out-buffer" disabled={!own || info.buffers.length < 2} value={info.buffer} onChange={(e) => choose({ buffer: Number(e.target.value) })}>
          {(own && info.buffers.length ? info.buffers : [info.buffer]).map((b) => (
            <option key={b} value={b}>
              {t(own ? "outBufferValue" : "outBufferWindows", { samples: b, ms: ms(b / (info.rate || 1), 1) })}
            </option>
          ))}
        </select>
      </div>
      <div className="outrow">
        <label htmlFor="out-rate">{t("outRate")}</label>
        <select id="out-rate" disabled={s.mode !== "exclusive" || info.rates.length < 2} value={info.rate} onChange={(e) => choose({ rate: Number(e.target.value) })}>
          {(s.mode === "exclusive" && info.rates.length ? info.rates : [info.rate]).map((r) => (
            <option key={r} value={r}>
              {t(s.mode === "exclusive" ? "outRateValue" : "outRateWindows", { hz: r.toLocaleString(lang) })}
            </option>
          ))}
        </select>
      </div>
      {info.problem ? (
        <p className="setstatus" role="status" title={info.problem}>
          <span className="dot bad" />
          {t(windows ? "outProblemWindows" : "outProblem")}
        </p>
      ) : null}
      <p className="setstatus" role="status">
        <span className="dot ok" />
        {t("outBehind", { ms: ms(info.latency), parts: list })}
      </p>
    </div>
  );
}

export function SoundSettings({ audio }: { audio: AudioLayer }) {
  const { t } = useApp();
  useSyncExternalStore(audio.subscribe, audio.getVersion);
  const status = audio.status === "ready" ? t("setSoundReady") : audio.status === "loading" ? t("soundLoading") : audio.status === "none" ? t("soundMissing") : t("soundFailed");
  const engine = audio.engineStatus;
  const { lang } = useApp();
  // P5: while Ajustes › Sonido is open, what the output block shows follows the engine.
  useEffect(() => {
    audio.watchOutputs(true);
    return () => audio.watchOutputs(false);
  }, [audio]);
  const threads = engine.state === "ready" ? engine.audioThreads : undefined;
  const cores = engine.state === "ready" ? engine.cores : undefined;
  return (
    <div className="soundshelp">
      {audio.outputs ? <OutputBlock audio={audio} info={audio.outputs} t={t} lang={lang} /> : null}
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
