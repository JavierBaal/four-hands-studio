/**
 * What Splice's own app wrote on this computer of the samples downloaded with it (30/12/2026;
 * docs/architecture.md, 4.7): tempo, key, loop or one-shot, and tags. Read from a copy of its
 * `sounds.db`, never written, and without connecting to Splice. Its format is not public: if it is
 * not as expected, there is nothing here and the samples are read like any others.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { KnownSample } from "../shared/samples.js";

/** A sample's place inside its pack library, the same wherever the library is moved: "pack/label/loops/x.wav". */
export function packPath(file: string): string | null {
  const m = /[\\/]samples[\\/]packs[\\/](.+)$/i.exec(file);
  return m ? m[1]!.replace(/\\/g, "/").toLowerCase() : null;
}

/** Where Splice's app keeps it: one for each of its accounts. */
export function spliceFiles(): string[] {
  const home = os.homedir();
  const roots = process.env.FH_SPLICE
    ? [process.env.FH_SPLICE]
    : process.platform === "win32"
      ? ["SpliceSettings", "Splice"].map((d) => path.join(process.env.LOCALAPPDATA ?? path.join(home, "AppData", "Local"), d, "users", "default"))
      : process.platform === "darwin"
        ? [path.join(home, "Library", "Application Support", "com.splice.Splice", "users", "default")]
        : [];
  return roots.flatMap((root) => {
    try {
      return fs.readdirSync(root).map((user) => path.join(root, user, "sounds.db")).filter((f) => fs.existsSync(f));
    } catch {
      return [];
    }
  });
}

const TONICS = ["c", "c#", "d", "d#", "e", "f", "f#", "g", "g#", "a", "a#", "b"];
const FLATS: Record<string, string> = { db: "c#", eb: "d#", gb: "f#", ab: "g#", bb: "a#" };

function known(row: Record<string, unknown>): KnownSample {
  const key = String(row.audio_key ?? "").toLowerCase();
  const tonic = TONICS.indexOf(FLATS[key] ?? key);
  const bpm = Number(row.bpm ?? 0);
  const chord = String(row.chord_type ?? "").toLowerCase();
  const tags = String(row.tags ?? "").split(",").map((t) => t.trim()).filter(Boolean);
  return {
    loop: row.sample_type !== "oneshot",
    ...(bpm >= 20 && bpm <= 400 ? { bpm } : {}),
    ...(tonic >= 0 ? { tonic, mode: chord.startsWith("min") ? ("minor" as const) : chord.startsWith("maj") ? ("major" as const) : null } : {}),
    tags,
  };
}

/** By `packPath`. `temp`: a folder of the app's for the copy. */
export async function readSplice(files: string[], temp: string): Promise<Map<string, KnownSample>> {
  const out = new Map<string, KnownSample>();
  const sqlite = process.getBuiltinModule("node:sqlite");
  for (const [i, file] of files.entries()) {
    const copy = path.join(temp, `splice-${process.pid}-${i}.db`);
    try {
      await fs.promises.mkdir(temp, { recursive: true });
      // A copy, so that Splice's file is not even opened by a database; with what it had not yet put in it.
      await fs.promises.copyFile(file, copy);
      await fs.promises.copyFile(`${file}-wal`, `${copy}-wal`).catch(() => {});
      const db = new sqlite.DatabaseSync(copy);
      try {
        for (const row of db.prepare("SELECT local_path, bpm, audio_key, chord_type, sample_type, tags FROM samples WHERE local_path <> ''").all()) {
          const at = packPath(String(row.local_path));
          if (at) out.set(at, known(row));
        }
      } finally {
        db.close();
      }
    } finally {
      for (const end of ["", "-wal", "-shm", "-journal"]) await fs.promises.rm(copy + end, { force: true }).catch(() => {});
    }
  }
  return out;
}
