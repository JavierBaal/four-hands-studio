// The sampler in the real app (docs/architecture.md, 4.8). Starts Electron with the engine and a clean
// home, puts a sound on the keys, works its tab with the mouse, and exports it: what comes out must be
// the sound, at its note, cut and turned as asked; the same frozen, and after closing and opening again.
// Usage: node build.mjs && FH_ENGINE=<engine> xvfb-run -a node scripts/sampler.mjs [folder for screenshots]
import { _electron as electron } from "playwright-core";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const appDir = path.join(here, "..");
const home = fs.mkdtempSync(path.join(os.tmpdir(), "fh-home-"));
const shots = process.argv[2] ? path.resolve(process.argv[2]) : null;
if (shots) fs.mkdirSync(shots, { recursive: true });
const electronPath = path.join(appDir, "..", "..", "node_modules", "electron", "dist", process.platform === "win32" ? "electron.exe" : "electron");
const env = { ...process.env, HOME: home, USERPROFILE: home, XDG_CONFIG_HOME: path.join(home, ".config"), FH_LANG: "es" };
if (!env.FH_ENGINE) {
  console.log("FH_ENGINE is needed (engine/CMakeLists.txt builds it)");
  process.exit(2);
}
const failures = [];
const check = (name, ok, detail = "") => {
  console.log(ok ? "ok  " : "FAIL", name, ok ? "" : detail);
  if (!ok) failures.push(name);
};
async function until(test, ms) {
  for (const end = Date.now() + ms; Date.now() < end; ) {
    if (await test()) return true;
    await new Promise((r) => setTimeout(r, 150));
  }
  return false;
}
const RATE = 48000;
/** Two seconds: a tone at E3 and then, from the middle, at E4. Mono, 16 bits. */
const HALF = RATE;
const hz = (note) => 440 * 2 ** ((note - 69) / 12);
const tone = path.join(home, "Tono raro.wav");
{
  const data = Buffer.alloc(HALF * 4);
  for (let i = 0; i < HALF * 2; i++) data.writeInt16LE(Math.round(9000 * Math.sin((2 * Math.PI * hz(i < HALF ? 52 : 64) * i) / RATE)), i * 2);
  const head = Buffer.alloc(44);
  head.write("RIFF", 0);
  head.writeUInt32LE(36 + data.length, 4);
  head.write("WAVEfmt ", 8);
  head.writeUInt32LE(16, 16);
  head.writeUInt16LE(1, 20);
  head.writeUInt16LE(1, 22);
  head.writeUInt32LE(RATE, 24);
  head.writeUInt32LE(RATE * 2, 28);
  head.writeUInt16LE(2, 32);
  head.writeUInt16LE(16, 34);
  head.write("data", 36);
  head.writeUInt32LE(data.length, 40);
  fs.writeFileSync(tone, Buffer.concat([head, data]));
}
/** The left side of a 24-bit WAV. */
function left(file) {
  const b = fs.readFileSync(file);
  let at = 12;
  while (b.toString("latin1", at, at + 4) !== "data") at += 8 + b.readUInt32LE(at + 4) + (b.readUInt32LE(at + 4) & 1);
  const n = Math.floor(b.readUInt32LE(at + 4) / 6);
  return Float32Array.from({ length: n }, (_, i) => b.readIntLE(at + 8 + i * 6, 3) / 8388608);
}
/** How much of a frequency there is, in a stretch in seconds. */
function amount(x, f, from, to) {
  let re = 0;
  let im = 0;
  const [a, b] = [Math.round(from * RATE), Math.round(to * RATE)];
  for (let i = a; i < b; i++) {
    re += (x[i] ?? 0) * Math.cos((2 * Math.PI * f * i) / RATE);
    im += (x[i] ?? 0) * Math.sin((2 * Math.PI * f * i) / RATE);
  }
  return (2 * Math.hypot(re, im)) / (b - a);
}
const worst = (a, b) => a.reduce((m, v, i) => Math.max(m, Math.abs(v - (b[i] ?? 0))), 0);

