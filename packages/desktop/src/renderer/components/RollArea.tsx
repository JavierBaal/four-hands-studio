/**
 * The piano roll proper: rulers, keyboard, notes and velocity lane (docs/design.md, 6.1
 * items 4–6). Draws, and passes the pointer to the Editor (editor.ts).
 */
import { useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { CURVE_DEFAULT, type Note, type Song, barAt, isAudioTrack, isTransitions, keyAt, orderedTracks, trackParts } from "@fourhands/core";
import { activeTrack, notesByTrack, trackColors, useApp, useSize, useSong, useView } from "../context.js";
import { transitionName, transitionsKeyboard } from "../../shared/transitions.js";
import { durationName, noteName, scalePitchClasses } from "../music.js";
import { hitTest } from "../roll/edit.js";
import { clipPeaks, drawClipWave, drawCurve, drawGrid, drawKeyboard, drawNotes, drawPartEdges, drawPedal, drawStroke, drawVelocity, prepare } from "../roll/draw.js";
import { T, trackColor } from "../theme.js";
import { currentProposal, proposalNotes } from "../proposals.js";
import { type RollView, xToTick, yToPitch } from "../roll/geometry.js";
import { type Editor, modKey } from "../editor.js";
import type { AudioLayer } from "../audio-layer.js";
import { AiOverlay } from "./AiPresence.js";
import { AnnotationRuler, BarRuler, FormRuler, HarmonyRuler, KeyRuler, NOTE_LANE, TempoRuler, annotationLanes, hasAnnotationRuler, hasKeyRuler, hasTempoRuler } from "./Rulers.js";
import { useActions } from "../context.js";
import { CURSORS } from "../cursors.js";

export interface RollAreaProps {
  v: RollView;
  editor: Editor;
  audio: AudioLayer;
  playhead: number | null;
  onResize(size: { width: number; height: number }): void;
  onWheel(e: WheelEvent): void;
  onKeyPress(pitch: number): void;
}

type PointerHandler = (e: React.PointerEvent<HTMLElement>) => void;

function local(e: { clientX: number; clientY: number; currentTarget: Element }): { x: number; y: number } {
  const r = e.currentTarget.getBoundingClientRect();
  return { x: e.clientX - r.left, y: e.clientY - r.top };
}

const mods = (e: { shiftKey: boolean; altKey: boolean; ctrlKey: boolean; metaKey: boolean }) => ({ shift: e.shiftKey, alt: e.altKey, mod: modKey(e) });

export function RollArea({ v, editor, audio, playhead, onResize, onWheel, onKeyPress }: RollAreaProps) {
  const { t, lang, replica } = useApp();
  // H3.2: a label over the note under the mouse (pitch, velocity, length), after a short pause.
  const [hover, setHover] = useState<{ id: string; x: number; y: number } | null>(null);
  const hoverTimer = useRef(0);
  const clearHover = () => {
    clearTimeout(hoverTimer.current);
    setHover(null);
  };
  const song = useSong();
  const view = useView();
  const track = activeTrack(song);
  const [gridRef, size] = useSize<HTMLDivElement>();
  const keysRef = useRef<HTMLCanvasElement>(null);
  const notesRef = useRef<HTMLCanvasElement>(null);
  const velRef = useRef<HTMLCanvasElement>(null);
  const headRef = useRef<HTMLCanvasElement>(null);
  const { view: viewStore } = useApp();
  useSyncExternalStore(audio.subscribe, audio.getVersion);
  const playing = audio.player.playing;

  // Playhead on its own layer while playing, so the notes are not redrawn every frame.
  // The view turns the page when the playhead leaves it.
  useEffect(() => {
    const canvas = headRef.current;
    if (!canvas) return;
    let frame = 0;
    const draw = () => {
      const s = prepare(canvas);
      const pos = audio.player.position();
      if (s && pos !== null) {
        const vs = viewStore.state;
        const span = s.width / vs.pxPerTick;
        // Turning the page slides (a short glide), so the eye can follow the music.
        if (!audio.player.countingIn() && !viewStore.moving && (pos < vs.startTick || pos > vs.startTick + span * 0.97)) {
          viewStore.animate({ startTick: Math.max(0, pos - span * 0.03) }, 220);
        }
        const x = (pos - viewStore.state.startTick) * vs.pxPerTick;
        s.ctx.globalAlpha = 0.85;
        s.ctx.fillStyle = T.playhead;
        s.ctx.fillRect(Math.round(x) - 1, 0, 2, s.height);
      }
      if (audio.player.playing) frame = requestAnimationFrame(draw);
    };
    draw();
    return () => cancelAnimationFrame(frame);
  }, [playing]);
  const byTrack = useMemo(() => notesByTrack(song), [replica.version]);
  const colors = useMemo(() => trackColors(song), [replica.version]);
  useSyncExternalStore(editor.subscribe, editor.getVersion);
  const overlay = editor.overlay;
  editor.v = v;

  useLayoutEffect(() => {
    if (size.width > 0) onResize(size);
  }, [size.width, size.height]);

  // Wheel: native listener, because React's is passive and cannot prevent the page from scrolling.
  useEffect(() => {
    const el = notesRef.current;
    if (!el) return;
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, [onWheel]);

  const own = useMemo(() => {
    const list = track ? (byTrack.get(track.id) ?? []) : [];
    if (!overlay.preview && !overlay.creating.length && !overlay.hidden) return list;
    const out = list.filter((n) => !overlay.hidden?.has(n.id)).map((n) => overlay.preview?.get(n.id) ?? n);
    return overlay.creating.length ? [...out, ...overlay.creating] : out;
  }, [byTrack, track?.id, overlay.preview, overlay.creating, overlay.hidden]);

  const ghosts = useMemo(() => {
    const list: { note: Note; color: string }[] = [];
    for (const id of song.trackOrder) {
      if (id === track?.id || song.tracks[id]?.mute) continue;
      const color = colors.get(id)!;
      for (const note of byTrack.get(id) ?? []) list.push({ note, color });
    }
    return list;
  }, [byTrack, colors, track?.id]);

  const selected = useMemo(() => new Set(song.context.selection), [replica.version]);

  // H4, proposal mode: the notes of the pending proposal, with a dashed outline (docs/design.md, 2.6).
  const pending = currentProposal(replica.undo.proposals);
  const proposed = useMemo(() => (pending && !pending.stale && track ? proposalNotes(song, pending, track.id) : []), [replica.version, pending, track?.id]);

  useEffect(() => {
    let frame = 0;
    const draw = () => {
      const keys = keysRef.current && prepare(keysRef.current);
      if (keys) drawKeyboard(keys, v, view.noteNames, isTransitions(track) ? transitionsKeyboard(lang) : track?.output === "plugin" ? audio.libraryCard(track.library?.id) : undefined);
      const notes = notesRef.current && prepare(notesRef.current);
      const now = performance.now();
      const fresh = new Map<string, number>();
      for (const [id, at] of replica.fresh) {
        const age = (now - at) / 250;
        if (age >= 1) replica.fresh.delete(id);
        else if (song.notes[id]?.shapedBy.by === "ai") fresh.set(id, age);
      }
      if (notes) {
        // H4: the scale of the key in force in the middle of the view.
        drawGrid(notes, v, song.meter, view.scale ? scalePitchClasses(keyAt(song, v.startTick + v.width / v.pxPerTick / 2)) : null);
        // Parts (ESTUDIO_EDICION_ARREGLO.md, phase 1): where each part of the track starts and ends,
        // and its name on top, so a phrase is seen here too.
        if (track) drawPartEdges(notes, v, trackParts(song, track.id), colors.get(track.id) ?? T.text2);
        drawNotes(notes, v, {
          notes: own,
          ghosts,
          selected,
          authorship: view.authorship,
          frozen: !!track?.frozen,
          offColor: track ? colors.get(track.id) : undefined,
          scale: null,
          names: view.noteNames,
          keyName: isTransitions(track) ? (pitch) => transitionName(pitch, lang) : undefined,
          song,
          band: null,
          playhead,
          fresh,
          drift: overlay.drift,
          proposal: proposed,
        });
        if (overlay.marquee) {
          // Rubber band: dashed, neutral (no token of its own; uses the selected-note ring colour).
          const m = overlay.marquee;
          notes.ctx.strokeStyle = T.selectNote;
          notes.ctx.globalAlpha = 0.6;
          notes.ctx.setLineDash([3, 3]);
          notes.ctx.strokeRect(Math.min(m.x0, m.x1) + 0.5, Math.min(m.y0, m.y1) + 0.5, Math.abs(m.x1 - m.x0), Math.abs(m.y1 - m.y0));
          notes.ctx.setLineDash([]);
          notes.ctx.globalAlpha = 1;
        }
      }
      const vel = velRef.current && prepare(velRef.current);
      if (vel && view.lane === "velocity") drawVelocity(vel, v, own, selected, view.authorship, track ? colors.get(track.id) : undefined);
      if (vel && view.lane === "pedal") drawPedal(vel, v, overlay.pedalPreview ?? track?.pedal ?? []);
      if (vel && (view.lane === "expression" || view.lane === "modulation"))
        drawCurve(vel, v, overlay.curvePreview ?? track?.curves?.[view.lane] ?? [], CURVE_DEFAULT[view.lane]);
      if (vel && overlay.stroke) drawStroke(vel, overlay.stroke);
      if (fresh.size > 0 && !matchMedia("(prefers-reduced-motion: reduce)").matches) frame = requestAnimationFrame(draw);
    };
    draw();
    return () => cancelAnimationFrame(frame);
  });

  // A frozen track's notes: to look at, zoom and move around in, not to change.
  const refused = (e: React.PointerEvent | React.MouseEvent): boolean => {
    if (!track?.frozen) return false;
    e.preventDefault();
    actionsForNotes.frozenTry();
    return true;
  };
  const notesDown: PointerHandler = (e) => {
    const at = local(e);
    if (e.button === 0 && view.tool !== "zoom" && (view.tool !== "arrow" || view.pencilHeld || hitTest(own, v, at.x, at.y)) && refused(e)) return;
    if (e.button === 0) e.currentTarget.setPointerCapture(e.pointerId);
    const p = local(e);
    editor.pointerDown(p.x, p.y, e.button, mods(e));
  };

  const formEmpty = Object.keys(song.sections).length === 0;
  const harmonyEmpty = Object.keys(song.harmony).length === 0;
  const actionsForNotes = useActions();
  const notesShown = hasAnnotationRuler(song, actionsForNotes.typing?.kind === "annotation");
  const notesHeight = 6 + NOTE_LANE * annotationLanes(song, v);
  // H4: Tempo and Key rulers only when the song changes tempo or key (or a change is being typed).
  const tempoShown = hasTempoRuler(song, actionsForNotes.typing?.kind === "tempoChange");
  const keyShown = hasKeyRuler(song);
  // A1: the audio tracks marked to show over the piano roll, a row each, under the harmony.
  const guides = orderedTracks(song).filter((tr) => tr.guide && isAudioTrack(tr));
  const rows = `${formEmpty ? 30 : 24}px ${notesShown ? `${notesHeight}px ` : ""}${tempoShown ? "24px " : ""}${keyShown ? "24px " : ""}${harmonyEmpty ? 30 : 24}px ${guides.map(() => `${GUIDE_ROW}px `).join("")}24px minmax(0, 1fr) 64px`;
  const from = barAt(song.meter, v.startTick);
  const to = barAt(song.meter, v.startTick + v.width / v.pxPerTick);

  return (
    <div className="grid2" style={{ gridTemplateRows: rows }}>
      <div className="rlab" style={{ height: "auto" }}>
        {t("form")}
      </div>
      <div className="rrow form" style={{ height: "auto" }}>
        <FormRuler song={song} v={v} t={t} />
      </div>
      {notesShown && (
        <>
          <div className="rlab" style={{ height: "auto" }}>
            {t("annotationsRuler")}
          </div>
          <div className="rrow notes" style={{ height: "auto" }}>
            <AnnotationRuler song={song} v={v} t={t} />
          </div>
        </>
      )}
      {tempoShown && (
        <>
          <div className="rlab">{t("tempoRuler")}</div>
          <div className="rrow tempo">
            <TempoRuler song={song} v={v} t={t} />
          </div>
        </>
      )}
      {keyShown && (
        <>
          <div className="rlab">{t("keyRuler")}</div>
          <div className="rrow keys">
            <KeyRuler song={song} v={v} t={t} />
          </div>
        </>
      )}
      <div className="rlab" style={{ height: "auto" }}>
        {t("harmony")}
      </div>
      <div className="rrow harmony" style={{ height: "auto" }}>
        <HarmonyRuler song={song} v={v} t={t} />
      </div>
      {guides.map((g) => (
        <GuideRow key={g.id} song={song} trackId={g.id} v={v} audio={audio} />
      ))}
      <div className="rlab">{t("bar")}</div>
      <div
        className="rrow bars"
        onPointerDown={(e) => {
          e.currentTarget.setPointerCapture(e.pointerId);
          editor.rulerDown(local(e).x);
        }}
        onPointerMove={(e) => e.currentTarget.hasPointerCapture(e.pointerId) && editor.rulerMove(local(e).x)}
        onPointerUp={(e) => editor.rulerUp(local(e).x)}
        onDoubleClick={() => editor.clearLoop()}
        onContextMenu={(e) => (e.preventDefault(), actionsForNotes.barMenu(xToTick(v, local(e).x), e.clientX, e.clientY))}
      >
        <BarRuler song={song} v={v} t={t} />
      </div>
      <div className="keys">
        <canvas ref={keysRef} onPointerDown={(e) => onKeyPress(yToPitch(v, local(e).y))} />
      </div>
      <div
        className="pgrid"
        ref={gridRef}
        aria-label={t("notesOf", { track: track?.name ?? "", from, to })}
        role="img"
        // A MIDI phrase dragged in (out of a plugin, from the file browser) lands on this track,
        // where it is let go of (midi-drop.ts); other files go on to the window.
        onDragOver={(e) => {
          if (!e.dataTransfer.types.includes("Files")) return;
          e.preventDefault();
          e.dataTransfer.dropEffect = "copy";
        }}
        onDrop={(e) => {
          const files = [...e.dataTransfer.files];
          const canvas = notesRef.current;
          if (!files.length || !canvas) return;
          e.preventDefault();
          e.stopPropagation();
          const x = e.clientX - canvas.getBoundingClientRect().left;
          void actionsForNotes.dropFiles(files, { trackId: track?.id ?? null, tick: xToTick(v, x) });
        }}
      >
        <canvas
          ref={notesRef}
          style={{ cursor: overlay.cursor }}
          onPointerDown={(e) => {
            clearHover();
            // A click among the notes gives the editing keys back to them.
            if (view.partSel.length) actionsForNotes.selectParts([]);
            notesDown(e);
          }}
          onPointerMove={(e) => {
            const p = local(e);
            editor.pointerMove(p.x, p.y, mods(e));
            const hit = e.buttons === 0 ? hitTest(own, v, p.x, p.y) : null;
            if (!hit) clearHover();
            else if (hit.note.id !== hover?.id) {
              clearTimeout(hoverTimer.current);
              setHover(null);
              const id = hit.note.id;
              hoverTimer.current = window.setTimeout(() => setHover({ id, x: p.x, y: p.y }), 350);
            }
          }}
          onPointerLeave={clearHover}
          onPointerUp={(e) => {
            const p = local(e);
            editor.pointerUp(p.x, p.y);
          }}
          onPointerCancel={() => editor.escape()}
          onDoubleClick={(e) => {
            if (refused(e)) return;
            const p = local(e);
            editor.doubleClick(p.x, p.y);
          }}
          onContextMenu={(e) => {
            e.preventDefault();
            const p = local(e);
            editor.contextMenu(p.x, p.y, e.clientX, e.clientY);
          }}
        />
        <canvas ref={headRef} className="playhead-layer" />
        {track && isAudioTrack(track) && (
          // A1 (sketch audio_7): an audio track has no notes to edit here.
          <div className="audionote">
            <div>
              <p className="audionotetitle">{t("audioRollTitle", { name: track.name })}</p>
              <p>{t("audioRollBody")}</p>
            </div>
          </div>
        )}
        <AiOverlay v={v} />
        {hover && <NoteLabel note={own.find((n) => n.id === hover.id)} x={hover.x} y={hover.y} width={size.width} />}
      </div>
      <div className="vtab" role="tablist">
        <button role="tab" className={view.lane === "velocity" ? "vtabb on" : "vtabb"} aria-selected={view.lane === "velocity"} onClick={() => viewStore.set({ lane: "velocity" })}>
          <span className="lfull">{t("velocity")}</span>
          <span className="lshort">{t("velocityShort")}</span>
        </button>
        <button role="tab" className={view.lane === "pedal" ? "vtabb on" : "vtabb"} aria-selected={view.lane === "pedal"} onClick={() => viewStore.set({ lane: "pedal" })}>
          <span className="lfull">{t("pedal")}</span>
          <span className="lshort">{t("pedalShort")}</span>
        </button>
        {(["expression", "modulation"] as const).map((k) => (
          <button
            key={k}
            role="tab"
            className={view.lane === k ? "vtabb on" : "vtabb"}
            aria-selected={view.lane === k}
            title={t(k === "expression" ? "expressionLane" : "modulationLane")}
            onClick={() => viewStore.set({ lane: k })}
          >
            <span className="lfull">{t(k)}</span>
            <span className="lshort">{t(k === "expression" ? "expressionShort" : "modulationShort")}</span>
          </button>
        ))}
      </div>
      <div className="vlane">
        <canvas
          ref={velRef}
          style={{ cursor: view.lane === "pedal" ? overlay.cursor : view.tool === "eraser" ? CURSORS.eraser : CURSORS.pencil }}
          onPointerDown={(e) => {
            if (e.button !== 0 || refused(e)) return;
            e.currentTarget.setPointerCapture(e.pointerId);
            const p = local(e);
            if (view.lane === "pedal") editor.pedalDown(p.x, mods(e));
            else if (view.lane === "expression" || view.lane === "modulation") editor.curveDown(view.lane, p.x, p.y, e.currentTarget.clientHeight, mods(e));
            else editor.velocityDown(p.x, p.y, e.currentTarget.clientHeight, mods(e));
          }}
          onPointerMove={(e) => {
            const p = local(e);
            if (view.lane === "pedal") {
              editor.pedalMove(p.x, mods(e));
              return;
            }
            if (!e.currentTarget.hasPointerCapture(e.pointerId)) return;
            if (view.lane === "expression" || view.lane === "modulation") editor.curveMove(p.x, p.y, mods(e));
            else editor.velocityMove(p.x, p.y, mods(e));
          }}
          onPointerUp={(e) => {
            const p = local(e);
            editor.pointerUp(p.x, p.y);
          }}
          onDoubleClick={(e) => view.lane === "pedal" && editor.pedalDoubleClick(local(e).x)}
          onContextMenu={(e) => {
            e.preventDefault();
            editor.laneMenu(view.lane, local(e).x, e.clientX, e.clientY);
          }}
        />
        {(view.lane === "expression" || view.lane === "modulation") && !(track?.curves?.[view.lane]?.length) && !overlay.curvePreview?.length && (
          <span className="lanehint">{t(view.lane === "expression" ? "expressionEmpty" : "modulationEmpty")}</span>
        )}
      </div>
    </div>
  );
}

/** Label over a note: what a musician reads (docs/design.md tokens, like the context menu). */
function NoteLabel({ note, x, y, width }: { note: Note | undefined; x: number; y: number; width: number }) {
  const { t, lang } = useApp();
  const view = useView();
  const song = useSong();
  if (!note) return null;
  const kit = isTransitions(song.tracks[note.trackId]) ? transitionName(note.pitch, lang) : undefined;
  const parts = [kit ?? noteName(note.pitch, view.noteNames, keyAt(song, note.start)), `${t("velocity").toLowerCase()} ${note.velocity}`, durationName(note.duration, lang)];
  return (
    <div className="notetip" role="tooltip" style={x > width - 240 ? { right: width - x + 12, top: Math.max(4, y - 30) } : { left: x + 12, top: Math.max(4, y - 30) }}>
      {parts.join(" · ")}
    </div>
  );
}

/** Height of an audio track's row over the piano roll (A1). */
const GUIDE_ROW = 36;

/**
 * A1 (sketch audio_8): an audio track over the piano roll, its clips' waveform lined up with the
 * bars, to see where the voice breathes while writing over it in a MIDI track.
 */
function GuideRow({ song, trackId, v, audio }: { song: Song; trackId: string; v: RollView; audio: AudioLayer }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const track = song.tracks[trackId]!;
  const color = trackColor(track.color);
  useEffect(() => {
    const canvas = ref.current;
    const s = canvas && prepare(canvas);
    if (!s) return;
    const X = (tick: number) => (tick - v.startTick) * v.pxPerTick;
    for (const p of trackParts(song, trackId)) {
      if (!p.audio) continue;
      const x0 = X(p.start);
      const x1 = X(p.end);
      if (x1 < 0 || x0 > s.width) continue;
      s.ctx.fillStyle = color;
      s.ctx.globalAlpha = 0.12;
      s.ctx.fillRect(x0, 2, x1 - x0, s.height - 4);
      s.ctx.globalAlpha = 1;
      drawClipWave(s.ctx, x0, 3, x1 - x0, s.height - 6, color, clipPeaks(p.audio, audio.peaks(p.audio.file)), p.audio.offset, p.audio.seconds);
    }
  });
  return (
    <>
      <div className="rlab guidelab" style={{ color }} title={track.name}>
        {track.name}
      </div>
      <div className="rrow guide">
        <canvas ref={ref} />
      </div>
    </>
  );
}
