/**
 * The harness's reference tracks (`?ref=on | ab | empty | lista`), for screenshots and the
 * interaction tests: the data of the sketch approved on 09/12/2026.
 */
import type { ReferencesWindowState } from "../shared/references.js";

export function harnessReferenceSeed(): { library: ReferencesWindowState["library"]; inSong: string[]; active: string | null; listening: boolean } {
  const mode = new URLSearchParams(location.search).get("ref");
  const library: ReferencesWindowState["library"] = [
    { id: "r1", name: "Referencia orquestal", path: "D:\\Música\\Referencias\\Referencia orquestal.wav", lufs: -11.8, range: 9.4, truePeak: -0.6, byDefault: true, missing: false },
    { id: "r2", name: "Tráiler épico", path: "D:\\Música\\Referencias\\Trailer epico.mp3", lufs: -8.9, range: 5.1, truePeak: -0.2, byDefault: false, missing: false },
    { id: "r3", name: "Piano íntimo", path: "D:\\Música\\Referencias\\Piano intimo.flac", lufs: -17.3, range: 11.2, truePeak: -1.9, byDefault: false, missing: false },
    { id: "r4", name: "Cuerdas lentas", path: "E:\\Antiguo\\Cuerdas lentas.wav", lufs: -15.6, range: 12.8, truePeak: -1.2, byDefault: false, missing: true },
  ];
  if (!mode || mode === "empty") return { library: mode ? library : [], inSong: [], active: null, listening: false };
  return { library, inSong: ["r1", "r2"], active: "r1", listening: mode === "ab" };
}
