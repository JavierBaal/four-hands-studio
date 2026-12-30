/**
 * Arrangement (docs/design.md, 6.1 item 2): track headers, sections strip, one lane per
 * track with its notes in miniature, and the rectangle of what the piano roll shows.
 *
 * - Lanes: clicking makes that track the active one; dragging the rectangle (or anywhere) pans the
 *   piano roll continuously, following the mouse.
 * - Headers: double click renames, right click opens the track menu, dragging reorders.
 * - "Añadir pista" under the headers opens the instrument palette.
 */
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { type Part, type Song, frozenStale, barStart, barTicks, bpmAt, clipShape, clipTickAt, clipWarp, fitsBefore, isAudioTrack, isOwnInstrument, orderedSections, orderedTracks, partAt, partNotes, repeatShifts, trackParts, warpStretches } from "@fourhands/core";
import type { PartsView } from "../roll/draw.js";
import { activeTrack, notesByTrack, trackColors, useActions, useApp, useSize, useSong, useView } from "../context.js";
import { arrangementTotal, drawArrangement, drawArrangementViewport, drawAutomationRows, prepare, waveBox } from "../roll/draw.js";
import { type Grip, draggedFade, draggedGain, drawnShape, gripAt, gripSpots } from "../roll/clip-grips.js";
import { type ArrangementRow, LANE_MAX, LANE_MIN, arrangementRows, laneHeight, rowAt } from "../roll/arrangement-rows.js";
import { addPoint, drawStroke, eraseBetween, fromFraction, movePoint, pointAt, snapTick, toFraction } from "../roll/automation-edit.js";
import type { AutoPoint } from "@fourhands/core";
import { formatBpm, formatGain, formatSeconds, signed } from "../../shared/clip-fit.js";
import { busList, findInsert, insertName, laneValueAt, laneValueText, lanesOf, paramDefs, parseLaneKey } from "@fourhands/core";
import { staticValue } from "../../shared/automation.js";
import { paramLabel } from "../../shared/param-labels.js";
import { SIZE, T, trackColor } from "../theme.js";
import type { MenuItem } from "../editor.js";
import { gridTicks, snapNearest } from "../roll/geometry.js";
import type { AudioLayer } from "../audio-layer.js";
import { InlineEdit } from "./InlineEdit.js";
import { Fader } from "./Fader.js";
import { Splitter } from "./Splitter.js";
import { SoundOriginIcon } from "./SidePanel.js";
import { FrozenIcon, PluginWindowIcon, WaveIcon } from "./Icons.js";
import { SOUND_DRAG } from "./SoundsBrowser.js";
import { SAMPLE_DRAG } from "./SamplesBrowser.js";
import { LAYOUT_DEFAULTS } from "../view.js";
import { formatDb, formatPan } from "../../shared/mix.js";
import type { Track } from "@fourhands/core";

export interface ArrangementProps {
  compact: boolean;
  /** Ticks currently visible in the piano roll. */
  visible: { start: number; end: number } | null;
  onSelectTrack(id: string): void;
  /** Puts the left edge of the piano roll at a tick; `animate` for jumps, not for drags. */
  onPan(startTick: number, animate: boolean): void;
  onToggle(id: string, field: "mute" | "solo"): void;
  /** Height the user dragged (splitter), or null for as tall as the tracks need. */
  height?: number | null;
  /** The player: its position draws the playhead over the lanes while playing (19/10/2026). */
  audio?: AudioLayer;
}

interface HeaderDrag {
  id: string;
  y0: number;
  dy: number;
  moved: boolean;
}

/**
 * A part being worked on in the arrangement: moved (with the parts selected with it), one edge
 * dragged, or one of an audio clip's handles (A2; `from`: the volume it had).
 */
type PartGesture =
  | { kind: "move"; ids: string[]; hit: string; x0: number; y0: number; grabTick: number; anchor: number; row: number; moved: boolean }
  | { kind: "resize"; id: string; edge: "start" | "end"; minStart: number; maxStart: number; minEnd: number; maxEnd: number }
  | { kind: "shape"; id: string; grip: Grip; x0: number; y0: number; from: number; moved: boolean };

