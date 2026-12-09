/**
 * The user's reference library on disk (F2.4, second part; ESTUDIO_MEZCLA_MASTER.md, R2):
 * `references.json` in the app's data folder, shared by every song. Paths and measurements only:
 * the audio stays where the user keeps it. Written whole and atomically, as libraries.json.
 */
import fs from "node:fs";
import path from "node:path";
import { EMPTY_REFERENCES, type ReferenceEntry, type ReferenceLibrary, cleanReferences } from "../shared/references.js";

export class ReferenceLibraryFile {
  private library: ReferenceLibrary | null = null;
  private readonly listeners = new Set<(library: ReferenceLibrary) => void>();

  constructor(private readonly file: string) {}

  read(): ReferenceLibrary {
    if (!this.library) {
      try {
        this.library = cleanReferences(JSON.parse(fs.readFileSync(this.file, "utf8")));
      } catch {
        this.library = structuredClone(EMPTY_REFERENCES);
      }
    }
    return this.library;
  }

  get(id: string): ReferenceEntry | undefined {
    return this.read().references.find((r) => r.id === id);
  }

  /** The same file already in the library (adding it twice gives the same reference). */
  byPath(file: string): ReferenceEntry | undefined {
    const norm = (p: string) => path.normalize(p).toLowerCase();
    return this.read().references.find((r) => norm(r.path) === norm(file));
  }

  /** Adds or replaces (by id). */
  put(entry: ReferenceEntry): void {
    const references = this.read().references.filter((r) => r.id !== entry.id);
    references.push(entry);
    references.sort((a, b) => a.name.localeCompare(b.name));
    this.write({ references });
  }

  update(id: string, changes: Partial<Pick<ReferenceEntry, "name" | "byDefault" | "path">>): ReferenceEntry | null {
    const entry = this.get(id);
    if (!entry) return null;
    const next = { ...entry, ...changes };
    this.put(next);
    return next;
  }

  remove(id: string): void {
    this.write({ references: this.read().references.filter((r) => r.id !== id) });
  }

  onChange(listener: (library: ReferenceLibrary) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private write(library: ReferenceLibrary): void {
    this.library = library;
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    const tmp = `${this.file}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify({ format: "fourhands-references", version: 1, ...library }));
    fs.renameSync(tmp, this.file);
    for (const l of this.listeners) l(library);
  }
}
