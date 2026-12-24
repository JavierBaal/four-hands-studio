import { describe, expect, it } from "vitest";
import { PPQ, SongDocument, USER, addClips, addTrack, emptySong, setClipShape } from "@fourhands/core";
import { clipEvents, clipFiles, clipStartBytes, clipsSoundingAt } from "./clip-events.js";
import { playbackPlan, playbackStart } from "../audio/playback-plan.js";

const BAR = 4 * PPQ;

/** 120 BPM: a bar is 2 s. Voz has a 10 s take at bar 3 and a 4 s one right after; Piano has nothing. */
function makeSong() {
  const s = emptySong("Audio");
  s.tempo = 500000;
  const doc = new SongDocument(s, { now: () => 1 });
  const voz = doc.transact({ actor: USER, label: "x" }, (tx) => {
    const id = addTrack(tx, { name: "Voz", kind: "audio" });
    addTrack(tx, { name: "Piano" });
    addClips(tx, id, 2 * BAR, [
      { file: "bbbb.wav", name: "toma.wav", length: 10 },
      { file: "aaaa.wav", name: "puente.wav", length: 4 },
    ]);
    return id;
  });
  return { doc, song: doc.song, voz };
}
const strips = (voz: string) => (id: string) => (id === voz ? 7 : null);

describe("audio clips for the engine's clip player (A1)", () => {
  it("numbers a track's files by name and says the offset in microseconds, seven bits at a time", () => {
    const { song, voz } = makeSong();
    expect(clipFiles(song, voz)).toEqual(["aaaa.wav", "bbbb.wav"]);
    // 1.5 s = 1 500 000 µs = 0b101101_1100011_0110000_0 in groups of seven.
    const bytes = clipStartBytes(130, 1.5, 3);
    const micros = bytes.slice(0, 5).reduce((v, b) => v * 128 + b[2]!, 0);
    expect(micros).toBe(1_500_000);
    expect(bytes.slice(5)).toEqual([
      [0xb0, 107, 1],
      [0xb0, 108, 2],
      [0x90, 3, 127],
    ]);
  });

  it("each clip starts at its bar from its offset and ends at its end; a cut ends it earlier", () => {
    const { song, voz } = makeSong();
    const ev = clipEvents(song, strips(voz), 0, Infinity);
    const notes = ev.filter((e) => e.data[0]! >> 4 !== 0xb);
    expect(notes.map((e) => [e.tick / BAR, e.strip, e.data])).toEqual([
      [2, 7, [0x90, 0, 127]],
      [7, 7, [0x80, 0, 0]],
      [7, 7, [0x90, 1, 127]],
      [9, 7, [0x80, 1, 0]],
    ]);
    const cut = clipEvents(song, strips(voz), 0, 4 * BAR, 4 * BAR).filter((e) => e.data[0] === 0x80);
    expect(cut.map((e) => e.tick / BAR)).toEqual([4]);
  });

  it("a playback that starts in the middle of a clip starts it there, at the right point of its file", () => {
    const { song, voz } = makeSong();
    const { starts, ends } = clipsSoundingAt(song, strips(voz), 4 * BAR);
    const micros = starts.slice(0, 5).reduce((v, e) => v * 128 + e.data[2]!, 0);
    // Bar 5 is 4 s into the take that starts at bar 3.
    expect(micros).toBe(4_000_000);
    expect(starts.at(-1)!.data).toEqual([0x90, 0, 127]);
    expect(ends.map((e) => e.tick / BAR)).toEqual([7]);
  });

  it("goes into the engine's plan: in the events, at the start of a playback and where the loop starts again", () => {
    const { song, voz } = makeSong();
    const routing = { stripOf: (t: { id: string; channel: number }) => (t.id === voz ? 7 : t.channel), where: (strip: number) => (strip === 7 ? ("plugin" as const) : null), metronomeStrip: 15, automation: null };
    const plan = playbackPlan(song, routing, { loop: { start: 3 * BAR, end: 5 * BAR }, metronome: false, from: 0, horizon: 12 * BAR });
    const onsOffs = plan.events.filter((e) => e.slot === 7 && e.data[0]! >> 4 !== 0xb).map((e) => [e.t, e.data[0]]);
    // The take starts at 4 s and the loop's end (10 s) cuts it.
    expect(onsOffs.slice(0, 2)).toEqual([
      [4, 0x90],
      [10, 0x80],
    ]);
    expect(plan.wrap.filter((e) => e.slot === 7).at(-1)!.data).toEqual([0x90, 0, 127]);
    const start = playbackStart(song, routing, 3 * BAR, 0).filter((e) => e.slot === 7);
    expect(start.at(-1)).toEqual({ t: 6, slot: 7, data: [0x90, 0, 127] });
  });

  it("a clip with a volume or fades says them before its start, and where in the clip it starts (A2)", () => {
    const { doc, song, voz } = makeSong();
    const plain = clipEvents(song, strips(voz), 0, Infinity);
    const [take] = Object.values(doc.song.parts!);
    doc.transact({ actor: USER, label: "x" }, (tx) => setClipShape(tx, [take!.id], { gain: -4.5, fadeIn: 3, fadeOut: 2 }));
    // Five values in CC 102 to 106, each named by CC 109: volume, fades, how long the clip is and where it starts.
    const shapeOf = (events: Array<{ data: number[] }>) => {
      const out: number[] = [];
      let value = 0;
      for (const { data } of events) {
        if (data[1]! >= 102 && data[1]! <= 106) value = value * 128 + data[2]!;
        if (data[1] === 106) out.push(value), (value = 0);
      }
      return out;
    };
    const named = (events: Array<{ data: number[] }>) => events.filter((e) => e.data[0] === 0xb0 && e.data[1] === 109).map((e) => e.data[2]);
    const all = clipEvents(doc.song, strips(voz), 0, Infinity);
    const first = all.slice(0, 38);
    expect(named(first)).toEqual([0, 1, 2, 3, 4]);
    expect(shapeOf(first)).toEqual([9550, 3_000_000, 2_000_000, 10_000_000, 0, 0]);
    // The other clip, without any, sends what it always did.
    expect(all.slice(39)).toEqual(plain.slice(9));
    // Inside the way in: 1 s after bar 3, the clip and its file are both 1 s in.
    const { starts } = clipsSoundingAt(doc.song, strips(voz), 2.5 * BAR);
    expect(shapeOf(starts).slice(-2)).toEqual([1_000_000, 1_000_000]);
  });
});
