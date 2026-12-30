/**
 * The sampler (SA2; docs/design.md, "Sampler"; sketch liked by Fran on 30/12/2026): in the piano
 * roll's place, behind a tab of its own. The sound's waveform with what is used of it, the three ways
 * of playing it, its controls and two octaves of keys. While something moves only the sound changes;
 * on release, the song, in one undo step.
 */
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { SAMPLER_FIRST_SLICE, type SamplerChanges, type SamplerControlId, type SamplerMode, type SamplerSettings, type Track, isSampler, keyAt, samplerControl, samplerFromTravel, samplerText, samplerToTravel, samplerValue } from "@fourhands/core";
import { NOTE_KEYS } from "../../audio/keyboard.js";
import { loopSpan, samplerLabel, sliceOfKey, sliceSpan } from "../../shared/sampler.js";
import type { AudioLayer } from "../audio-layer.js";
import { activeTrack, useActions, useApp, useSize, useSong, useView } from "../context.js";
import { noteName } from "../music.js";
import { drawClipWave, prepare } from "../roll/draw.js";
import { T, trackColor } from "../theme.js";
import { ModeButton } from "./RollToolbar.js";
import { SAMPLE_DRAG } from "./SamplesBrowser.js";

/** Notes or Sampler, over the piano roll of a sampler's track. */
export function SamplerTabs() {
  const { t, view } = useApp();
  const v = useView();
  if (!isSampler(activeTrack(useSong()))) return null;
  return (
    <div className="spltabs" role="tablist" aria-label="Sampler">
      {v.rollTab === "sampler" && <ModeButton />}
      {(["notes", "sampler"] as const).map((k) => (
        <button key={k} role="tab" aria-selected={v.rollTab === k} className={v.rollTab === k ? "tgl on" : "tgl"} onClick={() => view.set({ rollTab: k })}>
          {t(k === "notes" ? "splNotes" : "splTab")}
        </button>
      ))}
    </div>
  );
}

const KEYS = 25;
const isBlack = (pitch: number) => [1, 3, 6, 8, 10].includes(pitch % 12);
const clamp = (v: number, a = 0, b = 1) => Math.max(a, Math.min(b, v));
/** Start and End, never closer than this (in %). */
const LEAST = 0.5;

