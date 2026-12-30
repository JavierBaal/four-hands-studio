/**
 * What the user is looking at and holding: tool, grid, zoom, scroll, layers, panel.
 * Lives only in the window. Selection, loop, cursor and active track do not live here: they are
 * part of the shared context in the song, because the AI reads them.
 */
import type { GridValue } from "./roll/geometry.js";
import type { NoteNames } from "./music.js";

/** `scissors` (16/12/2026) cuts parts in the arrangement; in the piano roll it works as the arrow. */
export type Tool = "arrow" | "pencil" | "eraser" | "zoom" | "scissors";
export type PanelTab = "track" | "sounds" | "ai";

export interface ViewState {
  tool: Tool;
  gridOn: boolean;
  grid: GridValue;
  /** Horizontal zoom of the piano roll. */
  pxPerTick: number;
  /** Tick at the left edge of the piano roll. */
  startTick: number;
  /** Vertical scroll of the piano roll, in pixels from the top row (pitch 127). */
  scrollY: number;
  /** Height of a piano roll row (vertical zoom, roll/geometry.ts ROW_STEPS). */
  rowHeight: number;
  authorship: boolean;
  scale: boolean;
  panelOpen: boolean;
  /** The tab of the side column: the active track, or the AI's activity. */
  panelTab: PanelTab;
  /** Below 1000 px the column opens over the piano roll, only when asked for. */
  compactPanel: boolean;
  /**
   * The column was folded and something opened it for a moment (a track's sound): it folds again
   * once the sound is chosen, unless the user starts working in it (29/10/2026).
   */
  panelPeek: boolean;
  noteNames: NoteNames;
  /** Ctrl/Cmd held: the arrow works as a pencil (docs/piano-roll.md, 3). */
  pencilHeld: boolean;
  /** Track whose notes the vertical scroll was last centred on (centred once per track). */
  centredTrack: string | null;
  /** What a sampler's track shows in the piano roll's place: its notes or the sampler (SA2). */
  rollTab: "notes" | "sampler";
  /** Which lane shows under the piano roll (docs/piano-roll.md, 7). */
  lane: "velocity" | "pedal" | "expression" | "modulation";
  /**
   * Layout the user dragged (15/10/2026). The sizes of docs/design.md are the
   * defaults; `arrHeight` null means "as tall as the tracks need".
   */
  headerWidth: number;
  panelWidth: number;
  arrHeight: number | null;
  /**
   * F2.2 part B (03/11/2026): what fills the piano roll's place, as in Studio One: the editor
   * (F2) or the console (F3). With the console, the arrangement keeps its own height (`mixArrHeight`,
   * null: a default that leaves the console room) and «Ampliar» hides it (`mixMax`). «Estrecho»
   * makes every strip narrow.
   */
  bottom: "editor" | "mix";
  mixArrHeight: number | null;
  mixMax: boolean;
  mixNarrow: boolean;
  /** Arrangement zoom (lupa or Ctrl + wheel over it): the ticks shown, or null for the whole song. */
  arrZoom: { start: number; span: number } | null;
  /**
   * F2.4 (AU3): the tracks, buses and "master" whose automation lanes the user opened, and the
   * "Buses" group unfolded. Only the user opens them: the AI never does (the council, 09/12/2026).
   */
  autoOpen: string[];
  busesOpen: boolean;
  /** Each lane's height, by "owner|key" (34 to 160 px; Fran, 09/12/2026). Absent: the normal one. */
  laneHeights: Record<string, number>;
  /** The lane the user last touched (get_user_context). */
  laneChosen: { owner: string; key: string } | null;
  /**
   * Parts selected in the arrangement (ESTUDIO_EDICION_ARREGLO.md, phase 1). While there are, Supr,
   * D, G and Alt + X act on them; a click in the piano roll gives the keys back to the notes.
   */
  partSel: string[];
}

