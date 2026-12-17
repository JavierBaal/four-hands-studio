/**
 * The side column: tabs with icon
 * and name, Pista (the active track's card), Sonidos (the browser, part 3) and IA (the activity panel). Below 1000 px it opens over the piano roll from the rail and
 * closes with Esc or its arrow.
 */
import { useEffect, useSyncExternalStore } from "react";
import { type Track, isAudioTrack, trackParts } from "@fourhands/core";
import type { AudioLayer } from "../audio-layer.js";
import { activeTrack, useActions, useApp, useSong, useView } from "../context.js";
import { TRACK_PALETTE, trackColor, trackColorIndex } from "../theme.js";
import type { PanelTab } from "../view.js";
import { ActivityContent } from "./ActivityPanel.js";
import { SoundsBrowser } from "./SoundsBrowser.js";
import { AiIcon, BankIcon, LibraryIcon, ChevronRight, KeysIcon, MidiIcon, PlugIcon, TrackIcon, WaveIcon, WindowIcon } from "./Icons.js";
import { MixRows } from "./Mixer.js";
import { LibrarySection } from "./LibrarySection.js";

/** The icon of where a track's sound comes from (header, card, toolbar). */
export function SoundOriginIcon({ origin }: { origin: "builtin" | "bank" | "plugin" | "daw" }) {
  if (origin === "plugin") return <PlugIcon />;
  if (origin === "bank") return <BankIcon />;
  if (origin === "daw") return <MidiIcon />;
  return <KeysIcon />;
}

export function SidePanel({ audio, compact }: { audio: AudioLayer; compact: boolean }) {
  const { t, view } = useApp();
  const v = useView();
  const open = compact ? v.compactPanel : v.panelOpen;
  useEffect(() => {
    if (!compact || !v.compactPanel) return;
    const key = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.stopPropagation();
      view.set({ compactPanel: false });
    };
    window.addEventListener("keydown", key, true);
    return () => window.removeEventListener("keydown", key, true);
  }, [compact, v.compactPanel]);
  if (!open) return null;
  const key: Record<PanelTab, string> = { track: "F4", sounds: "F5", ai: "F6" };
  const tab = (id: PanelTab, label: string, Icon: () => JSX.Element) => (
    <button role="tab" aria-selected={v.panelTab === id} className={v.panelTab === id ? `ptab on ${id}` : `ptab ${id}`} title={`${label} (${key[id]})`} onClick={() => view.set({ panelTab: id, panelPeek: false })}>
      <Icon />
      <span className="plbl">{label}</span>
    </button>
  );
  return (
    <aside className={compact ? "activity side over" : "activity side"} aria-label={t("sidePanel")}>
      <div className="ptabs" role="tablist" aria-label={t("sidePanel")}>
        {tab("track", t("tabTrack"), TrackIcon)}
        {tab("sounds", t("tabSounds"), LibraryIcon)}
        {tab("ai", t("tabAi"), AiIcon)}
        <span className="grow" />
        <button className="ibtn pfold" onClick={() => view.set(compact ? { compactPanel: false } : { panelOpen: false })} aria-label={t("foldPanel")} title={`${t("foldPanel")} (${key[v.panelTab]})`}>
          <ChevronRight />
        </button>
      </div>
      <div className="pbody" role="tabpanel">
        {v.panelTab === "track" ? <TrackCard audio={audio} /> : v.panelTab === "sounds" ? <SoundsBrowser audio={audio} /> : <ActivityContent />}
      </div>
    </aside>
  );
}