export function SamplerView({ audio, track }: { audio: AudioLayer; track: Track }) {
  const { t, lang } = useApp();
  const actions = useActions();
  const v = useView();
  const song = useSong();
  useSyncExternalStore(audio.subscribe, audio.getVersion);
  useSyncExternalStore(actions.subscribe, actions.getVersion);
  const saved: SamplerSettings = track.sampler ?? { mode: "keyboard" };
  // What is being moved now, over what the song says; it goes once the song has it.
  const [moving, setMoving] = useState<SamplerChanges | null>(null);
  useEffect(() => setMoving(null), [track.id, track.sampler]);
  const s: SamplerSettings = useMemo(() => {
    if (!moving) return saved;
    const out: SamplerSettings = { ...saved, controls: { ...saved.controls, ...(moving.controls as Record<string, number>) } };
    return out;
  }, [track.sampler, moving]);
  const color = trackColor(track.color);
  const { sound } = s;
  const locked = !!track.frozen;
  const state = audio.samplerState(track.id);
  const names = (pitch: number) => noteName(pitch, v.noteNames, keyAt(song, song.context.cursor));

  /** Heard at once, not in the song yet. */
  const preview = (controls: NonNullable<SamplerChanges["controls"]>) => {
    if (locked) return;
    setMoving({ controls });
    audio.previewSampler(track.id, { ...saved, controls: { ...saved.controls, ...(controls as Record<string, number>) } });
  };
  const commit = (controls: SamplerChanges["controls"] | undefined) => {
    if (controls) actions.setSampler(track.id, { controls }, () => setMoving(null));
  };
  const change = (changes: SamplerChanges) => (locked ? actions.frozenTry() : actions.setSampler(track.id, changes));

  const [over, setOver] = useState(false);
  const drop = {
    onDragOver: (e: React.DragEvent) => {
      if (!e.dataTransfer.types.includes(SAMPLE_DRAG) && !e.dataTransfer.types.includes("Files")) return;
      e.preventDefault();
      e.stopPropagation();
      e.dataTransfer.dropEffect = "copy";
      if (!over) setOver(true);
    },
    onDragLeave: (e: React.DragEvent) => !e.currentTarget.contains(e.relatedTarget as Node | null) && setOver(false),
    onDrop: (e: React.DragEvent) => {
      const id = e.dataTransfer.getData(SAMPLE_DRAG);
      const file = [...e.dataTransfer.files].find((f) => /\.(wav|aiff?|flac|mp3|ogg)$/i.test(f.name));
      setOver(false);
      if (!id && !file) return;
      e.preventDefault();
      e.stopPropagation();
      void actions.playInSampler(id || file!, track.id);
    },
  };

  const rootNote = samplerValue(s, "root");
  const busy = actions.samplerBusy;
  return (
    <div className={over ? "spl over" : "spl"} style={{ "--trk": color } as React.CSSProperties} {...drop}>
      <div className="splhead">
        <h2 title={sound?.name}>{sound ? sound.name.replace(/\.[a-z0-9]{2,4}$/i, "") : t("splNoSound")}</h2>
        {sound && <span className="hint mono">{samplerText("attack", sound.seconds * 1000, lang)}</span>}
        {(busy || state === "loading") && <span className="hint" role="status">{t("splLoading")}</span>}
        {state === "failed" && !busy && <span className="splbad" role="status">{t("splMissing")}</span>}
        <button className={audio.pianoMode ? "tgl on splpiano" : "tgl splpiano"} aria-pressed={audio.pianoMode} title={t("splPianoHint")} onClick={() => audio.pianoFrom(SAMPLER_FIRST_SLICE)}>
          {t("splPiano")} <span className="kbd">Ctrl K</span>
        </button>
        <div className="splmodes" role="radiogroup" aria-label={t("splMode")}>
          {(["keyboard", "slices", "loop"] as const).map((m: SamplerMode) => (
            <button key={m} role="radio" aria-checked={s.mode === m} disabled={locked} className={s.mode === m ? "on" : ""} onClick={() => s.mode !== m && change({ mode: m })}>
              {t(m === "keyboard" ? "splKeyboard" : m === "slices" ? "splSlicesMode" : "splLoop")}
            </button>
          ))}
        </div>
      </div>
      {sound ? (
        <>
          <p className="hint splsay">{t(s.mode === "keyboard" ? "splSayKeyboard" : s.mode === "slices" ? "splSaySlices" : "splSayLoop")}</p>
          <Wave audio={audio} s={s} color={color} locked={locked} preview={preview} commit={commit} />
          <div className="splctl">
            {(["tune", "filter", "attack", "release", "volume", ...(s.mode === "slices" ? ["slices"] : s.mode === "loop" ? ["size"] : [])] as SamplerControlId[]).map((id) => (
              <Control key={id} id={id} s={s} track={track} locked={locked} preview={preview} commit={commit} />
            ))}
            {s.mode !== "slices" && (
              <div className="splroot" title={t(s.rootFrom === "heard" ? "splRootHeard" : s.rootFrom ? "splRootHint" : "splRootNone")}>
                <span>{t("splRoot")}</span>
                <span className="smpstep">
                  <button aria-label={t("splRootDown")} disabled={locked || rootNote <= 0} onClick={() => change({ controls: { root: rootNote - 1 }, rootFrom: "user" })}>−</button>
                  <span className="on mono">{s.rootFrom === "heard" ? "~ " : ""}{names(rootNote)}{s.rootFrom ? "" : " ?"}</span>
                  <button aria-label={t("splRootUp")} disabled={locked || rootNote >= 127} onClick={() => change({ controls: { root: rootNote + 1 }, rootFrom: "user" })}>+</button>
                </span>
              </div>
            )}
            <button className={s.reverse ? "tgl on" : "tgl"} aria-pressed={!!s.reverse} disabled={locked} onClick={() => change({ reverse: !s.reverse })}>
              {t("splReverse")}
            </button>
          </div>
        </>
      ) : (
        <div className="splempty">
          <p>{t("splEmpty")}</p>
          <div className="qbtns left">
            <button className="btn" onClick={() => actions.showSamples()}>{t("splFromSamples")}</button>
            <button className="btn" onClick={() => void actions.pickSamplerSound(track.id)}>{t("splFromFile")}</button>
          </div>
        </div>
      )}
      <Keys audio={audio} s={s} names={names} onRoot={(pitch) => change({ controls: { root: pitch }, rootFrom: "user" })} />
    </div>
  );
}

