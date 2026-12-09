/**
 * The arrangement's rows with automation (F2.4, AU3; ESTUDIO_AUTOMATIZACION.md, 5.5 and 9.1): each
 * track, under it the lanes it automates when the user opens them, then a "Buses" group with the
 * buses and the Master. Headers, lanes and clicks use the same rows, so they never disagree.
 *
 * The council's amendments: only lanes that have something are listed (adding one is "+ Automate");
 * lanes never open by themselves when the AI writes (the AI never moves the user's view); the
 * "Buses" group is folded and, folded, shows only the buses with automation.
 */
import { type Song, busList, lanesOf, orderedTracks } from "@fourhands/core";

export type ArrangementRow =
  | { kind: "track"; id: string; y: number; h: number; lanes: number; open: boolean }
  | { kind: "lane"; owner: string; key: string; y: number; h: number }
  | { kind: "add"; owner: string; y: number; h: number }
  | { kind: "buses"; y: number; h: number; open: boolean; automated: number }
  | { kind: "bus"; id: string; y: number; h: number; lanes: number; open: boolean };

export interface RowSizes {
  /** A track's row (SIZE.arrangeLane). */
  track: number;
  /** An automation lane. */
  lane: number;
  /** The "Buses" header and a bus's (or the Master's) row. */
  group: number;
  bus: number;
  /** "+ Automate" under an owner's open lanes. */
  add: number;
  /** The "Add track" button between the tracks and the buses. */
  gap: number;
}

/**
 * The rows, from `top` (under the sections strip). `open`: the tracks, buses and "master" whose
 * lanes the user opened; `busesOpen`: the group unfolded. Compact: tracks only, no lanes (there is
 * no room; the badge still says there is automation).
 */
export function arrangementRows(
  song: Song,
  top: number,
  sizes: RowSizes,
  open: ReadonlySet<string>,
  busesOpen: boolean,
  compact = false,
  heights: Readonly<Record<string, number>> = {},
): { rows: ArrangementRow[]; bottom: number } {
  const rows: ArrangementRow[] = [];
  let y = top;
  const lanesFor = (owner: string) => {
    if (compact || !open.has(owner)) return;
    for (const key of Object.keys(lanesOf(song, owner))) {
      const h = laneHeight(heights, owner, key, sizes.lane);
      rows.push({ kind: "lane", owner, key, y, h });
      y += h;
    }
    rows.push({ kind: "add", owner, y, h: sizes.add });
    y += sizes.add;
  };
  for (const t of orderedTracks(song)) {
    const lanes = Object.keys(lanesOf(song, t.id)).length;
    rows.push({ kind: "track", id: t.id, y, h: sizes.track, lanes, open: lanes > 0 && open.has(t.id) });
    y += sizes.track;
    lanesFor(t.id);
  }
  if (compact) return { rows, bottom: y };
  const owners = [...busList(song).map((b) => b.id), "master"];
  const automated = owners.filter((o) => Object.keys(lanesOf(song, o)).length > 0);
  if (busList(song).length === 0 && automated.length === 0) return { rows, bottom: y };
  y += sizes.gap;
  rows.push({ kind: "buses", y, h: sizes.group, open: busesOpen, automated: automated.length });
  y += sizes.group;
  for (const id of busesOpen ? owners : automated) {
    const lanes = Object.keys(lanesOf(song, id)).length;
    rows.push({ kind: "bus", id, y, h: sizes.bus, lanes, open: lanes > 0 && open.has(id) });
    y += sizes.bus;
    lanesFor(id);
  }
  return { rows, bottom: y };
}

/** The lowest and highest a lane can be dragged to (Fran, 09/12/2026). */
export const LANE_MIN = 34;
export const LANE_MAX = 160;

export function laneHeight(heights: Readonly<Record<string, number>>, owner: string, key: string, normal: number): number {
  const h = heights[`${owner}|${key}`];
  return h === undefined ? normal : Math.max(LANE_MIN, Math.min(LANE_MAX, h));
}

/** The row under a y (canvas coordinates), or null. */
export function rowAt(rows: readonly ArrangementRow[], y: number): ArrangementRow | null {
  for (const r of rows) if (y >= r.y && y < r.y + r.h) return r;
  return null;
}
