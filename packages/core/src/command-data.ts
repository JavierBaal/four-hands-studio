/**
 * Commands as data: what the window sends to the main process for one gesture, and what an AI
 * proposal stores until it is accepted (H4). `runCommands` applies a list inside one transaction.
 */
import { type BusChanges, type BusSpec, type SendChanges, addBus, moveBus, removeBus, setOutput, setSend, removeSend, updateBus } from "./buses.js";
import { type ChainTarget, type InsertChanges, type InsertSpec, addInsert, moveInsert, removeInsert, updateInsert } from "./effects.js";
import {
  type NoteChange,
  type NoteSpec,
  type SongProperties,
  type TrackChanges,
  type TrackSpec,
  addAnnotation,
  addNotes,
  addSection,
  addTrack,
  deleteNotes,
  moveNotes,
  moveTrack,
  removeAnnotation,
  removeSection,
  removeTrack,
  setChord,
  setPedal,
  setCurve,
  setKeyChanges,
  setSongProperties,
  setReferences,
  setTempoChanges,
  updateAnnotation,
  updateNotes,
  updateSection,
  updateTrack,
} from "./commands.js";
import { type CloneOptions, cloneTrack } from "./clone-track.js";
import { type FreezeSpec, freezeTracks, frozenToAudio, unfreezeTracks } from "./frozen.js";
import { type SamplerChanges, setSampler } from "./sampler.js";
import { CommandError, type Transaction } from "./document.js";
import { type ClipFile, type ClipFit, type ClipShaping, addClips, reverseClips, reversedBefore, setClipFit, setClipShape } from "./audio-clips.js";
import { type PartChanges, type PartMove, type PartSpec, addPart, duplicateParts, mergeParts, moveParts, removeParts, repeatParts, splitPart, updatePart } from "./parts.js";
import { type AutomationOwner, setAutomation, shiftAutomation, writeAutomation } from "./automation.js";
import type { Annotation, AutoPoint, CcPoint, CurveKind, KeyChange, PedalSpan, Section, TempoPoint } from "./model.js";