export const LAYOUT_DEFAULTS = { headerWidth: 196, panelWidth: 288, arrHeight: null, rowHeight: 15, panelOpen: true, panelTab: "ai", bottom: "editor", mixArrHeight: null, mixMax: false, mixNarrow: false } as const;
export type Layout = Pick<ViewState, "headerWidth" | "panelWidth" | "arrHeight" | "rowHeight" | "panelOpen" | "panelTab" | "bottom" | "mixArrHeight" | "mixMax" | "mixNarrow">;
const LAYOUT_KEY = "fh.layout";

/** The layout this person left last time (a per-window convenience: localStorage is enough). */
export function savedLayout(): Layout {
  try {
    const raw = JSON.parse(localStorage.getItem(LAYOUT_KEY) ?? "null") as Partial<Layout> | null;
    if (!raw) return { ...LAYOUT_DEFAULTS };
    const num = (v: unknown, d: number) => (typeof v === "number" && Number.isFinite(v) ? v : d);
    return {
      headerWidth: num(raw.headerWidth, LAYOUT_DEFAULTS.headerWidth),
      // Never narrower than the tabs and the fold arrow need (29/10/2026).
      panelWidth: Math.max(260, num(raw.panelWidth, LAYOUT_DEFAULTS.panelWidth)),
      arrHeight: typeof raw.arrHeight === "number" && Number.isFinite(raw.arrHeight) ? raw.arrHeight : null,
      rowHeight: Math.max(12, Math.min(24, num(raw.rowHeight, LAYOUT_DEFAULTS.rowHeight))),
      // Folded or open, and on which tab, as the person left it.
      panelOpen: typeof raw.panelOpen === "boolean" ? raw.panelOpen : LAYOUT_DEFAULTS.panelOpen,
      panelTab: raw.panelTab === "track" || raw.panelTab === "sounds" || raw.panelTab === "ai" ? raw.panelTab : LAYOUT_DEFAULTS.panelTab,
      // The console as it was left: open or not, its height, enlarged, narrow.
      bottom: raw.bottom === "mix" ? "mix" : "editor",
      mixArrHeight: typeof raw.mixArrHeight === "number" && Number.isFinite(raw.mixArrHeight) ? raw.mixArrHeight : null,
      mixMax: raw.mixMax === true,
      mixNarrow: raw.mixNarrow === true,
    };
  } catch {
    return { ...LAYOUT_DEFAULTS };
  }
}

export function saveLayout(layout: Layout): void {
  try {
    localStorage.setItem(LAYOUT_KEY, JSON.stringify(layout));
  } catch {
    // Storage blocked: the layout simply is not remembered.
  }
}

/** Where the piano roll is looking: the fields that move smoothly. */
export type Position = Pick<ViewState, "startTick" | "pxPerTick" | "scrollY" | "rowHeight">;

/** Time constant of a glide: about 90 % of the way in 2.3 × this. */
const GLIDE_MS = 45;

function reducedMotion(): boolean {
  return typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;
}

/** Zoom moves in ratios (log space), so zooming in and out feel the same; the rest, linearly. */
function mix(key: keyof Position, from: number, to: number, k: number): number {
  if (key === "pxPerTick" && from > 0 && to > 0) return from * Math.pow(to / from, k);
  return from + (to - from) * k;
}

export class ViewStore {
  state: ViewState;
  private listeners = new Set<() => void>();
  version = 0;

  constructor(initial: ViewState) {
    this.state = initial;
  }

  /** Changes the view at once. Setting a position field stops any movement in progress. */
  set(changes: Partial<ViewState>): void {
    if ("startTick" in changes || "pxPerTick" in changes || "scrollY" in changes || "rowHeight" in changes) this.stopAnimation();
    this.apply(changes);
  }

  private apply(changes: Partial<ViewState>): void {
    let changed = false;
    for (const [k, v] of Object.entries(changes)) {
      if (this.state[k as keyof ViewState] !== v) changed = true;
    }
    if (!changed) return;
    this.state = { ...this.state, ...changes };
    this.version++;
    for (const l of this.listeners) l();
  }

