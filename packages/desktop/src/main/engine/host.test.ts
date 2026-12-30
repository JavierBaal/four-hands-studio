import type { OutputSetting } from "../../shared/engine.js";
import { SAMPLER_CONTROLS, samplerToTravel } from "@fourhands/core";
import { SamplerLoads } from "./sampler-loads.js";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import type { EngineStatus } from "../../shared/engine.js";
import { FrameReader, frame } from "./framing.js";
import { AudioLibrary, type ImportJob } from "../audio-library.js";
import { EngineHost } from "./host.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const fake = path.join(here, "fake-engine.mjs");
const cache = path.join(os.tmpdir(), "fh-engine-test-plugins.xml");

function host(command: string[] | null = [process.execPath, fake]) {
  const statuses: EngineStatus[] = [];
  const log: Record<string, unknown>[] = [];
  const h = new EngineHost({ command: () => command, cacheFile: cache, log: (e) => log.push(e), onStatus: (s) => statuses.push(s), startTimeoutMs: 5000 });
  return { h, statuses, log };
}

describe("engine framing", () => {
  it("reads messages split anywhere and joined together", () => {
    const bytes = Buffer.concat([frame({ type: "a", n: 1 }), frame({ type: "b", text: "ñandú" })]);
    const reader = new FrameReader();
    const got: unknown[] = [];
    for (let i = 0; i < bytes.length; i += 3) got.push(...reader.push(bytes.subarray(i, i + 3)));
    expect(got).toEqual([{ type: "a", n: 1 }, { type: "b", text: "ñandú" }]);
  });

  it("refuses a stream that is not the engine's", () => {
    expect(() => new FrameReader().push(Buffer.from("GET / HTTP/1.1\r\n\r\n"))).toThrow(/not a message/);
  });
});

