import { describe, expect, it } from "vitest";
import { InsertChains, type ChainLink } from "./insert-chains.js";
import { LoadedPlugins } from "./loaded-plugins.js";

/** An engine that, as the real one, makes a plugin anew in any chain that did not have it. */
function setup() {
  const chains = new Map<number, Map<string, string>>();
  const song = new Map<string, string>();
  const find = (id: string) => [...chains.values()].find((c) => c.has(id));
  let generation = 1;
  const request = async (m: { type: string; [k: string]: unknown }): Promise<Record<string, unknown>> => {
    await Promise.resolve();
    if (m.type === "inserts") {
      const key = m.bus !== undefined ? -2 - Number(m.bus) : Number(m.strip);
      const was = chains.get(key);
      const links = m.chain as ChainLink[];
      chains.set(key, new Map(links.filter((x) => x.plugin !== "broken").map((x) => [x.id, was?.get(x.id) ?? "factory"])));
      return { errors: links.filter((x) => x.plugin === "broken").map((x) => ({ id: x.id, error: "no" })), latency: 3, compensation: 4 };
    }
    const chain = find(String(m.id));
    if (m.type === "getInsertState") return { data: chain?.get(String(m.id)) ?? "" };
    if (m.type === "setInsertState") return { ok: !!chain && !!chain.set(String(m.id), String(m.data)) };
    throw new Error(m.type);
  };
  const loaded = new LoadedPlugins();
  const all = new InsertChains({ request, generation: () => generation, state: (id) => song.get(id) ?? null, keep: (id, _p, data) => void song.set(id, data), log: () => {}, loaded });
  return { all, chains, song, find, loaded, restart: () => (chains.clear(), generation++) };
}
const fx = (id: string, plugin = "saturn"): ChainLink => ({ id, kind: "plugin", plugin });

describe("what a plugin effect has inside, wherever it goes", () => {
  it("gives a new one what the song had, once", async () => {
    const e = setup();
    e.song.set("x1", "warm");
    expect(await e.all.apply(0, [fx("x1")])).toEqual({ errors: [], latency: 3, compensation: 4 });
    expect(e.find("x1")!.get("x1")).toBe("warm");
    e.find("x1")!.set("x1", "hot");
    await e.all.apply(0, [fx("x1"), fx("x2")]);
    expect(e.find("x1")!.get("x1")).toBe("hot");
    expect(e.loaded.insertHas("x1", "saturn", 1)).toBe(true);
  });

  for (const [name, order] of [["the channel it leaves first", [0, 1]], ["the one it goes to first", [1, 0]]] as const)
    it(`dragged to another channel, it keeps its settings (${name})`, async () => {
      const e = setup();
      await e.all.apply(0, [fx("x1")]);
      e.find("x1")!.set("x1", "hot");
      // The window sends both at once.
      await Promise.all(order.map((c) => e.all.apply(c, c === 0 ? [] : [fx("x1")])));
      expect(e.chains.get(1)!.get("x1")).toBe("hot");
      expect(e.chains.get(0)!.size).toBe(0);
      expect(e.loaded.insertHas("x1", "saturn", 1)).toBe(true);
    });

  it("deleted and brought back by undo, it has what it had", async () => {
    const e = setup();
    await e.all.apply(-3, [fx("x1")]);
    e.find("x1")!.set("x1", "hot");
    await e.all.apply(-3, []);
    expect(e.loaded.insertHas("x1", "saturn", 1)).toBe(false);
    await e.all.apply(-3, [fx("x1")]);
    expect(e.chains.get(-3)!.get("x1")).toBe("hot");
  });

  it("another song with the same ids gets its own, and nothing of the last one goes into it", async () => {
    const e = setup();
    await e.all.apply(0, [fx("x1")]);
    e.find("x1")!.set("x1", "of the first song");
    e.song.set("x1", "of the second song");
    e.all.songChanged();
    await e.all.apply(0, []);
    await e.all.apply(0, [fx("x1")]);
    expect(e.song.get("x1")).toBe("of the second song");
    expect(e.chains.get(0)!.get("x1")).toBe("of the second song");
  });

  it("a restarted engine gets them again; one that does not load is not asked", async () => {
    const e = setup();
    e.song.set("x1", "warm");
    await e.all.apply(0, [fx("x1")]);
    e.restart();
    await e.all.apply(0, [fx("x1"), fx("x2", "broken")]);
    expect(e.find("x1")!.get("x1")).toBe("warm");
    expect(e.loaded.insertHas("x1", "saturn", 2)).toBe(true);
    expect(e.loaded.insertHas("x2", "broken", 2)).toBe(false);
  });
});