  private animation = 0;
  private animating = false;
  private goal: Position | null = null;

  /** True while the view is moving on its own (an animation or a glide). */
  get moving(): boolean {
    return this.animating || this.goal !== null;
  }

  /**
   * Moves the view smoothly to new values (jumps: clicking the arrangement, turning the page while
   * playing) with an ease-out curve. Respects "reduce motion".
   */
  animate(target: Partial<Position>, ms = 180): void {
    this.stopAnimation();
    if (reducedMotion() || ms <= 0) {
      this.apply(target);
      return;
    }
    const from = this.position();
    const t0 = performance.now();
    this.animating = true;
    const step = () => {
      const k = Math.min(1, (performance.now() - t0) / ms);
      const e = 1 - Math.pow(1 - k, 3);
      const next: Partial<ViewState> = {};
      for (const key of Object.keys(target) as (keyof Position)[]) next[key] = mix(key, from[key], target[key]!, e);
      this.apply(next);
      if (k < 1) this.animation = requestAnimationFrame(step);
      else this.animating = false;
    };
    this.animation = requestAnimationFrame(step);
  }

  /**
   * Wheel, trackpad and zoom keys: the view glides toward a goal that each new event pushes
   * further, so a mouse wheel's steps become one smooth movement. `update` gets the goal so far.
   */
  glide(update: (goal: Position) => Partial<Position>): void {
    if (reducedMotion()) {
      this.set(update(this.position()));
      return;
    }
    if (this.animating) {
      cancelAnimationFrame(this.animation);
      this.animating = false;
    }
    const base = this.goal ?? this.position();
    this.goal = { ...base, ...update(base) };
    if (this.animation) return;
    let last = performance.now();
    const step = () => {
      const goal = this.goal;
      if (!goal) return;
      const now = performance.now();
      const k = 1 - Math.exp(-(now - last) / GLIDE_MS);
      last = now;
      const cur = this.position();
      const next: Position = {
        startTick: mix("startTick", cur.startTick, goal.startTick, k),
        pxPerTick: mix("pxPerTick", cur.pxPerTick, goal.pxPerTick, k),
        scrollY: mix("scrollY", cur.scrollY, goal.scrollY, k),
        rowHeight: mix("rowHeight", cur.rowHeight, goal.rowHeight, k),
      };
      const done =
        Math.abs(next.startTick - goal.startTick) * goal.pxPerTick < 0.25 &&
        Math.abs(next.scrollY - goal.scrollY) < 0.25 &&
        Math.abs(next.rowHeight - goal.rowHeight) < 0.05 &&
        Math.abs(next.pxPerTick / goal.pxPerTick - 1) < 0.0005;
      this.apply(done ? goal : next);
      if (done) {
        this.goal = null;
        this.animation = 0;
      } else this.animation = requestAnimationFrame(step);
    };
    this.animation = requestAnimationFrame(step);
  }

  /** Stops any movement in progress (a drag or a direct change takes over). */
  stopAnimation(): void {
    cancelAnimationFrame(this.animation);
    this.animation = 0;
    this.animating = false;
    this.goal = null;
  }

  private position(): Position {
    return { startTick: this.state.startTick, pxPerTick: this.state.pxPerTick, scrollY: this.state.scrollY, rowHeight: this.state.rowHeight };
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  getVersion = (): number => this.version;
}

export function initialView(lang: "es" | "en"): ViewState {
  return {
    tool: "arrow",
    partSel: [],
    gridOn: true,
    grid: "1/8",
    pxPerTick: 90 / 3840,
    startTick: 0,
    scrollY: 0,
    authorship: true,
    scale: true,
    compactPanel: false,
    panelPeek: false,
    noteNames: lang === "es" ? "solfege" : "letters",
    pencilHeld: false,
    centredTrack: null,
    lane: "velocity",
    rollTab: "sampler",
    arrZoom: null,
    autoOpen: [],
    busesOpen: false,
    laneHeights: {},
    laneChosen: null,
    ...savedLayout(),
  };
}
