// The user's AI working the app as the user does (docs/mcp.md, 7.1): the real Electron app with the
// engine, the packed bridge and a real MCP client, as Claude Desktop does. Plays, moves the view,
// freezes, undoes, brings files in, uses references, changes settings, and opens and saves songs.
// Usage: npm run build:bridge && npm run build -w @fourhands/desktop &&
//   FH_ENGINE=<engine> FH_TEST_VST3=<folder of the test synth> xvfb-run -a node scripts/mando.mjs
import { _electron as electron } from "playwright-core";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const appDir = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const repo = path.join(appDir, "..", "..");
const home = fs.mkdtempSync(path.join(os.tmpdir(), "fh-mando-"));
const electronPath = path.join(repo, "node_modules", "electron", "dist", process.platform === "win32" ? "electron.exe" : "electron");
const env = { ...process.env, HOME: home, USERPROFILE: home, APPDATA: path.join(home, "AppData"), XDG_CONFIG_HOME: path.join(home, ".config"), FH_LANG: "es" };
if (!env.FH_ENGINE || !env.FH_TEST_VST3) {
  console.log("FH_ENGINE and FH_TEST_VST3 are needed (engine/CMakeLists.txt builds both)");
  process.exit(2);
}
const plugins = path.join(home, "mis plugins");
fs.cpSync(env.FH_TEST_VST3, plugins, { recursive: true });
/** One second of a tone, 16 bits. */
const wav = path.join(home, "tono.wav");
{
  const n = 48000 * 4;
  const b = Buffer.alloc(44 + n * 2);
  b.write("RIFF", 0), b.writeUInt32LE(36 + n * 2, 4), b.write("WAVEfmt ", 8), b.writeUInt32LE(16, 16), b.writeUInt16LE(1, 20), b.writeUInt16LE(1, 22);
  b.writeUInt32LE(48000, 24), b.writeUInt32LE(96000, 28), b.writeUInt16LE(2, 32), b.writeUInt16LE(16, 34), b.write("data", 36), b.writeUInt32LE(n * 2, 40);
  for (let i = 0; i < n; i++) b.writeInt16LE(Math.round(9000 * Math.sin((i * 2 * Math.PI * 220) / 48000)), 44 + i * 2);
  fs.writeFileSync(wav, b);
}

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

const app = await electron.launch({ executablePath: electronPath, args: [".", "--no-sandbox"], cwd: appDir, env });
const win = await app.firstWindow();
await win.setViewportSize({ width: 1440, height: 900 }).catch(() => {});
const errors = [];
win.on("pageerror", (e) => errors.push(String(e)));
await win.waitForSelector(".topbar", { timeout: 30000 });
check("the engine is ready", await until(() => win.evaluate(async () => (await window.fh.engineStatus()).state === "ready").catch(() => false), 60000));
const transport = new StdioClientTransport({ command: process.execPath, args: [path.join(repo, "packages", "bridge", "dist", "pkg", "server", "index.mjs")], env, stderr: "pipe" });
const client = new Client({ name: "claude-ai", version: "e2e" });
await client.connect(transport);
const call = async (name, args = {}) => {
  const r = await client.callTool({ name, arguments: args }, undefined, { timeout: 300000 });
  return { ok: !r.isError, text: r.content?.map((c) => c.text).join("\n") ?? "" };
};
const song = () => win.evaluate(async () => (await window.fh.snapshot()).song);
const has = (selector) => win.evaluate((s) => !!document.querySelector(s), selector);
const said = (r) => `${r.ok ? "" : "(error) "}${r.text}`;
await win.waitForTimeout(2500);

