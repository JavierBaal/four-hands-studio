import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { AudioLibrary, type ImportJob } from "./audio-library.js";

const dirs: string[] = [];
function temp(): string {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), "fh-audio-"));
  dirs.push(d);
  return d;
}
afterEach(() => {
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

/** A stand-in for the engine: writes the WAV (when asked) and a waveform, and says 3 s at 48 kHz. */
function fakeEngine(calls: { source: string; wav: string }[], ok = true): ImportJob {
  return async (source, wav, peaks, progress) => {
    calls.push({ source, wav });
    progress(0.5);
    if (!ok) return { ok: false, error: "No es audio", seconds: 0, rate: 0, channels: 0 };
    if (wav) fs.writeFileSync(wav, "decoded");
    fs.writeFileSync(peaks, Buffer.from([0, 128, 255]));
    return { ok: true, seconds: 3, rate: 48000, channels: 2 };
  };
}

describe("the audio folder (ESTUDIO_PISTAS_AUDIO.md, 3.3)", () => {
  it("copies a WAV as it is and asks the engine only for its waveform; decodes an MP3 into a WAV", async () => {
    const src = temp();
    const calls: { source: string; wav: string }[] = [];
    const lib = new AudioLibrary(path.join(temp(), "Audio"), fakeEngine(calls));
    fs.writeFileSync(path.join(src, "Voz.wav"), "RIFF voz");
    fs.writeFileSync(path.join(src, "Estribillo.mp3"), "ID3 estribillo");
    const wav = await lib.add(path.join(src, "Voz.wav"));
    const mp3 = await lib.add(path.join(src, "Estribillo.mp3"));
    expect(wav).toMatchObject({ ok: true, name: "Voz.wav", length: 3, rate: 48000 });
    expect(mp3).toMatchObject({ ok: true, name: "Estribillo.mp3", length: 3 });
    if (!wav.ok || !mp3.ok) throw new Error();
    expect(wav.file).toMatch(/^[0-9a-f]{16}\.wav$/);
    expect(fs.readFileSync(lib.wavPath(wav.file), "utf8")).toBe("RIFF voz");
    expect(fs.readFileSync(lib.wavPath(mp3.file), "utf8")).toBe("decoded");
    expect(calls.map((c) => [path.basename(c.source), c.wav === "" ? "" : "wav"])).toEqual([
      [wav.file, ""],
      ["Estribillo.mp3", "wav"],
    ]);
    expect([...(await lib.peaks(wav.file))!]).toEqual([0, 128, 255]);
  });

  it("the same content is kept once: added again (with another name), the engine is not asked", async () => {
    const src = temp();
    const calls: { source: string; wav: string }[] = [];
    const lib = new AudioLibrary(path.join(temp(), "Audio"), fakeEngine(calls));
    fs.writeFileSync(path.join(src, "a.mp3"), "same");
    fs.writeFileSync(path.join(src, "copia de a.mp3"), "same");
    const one = await lib.add(path.join(src, "a.mp3"));
    const two = await lib.add(path.join(src, "copia de a.mp3"));
    expect(one.ok && two.ok && one.file === two.file).toBe(true);
    expect(two).toMatchObject({ name: "copia de a.mp3", length: 3 });
    expect(calls).toHaveLength(1);
  });

  it("a file the engine cannot read is reported and leaves nothing behind", async () => {
    const src = temp();
    const dir = path.join(temp(), "Audio");
    const lib = new AudioLibrary(dir, fakeEngine([], false));
    fs.writeFileSync(path.join(src, "roto.wav"), "nada");
    expect(await lib.add(path.join(src, "roto.wav"))).toEqual({ ok: false, name: "roto.wav", error: "No es audio" });
    expect(fs.readdirSync(dir)).toEqual([]);
    expect(await lib.peaks("../../etc.wav")).toBeNull();
  });
});
