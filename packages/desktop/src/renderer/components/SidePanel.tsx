/**
 * The side column: tabs with icon
 * and name, Pista (the active track's card), Sonidos (the browser, part 3) and IA (the activity panel). Below 1000 px it opens over the piano roll from the rail and
 * closes with Esc or its arrow.
 */
import { useEffect, useState, useSyncExternalStore } from "react";
import { CLIP_BPM_MAX, CLIP_BPM_MIN, type Part, type Track, bpmAt, clipWarp, isAudioTrack, trackParts } from "@fourhands/core";
import { formatBpm, tempoForSong } from "../../shared/clip-fit.js";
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
      <ClipFit audio={audio} own={clips} />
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

/**
 * A4a (ESTUDIO_PISTAS_AUDIO.md, 14.2; the sketches tempo_2, 3 and 6): the chosen clips' own tempo,
 * and whether they follow the song's. With one clip on the track there is nothing to choose.
 */
function ClipFit({ audio, own }: { audio: AudioLayer; own: readonly Part[] }) {
  const { t, lang } = useApp();
  const actions = useActions();
  const song = useSong();
  const chosen = useView().partSel.flatMap((id) => song.parts?.[id] ?? []).filter((p) => p.audio);
  const parts = chosen.length ? chosen : own.length === 1 ? own : [];
  const [typed, setTyped] = useState<string | null>(null);
  const ids = parts.map((p) => p.id).join(",");
  useEffect(() => setTyped(null), [ids]);
  if (!parts.length) return null;

  // Each clip's tempo: the one written in the song; if none, what its name says or is heard in it;
  // and for audio without a beat, the song's own where the clip starts.
  const clips = parts.map((p) => {
    const a = p.audio!;
    const under = bpmAt(song, p.start);
    if (a.bpm !== undefined) return { part: p, bpm: a.bpm, from: a.bpmFrom ?? ("user" as const), under };
    const known = audio.tempoOf(a.file, a.name);
    if (known === undefined) return { part: p, bpm: null, from: null, under };
    const file = known && tempoForSong(known, under);
    return file ? { part: p, bpm: file.bpm, from: file.from, under } : { part: p, bpm: Math.round(under * 100) / 100, from: "song" as const, under };
  });
  const hearing = clips.some((c) => c.bpm === null);
  const one = clips[0]!;
  const sameBpm = !hearing && clips.every((c) => c.bpm === one.bpm);
  const sameFrom = clips.every((c) => c.from === one.from);
  const following = clips.filter((c) => c.part.audio!.follow).length;

  const say = (bpm: number) => {
    if (!(bpm >= CLIP_BPM_MIN && bpm <= CLIP_BPM_MAX)) return actions.say(t("fitBadTempo", { min: CLIP_BPM_MIN, max: CLIP_BPM_MAX }));
    actions.setClipTempo(clips.map((c) => ({ id: c.part.id, bpm })));
  };
  const commit = (input: HTMLInputElement) => {
    if (typed === null) return;
    setTyped(null);
    const bpm = Number(input.value.trim().replace(",", "."));
    if (input.value.trim() && !(sameBpm && bpm === one.bpm)) say(bpm);
  };
  const times = (by: number) => {
    if (clips.some((c) => c.bpm! * by < CLIP_BPM_MIN || c.bpm! * by > CLIP_BPM_MAX)) return actions.say(t("fitBadTempo", { min: CLIP_BPM_MIN, max: CLIP_BPM_MAX }));
    actions.setClipTempo(clips.map((c) => ({ id: c.part.id, bpm: c.bpm! * by })));
  };
  const follow = (on: boolean) =>
    actions.setClipTempo(
      // What was only heard is written down now: the clip goes by it from here on.
      clips.map((c) => (on ? { id: c.part.id, follow: true, ...(c.part.audio!.bpm === undefined ? { bpm: c.bpm!, bpmFrom: c.from! } : {}) } : { id: c.part.id, follow: false })),
    );

  // What following does to them, when it is the same for all.
  const failed = parts.map((p) => audio.fitOf(p)).find((f) => f?.state === "failed");
  const steady = (p: Part, bpm: number) => {
    const map = clipWarp(song, p)?.map;
    return !map || (map.length === 2 && Math.abs(bpmAt(song, p.start) - (bpm * p.audio!.length) / map[1]![1]) < 0.01);
  };
  const effect = () => {
    if (following < clips.length || !sameBpm || clips.some((c) => Math.abs(c.under - one.under) > 0.005)) return null;
    if (!clips.every((c) => steady(c.part, c.bpm!))) return t("fitChanges");
    const to = one.under;
    if (!clipWarp(song, one.part)) return t("fitSame", { bpm: formatBpm(to, lang) });
    const pct = Math.max(1, Math.round(Math.abs(to / one.bpm! - 1) * 100));
    return t(to < one.bpm! ? "fitSlower" : "fitFaster", { from: formatBpm(one.bpm!, lang), to: formatBpm(to, lang), pct });
  };
  const says = effect();
  const value = hearing ? "" : sameBpm ? formatBpm(one.bpm!, lang) : "";
  return (
    <div className="clipfit">
      <p className="ah">{parts.length > 1 ? t("fitClips", { n: parts.length }) : t("fitClip")}</p>
      <div className="card">
        <div className="tcclipname">{parts.length > 1 ? parts.map((p) => p.name).join(", ") : one.part.name}</div>
        <div className="fitrow">
          <label htmlFor="fit-tempo">{t("fitTempo")}</label>
          <span className="fitfield">
            <input
              id="fit-tempo"
              className="mono"
              inputMode="decimal"
              value={typed ?? value}
              placeholder={hearing ? "…" : sameBpm ? "" : t("fitMixed")}
              disabled={hearing}
              onChange={(e) => setTyped(e.currentTarget.value)}
              onBlur={(e) => commit(e.currentTarget)}
              onKeyDown={(e) => {
                if (e.key === "Enter") commit(e.currentTarget);
                if (e.key === "Escape") setTyped(null);
              }}
            />
            <button className="btn" title={t("fitHalf")} disabled={hearing} onClick={() => times(0.5)}>
              ÷2
            </button>
            <button className="btn" title={t("fitDouble")} disabled={hearing} onClick={() => times(2)}>
              ×2
            </button>
          </span>
          {hearing ? <span className="fitfrom">{t("fitHearing")}</span> : sameFrom && <span className="fitfrom">{tempoFrom(t, one.from!)}</span>}
        </div>
        <label className="tcguide" title={t("fitFollowTip")}>
          <input
            type="checkbox"
            checked={following === clips.length}
            disabled={hearing}
            ref={(el) => {
              if (el) el.indeterminate = following > 0 && following < clips.length;
            }}
            onChange={() => follow(following < clips.length)}
          />
          {t("fitFollow")}
        </label>
        {failed?.state === "failed" ? <p className="fitsays">{t("fitFailedWhy", { error: failed.error })}</p> : says && <p className="fitsays">{says}</p>}
      </div>
    </div>
  );
}

function tempoFrom(t: ReturnType<typeof useApp>["t"], from: "heard" | "name" | "user" | "ai" | "song"): string {
  const keys = { heard: "fitFromHeard", name: "fitFromName", user: "fitFromUser", ai: "fitFromAi", song: "fitFromSong" } as const;
  return from === "ai" ? t("fitFromAi", { ai: t("aiName") }) : t(keys[from]);
}