// --- Settings
let r = await call("get_settings");
check("get_settings reads them all", r.ok && /Audio output: .*\n.*devices/.test(r.text) && /Protection against cuts: medium/.test(r.text) && /Skills: .*four-hands-basics on/.test(r.text) && /Opinions: direct/.test(r.text), said(r));
await call("set_view", { open: "settings ai" });
check("it opens the settings where it says", await until(() => has('.settings[data-section="ai"]'), 3000));
r = await call("change_settings", { protection: "high", opinions: "gentle", skills_off: ["jury"], user_name: "Fran", output_device: "no existe" });
check("it changes several, and says what it could not", r.ok && /Changed: .*protection high.*skill jury off.*opinions gentle/.test(r.text) && /Not changed: .*no device 'no existe'/.test(r.text), said(r));
check("the open panel shows it", await until(() => win.evaluate(() => { const s = document.querySelector('.skill[data-skill="jury"] input'); return !!s && !s.checked; }), 3000));
r = await call("get_settings");
check("and they stay", /cuts: high/.test(r.text) && /jury off/.test(r.text) && /Opinions: gentle/.test(r.text) && /name: Fran/.test(r.text), said(r));
await call("set_view", { open: "nothing" });
check("it closes the windows", await until(async () => !(await has(".settings")), 3000));
r = await call("change_settings", { add_plugin_folder: plugins, scan_plugins: true });
check("it adds a plugin folder and looks for them", r.ok && /plugins found/.test(r.text) && !/ 0 plugins/.test(r.text), said(r));
r = await call("change_settings", { favorite: ["Four Hands Test Synth"], hide: ["Nada"] });
check("favourites by name", r.ok && /favourites: Four Hands Test Synth/.test(r.text) && /there is no 'Nada'/.test(r.text), said(r));

// --- The view
const first = await song();
r = await call("set_view", { track: first.trackOrder[1], select: "1-8", show: "5-8", main: "console", side: "sounds", grid: "1/16", cursor: "5.1" });
await win.waitForTimeout(600);
let now = await song();
check("the track, the selection and the cursor are where it says", r.ok && now.context.activeTrackId === first.trackOrder[1] && now.context.cursor === 4 * 3840, said(r));
check("the console is in sight", await until(() => has(".cstrip, .console"), 3000));
r = await call("set_view", { main: "piano_roll", show: "9-12" });
await win.waitForTimeout(700);
r = await call("get_user_context");
check("the bars it shows fill the piano roll", /Visible in the piano roll: c\. 9–1[23]/.test(r.text), said(r));

// --- Playing
r = await call("playback", { action: "play", from: "1.1", loop: "1-4", metronome: true });
check("it plays", r.ok && /^Playing · cursor 1\.1 · loop 1\.1–5\.1 · metronome on/.test(r.text), said(r));
await win.waitForTimeout(1500);
r = await call("playback", { action: "stop", loop: "off", metronome: false });
check("it stops", r.ok && /^Stopped .*no loop · metronome off/.test(r.text), said(r));
r = await call("get_levels");
check("and what it played was measured", r.ok, said(r));

// --- Freezing, with the plugin it found
const id = first.trackOrder[0];
let iv = /i\d+/.exec((await call("begin_intervention", { description: "Un sinte", base_revision: `r${(await song()).revision}` })).text)[0];
r = await call("update_track", { intervention_id: iv, track: id, sound: "plugin / Four Hands Test Synth" });
check("the track plays through the plugin", r.ok, said(r));
await call("end_intervention", { intervention_id: iv });
r = await call("freeze_tracks", { action: "freeze", tracks: [id] });
check("it freezes the track", r.ok && !!(await song()).tracks[id].frozen, said(r));
check("the window shows it frozen", await until(() => has(".thdr .frz"), 3000));
r = await call("freeze_tracks", { action: "unfreeze", tracks: [id] });
check("it unfreezes it", r.ok && !(await song()).tracks[id].frozen, said(r));
r = await call("undo", { action: "undo", steps: 2 });
check("undo takes both back, one by one", r.ok && /2 steps: undid «descongelar .*undid «congelar /.test(r.text) && !(await song()).tracks[id].frozen, said(r));
r = await call("set_view", { open: `instrument ${id}` });
check("it opens the plugin's window", await until(async () => (r = await call("set_view", { open: `instrument ${id}` })).ok, 20000), said(r));