export function Arrangement({ compact, visible, onSelectTrack, onPan, onToggle, height = null, audio }: ArrangementProps) {
  const { t, replica, view, lang } = useApp();
  useView();
  const actions = useActions();
  // Sounds dragged from the Sonidos browser: onto a track, or under the tracks.
  const [soundOver, setSoundOver] = useState<string | null>(null);
  const soundFrom = (e: React.DragEvent) => {
    const key = e.dataTransfer.getData(SOUND_DRAG);
    return key ? (audio?.soundCatalog(lang, t("sndBuiltIn")).find((i) => i.key === key) ?? null) : null;
  };
  const laneTrack = (e: React.DragEvent) => {
    // `.lanes` scrolls with the arrangement, so its own top already moves with the scroll: no
    // `scrollTop` here (the canvas, kept in sight with `top: scrollTop`, is what needs it).
    const rect = e.currentTarget.getBoundingClientRect();
    const row = rowAt(rows, e.clientY - rect.top);
    return row?.kind === "track" ? (song.tracks[row.id] ?? null) : null;
  };
  const dragsSound = (e: React.DragEvent) => e.dataTransfer.types.includes(SOUND_DRAG) || e.dataTransfer.types.includes(SAMPLE_DRAG);
  /** A sample let go of: on that track if it is of audio, on a new one otherwise. */
  const dropSample = (e: React.DragEvent, trackId: string | null, tick: number) => {
    const id = e.dataTransfer.getData(SAMPLE_DRAG);
    if (id) void actions.addSample(id, { trackId, tick });
    return !!id;
  };
  // Files dragged in (a MIDI phrase out of a plugin, a .mid from the file browser): MIDI lands
  // on the track under the mouse; anything else goes on to the window's own handling.
  const dragsFiles = (e: React.DragEvent) => e.dataTransfer.types.includes("Files");
  const dropFilesAt = (e: React.DragEvent, trackId: string | null, tick: number) => {
    const files = [...e.dataTransfer.files];
    if (!files.length) return;
    e.preventDefault();
    e.stopPropagation();
    setSoundOver(null);
    void actions.dropFiles(files, { trackId, tick });
  };
  const soundDrop = (trackId: string | null) => ({
    onDragOver: (e: React.DragEvent) => {
      if (dragsFiles(e)) {
        e.preventDefault();
        e.stopPropagation();
        e.dataTransfer.dropEffect = "copy";
        if (soundOver !== (trackId ?? "new")) setSoundOver(trackId ?? "new");
        return;
      }
      if (!dragsSound(e)) return;
      e.preventDefault();
      e.stopPropagation();
      e.dataTransfer.dropEffect = "copy";
      if (soundOver !== (trackId ?? "new")) setSoundOver(trackId ?? "new");
    },
    onDragLeave: () => setSoundOver(null),
    onDrop: (e: React.DragEvent) => {
      // On a track's header, MIDI goes to that track at the cursor; under the tracks, new tracks.
      if (dragsFiles(e)) return dropFilesAt(e, trackId, song.context.cursor);
      if (!dragsSound(e)) return;
      e.preventDefault();
      e.stopPropagation();
      setSoundOver(null);
      if (dropSample(e, trackId, song.context.cursor)) return;
      const item = soundFrom(e);
      if (!item) return;
      if (trackId) actions.applySound(trackId, item);
      else void actions.addTrackWithSound(item);
    },
  });
  const song = useSong();
  const tracks = orderedTracks(song);
  const active = activeTrack(song);
  const laneHeight = compact ? SIZE.arrangeLaneCompact : SIZE.arrangeLane;
  // F2.4 (AU3): rows with the automation lanes the user opened and the "Buses" group.
  const vs = useView();
  const opened = useMemo(() => new Set(vs.autoOpen), [vs.autoOpen]);
  // A1: audio files being prepared (song-actions.ts, dropAudio) and the waveforms coming in.
  useSyncExternalStore(actions.subscribe, actions.getVersion);
  useSyncExternalStore(audio?.subscribe ?? noSubscribe, audio?.getVersion ?? noVersion);
  const freezing = audio?.freezing;
  const pending = actions.audioPending;
  // New tracks on their way take room under the tracks, a row each.
  const pendingRows = pending && !pending.trackId ? pending.names.length : 0;
  const { rows, bottom } = useMemo(
    () => arrangementRows(song, SIZE.arrangeStrip, { track: laneHeight, lane: SIZE.autoLane, group: SIZE.autoGroup, bus: SIZE.autoBus, add: SIZE.autoAdd, gap: SIZE.addTrackRow + pendingRows * laneHeight }, opened, vs.busesOpen, compact, vs.laneHeights),
    [replica.version, opened, vs.busesOpen, compact, laneHeight, vs.laneHeights, pendingRows],
  );
  const trackY = useMemo(() => new Map(rows.filter((r) => r.kind === "track").map((r) => [(r as { id: string }).id, r.y])), [rows]);
  const toggleOpen = (owner: string) => view.set({ autoOpen: opened.has(owner) ? vs.autoOpen.filter((o) => o !== owner) : [...vs.autoOpen, owner] });
  // Editing a lane (F2.4, AU3): the gesture's points until it is committed, the chosen point, the
  // value shown while dragging, and a point's value being typed.
  const [preview, setPreview] = useState<{ owner: string; key: string; points: AutoPoint[] } | null>(null);
  const [selPoint, setSelPoint] = useState<{ owner: string; key: string; index: number } | null>(null);
  const [valueTip, setValueTip] = useState<{ x: number; y: number; text: string } | null>(null);
  const [typingPoint, setTypingPoint] = useState<{ owner: string; key: string; index: number; x: number; y: number } | null>(null);
  const gesture = useRef<LaneGesture | null>(null);
  // Supr deletes the chosen point, before the piano roll's shortcuts see the key (they would
  // delete notes).
  useEffect(() => {
    if (!selPoint) return;
    const onKey = (e: KeyboardEvent) => {
      if ((e.key !== "Delete" && e.key !== "Backspace") || (e.target as HTMLElement)?.closest?.("input, textarea")) return;
      const lane = lanesOf(song, selPoint.owner)[selPoint.key];
      if (!lane || !lane.points[selPoint.index]) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      actions.setLane(selPoint.owner, selPoint.key, lane.points.filter((_, i) => i !== selPoint.index), "hAutoPoint");
      setSelPoint(null);
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [selPoint, replica.version]);
  // A lane just started may be below what is in sight.
  const fresh = actions.freshLane && `${actions.freshLane.owner}|${actions.freshLane.key}`;
  useEffect(() => {
    if (!fresh) return;
    const calm = matchMedia("(prefers-reduced-motion: reduce)").matches;
    document.querySelector(".alh.fresh")?.scrollIntoView({ block: "center", behavior: calm ? "auto" : "smooth" });
  }, [fresh]);
  const [boxRef, size] = useSize<HTMLDivElement>();
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const colors = useMemo(() => trackColors(song), [replica.version]);
  // Lanes take their track's colour, and a bus's its own (the Master's is neutral).
  const autoColors = useMemo(() => {
    const m = new Map(colors);
    for (const b of busList(song)) m.set(b.id, trackColor(b.color ?? 0));
    return m;
  }, [colors]);
  const byTrack = useMemo(() => notesByTrack(song), [replica.version]);
  const full = arrangementTotal(song);
  // Zoomed arrangement (15/10/2026): a window over the song; null shows all of it.
  const z = useView().arrZoom;
  const total = z ? Math.min(z.span, full) : full;
  const t0 = z ? Math.max(0, Math.min(z.start, full - total)) : 0;
  const tool = useView().tool;
  const [zoomBox, setZoomBox] = useState<{ x0: number; x1: number; out: boolean } | null>(null);
  const setZoom = (start: number, span: number) => {
    const s2 = Math.max(barTicksOf(song), Math.min(full, span));
    if (s2 >= full - 1) view.set({ arrZoom: null });
    else view.set({ arrZoom: { start: Math.max(0, Math.min(start, full - s2)), span: s2 } });
  };
  const [drag, setDrag] = useState<HeaderDrag | null>(null);
  const pan = useRef<{ grabTick: number } | null>(null);
  // Parts (ESTUDIO_EDICION_ARREGLO.md, phase 1): the gesture under way, what it shows, where the
  // scissors would cut, and a part's name being typed.
  const partGesture = useRef<PartGesture | null>(null);
  const [partPreview, setPartPreview] = useState<Pick<PartsView, "drag" | "edit" | "shape">>({ drag: null, edit: null });
  // A2: the clip under the mouse shows its handles.
  const [hover, setHover] = useState<{ id: string; grip: Grip | null } | null>(null);
  const [cut, setCut] = useState<{ id: string; at: number } | null>(null);
  const [renaming, setRenaming] = useState<{ id: string; x: number; y: number; w: number } | null>(null);

  /**
   * Vertical scroll of a shorter arrangement (03/11/2026). The lanes' canvas is as tall as
   * what is in view and follows the scroll, drawing the lanes from there: a canvas as tall as every
   * track went black below the first screen (and with hundreds of tracks would not fit in memory).
   */
  const [scrollTop, setScrollTop] = useState(0);
  // As tall as the tracks again: nothing scrolls.
  useEffect(() => {
    if (height === null) setScrollTop(0);
  }, [height]);
  const clips = Object.values(song.parts ?? {}).filter((p) => p.audio);
  const repeating = (actions.repeating?.ids ?? []).filter((id) => song.parts?.[id]);
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const s = prepare(canvas);
    if (!s) return;
    s.ctx.translate(0, -scrollTop);
    drawArrangement(s, song, tracks, byTrack, {
      stripHeight: SIZE.arrangeStrip,
      laneHeight,
      totalTicks: total,
      startTick: t0,
      activeTrackId: active?.id ?? null,
      viewport: visible,
      colors,
      trackY,
      bottom,
      parts: {
        selected: new Set(vs.partSel),
        ...partPreview,
        cut,
        hover: tool === "arrow" ? hover : null,
        repeat: repeating.length ? { ids: repeating, shifts: repeatShifts(song, repeating, actions.repeating!.times) } : null,
      },
      ...(audio ? { peaks: (file: string) => audio.peaks(file) } : {}),
      pending: pending ? { ...pending, label: (done: number) => t("audioPreparing", { pct: Math.round(done * 100) }), newColor: trackColor(tracks.length) } : null,
      working: [
        ...clips.flatMap((p) => {
          const fit = audio?.fitOf(p);
          return fit ? [{ partId: p.id, done: fit.state === "working" ? fit.done : 0, label: (done: number) => (fit.state === "failed" ? t("fitFailed") : t("fitWorking", { pct: Math.round(done * 100) })) }] : [];
        }),
        ...(actions.notesWorking ? [{ ...actions.notesWorking, label: (done: number) => t("notesWorking", { pct: Math.round(done * 100) }) }] : []),
      ],
      // A4a, A4b: from which tempo to which, and how many semitones, when it does not sound as its file.
      badge: (p: Part) => {
        const warp = p.audio ? clipWarp(song, p) : null;
        return [
          ...(warpStretches(warp) ? [t("fitBadge", { from: formatBpm(p.audio!.bpm!, lang), to: formatBpm(bpmAt(song, p.start), lang) })] : []),
          ...(warp?.semitones ? [signed(warp.semitones)] : []),
          ...(p.audio?.gain ? [t("clipDb", { db: formatGain(p.audio.gain, lang) })] : []),
          ...(p.audio?.reverse ? [t("clipReversed")] : []),
        ].join("  ·  ");
      },
    });
    drawAutomationRows(s, song, rows, { totalTicks: total, startTick: t0, colors: autoColors, cursor: song.context.cursor, lang, preview, selected: selPoint });
    drawArrangementViewport(s, { totalTicks: total, startTick: t0, viewport: visible, height: bottom ?? SIZE.arrangeStrip + tracks.length * laneHeight });
  });

  // Playhead over the lanes (19/10/2026): the same line as in the piano roll, on its own
  // layer so the lanes are not redrawn every frame. Stopped, it marks the cursor, like the roll.
  const headRef = useRef<HTMLCanvasElement>(null);
  const playing = audio?.player.playing ?? false;
  const cursor = song.context.cursor;
  useEffect(() => {
    const canvas = headRef.current;
    if (!canvas) return;
    let frame = 0;
    const draw = () => {
      const s = prepare(canvas);
      const pos = playing ? audio!.player.position() : cursor;
      if (s && pos !== null && pos >= t0 && pos <= t0 + total) {
        const x = Math.round(((pos - t0) / total) * s.width);
        s.ctx.globalAlpha = playing ? 0.85 : 0.6;
        s.ctx.fillStyle = T.playhead;
        s.ctx.fillRect(x - 1, 0, 2, s.height);
      }
      if (playing && audio!.player.playing) frame = requestAnimationFrame(draw);
    };
    draw();
    return () => cancelAnimationFrame(frame);
  }, [playing, cursor, t0, total, size.width, size.height]);

  // Lanes: press inside the rectangle to drag it; press elsewhere to jump there (and keep dragging).
  const tickAt = (e: { clientX: number; currentTarget: Element }) => {
    const rect = e.currentTarget.getBoundingClientRect();
    return t0 + ((e.clientX - rect.left) / rect.width) * total;
  };
  /**
   * Where parts land: the piano roll's grid, but never finer than about 12 px at the arrangement's
   * zoom (doubling up to a whole bar), so a hand that wobbles while dragging to another track does
   * not move the phrase by an eighth. Grid off: to the tick.
   */
  const snapToGrid = (raw: number) => {
    const g = view.state;
    if (!g.gridOn) return Math.max(0, Math.round(raw));
    const bar = barTicks(song.meter);
    const pxPerTick = (size.width || 1) / total;
    let step = gridTicks(g.grid);
    while (step < bar && step * pxPerTick < 12) step = Math.min(bar, step * 2);
    return Math.max(0, snapNearest(raw, step));
  };
  /** The part under the mouse, and whether the mouse is on one of its edges (5 px) or, in a clip, on a handle. */
  const partHit = (e: { clientX: number; clientY: number; currentTarget: Element }) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const row = rowAt(rows, e.clientY - rect.top + scrollTop);
    if (row?.kind !== "track") return null;
    const tick = tickAt(e);
    const part = partAt(trackParts(song, row.id), tick) ?? null;
    if (!part) return { trackId: row.id, tick, part: null, edge: null, grip: null };
    const x = (t: number) => ((t - t0) / total) * rect.width;
    const mx = e.clientX - rect.left;
    const edge: "start" | "end" | null = mx - x(part.start) <= 5 ? "start" : x(part.end) - mx <= 5 ? "end" : null;
    // A2: a clip's handles come before its edges: they are over them.
    let grip: Grip | null = null;
    if (part.audio && tool === "arrow") {
      const px = rect.width / total;
      const box = waveBox(x(part.start), (part.end - part.start) * px, row.y, laneHeight);
      grip = gripAt(gripSpots(box, drawnShape(song, part, px)), mx, e.clientY - rect.top + scrollTop);
    }
    return { trackId: row.id, tick, part, edge: grip ? null : edge, grip };
  };
  /** How far each edge of a part can go: never past its notes (decision 3) nor into its neighbours. */
  const edgeLimits = (part: Part) => {
    const parts = trackParts(song, part.trackId);
    const notes = partNotes(song, part);
    const prev = parts.filter((p) => p.end <= part.start).at(-1);
    const next = parts.find((p) => p.start >= part.end);
    // A1: a clip's edges go as far as its file does, trimming without losing audio.
    if (part.audio) {
      const placed = { start: part.start, audio: part.audio };
      return {
        minStart: Math.max(prev?.end ?? 0, Math.ceil(clipTickAt(song, placed, 0))),
        maxStart: part.end - 1,
        minEnd: part.start + 1,
        maxEnd: Math.min(next?.start ?? Number.POSITIVE_INFINITY, Math.floor(clipTickAt(song, placed, part.audio.length))),
      };
    }
    return {
      minStart: prev?.end ?? 0,
      maxStart: notes.length ? notes[0]!.start : part.end - 1,
      minEnd: notes.length ? notes.at(-1)!.start + 1 : part.start + 1,
      maxEnd: next?.start ?? Number.POSITIVE_INFINITY,
    };
  };
  const trackIndexAt = (e: { clientY: number; currentTarget: Element }) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const row = rowAt(rows, e.clientY - rect.top + scrollTop);
    return row?.kind === "track" ? tracks.findIndex((t) => t.id === row.id) : -1;
  };
  /** A2: the clip as a handle leaves it, on screen until it is let go. `fade`: the new one, or null to leave them. */
  const showShape = (part: Part, grip: Grip, gain: number, fade: number | null) => {
    const now = clipShape(song, part);
    const audio = { ...part.audio!, gain, fadeIn: grip === "fadeIn" && fade !== null ? fade : now.fadeIn, fadeOut: grip === "fadeOut" && fade !== null ? fade : now.fadeOut };
    const tip = grip === "gain" ? t("clipDb", { db: formatGain(gain, lang) }) : t(grip === "fadeIn" ? "clipFadeInAt" : "clipFadeOutAt", { s: formatSeconds(audio[grip], lang) });
    setPartPreview({ drag: null, edit: null, shape: { part: { ...part, audio }, grip, tip } });
  };
  /** Press on a part: select it (Shift adds or takes away), then move it or one of its edges. */
  const partDown = (e: React.PointerEvent<HTMLCanvasElement>): boolean => {
    const hit = partHit(e);
    if (!hit) return false;
    if (tool === "scissors") {
      if (hit.part) void actions.splitParts([hit.part.id], snapToGrid(hit.tick));
      return true;
    }
    const part = hit.part;
    if (!part) {
      if (view.state.partSel.length) actions.selectParts([]);
      return false;
    }
    if (selPoint) setSelPoint(null);
    const sel = view.state.partSel.filter((id) => song.parts?.[id]);
    let ids = sel.includes(part.id) ? sel : [part.id];
    // A handle works on its own clip, whatever else is selected; Shift there drags finer.
    if (hit.grip) {
      if (!sel.includes(part.id)) actions.selectParts([part.id]);
      if (part.trackId !== active?.id) onSelectTrack(part.trackId);
      partGesture.current = { kind: "shape", id: part.id, grip: hit.grip, x0: e.clientX, y0: e.clientY, from: part.audio!.gain ?? 0, moved: false };
      showShape(part, hit.grip, part.audio!.gain ?? 0, null);
      return true;
    }
    if (e.shiftKey) ids = sel.includes(part.id) ? sel.filter((id) => id !== part.id) : [...sel, part.id];
    actions.selectParts(ids);
    if (part.trackId !== active?.id) onSelectTrack(part.trackId);
    // The piano roll goes to it when it is out of sight.
    if (visible && (part.end <= visible.start || part.start >= visible.end)) onPan(Math.max(0, part.start), true);
    if (e.shiftKey) return true;
    if (hit.edge) partGesture.current = { kind: "resize", id: part.id, edge: hit.edge, ...edgeLimits(part) };
    else partGesture.current = { kind: "move", ids, hit: part.id, x0: e.clientX, y0: e.clientY, grabTick: hit.tick, anchor: part.start, row: tracks.findIndex((t) => t.id === part.trackId), moved: false };
    return true;
  };
  const partMove = (e: React.PointerEvent<HTMLCanvasElement>): boolean => {
    const g = partGesture.current;
    if (!g || !e.currentTarget.hasPointerCapture(e.pointerId)) return false;
    if (g.kind === "shape") {
      const part = song.parts?.[g.id];
      if (!part?.audio) return true;
      if (!g.moved && Math.hypot(e.clientX - g.x0, e.clientY - g.y0) <= 2) return true;
      g.moved = true;
      if (g.grip === "gain") showShape(part, "gain", draggedGain(g.from, g.y0 - e.clientY, e.shiftKey), null);
      else {
        // To the corner itself: letting the handle go there takes the fade away.
        const tick = tickAt(e);
        const near = (Math.abs(tick - (g.grip === "fadeIn" ? part.start : part.end)) / total) * e.currentTarget.getBoundingClientRect().width < 11;
        showShape(part, g.grip, g.from, near ? 0 : draggedFade(song, part, g.grip, tick));
      }
      return true;
    }
    if (g.kind === "resize") {
      const part = song.parts?.[g.id];
      if (!part) return true;
      const t = snapToGrid(tickAt(e));
      const edit =
        g.edge === "start"
          ? { id: g.id, start: Math.max(g.minStart, Math.min(g.maxStart, t)), end: part.end }
          : { id: g.id, start: part.start, end: Math.min(g.maxEnd, Math.max(g.minEnd, t)) };
      setPartPreview({ drag: null, edit });
      return true;
    }
    const dx = e.clientX - g.x0;
    const dy = e.clientY - g.y0;
    if (!g.moved && Math.hypot(dx, dy) <= 3) return true;
    g.moved = true;
    const parts = g.ids.map((id) => song.parts?.[id]).filter((p): p is Part => !!p);
    let ticks = snapToGrid(g.anchor + (tickAt(e) - g.grabTick)) - g.anchor;
    ticks = Math.max(ticks, -Math.min(...parts.map((p) => p.start)));
    const at = trackIndexAt(e);
    let shift = at < 0 ? (partPreview.drag?.tracks ?? 0) : at - g.row;
    const rowsOf = parts.map((p) => tracks.findIndex((t) => t.id === p.trackId));
    shift = Math.max(-Math.min(...rowsOf), Math.min(tracks.length - 1 - Math.max(...rowsOf), shift));
    // A1: audio only onto audio tracks and notes only onto MIDI tracks; elsewhere they stay put.
    if (rowsOf.some((r, i) => isAudioTrack(tracks[r + shift]) !== !!parts[i]!.audio)) shift = partPreview.drag?.tracks ?? 0;
    // Shift: in one direction only, the one the mouse went further in.
    if (e.shiftKey) {
      if (Math.abs(dx) >= Math.abs(dy)) shift = 0;
      else ticks = 0;
    }
    setPartPreview({ drag: { ids: g.ids, ticks, tracks: shift, copy: e.altKey }, edit: null });
    return true;
  };
  const saveShape = (id: string, grip: Grip, gain: number, fadeIn: number, fadeOut: number) =>
    actions.setClipShape([{ id, ...(grip === "gain" ? { gain } : { fadeIn, fadeOut }) }], grip);
  const partUp = (e: React.PointerEvent<HTMLCanvasElement>): boolean => {
    const g = partGesture.current;
    if (!g) return false;
    partGesture.current = null;
    const preview = partPreview;
    setPartPreview({ drag: null, edit: null });
    if (g.kind === "shape") {
      const audio = preview.shape?.part.audio;
      if (g.moved && audio) saveShape(g.id, g.grip, audio.gain ?? 0, audio.fadeIn ?? 0, audio.fadeOut ?? 0);
      return true;
    }
    if (g.kind === "resize") {
      if (preview.edit) actions.resizePart(preview.edit.id, preview.edit.start, preview.edit.end);
    } else if (g.moved && preview.drag) {
      void actions.moveParts(preview.drag.ids as string[], preview.drag.ticks, preview.drag.tracks, e.altKey);
    } else if (!g.moved && g.ids.length > 1) {
      // A click on one of several selected parts keeps only that one.
      actions.selectParts([g.hit]);
    }
    return true;
  };
  /** Without a button pressed: the pointer says what a press would do, and the scissors show the cut. */
  const partHover = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const hit = partHit(e);
    const style = e.currentTarget.style;
    if (tool === "scissors") {
      style.cursor = hit?.part ? "crosshair" : "";
      const next = hit?.part ? { id: hit.part.id, at: snapToGrid(hit.tick) } : null;
      if (next?.id !== cut?.id || next?.at !== cut?.at) setCut(next && next.at > hit!.part!.start && next.at < hit!.part!.end ? next : null);
      return;
    }
    if (cut) setCut(null);
    const on = tool === "arrow" && hit?.part?.audio ? { id: hit.part.id, grip: hit.grip } : null;
    if (on?.id !== hover?.id || on?.grip !== hover?.grip) setHover(on);
    if (tool === "arrow") style.cursor = hit?.grip === "gain" ? "ns-resize" : hit?.edge || hit?.grip ? "ew-resize" : hit?.part ? "grab" : "";
  };

  const lanesDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (e.button !== 0) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    if (tool === "zoom") {
      const x = e.clientX - e.currentTarget.getBoundingClientRect().left;
      setZoomBox({ x0: x, x1: x, out: e.altKey });
      return;
    }
    const rect = e.currentTarget.getBoundingClientRect();
    const tick = tickAt(e);
    const row = rowAt(rows, e.clientY - rect.top + scrollTop);
    if (row?.kind === "lane") {
      laneDown(e, row, rect);
      return;
    }
    if ((tool === "arrow" || tool === "scissors") && partDown(e)) return;
    if (selPoint) setSelPoint(null);
    const track = row?.kind === "track" ? song.tracks[row.id] : undefined;
    if (track && track.id !== active?.id) onSelectTrack(track.id);
    if (!visible) return;
    const span = visible.end - visible.start;
    if (tick >= visible.start && tick <= visible.end) {
      pan.current = { grabTick: tick - visible.start };
    } else {
      pan.current = { grabTick: span / 2 };
      onPan(Math.max(0, tick - span / 2), true);
    }
  };
  // The strip on top is the arrangement's ruler (13/12/2026): a click places the start point and
  // a drag moves it, to the piano roll's grid; playing, playback goes on from where it is let go.
  const startDrag = useRef<number | null>(null);
  const stripTick = (e: React.PointerEvent<HTMLDivElement>) => {
    const raw = Math.max(0, tickAt(e));
    const grid = view.state;
    return Math.max(0, grid.gridOn ? snapNearest(raw, gridTicks(grid.grid)) : Math.round(raw));
  };
  const stripDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    const tick = stripTick(e);
    startDrag.current = tick;
    void replica.setContext({ cursor: tick });
  };
  const stripMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (startDrag.current === null || !e.currentTarget.hasPointerCapture(e.pointerId)) return;
    const tick = stripTick(e);
    if (tick === startDrag.current) return;
    startDrag.current = tick;
    void replica.setContext({ cursor: tick });
  };
  const stripUp = () => {
    const tick = startDrag.current;
    startDrag.current = null;
    if (tick === null) return;
    if (audio) audio.placeStart(tick);
    else void replica.setContext({ cursor: tick });
  };

  /** Geometry of a lane row for the mouse: ticks and values from pixels and back. */
  const laneGeo = (row: { owner: string; key: string; y: number; h: number }, width: number) => {
    const frac = toFraction(song, row.key);
    const inv = fromFraction(song, row.key);
    const top = row.y + 4;
    const h = row.h - 9;
    return {
      X: (tick: number) => ((tick - t0) / total) * width,
      tickAtX: (x: number) => t0 + (x / width) * total,
      Y: (v: number) => top + h * (1 - frac(v)),
      valueAtY: (y: number) => inv(1 - (y - top) / h),
      frac,
      inv,
      h,
    };
  };
  const showValue = (row: { owner: string; key: string }, x: number, y: number, value: number) => setValueTip({ x, y: y - scrollTop, text: laneValueText(song, row.key, value, lang, row.owner) });

  /** Arrow: move a point or add one; pencil (or Ctrl): draw; eraser: remove points. */
  const laneDown = (e: React.PointerEvent<HTMLCanvasElement>, row: { owner: string; key: string; y: number; h: number }, rect: DOMRect) => {
    const lane = lanesOf(song, row.owner)[row.key];
    if (!lane) return;
    const g = laneGeo(row, rect.width);
    const mx = e.clientX - rect.left;
    const my = e.clientY - rect.top + scrollTop;
    const mode = tool === "eraser" ? "erase" : tool === "pencil" || vs.pencilHeld || e.ctrlKey || e.metaKey ? "draw" : "move";
    if (vs.laneChosen?.owner !== row.owner || vs.laneChosen?.key !== row.key) view.set({ laneChosen: { owner: row.owner, key: row.key } });
    const tick = snapTick(g.tickAtX(mx), e.altKey);
    const value = g.valueAtY(my);
    if (mode === "erase") {
      gesture.current = { kind: "erase", owner: row.owner, key: row.key, row, from: tick, base: lane.points };
      setPreview({ owner: row.owner, key: row.key, points: lane.points });
      return;
    }
    if (mode === "draw") {
      gesture.current = { kind: "draw", owner: row.owner, key: row.key, row, start: { tick, value }, samples: new Map([[tick, value]]), base: lane.points };
      setPreview({ owner: row.owner, key: row.key, points: drawStroke(lane.points, [{ tick, value }]) });
      showValue(row, mx, my, value);
      return;
    }
    const hit = pointAt(lane.points, g.X, g.Y, mx, my);
    const start = hit >= 0 ? { points: [...lane.points], index: hit } : addPoint(lane.points, tick, value);
    const p = start.points[start.index]!;
    gesture.current = { kind: "move", owner: row.owner, key: row.key, row, points: start.points, index: start.index, y0: my, f0: g.frac(p.value), added: hit < 0, moved: false };
    setSelPoint({ owner: row.owner, key: row.key, index: start.index });
    setPreview({ owner: row.owner, key: row.key, points: start.points });
    showValue(row, g.X(p.tick), g.Y(p.value), p.value);
  };

  const laneMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const gs = gesture.current;
    if (!gs) return false;
    const rect = e.currentTarget.getBoundingClientRect();
    const g = laneGeo(gs.row, rect.width);
    const mx = e.clientX - rect.left;
    const my = e.clientY - rect.top + scrollTop;
    const tick = snapTick(g.tickAtX(mx), e.altKey);
    if (gs.kind === "erase") {
      setPreview({ owner: gs.owner, key: gs.key, points: eraseBetween(gs.base, gs.from, tick) });
      return true;
    }
    if (gs.kind === "draw") {
      const value = g.valueAtY(my);
      // Shift: a straight line from where the stroke started; otherwise one sample per sixteenth.
      const stroke = e.shiftKey ? [gs.start, { tick, value }] : (gs.samples.set(tick, value), [...gs.samples.entries()].map(([t, v]) => ({ tick: t, value: v })));
      setPreview({ owner: gs.owner, key: gs.key, points: drawStroke(gs.base, stroke) });
      showValue(gs.row, mx, my, value);
      return true;
    }
    if (!gs.moved && Math.abs(my - gs.y0) <= 2 && Math.abs(mx - g.X(gs.points[gs.index]!.tick)) <= 3) return true;
    gs.moved = true;
    // Shift: finer, a quarter of the mouse's movement (like the faders).
    const value = e.shiftKey ? g.inv(Math.max(0, Math.min(1, gs.f0 + ((gs.y0 - my) / g.h) * 0.25))) : g.valueAtY(my);
    const points = movePoint(gs.points, gs.index, tick, value);
    setPreview({ owner: gs.owner, key: gs.key, points });
    showValue(gs.row, g.X(points[gs.index]!.tick), g.Y(value), value);
    return true;
  };

  const laneUp = () => {
    const gs = gesture.current;
    if (!gs) return false;
    gesture.current = null;
    setValueTip(null);
    const points = preview?.owner === gs.owner && preview.key === gs.key ? preview.points : null;
    setPreview(null);
    const before = lanesOf(song, gs.owner)[gs.key]?.points ?? [];
    if (!points || JSON.stringify(points) === JSON.stringify(before)) return true;
    actions.setLane(gs.owner, gs.key, points, gs.kind === "erase" ? "hAutoErase" : gs.kind === "draw" ? "hAutoDraw" : "hAutoPoint");
    return true;
  };

  const laneContext = (e: React.MouseEvent<HTMLCanvasElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const row = rowAt(rows, e.clientY - rect.top + scrollTop);
    const onPart = row?.kind === "track" ? partHit(e) : null;
    if (onPart?.part) {
      // A part's menu (it never deletes by itself: docs/piano-roll.md, 1).
      e.preventDefault();
      const part = onPart.part;
      const sel = view.state.partSel.includes(part.id) ? view.state.partSel.filter((id) => song.parts?.[id]) : [part.id];
      actions.selectParts(sel);
      const cursorIn = sel.some((id) => {
        const p = song.parts![id]!;
        return p.start < song.context.cursor && song.context.cursor < p.end;
      });
      const clipsIn = sel.filter((id) => song.parts![id]!.audio);
      const oneTrack = new Set(sel.map((id) => song.parts![id]!.trackId)).size === 1;
      const x = ((part.start - t0) / total) * rect.width;
      const y = rowAt(rows, e.clientY - rect.top + scrollTop)!.y;
      const items: MenuItem[] = [
        { label: t("partSplit"), shortcut: "Alt+X", disabled: !cursorIn, run: () => void actions.splitParts(sel, song.context.cursor) },
        { label: t("partMerge"), shortcut: "G", disabled: sel.length < 2 || !oneTrack, run: () => void actions.mergeParts(sel) },
        { label: t("partDuplicate"), shortcut: "D", run: () => void actions.duplicateParts(sel) },
        { label: t("partRepeat"), run: () => actions.openRepeat(sel, e.clientX, e.clientY) },
        // FX5: audio turned round where it is, or a copy that swells into the clip.
        ...(clipsIn.length
          ? [
              { label: t("clipReverse"), shortcut: "I", run: () => actions.reverseClips(clipsIn) },
              { label: t("clipReverseBefore"), disabled: !clipsIn.some((id) => fitsBefore(song, song.parts![id]!)), run: () => void actions.reversedBefore(clipsIn) },
            ]
          : []),
        { label: t("partRename"), disabled: sel.length !== 1, run: () => setRenaming({ id: part.id, x: Math.max(0, x), y: y + 2, w: Math.max(120, ((part.end - part.start) / total) * rect.width) }) },
        // A1: a clip's file, in the audio folder.
        ...(part.audio && sel.length === 1 ? [{ label: t("audioReveal"), run: () => actions.revealAudio(part.audio!.file) }] : []),
        // SA2: what the clip plays, on the keys, in a track of its own.
        ...(part.audio && sel.length === 1 ? [{ label: t("splPlayIn"), run: () => void actions.clipInSampler(part.id) }] : []),
        // A5a: the notes of the voice, as a new MIDI track under it.
        ...(part.audio && sel.length === 1 ? [{ label: t("notesFromVoice"), run: () => void actions.notesFrom("voice", part.id) }] : []),
        // A5b: those of an instrument, a track of each one heard.
        ...(part.audio && sel.length === 1 ? [{ label: t("notesFromInstrument"), run: () => void actions.notesFrom("instrument", part.id) }] : []),
        { separator: true },
        { label: t("partDelete"), shortcut: t("keyDelete"), run: () => actions.removeParts(sel) },
      ];
      // Whatever is chosen, the menu goes.
      actions.menu(e.clientX, e.clientY, items.map((it) => (it.run ? { ...it, run: () => (actions.closeMenus(), it.run!()) } : it)));
      return;
    }
    if (row?.kind !== "lane") return;
    e.preventDefault();
    const lane = lanesOf(song, row.owner)[row.key];
    if (!lane) return;
    const g = laneGeo(row, rect.width);
    const mx = e.clientX - rect.left;
    const my = e.clientY - rect.top + scrollTop;
    const hit = pointAt(lane.points, g.X, g.Y, mx, my);
    if (hit >= 0) setSelPoint({ owner: row.owner, key: row.key, index: hit });
    actions.laneMenu(row.owner, row.key, hit >= 0 ? hit : null, e.clientX, e.clientY, () =>
      setTypingPoint({ owner: row.owner, key: row.key, index: hit, x: g.X(lane.points[hit]!.tick), y: g.Y(lane.points[hit]!.value) - scrollTop }),
    );
  };

  const laneDouble = (e: React.MouseEvent<HTMLCanvasElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const row = rowAt(rows, e.clientY - rect.top + scrollTop);
    if (row?.kind === "track" && tool === "arrow") {
      // On a part: the piano roll goes to it. On an empty place: an empty part of a bar.
      const hit = partHit(e);
      if (hit?.part && hit.grip) {
        // On a handle: back to nothing.
        const now = clipShape(song, hit.part);
        saveShape(hit.part.id, hit.grip, 0, hit.grip === "fadeIn" ? 0 : now.fadeIn, hit.grip === "fadeOut" ? 0 : now.fadeOut);
      } else if (hit?.part) {
        onSelectTrack(hit.part.trackId);
        onPan(Math.max(0, hit.part.start), true);
      } else if (hit && !isAudioTrack(song.tracks[hit.trackId])) void actions.addPartAt(hit.trackId, hit.tick);
      return;
    }
    if (row?.kind !== "lane") return;
    const lane = lanesOf(song, row.owner)[row.key];
    if (!lane) return;
    const g = laneGeo(row, rect.width);
    const hit = pointAt(lane.points, g.X, g.Y, e.clientX - rect.left, e.clientY - rect.top + scrollTop);
    if (hit >= 0) setTypingPoint({ owner: row.owner, key: row.key, index: hit, x: g.X(lane.points[hit]!.tick), y: g.Y(lane.points[hit]!.value) - scrollTop });
  };

  const commitTypedPoint = (text: string) => {
    const tp = typingPoint;
    if (!tp) return true;
    const value = actions.parseLaneValue(tp.owner, tp.key, text);
    if (value === null) return false;
    const lane = lanesOf(song, tp.owner)[tp.key];
    if (lane) actions.setLane(tp.owner, tp.key, lane.points.map((p, i) => (i === tp.index ? { ...p, value } : p)), "hAutoPoint");
    setTypingPoint(null);
    return true;
  };

  const lanesMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (gesture.current) {
      laneMove(e);
      return;
    }
    if (partMove(e)) return;
    if (e.buttons === 0) partHover(e);
    if (zoomBox && e.currentTarget.hasPointerCapture(e.pointerId)) {
      setZoomBox({ ...zoomBox, x1: e.clientX - e.currentTarget.getBoundingClientRect().left });
      return;
    }
    if (!pan.current || !e.currentTarget.hasPointerCapture(e.pointerId)) return;
    onPan(Math.max(0, tickAt(e) - pan.current.grabTick), false);
  };
  const lanesUp = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (laneUp()) return;
    if (partUp(e)) return;
    pan.current = null;
    if (!zoomBox) return;
    const w = e.currentTarget.getBoundingClientRect().width;
    const at = (x: number) => t0 + (x / w) * total;
    if (Math.abs(zoomBox.x1 - zoomBox.x0) > 8) {
      const a = at(Math.min(zoomBox.x0, zoomBox.x1));
      setZoom(a, at(Math.max(zoomBox.x0, zoomBox.x1)) - a);
    } else {
      // A click: twice as close (Alt: twice as far) around that point.
      const tick = at(zoomBox.x0);
      const span = zoomBox.out ? total * 2 : total / 2;
      setZoom(tick - (zoomBox.x0 / w) * span, span);
    }
    setZoomBox(null);
  };
  // Over the lanes: Ctrl + wheel zooms around the mouse; Shift + wheel (or sideways) moves in time.
  const lanesWheel = (e: React.WheelEvent<HTMLDivElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const frac = (e.clientX - rect.left) / rect.width;
    if (e.ctrlKey || e.metaKey) {
      const span = total * Math.exp(e.deltaY * 0.002);
      const tick = t0 + frac * total;
      setZoom(tick - frac * span, span);
    } else if (z && (e.shiftKey || Math.abs(e.deltaX) > Math.abs(e.deltaY))) {
      const d = e.shiftKey ? e.deltaY || e.deltaX : e.deltaX;
      setZoom(t0 + (d / rect.width) * total, total);
    }
  };

  // Headers: drag to reorder (the header follows the mouse; the line shows where it will land).
  const targetIndex = (d: HeaderDrag) => {
    const from = tracks.findIndex((tr) => tr.id === d.id);
    return Math.max(0, Math.min(tracks.length - 1, from + Math.round(d.dy / laneHeight)));
  };
  const headerDown = (e: React.PointerEvent<HTMLDivElement>, id: string) => {
    if (e.button !== 0 || (e.target as HTMLElement).closest("button, input, .fader, .mixval")) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    setDrag({ id, y0: e.clientY, dy: 0, moved: false });
  };
  const headerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!drag) return;
    const dy = e.clientY - drag.y0;
    if (!drag.moved && Math.abs(dy) <= 3) return;
    setDrag({ ...drag, dy, moved: true });
  };
  const headerUp = (id: string) => {
    if (!drag) return;
    if (drag.moved) actions.moveTrack(id, targetIndex(drag));
    else onSelectTrack(id);
    setDrag(null);
  };

  const dropAt = drag?.moved ? targetIndex(drag) : null;
  const dragFrom = drag ? tracks.findIndex((tr) => tr.id === drag.id) : -1;

  return (
    <section
      className="arr"
      aria-label={t("arrangement")}
      style={height !== null ? { height, overflowY: "auto" } : undefined}
      onScroll={(e) => setScrollTop(e.currentTarget.scrollTop)}
    >
      <div className={soundOver === "new" ? "thdrs dropnew" : "thdrs"} {...soundDrop(null)}>
        {!compact && (
          <Splitter
            dir="col"
            className="hdrsplit"
            value={view.state.headerWidth}
            min={140}
            max={480}
            sign={1}
            label={t("splitHeaders")}
            onChange={(w) => view.set({ headerWidth: w })}
            onReset={() => view.set({ headerWidth: LAYOUT_DEFAULTS.headerWidth })}
          />
        )}
        <div className="strip" />
        {tracks.map((tr, i) => {
          const dragging = drag?.moved && drag.id === tr.id;
          const typing = actions.typing?.kind === "trackName" && actions.typing.id === tr.id;
          return (
            <div key={tr.id}>
              {dropAt === i && dropAt < dragFrom && <div className="dropline" />}
              <div
                className={(dragging ? "lh thdr dragging" : "lh thdr") + (soundOver === tr.id ? " dropsnd" : "")}
                {...soundDrop(tr.id)}
                style={dragging ? { transform: `translateY(${drag!.dy}px)` } : undefined}
                title={tr.name}
                onPointerDown={(e) => headerDown(e, tr.id)}
                onPointerMove={headerMove}
                onPointerUp={() => headerUp(tr.id)}
                onContextMenu={(e) => {
                  e.preventDefault();
                  actions.trackMenu(tr.id, e.clientX, e.clientY);
                }}
                onDoubleClick={(e) => !(e.target as HTMLElement).closest("button, .tmix") && actions.type({ kind: "trackName", id: tr.id })}
              >
                <div className="trow">
                  <span className="tchip" style={{ background: colors.get(tr.id) }} />
                  {typing ? (
                    <InlineEdit className="track" value={tr.name} onCommit={(v) => (actions.renameTrack(tr.id, v), actions.type(null))} onCancel={() => actions.type(null)} />
                  ) : (
                    <span className={tr.id === active?.id ? "tname on" : "tname"}>{tr.name}</span>
                  )}
                  {!compact && <AutoBadge owner={tr.id} count={Object.keys(lanesOf(song, tr.id)).length} open={opened.has(tr.id)} onToggle={toggleOpen} />}
                  <span className="ms">
                    {tr.frozen && audio && <FrozenButton audio={audio} track={tr} />}
                    {tr.output === "plugin" && tr.plugin && !tr.frozen && !isOwnInstrument(tr) && audio && (
                      <PluginButton audio={audio} track={tr} />
                    )}
                    <button
                      className={tr.mute ? "msb on" : "msb"}
                      aria-label={t("mute")}
                      title={t("mute")}
                      aria-pressed={tr.mute}
                      onClick={(e) => {
                        e.stopPropagation();
                        onToggle(tr.id, "mute");
                      }}
                    >
                      M
                    </button>
                    <button
                      className={tr.solo ? "msb on" : "msb"}
                      aria-label={t("solo")}
                      title={t("solo")}
                      aria-pressed={tr.solo}
                      onClick={(e) => {
                        e.stopPropagation();
                        onToggle(tr.id, "solo");
                      }}
                    >
                      S
                    </button>
                  </span>
                </div>
                {!compact && audio && (tr.frozen || freezing?.ids.has(tr.id)) && <FrozenLine audio={audio} track={tr} />}
                {!compact && !(audio && (tr.frozen || freezing?.ids.has(tr.id))) && (
                  <button
                    className="tsnd"
                    title={t("changeSound")}
                    onPointerDown={(e) => e.stopPropagation()}
                    onClick={(e) => {
                      e.stopPropagation();
                      actions.openSounds(tr.id);
                    }}
                  >
                    {isAudioTrack(tr) ? (
                      <>
                        <WaveIcon />
                        <span>{clipCount(song, tr.id) === 1 ? t("audioClipsOne") : t("audioClips", { n: clipCount(song, tr.id) })}</span>
                      </>
                    ) : (
                      <>
                        <SoundOriginIcon origin={actions.soundOrigin(tr)} />
                        <span>{tr.output === "external" ? t("outputDawChannel", { ch: tr.channel + 1 }) : actions.soundLabel(tr)}</span>
                      </>
                    )}
                  </button>
                )}
                {!compact && <TrackMix track={tr} />}
              </div>
              {dropAt === i && dropAt > dragFrom && <div className="dropline" />}
              {!compact && opened.has(tr.id) && <LaneHeaders song={song} owner={tr.id} />}
            </div>
          );
        })}
        {pending &&
          !pending.trackId &&
          pending.names.map((name, i) => (
            <div key={`${i}:${name}`} className="lh thdr pendingtrack" style={{ height: laneHeight }}>
              <div className="trow">
                <span className="tname">{name.replace(/\.[a-z0-9]{2,4}$/i, "")}</span>
              </div>
              <span className="tsnd">
                <WaveIcon />
                <span>{t("audioNewTrack")}</span>
              </span>
            </div>
          ))}
        <div className="addtrack">
          <button
            disabled={!actions.canAddTrack()}
            title={actions.canAddTrack() ? t("addTrack") : t("tracksFull")}
            aria-label={t("addTrack")}
            onClick={(e) => {
              const r = e.currentTarget.getBoundingClientRect();
              actions.paletteMenu(r.left, r.bottom + 4, (choice) => void actions.addTrack(choice), undefined, [], actions.audioTrackItems());
            }}
          >
            {t("addTrack")}
          </button>
        </div>
        {!compact && <BusRows song={song} rows={rows} opened={opened} busesOpen={vs.busesOpen} onToggle={toggleOpen} onFold={() => view.set({ busesOpen: !vs.busesOpen })} colors={autoColors} />}
      </div>
      <div
        className="lanes"
        ref={boxRef}
        onWheel={lanesWheel}
        onDragOver={(e) => {
          if (!dragsSound(e) && !dragsFiles(e)) return;
          e.preventDefault();
          e.dataTransfer.dropEffect = "copy";
          const id = laneTrack(e)?.id ?? "new";
          if (soundOver !== id) setSoundOver(id);
        }}
        onDragLeave={() => setSoundOver(null)}
        onDrop={(e) => {
          if (dragsFiles(e)) {
            const rect = e.currentTarget.getBoundingClientRect();
            return dropFilesAt(e, laneTrack(e)?.id ?? null, t0 + ((e.clientX - rect.left) / rect.width) * total);
          }
          if (!dragsSound(e)) return;
          e.preventDefault();
          setSoundOver(null);
          const track = laneTrack(e);
          const rect = e.currentTarget.getBoundingClientRect();
          if (dropSample(e, track?.id ?? null, t0 + ((e.clientX - rect.left) / rect.width) * total)) return;
          const item = soundFrom(e);
          if (!item) return;
          if (track) actions.applySound(track.id, item);
          else void actions.addTrackWithSound(item);
        }}
      >
        {zoomBox && Math.abs(zoomBox.x1 - zoomBox.x0) > 2 && (
          <div className="zoombox" style={{ left: Math.min(zoomBox.x0, zoomBox.x1), width: Math.abs(zoomBox.x1 - zoomBox.x0) }} />
        )}
        <canvas
          ref={canvasRef}
          style={{ top: scrollTop, ...(tool === "zoom" ? { cursor: zoomBox?.out ? "zoom-out" : "zoom-in" } : {}) }}
          onPointerDown={lanesDown}
          onPointerMove={lanesMove}
          onPointerUp={lanesUp}
          onPointerLeave={() => (cut && setCut(null), hover && setHover(null))}
          onContextMenu={laneContext}
          onDoubleClick={laneDouble}
          data-width={size.width}
          data-t0={t0}
          data-total={total}
        />
        <canvas ref={headRef} className="playhead-layer arrhead" style={{ top: scrollTop }} aria-hidden="true" />
        {!compact &&
          rows.map((r) =>
            r.kind === "lane" && (lanesOf(song, r.owner)[r.key]?.points.length ?? 0) < 2 && !preview ? (
              <span key={`${r.owner}|${r.key}`} className="autohint" style={{ top: hintTop(song, r) }}>
                {t("autoLaneHint")}
              </span>
            ) : null,
          )}
        {valueTip && (
          <div className="autotip mono" style={{ left: valueTip.x + 10, top: valueTip.y + scrollTop - 26 }}>
            {valueTip.text}
          </div>
        )}
        {typingPoint && (
          <div className="autotype" style={{ left: typingPoint.x + 8, top: typingPoint.y + scrollTop - 12 }}>
            <InlineEdit
              className="mixval"
              value={laneValueText(song, typingPoint.key, lanesOf(song, typingPoint.owner)[typingPoint.key]?.points[typingPoint.index]?.value ?? 0, lang, typingPoint.owner)}
              maxLength={12}
              onCommit={(v) => void commitTypedPoint(v)}
              onCancel={() => setTypingPoint(null)}
            />
          </div>
        )}
        {renaming && song.parts?.[renaming.id] && (
          <div className="autotype partname" style={{ left: renaming.x + 2, top: renaming.y, width: renaming.w }}>
            <InlineEdit
              className="mixval"
              value={song.parts[renaming.id]!.name}
              maxLength={200}
              onCommit={(v) => {
                actions.renamePart(renaming.id, v);
                setRenaming(null);
              }}
              onCancel={() => setRenaming(null)}
            />
          </div>
        )}
        <div className="strip startstrip" title={t("startStrip")} onPointerDown={stripDown} onPointerMove={stripMove} onPointerUp={stripUp} onPointerCancel={stripUp}>
          {orderedSections(song).map((s) => {
            const left = ((barStart(song.meter, s.startBar) - t0) / total) * 100;
            const width = ((barStart(song.meter, s.endBar + 1) - barStart(song.meter, s.startBar)) / total) * 100;
            return (
              <span key={s.id} className="secmini" style={{ left: `${left}%`, width: `${width}%` }}>
                {s.name}
              </span>
            );
          })}
          {cursor >= t0 && cursor <= t0 + total && <span className="startmark" style={{ left: `${((cursor - t0) / total) * 100}%` }} />}
        </div>
        <div style={{ height: bottom - SIZE.arrangeStrip }} />
      </div>
    </section>
  );
}

