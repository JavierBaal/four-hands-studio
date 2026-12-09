// F2.4: exporting audio in the real app. Starts Electron with the engine and a clean home (it opens
// the demo song), exports Invasion to WAV and MP3 from File › Exportar audio… (Ctrl+E), and reads
// the files back: format, length, that they sound, the title and the artist. Then a second export
// gets a new name, and a cancelled one leaves nothing.
// Usage: node build.mjs && FH_ENGINE=<engine> xvfb-run -a node scripts/exportar.mjs [SoundFont path]
import { _electron as electron } from "playwright-core";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const appDir = path.join(here, "..");
const home = fs.mkdtempSync(path.join(os.tmpdir(), "fh-home-"));
const electronPath = path.join(appDir, "..", "..", "node_modules", "electron", "dist", process.platform === "win32" ? "electron.exe" : "electron");
const env = { ...process.env, HOME: home, USERPROFILE: home, XDG_CONFIG_HOME: path.join(home, ".config"), FH_LANG: "es" };
if (process.argv[2]) env.FH_SOUNDFONT = process.argv[2];
if (!env.FH_ENGINE) console.log("note: no FH_ENGINE, the app looks for the engine where it usually is");

const failures = [];
const check = (name, ok, detail = "") => {
  console.log(ok ? "ok  " : "FAIL", name, ok ? "" : detail);
  if (!ok) failures.push(name);
};

/** A WAV's format, length and loudness, and its INFO title and artist. */
function readWav(file) {
  const b = fs.readFileSync(file);
  const info = {};
  let at = 12;
  let fmt = null;
  let data = null;
  while (at + 8 <= b.length) {
    const id = b.toString("latin1", at, at + 4);
    const size = b.readUInt32LE(at + 4);
    if (id === "fmt ") fmt = { channels: b.readUInt16LE(at + 10), rate: b.readUInt32LE(at + 12), bits: b.readUInt16LE(at + 22) };
    if (id === "data") data = { at: at + 8, size };
    if (id === "LIST" && b.toString("latin1", at + 8, at + 12) === "INFO") {
      for (let i = at + 12; i < at + 8 + size; ) {
        const key = b.toString("latin1", i, i + 4);
        const len = b.readUInt32LE(i + 4);
        info[key] = b.toString("utf8", i + 8, i + 8 + len).replace(/\0+$/, "");
        i += 8 + len + (len & 1);
      }
    }
    at += 8 + size + (size & 1);
  }
  const step = (fmt.bits / 8) * fmt.channels;
  const frames = Math.floor(data.size / step);
  let sum = 0;
  let peak = 0;
  for (let i = 0; i < frames; i += 7) {
    const p = data.at + i * step;
    const v = fmt.bits === 16 ? b.readInt16LE(p) / 32768 : b.readIntLE(p, 3) / 8388608;
    sum += v * v;
    peak = Math.max(peak, Math.abs(v));
  }
  return { ...fmt, seconds: frames / fmt.rate, rms: Math.sqrt(sum / Math.ceil(frames / 7)), peak, title: info.INAM, artist: info.IART };
}

const app = await electron.launch({ executablePath: electronPath, args: [".", "--no-sandbox"], cwd: appDir, env });
const win = await app.firstWindow();
const errors = [];
win.on("pageerror", (e) => errors.push(String(e)));
await win.waitForSelector(".topbar", { timeout: 30000 });
// The demo's built-in sounds load in the engine (it starts for them).
const started = Date.now();
while (Date.now() - started < 60000) {
  const ready = await win.evaluate(() => document.querySelector(".topbar")?.textContent ?? "").catch(() => "");
  if (!/Arrancando|Cargando/i.test(ready)) {
    const ok = await win.evaluate(() => window.fh.engineStatus()).catch(() => null);
    if (ok?.state === "ready") break;
  }
  await win.waitForTimeout(500);
}
await win.waitForTimeout(4000);

// The window is driven from its DOM: under xvfb Electron may not paint, and clicks and waits that
// need a frame would hang.
const clickButton = (name) =>
  win.evaluate((name) => {
    const b = [...document.querySelectorAll(".expdlg button")].find((x) => x.textContent.trim() === name && !x.disabled);
    if (!b) return false;
    b.click();
    return true;
  }, name);
const stageNow = () => win.evaluate(() => document.querySelector(".expdlg")?.getAttribute("data-stage") ?? null);
async function until(test, ms) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await test()) return true;
    await new Promise((r) => setTimeout(r, 250));
  }
  return false;
}

