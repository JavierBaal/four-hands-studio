import { describe, expect, it } from "vitest";
import { InsertChains, type ChainLink } from "./insert-chains.js";
import { LoadedPlugins } from "./loaded-plugins.js";

/** An engine that, as the real one, makes a plugin anew in any chain that did not have it. */
function setup() {
  const chains = new Map<number, Map<string, string>>();
  const song = new Map<string, string>();
  const params: Record<string, Record<string, number>> = {};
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
    if (m.type === "setParam") {
      const at = chain?.get(String(m.id));
      if (at !== undefined) chain!.set(String(m.id), `${at} ${m.index}=${m.value}`);
      return { ok: at !== undefined };
    }
    throw new Error(m.type);
  };
  const loaded = new LoadedPlugins();
  const all = new InsertChains({ request, generation: () => generation, state: (id) => song.get(id) ?? null, params: (id) => params[id] ?? {}, keep: (id, _p, data) => void song.set(id, data), log: () => {}, loaded });
  return { all, chains, song, params, find, loaded, restart: () => (chains.clear(), generation++) };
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

  it("one with no state gets what the AI set in it, once it is loaded; one with state keeps its own", async () => {
    const e = setup();
    e.params.x1 = { 3: 0.5 };
    e.params.x2 = { 3: 0.5 };
    e.song.set("x2", "moved by hand");
    await e.all.apply(-2, [fx("x1"), fx("x2")]);
    expect(e.find("x1")!.get("x1")).toBe("factory 3=0.5");
    expect(e.find("x2")!.get("x2")).toBe("moved by hand");
  });

  it("a parameter waits for the chains asked for before it", async () => {
    const e = setup();
    const loading = e.all.apply(-2, [fx("x1")]);
    await e.all.setParam("x1", 3, 0.5);
    await loading;
    expect(e.find("x1")!.get("x1")).toBe("factory 3=0.5");
  });

  it("another song while the last one was still loading: what waited is dropped, and nothing of it reaches the new one", async () => {
    const e = setup();
    e.song.set("x1", "of the first song");
    const old = [e.all.apply(0, [fx("x1")]), e.all.apply(1, [fx("x2")]), e.all.setParam("x2", 3, 0.5)];
    await Promise.resolve();
    await Promise.resolve();
    e.all.songChanged();
    e.song.set("x1", "of the second song");
    // The window empties the last song's chains and sends the new one's.
    await Promise.all([...old, e.all.apply(0, []), e.all.apply(1, [])]);
    expect(e.chains.get(1)!.size).toBe(0);
    expect(e.song.get("x1")).toBe("of the second song");
    await e.all.apply(0, [fx("x1")]);
    expect(e.chains.get(0)!.get("x1")).toBe("of the second song");
    expect(e.song.has("x2")).toBe(false);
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
