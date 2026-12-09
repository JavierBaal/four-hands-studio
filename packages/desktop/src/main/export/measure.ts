/**
 * Measuring without playing (F2.4, second part; docs/audio-engine.md, 10.2; ESTUDIO_MEZCLA_MASTER.md,
 * 4): the export's offline render with no file, through the AI's ear only. What sounds before
 * `measureFrom` prepares reverbs, delays and compressors and is not measured.
 */
import { chunks } from "../../audio/export-plan.js";
import type { ExportPlan } from "../../shared/export.js";
import type { ExportEngine, Reply } from "./job.js";

export type MeasureResult = { ok: true; analysis: unknown; seconds: number } | { ok: false; error: string };

export async function measureRender(engine: ExportEngine, plan: ExportPlan, measureFrom: number, tail: number): Promise<MeasureResult> {
  let ready: Reply;
  try {
    ready = await engine.request({ type: "exportBegin", rate: 48000 });
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
  if (ready.type !== "exportReady") return { ok: false, error: `Unexpected reply to exportBegin: ${ready.type}` };
  for (const events of chunks(plan.midi)) engine.send({ type: "midi", events });
  for (const points of chunks(plan.transport)) engine.send({ type: "transport", points });
  // F2.4: the mix automation, every point of the range (docs/audio-engine.md, 10.4).
  for (const lanes of chunks(plan.automation ?? [])) engine.send({ type: "automation", lanes });
  let stop = () => {};
  const done = new Promise<Reply>((resolve) => {
    stop = engine.listen((event) => {
      if (event.event === "measureDone") resolve(event);
      else if (event.event === "engineLost") resolve({ type: "event", error: "The engine stopped while measuring" });
    });
  });
  try {
    const started = await engine.request({ type: "export", measure: true, from: measureFrom, seconds: plan.seconds, tail });
    if (started.type !== "exportStarted") throw new Error(`Unexpected reply to export: ${started.type}`);
    const end = await done;
    if (end.error) return { ok: false, error: String(end.error) };
    if (end.cancelled) return { ok: false, error: "The measurement was cancelled" };
    return { ok: true, analysis: end.analysis, seconds: Number(end.seconds ?? 0) };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  } finally {
    stop();
  }
}