const errors = [];
let app;
let win;
async function open() {
  app = await electron.launch({ executablePath: electronPath, args: [".", "--no-sandbox"], cwd: appDir, env });
  win = await app.firstWindow();
  win.on("pageerror", (e) => errors.push(String(e)));
  await win.setViewportSize({ width: 1440, height: 900 }).catch(() => {});
  await win.waitForSelector(".topbar", { timeout: 30000 });
  check("the engine is ready", await until(() => win.evaluate(async () => (await window.fh.engineStatus()).state === "ready").catch(() => false), 60000));
  await win.waitForTimeout(2500);
}
async function run(commands) {
  const r = await win.evaluate((commands) => window.fh.request({ type: "run", label: "test", commands }), commands);
  if (!r.ok) check("the commands run", false, `${r.error} ${JSON.stringify(commands).slice(0, 200)}`);
  return r;
}
const song = () => win.evaluate(async () => (await window.fh.snapshot()).song);
const shot = async (name) => shots && win.screenshot({ path: path.join(shots, `${name}.png`) });
const out = path.join(home, "out");
fs.mkdirSync(out);
async function mix(name) {
  await win.evaluate(() => document.activeElement?.blur());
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
  fs.renameSync(path.join(made, wav), path.join(out, `${name}.wav`));
  return left(path.join(out, `${name}.wav`));
}

await open();
const start = await song();
// Its tracks and master effects away, 120 BPM: a beat is half a second.
await run([
  ...start.trackOrder.map((id) => ({ type: "removeTrack", id })),
  ...(start.masterInserts ?? []).map((x) => ({ type: "removeInsert", id: x.id })),
  { type: "setSongProperties", props: { tempo: 500000 } },
]);
const sound = await win.evaluate((f) => window.fh.importSound(f), tone);
check("the sound comes in, and its note is heard", sound.ok && [52, 64].includes(sound.root?.note) && sound.root.from === "heard", JSON.stringify(sound));
const made = await run([{ type: "addTrack", spec: { name: "Raro" }, sampler: { sound: { file: sound.file, name: sound.name, seconds: sound.seconds }, controls: { root: 52 }, rootFrom: "user" } }]);
const id = made.results?.[0];
check("a track plays it", made.ok, JSON.stringify(made));
await run([{ type: "updateTrack", id, changes: { volume: 1 } }, { type: "addNotes", trackId: id, notes: [{ pitch: 52, start: 0, duration: 960 * 3, velocity: 127 }, { pitch: 59, start: 960 * 6, duration: 960, velocity: 127 }] }]);
await win.locator(".thdr", { hasText: "Raro" }).locator(".tname").click();
check("its tab is there", await until(() => win.evaluate(() => !!document.querySelector(".splwave canvas")), 5000));
await win.waitForTimeout(1200);
await shot("1_teclado");

const keyboard = await mix("keyboard");
check("at its note it sounds as it is", amount(keyboard, hz(52), 0.2, 0.8) > 0.15 && amount(keyboard, hz(64), 1.1, 1.4) > 0.15, `${amount(keyboard, hz(52), 0.2, 0.8)} ${amount(keyboard, hz(64), 1.1, 1.4)}`);
check("a fifth up, it goes up a fifth", amount(keyboard, hz(59), 3.1, 3.4) > 0.15, String(amount(keyboard, hz(59), 3.1, 3.4)));

// With the mouse: Start to the middle, one undo step.
const wave = await win.locator(".splwave").boundingBox();
await win.mouse.move(wave.x + 1, wave.y + 40);
await win.mouse.down();
await win.mouse.move(wave.x + wave.width * 0.3, wave.y + 40, { steps: 5 });
await win.mouse.move(wave.x + wave.width * 0.55, wave.y + 40, { steps: 5 });
const during = (await song()).tracks[id].sampler.controls?.start ?? 0;
await win.mouse.up();
await win.waitForTimeout(400);
const placed = (await song()).tracks[id].sampler.controls.start;
check("Start is dragged: the song changes on release", during === 0 && Math.abs(placed - 55) < 2, `${during} ${placed}`);
const second = await mix("second half");
check("and only what is left sounds", amount(second, hz(64), 0.1, 0.5) > 0.15 && amount(second, hz(52), 0.1, 0.5) < 0.01);
await win.keyboard.press("Control+z");
await win.waitForTimeout(400);
check("one undo takes it back", (await song()).tracks[id].sampler.controls?.start === undefined);

