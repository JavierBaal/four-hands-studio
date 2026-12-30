/**
 * The sample browser's state in the window: the files the main process found, the filter, and the
 * sample being heard. The song's own part (dropping one into it) is in song-actions.ts.
 */
import { type Song, barTicks, bpmAt, keyAt, PPQ } from "@fourhands/core";
import { LISTENING, type Listening, NO_FILTER, NO_TUNING, type PreviewRequest, type Sample, type SampleFilter, type SamplesChange, type SamplesState, type SongPlace, type Tuning, filterSamples, previewOf, tagChoices } from "../shared/samples.js";
import type { Bridge } from "./bridge.js";

/** The 2: what was switched off while a sample without a loop kept no time (30/12/2026) starts on again. */
const LISTENING_KEY = "fh.samples.2";

function savedListening(): Listening {
  try {
    return { ...LISTENING, ...(JSON.parse(localStorage.getItem(LISTENING_KEY) ?? "{}") as Partial<Listening>) };
  } catch {
    return { ...LISTENING };
  }
}

/** Where the song is, for a sample: its tempo, key and bar at the cursor. */
export function placeInSong(song: Song, tick = song.context.cursor): SongPlace {
  return { bpm: bpmAt(song, tick), key: keyAt(song, tick), barBeats: barTicks(song.meter) / PPQ };
}

export class SamplesStore {
  state: SamplesState = { folders: [], scanning: false, pending: 0, of: 0, stars: [] };
  readonly samples = new Map<string, Sample>();
  filter: SampleFilter = NO_FILTER;
  how: Listening = savedListening();
  /** The sample chosen (its row and the panel under the list), and what was changed for it alone. */
  chosen: string | null = null;
  tuning: Tuning = NO_TUNING;
  /** The one being heard, "loading" until it sounds; `at`, 0 to 1. */
  heard: { id: string; loading: boolean; at: number } | null = null;
  problem: string | null = null;
  /** The list of folders is open. */
  editing = false;
  /** False until the folders' state came once. */
  known = false;
  version = 0;
  private filtered: { key: string; list: Sample[] } | null = null;
  private samplesVersion = 0;
  private asked = "";
  private timer: ReturnType<typeof setInterval> | null = null;
  private opened = false;
  private readonly listeners = new Set<() => void>();

  constructor(
    private readonly bridge: Bridge,
    private readonly song: () => Song,
  ) {
    bridge.onSamplesChanged((c) => this.take(c));
    bridge.onPreviewReady((r) => {
      if (this.heard?.id !== r.id) return;
      if (r.ok) this.heard = { ...this.heard, loading: false };
      else {
        this.problem = r.error;
        this.halt();
      }
      this.changed();
    });
  }

  /** The browser is on the screen: the main process looks at the folders the first time. */
  open(): void {
    if (this.opened) return;
    this.opened = true;
    void this.bridge.samples().then((c) => this.take(c));
  }

  private take(c: SamplesChange): void {
    if (c.all) this.samples.clear();
    for (const s of c.samples) this.samples.set(s.id, s);
    if (c.all) this.samplesVersion++;
    // What was found out by listening is shown in its row, but the rows do not jump under the mouse:
    // they are put in order again with the next filter, or when the folders are read.
    else if (this.filtered) this.filtered = { ...this.filtered, list: this.filtered.list.map((s) => this.samples.get(s.id) ?? s) };
    this.state = c.state;
    this.known = true;
    this.changed();
    // What was just found out of the one being heard changes how it is heard.
    if (this.heard && c.samples.some((s) => s.id === this.heard!.id)) this.again();
  }

  setFilter(change: Partial<SampleFilter>): void {
    this.filter = { ...this.filter, ...change };
    this.changed();
  }

  list(): Sample[] {
    const place = placeInSong(this.song());
    const key = JSON.stringify([this.samplesVersion, this.filter, this.filter.kind === "stars" ? this.state.stars : 0, place]);
    if (this.filtered?.key !== key) this.filtered = { key, list: filterSamples([...this.samples.values()], this.filter, new Set(this.state.stars), place) };
    return this.filtered.list;
  }