async function exportOnce({ artist, cancel = false } = {}) {
  await win.keyboard.press("Control+e");
  if (!(await until(async () => (await stageNow()) === "choose", 5000))) return { stage: "not opened", text: "" };
  if (artist !== undefined) {
    await win.evaluate((artist) => {
      const input = document.querySelectorAll(".expdlg input")[1];
      // React listens to the native setter's input event.
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(input, artist);
      input.dispatchEvent(new Event("input", { bubbles: true }));
    }, artist);
  }
  // The engine and its sounds may still be loading: "Exportar" says so and can be pressed again.
  await until(async () => (await clickButton("Exportar")) && (await stageNow()) === "running", 30000);
  if (cancel) {
    await until(async () => (await stageNow()) === "running", 10000);
    await clickButton("Cancelar exportación");
  }
  await until(async () => ["done", "failed"].includes(await stageNow()), 300000);
  const stage = await stageNow();
  const text = await win.evaluate(() => document.querySelector(".expdlg")?.textContent ?? "");
  await win.keyboard.press("Escape");
  await until(async () => (await stageNow()) === null, 3000);
  return { stage, text };
}

const exportsDir = [path.join(home, "Documents", "Four Hands", "Exportaciones"), path.join(home, "Four Hands", "Exportaciones")];
const t0 = Date.now();
const first = await exportOnce({ artist: "Fran Barbero" });
console.log(`     first export in ${((Date.now() - t0) / 1000).toFixed(1)} s`);
check("the export ends with the files", first.stage === "done", first.text);
const dir = exportsDir.find((d) => fs.existsSync(d));
check("in Documents/Four Hands/Exportaciones", !!dir, exportsDir.join(" or "));
if (dir && first.stage === "done") {
  const files = fs.readdirSync(dir).sort();
  check("a WAV and an MP3 named after the song", JSON.stringify(files) === JSON.stringify(["Invasion.mp3", "Invasion.wav"]), files.join(", "));
  const w = readWav(path.join(dir, "Invasion.wav"));
  console.log("     wav:", JSON.stringify({ ...w, rms: +w.rms.toFixed(4), peak: +w.peak.toFixed(3) }));
  check("WAV at 48 kHz, 24 bit, stereo", w.rate === 48000 && w.bits === 24 && w.channels === 2);
  // Invasion: 1:12 and the tail.
  check("WAV as long as the song and its tail", w.seconds >= 72 && w.seconds <= 83, String(w.seconds));
  check("the WAV sounds", w.rms > 0.005 && w.peak > 0.05, `rms ${w.rms}, peak ${w.peak}`);
  check("the WAV does not clip", w.peak <= 1.0);
  check("title and artist in the WAV", w.title === "Invasion" && w.artist === "Fran Barbero", `${w.title} / ${w.artist}`);
  const mp3 = fs.readFileSync(path.join(dir, "Invasion.mp3"));
  check("an MP3 with its ID3 tag", mp3.toString("latin1", 0, 3) === "ID3" && mp3.includes(Buffer.from("Fran Barbero", "utf16le")));
  // 320 kbps: 40 KB a second.
  check("MP3 at 320 kbps", Math.abs(mp3.length / w.seconds / 40000 - 1) < 0.1, `${mp3.length} bytes`);
  check("loudness and true peak shown", /LUFS/.test(first.text) && /dBTP/.test(first.text), first.text);
  const settings = JSON.parse(fs.readFileSync(path.join(home, ".config", "Four Hands Studio", "ajustes.json"), "utf8"));
  check("your name is kept", settings.userName === "Fran Barbero", JSON.stringify(settings));

  const second = await exportOnce();
  check("a second export does not overwrite the first", second.stage === "done" && fs.existsSync(path.join(dir, "Invasion (2).wav")) && fs.existsSync(path.join(dir, "Invasion (2).mp3")), fs.readdirSync(dir).join(", "));
  const before = fs.readdirSync(dir).length;
  const cancelled = await exportOnce({ cancel: true });
  check("a cancelled export leaves nothing", cancelled.stage === "failed" && fs.readdirSync(dir).length === before, `${cancelled.stage}: ${fs.readdirSync(dir).join(", ")}`);
}

