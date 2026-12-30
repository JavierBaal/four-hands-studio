/**
 * The user's sample folders (docs/architecture.md, 4.7): every audio file in them and in the folders
 * inside, read and never changed. The names come at once; the lengths, from the files' headers; and
 * what the name does not say (tempo, key) is listened to in the background and kept in a file of the
 * app's own, so it is done once. The files in sight go first; their waveform is drawn then too.
 */
import fs from "node:fs";
import path from "node:path";
import { type AcidFacts, type KnownSample, LISTEN_MAX_SECONDS, type Sample, type SampleFacts, type SamplesChange, type SamplesState, describeSample, worthListening } from "../shared/samples.js";
import { packPath } from "./splice.js";
import { isAudioPath } from "./audio-library.js";

interface Kept extends SampleFacts {
  size: number;
  mtime: number;
}

export interface SamplesOptions {
  /** Where what was found is kept. */
  file: string;
  folders: () => string[];
  stars: () => string[];
  /** What Splice's app says of its samples, by `packPath`; asked only when a folder has some. */
  splice?: () => Promise<Map<string, KnownSample>>;
  /** Length, waveform and, with `listen`, beat and notes of any audio file. */
  hear: (file: string, listen: boolean) => Promise<SampleFacts>;
  /** While true, only the files in sight are listened to (the song plays, an export). */
  busy?: () => boolean;
  onChange: (change: SamplesChange) => void;
  log?: (entry: Record<string, unknown>) => void;
  /** How often changes are told, and how long to wait between saves (tests). */
  tellMs?: number;
  saveMs?: number;
}

/** What a WAV says of itself without reading its audio: its length and its "acid" chunk. */
export interface WavSays {
  seconds?: number;
  acid: AcidFacts | null;
}

/** The "acid" chunk: flags, root note, beats, tempo. Many programs leave a 120 nobody wrote, so the beats have to last what the file does. */
export function readAcid(b: Buffer, seconds: number): AcidFacts | null {
  if (b.length < 24) return null;
  const flags = b.readUInt32LE(0);
  const beats = b.readUInt32LE(12);
  const bpm = b.readFloatLE(20);
  const right = beats > 0 && bpm >= 40 && bpm <= 300 && Math.abs((beats * 60) / bpm / seconds - 1) < 0.02;
  const out: AcidFacts = { ...(right && !(flags & 1) ? { loop: true as const } : {}), ...(right ? { bpm } : {}), ...(flags & 2 ? { tonic: b.readUInt16LE(4) % 12 } : {}) };
  return Object.keys(out).length ? out : null;
}

export async function wavSays(file: string): Promise<WavSays> {
  const nothing: WavSays = { acid: null };
  if (path.extname(file).toLowerCase() !== ".wav") return nothing;
  let handle: fs.promises.FileHandle | undefined;
  try {
    handle = await fs.promises.open(file, "r");
    const { size } = await handle.stat();
    const head = Buffer.alloc(24);
    await handle.read(head, 0, 12, 0);
    if (head.toString("latin1", 0, 4) !== "RIFF" || head.toString("latin1", 8, 12) !== "WAVE") return nothing;
    let bytesPerSecond = 0;
    let seconds: number | undefined;
    let acid: Buffer | undefined;
    for (let at = 12, chunks = 0; at + 8 <= size && chunks < 64; chunks++) {
      await handle.read(head, 0, 24, at);
      const id = head.toString("latin1", 0, 4);
      const length = head.readUInt32LE(4);
      if (id === "fmt ") bytesPerSecond = head.readUInt32LE(16);
      if (id === "data" && bytesPerSecond > 0) seconds = Math.min(length, size - at - 8) / bytesPerSecond;
      if (id === "acid" && length >= 24) await handle.read((acid = Buffer.alloc(24)), 0, 24, at + 8);
      at += 8 + length + (length & 1);
    }
    return seconds === undefined ? nothing : { seconds, acid: acid ? readAcid(acid, seconds) : null };
  } catch {
    // Unreadable now: it is said when it is listened to.
  } finally {
    await handle?.close().catch(() => {});
  }
  return nothing;
}

/** How many headers are read at once. */
const HEADERS = 16;

