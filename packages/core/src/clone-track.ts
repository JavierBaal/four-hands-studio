/**
 * A track again under itself (28/12/2026): its instrument, its effects with everything set in them,
 * its mix, its output and its sends, and its library card. What the plugins hold inside (Kontakt's
 * instrument) lives outside the song: the app copies it, instrument by track and effects by their
 * place in the chain, which is the same in both (session.ts, `trackCloned`).
 *
 * With `content`, what is played too: parts, notes, clips, pedal, curves and automation. The copied
 * notes belong to whoever clones, as with any copy.
 */
import { addNotes, nextChannel, nextColor } from "./commands.js";
import { CommandError, type Transaction } from "./document.js";
import type { AutomationLane, Insert, Song, Track } from "./model.js";
import { trackParts } from "./parts-normalize.js";

export interface CloneOptions {
  /** By default, the track's own with the next free number: "Piano 2". */
  name?: string;
  /** Its music too. Absent: an empty track, ready to write on. */
  content?: boolean;
}

/** "Piano" → "Piano 2", "Piano 2" → "Piano 3": the first number no track has. */
export function cloneName(song: Song, name: string): string {
  const names = new Set(Object.values(song.tracks).map((t) => t.name));
  const m = /^(.*\S)\s+(\d{1,3})$/.exec(name);
  const base = m ? m[1]! : name;
  for (let n = m ? Number(m[2]) + 1 : 2; ; n++) if (!names.has(`${base} ${n}`)) return `${base} ${n}`;
}

/** Clones a track right under it. Returns the new one's id. */
export function cloneTrack(tx: Transaction, id: string, options: CloneOptions = {}): string {
  const source = tx.song.tracks[id];
  if (!source) throw new CommandError(`Unknown track: ${id}`);
  const name = options.name?.trim() || cloneName(tx.song, source.name);
  const others = Object.values(tx.song.tracks);
  const copy = structuredClone(source) as Track;
  const newId = tx.nextId("t");
  copy.id = newId;
  copy.name = name;
  // Drums stay on their channel (what makes them drums); the rest take one of their own.
  if (copy.channel !== 9) copy.channel = nextChannel(others);
  copy.color = nextColor(others);
  copy.mute = false;
  copy.solo = false;
  delete copy.guide;
  // A clone is there to be changed: it starts with its plugin, not frozen.
  delete copy.frozen;
  const ids = new Map<string, string>();
  if (copy.inserts) {
    copy.inserts = copy.inserts.map((x): Insert => {
      const fresh = tx.nextId("x");
      ids.set(x.id, fresh);
      const next: Insert = { ...x, id: fresh };
      // An effect that listened to its own track's notes listens to the clone's.
      if (x.sidechain?.from === id) next.sidechain = { ...x.sidechain, from: newId };
      return next;
    });
  }
  copy.pedal = options.content ? copy.pedal : [];
  copy.extraEvents = options.content ? copy.extraEvents : [];
  if (!options.content) {
    delete copy.curves;
    delete copy.automation;
  } else if (copy.automation) {
    const lanes: Record<string, AutomationLane> = {};
    for (const [key, lane] of Object.entries(copy.automation)) lanes[key.replace(/^fx:(x\d+):/, (all, x: string) => (ids.has(x) ? `fx:${ids.get(x)}:` : all))] = lane;
    copy.automation = lanes;
  }
  tx.set(["tracks", newId], copy);
  const order = [...tx.song.trackOrder];
  order.splice(order.indexOf(id) + 1, 0, newId);
  tx.set(["trackOrder"], order);
  if (options.content) {
    const parts = trackParts(tx.song, id).map((p) => structuredClone(p));
    for (const p of parts) {
      const part = tx.nextId("p");
      tx.set(["parts", part], { ...p, id: part, trackId: newId });
    }
    const notes = Object.values(tx.song.notes)
      .filter((n) => n.trackId === id)
      .sort((a, b) => a.start - b.start || a.pitch - b.pitch)
      .map((n) => ({ pitch: n.pitch, start: n.start, duration: n.duration, velocity: n.velocity, ...(n.releaseVelocity !== undefined ? { releaseVelocity: n.releaseVelocity } : {}) }));
    if (notes.length) addNotes(tx, newId, notes);
  }
  return newId;
}
