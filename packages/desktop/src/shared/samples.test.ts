import { describe, expect, it } from "vitest";
import { LISTENING, NO_FILTER, NO_TUNING, type Sample, type SongPlace, arrivesAs, describeSample, exactTempo, filterSamples, fitCost, loopBeats, nearestTimes, previewOf, tagChoices, worthListening } from "./samples.js";

const SONG: SongPlace = { bpm: 72, key: { fifths: 0, mode: "minor" }, barBeats: 4 };
const made = (name: string, dir = "", facts = {}) => describeSample(`/s/${dir}/${name}.wav`, "/s", dir, name, facts);

describe("what a sample is", () => {
  it("reads its tempo, key and kind from the name and the folders", () => {
    expect(made("PV_145_drum_loop_dark_Fmin", "", { seconds: 6.62 })).toMatchObject({ loop: true, bpm: 145, bpmFrom: "name", keyFrom: "name", key: { mode: "minor" } });
    expect(made("Kick 07", "Drums/One Shots", { seconds: 0.4 })).toMatchObject({ loop: false });
    expect(made("Texture 3", "Loops", { seconds: 8, tempo: { bpm: 120.004, loop: true } })).toMatchObject({ loop: true, bpm: 120, bpmFrom: "heard" });
    expect(made("Hit", "One Shots", { seconds: 2, tempo: { bpm: 90, loop: true } }).bpm).toBeUndefined();
  });

  it("goes by the nearest folder, and by what a pack's kit says of its tempo", () => {
    expect(made("PLX_125_kick_crimson", "loops/drums/kits", { seconds: 7.68 }).loop).toBe(true);
    expect(made("Room_Hat_01", "House/Loops and shots/Drum_Shots/Hats", { seconds: 0.3 }).loop).toBe(false);
    expect(made("Kick March 120bpm", "", { seconds: 8 }).loop).toBe(true);
    expect(made("Deep Kick 07", "", { seconds: 0.5 }).loop).toBe(false);
  });

  it("reads the names of the packs: the tempo of a loop with a tail, by its folder, and a note on its own", () => {
    expect(made("SS_FW_128_synth_loop_name_F#m", "", { seconds: 9.1 })).toMatchObject({ bpm: 128, keyFrom: "name" });
    expect(made("ahe_syn120_tube_loop", "", { seconds: 9.1 }).bpm).toBe(120);
    expect(made("079_AT_Drum_loop_Full_128", "", { seconds: 7.9 }).bpm).toBe(128);
    expect(made("Lead_Dry", "Pack/Kit_15_128bpm_Gm/Loops", { seconds: 9.1 }).bpm).toBe(128);
    expect(made("Kick 101", "One Shots", { seconds: 0.4 }).bpm).toBeUndefined();
    const note = made("Bpm127_Loop_Staged_Bass_E_PL_01", "", { seconds: 9 });
    expect(note).toMatchObject({ keyFrom: "heard" }); // the note is written; major or minor, not
    expect(worthListening(note)).toBe(true);
  });

  it("puts what its library says before its name, and the file's own tempo after it", () => {
    const known = { loop: true, bpm: 140, tonic: 9, mode: "minor" as const, tags: ["dark"] };
    expect(describeSample("x", "/s", "One Shots", "Box_loop_105_C", { seconds: 8 }, known)).toMatchObject({ loop: true, bpm: 140, key: { fifths: 0, mode: "minor" }, tags: ["dark"] });
    expect(made("Pad", "", { seconds: 8, acid: { loop: true, bpm: 120 }, tempo: { bpm: 90, loop: true } })).toMatchObject({ bpm: 120, bpmFrom: "name" });
    expect(made("Pad loop 100bpm", "", { seconds: 8, acid: { bpm: 120 } }).bpm).toBe(100);
  });

  it("listens only to what the name does not say, and never to a whole recording", () => {
    expect(worthListening(made("Loop_120_Am", "", { seconds: 8 }))).toBe(false);
    expect(worthListening(made("Loop_120", "", { seconds: 8 }))).toBe(true);
    expect(worthListening(made("Concert", "", { seconds: 3600 }))).toBe(false);
  });
});