// --- Files, references and songs
r = await call("add_files", { paths: [wav], at: "3.1" });
now = await song();
const clip = Object.values(now.parts).find((p) => p.audio);
check("it brings an audio in", r.ok && clip?.start === 2 * 3840 && now.tracks[clip.trackId].kind === "audio", said(r));
// The sample browser: a loop of two bars at 120 in A, from a folder of the user's.
const packs = path.join(home, "Muestras", "Loops");
fs.mkdirSync(packs, { recursive: true });
const sample = path.join(packs, "Tono_120bpm_Amin_loop.wav");
fs.copyFileSync(wav, sample);
fs.copyFileSync(wav, path.join(packs, "Sin datos.wav"));
r = await call("find_samples");
check("with no folder it says where to choose one", !r.ok && /add_sample_folder/.test(r.text), said(r));
r = await call("change_settings", { add_sample_folder: path.join(home, "Muestras") });
check("it adds a sample folder", r.ok, said(r));
check("it finds what is in it, with its tempo and key", await until(async () => (r = await call("find_samples", { search: "tono" })).ok && /Tono_120bpm_Amin_loop · loop · 120 BPM.* · A minor.* · 4 s · /.test(r.text), 8000), said(r));
check("and listens to the one that does not say them", await until(async () => !/still to be listened/.test((r = await call("find_samples", { search: "sin datos" })).text) && /Sin datos · .*\d s · /.test(r.text), 15000), said(r));
await call("playback", { action: "play", from: "1.1" });
r = await call("preview_sample", { sample, loop: true, with_song: true });
// Its place moves only where there is an audio output (not in a container).
const device = await win.evaluate(async () => !!(await window.fh.outputs())?.device);
if (!device) console.log("     (no audio output here: that the sample advances is not checked)");
check("it plays one over the song", r.ok && /The user hears Tono/.test(r.text) && (!device || await until(async () => (await win.evaluate(() => window.fh.previewAt())) >= 0, 3000)), said(r));
check("the browser shows it", await win.evaluate(() => document.querySelector(".smphead b")?.textContent === "Tono_120bpm_Amin_loop"));
if (process.env.FH_SHOT) await win.screenshot({ path: process.env.FH_SHOT });
r = await call("preview_sample", { stop: true });
check("and stops it", r.ok && (await until(async () => (await win.evaluate(() => window.fh.previewAt())) < 0, 3000)), said(r));
await call("playback", { action: "stop" });
r = await call("use_sample", { sample, at: "5.1", semitones: 2 });
now = await song();
const put = Object.values(now.parts).find((p) => p.audio && p.start === 4 * 3840);
check("it puts it in the song, at its tempo and in its key", r.ok && put?.audio.follow === true && put.audio.toKey === true && put.audio.semitones === 2, `${said(r)} ${JSON.stringify(put)}`);
r = await call("change_settings", { star_samples: [sample] });
r = await call("find_samples", { kind: "favourites" });
check("a star, and it is among the favourites", r.ok && /★ Tono/.test(r.text), said(r));
check("the user's folder is as it was", fs.readdirSync(packs).length === 2);
r = await call("references", { action: "add", reference: wav });
check("it adds a reference", r.ok && /In use: tono/.test(r.text), said(r));
check("and listens to it", await until(async () => (r = await call("references", { action: "listen" })).ok && /what sounds now/.test(r.text), 15000), said(r));
await call("references", { action: "listen", on: false });
r = await call("song_file", { action: "save_as", path: "Prueba de mando" });
const saved = path.join(home, "Documents", "Four Hands", "Prueba de mando.fourhands");
check("it saves with a name", r.ok && /Prueba de mando/.test(r.text) && fs.existsSync(/\((.+\.fourhands)\)/.exec(r.text)?.[1] ?? saved), said(r));
r = await call("song_file", { action: "new" });
await win.waitForTimeout(800);
check("it opens a new song", r.ok && Object.keys((await song()).notes).length === 0, said(r));
r = await call("song_file", { action: "open", path: "Prueba de mando" });
await win.waitForTimeout(800);
check("and back to the one before", r.ok && Object.values((await song()).parts).some((p) => p.audio), said(r));

check("no errors in the window", errors.length === 0, errors.join(" | "));
await client.close();
await app.close();
fs.rmSync(home, { recursive: true, force: true });
console.log(failures.length ? `\n${failures.length} failed: ${failures.join("; ")}` : "\nAll good");
process.exit(failures.length ? 1 : 0);
