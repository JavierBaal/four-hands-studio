/**
 * Giving a sampler its sound (SA2; docs/audio-engine.md, 23). The engine answers at once and reads
 * the file apart; its event says when it plays. Of two sounds asked for in a row the engine only
 * tells of the last, so the one before is answered here.
 */
import type { EngineHost, Reply } from "./host.js";

export type SamplerLoad = { ok: true } | { ok: false; error: string };
const WAIT_MS = 30_000;

export class SamplerLoads {
  private readonly waiting = new Map<number, (r: SamplerLoad) => void>();

  /** `file`: a whole path, or null when only the controls change. */
  async set(host: Pick<EngineHost, "request" | "listen">, slot: number, file: string | null, controls: Record<string, number>): Promise<SamplerLoad> {
    if (file === null) {
      await host.request({ type: "sampler", slot, controls });
      return { ok: true };
    }
    this.waiting.get(slot)?.({ ok: false, error: "Another sound was chosen" });
    let stop = () => {};
    let timer: ReturnType<typeof setTimeout> | undefined;
    const done = new Promise<SamplerLoad>((resolve) => {
      const end = (r: SamplerLoad) => {
        if (this.waiting.get(slot) === end) this.waiting.delete(slot);
        resolve(r);
      };
      this.waiting.set(slot, end);
      stop = host.listen((e: Reply) => {
        if (e.event === "samplerReady" && Number(e.slot) === slot && String(e.file) === file) end(e.ok ? { ok: true } : { ok: false, error: String(e.error || "The engine could not read the sound") });
        else if (e.event === "engineLost") end({ ok: false, error: "The engine stopped" });
      });
      timer = setTimeout(() => end({ ok: false, error: "The engine did not answer" }), WAIT_MS);
      host.request({ type: "sampler", slot, file, controls }).catch((e: Error) => end({ ok: false, error: e.message }));
    });
    try {
      return await done;
    } finally {
      stop();
      clearTimeout(timer);
    }
  }
}
