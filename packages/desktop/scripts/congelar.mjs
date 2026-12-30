// Freezing tracks in the real app (docs/audio-engine.md, 21). Starts Electron with the engine and a
// clean home, puts the test synth on a track of the demo song with an effect and an automation, and
// exports it: as it is, frozen, frozen without its effects and unfrozen. The files must be the same.
// Usage: node build.mjs && FH_ENGINE=<engine> FH_TEST_VST3=<folder of the test synth> xvfb-run -a node scripts/congelar.mjs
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
const vst3 = process.env.FH_TEST_VST3;
if (!env.FH_ENGINE || !vst3) {
  console.log("FH_ENGINE and FH_TEST_VST3 are needed (engine/CMakeLists.txt builds both)");
  process.exit(2);
}
// The engine looks for plugins in the user's folder.
fs.cpSync(vst3, path.join(home, ".vst3"), { recursive: true });

const failures = [];
const check = (name, ok, detail = "") => {
  console.log(ok ? "ok  " : "FAIL", name, ok ? "" : detail);
  if (!ok) failures.push(name);
};
async function until(test, ms) {
  for (const end = Date.now() + ms; Date.now() < end; ) {
    if (await test()) return true;
    await new Promise((r) => setTimeout(r, 200));
  }
  return false;
}
/** A 24-bit WAV's samples. */
function samples(file) {
  const b = fs.readFileSync(file);
  let at = 12;
  while (b.toString("latin1", at, at + 4) !== "data") at += 8 + b.readUInt32LE(at + 4) + (b.readUInt32LE(at + 4) & 1);
  const n = Math.floor(b.readUInt32LE(at + 4) / 3);
  return Float32Array.from({ length: n }, (_, i) => b.readIntLE(at + 8 + i * 3, 3) / 8388608);
}
const peakOf = (x) => x.reduce((m, v) => Math.max(m, Math.abs(v)), 0);
/**
 * The largest difference up to the end of the song: there an export cuts what is audio, as it cuts
 * any clip, and lets the notes ring. `late`: how
 * many samples `a` starts after `b`: an export begins with what its plugins are late, and a frozen
 * track's are not there any more.
 */
const worst = (a, b, late = 0) => {
  let most = 0;
  for (let i = 0; i + late * 2 < Math.min(a.length, SONG) && i < b.length; i++) most = Math.max(most, Math.abs(a[i + late * 2] - b[i]));
  return most;
};
/** Bars 1 to 42 of Invasion, in samples of both sides. */
const SONG = 72 * 48000 * 2;
/** The limiter's look-ahead, the only late thing on the track. */
const LIMITER = 245;

const app = await electron.launch({ executablePath: electronPath, args: [".", "--no-sandbox"], cwd: appDir, env });
const win = await app.firstWindow();
const errors = [];
win.on("pageerror", (e) => errors.push(String(e)));
await win.waitForSelector(".topbar", { timeout: 30000 });
check("the engine is ready", await until(() => win.evaluate(async () => (await window.fh.engineStatus()).state === "ready").catch(() => false), 60000));
await win.waitForTimeout(3000);
const found = await win.evaluate(() => window.fh.enginePlugins(true));
const synth = (Array.isArray(found) ? found : (found.plugins ?? [])).find((p) => p.instrument);
check("the test synth is found", !!synth, JSON.stringify(found).slice(0, 400));

const run = (commands) => win.evaluate((commands) => window.fh.request({ type: "run", label: "test", commands }), commands);
const song = () => win.evaluate(async () => (await window.fh.snapshot()).song);
const start = await song();
const id = start.trackOrder[0];
const at = (await run([
  ...start.trackOrder.slice(1).map((t) => ({ type: "updateTrack", id: t, changes: { mute: true } })),
  { type: "updateTrack", id, changes: { output: "plugin", plugin: { id: synth.id, name: synth.name }, pan: -0.3, mute: false } },
  { type: "addInsert", target: id, spec: { kind: "compressor", params: { threshold: -30, ratio: 6 } } },
  { type: "addInsert", target: id, spec: { kind: "limiter", params: { ceiling: -9 } } },
  { type: "setAutomation", owner: id, key: "vol", points: [{ tick: 0, value: -12 }, { tick: 30000, value: 0 }] },
  { type: "setAutomation", owner: id, key: "inst:#0", points: [{ tick: 0, value: 0.2 }, { tick: 20000, value: 0.9 }] },
])).ok;
check("the track plays the synth, with effects and automation", at);

const menu = async (label) => {
  await win.evaluate(() => {
    const h = document.querySelector(".thdr");
    h.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 60, clientY: 200, button: 2 }));
  });
  await until(() => win.evaluate(() => !!document.querySelector(".menu")), 3000);
  return win.evaluate((label) => {
    const b = [...document.querySelectorAll(".menu button")].find((x) => x.textContent.trim().startsWith(label));
    b?.click();
    return !!b;
  }, label);
};
const loaded = () => until(() => win.evaluate(() => !!document.querySelector(".thdr .plugb:not(.frz):not(:disabled)")), 30000);