describe("engine host (test S2)", () => {
  it("says the engine is missing when it is not built", async () => {
    const { h } = host(null);
    await expect(h.request({ type: "plugins" })).rejects.toThrow(/not built/);
    expect(h.current.state).toBe("missing");
  });

  it("starts the engine, greets it with the token and matches replies in order", async () => {
    const { h, statuses, log } = host();
    const scanned: string[] = [];
    (h as unknown as { options: { onScanning: (f: string, p: number) => void } }).options.onScanning = (f, p) => scanned.push(`${f} ${p}`);
    const [list, loaded, wrong] = await Promise.allSettled([h.request({ type: "scan" }), h.request({ type: "load", slot: 0, id: "VST3-Fake" }), h.request({ type: "load", slot: 1, id: "nope" })]);
    expect(h.current).toMatchObject({ state: "ready", device: "Fake · 48000 Hz", latency: 0.02, generation: 1 });
    expect(statuses.map((s) => s.state)).toEqual(["starting", "ready"]);
    expect(scanned).toEqual(["/vst3/Fake.vst3 0.5"]);
    expect(list.status === "fulfilled" && (list.value.list as unknown[]).length).toBe(1);
    expect(loaded.status === "fulfilled" && loaded.value.name).toBe("Fake");
    expect(wrong.status === "rejected" && String(wrong.reason)).toMatch(/Unknown plugin/);
    // MIDI has no reply: what comes next is still matched to its own request.
    h.send({ type: "midi", events: [{ slot: 0, delay: 0, data: [0x90, 60, 100] }] });
    h.send({ type: "midi", events: [{ slot: 0, delay: 0.5, data: [0x80, 60, 0] }] });
    expect((await h.request({ type: "stats" })).blocks).toBe(2);
    h.stop();
    await new Promise((r) => setTimeout(r, 300));
    expect(h.current.state).toBe("off");
    expect(log.filter((e) => e.type === "engine_out")).toHaveLength(5);
    expect(log.find((e) => e.type === "engine_chatter")).toMatchObject({ lines: 20, logged: 5 });
  });

  it("passes on what the engine says by itself without taking it for a reply (F2.1, sound banks)", async () => {
    const { h } = host();
    const events: Record<string, unknown>[] = [];
    (h as unknown as { options: { onEvent: (e: Record<string, unknown>) => void } }).options.onEvent = (e) => events.push(e);
    const loading = await h.request({ type: "sounds", id: "main", offset: 0, path: "/sf/MuseScore_General.sf3" });
    expect(loading).toMatchObject({ type: "soundsLoading", id: "main", offset: 0 });
    // The bank's event arrives between a request and its reply: the reply still matches.
    await new Promise((r) => setTimeout(r, 10));
    const stats = h.request({ type: "stats" });
    await new Promise((r) => setTimeout(r, 80));
    expect((await stats).type).toBe("stats");
    expect(events).toEqual([{ type: "event", event: "soundsLoaded", id: "main", offset: 0, ok: true, error: "", presets: 3, ms: 5 }]);
    expect((await h.request({ type: "stats" })).type).toBe("stats");
    h.stop();
    await new Promise((r) => setTimeout(r, 300));
  });

  it("follows the engine to another output, with its delay (Windows switched to the headphones)", async () => {
    const { h, statuses, log } = host();
    (h as unknown as { options: { onEvent: (e: Record<string, unknown>) => void } }).options.onEvent = (e) => h.deviceChanged(String(e.device), Number(e.latency));
    await h.start();
    h.send({ type: "device" });
    await new Promise((r) => setTimeout(r, 100));
    expect(h.current).toMatchObject({ state: "ready", device: "Fake · Auriculares · 48000 Hz", latency: 0.015, generation: 1 });
    expect(statuses.at(-1)?.device).toBe("Fake · Auriculares · 48000 Hz");
    expect(log.find((e) => e.type === "engine_device_changed")).toMatchObject({ device: "Fake · Auriculares · 48000 Hz", latency: 0.015 });
    h.stop();
    await new Promise((r) => setTimeout(r, 300));
  });

  it("opens the chosen output before anything plays, and says why one did not open (P5)", async () => {
    const { h, statuses, log } = host();
    (h as unknown as { options: { output: () => OutputSetting } }).options.output = () => ({ mode: "exclusive", device: "Headphone (Realtek(R) Audio)", rate: 0, buffer: 256 });
    await h.start();
    expect(statuses.filter((s) => s.state === "ready")).toHaveLength(1);
    expect(h.current.latency).toBeCloseTo(256 / 44100);
    expect(h.current.device).toBe("Windows Audio (Exclusive Mode) · Headphone (Realtek(R) Audio) · 44100 Hz · 256 samples");
    expect(log.find((e) => e.type === "engine_output")).toMatchObject({ mode: "exclusive", opened: "Headphone (Realtek(R) Audio)", bufferNow: 256 });
    const info = await h.setOutput({ mode: "shared", device: "Desenchufados", rate: 0, buffer: 0 });
    expect(info).toMatchObject({ problem: "There is no output called Desenchufados", device: "Line (Realphones System-Wide)", modes: ["shared", "exclusive"] });
    expect(info!.devices).toEqual(["Line (Realphones System-Wide)", "Headphone (Realtek(R) Audio)"]);
    expect(h.current.latency).toBeCloseTo(441 / 44100);
    h.stop();
    await new Promise((r) => setTimeout(r, 300));
  });

  it("follows a plugin that changes its latency: the cursor's latency and the log (P4)", async () => {
    const { h, log } = host();
    (h as unknown as { options: { onEvent: (e: Record<string, unknown>) => void } }).options.onEvent = (e) =>
      h.latencyChanged(Number(e.latency), Number(e.plugins), Number(e.slowest));
    await h.start();
    h.send({ type: "pluginLatency", seconds: 0.0425 });
    await new Promise((r) => setTimeout(r, 100));
    expect(h.current.latency).toBeCloseTo(0.0625);
    expect(h.current.pluginLatency).toBeCloseTo(0.0425);
    expect(log.find((e) => e.type === "engine_latency")).toMatchObject({ pluginsMs: 42.5, slowest: 3 });
    h.stop();
    await new Promise((r) => setTimeout(r, 300));
  });

  it("works the song ahead as set before anything plays, and changes it while running (P2, protection)", async () => {
    const { h, statuses, log } = host();
    let ms = 60;
    (h as unknown as { options: { protectionMs: () => number } }).options.protectionMs = () => ms;
    await h.start();
    // The first ready status already carries the protection's latency: no jump in the cursor.
    expect(statuses.filter((s) => s.state === "ready")).toHaveLength(1);
    expect(h.current).toMatchObject({ state: "ready", protection: true, protectionMs: 60, cores: 8, audioThreads: 7 });
    expect(h.current.latency).toBeCloseTo(0.08);
    expect(log.find((e) => e.type === "engine_ready")).toMatchObject({ protectionMs: 60, cores: 8 });
    ms = 0;
    await h.setProtection(0);
    expect(h.current.latency).toBeCloseTo(0.02);
    expect(h.current.protectionMs).toBe(0);
    expect(log.find((e) => e.type === "engine_protection")).toMatchObject({ ms: 0 });
    h.stop();
    await new Promise((r) => setTimeout(r, 300));
  });

  it("survives the engine crashing: the request fails, Four Hands goes on, the next one restarts it", async () => {
    const { h, log } = host();
    await expect(h.request({ type: "load", slot: 0, id: "crash" })).rejects.toThrow(/closed|stopped/);
    await new Promise((r) => setTimeout(r, 200));
    expect(h.current.state).toBe("failed");
    expect(log.some((e) => e.type === "engine_exit")).toBe(true);
    expect((await h.request({ type: "load", slot: 0, id: "VST3-Fake" })).name).toBe("Fake");
    expect(h.current.generation).toBe(2);
    h.stop();
  });

  // The real engine, when it has been built here (engine/build or FH_ENGINE).
  const real = process.env.FH_ENGINE ?? path.resolve(here, "../../../../../engine/build/FourHandsEngine_artefacts/Release/Four Hands Engine");
  it.skipIf(!fs.existsSync(real))("talks to the real engine", async () => {
    const { h } = host([real]);
    const list = await h.request({ type: "plugins" });
    expect(Array.isArray(list.list)).toBe(true);
    expect(h.current.state).toBe("ready");
    // With the test synth (engine/test-synth), a whole round: scan, load, play, window state.
    const dir = process.env.FH_TEST_VST3_DIR;
    if (dir) {
      const found = (await h.request({ type: "scan", paths: [dir] })).list as Array<{ id: string; instrument: boolean }>;
      const synth = found.find((p) => p.instrument)!;
      expect((await h.request({ type: "load", slot: 3, id: synth.id })).name).toBe("Four Hands Test Synth");
      h.send({ type: "midi", events: [{ slot: 3, delay: 0.05, data: [0x90, 60, 100] }, { slot: 3, delay: 0.3, data: [0x80, 60, 0] }] });
      const state = await h.request({ type: "getState", slot: 3 });
      expect(String(state.data).length).toBeGreaterThan(0);
      // F2.1: a state put back comes out the same (what a song restores on opening).
      const other = await h.request({ type: "load", slot: 4, id: synth.id });
      expect(other.name).toBe("Four Hands Test Synth");
      expect((await h.request({ type: "setState", slot: 4, data: state.data })).ok).toBe(true);
      expect((await h.request({ type: "getState", slot: 4 })).data).toBe(state.data);
    }
    h.stop();
  });

  // SA2: a sampler gets its sound, only the last of two asked for in a row, and says what it cannot read.
  it.skipIf(!fs.existsSync(real))("gives a sampler its sound (SA2)", async () => {
    const { h } = host([real]);
    await h.start();
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "fh-sa2-"));
    const wav = (name: string) => {
      const data = Buffer.alloc(48000 * 2);
      for (let i = 0; i < 48000; i++) data.writeInt16LE(Math.round(Math.sin(i / 20) * 9000), i * 2);
      const head = Buffer.from("524946460000000057415645666d74201000000001000100 80bb0000 00770100 0200100064617461 00000000".replace(/ /g, ""), "hex");
      head.writeUInt32LE(36 + data.length, 4);
      head.writeUInt32LE(data.length, 40);
      fs.writeFileSync(path.join(dir, name), Buffer.concat([head, data]));
      return path.join(dir, name);
    };
    const loads = new SamplerLoads();
    expect((await h.request({ type: "load", slot: 2, id: "fourhands:sampler" })).name).toBe("Sampler");
    const [first, second] = await Promise.all([loads.set(h, 2, wav("a.wav"), { mode: 2 }), loads.set(h, 2, wav("b.wav"), { mode: 1 })]);
    expect(first.ok).toBe(false);
    expect(second).toEqual({ ok: true });
    expect(await loads.set(h, 2, null, { tune: 3 })).toEqual({ ok: true });
    expect(await loads.set(h, 2, path.join(dir, "no.wav"), {})).toEqual({ ok: false, error: "The file is not there" });
    // The controls the song keeps are the engine's, by name, number and travel (core sampler.ts).
    const params = (await h.request({ type: "params", slot: 2 })).params as Array<{ index: number; name: string; value: number }>;
    for (const c of SAMPLER_CONTROLS) {
      expect(params[c.index]!.name).toBe(c.name);
      if (c.id !== "tune") expect(params[c.index]!.value, c.id).toBeCloseTo(samplerToTravel(c.id, c.usual), 4);
    }
    h.stop();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  // A1: the real engine prepares an audio file (waveform) and an audio track's slot takes it.
  it.skipIf(!fs.existsSync(real))("prepares audio and gives a slot its clips (A1)", async () => {
    const { h } = host([real]);
    await h.start();
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "fh-a1-"));
    // One second of a 440 Hz tone, 16-bit mono at 44.1 kHz.
    const rate = 44100;
    const data = Buffer.alloc(rate * 2);
    for (let i = 0; i < rate; i++) data.writeInt16LE(Math.round(Math.sin((2 * Math.PI * 440 * i) / rate) * 16000), i * 2);
    const header = Buffer.alloc(44);
    header.write("RIFF", 0);
    header.writeUInt32LE(36 + data.length, 4);
    header.write("WAVEfmt ", 8);
    header.writeUInt32LE(16, 16);
    header.writeUInt16LE(1, 20);
    header.writeUInt16LE(1, 22);
    header.writeUInt32LE(rate, 24);
    header.writeUInt32LE(rate * 2, 28);
    header.writeUInt16LE(2, 32);
    header.writeUInt16LE(16, 34);
    header.write("data", 36);
    header.writeUInt32LE(data.length, 40);
    const source = path.join(dir, "La.wav");
    fs.writeFileSync(source, Buffer.concat([header, data]));
    const job: ImportJob = async (src, wav, peaks, progress) => {
      const id = "a1-test";
      const done = new Promise<Record<string, unknown>>((resolve) => {
        const stop = h.listen((e) => {
          if (e.id !== id) return;
          if (e.event === "audioImportProgress") progress(Number(e.done));
          if (e.event === "audioImported") {
            stop();
            resolve(e);
          }
        });
      });
      await h.request({ type: "audioImport", id, source: src, wav, peaks });
      const e = await done;
      return { ok: e.ok === true, error: String(e.error ?? ""), seconds: Number(e.seconds), rate: Number(e.rate), channels: Number(e.channels) };
    };
    const lib = new AudioLibrary(path.join(dir, "Audio"), job);
    const added = await lib.add(source);
    expect(added).toMatchObject({ ok: true, name: "La.wav", length: 1, rate: 44100, channels: 1 });
    if (!added.ok) throw new Error();
    const peaks = (await lib.peaks(added.file))!;
    expect(peaks.length).toBe(100);
    // Half of full scale, on the waveform's square-root scale: about 178 of 255.
    expect(Math.min(...peaks)).toBeGreaterThan(170);
    const set = await h.request({ type: "clips", slot: 5, files: [lib.wavPath(added.file), path.join(dir, "missing.wav")] });
    expect(set.missing).toEqual([path.join(dir, "missing.wav")]);
    h.stop();
    fs.rmSync(dir, { recursive: true, force: true });
  });
});
