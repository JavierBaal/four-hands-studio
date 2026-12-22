/**
 * The three networks of the instrument model in ONNX Runtime (A5b, ESTUDIO_PISTAS_AUDIO.md,
 * 13.8). The first is nearly all of the work and goes on the graphics card when there is one that
 * can; the other two always on the processor: the repairer takes milliseconds, and the card's
 * runtime cannot do the grouper's Fourier transform.
 */
import type { InferenceSession, Tensor as OrtTensor } from "onnxruntime-node";
import type { Ort } from "../ort.js";
import type { InstrumentModels } from "./instrument-notes.js";
import { EVIDENCE } from "./evidence.js";
import { SCALARS } from "./grouper.js";
import { DEPTH } from "./taps.js";
import type { Layer } from "./tracks.js";
import { MAPS, WINDOW, type MapName } from "./transcriber.js";


/** The model's files, as read. */
export interface InstrumentFiles {
  transcriber: Uint8Array;
  repairer: Uint8Array;
  grouper: Uint8Array;
  /** The naming layers one after another: weights row by row, then bias. */
  naming: Float32Array;
}

/** [rows, columns] of the naming layers. */
const NAMING = [
  [176, 182],
  [176, 176],
  [73, 176],
] as const;

export function namingLayers(data: Float32Array): Layer[] {
  let at = 0;
  const take = (n: number) => data.subarray(at, (at += n));
  const layers = NAMING.map(([rows, columns]) => ({ rows, columns, weights: take(rows * columns), bias: take(rows) }));
  if (at !== data.length) throw new Error("The instrument model's naming layers do not match");
  return layers;
}

const floats = (o: InferenceSession.OnnxValueMapType, name: string) => (o[name] as OrtTensor).data as Float32Array;

export interface Networks extends InstrumentModels {
  /** Whether the first network ran on the graphics card. */
  onCard: () => boolean;
  /** Why the card was tried and left, if it was. */
  cardError: () => string | null;
  release(): Promise<void>;
}

/** `card`: whether to try the graphics card (Windows, through DirectML). */
export async function openNetworks({ InferenceSession, Tensor }: Ort, files: InstrumentFiles, card: boolean): Promise<Networks> {
  // Memory asked for piece by piece: by default ONNX Runtime plans one block of over two gigabytes for
  // the first network, and Electron (its allocator, on Linux at least) ends the whole app at that.
  const cpu = (file: Uint8Array) => InferenceSession.create(file, { executionProviders: ["cpu"], enableCpuMemArena: false, enableMemPattern: false });
  const naming = namingLayers(files.naming);
  let onCard = card;
  let cardError: string | null = null;
  const leaveCard = (e: unknown) => {
    onCard = false;
    cardError = e instanceof Error ? e.message : String(e);
  };
  let transcriber: InferenceSession;
  try {
    transcriber = card ? await InferenceSession.create(files.transcriber, { executionProviders: ["dml"] }) : await cpu(files.transcriber);
  } catch (e) {
    if (!card) throw e;
    leaveCard(e);
    transcriber = await cpu(files.transcriber);
  }
  const repairer = await cpu(files.repairer);
  const grouper = await cpu(files.grouper);

  const listen = async (window: Float32Array) => {
    const o = await transcriber.run({ audio: new Tensor("float32", window, [1, WINDOW]) });
    return { maps: Object.fromEntries(MAPS.map((m) => [m, floats(o, m)])) as Record<MapName, Float32Array>, hidden: floats(o, "hidden"), stem: floats(o, "stem") };
  };
  return {
    naming,
    onCard: () => onCard,
    cardError: () => cardError,
    transcriber: async (window) => {
      try {
        return await listen(window);
      } catch (e) {
        // A card without memory enough fails here, not when it opens: the processor takes over.
        if (!onCard) throw e;
        leaveCard(e);
        await transcriber.release().catch(() => {});
        transcriber = await cpu(files.transcriber);
        return listen(window);
      }
    },
    repairer: async (w) => {
      const n = w.pitch.length;
      const o = await repairer.run({
        inst: new Tensor("int64", new BigInt64Array(n), [1, n]),
        pitch: new Tensor("int64", w.pitch, [1, n]),
        vel: new Tensor("int64", w.velocity, [1, n]),
        on: new Tensor("float32", w.onset, [1, n]),
        dur: new Tensor("float32", w.duration, [1, n]),
        mask: new Tensor("bool", new Uint8Array(n).fill(1), [1, n]),
        ev: new Tensor("float32", w.evidence, [1, n, EVIDENCE]),
      });
      return { keep: floats(o, "out_keep"), start: floats(o, "out_don"), length: floats(o, "out_dur"), insert: floats(o, "out_ins") };
    },
    grouper: async (w) => {
      const o = await grouper.run({
        audio: new Tensor("float32", w.audio, [1, w.audio.length]),
        notes: new Tensor("float32", w.notes, [1, w.size, SCALARS]),
        mask: new Tensor("bool", w.mask, [1, w.size]),
        feat: new Tensor("float32", w.states, [1, w.size, 3, DEPTH]),
      });
      return { kinds: floats(o, "out_inst"), place: floats(o, "out_emb"), state: floats(o, "out_h") };
    },
    release: async () => {
      await Promise.all([transcriber.release(), repairer.release(), grouper.release()]);
    },
  };
}