/**
 * Volume and pan in sight under the track name (H3.2): a fader and its value for each. The value
 * is typed with a double click (volume in dB, pan as C, L30 or R25), like the tempo.
 */
function TrackMix({ track }: { track: Track }) {
  const { t, lang } = useApp();
  const actions = useActions();
  const typing = actions.typing;
  const typingVolume = typing?.kind === "trackVolume" && typing.id === track.id;
  const typingPan = typing?.kind === "trackPan" && typing.id === track.id;
  // F2.4: with automation, the lane's value at the cursor (moving the fader moves the whole curve).
  const song = useSong();
  const volume = actions.automatedVolume(track.id) ?? track.volume;
  const panLane = lanesOf(song, track.id).pan;
  const pan = panLane ? laneValueAt(panLane.points, song.context.cursor, track.pan) : track.pan;
  const volText = formatDb(volume, lang);
  const panText = formatPan(pan);
  const commitTyped = (field: "volume" | "pan", text: string) => {
    if (actions.typeMix(track.id, field, text)) actions.type(null);
  };
  return (
    <div className={track.mute ? "tmix muted" : "tmix"}>
      <Fader
        className="fvol"
        value={volume}
        min={0}
        max={1}
        reset={0.8}
        label={t("volume")}
        valueText={`${volText} dB`}
        onInput={(v) => actions.previewMix(track.id, v, track.pan)}
        onCommit={(v) => actions.setMix(track.id, v, track.pan)}
      />
      {typingVolume ? (
        <InlineEdit className="mixval" value={volText} inputMode="numeric" maxLength={8} title={t("volumeTypeHint")} onCommit={(v) => commitTyped("volume", v)} onCancel={() => actions.type(null)} />
      ) : (
        <span className="mixval mono" title={t("volumeTypeHint")} onDoubleClick={(e) => (e.stopPropagation(), actions.type({ kind: "trackVolume", id: track.id }))}>
          {volText}
        </span>
      )}
      <Fader
        className={panLane ? "fpan automated" : "fpan"}
        bipolar
        value={pan}
        min={-1}
        max={1}
        reset={0}
        label={t("pan")}
        valueText={panText}
        onInput={(v) => actions.previewMix(track.id, track.volume, v)}
        onCommit={(v) => actions.setMix(track.id, track.volume, v)}
      />
      {typingPan ? (
        <InlineEdit className="mixval pan" value={panText} maxLength={5} title={t("panTypeHint")} onCommit={(v) => commitTyped("pan", v)} onCancel={() => actions.type(null)} />
      ) : (
        <span className="mixval pan mono" title={t("panTypeHint")} onDoubleClick={(e) => (e.stopPropagation(), actions.type({ kind: "trackPan", id: track.id }))}>
          {panText}
        </span>
      )}
    </div>
  );
}