// Slices, its keys and its names.
await win.getByRole("radio", { name: "Trozos" }).click();
await win.waitForTimeout(400);
await run([{ type: "setSampler", id, changes: { controls: { slices: 2 } } }]);
await win.waitForTimeout(400);
const key = await win.locator('.splk[data-pitch="49"]').boundingBox();
await win.mouse.move(key.x + key.width / 2, key.y + key.height - 8);
await win.mouse.down();
await win.waitForTimeout(200);
check("a key held lights up", await win.evaluate(() => !!document.querySelector('.splk.dn[data-pitch="49"]')));
await shot("2_trozos");
await win.mouse.up();
const notes = Object.values((await song()).notes).filter((n) => n.trackId === id);
await run([{ type: "updateNotes", changes: [{ id: notes[0].id, pitch: 49 }, { id: notes[1].id, pitch: 48 }] }]);
const slices = await mix("slices");
check("each key plays its slice", amount(slices, hz(64), 0.1, 0.9) > 0.15 && amount(slices, hz(52), 3.1, 3.4) > 0.15);
await win.getByRole("button", { name: "Al revés" }).click();
await win.waitForTimeout(400);
const back = await mix("backwards");
check("backwards, the first is the last", amount(back, hz(52), 0.1, 0.9) > 0.15 && amount(back, hz(64), 3.1, 3.4) > 0.15);
await win.getByRole("button", { name: "Al revés" }).click();

// The loop holds longer than the sound lasts.
await win.getByRole("radio", { name: "Bucle" }).click();
await run([{ type: "setSampler", id, changes: { controls: { position: 10, size: 300 } } }, { type: "updateNotes", changes: [{ id: notes[0].id, pitch: 52, duration: 960 * 8 }] }, { type: "deleteNotes", ids: [notes[1].id] }]);
await win.waitForTimeout(500);
await shot("3_bucle");
const loop = await mix("loop");
check("the loop holds for as long as its note", [0.5, 1.7, 2.9, 3.7].every((t) => amount(loop, hz(52), t, t + 0.2) > 0.15));

// Frozen, the same. Its tab then only shows.
await win.evaluate(() => {
  const h = [...document.querySelectorAll(".thdr")].find((x) => x.textContent.includes("Raro"));
  h.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 60, clientY: 200, button: 2 }));
});
await until(() => win.evaluate(() => !!document.querySelector(".menu")), 3000);
await win.evaluate(() => [...document.querySelectorAll(".menu button")].find((x) => x.textContent.trim().startsWith("Congelar pista"))?.click());
check("it freezes", await until(async () => !!(await song()).tracks[id].frozen, 60000));
const frozen = await mix("frozen");
// An export lets a note ring after the song's end, and cuts what is audio: up to there.
const upTo = 4 * RATE;
check("frozen, it sounds the same", worst(loop.slice(0, upTo), frozen) < 2e-5, String(worst(loop.slice(0, upTo), frozen)));
await win.keyboard.press("Control+z");
await until(async () => !(await song()).tracks[id].frozen, 5000);

// Closed and opened again.
await win.keyboard.press("Control+s");
await win.waitForTimeout(1500);
await app.close();
await open();
const kept = (await song()).tracks[id];
check("opened again, it has everything", kept?.sampler?.mode === "loop" && kept.sampler.controls.size === 300, JSON.stringify(kept?.sampler));
await win.waitForTimeout(1500);
const again = await mix("again");
check("and sounds the same", again.length > 0 && worst(loop, again) < 2e-5, String(worst(loop, again)));

// Its file gone: it says so, and an export goes on without it.
const audio = [path.join(home, "Documents", "Four Hands", "Audio"), path.join(home, "Four Hands", "Audio")].find((d) => fs.existsSync(d));
await app.close();
fs.rmSync(path.join(audio, sound.file));
await open();
await win.locator(".thdr", { hasText: "Raro" }).locator(".tname").click();
check("without its file it says so", await until(() => win.evaluate(() => /No encuentro el archivo/.test(document.querySelector(".spl")?.textContent ?? "")), 8000));
await shot("4_sin_archivo");
await app.close();

check("no errors in the window", errors.length === 0, errors.join("\n"));
fs.rmSync(home, { recursive: true, force: true });
console.log(failures.length ? `${failures.length} FAILED` : "All good");
process.exit(failures.length ? 1 : 0);