/** One control: a slider with its value. A double click takes it back to its usual one. */
function Control({ id, s, track, locked, preview, commit }: { id: SamplerControlId; s: SamplerSettings; track: Track; locked: boolean; preview: (c: NonNullable<SamplerChanges["controls"]>) => void; commit: (c: SamplerChanges["controls"] | undefined) => void }) {
  const { t, lang } = useApp();
  const c = samplerControl(id);
  const value = samplerValue(s, id);
  const last = useRef<number | null>(null);
  // While a lane moves it, the control does nothing: the window says so (docs/design.md, "Automated in an effect").
  const lane = !!track.automation?.[`inst:#${c.index}`]?.points.length;
  const done = () => {
    if (last.current === null) return;
    commit({ [id]: last.current });
    last.current = null;
  };
  const at = samplerToTravel(id, value);
  return (
    <label className={lane ? "splc lane" : "splc"} title={lane ? t("splAutomated") : t("splUsual")} onDoubleClick={() => !locked && commit({ [id]: c.usual })}>
      <span>{samplerLabel(id, t)}</span>
      <output className="mono">{lane ? "A · " : ""}{samplerText(id, value, lang)}</output>
      <input
        type="range"
        min={0}
        max={1000}
        step={c.whole ? 1000 / (c.max - c.min) : c.unit === "st" ? 1000 / (2 * (c.max - c.min)) : 1}
        disabled={locked}
        aria-valuetext={samplerText(id, value, lang)}
        style={{ "--at": `${at * 100}%` } as React.CSSProperties}
        value={Math.round(at * 1e6) / 1e3}
        onChange={(e) => {
          const next = samplerFromTravel(id, Number(e.target.value) / 1000);
          last.current = c.unit === "st" ? Math.round(next * 2) / 2 : next;
          preview({ [id]: last.current });
        }}
        onPointerUp={done}
        onKeyUp={done}
        onBlur={done}
      />
    </label>
  );
}

type Grip = "a" | "b" | "window";