function barTicksOf(song: Song): number {
  return barTicks(song.meter);
}

const noSubscribe = () => () => {};
const noVersion = () => 0;

/** How many clips an audio track has (its header says so). */
function clipCount(song: Song, trackId: string): number {
  return trackParts(song, trackId).filter((p) => p.audio).length;
}

/**
 * Opens the plugin's own window (Kontakt…) in one click from the track header, next to M and S
 * (29/10/2026). Waits while the engine loads it.
 */
function PluginButton({ audio, track }: { audio: AudioLayer; track: Track }) {
  const { t } = useApp();
  useSyncExternalStore(audio.subscribe ?? noSubscribe, audio.getVersion);
  const plugin = track.plugin!;
  const ready = audio.pluginReady(track.id, plugin.id);
  const label = ready ? t("openPlugin", { plugin: plugin.name }) : t("cardSubPluginLoading");
  return (
    <button
      className="msb plugb"
      aria-label={label}
      title={label}
      disabled={!ready}
      onPointerDown={(e) => e.stopPropagation()}
      onClick={(e) => {
        e.stopPropagation();
        void audio.showPlugin(track.id);
      }}
      onDoubleClick={(e) => e.stopPropagation()}
    >
      <PluginWindowIcon />
    </button>
  );
}

/**
 * A frozen track's snowflake, where its plugin's window button was: its plugin is not in the engine.
 * A click unfreezes it. Amber when its audio no longer fits the song.
 */
