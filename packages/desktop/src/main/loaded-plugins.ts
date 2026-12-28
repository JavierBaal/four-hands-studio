/**
 * Which plugins the running engine really holds, with what the song had in them (13/12/2026).
 *
 * The song keeps what each plugin has loaded (Kontakt's instrument, EZdrummer's kit: F2.1, F2.2
 * part C) and saves it again from the engine. An engine that has just started (a crash, or a new
 * engine built with the app open) holds nothing yet: asked, it answers with an empty state. On
 * 13/12/2026 the app closed half a second after such a restart and wrote those empty states over
 * a whole song's Kontakt instruments and EZdrummer kits. So a plugin's state is only read back from
 * the engine once this engine (its generation) has loaded that very plugin and given it what the
 * song had; until then, the song keeps the state it had.
 */
export class LoadedPlugins {
  /** Instruments by slot, plugin effects by their id: the plugin and the engine's generation. */
  private slots = new Map<number, { plugin: string; generation: number }>();
  private inserts = new Map<string, { plugin: string; generation: number }>();

  /** An instrument is loaded in `slot` and holds what the song had (or the song had nothing for it). */
  slotReady(slot: number, plugin: string, generation: number): void {
    this.slots.set(slot, { plugin, generation });
  }

  /** The slot was emptied or is loading something else: its state is not the song's (yet). */
  slotGone(slot: number): void {
    this.slots.delete(slot);
  }

  /** Whether `slot` holds `plugin` with the song's state, in this engine. */
  slotHas(slot: number, plugin: string, generation: number): boolean {
    const s = this.slots.get(slot);
    return !!s && s.plugin === plugin && s.generation === generation;
  }

  insertReady(id: string, plugin: string, generation: number): void {
    this.inserts.set(id, { plugin, generation });
  }

  insertGone(id: string): void {
    this.inserts.delete(id);
  }

  /** Another song: none of its effects is loaded yet. */
  insertsGone(): void {
    this.inserts.clear();
  }

  insertHas(id: string, plugin: string, generation: number): boolean {
    const s = this.inserts.get(id);
    return !!s && s.plugin === plugin && s.generation === generation;
  }
}