describe("how well it goes with the song", () => {
  it("counts its tempo at half or double when that stretches less", () => {
    expect(nearestTimes(145, 72)).toBe(0.5);
    expect(nearestTimes(60, 72)).toBe(1);
    expect(nearestTimes(36, 72)).toBe(2);
  });

  it("puts first what is stretched and transposed least", () => {
    const near = made("a_loop_145_Cmin", "", { seconds: 6.6 });
    const far = made("b_loop_100_Cmin", "", { seconds: 9.6 });
    const moved = made("c_loop_144_F#min", "", { seconds: 6.6 });
    expect(fitCost(near, { ...SONG, key: near.key! })).toBeLessThan(fitCost(far, { ...SONG, key: near.key! }));
    expect(filterSamples([far, moved, near], NO_FILTER, new Set(), { ...SONG, key: near.key! })[0]).toBe(near);
  });

  it("filters by words, kind, key, tempo and star", () => {
    const list = [made("Dark Pad 72 Am loop", "Ambient", { seconds: 40 / 3 }), made("Bright Kick", "One Shots"), made("Guitarra 110 Em loop", "", { seconds: 960 / 110 })];
    const of = (f: object) => filterSamples(list, { ...NO_FILTER, sort: "name", ...f }, new Set([list[1]!.id]), SONG).map((s) => s.name);
    expect(of({ query: "ambient DARK" })).toEqual(["Dark Pad 72 Am loop"]);
    expect(of({ kind: "hits" })).toEqual(["Bright Kick"]);
    expect(of({ kind: "stars" })).toEqual(["Bright Kick"]);
    expect(of({ key: "song" })).toEqual(["Dark Pad 72 Am loop"]);
    expect(of({ key: 4 })).toEqual(["Guitarra 110 Em loop"]);
    expect(of({ tempo: "song" })).toEqual(["Dark Pad 72 Am loop"]);
    expect(of({ tempo: [110, 130] })).toEqual(["Guitarra 110 Em loop"]);
  });
});

it("takes the exact tempo of a loop whose name rounds it, and leaves the others", () => {
  expect(exactTempo(127, (16 * 60) / 127.9)).toBeCloseTo(127.9);
  expect(exactTempo(120, 8)).toBe(120);
  expect(exactTempo(120, 8.4)).toBe(120);
});

describe("tags", () => {
  const with_ = (name: string, ...tags: string[]) => describeSample(name, "/s", "", name, { seconds: 8 }, { loop: true, tags });
  const list = [with_("a", "cinematic", "strings", "cello"), with_("b", "cinematic", "strings"), with_("c", "cinematic", "fx"), with_("d", "house")];

  it("keeps the samples that carry them all, and says what is left to choose", () => {
    const f = { ...NO_FILTER, sort: "name" as const, tags: ["cinematic", "strings"] };
    expect(filterSamples(list, f, new Set(), SONG).map((s) => s.name)).toEqual(["a", "b"]);
    expect(tagChoices(list, f, new Set(), SONG)).toEqual([{ tag: "cinematic", count: 3, on: true }, { tag: "strings", count: 2, on: true }, { tag: "cello", count: 1, on: false }]);
    expect(tagChoices(list, NO_FILTER, new Set(), SONG)[0]).toEqual({ tag: "cinematic", count: 3, on: false });
  });
});

describe("heard as it will be in the song", () => {
  const loop: Sample = { ...made("Loop_144_Em_loop", "", { seconds: (16 * 60) / 144 }) };

  it("gives the clip the same tempo and semitones the user heard", () => {
    const heard = previewOf(loop, LISTENING, { times: null, semitones: 2 }, SONG);
    expect(heard).toMatchObject({ bpm: 72, beats: 8, songBpm: 72 });
    const clip = arrivesAs(loop, LISTENING, { times: null, semitones: 2 }, SONG);
    expect(clip).toMatchObject({ bpm: 72, follow: true, toKey: true, semitones: 2 });
    expect(heard.semitones).toBe(5 + 2);
  });

  it("leaves it alone when the user says so", () => {
    const how = { ...LISTENING, toTempo: false, toKey: false };
    expect(previewOf(loop, how, NO_TUNING, SONG)).toMatchObject({ bpm: 0, beats: 0, semitones: 0 });
    const clip = arrivesAs(loop, how, NO_TUNING, SONG);
    expect(clip.follow).toBeUndefined();
    expect(clip.toKey).toBeUndefined();
    expect(clip.bpm).toBe(72);
  });

  it("repeats a hit at the bar, and a loop with a tail in whole bars", () => {
    expect(previewOf(made("Kick", "One Shots", { seconds: 0.5 }), LISTENING, NO_TUNING, SONG)).toMatchObject({ bpm: 0, beats: 4, grid: 1 });
    expect(loopBeats(8.4, 120, 4)).toBe(16);
    expect(loopBeats(9, 120, 4)).toBe(16); // four bars and a long tail, not five
    expect(loopBeats(7.7, 120, 4)).toBe(16); // its last silence cut
    expect(loopBeats(1.3, 120, 4)).toBe(4);
    expect(loopBeats(8, 120, 4)).toBe(16);
    expect(loopBeats(3, 120, 4)).toBe(8); // six beats keep the bar
    expect(loopBeats(1, 120, 4)).toBe(2);
  });
});