  /** Whether any sample carries tags: without them there is no filter to show. */
  get tagged(): boolean {
    if (this.taggedAt !== this.samplesVersion) {
      this.taggedAt = this.samplesVersion;
      this.anyTags = [...this.samples.values()].some((s) => s.tags?.length);
    }
    return this.anyTags;
  }
  private taggedAt = -1;
  private anyTags = false;

  tagChoices(): ReturnType<typeof tagChoices> {
    return tagChoices([...this.samples.values()], this.filter, new Set(this.state.stars), placeInSong(this.song()));
  }
  setTag(tag: string, on: boolean): void {
    const { tags } = this.filter;
    this.setFilter({ tags: on ? [...tags.filter((t) => t !== tag), tag] : tags.filter((t) => t !== tag) });
  }

  setHow(change: Partial<Listening>): void {
    this.how = { ...this.how, ...change };
    try {
      localStorage.setItem(LISTENING_KEY, JSON.stringify(this.how));
    } catch {
      // No storage: it lasts this session.
    }
    if (change.gain !== undefined) this.bridge.previewGain(Math.pow(10, change.gain / 20));
    this.again();
    this.changed();
  }
  setTuning(change: Partial<Tuning>): void {
    this.tuning = { ...this.tuning, ...change };
    this.again();
    this.changed();
  }

  choose(id: string): void {
    if (this.chosen !== id) this.tuning = NO_TUNING;
    this.chosen = id;
    this.changed();
  }

  /** Hears it; the one before goes on until this one is ready. */
  async play(id: string, tuning?: Tuning): Promise<void> {
    this.choose(id);
    if (tuning) this.tuning = tuning;
    this.problem = null;
    this.heard = { id, loading: true, at: 0 };
    this.asked = "";
    this.changed();
    // Its length and its tempo are needed to loop it on the bar.
    const s = await this.bridge.knowSample(id);
    if (s) this.samples.set(id, s);
    if (this.heard?.id !== id) return;
    if (!s) return this.fail("The file is not there");
    this.again();
    this.timer ??= setInterval(() => void this.follow(), 66);
  }
  private fail(error: string): void {
    this.problem = error;
    this.halt();
    this.changed();
  }

  request(id: string): PreviewRequest | null {
    const s = this.samples.get(id);
    return s ? previewOf(s, this.how, this.tuning, placeInSong(this.song())) : null;
  }

  /** The way it is heard changed (or the song's key did): asked for again, if it makes a difference. */
  again(): void {
    if (!this.heard) return;
    const r = this.request(this.heard.id);
    if (!r) return;
    const { gain: _, songBpm: __, ...rest } = r;
    const key = JSON.stringify(rest);
    if (key === this.asked) return;
    this.asked = key;
    void this.bridge.preview(r).then((ok) => {
      if (!ok.ok && this.heard?.id === r.id) this.fail(ok.error ?? "");
    });
  }

  private async follow(): Promise<void> {
    const h = this.heard;
    if (!h) return;
    const at = await this.bridge.previewAt();
    if (this.heard !== h || h.loading) return;
    // It ended by itself, or the engine stopped.
    if (at < 0) {
      if (h.at > 0) this.stop();
      return;
    }
    this.heard = { ...h, at };
    this.changed();
  }

  stop(): void {
    this.bridge.previewStop();
    this.halt();
    this.changed();
  }
  private halt(): void {
    this.heard = null;
    this.asked = "";
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  star(id: string, on: boolean): void {
    const stars = on ? [...new Set([...this.state.stars, id])] : this.state.stars.filter((s) => s !== id);
    this.state = { ...this.state, stars };
    this.changed();
    void this.bridge.setSampleStars(stars);
  }
  edit(on: boolean): void {
    this.editing = on;
    this.changed();
  }

  private changed(): void {
    this.version++;
    for (const l of this.listeners) l();
  }
  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };
  getVersion = (): number => this.version;
}
