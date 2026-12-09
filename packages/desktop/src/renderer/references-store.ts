/**
 * The reference tracks as the window sees them (F2.4, second part): the main process sends their
 * state (shared/references.ts, ReferencesWindowState) and the window asks for changes.
 */
import { useSyncExternalStore } from "react";
import type { ReferencesWindowState } from "../shared/references.js";
import type { Bridge } from "./bridge.js";

export type ReferenceAction =
  | { kind: "add"; path?: string }
  | { kind: "choose" | "removeFromSong"; id: string }
  | { kind: "inSong" | "default"; id: string; on: boolean }
  | { kind: "listen" | "matched"; on: boolean };

export class ReferencesStore {
  private state: ReferencesWindowState | null = null;
  private readonly listeners = new Set<() => void>();

  constructor(private readonly bridge: Bridge) {
    void bridge.references().then((s) => this.set(s));
    bridge.onReferencesChanged((s) => this.set(s));
  }

  private set(state: ReferencesWindowState): void {
    this.state = state;
    for (const l of this.listeners) l();
  }

  get current(): ReferencesWindowState | null {
    return this.state;
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  act(action: ReferenceAction): Promise<{ ok: boolean; error?: string; cancelled?: boolean }> {
    return this.bridge.referenceAction(action);
  }

  /** A/B: Shift+R and the "Ref" buttons. */
  toggleListening(): boolean {
    if (!this.state?.active) return false;
    void this.act({ kind: "listen", on: !this.state.listening });
    return true;
  }
}

export function useReferences(store: ReferencesStore): ReferencesWindowState | null {
  return useSyncExternalStore(store.subscribe, () => store.current);
}