/** Pista: everything about the active track in one place, a click away. */
function TrackCard({ audio }: { audio: AudioLayer }) {
  const { t, lang } = useApp();
  const actions = useActions();
  const song = useSong();
  useSyncExternalStore(audio.subscribe, audio.getVersion);
  const track = activeTrack(song);
  if (!track) return <p className="hint">{t("noTrack")}</p>;
  const order = song.trackOrder;
  const i = order.indexOf(track.id);
  const origin = actions.soundOrigin(track);
  const inFh = track.output !== "external";
  const pluginReady = track.output === "plugin" && track.plugin ? audio.pluginReady(track.id, track.plugin.id) : false;
  return (
    <div className="tcard" data-track={track.id}>
      <div>
        <div className="tchead">
          <span className="tcbar" style={{ background: trackColor(track.color) }} />
          <span className="tcname" title={t("renameHint")} onDoubleClick={() => actions.type({ kind: "trackName", id: track.id })}>
            {track.name}
          </span>
        </div>
        <div className="tcswatches" role="radiogroup" aria-label={t("trackMenuColor")}>
          {TRACK_PALETTE.map((c, n) => (
            <button key={c.hex} role="radio" aria-checked={trackColorIndex(track.color) === n} aria-label={lang === "es" ? c.es : c.en} title={lang === "es" ? c.es : c.en} className={trackColorIndex(track.color) === n ? "sw on" : "sw"} style={{ background: c.hex }} onClick={() => actions.setColor(track.id, n)} />
          ))}
        </div>
      </div>
      {isAudioTrack(track) ? (
        <AudioSource audio={audio} trackId={track.id} />
      ) : (
      <>
      <section>
        <p className="ah">{t("cardSound")}</p>
        <div className="card tcsound">
          <span className="tcicon">
            <SoundOriginIcon origin={origin} />
          </span>
          <div className="tcsoundtext">
            <div className="tcsoundname">{actions.soundLabel(track)}</div>
            <div className="hint">{soundSub(track, origin, t, pluginReady, audio)}</div>
          </div>
        </div>
        <div className="tcbtns">
          <button className="btn" onClick={() => actions.openSounds(track.id)}>
            <LibraryIcon /> {t("cardChange")}
          </button>
          {track.output === "plugin" && track.plugin && (
            <button className="btn" disabled={!pluginReady} onClick={() => void audio.showPlugin(track.id)}>
              <WindowIcon /> {t("cardOpenWindow")}
            </button>
          )}
        </div>
      </section>
      {track.output === "plugin" && track.plugin && <LibrarySection track={track} audio={audio} />}
      <section>
        <p className="ah">{t("trackMenuOutput")}</p>
        <div className="seg tcout" role="radiogroup" aria-label={t("trackMenuOutput")}>
          <button role="radio" aria-checked={inFh} className={inFh ? "segb on" : "segb"} onClick={() => actions.setOutput(track.id, "internal")}>
            Four Hands
          </button>
          <button role="radio" aria-checked={!inFh} className={inFh ? "segb" : "segb on"} onClick={() => actions.setOutput(track.id, "external")}>
            <MidiIcon /> {t("outputDawChannel", { ch: track.channel + 1 })}
          </button>
        </div>
        {!inFh && (
          <button className="linkbtn tcsetup" onClick={() => actions.openMidiOut(true)}>
            {t("outputSetup")}
          </button>
        )}
      </section>
      </>
      )}
      <section>
        <p className="ah">{t("mixTitle")}</p>
        <div className="tcmix">
          <MixRows key={track.id} track={track} />
        </div>
      </section>
      <div className="tcfoot">
        <button className="btn" disabled={i <= 0} onClick={() => actions.moveTrack(track.id, i - 1)}>
          ↑ {t("trackMenuUp")}
        </button>
        <button className="btn" disabled={i >= order.length - 1} onClick={() => actions.moveTrack(track.id, i + 1)}>
          ↓ {t("trackMenuDown")}
        </button>
        <button className="btn del" disabled={order.length <= 1} onClick={() => actions.removeTrack(track.id)}>
          {t("trackMenuDelete")}
        </button>
      </div>
    </div>
  );
}

function soundSub(track: Track, origin: string, t: ReturnType<typeof useApp>["t"], pluginReady: boolean, audio: AudioLayer): string {
  if (origin === "daw") return t("cardSubDaw", { ch: track.channel + 1 });
  if (origin === "plugin") {
    if (audio.pluginProblem?.name === track.plugin?.name && !pluginReady) return t("pluginLoadFailed", { plugin: track.plugin!.name });
    return pluginReady ? t("cardSubPlugin") : t("cardSubPluginLoading");
  }
  if (origin === "bank") return t("cardSubBank", { bank: track.sound!.bank.replace(/\.(sf2|sf3|dls)$/i, "") });
  return t("cardSubBuiltin");
}

/**
 * A1: an audio track's source in its card (the sketch audio_7): its clips with the file each one
 * plays, adding audio, and whether it shows over the piano roll.
 */
function AudioSource({ audio, trackId }: { audio: AudioLayer; trackId: string }) {
  const { t } = useApp();
  const actions = useActions();
  const song = useSong();
  const track = song.tracks[trackId]!;
  const clips = trackParts(song, trackId).filter((p) => p.audio);
  const time = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")}`;
  return (
    <section>
      <p className="ah">{t("audioSource")}</p>
      <div className="card tcsound">
        <span className="tcicon">
          <WaveIcon />
        </span>
        <div className="tcsoundtext">
          <div className="tcsoundname">{t("audioSourceName")}</div>
          <div className="hint">{clips.length === 0 ? t("audioSourceEmpty") : clips.length === 1 ? t("audioSourceHintOne") : t("audioSourceHint", { n: clips.length })}</div>
        </div>
      </div>
      {clips.length > 0 && (
        <div className="card tcclips">
          {clips.map((p) => {
            const missing = audio.peaks(p.audio!.file) === null;
            return (
              <div key={p.id} className="tcclip">
                <div className="tcclipname">{p.name}</div>
                <div className="hint">
                  {p.audio!.name} · {time(p.audio!.seconds)}
                  {missing ? ` · ${t("audioMissing")}` : ""}
                </div>
                {!missing && (
                  <button className="linkbtn" onClick={() => actions.revealAudio(p.audio!.file)}>
                    {t("audioReveal")}
                  </button>
                )}
              </div>
            );
          })}
        </div>
      )}
      <label className="tcguide" title={t("audioGuideTip")}>
        <input type="checkbox" checked={!!track.guide} onChange={(e) => actions.setGuide(trackId, e.currentTarget.checked)} />
        {t("audioGuide")}
      </label>
      <div className="tcbtns">
        <button className="btn" onClick={() => void actions.addAudio(trackId)}>
          <WaveIcon /> {t("audioAdd")}
        </button>
      </div>
    </section>
  );
}