const dir = path.join(home, "out");
fs.mkdirSync(dir);
async function mix(name) {
  await win.keyboard.press("Control+e");
  const stage = () => win.evaluate(() => document.querySelector(".expdlg")?.getAttribute("data-stage") ?? null);
  await until(async () => (await stage()) === "choose", 5000);
  const click = (text) => win.evaluate((text) => [...document.querySelectorAll(".expdlg button")].find((x) => x.textContent.trim() === text && !x.disabled)?.click(), text);
  await until(async () => (await click("Exportar"), (await stage()) !== "choose"), 30000);
  await until(async () => ["done", "failed"].includes(await stage()), 200000);
  const text = await win.evaluate(() => document.querySelector(".expdlg")?.textContent ?? "");
  await win.keyboard.press("Escape");
  await until(async () => (await stage()) === null, 3000);
  const made = [path.join(home, "Documents", "Four Hands", "Exportaciones"), path.join(home, "Four Hands", "Exportaciones")].find((d) => fs.existsSync(d));
  const wav = made && fs.readdirSync(made).find((f) => f.endsWith(".wav"));
  if (!wav) return console.log("     no file:", text), new Float32Array();
  fs.renameSync(path.join(made, wav), path.join(dir, `${name}.wav`));
  return samples(path.join(dir, `${name}.wav`));
}

check("its plugin loads", await loaded());
await win.waitForTimeout(1500);
const live = await mix("live");
const again = await mix("again");
console.log(`     peak ${peakOf(live).toFixed(3)}; the same export twice differs by ${worst(live, again)}`);
check("the track sounds", peakOf(live) > 0.02);
// The test synth starts its waves wherever they were left: never the same twice, by this much.
const same = worst(live, again) * 1.5 + 2e-5;

const frozenNow = async () => (await song()).tracks[id].frozen;
const t0 = Date.now();
check("«Congelar pista» is in its menu", await menu("Congelar pista"));
check("it freezes", await until(async () => !!(await frozenNow()), 200000), await win.evaluate(() => document.querySelector(".notice")?.textContent ?? ""));
console.log(`     frozen in ${((Date.now() - t0) / 1000).toFixed(1)} s:`, JSON.stringify(await frozenNow()));
await win.waitForTimeout(800);
check("its header says so", /Congelada con sus efectos/.test(await win.evaluate(() => document.querySelector(".thdr").textContent)));
const audio = [path.join(home, "Documents", "Four Hands", "Audio"), path.join(home, "Four Hands", "Audio")].find((d) => fs.existsSync(d));
check("its audio and its waveform are in the audio folder", !!audio && [".wav", ".peaks"].every((x) => fs.readdirSync(audio).some((f) => f.endsWith(x))), audio ?? "no folder");
const frozen = await mix("frozen");
console.log(`     frozen against live: ${worst(live, frozen, LIMITER)}`);
check("frozen, it sounds the same", frozen.length > 0 && worst(live, frozen, LIMITER) <= same, String(worst(live, frozen, LIMITER)));
const refused = await run([{ type: "addNotes", trackId: id, notes: [{ pitch: 60, start: 0, duration: 100, velocity: 90 }] }]);
check("its notes cannot change", !refused.ok && /is frozen/.test(refused.error));

await win.evaluate(() => document.querySelector(".thdr .frz").click());
check("a click on the snowflake unfreezes it", await until(async () => !(await frozenNow()), 5000));
check("its plugin comes back", await loaded());
await win.waitForTimeout(1500);
const back = await mix("back");
check("and sounds as before", worst(live, back) <= same, String(worst(live, back)));

// Several, with the effects left out.
await menu("Congelar varias");
await until(() => win.evaluate(() => !!document.querySelector(".frzdlg")), 3000);
await win.evaluate(() => {
  const box = document.querySelector(".frzlist input");
  if (!box.checked) box.click();
  document.querySelector(".frzfx input").click();
});
await win.waitForTimeout(200);
await win.evaluate(() => document.querySelector(".frzdlg .pri").click());
check("frozen with its effects out", (await until(async () => !!(await frozenNow()), 200000)) && !(await frozenNow()).effects);
await win.waitForTimeout(800);
const out = await mix("effects out");
console.log(`     effects out against live: ${worst(live, out)}`);
check("it sounds the same, its effects playing after it", worst(live, out) <= same, String(worst(live, out)));

check("«Convertir en pista de audio» is in its menu", await menu("Convertir en pista de audio"));
check("there is an audio track under it, and the frozen one is muted", await until(async () => {
  const s = await song();
  const copy = s.tracks[s.trackOrder[1]];
  return copy.kind === "audio" && s.tracks[id].mute && !!s.tracks[id].frozen;
}, 5000));
await win.waitForTimeout(1000);
const converted = await mix("converted");
console.log(`     the audio track against live: ${worst(live, converted)}`);
check("it sounds the same", worst(live, converted) <= same, String(worst(live, converted)));

check("no errors in the window", errors.length === 0, errors.join(" | "));
await app.close();
if (process.env.FH_KEEP) console.log("kept in", home);
else fs.rmSync(home, { recursive: true, force: true });
console.log(failures.length ? `\n${failures.length} failed: ${failures.join("; ")}` : "\nAll good");
process.exit(failures.length ? 1 : 0);
