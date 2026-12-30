/**
 * The window (docs/design.md, 6.1): top bar, arrangement, piano roll and activity panel.
 * The layout follows the approved sketches; below 1000 px of width the compact layout applies.
 */
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { type Note, isSampler, trackParts } from "@fourhands/core";
import { kitKeyboard } from "../shared/kits.js";
import { SamplerTabs, SamplerView } from "./components/SamplerView.js";
import { Rail } from "./components/ActivityPanel.js";
import { SidePanel } from "./components/SidePanel.js";
import { AiCompareBar, AiProposalBar, AiWritingBar } from "./components/AiPresence.js";
import { Arrangement } from "./components/Arrangement.js";
import { ContextMenu, QuantizeDialog, RepeatDialog } from "./components/Menus.js";
import { RollArea } from "./components/RollArea.js";
import { RollToolbar } from "./components/RollToolbar.js";
import { TopBar } from "./components/TopBar.js";
import { ActionsCtx, activeTrack, notesByTrack, useApp, useSize, useSong, useView } from "./context.js";
import { Mixer } from "./components/Mixer.js";
import { Console } from "./components/Console.js";
import { AutomatePicker } from "./components/AutomatePicker.js";
import { EffectWindow } from "./components/EffectWindow.js";
import { KeyGuide } from "./components/KeyGuide.js";
import { Notice } from "./components/SoundsHelp.js";
import { Settings } from "./components/Settings.js";
import { FreezeDialog, FrozenBar } from "./components/Frozen.js";
import { ExportDialog } from "./components/ExportDialog.js";
import { NotesModelDialog } from "./components/NotesModelDialog.js";
import { SongActions } from "./song-actions.js";
import { answerAi } from "./ai-control.js";
import type { WindowAskKind } from "../shared/ai-control.js";
import { Editor } from "./editor.js";
import { type RollView, centerOnPitches, clampScrollY, stepRow, zoomAt, zoomRowsAt } from "./roll/geometry.js";
import type { AudioLayer } from "./audio-layer.js";
import { type PanelTab, LAYOUT_DEFAULTS, type Position, saveLayout } from "./view.js";
import { Splitter } from "./components/Splitter.js";

/** The piano roll keeps at least this much height when the arrangement grows. */
const ROLL_MIN = 220;
/** The arrangement's share of the height by default when its tracks do not fit. */
const ARR_SHARE = 0.4;
/** F2.2 part B: what the console keeps at least, below the arrangement (a fader that can be used). */
const CONSOLE_MIN = 420;
import { type Action, DEFAULT_SHORTCUTS, PIANO_MODE_ALLOWED, actionFor } from "./shortcuts.js";
import { SIZE } from "./theme.js";
import type { MenuAction } from "../shared/protocol.js";
import { arrangementRows } from "./roll/arrangement-rows.js";

export interface AppProps {
  audio: AudioLayer;
  onEditor?: (editor: Editor) => void;
}

const MAC = /Mac|iPhone|iPad/.test(navigator.platform);


