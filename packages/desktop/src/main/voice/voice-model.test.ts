import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { ModelStore, type Fetch, type ModelInfo } from "./voice-model.js";

const content = new Uint8Array(3_500_000).map((_, i) => (i * 7) & 0xff);
const info: ModelInfo = { file: "voz.onnx", url: "https://example.test/voz.onnx", bytes: content.length, sha256: createHash("sha256").update(content).digest("hex") };

/** Serves `body` in 256 KB packets; `hold` stops before the end until the signal aborts. */
const serve = (body: Uint8Array, opts: { status?: number; hold?: boolean } = {}): Fetch => async (_url, { signal }) => ({
  ok: (opts.status ?? 200) === 200,
  status: opts.status ?? 200,
  headers: { get: () => String(body.length) },
  body: new ReadableStream<Uint8Array>({
    async start(c) {
      for (let at = 0; at < body.length; at += 262144) {
        if (opts.hold && at > body.length / 2) {
          await new Promise((_, reject) => signal.addEventListener("abort", () => reject(new Error("aborted"))));
        }
        c.enqueue(body.slice(at, at + 262144));
      }
      c.close();
    },
  }).pipeThrough(new TransformStream()),
});

const dirs: string[] = [];
const tmp = () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), "fh-voice-"));
  dirs.push(d);
  return d;
};
afterEach(() => dirs.splice(0).forEach((d) => fs.rmSync(d, { recursive: true, force: true })));

describe("the voice model's download (A5a)", () => {
  it("downloads once, with progress, and is ready only when the whole file matched", async () => {
    const dir = tmp();
    const store = new ModelStore(path.join(dir, "Modelos"), info, serve(content));
    expect(store.ready()).toBe(false);
    const seen: number[] = [];
    await store.download((p) => seen.push(p.done));
    expect(store.ready()).toBe(true);
    expect(fs.readFileSync(store.path).equals(Buffer.from(content))).toBe(true);
    expect(seen[0]).toBe(0);
    expect(seen.at(-1)).toBe(content.length);
    expect(fs.readdirSync(path.join(dir, "Modelos"))).toEqual(["voz.onnx"]);
  });

  it("a file changed or cut on the way is never kept", async () => {
    const dir = tmp();
    const changed = content.slice();
    changed[1000] ^= 1;
    const store = new ModelStore(dir, info, serve(changed));
    await expect(store.download(() => {})).rejects.toThrow(/not the expected one/);
    expect(store.ready()).toBe(false);
    expect(fs.readdirSync(dir)).toEqual([]);
    const cut = new ModelStore(dir, info, serve(content.slice(0, 100_000)));
    await expect(cut.download(() => {})).rejects.toThrow(/not the expected one/);
    await expect(new ModelStore(dir, info, serve(content, { status: 404 })).download(() => {})).rejects.toThrow(/404/);
    expect(fs.readdirSync(dir)).toEqual([]);
  });

  it("can be cancelled, leaving nothing behind; a second call waits for the same download", async () => {
    const dir = tmp();
    const store = new ModelStore(dir, info, serve(content, { hold: true }));
    const a = store.download(() => {});
    const b = store.download(() => {});
    expect(b).toBe(a);
    setTimeout(() => store.cancel(), 50);
    await expect(a).rejects.toThrow(/cancelled/);
    expect(store.ready()).toBe(false);
    expect(fs.readdirSync(dir)).toEqual([]);
  });
});
