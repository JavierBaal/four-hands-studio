/**
 * The plugin effects the engine holds, and what they have inside (F2.2 part C; 28/12/2026).
 *
 * The engine makes a plugin effect anew whenever its chain gets one it did not have there: put
 * back by undo, dragged to another channel, or in a track cloned from another. Until 28/12/2026 the
 * app gave it what the song had only the first time it saw its id, so an effect that was moved or
 * brought back opened as it comes from the factory, and was saved so. Now it says where each one is:
 * one that leaves its chain is asked for what it holds first, and one that arrives gets it back.
 * One chain at a time: moving an effect is two chains, in either order.
 *
 * What the AI set in a plugin (`pluginParams`) goes in here too, and in the same queue: sent on its
 * own when a song opens, it reached the engine before the plugin was there and was lost.
 */
import type { LoadedPlugins } from "./loaded-plugins.js";

export interface ChainLink {
  id: string;
  kind: string;
  plugin?: string;
}

export interface InsertChainsHost {
  request: (message: { type: string; [k: string]: unknown }) => Promise<Record<string, unknown>>;
  generation: () => number;
  /** What the song keeps for an effect of that plugin. */
  state: (id: string, plugin: string) => string | null;
  /** What the AI set in it, by parameter: for one that comes with no state (its state already has them). */
  params: (id: string, plugin: string) => Record<string, number>;
  /** What an effect holds now, before it goes: the song keeps it. */
  keep: (id: string, plugin: string, data: string) => void;
  log: (entry: Record<string, unknown>) => void;
  loaded: LoadedPlugins;
}

export interface ChainReply {
  errors: Array<{ id: string; error: string }>;
  latency: number;
  compensation: number;
}

export class InsertChains {
  /** By effect: its plugin and the chain it is in (a strip, -1 the Master, -2 - n bus n). */
  private where = new Map<string, { plugin: string; chain: number }>();
  /** What each chain was last given. */
  private sent = new Map<number, ChainLink[]>();
  private seen = -1;
  private last: Promise<unknown> = Promise.resolve();

  constructor(private readonly host: InsertChainsHost) {}

  /** Another song is open: the same ids are other effects, and nothing of the last one is kept in it. */
  songChanged(): void {
    this.where.clear();
    this.sent.clear();
    this.host.loaded.insertsGone();
  }

  apply(chain: number, links: ChainLink[]): Promise<ChainReply> {
    const next = this.last.then(() => this.run(chain, links));
    this.last = next.catch(() => {});
    return next;
  }

  /** One parameter of a plugin effect, once the chains asked for before it are in the engine. */
  setParam(id: string, index: number, value: number): Promise<void> {
    const next = this.last.then(async () => void (await this.host.request({ type: "setParam", id, index, value })));
    this.last = next.catch(() => {});
    return next;
  }

  private send(chain: number, links: ChainLink[]): Promise<Record<string, unknown>> {
    this.sent.set(chain, links);
    // Parte D: -2 - n is bus n's chain (shared/mix.ts, busChainKey).
    return this.host.request(chain <= -2 ? { type: "inserts", bus: -2 - chain, chain: links } : { type: "inserts", strip: chain, chain: links });
  }

  private async run(chain: number, links: ChainLink[]): Promise<ChainReply> {
    const { host } = this;
    if (host.generation() !== this.seen) {
      this.where.clear();
      this.sent.clear();
      this.seen = host.generation();
    }
    const generation = this.seen;
    const started = Date.now();
    const here = new Set(links.map((x) => x.id));
    // Those leaving this chain, and those arriving from another one: what they hold now, first.
    const going = [...this.where].filter(([id, w]) => (here.has(id) ? w.chain !== chain : w.chain === chain));
    for (const [id, w] of going) {
      if (host.loaded.insertHas(id, w.plugin, generation)) {
        try {
          const data = String((await host.request({ type: "getInsertState", id })).data ?? "");
          if (data && this.where.get(id) === w) host.keep(id, w.plugin, data);
        } catch {
          // Not answered: what the song had stays.
        }
      }
      if (this.where.get(id) === w) this.where.delete(id);
      host.loaded.insertGone(id);
    }
    // One that comes from another chain leaves it before it arrives here: the engine finds an effect
    // by its id, and with two of them it would give the settings to the one that is going.
    for (const from of new Set(going.map(([, w]) => w.chain).filter((c) => c !== chain))) await this.send(from, (this.sent.get(from) ?? []).filter((x) => !here.has(x.id)));
    const reply = await this.send(chain, links);
    const errors = Array.isArray(reply.errors) ? (reply.errors as ChainReply["errors"]) : [];
    for (const x of links) {
      if (x.kind !== "plugin" || !x.plugin || errors.some((e) => e.id === x.id)) continue;
      if (this.where.get(x.id)?.plugin === x.plugin) continue;
      this.where.set(x.id, { plugin: x.plugin, chain });
      host.loaded.insertGone(x.id);
      host.log({ type: "engine_insert_loaded", id: x.id, plugin: x.plugin, ms: Date.now() - started });
      const state = host.state(x.id, x.plugin);
      if (state) {
        const set = await host.request({ type: "setInsertState", id: x.id, data: state });
        host.log({ type: "engine_insert_state_restored", id: x.id, ok: !!set.ok });
        if (!set.ok) await this.setParams(x.id, x.plugin);
        else host.loaded.insertReady(x.id, x.plugin, generation);
      } else {
        await this.setParams(x.id, x.plugin);
        host.loaded.insertReady(x.id, x.plugin, generation);
      }
    }
    for (const e of errors) host.log({ type: "engine_insert_failed", ...e });
    return { errors, latency: Number(reply.latency ?? 0), compensation: Number(reply.compensation ?? 0) };
  }

  private async setParams(id: string, plugin: string): Promise<void> {
    const params = Object.entries(this.host.params(id, plugin));
    if (!params.length) return;
    let ok = 0;
    for (const [index, value] of params) if ((await this.host.request({ type: "setParam", id, index: Number(index), value })).ok) ok++;
    this.host.log({ type: "engine_insert_params_restored", id, asked: params.length, ok });
  }
}