/** The waveform, as it is heard: backwards it is seen turned round, and Start is still on the left. */
function Wave({ audio, s, color, locked, preview, commit }: { audio: AudioLayer; s: SamplerSettings; color: string; locked: boolean; preview: (c: NonNullable<SamplerChanges["controls"]>) => void; commit: (c: SamplerChanges["controls"] | undefined) => void }) {
  const { t, lang } = useApp();
  const [box, size] = useSize<HTMLDivElement>();
  const canvas = useRef<HTMLCanvasElement>(null);
  const last = useRef<SamplerChanges["controls"]>(undefined);
  const drag = useRef<{ grip: Grip; x: number; a: number; b: number; from: number; key: number | null } | null>(null);
  const raw = audio.peaks(s.sound!.file);
  const { seconds } = s.sound!;
  const peaks = useMemo(() => {
    // A sound longer than the engine keeps: only what it plays.
    const mine = raw?.subarray(0, Math.ceil(seconds * 100));
    return mine && s.reverse ? mine.slice().reverse() : mine;
  }, [raw, s.reverse, seconds]);
  const turn = (u: number) => (s.reverse ? 1 - u : u);
  const span = ([a, b]: [number, number]): [number, number] => (s.reverse ? [1 - b, 1 - a] : [a, b]);
  const [a, b] = span([samplerValue(s, "start") / 100, samplerValue(s, "end") / 100]);
  const loop = span(loopSpan(s));
  const slices = samplerValue(s, "slices");

  // What sounds now moves over the waveform: the keys held, from when each went down.
  useEffect(() => {
    let frame = 0;
    const draw = () => {
      const c = canvas.current && prepare(canvas.current);
      if (!c) return;
      const { ctx, width: w, height: h } = c;
      ctx.clearRect(0, 0, w, h);
      const held = audio.heldPitches();
      const [from, to] = s.mode === "loop" ? loop : [a, b];
      drawClipWave(ctx, 0, 0, w, h, T.lineOn, peaks, 0, seconds, 0.9);
      ctx.save();
      ctx.beginPath();
      ctx.rect(from * w, 0, (to - from) * w, h);
      ctx.clip();
      ctx.clearRect(from * w, 0, (to - from) * w, h);
      drawClipWave(ctx, 0, 0, w, h, color, peaks, 0, seconds, 1);
      ctx.restore();
      const speed = (pitch: number) => 2 ** ((samplerValue(s, "tune") + (s.mode === "slices" ? 0 : pitch - samplerValue(s, "root"))) / 12);
      if (s.mode === "slices") {
        const each = (b - a) / slices;
        ctx.font = "11px 'IBM Plex Mono', monospace";
        for (let i = 0; i < slices; i++) {
          const x = (a + i * each) * w;
          if (held.has(SAMPLER_FIRST_SLICE + i)) {
            ctx.globalAlpha = 0.2;
            ctx.fillStyle = color;
            ctx.fillRect(x, 0, each * w, h);
            ctx.globalAlpha = 1;
          }
          ctx.fillStyle = T.text2;
          if (i) ctx.fillRect(Math.round(x), 0, 1, h);
          if (each * w > 20) ctx.fillText(String(i + 1), x + 6, h - 8);
        }
      }
      if (s.mode !== "loop") {
        ctx.fillStyle = T.playhead;
        for (const [pitch, since] of held) {
          const n = s.mode === "slices" ? sliceOfKey(s, pitch) : 0;
          if (n === undefined) continue;
          const [x0, x1] = n ? span(sliceSpan(s, n)) : [a, b];
          const x = x0 + (((performance.now() - since) / 1000) * speed(pitch)) / seconds;
          if (x <= x1) ctx.fillRect(x * w, 0, 1.5, h);
        }
      }
      if (held.size) frame = requestAnimationFrame(draw);
    };
    draw();
    return () => cancelAnimationFrame(frame);
  });

  const move = (controls: NonNullable<SamplerChanges["controls"]>) => preview((last.current = controls));
  /** Start or End as they are seen, 0 to 1, into the file's own. */
  const edge = (grip: "a" | "b", u: number) => {
    const at = grip === "a" ? clamp(u, 0, b - LEAST / 100) : clamp(u, a + LEAST / 100, 1);
    move({ [(grip === "a") !== !!s.reverse ? "start" : "end"]: clamp(turn(at)) * 100 });
  };
  const windowTo = (from: number) => {
    const size = loop[1] - loop[0];
    const at = clamp(from, 0, 1 - size);
    move({ position: clamp(s.reverse ? 1 - at - size : at) * 100 });
  };
  const end = () => {
    if (drag.current?.key != null) audio.playKey(drag.current.key, false);
    drag.current = null;
    commit(last.current);
    last.current = undefined;
  };
  const down = (grip: Grip | null) => (e: React.PointerEvent<HTMLElement>) => {
    if (e.button !== 0) return;
    e.stopPropagation();
    const rect = box.current!.getBoundingClientRect();
    const x = (e.clientX - rect.left) / rect.width;
    e.currentTarget.setPointerCapture(e.pointerId);
    if (grip === null && s.mode !== "loop") {
      // A click on the waveform plays what is there.
      const n = Math.floor(((x - a) / (b - a)) * slices);
      const key = s.mode === "slices" ? (n >= 0 && n < slices ? SAMPLER_FIRST_SLICE + n : null) : samplerValue(s, "root");
      if (key !== null) audio.playKey(key, true);
      drag.current = { grip: "a", x, a, b, from: 0, key };
      return;
    }
    if (locked) return;
    drag.current = { grip: grip ?? "window", x, a, b, from: loop[0], key: null };
    if (grip === null) {
      drag.current.from = x - (loop[1] - loop[0]) / 2;
      windowTo(drag.current.from);
    }
  };
  const moved = (e: React.PointerEvent<HTMLElement>) => {
    const d = drag.current;
    if (!d || d.key !== null || !e.currentTarget.hasPointerCapture(e.pointerId)) return;
    const rect = box.current!.getBoundingClientRect();
    const by = (e.clientX - rect.left) / rect.width - d.x;
    if (d.grip === "window") windowTo(d.from + by);
    else edge(d.grip, (d.grip === "a" ? d.a : d.b) + by);
  };
  const keys = (grip: Grip) => (e: React.KeyboardEvent) => {
    const by = e.key === "ArrowLeft" ? -0.005 : e.key === "ArrowRight" ? 0.005 : 0;
    if (!by || locked) return;
    e.preventDefault();
    e.stopPropagation();
    if (grip === "window") windowTo(loop[0] + by);
    else edge(grip, (grip === "a" ? a : b) + by);
  };
  const handlers = (grip: Grip) => ({ onPointerDown: down(grip), onPointerMove: moved, onPointerUp: end, onPointerCancel: end, onKeyDown: keys(grip), onKeyUp: () => last.current && end() });
  const place = (u: number) => samplerText("attack", clamp(u) * seconds * 1000, lang);
  return (
    <div className="splwave" ref={box} onPointerDown={down(null)} onPointerMove={moved} onPointerUp={end} onPointerCancel={end}>
      <canvas ref={canvas} data-width={size.width} />
      {raw === null && <p className="hint">{t("splMissing")}</p>}
      {s.mode === "loop" ? (
        <button className="splwin" aria-label={`${t("splPosition")}: ${place(loop[0])}`} style={{ left: `${loop[0] * 100}%`, width: `${(loop[1] - loop[0]) * 100}%` }} {...handlers("window")} />
      ) : (
        <>
          <button className="splh" aria-label={`${t("splStart")}: ${place(a)}`} style={{ left: `${a * 100}%` }} {...handlers("a")}>
            <span>{t("splStart")}</span>
          </button>
          <button className="splh end" aria-label={`${t("splEnd")}: ${place(b)}`} style={{ left: `${b * 100}%` }} {...handlers("b")}>
            <span>{t("splEnd")}</span>
          </button>
        </>
      )}
    </div>
  );
}