function FrozenButton({ audio, track }: { audio: AudioLayer; track: Track }) {
  const { t } = useApp();
  const actions = useActions();
  const song = useSong();
  const out = frozenStale(song, track) || audio.frozenLost(track);
  return (
    <button
      className={out ? "msb plugb frz out" : "msb plugb frz"}
      aria-label={`${t("unfreeze")}: ${track.name}`}
      title={t("frozenBadge")}
      disabled={!!audio.freezing}
      onPointerDown={(e) => e.stopPropagation()}
      onClick={(e) => {
        e.stopPropagation();
        void actions.unfreeze(track.id);
      }}
      onDoubleClick={(e) => e.stopPropagation()}
    >
      <FrozenIcon />
    </button>
  );
}

/** What a frozen track says in the place of its sound: what is in its audio, that it no longer fits, or how far it is. */
function FrozenLine({ audio, track }: { audio: AudioLayer; track: Track }) {
  const { t } = useApp();
  const actions = useActions();
  const song = useSong();
  if (audio.freezing?.ids.has(track.id))
    return (
      <span className="tsnd frzline" role="progressbar" aria-label={t("freezeNow")} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(audio.freezing.fraction * 100)}>
        <span>{t("freezeNow")}</span>
        <i>
          <b style={{ width: `${audio.freezing.fraction * 100}%` }} />
        </i>
      </span>
    );
  const lost = audio.frozenLost(track);
  if (lost || frozenStale(song, track))
    return (
      <button
        className="tsnd frzout"
        title={t(lost ? "frozenLost" : "frozenStale")}
        disabled={!!audio.freezing}
        onPointerDown={(e) => e.stopPropagation()}
        onClick={(e) => {
          e.stopPropagation();
          void actions.refreeze(track.id);
        }}
      >
        <span>{t(lost ? "frozenLostShort" : "frozenStaleShort")}</span>
      </button>
    );
  return (
    <span className="tsnd frzline">
      <span>{t(track.frozen?.effects ? "frozenWithFx" : "frozenFxOut")}</span>
    </span>
  );
}