export type CommandData =
  | { type: "addNotes"; trackId: string; notes: NoteSpec[] }
  | { type: "setTempoChanges"; points: TempoPoint[] }
  | { type: "setKeyChanges"; changes: KeyChange[] }
  | { type: "updateNotes"; changes: NoteChange[] }
  | { type: "moveNotes"; ids: string[]; ticks?: number; semitones?: number }
  | { type: "deleteNotes"; ids: string[] }
  /** `index`: its place in the track order (by default, last), in the same step (A5a: notes under their voice); `sampler`: it plays through one. */
  | { type: "addTrack"; spec: TrackSpec; index?: number; sampler?: SamplerChanges }
  | { type: "updateTrack"; id: string; changes: TrackChanges }
  /** The track again under it, with its instrument, effects and mix (clone-track.ts); `content`: its music too. */
  | ({ type: "cloneTrack"; id: string } & CloneOptions)
  /** Tracks already rendered (frozen.ts); `frozenToAudio` gives the new audio track's id. */
  | { type: "freezeTracks"; tracks: FreezeSpec[] }
  | { type: "unfreezeTracks"; ids: string[] }
  | { type: "frozenToAudio"; id: string; name: string }
  /** The sampler of a track (sampler.ts); one that is not a sampler becomes one. */
  | { type: "setSampler"; id: string; changes: SamplerChanges }
  | { type: "removeTrack"; id: string }
  | { type: "moveTrack"; id: string; index: number }
  | { type: "setPedal"; trackId: string; spans: PedalSpan[] }
  | { type: "setCurve"; trackId: string; kind: CurveKind; from: number; to: number; points: CcPoint[] }
  | { type: "addSection"; spec: Omit<Section, "id"> }
  | { type: "updateSection"; id: string; changes: Partial<Omit<Section, "id">> }
  | { type: "removeSection"; id: string }
  | { type: "setChord"; tick: number; symbol: string | null }
  | { type: "addAnnotation"; spec: Omit<Annotation, "id" | "author"> }
  | { type: "updateAnnotation"; id: string; changes: Partial<Pick<Annotation, "start" | "end" | "text" | "trackIds">> }
  | { type: "removeAnnotation"; id: string }
  | { type: "setSongProperties"; props: SongProperties }
  | { type: "setReferences"; list: { id: string; name: string }[]; active?: string }
  | { type: "addInsert"; target: ChainTarget; spec: InsertSpec; index?: number }
  | { type: "removeInsert"; id: string }
  | { type: "moveInsert"; id: string; index: number; target?: ChainTarget }
  | { type: "updateInsert"; id: string; changes: InsertChanges }
  | { type: "addBus"; spec: BusSpec }
  | { type: "removeBus"; id: string }
  | { type: "updateBus"; id: string; changes: BusChanges }
  | { type: "moveBus"; id: string; index: number }
  | { type: "setOutput"; source: string; bus: string | null }
  | { type: "setSend"; source: string; bus: string; changes: SendChanges }
  | { type: "removeSend"; source: string; bus: string }
  | { type: "setAutomation"; owner: AutomationOwner; key: string; points: AutoPoint[]; name?: string }
  | { type: "writeAutomation"; owner: AutomationOwner; key: string; from: number; to: number; values: number[]; base: number; name?: string }
  | { type: "shiftAutomation"; owner: AutomationOwner; key: string; delta: number }
  | { type: "addPart"; spec: PartSpec }
  | { type: "addClips"; trackId: string; at: number; files: ClipFile[] }
  | { type: "updatePart"; id: string; changes: PartChanges }
  | { type: "setClipFit"; ids: string[]; fit: ClipFit }
  | { type: "setClipShape"; ids: string[]; shape: ClipShaping }
  | { type: "reverseClips"; ids: string[]; reverse?: boolean }
  | { type: "reversedBefore"; ids: string[] }
  | { type: "removeParts"; ids: string[] }
  | { type: "moveParts"; ids: string[]; by: PartMove }
  | { type: "duplicateParts"; ids: string[] }
  | { type: "repeatParts"; ids: string[]; times: number }
  | { type: "splitPart"; id: string; at: number }
  | { type: "mergeParts"; ids: string[] };

/** What each command returns: new ids for the commands that create things, otherwise null. */
export type CommandResult = string[] | string | null;

