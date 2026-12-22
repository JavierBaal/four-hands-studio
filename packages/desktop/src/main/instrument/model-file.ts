/**
 * The instrument model as it is downloaded (A5b): its three networks and the naming layers in one
 * file, so it arrives whole or not at all. Eight letters, the length of an index, the index (where
 * each piece is, in JSON) and the pieces one after another. scripts/pack-instrument-model.mjs
 * writes it.
 */
import type { ModelInfo } from "../voice/voice-model.js";
import type { InstrumentFiles } from "./networks.js";

/** Published with the repository (release instrument-model-v1), with its licence and notice beside it. */
export const INSTRUMENT_MODEL: ModelInfo = {
  file: "dettato-instruments-v1.fhnotes",
  url: "https://github.com/JavierBaal/four-hands-studio/releases/download/instrument-model-v1/dettato-instruments-v1.fhnotes",
  bytes: 111_723_080,
  sha256: "8ecda3e717e0425e6fe15686984707abded6fab8b96c75f138aad90de384bb4b",
};

export const INSTRUMENT_MAGIC = "FHNOTES1";

export function unpackInstrumentModel(data: Uint8Array): InstrumentFiles {
  const bad = () => new Error("That file is not the instrument model");
  if (data.length < 12 || new TextDecoder().decode(data.subarray(0, 8)) !== INSTRUMENT_MAGIC) throw bad();
  const length = new DataView(data.buffer, data.byteOffset, data.byteLength).getUint32(8, true);
  const index = JSON.parse(new TextDecoder().decode(data.subarray(12, 12 + length))) as Record<string, [number, number]>;
  const piece = (name: string) => {
    const at = index[name];
    if (!at || 12 + length + at[0] + at[1] > data.length) throw bad();
    return data.subarray(12 + length + at[0], 12 + length + at[0] + at[1]);
  };
  // A copy, so its numbers start where numbers may.
  const naming = piece("naming").slice();
  return { transcriber: piece("transcriber"), repairer: piece("repairer"), grouper: piece("grouper"), naming: new Float32Array(naming.buffer) };
}