/**
 * "A 3" on a header with automation (F2.4): opens or closes its lanes. The AI never opens them.
 * Without any, a dashed "A" (30/12/2026): the way in to automate something for the first time.
 */
function AutoBadge({ owner, count, open, onToggle }: { owner: string; count: number; open: boolean; onToggle(owner: string): void }) {
  const { t } = useApp();
  const actions = useActions();
  if (count === 0)
    return (
      <button
        className="autob none"
        title={t("autoDo")}
        aria-label={t("autoDo")}
        onPointerDown={(e) => e.stopPropagation()}
        onDoubleClick={(e) => e.stopPropagation()}
        onClick={(e) => {
          e.stopPropagation();
          const r = e.currentTarget.getBoundingClientRect();
          actions.automateMenu(owner, r.left, r.bottom + 4);
        }}
      >
        A
      </button>
    );
  return (
    <button
      className={open ? "autob on" : "autob"}
      title={t("autoBadge", { n: count })}
      aria-label={t("autoBadge", { n: count })}
      aria-expanded={open}
      onPointerDown={(e) => e.stopPropagation()}
      onDoubleClick={(e) => e.stopPropagation()}
      onClick={(e) => {
        e.stopPropagation();
        onToggle(owner);
      }}
    >
      A<span className="mono">{count}</span>
    </button>
  );
}