export class SampleIndex {
  private kept = new Map<string, Kept>();
  private samples = new Map<string, Sample>();
  private folderState: SamplesState["folders"] = [];
  private splice = new Map<string, KnownSample>();
  private spliceRead: number | null = null;
  private scanning = false;
  private scan = 0;
  private started = false;
  private queue: string[] = [];
  private of = 0;
  private inSight: string[] = [];
  private readonly failed = new Set<string>();
  private working = false;
  private changed = new Map<string, Sample>();
  private tellAll = false;
  private tellTimer: NodeJS.Timeout | null = null;
  private saveTimer: NodeJS.Timeout | null = null;
  private stopped = false;

  constructor(private readonly options: SamplesOptions) {}

  state(): SamplesState {
    return { folders: this.folderState, scanning: this.scanning, pending: this.queue.length, of: this.of, stars: this.options.stars() };
  }
  all(): SamplesChange {
    return { state: this.state(), samples: [...this.samples.values()], all: true };
  }
  get(id: string): Sample | undefined {
    return this.samples.get(id);
  }

  /** The first time someone looks: what was kept, and then the folders. */
  async start(): Promise<void> {
    if (this.started) return;
    this.started = true;
    try {
      const data = JSON.parse(await fs.promises.readFile(this.options.file, "utf8")) as { version?: number; files?: Record<string, Kept> };
      if (data.version === 1) this.kept = new Map(Object.entries(data.files ?? {}));
    } catch {
      // The first time, or unreadable: it is all listened to again.
    }
    await this.refresh();
  }

  /** The list of folders changed. */
  async folders(): Promise<void> {
    await (this.started ? this.refresh() : this.start());
  }

  /** Reads the folders again. */
  async refresh(): Promise<void> {
    const mine = ++this.scan;
    const began = Date.now();
    this.scanning = true;
    this.tell(true);
    const found = new Map<string, Sample>();
    const folders: SamplesState["folders"] = [];
    // A folder inside another of the list would show its files twice.
    const list = [...new Set(this.options.folders())];
    for (const folder of list) {
      if (!fs.existsSync(folder)) {
        // An external disk: its samples are kept out of sight, not forgotten.
        folders.push({ path: folder, count: 0, missing: true });
        continue;
      }
      let count = 0;
      for await (const file of this.walk(folder, mine)) {
        if (found.has(file)) continue;
        if (this.spliceRead !== mine && this.options.splice && packPath(file)) {
          this.spliceRead = mine;
          this.splice = await this.options.splice().catch((error: Error) => {
            this.options.log?.({ type: "splice_unread", error: error.message });
            return new Map();
          });
        }
        found.set(file, this.describe(file, folder));
        count++;
      }
      if (mine !== this.scan) return;
      folders.push({ path: folder, count });
      // The names of each folder as soon as they are there.
      this.samples = new Map(found);
      this.folderState = [...folders];
      this.tell(true);
    }
    this.samples = found;
    this.folderState = folders;
    this.tell(true);
    await this.headers([...found.keys()], mine);
    if (mine !== this.scan) return;
    this.scanning = false;
    this.failed.clear();
    this.queue = [...this.samples.values()].filter((s) => worthListening(s, this.known(s.id)) && this.kept.get(s.id)?.tempo === undefined).map((s) => s.id);
    this.of = this.queue.length;
    this.options.log?.({ type: "samples_scanned", ms: Date.now() - began, folders: folders.map((f) => ({ count: f.count, ...(f.missing ? { missing: true } : {}) })), files: found.size, splice: [...found.keys()].filter((f) => this.known(f)).length, toHear: this.of });
    this.tell(true);
    void this.work();
  }

  private async *walk(dir: string, mine: number): AsyncGenerator<string> {
    let entries: fs.Dirent[];
    try {
      entries = await fs.promises.readdir(dir, { withFileTypes: true });
    } catch {
      return; // no permission, or gone meanwhile
    }
    for (const e of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      if (mine !== this.scan || this.stopped) return;
      if (e.name.startsWith(".") || e.name === "__MACOSX") continue;
      const full = path.join(dir, e.name);
      if (e.isDirectory()) yield* this.walk(full, mine);
      else if (e.isFile() && isAudioPath(e.name)) yield full;
    }
  }

  private known(file: string): KnownSample | undefined {
    const at = this.splice.size ? packPath(file) : null;
    return at ? this.splice.get(at) : undefined;
  }

  private describe(file: string, folder: string): Sample {
    const dir = path.relative(folder, path.dirname(file));
    return describeSample(file, folder, dir, path.basename(file, path.extname(file)), this.kept.get(file) ?? {}, this.known(file));
  }

