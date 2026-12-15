import { describe, expect, it } from "vitest";
import { LoadedPlugins } from "./loaded-plugins.js";

// 13/12/2026: an engine restarted with the app open answered with empty states, and the app saved
// them over a whole song's Kontakt instruments. A state is only read back from what this engine loaded.
describe("which plugin states are read back from the engine", () => {
  it("only a plugin this engine loaded with the song's state", () => {
    const loaded = new LoadedPlugins();
    expect(loaded.slotHas(1, "kontakt", 1)).toBe(false);
    loaded.slotReady(1, "kontakt", 1);
    expect(loaded.slotHas(1, "kontakt", 1)).toBe(true);
    // Another plugin in that slot is not the one the song saved.
    expect(loaded.slotHas(1, "ezdrummer", 1)).toBe(false);
  });

  it("an engine that restarted holds nothing until it loads the plugin again", () => {
    const loaded = new LoadedPlugins();
    loaded.slotReady(1, "kontakt", 1);
    loaded.insertReady("x4", "saturn", 1);
    expect(loaded.slotHas(1, "kontakt", 2)).toBe(false);
    expect(loaded.insertHas("x4", "saturn", 2)).toBe(false);
    loaded.slotReady(1, "kontakt", 2);
    expect(loaded.slotHas(1, "kontakt", 2)).toBe(true);
  });

  it("a slot that starts loading again is not read until it holds the song's state", () => {
    const loaded = new LoadedPlugins();
    loaded.slotReady(3, "kontakt", 1);
    loaded.slotGone(3);
    expect(loaded.slotHas(3, "kontakt", 1)).toBe(false);
    loaded.insertReady("x16", "timeless", 1);
    loaded.insertGone("x16");
    expect(loaded.insertHas("x16", "timeless", 1)).toBe(false);
  });
});