/** The hint of a lane with one point goes where its line is not: under a high one, over a low one. */
function hintTop(song: Song, r: { owner: string; key: string; y: number; h: number }): number {
  const value = lanesOf(song, r.owner)[r.key]?.points[0]?.value ?? 0;
  return toFraction(song, r.key)(value) >= 0.5 ? r.y + r.h - 18 : r.y + 3;
}

/** What a lane moves, in the interface's language. */
export function laneName(song: Song, owner: string, key: string, t: ReturnType<typeof useApp>["t"], lang: "es" | "en"): string {
  const k = parseLaneKey(key);
  if (!k) return key;
  switch (k.kind) {
    case "vol":
      return t("autoVol");
    case "pan":
      return t("autoPan");
    case "send":
      return t("autoSend", { bus: song.buses?.[k.bus]?.name ?? k.bus });
    case "instrument":
      return t("autoInstrument", { name: lanesOf(song, owner)[key]?.name ?? `#${k.index}` });
    case "own":
    case "plugin": {
      const found = findInsert(song, k.insert);
      const fx = found ? insertName(found.insert, lang) : k.insert;
      if (k.kind === "plugin") return `${fx}: ${lanesOf(song, owner)[key]?.name ?? `#${k.index}`}`;
      const def = found && found.insert.kind !== "plugin" ? paramDefs(found.insert.kind).find((d) => d.id === k.param) : undefined;
      return `${fx}: ${def ? paramLabel(def, lang) : k.param}`;
    }
  }
}

