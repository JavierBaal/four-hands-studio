/**
 * Starts the native engine (engine/, a separate process: if a plugin crashes it, Four Hands stays
 * alive) and talks to it over the local link (framing.ts). Every request that has a reply gets it
 * in order, so a queue matches them; "scanning" messages are progress, not replies.
 */
import { type ChildProcess, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import { ENGINE_OFF, isDefaultOutput, outputMessage, outputsInfo, type EngineStatus, type OutputSetting, type OutputsInfo } from "../../shared/engine.js";
import { FrameReader, frame } from "./framing.js";

export type Reply = Record<string, unknown> & { type: string };

export interface EngineHostOptions {
  /** The engine's command: the executable, plus any leading arguments (tests). Null: not here. */
  command: () => string[] | null;
  /** Where the engine keeps the list of plugins it found (so it does not scan every time). */
  cacheFile: string;
  log: (entry: Record<string, unknown>) => void;
  onStatus?: (status: EngineStatus) => void;
  /** A plugin file being scanned, and how far the scan is (0 to 1). */
  onScanning?: (file: string, progress: number) => void;
  /**
   * Something the engine says on its own, not a reply (F2.1: a sound bank finished loading,
   * `{ type: "event", event: "soundsLoaded", id, offset, ok, error, presets, ms }`).
   */
  onEvent?: (event: Reply) => void;
  /** P1 (docs/audio-engine.md, 11): where the engine's song is, while its sequencer plays. */
  onPlayhead?: (playhead: Reply) => void;
  /** P5 (docs/audio-engine.md, 15): the output to play through, sent as soon as the engine is ready. */
  output?: () => OutputSetting;
  /** P2 (docs/audio-engine.md, 13): ms the engine should work ahead, sent as soon as it is ready. */
  protectionMs?: () => number;
  /** How long the engine has to say it is ready. */
  startTimeoutMs?: number;
}

export class EngineError extends Error {}

/** Lines of the engine's own output kept in the log per run. */
const CHATTER_LOGGED = 5;

/** A port nobody is using now, for the engine to listen on. */
function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address() as net.AddressInfo;
      server.close(() => resolve(port));
    });
  });
}

export class EngineHost {
  private status: EngineStatus = { ...ENGINE_OFF };
  private child: ChildProcess | null = null;
  private socket: net.Socket | null = null;
  private starting: Promise<void> | null = null;
  private waiting: Array<{ resolve: (r: Reply) => void; reject: (e: Error) => void; request: string }> = [];
  private stopping = false;
  /** While starting: gives up (the process ended before it was ready). */
  private abortStart: ((why: string) => void) | null = null;
  private chatterLines = 0;
  /** Listeners of the engine's events besides `onEvent` (an export waiting for its end). */
  private listeners = new Set<(event: Reply) => void>();
  /** F2.4: the running engine can export (its hello says so; an older one cannot). */
  canExport = false;
  /** It renders a track before its fader, to freeze it (docs/audio-engine.md, 21). */
  canFreeze = false;
  /** The rate of the device it opened with. */
  sampleRate = 48000;

  constructor(private readonly options: EngineHostOptions) {}

  get current(): EngineStatus {
    return { ...this.status };
  }

  private setStatus(changes: Partial<EngineStatus>): void {
    this.status = { ...this.status, ...changes };
    this.options.onStatus?.(this.current);
  }

  /** Starts the engine if it is not running; resolves when it is ready. */
  start(): Promise<void> {
    if (this.status.state === "ready" && this.socket) return Promise.resolve();
    this.starting ??= this.launch().finally(() => (this.starting = null));
    return this.starting;
  }