export function runCommand(tx: Transaction, c: CommandData): CommandResult {
  switch (c.type) {
    case "setSampler":
      setSampler(tx, c.id, c.changes);
      return null;
    case "addNotes":
      return addNotes(tx, c.trackId, c.notes);
    case "updateNotes":
      updateNotes(tx, c.changes);
      return null;
    case "setTempoChanges":
      setTempoChanges(tx, c.points);
      return null;
    case "setKeyChanges":
      setKeyChanges(tx, c.changes);
      return null;
    case "moveNotes": {
      const by: { ticks?: number; semitones?: number } = {};
      if (c.ticks !== undefined) by.ticks = c.ticks;
      if (c.semitones !== undefined) by.semitones = c.semitones;
      moveNotes(tx, c.ids, by);
      return null;
    }
    case "deleteNotes":
      deleteNotes(tx, c.ids);
      return null;
    case "addTrack": {
      const id = addTrack(tx, c.spec);
      if (c.sampler) setSampler(tx, id, c.sampler);
      if (c.index !== undefined) moveTrack(tx, id, c.index);
      return id;
    }
    case "updateTrack":
      updateTrack(tx, c.id, c.changes);
      return null;
    case "cloneTrack":
      return cloneTrack(tx, c.id, { ...(c.name !== undefined ? { name: c.name } : {}), ...(c.content ? { content: true } : {}) });
    case "freezeTracks":
      freezeTracks(tx, c.tracks);
      return null;
    case "unfreezeTracks":
      unfreezeTracks(tx, c.ids);
      return null;
    case "frozenToAudio":
      return frozenToAudio(tx, c.id, c.name);
    case "removeTrack":
      removeTrack(tx, c.id);
      return null;
    case "moveTrack":
      moveTrack(tx, c.id, c.index);
      return null;
    case "setCurve":
      setCurve(tx, c.trackId, c.kind, c.from, c.to, c.points);
      return null;
    case "setAutomation":
      setAutomation(tx, c.owner, c.key, c.points, c.name);
      return null;
    case "writeAutomation":
      writeAutomation(tx, c.owner, c.key, c.from, c.to, c.values, c.base, c.name);
      return null;
    case "shiftAutomation":
      shiftAutomation(tx, c.owner, c.key, c.delta);
      return null;
    case "addPart":
      return addPart(tx, c.spec);
    case "addClips":
      return addClips(tx, c.trackId, c.at, c.files);
    case "updatePart":
      updatePart(tx, c.id, c.changes);
      return null;
    case "setClipFit":
      setClipFit(tx, c.ids, c.fit);
      return null;
    case "setClipShape":
      setClipShape(tx, c.ids, c.shape);
      return null;
    case "reverseClips":
      reverseClips(tx, c.ids, c.reverse);
      return null;
    case "reversedBefore":
      return reversedBefore(tx, c.ids);
    case "removeParts":
      removeParts(tx, c.ids);
      return null;
    case "moveParts":
      return moveParts(tx, c.ids, c.by);
    case "duplicateParts":
      return duplicateParts(tx, c.ids);
    case "repeatParts":
      return repeatParts(tx, c.ids, c.times);
    case "splitPart":
      return splitPart(tx, c.id, c.at);
    case "mergeParts":
      return mergeParts(tx, c.ids);
    case "setPedal":
      setPedal(tx, c.trackId, c.spans);
      return null;
    case "addSection":
      return addSection(tx, c.spec);
    case "updateSection":
      updateSection(tx, c.id, c.changes);
      return null;
    case "removeSection":
      removeSection(tx, c.id);
      return null;
    case "setChord":
      setChord(tx, c.tick, c.symbol);
      return null;
    case "addAnnotation":
      return addAnnotation(tx, c.spec);
    case "updateAnnotation":
      updateAnnotation(tx, c.id, c.changes);
      return null;
    case "removeAnnotation":
      removeAnnotation(tx, c.id);
      return null;
    case "setSongProperties":
      setSongProperties(tx, c.props);
      return null;
    case "setReferences":
      setReferences(tx, c.list, c.active);
      return null;
    case "addInsert":
      return addInsert(tx, c.target, c.spec, c.index);
    case "removeInsert":
      removeInsert(tx, c.id);
      return null;
    case "moveInsert":
      moveInsert(tx, c.id, c.index, c.target);
      return null;
    case "updateInsert":
      updateInsert(tx, c.id, c.changes);
      return null;
    case "addBus":
      return addBus(tx, c.spec);
    case "removeBus":
      removeBus(tx, c.id);
      return null;
    case "updateBus":
      updateBus(tx, c.id, c.changes);
      return null;
    case "moveBus":
      moveBus(tx, c.id, c.index);
      return null;
    case "setOutput":
      setOutput(tx, c.source, c.bus);
      return null;
    case "setSend":
      setSend(tx, c.source, c.bus, c.changes);
      return null;
    case "removeSend":
      removeSend(tx, c.source, c.bus);
      return null;
    default:
      throw new CommandError(`Unknown command: ${(c as { type?: unknown }).type}`);
  }
}

/** Applies a list of commands in order and returns their results, in the same order. */
export function runCommands(tx: Transaction, commands: readonly CommandData[]): CommandResult[] {
  return commands.map((c) => runCommand(tx, c));
}