/** The headers of an owner's open lanes: what each moves and its value at the cursor. */
function LaneHeaders({ song, owner }: { song: Song; owner: string }) {
  const { t, lang, view } = useApp();
  const vs = useView();
  const actions = useActions();
  const cursor = song.context.cursor;
  // Each lane's height, by dragging its bottom edge (Fran, 09/12/2026); double click, the normal one.
  const resize = (key: string) => ({
    onPointerDown: (e: React.PointerEvent<HTMLDivElement>) => {
      e.stopPropagation();
      e.currentTarget.setPointerCapture(e.pointerId);
      const y0 = e.clientY;
      const h0 = laneHeight(vs.laneHeights, owner, key, SIZE.autoLane);
      const id = `${owner}|${key}`;
      const move = (ev: PointerEvent) => view.set({ laneHeights: { ...view.state.laneHeights, [id]: Math.max(LANE_MIN, Math.min(LANE_MAX, h0 + ev.clientY - y0)) } });
      const up = () => {
        window.removeEventListener("pointermove", move);
        window.removeEventListener("pointerup", up);
      };
      window.addEventListener("pointermove", move);
      window.addEventListener("pointerup", up);
    },
    onDoubleClick: (e: React.MouseEvent) => {
      e.stopPropagation();
      const { [`${owner}|${key}`]: _gone, ...rest } = view.state.laneHeights;
      view.set({ laneHeights: rest });
    },
  });
  return (
    <>
      {Object.entries(lanesOf(song, owner)).map(([key, lane]) => {
        const now = laneValueText(song, key, laneValueAt(lane.points, cursor, staticValue(song, owner, key)), lang, owner);
        return (
          <div key={key} className={actions.freshLane?.owner === owner && actions.freshLane.key === key ? "alh fresh" : "alh"} style={{ height: laneHeight(vs.laneHeights, owner, key, SIZE.autoLane) }}>
            <span className="alname">{laneName(song, owner, key, t, lang)}</span>
            <span className="alval mono" title={t("autoNow", { value: now })}>
              {now}
            </span>
            <div className="alresize" title={t("autoResize")} {...resize(key)} />
          </div>
        );
      })}
      <div className="addlane" style={{ height: SIZE.autoAdd }}>
        <button
          title={t("autoAddHint")}
          onPointerDown={(e) => e.stopPropagation()}
          onClick={(e) => {
            const r = e.currentTarget.getBoundingClientRect();
            actions.automateMenu(owner, r.left, r.bottom + 4);
          }}
        >
          {t("autoAdd")}
        </button>
      </div>
    </>
  );
}

/** The "Buses" group (F2.4): folded, only the automated buses; unfolded, every bus and the Master. */
function BusRows({
  song,
  rows,
  opened,
  busesOpen,
  onToggle,
  onFold,
  colors,
}: {
  song: Song;
  rows: readonly ArrangementRow[];
  opened: ReadonlySet<string>;
  busesOpen: boolean;
  onToggle(owner: string): void;
  onFold(): void;
  colors: ReadonlyMap<string, string>;
}) {
  const { t } = useApp();
  const group = rows.find((r) => r.kind === "buses");
  if (!group || group.kind !== "buses") return null;
  return (
    <>
      <button className="busgrp" style={{ height: group.h }} aria-expanded={busesOpen} title={t("autoBusesHint")} onClick={onFold}>
        <span className={busesOpen ? "chev open" : "chev"}>›</span>
        <span>{t("autoBuses")}</span>
        {group.automated > 0 && <span className="busgrpn">{t("autoBusesAutomated", { n: group.automated })}</span>}
      </button>
      {rows.map((r) =>
        r.kind === "bus" ? (
          <div key={r.id}>
            <div className="lh bush" style={{ height: r.h }}>
              <span className="tchip" style={{ background: r.id === "master" ? T.authorOff : colors.get(r.id) }} />
              <span className="tname">{r.id === "master" ? t("autoMaster") : (song.buses?.[r.id]?.name ?? r.id)}</span>
              <AutoBadge owner={r.id} count={r.lanes} open={r.open} onToggle={onToggle} />
            </div>
            {opened.has(r.id) && <LaneHeaders song={song} owner={r.id} />}
          </div>
        ) : null,
      )}
    </>
  );
}

/** A gesture on an automation lane (F2.4, AU3). */
type LaneGesture =
  | { kind: "move"; owner: string; key: string; row: { owner: string; key: string; y: number; h: number }; points: AutoPoint[]; index: number; y0: number; f0: number; added: boolean; moved: boolean }
  | { kind: "draw"; owner: string; key: string; row: { owner: string; key: string; y: number; h: number }; start: AutoPoint; samples: Map<number, number>; base: readonly AutoPoint[] }
  | { kind: "erase"; owner: string; key: string; row: { owner: string; key: string; y: number; h: number }; from: number; base: readonly AutoPoint[] };