  private async launch(): Promise<void> {
    const command = this.options.command();
    if (!command || command.length === 0) {
      this.setStatus({ state: "missing", error: "The engine is not built on this computer" });
      throw new EngineError("The engine is not built on this computer");
    }
    this.stopping = false;
    this.setStatus({ state: "starting", error: undefined, device: undefined });
    const token = randomBytes(16).toString("hex");
    // Four Hands chooses the port: on Windows the engine is a window app and its printed lines
    // may not reach us, so nothing depends on reading them (they only go to the log).
    const port = await freePort();
    const [file, ...lead] = command;
    const started = Date.now();
    return new Promise<void>((resolve, reject) => {
      let settled = false;
      const fail = (message: string) => {
        if (settled) return;
        settled = true;
        this.abortStart = null;
        clearTimeout(timer);
        this.options.log({ type: "engine_failed", error: message });
        this.kill();
        this.setStatus({ state: "failed", error: message });
        reject(new EngineError(message));
      };
      this.abortStart = fail;
      const timer = setTimeout(() => fail("The engine did not start in time"), this.options.startTimeoutMs ?? 20000);
      this.keepCrashDump();
      let child: ChildProcess;
      try {
        child = spawn(file!, [...lead, "--port", String(port), "--token", token, "--cache", this.options.cacheFile], { stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
      } catch (error) {
        fail(`The engine could not start: ${String(error)}`);
        return;
      }
      this.child = child;
      child.on("error", (error) => fail(`The engine could not start: ${error.message}`));
      child.on("exit", (code, signal) => this.exited(child, code, signal));
      child.stderr?.on("data", (d: Buffer) => this.chatter("engine_stderr", d.toString().slice(0, 500)));
      let out = "";
      child.stdout?.on("data", (d: Buffer) => {
        out += d.toString();
        let nl: number;
        while ((nl = out.indexOf("\n")) >= 0) {
          const line = out.slice(0, nl).trim();
          out = out.slice(nl + 1);
          if (line.startsWith("FH_ENGINE_ERROR")) fail(line.slice("FH_ENGINE_ERROR".length).trim());
          else if (line && !line.startsWith("FH_ENGINE_READY")) this.chatter("engine_out", line.slice(0, 300));
        }
      });
      // Knock until the engine opens the door (or gives up).
      const knock = () => {
        if (settled) return;
        this.connect(port, token).then(
          (hello) => {
            if (settled) return;
            // A2 (03/11/2026): strips numbered by Four Hands. An engine built before them would
            // drop the built-in sounds' slot and every plugin past the 16th: built again, it has them.
            if (!(Number(hello.strips) > 16)) {
              fail("The engine was built before A2 (strips per track): build it again");
              return;
            }
            // F2.2 part D (04/11/2026): buses and sends. An older engine would not route anything.
            if (!(Number(hello.buses) > 0)) {
              fail("The engine was built before the buses (F2.2 part D): build it again");
              return;
            }
            settled = true;
            this.canExport = hello.export === true;
            this.canFreeze = hello.freeze === true;
            this.sampleRate = Number(hello.sampleRate) > 0 ? Number(hello.sampleRate) : 48000;
            this.abortStart = null;
            clearTimeout(timer);
            const device = String(hello.device ?? "");
            const deviceError = hello.deviceError ? String(hello.deviceError) : undefined;
            // P1 (12/12/2026): an engine with a sequencer plays the song on its own clock.
            const sequencer = hello.sequencer === true;
            const protection = hello.protection === true;
            const cores = hello.cores === undefined ? undefined : Number(hello.cores);
            const audioThreads = hello.audioThreads === undefined ? undefined : Number(hello.audioThreads);
            const pluginLatency = hello.pluginLatency === undefined ? undefined : Number(hello.pluginLatency);
            const outputs = hello.outputs === true;
            const ready = (latency: number, protectionMs: number, device: string) => {
              this.options.log({ type: "engine_ready", ms: Date.now() - started, device, latency, sampleRate: hello.sampleRate, deviceError, sequencer, audioThreads, cores, protectionMs, pluginLatency });
              this.setStatus({ state: "ready", device, latency, error: deviceError, generation: this.status.generation + 1, sequencer, protection, protectionMs, cores, audioThreads, pluginLatency, outputs });
              resolve();
            };
            // P5 and P2: the chosen output and the protection go on before anything plays, so the
            // first latency is already right.
            void (async () => {
              let latency = Number(hello.latency ?? 0);
              let opened = device;
              let ms = 0;
              const output = this.options.output?.();
              if (outputs && output && !isDefaultOutput(output)) {
                const info = await this.openOutput(output).catch(() => null);
                if (info) {
                  latency = info.latency;
                  opened = info.deviceText || device;
                }
              }
              const wanted = protection ? (this.options.protectionMs?.() ?? 0) : 0;
              if (wanted > 0) {
                const reply = await this.ask({ type: "setProtection", ms: wanted }).catch(() => null);
                if (reply) {
                  latency = Number(reply.latency ?? latency);
                  ms = wanted;
                }
              }
              ready(latency, ms, opened);
            })();
          },
          (error: Error & { refused?: boolean }) => (error.refused ? setTimeout(knock, 100) : fail(error.message)),
        );
      };
      setTimeout(knock, 100);
    });
  }

  private connect(port: number, token: string): Promise<Reply> {
    return new Promise((resolve, reject) => {
      const socket = net.connect({ host: "127.0.0.1", port });
      const reader = new FrameReader();
      socket.setNoDelay(true);
      socket.once("connect", () => {
        this.socket = socket;
        this.ask({ type: "hello", token }).then(resolve, reject);
      });
      socket.on("data", (chunk) => {
        let messages: unknown[];
        try {
          messages = reader.push(chunk);
        } catch (error) {
          this.options.log({ type: "engine_garbage", error: String(error) });
          socket.destroy();
          return;
        }
        for (const m of messages) this.received(m as Reply);
      });
      socket.on("error", (error: NodeJS.ErrnoException) => {
        // Not listening yet: the caller knocks again.
        const e = new EngineError(`Cannot reach the engine: ${error.message}`) as EngineError & { refused?: boolean };
        e.refused = this.socket !== socket && error.code === "ECONNREFUSED";
        reject(e);
      });
      socket.on("close", () => {
        if (this.socket !== socket) return;
        this.options.log({ type: "engine_link_closed", waiting: this.waiting.map((w) => w.request) });
        this.socket = null;
        this.rejectAll("The link with the engine closed");
      });
    });
  }

  /**
   * What the engine prints is mostly the plugins talking to themselves (Kontakt's memory messages,
   * Splice, Serato…): the first lines go to the log, the rest only counted (S2, 28/10/2026).
   */
  private chatter(type: string, text: string): void {
    if (this.chatterLines < CHATTER_LOGGED) this.options.log({ type, text });
    this.chatterLines++;
  }

  private received(m: Reply): void {
    if (m.type === "scanning") {
      this.options.onScanning?.(String(m.file ?? ""), Number(m.progress ?? 0));
      return;
    }
    // Not a reply: it comes by itself, about 30 times a second, and must never answer a request.
    if (m.type === "playhead") {
      this.options.onPlayhead?.(m);
      return;
    }
    if (m.type === "event") {
      this.options.onEvent?.(m);
      for (const l of this.listeners) l(m);
      return;
    }
    const next = this.waiting.shift();
    if (!next) {
      this.options.log({ type: "engine_unexpected", message: m.type });
      return;
    }
    if (m.type === "error") next.reject(new EngineError(String(m.message ?? "Engine error")));
    else next.resolve(m);
  }

  private ask(message: Record<string, unknown>): Promise<Reply> {
    const socket = this.socket;
    if (!socket) return Promise.reject(new EngineError("The engine is not running"));
    return new Promise((resolve, reject) => {
      this.waiting.push({ resolve, reject, request: String(message.type) });
      socket.write(frame(message));
    });
  }

  /** A request with a reply; starts the engine first if needed. */
  async request(message: Record<string, unknown>): Promise<Reply> {
    await this.start();
    return this.ask(message);
  }

  /** A message without a reply (MIDI, panic). Dropped if the engine is not running. */
  send(message: Record<string, unknown>): boolean {
    if (!this.socket || this.status.state !== "ready") return false;
    this.socket.write(frame(message));
    return true;
  }

  /** Listens to the engine's events; "engineLost" when the link closes. Returns how to stop. */
  listen(listener: (event: Reply) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private rejectAll(why: string): void {
    for (const l of [...this.listeners]) l({ type: "event", event: "engineLost", why });
    const waiting = this.waiting;
    this.waiting = [];
    for (const w of waiting) w.reject(new EngineError(why));
  }

  /**
   * The engine leaves engine-crash.dmp next to its cache when it crashes (Windows, 09/11/2026): kept
   * with the time in its name, and logged, so the module that crashed can be found.
   */
  private keepCrashDump(): void {
    if (!this.options.cacheFile) return;
    const dump = path.join(path.dirname(this.options.cacheFile), "engine-crash.dmp");
    try {
      const stat = fs.statSync(dump);
      const kept = path.join(path.dirname(dump), `engine-crash-${stat.mtime.toISOString().replace(/[:.]/g, "-")}.dmp`);
      fs.renameSync(dump, kept);
      this.options.log({ type: "engine_crash_dump", file: kept, bytes: stat.size, at: stat.mtime.toISOString() });
    } catch {
      // No dump: the usual case.
    }
  }

  private exited(child: ChildProcess, code: number | null, signal: NodeJS.Signals | null): void {
    if (this.child !== child) {
      // An engine already replaced (its link closed first and a new one started): still worth knowing how it ended.
      this.options.log({ type: "engine_exit", code, signal, replaced: true });
      return;
    }
    this.child = null;
    if (this.chatterLines > CHATTER_LOGGED) this.options.log({ type: "engine_chatter", lines: this.chatterLines, logged: CHATTER_LOGGED });
    this.chatterLines = 0;
    this.socket?.destroy();
    this.socket = null;
    this.rejectAll("The engine stopped");
    if (this.stopping) {
      this.setStatus({ state: "off", error: undefined });
      return;
    }
    // A plugin brought it down (or the system killed it): Four Hands goes on; the next request
    // starts it again and the window loads its plugins again (the generation changed).
    const error = `The engine stopped by itself (${signal ?? `code ${code}`})`;
    this.options.log({ type: "engine_exit", code, signal });
    if (this.status.state === "starting") this.abortStart?.(error);
    else this.setStatus({ state: "failed", error });
  }

  private kill(): void {
    this.socket?.destroy();
    this.socket = null;
    const child = this.child;
    if (child && child.exitCode === null) child.kill();
  }

  /**
   * The engine moved to another output (Windows changed its default, 03/11/2026): the new
   * device and its delay, so the plugin tracks stay in time with the rest.
   */
  deviceChanged(device: string, latency: number, error?: string): void {
    if (this.status.state !== "ready") return;
    this.options.log({ type: "engine_device_changed", device, latency, error });
    this.setStatus({ device, latency, error });
  }

  /** P5: asks the engine for its outputs and opens the one in `setting`; the answer, read for it. */
  private async openOutput(setting: OutputSetting): Promise<OutputsInfo> {
    const list = await this.ask({ type: "outputs" });
    const names = Array.isArray(list.types) ? (list.types as Array<{ type?: unknown }>).map((t) => String(t.type ?? "")) : [];
    const info = outputsInfo(setting, await this.ask(outputMessage(setting, names)));
    this.options.log({ type: "engine_output", ...setting, opened: info.device, rateNow: info.rate, bufferNow: info.buffer, latency: info.latency, problem: info.problem || undefined });
    return info;
  }

  /**
   * P5 (docs/audio-engine.md, 15): Ajustes › Sonido › Salida de audio. Opens the output and answers
   * what it opened; if it could not, the engine went back to the system's, shared, and `problem`
   * says why. Nothing to do when the engine is not running: it gets it when it starts.
   */
  async setOutput(setting: OutputSetting): Promise<OutputsInfo | null> {
    if (this.status.state !== "ready" || !this.status.outputs) return null;
    const info = await this.openOutput(setting);
    this.setStatus({ latency: info.latency, ...(info.deviceText ? { device: info.deviceText } : {}) });
    return info;
  }

  /** P5: what the engine has and what is open, read for a setting (null: no engine). */
  async outputs(setting: OutputSetting): Promise<OutputsInfo | null> {
    if (this.status.state !== "ready" || !this.status.outputs) return null;
    return outputsInfo(setting, await this.ask({ type: "outputs" }));
  }

  /**
   * P4 (docs/audio-engine.md, 14): a plugin changed its latency (a preset, oversampling) or one with
   * latency came or went. The engine has lined the tracks up again; the cursor, the metronome and
   * what is recorded follow the new latency. `slowest`: the strip that sets it (-1: none).
   */
  latencyChanged(latency: number, plugins: number, slowest: number): void {
    if (this.status.state !== "ready") return;
    this.options.log({ type: "engine_latency", latency, pluginsMs: Math.round(plugins * 10000) / 10, slowest });
    this.setStatus({ latency, pluginLatency: plugins });
  }

  /**
   * P2 (docs/audio-engine.md, 13): how far ahead the running engine works (0: off). Its new latency
   * comes back with it. Nothing to do when it is not running: it gets it when it starts.
   */
  async setProtection(ms: number): Promise<void> {
    if (this.status.state !== "ready" || !this.status.protection) return;
    const reply = await this.ask({ type: "setProtection", ms });
    const latency = Number(reply.latency ?? this.status.latency ?? 0);
    this.options.log({ type: "engine_protection", ms, latency });
    this.setStatus({ latency, protectionMs: ms });
  }

  /** Closes the engine (the app is quitting). */
  stop(): void {
    if (!this.child) return;
    this.stopping = true;
    this.send({ type: "quit" });
    const child = this.child;
    setTimeout(() => {
      if (child.exitCode === null) child.kill();
    }, 2000).unref();
  }
}