// F2.4, second part: stems (docs/audio-engine.md, 10.1). By groups (the default), then only the
// Mix bus without the mix: that one adds up to what enters the Master, and the window says so.
async function exportStems(pick) {
  await win.keyboard.press("Control+e");
  if (!(await until(async () => (await stageNow()) === "choose", 5000))) return { stage: "not opened", text: "" };
  // The window remembers Stems while the app is open: tick it only if it is not.
  await win.evaluate(() => document.querySelector(".expstembox") || [...document.querySelectorAll(".expdlg .exptop")].find((b) => b.textContent.includes("Stems"))?.click());
  await until(() => win.evaluate(() => !!document.querySelector(".expstembox")), 3000);
  if (pick) await win.evaluate(pick);
  const chosen = await win.evaluate(() => document.querySelector(".expstembox")?.textContent ?? "");
  await until(async () => (await clickButton("Exportar")) && (await stageNow()) === "running", 30000);
  await until(async () => ["done", "failed"].includes(await stageNow()), 300000);
  const stage = await stageNow();
  const text = await win.evaluate(() => document.querySelector(".expdlg")?.textContent ?? "");
  await win.keyboard.press("Escape");
  await until(async () => (await stageNow()) === null, 3000);
  return { stage, text, chosen };
}
if (dir) {
  const groups = await exportStems();
  check("stems by groups: done", groups.stage === "done", groups.text);
  const stemDir = fs.readdirSync(dir).map((f) => path.join(dir, f)).find((f) => fs.statSync(f).isDirectory() && f.endsWith(" - stems"));
  check("stems in a folder of their own", !!stemDir, fs.readdirSync(dir).join(", "));
  if (stemDir) {
    const stems = fs.readdirSync(stemDir).sort();
    console.log("     stems:", stems.join(", "));
    const mixFile = path.join(dir, `${path.basename(stemDir).replace(/ - stems$/, "")}.wav`);
    const mix = readWav(mixFile);
    const read = stems.map((f) => readWav(path.join(stemDir, f)));
    check("numbered, the groups of the demo", stems[0]?.startsWith("01 ") && stems.some((f) => /Strings\.wav$/.test(f)) && stems.some((f) => /Brass & Choir\.wav$/.test(f)) && !stems.some((f) => /Mix bus/.test(f)), stems.join(", "));
    check("every stem as long as the mix, 48 kHz, 24 bit", read.every((w) => Math.abs(w.seconds - mix.seconds) < 0.001 && w.rate === 48000 && w.bits === 24), read.map((w) => w.seconds).join(", ") + ` mix ${mix.seconds}`);
    check("every stem written sounds", read.every((w) => w.peak > 0.0001), read.map((w) => w.peak.toFixed(4)).join(", "));
    check("the window says why groups do not add up exactly", /No suman exactamente la mezcla: Mix bus/.test(groups.chosen), groups.chosen);
  }
  const before = fs.readdirSync(dir).filter((f) => f.endsWith(".wav")).length;
  const sum = await exportStems(() => {
    const click = (sel, text) => [...document.querySelectorAll(sel)].find((b) => b.textContent.trim() === text)?.click();
    click(".expdlg .explink", "Ninguna");
    click(".expdlg .explink", "Ninguno");
    [...document.querySelectorAll(".expdlg .expstem")].find((b) => b.textContent.startsWith("Mix bus"))?.click();
    [...document.querySelectorAll(".expdlg .expstem.mix")][0]?.click();
  });
  check("the Mix bus alone adds up to the mix", sum.stage === "done" && /Suman la mezcla \(diferencia −?\d/.test(sum.text), sum.text);
  const residual = Number((/diferencia (−?[\d,.]+) dB/.exec(sum.text)?.[1] ?? "0").replace("−", "-").replace(",", "."));
  check("their sum and the mix differ by less than -90 dB", residual < -90, String(residual));
  check("without the mix, no new mix file", fs.readdirSync(dir).filter((f) => f.endsWith(".wav")).length === before, fs.readdirSync(dir).join(", "));
}

// F2.4, second part (08/12/2026): Claude measures without playing, through a real MCP client.
if (dir) {
  const { Client } = await import("@modelcontextprotocol/sdk/client/index.js");
  const { StdioClientTransport } = await import("@modelcontextprotocol/sdk/client/stdio.js");
  const bridgeEntry = path.join(appDir, "..", "bridge", "dist", "pkg", "server", "index.mjs");
  const client = new Client({ name: "claude-ai", version: "e2e" });
  await client.connect(new StdioClientTransport({ command: process.execPath, args: [bridgeEntry], env, stderr: "pipe" }));
  const call = async (name, args = {}) => {
    const r = await client.callTool({ name, arguments: args });
    return { ok: !r.isError, text: r.content?.map((c) => c.text).join("\n") ?? "" };
  };
  const t1 = Date.now();
  const whole = await call("analyze_mix", { render: true, target: "streaming" });
  console.log(`     measured the song in ${((Date.now() - t1) / 1000).toFixed(1)} s`);
  const lufs = Number(/(-?\d+\.\d) LUFS integrated/.exec(whole.text)?.[1] ?? NaN);
  const exported = Number((/(−?[\d,]+)LUFS/.exec(first.text)?.[1] ?? "").replace("−", "-").replace(",", "."));
  check("Claude measures the song without playing", whole.ok && /a render without playing/.test(whole.text), whole.text.slice(0, 400));
  check("the same loudness as the export", Math.abs(lufs - exported) <= 0.2, `${lufs} against ${exported}`);
  const some = await call("analyze_mix", { render: true, bars: "9-12" });
  check("and some bars, with their own report", some.ok && /a render without playing/.test(some.text) && /in those bars/.test(some.text), some.text.slice(0, 400));
  // While the user plays, it says so and does not take the sound card.
  await win.keyboard.press("Space");
  await win.waitForTimeout(800);
  const playing = await call("analyze_mix", { render: true, bars: "1-2" });
  check("never while the user plays", !playing.ok && /The user is playing or recording/.test(playing.text), playing.text);
  await win.keyboard.press("Space");
  await win.waitForTimeout(500);

  // F2.4, second part (09/12/2026): the reference track. The demo's own export, added as a
  // reference, measures as loud as the export said; it becomes the song's; A/B switches what is
  // heard; Claude compares the mix with it.
  const refFile = path.join(dir, fs.readdirSync(dir).find((f) => /^Invasion\.wav$/.test(f)) ?? "Invasion.wav");
  const added = await win.evaluate((f) => window.fh.referenceAction({ kind: "add", path: f }), refFile);
  check("a WAV becomes a reference, measured by the engine", added.ok === true, JSON.stringify(added));
  const refState = await win.evaluate(() => window.fh.references());
  const entry = refState.library.find((r) => r.path === refFile);
  check("as loud as its export", !!entry && Math.abs(entry.lufs - exported) <= 0.2, `${entry?.lufs} against ${exported}`);
  check("and the song's active reference", refState.active === entry?.id && refState.inSong.some((r) => r.id === entry?.id), JSON.stringify(refState.inSong));
  await win.waitForTimeout(1500);
  // The strip lives in the console (F3).
  if (!(await win.evaluate(() => !!document.querySelector(".cmasterzone")))) await win.keyboard.press("F3");
  await win.waitForTimeout(800);
  const strip = await win.evaluate(() => document.querySelector(".refstrip")?.textContent ?? "");
  check("the console's Reference strip shows it", /Invasion/.test(strip) && /LUFS/.test(strip), strip);
  await win.keyboard.press("Shift+R");
  await win.waitForTimeout(400);
  const listening = (await win.evaluate(() => window.fh.references())).listening;
  await win.keyboard.press("Shift+R");
  await win.waitForTimeout(400);
  const back = (await win.evaluate(() => window.fh.references())).listening;
  check("Shift+R switches to the reference and back", listening === true && back === false, `${listening} ${back}`);
  const compared = await call("compare_reference");
  check("Claude compares the mix with it", compared.ok && /the mix against the reference «Invasion»/.test(compared.text) && /Tonal balance, both at the same loudness/.test(compared.text), compared.text.slice(0, 500));
  console.log("     " + compared.text.split("\n").slice(1, 5).join("\n     "));
  await client.close();
}

// The engine plays again after exporting.
const status = await win.evaluate(() => window.fh.engineStatus());
check("the engine is still running", status.state === "ready", JSON.stringify(status));
const log = fs.readdirSync(path.join(home, ".config", "Four Hands Studio")).find((f) => /registro|log/i.test(f));
if (log) {
  const lines = fs.readFileSync(path.join(home, ".config", "Four Hands Studio", log), "utf8").split("\n").filter((l) => l.includes('"export"'));
  console.log("     log:", lines.at(0)?.slice(0, 400));
}
check("no errors in the window", errors.length === 0, errors.join("\n"));
await app.close();
fs.rmSync(home, { recursive: true, force: true });
if (failures.length) {
  console.log(`\n${failures.length} failed`);
  process.exit(1);
}
console.log("\nexport: all ok");
