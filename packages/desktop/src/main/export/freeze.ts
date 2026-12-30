/**
 * Freezing tracks (docs/audio-engine.md, 21): the export's offline render, with a file for each track
 * and no mix. Each file holds the track's sound before its fader, in floating point (a plugin may
 * pass 0 dBFS there), from the start of the song to the end of its tail.
 */
import fs from "node:fs";
import path from "node:path";
import { chunks } from "../../audio/export-plan.js";
import { FREEZE_TAIL_SECONDS, type FreezeRequest } from "../../shared/freeze.js";
import type { ExportEngine, Reply } from "./job.js";

export interface RenderedTrack {
  id: string;
  /** null: it never sounded, and there is no file. */
  path: string | null;
}

export type FreezeRender = { ok: true; tracks: RenderedTrack[]; seconds: number } | { ok: false; error: string; cancelled?: boolean };

export interface FreezeOptions {
  /** Where the files go for now: a folder of its own that whoever asked for them deletes. */
  dir: string;
  /** The rate the engine plays at, so the plugins sound as they were heard. */
  rate: number;
  progress?: (fraction: number) => void;
}

export async function freezeRender(engine: ExportEngine, request: FreezeRequest, options: FreezeOptions): Promise<FreezeRender> {
  const { plan } = request;
  if (!request.tracks.length || !(plan.seconds > 0)) return { ok: false, error: "Nothing to freeze" };
  const failed = (e: unknown): FreezeRender => ({ ok: false, error: e instanceof Error ? e.message : String(e) });
  fs.mkdirSync(options.dir, { recursive: true });
  const stems = request.tracks.map((t) => ({ path: path.join(options.dir, `${t.id}.wav`), kind: request.effects ? "strip" : "source", index: t.strip }));
  let ready: Reply;
  try {
    ready = await engine.request({ type: "exportBegin", rate: options.rate });
  } catch (e) {
    return failed(e);
  }
  if (ready.type !== "exportReady") return failed(`Unexpected reply to exportBegin: ${ready.type}`);
  for (const events of chunks(plan.midi)) engine.send({ type: "midi", events });
  for (const points of chunks(plan.transport)) engine.send({ type: "transport", points });
  for (const lanes of chunks(plan.automation ?? [])) engine.send({ type: "automation", lanes });
  let stop = () => {};
  const done = new Promise<Reply>((resolve) => {
    stop = engine.listen((event) => {
      if (event.event === "exportProgress") options.progress?.(Math.min(0.99, Number(event.seconds ?? 0) / plan.seconds));
      else if (event.event === "exportDone") resolve(event);
      else if (event.event === "engineLost") resolve({ type: "event", error: "The engine stopped while freezing" });
    });
  });
  try {
    const started = await engine.request({ type: "export", path: "", seconds: plan.seconds, tail: FREEZE_TAIL_SECONDS, bits: 32, stems });
    if (started.type !== "exportStarted") throw new Error(`Unexpected reply to export: ${started.type}`);
    const end = await done;
    if (end.cancelled) return { ok: false, cancelled: true, error: "Cancelled" };
    if (end.error) return failed(String(end.error));
    const got = Array.isArray(end.stems) ? (end.stems as Array<{ silent?: unknown }>) : [];
    return { ok: true, seconds: Number(end.seconds ?? 0), tracks: request.tracks.map((t, i) => ({ id: t.id, path: got[i] && !got[i]!.silent ? stems[i]!.path : null })) };
  } catch (e) {
    return failed(e);
  } finally {
    stop();
  }
}