  /** Lengths, and what changed since it was listened to. */
  private async headers(files: string[], mine: number): Promise<void> {
    let next = 0;
    const one = async () => {
      while (next < files.length && mine === this.scan && !this.stopped) {
        const file = files[next++]!;
        const st = await fs.promises.stat(file).catch(() => null);
        if (!st) continue;
        const kept = this.kept.get(file);
        const same = kept && kept.size === st.size && Math.abs(kept.mtime - st.mtimeMs) < 2;
        if (same && kept.acid !== undefined) continue;
        const says = await wavSays(file);
        // Listened to before the "acid" chunk was read: what was heard still holds.
        this.kept.set(file, { ...(same ? kept : {}), size: st.size, mtime: st.mtimeMs, ...says });
        this.update(file);
      }
    };
    await Promise.all(Array.from({ length: HEADERS }, one));
  }

  private update(file: string): void {
    const now = this.samples.get(file);
    if (!now) return;
    const next = this.describe(file, now.folder);
    this.samples.set(file, next);
    this.changed.set(file, next);
    this.tell();
    this.save();
  }

  /** The files on the screen: they go first, with their waveform. */
  look(ids: string[]): void {
    this.inSight = ids.filter((id) => this.samples.has(id) && this.kept.get(id)?.shape === undefined && !this.failed.has(id)).slice(0, 60);
    void this.work();
  }

  /** What is known of one file, listened to now if it was not (to hear it, or for the AI). */
  async know(id: string): Promise<Sample | undefined> {
    const s = this.samples.get(id);
    if (s && (s.seconds === undefined || (worthListening(s, this.known(id)) && this.kept.get(id)?.tempo === undefined)) && !this.failed.has(id)) await this.hear(id);
    return this.samples.get(id);
  }

  private async hear(id: string): Promise<void> {
    const s = this.samples.get(id);
    if (!s) return;
    try {
      const st = await fs.promises.stat(id);
      const listen = (s.seconds ?? 0) <= LISTEN_MAX_SECONDS;
      const facts = await this.options.hear(id, listen);
      this.kept.set(id, { ...this.kept.get(id), size: st.size, mtime: st.mtimeMs, ...facts, ...(facts.tempo === undefined ? { tempo: null } : {}), ...(facts.notes === undefined ? { notes: null } : {}) });
      this.update(id);
    } catch (error) {
      this.failed.add(id);
      this.options.log?.({ type: "sample_unread", ext: path.extname(id), error: (error as Error).message });
    }
  }

  private async work(): Promise<void> {
    if (this.working) return;
    this.working = true;
    try {
      while (!this.stopped) {
        const seen = this.inSight.shift();
        if (seen !== undefined) {
          await this.hear(seen);
          continue;
        }
        if (!this.queue.length) break;
        if (this.options.busy?.()) {
          await new Promise((r) => setTimeout(r, 300));
          continue;
        }
        const id = this.queue.shift()!;
        const s = this.samples.get(id);
        if (s && !this.failed.has(id) && this.kept.get(id)?.tempo === undefined) await this.hear(id);
        if (this.queue.length % 20 === 0) this.tell();
      }
    } finally {
      this.working = false;
      this.tell();
    }
  }

  private tell(all = false): void {
    this.tellAll ||= all;
    if (this.tellTimer || this.stopped) return;
    this.tellTimer = setTimeout(() => {
      this.tellTimer = null;
      const change = this.tellAll ? this.all() : { state: this.state(), samples: [...this.changed.values()], all: false };
      this.tellAll = false;
      this.changed.clear();
      this.options.onChange(change);
    }, this.options.tellMs ?? 250);
  }

  private save(): void {
    if (this.saveTimer || this.stopped) return;
    this.saveTimer = setTimeout(() => void this.flush(), this.options.saveMs ?? 60_000);
  }
  async flush(): Promise<void> {
    if (this.saveTimer) clearTimeout(this.saveTimer);
    this.saveTimer = null;
    if (!this.started) return;
    const temp = `${this.options.file}.tmp`;
    try {
      await fs.promises.mkdir(path.dirname(temp), { recursive: true });
      await fs.promises.writeFile(temp, JSON.stringify({ version: 1, files: Object.fromEntries(this.kept) }));
      await fs.promises.rename(temp, this.options.file);
    } catch (error) {
      this.options.log?.({ type: "samples_not_saved", error: (error as Error).message });
    }
  }
  async stop(): Promise<void> {
    this.stopped = true;
    this.scan++;
    if (this.tellTimer) clearTimeout(this.tellTimer);
    await this.flush();
  }
}
