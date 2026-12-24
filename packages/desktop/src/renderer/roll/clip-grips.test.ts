import { describe, expect, it } from "vitest";
import { PPQ, SongDocument, USER, addClips, addTrack, emptySong, setClipShape } from "@fourhands/core";
import { draggedFade, draggedGain, drawnShape, gainY, gripAt, gripSpots } from "./clip-grips.js";

const BAR = 4 * PPQ;
/** 120 BPM: a 10 s take from bar 3 to bar 8. */
function clip(shape: { gain?: number; fadeIn?: number; fadeOut?: number } = {}) {
  const s = emptySong("x");
  s.tempo = 500000;
  const doc = new SongDocument(s, { now: () => 1 });
  const id = doc.transact({ actor: USER, label: "x" }, (tx) => {
    const [p] = addClips(tx, addTrack(tx, { name: "Voz", kind: "audio" }), 2 * BAR, [{ file: "a.wav", name: "a.wav", length: 10 }]);
    setClipShape(tx, [p!], shape);
    return p!;
  });
  return { song: doc.song, part: doc.song.parts![id]! };
}
const box = { x: 100, y: 20, w: 300, h: 31 };

describe("a clip's handles (A2, docs/design.md)", () => {
  it("sit in the corners without fades, at the end of each fade with them, and the volume's in the middle", () => {
    const { song, part } = clip({ fadeIn: 2, fadeOut: 4 });
    const drawn = drawnShape(song, part, 60 / BAR);
    expect([drawn.fadeIn, drawn.fadeOut].map(Math.round)).toEqual([60, 120]);
    const spots = gripSpots(box, drawn);
    expect([spots.fadeIn!.x, spots.fadeOut!.x, spots.gain!.x].map(Math.round)).toEqual([160, 280, 250]);
    const plain = gripSpots(box, { fadeIn: 0, fadeOut: 0, gain: 0 });
    // Clear of the 5 px that trim.
    expect([plain.fadeIn!.x - box.x, box.x + box.w - plain.fadeOut!.x]).toEqual([9, 9]);
  });

  it("are not there in the compact arrangement, nor in a clip too narrow; the volume's goes first", () => {
    const none = { fadeIn: 0, fadeOut: 0, gain: 0 };
    expect(gripSpots({ ...box, h: 8 }, none)).toEqual({});
    expect(gripSpots({ ...box, w: 25 }, none)).toEqual({});
    expect(Object.keys(gripSpots({ ...box, w: 45 }, none))).toEqual(["fadeIn", "fadeOut"]);
  });

  it("the one under the mouse is found, and nothing between them", () => {
    const spots = gripSpots(box, { fadeIn: 0, fadeOut: 0, gain: 0 });
    expect(gripAt(spots, 111, 23)).toBe("fadeIn");
    expect(gripAt(spots, 389, 23)).toBe("fadeOut");
    expect(gripAt(spots, 250, 35)).toBe("gain");
    expect(gripAt(spots, 200, 35)).toBeNull();
    expect(gripAt(spots, 101, 45)).toBeNull();
  });

  it("dragging the volume up makes it louder, a fifth of a dB each pixel, finer with Shift, up to its ends", () => {
    expect(draggedGain(0, 20, false)).toBe(4);
    expect(draggedGain(0, 20, true)).toBe(1);
    expect(draggedGain(-3, -500, false)).toBe(-24);
    expect(draggedGain(0, 500, false)).toBe(12);
    expect(Object.is(draggedGain(1, -5, false), 0)).toBe(true);
    expect(gainY(box, 12)).toBeLessThan(gainY(box, 0));
    expect(gainY(box, -24)).toBeLessThan(box.y + box.h);
  });

  it("a fade lasts from the clip's edge to the mouse, and stops at the other one", () => {
    const { song, part } = clip({ fadeOut: 4 });
    expect(draggedFade(song, part, "fadeIn", 3 * BAR)).toBe(2);
    expect(draggedFade(song, part, "fadeIn", 7 * BAR)).toBe(6);
    expect(draggedFade(song, part, "fadeOut", 6 * BAR)).toBe(2);
    expect(draggedFade(song, part, "fadeIn", 0)).toBe(0);
  });
});
