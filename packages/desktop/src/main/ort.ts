/**
 * ONNX Runtime (MIT), for the threads that read the notes of an audio (A5a, A5b). Native, so it
 * is not bundled. Installed, its packages are not in a node_modules folder (scripts/package.mjs),
 * so the name its own code asks for, "onnxruntime-common", is pointed at the package beside it.
 */
import { createRequire } from "node:module";
import path from "node:path";

export type Ort = typeof import("onnxruntime-node");

/** `dir`: the folder with its two packages when the app is installed; null in development. */
export async function loadOrt(dir: string | null): Promise<Ort> {
  if (!dir) return import("onnxruntime-node");
  const require = createRequire(import.meta.url);
  const Module = require("node:module") as { _resolveFilename: (request: string, ...rest: unknown[]) => string };
  const common = require.resolve(path.join(dir, "onnxruntime-common"));
  const resolve = Module._resolveFilename;
  Module._resolveFilename = function (request: string, ...rest: unknown[]) {
    return request === "onnxruntime-common" ? common : resolve.call(this, request, ...rest);
  };
  return require(path.join(dir, "onnxruntime-node")) as Ort;
}