export function App({ audio, onEditor }: AppProps) {
  const { replica, view, t, bridge, lang, references } = useApp();
  const editor = useMemo(() => new Editor(replica, view, t), []);
  const actions = useMemo(() => new SongActions(replica, editor, t, lang, audio, bridge, view), []);
  useSyncExternalStore(audio.subscribe, audio.getVersion);
  const pianoMode = audio.pianoMode;
  useEffect(() => {
    editor.audition = (pitch, velocity) => audio.audition(pitch, velocity);
    audio.onDraft = (notes) => editor.showDraft(notes);
    audio.onToStart = () => view.animate({ startTick: 0 }, 260);
    editor.onPlaceStart = (tick) => audio.placeStart(tick);
    onEditor?.(editor);
    // The harness (sketches and scripts/interaccion.mjs) reaches menus and windows through the actions.
    if (onEditor) Object.assign((window as unknown as { fhTest: object }).fhTest, { actions });
  }, [editor]);
  const song = useSong();
  const v = useView();
  const [appRef, appSize] = useSize<HTMLDivElement>();
  const [workRef, workSize] = useSize<HTMLDivElement>();
  const [rollSize, setRollSize] = useState({ width: 0, height: 0 });
  const compact = appSize.width > 0 && appSize.width < SIZE.compactBelow;
  const track = activeTrack(song);

  const rollView: RollView = { startTick: v.startTick, pxPerTick: v.pxPerTick, scrollY: v.scrollY, rowHeight: v.rowHeight, width: rollSize.width, height: rollSize.height };

  // Centre the active track's notes vertically the first time it is shown.
  useEffect(() => {
    if (!track || rollSize.height === 0 || view.state.centredTrack === track.id) return;
    view.set({ centredTrack: track.id });
    const notes = notesByTrack(song).get(track.id) ?? [];
    if (notes.length === 0) {
      const keys = kitKeyboard(track, "en")?.range ?? { low: 60, high: 72 };
      view.set({ scrollY: centerOnPitches(rollView, keys.low, keys.high) });
      return;
    }
    const pitches = notes.map((n: Note) => n.pitch);
    view.set({ scrollY: centerOnPitches(rollView, Math.min(...pitches), Math.max(...pitches)) });
  }, [track?.id, rollSize.height]);

  const selectTrack = useCallback((id: string) => {
    void replica.setContext({ activeTrackId: id, selection: [] });
  }, []);

  const pan = useCallback((startTick: number, animate: boolean) => {
    if (animate) view.animate({ startTick });
    else {
      view.stopAnimation();
      view.set({ startTick });
    }
  }, []);

  const toggleTrack = useCallback((id: string, field: "mute" | "solo") => {
    const tr = replica.song.tracks[id];
    if (!tr) return;
    const on = !tr[field];
    const label = t(field === "mute" ? (on ? "hMute" : "hUnmute") : on ? "hSolo" : "hUnsolo", { name: tr.name });
    void replica.run(label, [{ type: "updateTrack", id, changes: { [field]: on } }]);
  }, []);

  const lastRowWheel = useRef(0);
  const zoom = useCallback(
    (factor: number) => {
      view.glide((g) => zoomAt({ ...rollView, startTick: g.startTick, pxPerTick: g.pxPerTick }, factor, rollSize.width / 2));
    },
    [rollSize.width],
  );

  /** Vertical zoom by one comfortable step, keeping the pitch at `anchorY` (default: the middle). */
  const zoomRows = useCallback(
    (dir: 1 | -1, anchorY?: number) => {
      view.glide((g) => {
        const at = { ...rollView, ...g };
        const next = stepRow(g.rowHeight, dir);
        return zoomRowsAt(at, next, anchorY ?? rollSize.height / 2);
      });
    },
    [rollSize.width, rollSize.height],
  );

  /**
   * The side column (29/10/2026: it should fold away and come back when needed). With a tab:
   * opens it on that tab, or folds it if it is already showing it (F4 Pista, F5 Sonidos, F6 IA, as
   * Studio One's Inspector and Browser). Without: folds or unfolds it.
   */
  const compactRef = useRef(compact);
  compactRef.current = compact;
  const togglePanel = (tab: PanelTab | null) => {
    const s = view.state;
    const open = compactRef.current ? s.compactPanel : s.panelOpen;
    const close = compactRef.current ? { compactPanel: false } : { panelOpen: false };
    const show = { panelOpen: true, compactPanel: true, panelPeek: false };
    if (!tab) view.set(open ? { ...close, panelPeek: false } : show);
    else if (open && s.panelTab === tab) view.set({ ...close, panelPeek: false });
    else view.set({ ...show, panelTab: tab });
  };

  /** Runs a shortcut or menu action. Returns false if it does not apply. */
  /** Parts selected in the arrangement that still exist: while there are, the editing keys are theirs. */
  const partsChosen = () => view.state.partSel.filter((id) => replica.song.parts?.[id]);
  const perform = useCallback(
    (action: Action): boolean => {
      switch (action) {
        case "playStop":
          audio.playStop();
          return true;
        case "toStart":
          audio.toStart();
          return true;
        case "record":
          audio.toggleRecord();
          return true;
        case "referenceAb":
          return references.toggleListening();
        case "compare":
          // B: the pending proposal first (H4, proposal mode), else the last AI intervention.
          if (!replica.undo.lastAi && !replica.undo.proposals?.some((p) => !p.stale)) return false;
          audio.toggleCompare();
          return true;
        case "pianoMode":
          audio.togglePiano();
          return true;
        case "undo":
          void replica.undoLast();
          return true;
        case "redo":
          void replica.redoLast();
          return true;
        case "cut":
          editor.cut();
          return true;
        case "copy":
          editor.copy();
          return true;
        case "paste":
          editor.paste();
          return true;
        case "duplicate":
          if (partsChosen().length) return void actions.duplicateParts(partsChosen()), true;
          editor.duplicate();
          return true;
        // Parts in the arrangement (ESTUDIO_EDICION_ARREGLO.md, phase 1): D, Alt + X and the scissors.
        case "partDuplicate":
          if (!partsChosen().length) return false;
          void actions.duplicateParts(partsChosen());
          return true;
        case "clipReverse": {
          const clips = partsChosen().filter((id) => replica.song.parts?.[id]?.audio);
          if (!clips.length) return false;
          actions.reverseClips(clips);
          return true;
        }
        case "splitAtCursor": {
          const cursor = replica.song.context.cursor;
          const chosen = partsChosen();
          const track = replica.song.context.activeTrackId;
          const under = track ? trackParts(replica.song, track).find((p) => p.start < cursor && cursor < p.end) : undefined;
          const ids = chosen.length ? chosen : under ? [under.id] : [];
          if (!ids.length) return false;
          void actions.splitParts(ids, cursor);
          return true;
        }
        case "toolScissors":
          view.set({ tool: "scissors" });
          return true;
        case "selectAll":
          editor.selectAll();
          return true;
        case "delete":
          if (partsChosen().length) return actions.removeParts(partsChosen()), true;
          // With the console in sight, Supr is for the selected effect or bus, never for notes out of view.
          if (view.state.bottom === "mix") return actions.removeSelectedInConsole();
          editor.deleteSelection();
          return true;
        case "quantize":
          editor.quantizeSelection();
          return true;
        case "transposeUp":
          editor.transpose(1);
          return true;
        case "transposeDown":
          editor.transpose(-1);
          return true;
        case "octaveUp":
          editor.transpose(12);
          return true;
        case "octaveDown":
          editor.transpose(-12);
          return true;
        case "previousNote":
          editor.selectNeighbour(-1);
          return true;
        case "nextNote":
          editor.selectNeighbour(1);
          return true;
        case "nudgeLeft":
          editor.nudge(-1);
          return true;
        case "nudgeRight":
          editor.nudge(1);
          return true;
        case "escape":
          if (partsChosen().length) return actions.selectParts([]), true;
          editor.escape();
          return true;
        case "toggleGrid":
          view.set({ gridOn: !view.state.gridOn });
          return true;
        case "zoomIn":
          zoom(1.25);
          return true;
        case "zoomOut":
          // G joins the selected parts (two or more); otherwise, as always, zooms out.
          if (partsChosen().length >= 2) return void actions.mergeParts(partsChosen()), true;
          zoom(0.8);
          return true;
        case "zoomRowsIn":
          zoomRows(1);
          return true;
        case "zoomRowsOut":
          zoomRows(-1);
          return true;
        case "save":
          bridge.save();
          return true;
        case "showEditor":
          view.set({ bottom: "editor" });
          return true;
        case "showMix":
          // F3 again goes back to the editor, as in Studio One.
          view.set({ bottom: view.state.bottom === "mix" ? "editor" : "mix" });
          return true;
        case "panelTrack":
          togglePanel("track");
          return true;
        case "panelSounds":
          togglePanel("sounds");
          return true;
        case "panelAi":
          togglePanel("ai");
          return true;
        case "settings":
          actions.openSettings(actions.settings ? null : "ai");
          return true;
        case "exportAudio":
          actions.openExport(!actions.exportOpen);
          return true;
        case "toolZoom":
          view.set({ tool: "zoom" });
          return true;
        case "toolArrow":
          view.set({ tool: "arrow" });
          return true;
        case "toolPencil":
          view.set({ tool: "pencil" });
          return true;
        case "toolEraser":
          view.set({ tool: "eraser" });
          return true;
        default:
          return false;
      }
    },
    [zoom, zoomRows],
  );

  // Keyboard: one table (shortcuts.ts). Ctrl/Cmd held turns the arrow into a pencil.
  useEffect(() => {
    const down = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      // While typing, keys are the field's; F4 to F6 (the side column) still work.
      const typingField = target && (target.tagName === "INPUT" || target.tagName === "SELECT" || target.tagName === "TEXTAREA");
      if (typingField && !/^F[23456]$/.test(e.code)) return;
      if (e.key === (MAC ? "Meta" : "Control")) view.set({ pencilHeld: true });
      // The computer keyboard as a piano takes its keys first (docs/piano-roll.md, 8.2).
      if (audio.keyDown(e)) {
        e.preventDefault();
        return;
      }
      const action = actionFor(e, DEFAULT_SHORTCUTS, MAC);
      if (!action) return;
      if (pianoMode && !PIANO_MODE_ALLOWED.has(action)) return;
      if (perform(action)) e.preventDefault();
    };
    const up = (e: KeyboardEvent) => {
      if (e.key === (MAC ? "Meta" : "Control")) view.set({ pencilHeld: false });
      audio.keyUp(e);
    };
    const blur = () => {
      view.set({ pencilHeld: false });
      audio.releaseAll();
    };
    window.addEventListener("keydown", down);
    window.addEventListener("keyup", up);
    window.addEventListener("blur", blur);
    return () => {
      window.removeEventListener("keydown", down);
      window.removeEventListener("keyup", up);
      window.removeEventListener("blur", blur);
    };
  }, [perform, pianoMode]);

  // Menu bar (main process): edit and view actions run here.
  useEffect(
    () =>
      bridge.onMenu((a: MenuAction) => {
        if (a === "toggleAuthorship") view.set({ authorship: !view.state.authorship });
        else if (a === "togglePanel") togglePanel(null);
        else if (a === "panelTrack") togglePanel("track");
        else if (a === "panelSounds") togglePanel("sounds");
        else if (a === "panelAi") togglePanel("ai");
        else if (a === "showEditor") perform("showEditor");
        else if (a === "showMix") perform("showMix");
        else if (a === "resetLayout") view.set({ ...LAYOUT_DEFAULTS, arrZoom: null, panelPeek: false });
        else if (a === "skills") actions.openSkills(true);
        else if (a === "midiOut") actions.openMidiOut(true);
        else if (a === "settings") actions.openSettings("ai");
        else perform(a);
      }),
    [perform],
  );

  // What the user's AI asks of the window (ai-control.ts), with the view as it is when it asks.
  const showRef = useRef<(start: number, end: number) => void>(() => {});
  showRef.current = (start, end) => {
    if (!rollSize.width) return;
    const pxPerTick = Math.max(0.004, Math.min(1.2, rollSize.width / Math.max(1, end - start)));
    const id = replica.song.context.activeTrackId;
    const pitches = (id ? (notesByTrack(replica.song).get(id) ?? []) : []).filter((n) => n.start < end && n.start + n.duration > start).map((n) => n.pitch);
    view.animate({ startTick: start, pxPerTick, ...(pitches.length ? { scrollY: centerOnPitches(rollView, Math.min(...pitches), Math.max(...pitches)) } : {}) }, 260);
    if (id) view.set({ centredTrack: id });
  };
  useEffect(() => {
    const parts = { audio, actions, replica, view, bridge, lang, show: (start: number, end: number) => showRef.current(start, end) };
    // For the harness too (scripts/interaccion.mjs), which has no main process to ask.
    if (onEditor) Object.assign((window as unknown as { fhTest: object }).fhTest, { ask: (kind: WindowAskKind, ask: never) => answerAi(parts, kind, ask) });
    return bridge.onAiAsk(({ id, kind, ask }) => void answerAi(parts, kind, ask as never).then((answer) => bridge.aiAnswer(id, answer)));
  }, []);

  const onWheel = useCallback(
    (e: WheelEvent) => {
      e.preventDefault();
      // Lines (Firefox) and pages become pixels; every step glides instead of jumping.
      const unit = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? rollSize.height : 1;
      const deltaX = e.deltaX * unit;
      const deltaY = e.deltaY * unit;
      const at = (g: Position): RollView => ({ ...rollView, ...g });
      if (e.altKey) {
        // Alt + wheel: vertical zoom by steps, around the pitch under the mouse (Studio One does the same).
        const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
        const now = performance.now();
        if (now - lastRowWheel.current < 120 || deltaY === 0) return;
        lastRowWheel.current = now;
        zoomRows(deltaY < 0 ? 1 : -1, e.clientY - rect.top);
      } else if (e.ctrlKey || e.metaKey) {
        const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
        const anchor = e.clientX - rect.left;
        view.glide((g) => zoomAt(at(g), Math.exp(-deltaY * 0.0015), anchor));
      } else if (e.shiftKey || Math.abs(deltaX) > Math.abs(deltaY)) {
        const dx = e.shiftKey ? deltaY || deltaX : deltaX;
        view.glide((g) => ({ startTick: Math.max(0, g.startTick + dx / g.pxPerTick) }));
      } else {
        view.glide((g) => ({ scrollY: clampScrollY(at(g), g.scrollY + deltaY) }));
      }
    },
    [rollSize.width, rollSize.height, zoomRows],
  );

  // Arrangement height (splitter): as tall as the tracks need by default; the piano roll keeps at
  // least ROLL_MIN pixels; at least one track stays in sight. When the tracks do not fit, the
  // default is ARR_SHARE of the height: the arrangement scrolls and the roll keeps room for notes
  // (its toolbar, strips and velocity lane alone take about ROLL_MIN).
  const laneH = compact ? SIZE.arrangeLaneCompact : SIZE.arrangeLane;
  // F2.4: with the automation lanes and the "Buses" group, the rows say how tall it is.
  const arrRows = arrangementRows(song, SIZE.arrangeStrip, { track: laneH, lane: SIZE.autoLane, group: SIZE.autoGroup, bus: SIZE.autoBus, add: SIZE.autoAdd, gap: SIZE.addTrackRow }, new Set(v.autoOpen), v.busesOpen, compact, v.laneHeights);
  const arrNatural = arrRows.bottom + (arrRows.rows.some((r) => r.kind === "buses") ? 1 : 27);
  const arrMin = SIZE.arrangeStrip + laneH + 4;
  const arrMax = Math.max(arrMin, (workSize.height || 800) - ROLL_MIN);
  const arrDefault = arrNatural <= arrMax ? arrNatural : Math.min(arrMax, Math.max(arrMin, Math.round((workSize.height || 800) * ARR_SHARE)));
  useEffect(() => {
    // Saved once the view settles (a vertical zoom glides through in-between heights).
    // A column opened only for a moment (panelPeek) is remembered folded.
    const id = setTimeout(
      () =>
        saveLayout({
          headerWidth: v.headerWidth,
          panelWidth: v.panelWidth,
          arrHeight: v.arrHeight,
          rowHeight: v.rowHeight,
          panelOpen: v.panelOpen && !v.panelPeek,
          panelTab: v.panelTab,
          bottom: v.bottom,
          mixArrHeight: v.mixArrHeight,
          mixMax: v.mixMax,
          mixNarrow: v.mixNarrow,
        }),
      400,
    );
    return () => clearTimeout(id);
  }, [v.headerWidth, v.panelWidth, v.arrHeight, v.rowHeight, v.panelOpen, v.panelPeek, v.panelTab, v.bottom, v.mixArrHeight, v.mixMax, v.mixNarrow]);
  // F2.2 part B: with the console, the arrangement has its own height; by default it leaves the
  // console CONSOLE_MIN pixels, and never more than the tracks need.
  const mixing = v.bottom === "mix";
  const sampling = isSampler(track) && v.rollTab === "sampler";
  const mixArrMax = Math.max(arrMin, (workSize.height || 800) - CONSOLE_MIN);
  const mixArrDefault = Math.min(arrNatural, mixArrMax);
  const arrShown = mixing ? Math.min(v.mixArrHeight ?? mixArrDefault, mixArrMax) : Math.min(v.arrHeight ?? arrDefault, arrMax);

  useSyncExternalStore(editor.subscribe, editor.getVersion);
  const overlayMenus = editor.overlay;
  const playhead = audio.player.playing ? null : song.context.cursor;
  const visible = rollSize.width > 0 ? { start: v.startTick, end: v.startTick + rollSize.width / v.pxPerTick } : null;

  // What the user sees, for the AI's get_user_context (note names, colours, visible bars, open lanes).
  const lanesOpenKey = arrRows.rows.filter((r) => r.kind === "lane").map((r) => `${(r as { owner: string }).owner}|${(r as { key: string }).key}`).join(",");
  const visibleStart = visible ? Math.round(visible.start) : null;
  const visibleEnd = visible ? Math.round(visible.end) : null;
  useEffect(() => {
    const id = setTimeout(() => {
      bridge.viewInfo({
        noteNames: v.noteNames,
        authorship: v.authorship,
        visible: visibleStart !== null && visibleEnd !== null ? { start: visibleStart, end: visibleEnd } : null,
        lanesOpen: lanesOpenKey ? lanesOpenKey.split(",").map((x) => ({ owner: x.split("|")[0]!, key: x.split("|")[1]! })) : [],
        laneChosen: v.laneChosen,
        partsSelected: v.partSel,
      });
    }, 300);
    return () => clearTimeout(id);
  }, [v.noteNames, v.authorship, visibleStart, visibleEnd, lanesOpenKey, v.laneChosen?.owner, v.laneChosen?.key, v.partSel.join()]);

  return (
    <ActionsCtx.Provider value={actions}>
    <div
      className={(v.panelOpen ? "app" : "app pclosed") + (compact && v.compactPanel ? " cpanel" : "")}
      ref={appRef}
      style={{ "--hdr-w": `${v.headerWidth}px`, "--act-w": `${v.panelWidth}px` } as React.CSSProperties}
      onDragOver={(e) => {
        if (e.dataTransfer.types.includes("Files")) e.preventDefault();
      }}
      onDrop={(e) => {
        const files = [...e.dataTransfer.files];
        if (!files.length) return;
        e.preventDefault();
        void actions.dropFiles(files);
      }}
    >
      <TopBar audio={audio} />
      <div className="main">
        <div className="work" ref={workRef}>
          {!(mixing && v.mixMax) && (
            <>
              <Arrangement
                compact={compact}
                visible={visible}
                onSelectTrack={selectTrack}
                onPan={pan}
                onToggle={toggleTrack}
                audio={audio}
                height={mixing || v.arrHeight !== null || arrDefault < arrNatural ? arrShown : null}
              />
              <Splitter
                dir="row"
                className="arrsplit"
                value={arrShown}
                min={arrMin}
                max={mixing ? mixArrMax : arrMax}
                sign={1}
                label={t("splitArrangement")}
                onChange={(h) =>
                  mixing
                    ? view.set({ mixArrHeight: h >= mixArrDefault - 2 && h <= mixArrDefault + 2 ? null : h })
                    : view.set({ arrHeight: h >= arrDefault - 2 && h <= arrDefault + 2 ? null : h })
                }
                onReset={() => view.set(mixing ? { mixArrHeight: null } : { arrHeight: null })}
              />
            </>
          )}
          {mixing && <Console audio={audio} onSelectTrack={selectTrack} onToggle={toggleTrack} />}
          {!mixing && (
          <section className="roll" aria-label={t("pianoRoll")}>
            <SamplerTabs />
            {sampling ? (
              <>
                <FrozenBar audio={audio} />
                <SamplerView key={track!.id} audio={audio} track={track!} />
              </>
            ) : (
            <>
            <RollToolbar
              onGridMenu={(anchor) => {
                const r = anchor.getBoundingClientRect();
                editor.gridMenu(r.left, r.bottom + 4);
              }}
            />
            <FrozenBar audio={audio} />
            <RollArea v={rollView} editor={editor} audio={audio} playhead={playhead} onResize={setRollSize} onWheel={onWheel} onKeyPress={(p) => audio.audition(p, 90)} />
            <KeyGuide audio={audio} />
            </>
            )}
          </section>
          )}
        </div>
        {v.panelOpen && !compact && (
          <Splitter
            dir="col"
            className="actsplit"
            value={v.panelWidth}
            min={260}
            max={520}
            sign={-1}
            label={t("splitPanel")}
            onChange={(w) => view.set({ panelWidth: w })}
            onReset={() => view.set({ panelWidth: LAYOUT_DEFAULTS.panelWidth })}
          />
        )}
        <SidePanel audio={audio} compact={compact} />
        <Rail />
      </div>
      <AiWritingBar />
      <AiProposalBar audio={audio} />
      <AiCompareBar audio={audio} />
      {overlayMenus.menu && <ContextMenu {...overlayMenus.menu} onClose={() => editor.closeMenus()} />}
      {overlayMenus.quantizeDialog && <QuantizeDialog editor={editor} {...overlayMenus.quantizeDialog} />}
      <RepeatDialog />
      <Mixer />
      <EffectWindow audio={audio} />
      <AutomatePicker audio={audio} />
      <Settings audio={audio} />
      <ExportDialog audio={audio} />
      <FreezeDialog audio={audio} />
      <NotesModelDialog />
      <Notice />
    </div>
    </ActionsCtx.Provider>
  );
}