/** Two octaves of keys, played with the mouse; with the computer keyboard as a piano, its letters. */
function Keys({ audio, s, names, onRoot }: { audio: AudioLayer; s: SamplerSettings; names: (pitch: number) => string; onRoot: (pitch: number) => void }) {
  const { t } = useApp();
  const actions = useActions();
  const held = audio.heldPitches();
  const pressed = useRef<number | null>(null);
  const { pianoMode } = audio;
  const { base } = audio.keyboard;
  // C3 to C5, or from where the computer keyboard plays.
  const low = pianoMode && (base < SAMPLER_FIRST_SLICE || base + 15 > SAMPLER_FIRST_SLICE + KEYS - 1) ? base : SAMPLER_FIRST_SLICE;
  const letters = new Map(pianoMode ? Object.entries(NOTE_KEYS).map(([code, n]) => [base + n, code.slice(3)]) : []);
  const all = Array.from({ length: KEYS }, (_, i) => low + i).filter((p) => p <= 127);
  const wide = 100 / all.filter((p) => !isBlack(p)).length;
  const press = (pitch: number | null) => {
    if (pitch === pressed.current) return;
    if (pressed.current !== null) audio.playKey(pressed.current, false);
    pressed.current = pitch;
    if (pitch !== null) audio.playKey(pitch, true);
  };
  useEffect(() => () => press(null), []);
  const under = (e: React.PointerEvent) => {
    const key = document.elementFromPoint(e.clientX, e.clientY)?.closest<HTMLElement>("[data-pitch]");
    return key ? Number(key.dataset.pitch) : null;
  };
  let whites = 0;
  return (
    <div className="splkeysbox">
      <div
        className="splkeys"
        onPointerDown={(e) => {
          if (e.button !== 0) return;
          e.preventDefault();
          press(under(e));
        }}
        onPointerMove={(e) => pressed.current !== null && e.buttons & 1 && press(under(e))}
        onPointerUp={() => press(null)}
        onPointerLeave={() => press(null)}
        onPointerCancel={() => press(null)}
      >
        {all.map((pitch) => {
          const black = isBlack(pitch);
          const left = black ? whites * wide - wide * 0.3 : whites * wide;
          if (!black) whites++;
          const slice = s.mode === "slices" ? sliceOfKey(s, pitch) : undefined;
          const cls = ["splk", black ? "b" : "w", held.has(pitch) ? "dn" : "", s.mode !== "slices" && pitch === samplerValue(s, "root") ? "root" : "", s.mode === "slices" && slice === undefined ? "mute" : ""];
          return (
            <button
              key={pitch}
              tabIndex={-1}
              data-pitch={pitch}
              className={cls.filter(Boolean).join(" ")}
              aria-label={slice === undefined ? names(pitch) : t("splSlice", { n: slice })}
              style={{ left: `${left}%`, width: `${black ? wide * 0.6 : wide}%` }}
              onContextMenu={(e) => {
                e.preventDefault();
                if (s.mode !== "slices" && s.sound) actions.menu(e.clientX, e.clientY, [{ label: names(pitch), header: true }, { label: t("splRootHere"), run: () => (actions.closeMenus(), onRoot(pitch)) }]);
              }}
            >
              <span>{letters.get(pitch) ?? ""}</span>
              <span>{slice ?? (!black && pitch % 12 === 0 ? names(pitch) : "")}</span>
            </button>
          );
        })}
      </div>
    </div>
  );
}
