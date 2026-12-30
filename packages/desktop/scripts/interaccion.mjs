// Interface tests of the piano roll gestures (docs/piano-roll.md), in a real browser against the
// harness. Usage: node build.mjs --harness && node scripts/interaccion.mjs [chromium path]
import { chromium } from "playwright-core";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.join(here, "..", "dist", "harness");
const executablePath = process.argv[2] ?? process.env.FH_CHROMIUM ?? undefined;
const types = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".json": "application/json", ".mid": "audio/midi", ".woff2": "font/woff2" };
const server = http.createServer((req, res) => {
  const p = path.join(root, decodeURIComponent(new URL(req.url, "http://x").pathname));
  if (!fs.existsSync(p) || fs.statSync(p).isDirectory()) return res.writeHead(404).end();
  res.writeHead(200, { "content-type": types[path.extname(p)] ?? "application/octet-stream" });
  fs.createReadStream(p).pipe(res);
}).listen(0);
const port = server.address().port;
const browser = await chromium.launch(executablePath ? { executablePath } : {});
const page = await browser.newPage({ viewport: { width: 1440, height: 1100 } }); // H3.2 and interfaz 2: the arrangement grew (volume, pan and sound in the headers); pitch 57 must stay in sight.
const errors = [];
page.on("pageerror", (e) => errors.push(String(e)));

const BAR = 3840;
// Organ (t1), bars 1–8, 0.025 px per tick (96 px per bar), rows from pitch 84 down.
const view = { startTick: 0, pxPerTick: 0.025, scrollY: (127 - 84) * 15 };
await page.goto(`http://localhost:${port}/index.html?view=${encodeURIComponent(JSON.stringify(view))}`);
await page.waitForFunction(() => window.fhReady && window.fhTest);
await page.waitForTimeout(300);
const grid = await page.locator(".pgrid canvas:not(.playhead-layer)").boundingBox();
const vel = await page.locator(".vlane canvas").boundingBox();
const bars = await page.locator(".rrow.bars").boundingBox();
const X = (tick) => grid.x + (tick - view.startTick) * view.pxPerTick;
const Y = (pitch) => grid.y + (127 - pitch) * 15 - view.scrollY + 7;
const song = () => page.evaluate(() => JSON.parse(JSON.stringify(window.fhTest.replica.song)));
const lastLabel = () => page.evaluate(() => window.fhTest.replica.history.at(-1)?.label ?? null);
const settle = () => page.waitForTimeout(80);
let passed = 0;
const failures = [];
function check(name, ok, detail = "") {
  if (ok) passed++;
  else failures.push(`${name} ${detail}`);
}
const notesOf = (s, track = "t1") => Object.values(s.notes).filter((n) => n.trackId === track);
const at = (s, pitch, start) => notesOf(s).find((n) => n.pitch === pitch && n.start === start);

// 1. Double click on an empty spot creates a note on the grid (1/8), one step long, and selects it.
let s0 = await song();
await page.mouse.dblclick(X(BAR + 1000), Y(78));
await settle();
let s1 = await song();
const created = at(s1, 78, BAR + 960);
check("double click creates", created && created.duration === 480 && notesOf(s1).length === notesOf(s0).length + 1, JSON.stringify(created));
check("created note selected", created && s1.context.selection.join() === created.id);
check("history label", (await lastLabel()) === "creaste una nota (c. 2)", await lastLabel());

// 2. Undo and redo.
await page.keyboard.press("Control+z");
await settle();
check("undo", !at(await song(), 78, BAR + 960));
await page.keyboard.press("Control+y");
await settle();
check("redo", !!at(await song(), 78, BAR + 960));

// 3. Drag a note one beat to the right and two semitones up: moves by whole grid steps.
await page.mouse.move(X(BAR + 960 + 200), Y(78));
await page.mouse.down();
await page.mouse.move(X(BAR + 960 + 200 + 960) + 3, Y(80), { steps: 5 });
await page.mouse.up();
await settle();
s1 = await song();
check("drag moves", !!at(s1, 80, BAR + 1920), JSON.stringify(notesOf(s1).filter((n) => n.pitch >= 78)));
check("move label", (await lastLabel()) === "moviste una nota (c. 2)", await lastLabel());

// 4. A tiny jitter is a click, not a drag.
await page.mouse.move(X(BAR + 1920 + 200), Y(80));
await page.mouse.down();
await page.mouse.move(X(BAR + 1920 + 200) + 2, Y(80) + 1);
await page.mouse.up();
await settle();
check("3 px threshold", !!at(await song(), 80, BAR + 1920));

// 5. Alt + drag copies.
await page.keyboard.down("Alt");
await page.mouse.move(X(BAR + 1920 + 200), Y(80));
await page.mouse.down();
await page.mouse.move(X(BAR + 1920 + 200 + 1920), Y(80), { steps: 5 });
await page.mouse.up();
await page.keyboard.up("Alt");
await settle();
s1 = await song();
check("alt copies", !!at(s1, 80, BAR + 1920) && !!at(s1, 80, BAR + 3840));

// 6. Drag the right edge: the end lands on the grid.
const copy = at(s1, 80, BAR + 3840);
await page.mouse.move(X(copy.start + copy.duration) - 2, Y(80));
await page.mouse.down();
await page.mouse.move(X(copy.start + copy.duration + 600), Y(80), { steps: 4 }); // + 680 ticks in all
await page.mouse.up();
await settle();
s1 = await song();
check("resize right", s1.notes[copy.id].duration === 960, JSON.stringify(s1.notes[copy.id]));

// 7. Rubber band selects both, Delete removes them in one step.
await page.mouse.move(X(BAR + 1800), Y(81) - 5);
await page.mouse.down();
await page.mouse.move(X(BAR + 3840 + 1000), Y(79) + 5, { steps: 5 });
await page.mouse.up();
await settle();
s1 = await song();
check("rubber band", s1.context.selection.length === 2, JSON.stringify(s1.context.selection));
await page.keyboard.press("Delete");
await settle();
s1 = await song();
check("delete selection", !at(s1, 80, BAR + 1920) && !at(s1, 80, BAR + 3840));
check("delete label", (await lastLabel()) === "borraste 2 notas (c. 2–3)", await lastLabel());

// 8. Right click opens the menu and deletes nothing; Escape closes it.
const before = notesOf(await song()).length;
const organ = notesOf(s1).find((n) => n.start === 0 && n.pitch === 64);
await page.mouse.click(X(200), Y(64), { button: "right" });
await settle();
check("menu opens", await page.locator(".menu").isVisible());
check("right click never deletes", notesOf(await song()).length === before);
await page.keyboard.press("Escape");
await settle();
check("menu closes", !(await page.locator(".menu").isVisible()));

// 9. Click selects; arrows transpose; Shift + arrow transposes an octave.
await page.mouse.click(X(200), Y(64));
await settle();
await page.keyboard.press("ArrowUp");
await settle();
await page.keyboard.press("Shift+ArrowDown");
await settle();
check("transpose", (await song()).notes[organ.id].pitch === 64 + 1 - 12, (await song()).notes[organ.id].pitch);

// 10. Velocity lane: drag the bar of the selected note to the top.
await page.mouse.move(vel.x + (organ.start - view.startTick) * view.pxPerTick, vel.y + vel.height - 5);
await page.mouse.down();
await page.mouse.move(vel.x + (organ.start - view.startTick) * view.pxPerTick, vel.y + 2, { steps: 3 });
await page.mouse.up();
await settle();
check("velocity bar", (await song()).notes[organ.id].velocity === 127, (await song()).notes[organ.id].velocity);

// 11. Bar ruler: click sets the cursor, drag draws a loop in whole bars.
await page.mouse.click(X(2 * BAR + 500), bars.y + 10);
await settle();
check("cursor", (await song()).context.cursor === 2 * BAR + 480, (await song()).context.cursor);
await page.mouse.move(X(BAR + 100), bars.y + 10);
await page.mouse.down();
await page.mouse.move(X(3 * BAR + 100), bars.y + 10, { steps: 4 });
await page.mouse.up();
await settle();
check("loop", JSON.stringify((await song()).context.loop) === JSON.stringify({ start: BAR, end: 4 * BAR }), JSON.stringify((await song()).context.loop));
check("drawing a loop turns the loop button on", (await page.locator('.topbar button[aria-label="Loop"]').getAttribute("aria-pressed")) === "true");
await page.locator('.topbar button[aria-label="Loop"]').click();
await settle();
check("loop button off removes the loop", (await song()).context.loop === null);
await page.keyboard.press("Escape"); // no selection: the loop takes the section under the cursor
await page.locator('.topbar button[aria-label="Loop"]').click();
await settle();
check("loop button on creates one (section under the cursor)", JSON.stringify((await song()).context.loop) === JSON.stringify({ start: 0, end: 8 * BAR }), JSON.stringify((await song()).context.loop));
await page.locator('.topbar button[aria-label="Loop"]').click();
await settle();

// 11a. The start point (13/12/2026): its mark on the bar ruler is dragged (to the nearest grid line)
// without drawing a loop; the arrangement's strip places it with a click and moves it with a drag.
check("start mark on the bar ruler", (await page.locator(".rrow.bars .startmark").count()) === 1);
check("start mark on the arrangement strip", (await page.locator(".lanes .startstrip .startmark").count()) === 1);
{
  const from = (await song()).context.cursor;
  await page.mouse.move(X(from) + 2, bars.y + 12);
  await page.mouse.down();
  await page.mouse.move(X(5 * BAR + 30), bars.y + 12, { steps: 5 });
  await page.mouse.up();
  await settle();
  check("start mark dragged on the bar ruler", (await song()).context.cursor === 5 * BAR, (await song()).context.cursor);
  check("dragging the start mark draws no loop", (await song()).context.loop === null, JSON.stringify((await song()).context.loop));
  const strip = await page.locator(".lanes .startstrip").boundingBox();
  const startTick0 = await page.evaluate(() => window.fhTest.view.state.startTick);
  await page.mouse.click(strip.x + strip.width * 0.1, strip.y + strip.height / 2);
  await settle();
  const clicked = (await song()).context.cursor;
  check("click on the arrangement strip places the start point", clicked !== 5 * BAR && clicked % 240 === 0, clicked);
  await page.mouse.move(strip.x + strip.width * 0.1, strip.y + strip.height / 2);
  await page.mouse.down();
  await page.mouse.move(strip.x + strip.width * 0.3, strip.y + strip.height / 2, { steps: 5 });
  const during = (await song()).context.cursor;
  await page.mouse.up();
  await settle();
  const dragged = (await song()).context.cursor;
  check("drag on the arrangement strip moves the start point with the mouse", during > clicked && dragged > clicked && dragged % 240 === 0, `${clicked} → ${during} → ${dragged}`);
  check("the strip does not move the piano roll's view", (await page.evaluate(() => window.fhTest.view.state.startTick)) === startTick0);
  // Playing, placing the start point goes on playing from there (as in Studio One).
  await page.evaluate(() => window.fhTest.audio.player.play(0));
  await page.mouse.click(X(3 * BAR + 10), bars.y + 10);
  await settle();
  const jump = await page.evaluate(() => {
    const p = window.fhTest.audio.player;
    const r = { playing: p.playing, from: p.startTick };
    window.fhTest.audio.stop();
    return r;
  });
  check("playing, the start point placed on the ruler plays from there", jump.playing && jump.from === 3 * BAR, JSON.stringify(jump));
  await page.mouse.click(X(2 * BAR + 500), bars.y + 10); // back where the tests after expect it
  await settle();
}

// 11b. Velocity lane: a freehand curve over the organ's bars of bar 1–2 (no selection).
await page.keyboard.press("Escape");
await settle();
const organNotes = notesOf(await song()).filter((n) => n.start < 2 * BAR).sort((a, b) => a.start - b.start);
const xs = [...new Set(organNotes.map((n) => n.start))];
await page.mouse.move(vel.x + (240 - view.startTick) * view.pxPerTick, vel.y + 50);
await page.mouse.down();
await page.mouse.move(vel.x + (xs[0] - view.startTick) * view.pxPerTick, vel.y + 50, { steps: 2 });
await page.mouse.move(vel.x + (BAR - view.startTick) * view.pxPerTick, vel.y + 10, { steps: 6 });
await page.mouse.move(vel.x + (2 * BAR - view.startTick) * view.pxPerTick - 2, vel.y + 50, { steps: 6 });
check("stroke is drawn while dragging", await page.evaluate(() => (window.fhTest.editor.overlay.stroke ?? []).length > 3));
await page.mouse.up();
await settle();
const curved = notesOf(await song()).filter((n) => n.start < 2 * BAR);
const atStart = curved.find((n) => n.start === xs[0]).velocity;
const atMiddle = curved.find((n) => n.start === BAR)?.velocity;
check("freehand curve: high in the middle, low at the ends", atMiddle > atStart + 30, JSON.stringify(curved.map((n) => [n.start, n.velocity])));

// 11c. Pedal tab: draw a pressed stretch in bar 3, then remove it with a double click.
await page.getByRole("tab", { name: "Pedal" }).click();
await settle();
await page.mouse.move(vel.x + (2 * BAR + 100 - view.startTick) * view.pxPerTick, vel.y + 30);
await page.mouse.down();
await page.mouse.move(vel.x + (3 * BAR - 100 - view.startTick) * view.pxPerTick, vel.y + 30, { steps: 5 });
await page.mouse.up();
await settle();
check("pedal drawn on the grid", JSON.stringify((await song()).tracks.t1.pedal) === JSON.stringify([{ start: 2 * BAR, end: 3 * BAR }]), JSON.stringify((await song()).tracks.t1.pedal));
await page.mouse.dblclick(vel.x + (2 * BAR + 1900 - view.startTick) * view.pxPerTick, vel.y + 30);
await settle();
check("pedal removed with a double click", (await song()).tracks.t1.pedal.length === 0);
// The eraser lifts the pedal where it passes, and the lane menu clears it all.
const PX = (tick) => vel.x + (tick - view.startTick) * view.pxPerTick;
await page.mouse.move(PX(2 * BAR + 100), vel.y + 30);
await page.mouse.down();
await page.mouse.move(PX(4 * BAR - 100), vel.y + 30, { steps: 5 });
await page.mouse.up();
await settle();
await page.keyboard.press("3");
await page.mouse.move(PX(2 * BAR + 960), vel.y + 30);
await page.mouse.down();
await page.mouse.move(PX(3 * BAR), vel.y + 30, { steps: 5 });
await page.mouse.up();
await settle();
check("eraser lifts the pedal", JSON.stringify((await song()).tracks.t1.pedal.map((p) => [p.start, p.end])) === JSON.stringify([[2 * BAR, 2 * BAR + 960], [3 * BAR, 4 * BAR]]), JSON.stringify((await song()).tracks.t1.pedal));
await page.mouse.click(PX(3 * BAR + 500), vel.y + 30, { button: "right" });
await page.locator(".menu [role=menuitem]", { hasText: "Borrar todo el pedal de la pista" }).click();
await settle();
check("lane menu clears the pedal", (await song()).tracks.t1.pedal.length === 0);
await page.getByRole("tab", { name: "Velocidad" }).click();
// The eraser in the velocity lane gives the notes it passes their default velocity back.
await page.mouse.move(PX(xs[0]) + 1, vel.y + 30); // the first bars sit at the lane's left edge
await page.mouse.down();
await page.mouse.move(PX(BAR) + 3, vel.y + 30, { steps: 6 });
await page.mouse.up();
await settle();
const erased = notesOf(await song()).filter((n) => n.start >= xs[0] && n.start <= BAR);
check("velocity eraser resets to 80", erased.length > 0 && erased.every((n) => n.velocity === 80), JSON.stringify(erased.map((n) => [n.start, n.velocity])));
await page.keyboard.press("1");

// 12. Pencil (2) creates with a click and grows with a drag; eraser (3) deletes with a click.
await page.keyboard.press("2");
await page.mouse.move(X(5 * BAR + 100), Y(79));
await page.mouse.down();
await page.mouse.move(X(5 * BAR + 1500), Y(79), { steps: 4 });
await page.mouse.up();
await settle();
const penciled = at(await song(), 79, 5 * BAR);
check("pencil drag", penciled && penciled.duration === 1440, JSON.stringify(penciled));
await page.keyboard.press("3");
await page.mouse.click(X(5 * BAR + 300), Y(79));
await settle();
check("eraser", !at(await song(), 79, 5 * BAR));
await page.keyboard.press("1");

// 13. Copy and paste at the cursor; duplicate right after the selection.
await page.mouse.click(X(200), Y(57));
await page.keyboard.press("Control+c");
await page.keyboard.press("Control+v");
await settle();
check("paste at cursor", !!at(await song(), 57, 2 * BAR + 480));
await page.keyboard.press("Control+d");
await settle();
s1 = await song();
const pasted = at(s1, 57, 2 * BAR + 480);
check("duplicate", !!at(s1, 57, 2 * BAR + 480 + pasted.duration), JSON.stringify(notesOf(s1).filter((n) => n.pitch === 57 && n.start > 2 * BAR)));

// 14. N toggles the grid, H zooms in, Ctrl held shows the pencil.
await page.keyboard.press("n");
check("grid toggle", (await page.evaluate(() => window.fhTest.view.state.gridOn)) === false);
await page.keyboard.press("n");
const z0 = await page.evaluate(() => window.fhTest.view.state.pxPerTick);
await page.keyboard.press("h");
check("zoom glides", (await page.evaluate(() => window.fhTest.view.moving)) === true);
await page.waitForTimeout(400);
check("zoom in", Math.abs((await page.evaluate(() => window.fhTest.view.state.pxPerTick)) / z0 - 1.25) < 0.001);
await page.evaluate((v) => window.fhTest.view.set(v), view);
await page.keyboard.down("Control");
check("ctrl pencil", await page.evaluate(() => window.fhTest.view.state.pencilHeld));
await page.keyboard.up("Control");

// 15. Quantize with strength from the dialog.
await page.evaluate(() => window.fhTest.editor.setQuantizeSettings({ grid: "1/4", strength: 0.5, ends: false }));
await page.mouse.dblclick(X(6 * BAR + 120), Y(76));
await settle();
const loose = at(await song(), 76, 6 * BAR);
await page.keyboard.press("n"); // grid off: move it 100 ticks freely
await page.keyboard.press("n");
await page.evaluate((id) => window.fhTest.replica.run("x", [{ type: "updateNotes", changes: [{ id, start: 6 * 3840 + 100 }] }]), loose.id);
await settle();
await page.keyboard.press("q");
await settle();
check("quantize 50 %", (await song()).notes[loose.id].start === 6 * BAR + 50, (await song()).notes[loose.id].start);

// 16. Space plays and stops; the cursor stays where playback started.
await page.mouse.click(X(200), bars.y + 10); // cursor at bar 1
await settle();
const cursor = (await song()).context.cursor;
await page.keyboard.press("Space");
await page.waitForTimeout(400);
check("play", await page.evaluate(() => window.fhTest.audio.player.playing));
check("playhead moves", (await page.evaluate(() => window.fhTest.audio.player.position())) > cursor);
// The arrangement shows the same playhead, where the player is (19/10/2026).
const arrHead = await page.evaluate(() => {
  const c = document.querySelector(".lanes canvas.arrhead");
  const ctx = c.getContext("2d");
  const { width, height } = c;
  const data = ctx.getImageData(0, 0, width, height).data;
  const y = Math.floor(height * 0.6);
  let lit = -1;
  for (let x = 0; x < width; x++) if (data[(y * width + x) * 4 + 3] > 0) { lit = x; break; }
  return { lit: lit / (window.devicePixelRatio || 1), width: c.clientWidth, pos: window.fhTest.audio.player.position() };
});
check("arrangement playhead drawn", arrHead.lit >= 0, arrHead);
await page.keyboard.press("Space");
await settle();
check("stop", !(await page.evaluate(() => window.fhTest.audio.player.playing)));
check("cursor kept", (await song()).context.cursor === cursor);

// 17. Ctrl+K: the computer keyboard plays notes; its letters stop being shortcuts.
await page.keyboard.press("Control+k");
check("piano mode", await page.evaluate(() => window.fhTest.audio.pianoMode));
check("key guide shown", (await page.locator(".kguide").count()) === 1);
await page.keyboard.down("s");
check("key guide lights the key", (await page.locator(".kguide .kw.on").innerText()).includes("S"));
await page.keyboard.up("s");
await page.locator(".kgclose").click();
check("key guide hides", (await page.locator(".kguide").count()) === 0);
await page.locator(".chipbtn", { hasText: "Guía" }).click();
check("key guide shows again", (await page.locator(".kguide").count()) === 1);
await page.waitForTimeout(250); // the guide has finished appearing
const kg = await page.locator(".kghead").boundingBox();
await page.mouse.move(kg.x + 60, kg.y + 8);
await page.mouse.down();
await page.mouse.move(kg.x - 40, kg.y - 92, { steps: 6 });
await page.mouse.up();
const kg2 = await page.locator(".kghead").boundingBox();
check("key guide moves with its header", Math.abs(kg2.x - (kg.x - 100)) < 2 && Math.abs(kg2.y - (kg.y - 100)) < 2, JSON.stringify([kg, kg2]));
const z1 = await page.evaluate(() => window.fhTest.view.state.pxPerTick);
await page.keyboard.press("h");
check("letters are notes", (await page.evaluate(() => window.fhTest.view.state.pxPerTick)) === z1);
await page.keyboard.press("x"); // octave up
check("octave up", (await page.evaluate(() => window.fhTest.audio.keyboard.base)) === 72);
await page.keyboard.press("z");

// 18. Record a take: one bar of count-in, two notes, R to stop; the take undoes in one step.
await page.evaluate(() => window.fhTest.replica.run("tempo", [{ type: "setSongProperties", props: { tempo: 250000 } }])); // 240 BPM: a bar lasts 1 s
await page.mouse.click(X(8 * BAR + 10), bars.y + 10);
await settle();
const countBefore = notesOf(await song()).length;
await page.keyboard.press("r");
await page.waitForTimeout(400);
check("count-in", await page.evaluate(() => window.fhTest.audio.player.countInBeatsLeft() > 0));
await page.waitForTimeout(800);
await page.keyboard.down("a");
await page.waitForTimeout(250);
await page.keyboard.up("a");
await page.keyboard.down("d");
await page.waitForTimeout(250);
await page.keyboard.up("d");
await page.waitForTimeout(100);
await page.keyboard.press("r");
await page.waitForTimeout(200);
s1 = await song();
const recorded = notesOf(s1).filter((n) => n.start >= 8 * BAR - 480 && (n.pitch === 60 || n.pitch === 64) && n.velocity === 90);
check("take recorded", notesOf(s1).length === countBefore + 2 && recorded.length === 2, JSON.stringify(recorded));
check("not quantized", recorded.some((n) => n.start % 240 !== 0 || n.duration % 240 !== 0), JSON.stringify(recorded.map((n) => [n.start, n.duration])));
check("take label", /^grabaste 2 notas en Organo \(c\. 9/.test(await lastLabel()), await lastLabel());
await page.keyboard.press("Control+z");
await settle();
check("take undoes in one step", notesOf(await song()).length === countBefore);
await page.keyboard.press("Control+k");

// 19. Tracks: add from the palette (it becomes the active one), change its instrument, rename, reorder.
await page.keyboard.press("Escape");
const menuItem = (label) => page.locator(".menu [role=menuitem]", { hasText: new RegExp(`^${label}$`) }).first();
let tracksBefore = (await song()).trackOrder.length;
await page.locator(".addtrack button").click();
await menuItem("Chelos").click();
await settle();
s1 = await song();
const added = s1.tracks[s1.trackOrder.at(-1)];
check("track added", s1.trackOrder.length === tracksBefore + 1 && added.program === 42 && added.name === "Chelos", JSON.stringify(added));
check("new track active", s1.context.activeTrackId === added.id);
check("add label", (await lastLabel()) === "añadiste la pista Chelos", await lastLabel());
// The sound in the piano roll bar opens Sonidos (interfaz 2, part 3): a double click picks it.
await page.locator(".rsubb").click();
await page.locator(".sndsearch input").fill("violas");
await page.locator(".sndit", { hasText: /^Violas/ }).dblclick();
await settle();
check("instrument changed", (await song()).tracks[added.id].program === 41);
check("instrument label", (await lastLabel()) === "cambiaste el instrumento de Chelos a Violas", await lastLabel());
const lastHeader = page.locator(".thdr").last();
await lastHeader.locator(".tname").dblclick();
await page.locator("input.inline.track").fill("Contracanto");
await page.keyboard.press("Enter");
await settle();
check("track renamed", (await song()).tracks[added.id].name === "Contracanto");
const hb = await lastHeader.boundingBox();
// Grabbed by its name (the sound line under it is a button).
await page.mouse.move(hb.x + 30, hb.y + 10);
await page.mouse.down();
await page.mouse.move(hb.x + 30, hb.y + 10 - hb.height / 2 - 4, { steps: 6 });
await page.mouse.up();
await settle();
s1 = await song();
check("track reordered", s1.trackOrder.indexOf(added.id) === s1.trackOrder.length - 2, JSON.stringify(s1.trackOrder));
// 28/12/2026: a track again, from its menu, under it and active; with its notes, and undone in one step.
{
  const tracks = () => page.evaluate(() => { const s = window.fhTest.replica.song; return s.trackOrder.map((id) => ({ id, name: s.tracks[id].name, notes: Object.values(s.notes).filter((n) => n.trackId === id).length, active: s.context.activeTrackId === id })); });
  const was = await tracks();
  for (const [label, notes] of [["Duplicar pista", 0], ["Duplicar con sus notas", was[0].notes]]) {
    await page.locator(".thdr").first().click({ button: "right" });
    await page.getByText(label, { exact: true }).click();
    await page.waitForTimeout(250);
    const now = await tracks();
    check(`«${label}» puts the copy under the track and makes it active`, now.length === was.length + 1 && now[1].name !== was[0].name && now[1].name.startsWith(was[0].name) && now[1].notes === notes && now[1].active, JSON.stringify(now.slice(0, 3)));
    await page.keyboard.press("Control+z");
    await page.waitForTimeout(250);
    check(`«${label}» is one undo step`, (await tracks()).length === was.length);
  }
  await page.evaluate((id) => window.fhTest.replica.setContext({ activeTrackId: id }), was.find((t) => t.active)?.id ?? was[0].id);
  await page.waitForTimeout(150);
}
await page.locator(".thdr").first().click({ button: "right" });
await menuItem("Mezcla…").click();
check("mixer opens", (await page.locator(".qdialog[role=dialog]").count()) === 1);
// 04/11/2026: no reverb row any more (reverb is a bus or an effect): volume and pan only.
check("the mixer card has volume and pan, and no reverb", (await page.locator(".qdialog .mixtype").count()) === 2);
await page.keyboard.press("Escape");
check("mixer closes with Esc", (await page.locator(".qdialog[role=dialog]").count()) === 0);

// 20. Tempo typed in place; meter and key from their menus.
await page.locator(".field", { has: page.locator(".flabel", { hasText: /^Tempo$/ }) }).locator(".fbtn").click();
await page.locator("input.inline.field").fill("90");
await page.keyboard.press("Enter");
await settle();
check("tempo", (await song()).tempo === Math.round(60_000_000 / 90), (await song()).tempo);
await page.locator("[title=Compás]").click();
await menuItem("3/4").click();
await settle();
check("meter", JSON.stringify((await song()).meter) === JSON.stringify({ numerator: 3, denominator: 4 }));
await page.keyboard.press("Control+z");
await settle();
check("meter undo", (await song()).meter.numerator === 4);
await page.locator("[title=Tonalidad]").click();
await page.locator(".menu [role=menuitem]").filter({ hasText: /^Re menor$|^D minor$/ }).first().click();
await settle();
check("key", JSON.stringify((await song()).key) === JSON.stringify({ fifths: -1, mode: "minor" }), JSON.stringify((await song()).key));
await page.evaluate((v) => window.fhTest.view.set(v), view);

// 21. Sections: drag across the form ruler creates one over whole bars and asks its name; edges resize it.
await page.evaluate(() => {
  const s = window.fhTest.replica.song;
  const cmds = [
    ...Object.keys(s.sections).map((id) => ({ type: "removeSection", id })),
    ...Object.keys(s.annotations).map((id) => ({ type: "removeAnnotation", id })),
    ...Object.keys(s.harmony).map((tick) => ({ type: "setChord", tick: Number(tick), symbol: null })),
  ];
  return window.fhTest.replica.run("clear", cmds);
});
await settle();
let form = await page.locator(".rrow.form").boundingBox();
await page.mouse.move(X(4 * BAR - 300), form.y + form.height / 2); // right to left, clear of the empty state's button
await page.mouse.down();
await page.mouse.move(X(BAR + 300), form.y + form.height / 2, { steps: 6 });
check("section ghost", (await page.locator(".sec.ghost").count()) === 1);
await page.mouse.up();
await settle();
s1 = await song();
let sec = Object.values(s1.sections)[0];
check("section created", sec && sec.startBar === 2 && sec.endBar === 4, JSON.stringify(sec));
check("section name asked", (await page.locator(".rrow.form input.inline").count()) === 1);
await page.keyboard.type("Tema");
await page.keyboard.press("Enter");
await settle();
check("section named", (await song()).sections[sec.id].name === "Tema");
form = await page.locator(".rrow.form").boundingBox();
await page.mouse.move(X(4 * BAR) - 2, form.y + form.height / 2);
await page.mouse.down();
await page.mouse.move(X(5 * BAR) + 10, form.y + form.height / 2, { steps: 6 });
await page.mouse.up();
await settle();
check("section resized", (await song()).sections[sec.id].endBar === 5, JSON.stringify((await song()).sections[sec.id]));
check("resize label", (await lastLabel()) === "cambiaste la sección Tema (c. 2–5)", await lastLabel());
await page.locator(".sec", { hasText: "Tema" }).dblclick({ position: { x: 40, y: 8 } });
await page.locator(".rrow.form input.inline").fill("Puente");
await page.keyboard.press("Enter");
await settle();
check("section renamed", (await song()).sections[sec.id].name === "Puente");

// 22. Annotation from the form ruler's menu.
await page.mouse.click(X(7 * BAR + 500), form.y + form.height / 2, { button: "right" });
await menuItem("Añadir anotación aquí").click();
await page.keyboard.type("más aire");
await page.keyboard.press("Enter");
await settle();
const note = Object.values((await song()).annotations)[0];
check("annotation", note && note.text === "más aire" && note.start === 7 * BAR, JSON.stringify(note));
// Annotations live in their own ruler, in lanes: never on top of each other or of the sections (20/10/2026).
check("annotation ruler shows", await page.locator(".rrow.notes .anote", { hasText: "más aire" }).count() === 1);
await page.evaluate((bar) => window.fhTest.replica.run("x", [
  { type: "addAnnotation", spec: { start: 7 * bar, end: 9 * bar, trackIds: [], text: "una nota larga que se cruza con la otra" } },
  { type: "addAnnotation", spec: { start: 7 * bar + 960, end: 8 * bar, trackIds: [], text: "y otra más" } },
]), BAR);
await settle();
const boxes = await page.locator(".rrow.notes .anote").evaluateAll((els) => els.map((e) => e.getBoundingClientRect()).map((r) => ({ l: r.left, r: r.right, t: r.top, b: r.bottom })));
const overlap = boxes.some((a, i) => boxes.some((b, j) => i !== j && a.l < b.r && b.l < a.r && a.t < b.b && b.t < a.b));
check("annotations never overlap", boxes.length === 3 && !overlap, JSON.stringify(boxes));
const secBox = await page.locator(".rrow.form").boundingBox();
check("annotations are off the form ruler", boxes.every((b) => b.t >= secBox.y + secBox.height - 1));
await page.evaluate(() => {
  const s = window.fhTest.replica.song;
  const extra = Object.values(s.annotations).filter((a) => a.text !== "más aire").map((a) => ({ type: "removeAnnotation", id: a.id }));
  return window.fhTest.replica.run("x", extra);
});
await settle();

// 23. Chords: the empty state's button types at the cursor's bar; Tab goes on to the next bar.
const barsNow = await page.locator(".rrow.bars").boundingBox(); // the empty rulers are taller
await page.mouse.click(X(BAR + 100), barsNow.y + 10); // cursor at bar 2
await settle();
await page.locator(".rrow.harmony .empty button").click();
await page.keyboard.type("Am");
await page.keyboard.press("Tab");
await page.keyboard.type("F/A");
await page.keyboard.press("Enter");
await settle();
s1 = await song();
check("chords typed", s1.harmony[String(BAR)] === "Am" && s1.harmony[String(2 * BAR)] === "F/A", JSON.stringify(s1.harmony));
const harm = await page.locator(".rrow.harmony").boundingBox();
await page.mouse.dblclick(X(BAR + 960 * 2 + 100), harm.y + harm.height / 2); // beat 3 of bar 2
await page.keyboard.type("E7");
await page.keyboard.press("Enter");
await settle();
check("chord on a beat", (await song()).harmony[String(BAR + 1920)] === "E7", JSON.stringify((await song()).harmony));
await page.locator(".chord", { hasText: "E7" }).click({ button: "right" });
await menuItem("Quitar acorde").click();
await settle();
check("chord removed", (await song()).harmony[String(BAR + 1920)] === undefined);

// 26. Sound banks: the palette lists the installed banks; a bank opens its presets; the track takes
// one (its General MIDI program stays); going back to the default bank clears it.
await page.keyboard.press("Escape");
// Interface 2, part 3: the banks are in the Sonidos browser, with Four Hands's sounds.
await page.locator(".rsubb").click();
await page.locator(".sndsearch input").fill("");
await page.getByRole("radio", { name: "Fabricante" }).click();
await settle();
check("Sonidos lists the installed banks", (await page.locator(".sndgh .sndgname", { hasText: "YDP Grand Piano" }).count()) === 1 && (await page.locator(".sndgh .sndgname", { hasText: "Sonatina Symphonic Orchestra" }).count()) === 1);
await page.getByRole("radio", { name: "Categoría" }).click();
await page.locator(".sndsearch input").fill("1st violins");
await page.locator(".sndit", { hasText: "1st Violins Sustain" }).dblclick();
await settle();
const active = (await song()).context.activeTrackId;
let tr = (await song()).tracks[active];
check("track takes a bank preset", tr.sound && tr.sound.bank === "Sonatina_Symphonic_Orchestra.sf2" && tr.sound.program === 2, JSON.stringify(tr.sound));
check("instrument label shows the preset", (await page.locator(".rsubb").innerText()).includes("1st Violins Sustain"), await page.locator(".rsubb").innerText());
check("bank label in history", (await lastLabel()).endsWith("a 1st Violins Sustain"), await lastLabel());
await page.locator(".sndsearch input").fill("violines");
await page.locator(".sndit", { hasText: /^Violines/ }).dblclick();
await settle();
tr = (await song()).tracks[active];
check("default bank clears the sound", !tr.sound && tr.program === 40, JSON.stringify(tr));
await page.locator(".sndsearch input").fill("");
await page.getByRole("button", { name: "Ajustes", exact: true }).click();
await page.locator('.setnavb[data-section="sound"]').click();
await settle();
check("help card", (await page.locator(".soundshelp a").count()) === 3);
// P2 (docs/audio-engine.md, 13): protection against dropouts, Media by default; a choice sticks.
check("protection has four levels, Media chosen", (await page.locator(".protect .protlist .expopt").count()) === 4 && (await page.locator('.protlist [data-protection="medium"][aria-checked="true"]').count()) === 1);
await page.locator('.protlist [data-protection="high"]').click();
await settle();
check("choosing Alta marks it alone", (await page.locator('.protect .protlist [aria-checked="true"]').getAttribute("data-protection")) === "high");
check("protection texts name no other program", !/Studio One|Reaper|Ableton|Cubase/i.test(await page.locator(".protect").innerText()));
await page.locator('.protlist [data-protection="medium"]').click();
await settle();
// P5 (docs/audio-engine.md, 15): the output, shared by default; exclusive lets you choose block and rate.
check("output block: the system's output first, then four", (await page.locator("#out-device option").count()) === 5 && (await page.locator("#out-device").inputValue()) === "");
check("output: shared chosen, block and rate set by Windows", (await page.locator('.outblock [data-output-mode="shared"][aria-checked="true"]').count()) === 1 && (await page.locator("#out-buffer").isDisabled()) && (await page.locator("#out-rate").isDisabled()));
await page.locator('.outblock [data-output-mode="exclusive"]').click();
await settle();
check("exclusive: block and rate to choose", !(await page.locator("#out-buffer").isDisabled()) && !(await page.locator("#out-rate").isDisabled()) && (await page.locator("#out-buffer option").count()) === 5);
await page.locator("#out-buffer").selectOption("256");
await settle();
check("a block of 256 is kept", (await page.locator("#out-buffer").inputValue()) === "256" && /5,3 ms/.test(await page.locator(".outblock").innerText()));
check("output texts name no other program", !/Studio One|Reaper|Ableton|Cubase|Kontakt/i.test(await page.locator(".outblock").innerText()));
await page.locator('.outblock [data-output-mode="shared"]').click();
await settle();
await page.keyboard.press("Escape");
check("help card closes", (await page.locator(".soundshelp").count()) === 0);

// 25. Back to the start (Home), and the tools are icons with their name for screen readers.
await page.evaluate(() => window.fhTest.replica.setContext({ cursor: 3840 * 5 }));
await settle();
await page.keyboard.press("Home");
await settle();
check("Home goes back to the start", (await song()).context.cursor === 0);
check("tools are icon buttons", (await page.locator(".tool.icon svg").count()) === 5 && (await page.getByRole("button", { name: "Goma" }).count()) === 1);

// 24. Fluid movement: a dragged note follows the mouse (drift) with its snapped place as target, and
// lands there after release; the wheel glides to where its steps add up.
await page.evaluate(() => window.fhTest.replica.setContext({ activeTrackId: "t1", selection: [] }));
await settle();
await page.evaluate((v) => window.fhTest.view.set(v), view); // after the track change, which recentres
await settle();
// The piano roll moved down when a track was added: measure it again.
const grid2 = await page.locator(".pgrid canvas:not(.playhead-layer)").boundingBox();
const X2 = (tick) => grid2.x + (tick - view.startTick) * view.pxPerTick;
const Y2 = (pitch) => grid2.y + (127 - pitch) * 15 - view.scrollY + 7;
await page.mouse.dblclick(X2(11 * BAR + 100), Y2(76));
await settle();
const fluid = at(await song(), 76, 11 * BAR);
await page.mouse.move(X2(11 * BAR + 200), Y2(76));
await page.mouse.down();
await page.mouse.move(X2(11 * BAR + 200 + 700), Y2(76) - 5, { steps: 6 });
const drift = await page.evaluate((id) => { const d = window.fhTest.editor.overlay.drift?.get(id); return d ? [d.left, d.dy] : null; }, fluid.id);
check("note follows the mouse", drift && Math.abs(drift[0] - (700 - 480) * view.pxPerTick) < 1 && Math.abs(drift[1] + 5) < 0.6, JSON.stringify(drift));
await page.mouse.up();
await page.waitForTimeout(250);
check("note lands on the grid", (await page.evaluate(() => window.fhTest.editor.overlay.drift)) === null && (await song()).notes[fluid.id].start === 11 * BAR + 480);
const sy0 = await page.evaluate(() => window.fhTest.view.state.scrollY);
await page.mouse.move(X2(11 * BAR), Y2(76));
await page.mouse.wheel(0, 100);
await page.mouse.wheel(0, 100);
await page.waitForTimeout(30);
const mid = await page.evaluate(() => window.fhTest.view.state.scrollY);
await page.waitForTimeout(400);
const end = await page.evaluate(() => window.fhTest.view.state.scrollY);
check("wheel glides", mid > sy0 && mid < sy0 + 200 && Math.abs(end - (sy0 + 200)) < 0.5, JSON.stringify([sy0, mid, end]));

// 27. A list taller than the window scrolls and stays inside it, also when a bank's list replaces the
// palette at the same point (14/10/2026: the last presets were out of reach).
await page.setViewportSize({ width: 1440, height: 520 });
await page.waitForTimeout(200);
// The palette of «Añadir pista» is still a menu.
const activeBeforeAdd = (await song()).context.activeTrackId;
await page.locator(".addtrack button").click();
const inside = async () => {
  const box = await page.locator(".menu").boundingBox();
  return box.y >= 0 && box.y + box.height <= 520;
};
check("palette fits a short window", await inside(), JSON.stringify(await page.locator(".menu").boundingBox()));
await page.locator(".menu [role=menuitem]", { hasText: "Sonatina Symphonic Orchestra" }).scrollIntoViewIfNeeded();
await page.locator(".menu [role=menuitem]", { hasText: "Sonatina Symphonic Orchestra" }).click();
check("bank list fits the window too", await inside(), JSON.stringify(await page.locator(".menu").boundingBox()));
const lastPreset = page.locator(".menu [role=menuitem]").last();
await lastPreset.scrollIntoViewIfNeeded();
await lastPreset.click();
await settle();
check("the last preset can be reached", (await song()).tracks[(await song()).context.activeTrackId].sound?.name === "Cello Section Sustai", JSON.stringify((await song()).tracks[(await song()).context.activeTrackId].sound));
// That added a track: take it away and go back to the track we were on.
await page.evaluate(() => window.fhTest.replica.undoLast());
await page.evaluate((id) => window.fhTest.replica.setContext({ activeTrackId: id }), activeBeforeAdd);
await settle();
// Sonidos in a short window: the list scrolls inside the panel.
await page.keyboard.press("Escape");
await page.locator(".rsubb").click();
await settle();
const panelBox = await page.locator(".pbody").boundingBox();
check("Sonidos fits a short window", panelBox.y + panelBox.height <= 520, JSON.stringify(panelBox));
await page.setViewportSize({ width: 1440, height: 1100 });

// H3.2: volume and pan in the track header, typed values, colours and the label over a note.
await page.keyboard.press("Escape");
const firstId = (await song()).trackOrder[0];
const vol0 = (await song()).tracks[firstId].volume;
const fader = await page.locator(".tmix .fvol").first().boundingBox();
const undoDepth = async () => page.evaluate(() => window.fhTest.replica.history.length);
const h0 = await undoDepth();
await page.mouse.move(fader.x + fader.width * vol0, fader.y + fader.height / 2);
await page.mouse.down();
await page.mouse.move(fader.x + fader.width * 0.3, fader.y + fader.height / 2, { steps: 6 });
check("fader does not change the song while dragging", (await song()).tracks[firstId].volume === vol0);
await page.mouse.up();
await settle();
const vol1 = (await song()).tracks[firstId].volume;
check("fader sets the volume on release, in one step", Math.abs(vol1 - 0.3) < 0.05 && (await undoDepth()) === h0 + 1, `${vol1} ${h0} ${await undoDepth()}`);
await page.locator(".tmix .mixval").first().dblclick();
await page.keyboard.type("-6");
await page.keyboard.press("Enter");
await settle();
const vol2 = (await song()).tracks[firstId].volume;
check("typed volume in dB", Math.round(vol2 * 127) === Math.round(Math.pow(10, -6 / 40) * 127), String(vol2));
check("volume shown in dB", (await page.locator(".tmix .mixval").first().textContent()) === "−6,0", await page.locator(".tmix .mixval").first().textContent());
await page.locator(".tmix .mixval.pan").first().dblclick();
await page.keyboard.type("L30");
await page.keyboard.press("Enter");
await settle();
check("typed pan", (await song()).tracks[firstId].pan === -0.3, String((await song()).tracks[firstId].pan));
await page.locator(".tmix .fpan").first().dblclick();
await settle();
check("double click centres the pan", (await song()).tracks[firstId].pan === 0);
const hdr2 = await page.locator(".thdr").first().boundingBox();
await page.mouse.click(hdr2.x + 60, hdr2.y + 10, { button: "right" });
await page.locator(".menu [role=menuitem]", { hasText: "Color" }).click();
await page.locator(".menu [role=menuitem]", { hasText: "Musgo" }).click();
await settle();
check("colour from the track menu", (await song()).tracks[firstId].color === 7 && (await lastLabel())?.includes("color musgo"), `${(await song()).tracks[firstId].color} ${await lastLabel()}`);
const chip = await page.locator(".thdr .tchip").first().evaluate((el) => getComputedStyle(el).backgroundColor);
check("the header chip follows the colour", chip === "rgb(126, 145, 89)", chip);
// Label over a note: hover one of the active track's notes and wait.
const someNote = await page.evaluate(() => {
  const s = window.fhTest.replica.song;
  const id = s.context.activeTrackId ?? s.trackOrder[0];
  return Object.values(s.notes).filter((n) => n.trackId === id).sort((a, b) => a.start - b.start)[0];
});
// The note in the middle of the grid, whatever the rulers above take (H4 added Tempo and Key).
await page.evaluate((pitch) => window.fhTest.view.set({ scrollY: Math.max(0, (127 - pitch) * 15 - 150) }), someNote.pitch);
await page.waitForTimeout(150);
const viewNow = await page.evaluate(() => window.fhTest.view.state);
const gridH32 = await page.locator(".pgrid canvas:not(.playhead-layer)").boundingBox();
const nx = gridH32.x + (someNote.start - viewNow.startTick) * viewNow.pxPerTick + 3;
const ny = gridH32.y + (127 - someNote.pitch) * 15 - viewNow.scrollY + 7;
if (nx > gridH32.x && nx < gridH32.x + gridH32.width && ny > gridH32.y && ny < gridH32.y + gridH32.height) {
  await page.mouse.move(nx, ny);
  await page.mouse.move(nx + 1, ny);
  await page.waitForTimeout(600);
  const tip = await page.locator(".notetip").textContent().catch(() => null);
  check("label over a note", !!tip && tip.includes(`velocidad ${someNote.velocity}`), String(tip));
} else check("label over a note (note in sight)", false, JSON.stringify({ nx, ny, gridH32 }));

// 15/10/2026: save state, splitters, vertical zoom and the zoom tool.
// (In the harness there is no SoundFont, so the label shows that; the tooltip carries the save time.)
check("save time in the tooltip", /^Último guardado: \d\d:\d\d:\d\d · /.test((await page.locator(".saved").getAttribute("title")) ?? ""), await page.locator(".saved").getAttribute("title"));
// Splitter between arrangement and piano roll: drag down 80 px, the arrangement grows; double click resets.
const arrBox0 = await page.locator(".arr").boundingBox();
const sp = await page.locator(".split.arrsplit").boundingBox();
await page.mouse.move(sp.x + sp.width / 2, sp.y + sp.height / 2);
await page.mouse.down();
await page.mouse.move(sp.x + sp.width / 2, sp.y + sp.height / 2 - 80, { steps: 5 });
await page.mouse.up();
await settle();
const arrBox1 = await page.locator(".arr").boundingBox();
check("splitter makes the arrangement shorter (it scrolls)", Math.abs(arrBox1.height - (arrBox0.height - 80)) < 3, `${arrBox0.height} → ${arrBox1.height}`);
await page.locator(".split.arrsplit").dblclick();
await settle();
check("double click on the splitter resets it", Math.abs((await page.locator(".arr").boundingBox()).height - arrBox0.height) < 2);
// Header width.
const hs = await page.locator(".split.hdrsplit").boundingBox();
await page.mouse.move(hs.x + 3, hs.y + 40);
await page.mouse.down();
await page.mouse.move(hs.x + 103, hs.y + 40, { steps: 5 });
await page.mouse.up();
await settle();
check("track names widen", Math.abs((await page.locator(".thdrs").boundingBox()).width - 296) < 3, String((await page.locator(".thdrs").boundingBox()).width));
const remembered = await page.evaluate(() => JSON.parse(localStorage.getItem("fh.layout") ?? "{}"));
await page.waitForTimeout(500);
check("the layout is remembered", (await page.evaluate(() => JSON.parse(localStorage.getItem("fh.layout") ?? "{}"))).headerWidth === 296, JSON.stringify(remembered));
await page.locator(".split.hdrsplit").dblclick();
// Vertical zoom: Shift+H makes rows taller, by a step.
const row0 = await page.evaluate(() => window.fhTest.view.state.rowHeight);
await page.mouse.move(gridH32.x + 200, gridH32.y + 100);
await page.keyboard.press("Shift+H");
await page.waitForTimeout(700);
check("Shift+H: taller rows", (await page.evaluate(() => window.fhTest.view.state.rowHeight)) === 18 && row0 === 15, String(await page.evaluate(() => window.fhTest.view.state.rowHeight)));
await page.keyboard.press("Shift+G");
await page.waitForTimeout(700);
// Zoom tool: 4, then a rectangle over two bars frames them.
await page.keyboard.press("4");
const vz = await page.evaluate(() => window.fhTest.view.state);
const gz = await page.locator(".pgrid canvas:not(.playhead-layer)").boundingBox();
const bx0 = gz.x + (2 * BAR - vz.startTick) * vz.pxPerTick;
const bx1 = gz.x + (4 * BAR - vz.startTick) * vz.pxPerTick;
await page.mouse.move(bx0, gz.y + 40);
await page.mouse.down();
await page.mouse.move(bx1, gz.y + 160, { steps: 6 });
await page.mouse.up();
await page.waitForTimeout(500);
const vz2 = await page.evaluate(() => window.fhTest.view.state);
check("zoom rectangle frames two bars", Math.abs(vz2.startTick - 2 * BAR) < 40 && Math.abs(vz2.pxPerTick * 2 * BAR - gz.width) < 4, JSON.stringify({ s: vz2.startTick, w: vz2.pxPerTick * 2 * BAR, gw: gz.width, r: vz2.rowHeight }));
await page.keyboard.down("Alt");
await page.mouse.click(gz.x + 300, gz.y + 100);
await page.keyboard.up("Alt");
await page.waitForTimeout(500);
check("Alt+click zooms out", (await page.evaluate(() => window.fhTest.view.state.pxPerTick)) < vz2.pxPerTick);
// Zoom tool over the arrangement: a click shows half of the song.
const lanes = await page.locator(".lanes canvas:not(.arrhead)").boundingBox();
await page.mouse.click(lanes.x + lanes.width / 2, lanes.y + 40);
await settle();
const az = await page.evaluate(() => window.fhTest.view.state.arrZoom);
check("zoom tool on the arrangement", !!az && az.span > 0, JSON.stringify(az));
await page.keyboard.press("1");

// The song concept (20/10/2026): written in the activity panel, one undo step, signed by the user.
await page.getByRole("tab", { name: "IA" }).click(); // the concept lives in the IA tab
await page.locator(".concept .dashbtn").click();
await page.keyboard.type("Dura 1:12, como los créditos");
await page.keyboard.press("Shift+Enter");
await page.keyboard.type("Sin percusión");
await page.keyboard.press("Enter");
await settle();
const concept = await page.evaluate(() => window.fhTest.replica.song.concept);
check("the concept is written from the panel, with Shift+Enter for a new line", concept?.text === "Dura 1:12, como los créditos\nSin percusión" && concept.author.by === "user", JSON.stringify(concept));
check("the panel shows it as yours", /tuyo/.test(await page.locator(".concept .cmeta").innerText()));
check("the history says you wrote it", /escribiste el concepto/.test(await page.locator(".activity").innerText()));
await page.locator(".concept .cmeta .linkbtn").click();
await page.keyboard.type(" (rehecho)");
await page.keyboard.press("Escape");
await settle();
check("Esc leaves the concept as it was", (await page.evaluate(() => window.fhTest.replica.song.concept?.text)) === "Dura 1:12, como los créditos\nSin percusión");
await page.locator(".pgrid canvas").first().click({ position: { x: 5, y: 5 } }).catch(() => {});
await page.keyboard.press("Control+z");
await settle();
check("Ctrl+Z takes the concept away", (await page.evaluate(() => window.fhTest.replica.song.concept)) === undefined && (await page.locator(".concept .dashbtn").count()) === 1);

// Skills de la IA (20/10/2026): the active list in the panel, the card, turning one off, a dropped ZIP.
const activeNames = () => page.locator(".actskills .askill .askname").allInnerTexts();
check("Skills activas lists the skills that are on, with their origin", (await activeNames()).length === 7 && (await page.locator(".actskills .src").allInnerTexts()).includes("mía"));
await page.locator(".askmanage").click();
await page.waitForSelector(".skillspanel .skill");
check("Gestionar skills opens the card with every skill", (await page.locator(".skillspanel .skill").count()) === 7);
await page.locator('.skillspanel [data-skill="styles"] input').click();
await settle();
check("turning a skill off takes it out of Skills activas", !(await activeNames()).some((n) => n.includes("Atlas")) && (await page.locator('.skillspanel [data-skill="styles"].off').count()) === 1);
await page.locator('.skillspanel [data-skill="styles"] input').click();
await settle();
await page.keyboard.press("Escape");
await settle();
check("Esc closes the card", (await page.locator(".skillspanel").count()) === 0);
await page.evaluate(() => {
  const dt = new DataTransfer();
  dt.items.add(new File(["zip"], "mi-cuarteto.zip"));
  document.querySelector(".app").dispatchEvent(new DragEvent("drop", { dataTransfer: dt, bubbles: true, cancelable: true }));
});
await settle();
await page.waitForTimeout(200);
check("a dropped ZIP becomes a skill and the window says so", (await activeNames()).includes("mi-cuarteto") && /Skill añadida: mi-cuarteto/.test(await page.locator(".notice").innerText()));

// A MIDI phrase dragged out of a plugin (16/12/2026): it lands as notes where it is let go of.
// A one-note file (C4, a quarter, at 480 ticks per beat) as a plugin writes it to a temporary file.
async function dropMidi(selector, x, y, fileName = "frase.mid") {
  await page.evaluate(
    ({ selector, x, y, fileName }) => {
      const bytes = new Uint8Array([
        0x4d, 0x54, 0x68, 0x64, 0, 0, 0, 6, 0, 0, 0, 1, 0x01, 0xe0,
        0x4d, 0x54, 0x72, 0x6b, 0, 0, 0, 13, 0x00, 0x90, 0x3c, 0x64, 0x83, 0x60, 0x80, 0x3c, 0x40, 0x00, 0xff, 0x2f, 0x00,
      ]);
      const dt = new DataTransfer();
      dt.items.add(new File([bytes], fileName));
      const el = document.querySelector(selector);
      const r = el.getBoundingClientRect();
      const at = { clientX: x ?? r.left + r.width / 2, clientY: y ?? r.bottom - 4 };
      el.dispatchEvent(new DragEvent("dragover", { dataTransfer: dt, bubbles: true, cancelable: true, ...at }));
      el.dispatchEvent(new DragEvent("drop", { dataTransfer: dt, bubbles: true, cancelable: true, ...at }));
    },
    { selector, x, y, fileName },
  );
  await page.waitForTimeout(250);
}
{
  const midiOn = (s, track) => notesOf(s, track).filter((n) => n.pitch === 60 && n.duration === 960);
  const before = await song();
  const order = before.trackOrder;
  const second = order[1];
  // On the second track's row of the arrangement, half way along.
  const hdr = await page.locator(".thdr").nth(1).boundingBox();
  const lanes = await page.locator(".lanes").boundingBox();
  await dropMidi(".lanes", lanes.x + lanes.width / 2, hdr.y + hdr.height / 2);
  let s = await song();
  const landed = midiOn(s, second).filter((n) => !midiOn(before, second).some((m) => m.id === n.id));
  check("a MIDI dropped on a track's row lands on that track", landed.length === 1 && landed[0].createdBy.by === "user", JSON.stringify(landed));
  check("…in one step, with its label", /^soltaste una nota de frase en .* \(c\. \d+\)$/.test(await lastLabel()), await lastLabel());
  check("…and that track becomes the one being edited", s.context.activeTrackId === second);
  await page.keyboard.press("Control+z");
  await settle();
  check("Ctrl+Z takes the dropped phrase away", midiOn(await song(), second).length === midiOn(before, second).length);
  // With the arrangement scrolled (Fran, 16/12/2026: with many tracks the phrase went to a new
  // track): it still lands on the row under the mouse.
  await page.evaluate(() => window.fhTest.view.set({ arrHeight: 150 }));
  await settle();
  await page.evaluate(() => (document.querySelector(".arr").scrollTop = 60));
  await settle();
  const arrBox = await page.locator(".arr").boundingBox();
  const hdrs = await page.locator(".thdr").evaluateAll((els) => els.map((el) => ({ id: el.dataset.track ?? null, r: el.getBoundingClientRect().toJSON() })));
  const visible = hdrs.map((h, i) => ({ ...h, i })).filter((h) => h.r.top >= arrBox.y + 30 && h.r.bottom <= arrBox.y + arrBox.height);
  const target = visible[0];
  if (!target) check("the scrolled arrangement shows a whole track", false);
  else {
    const targetId = order[target.i];
    const lanes2 = await page.locator(".lanes").boundingBox();
    const scrolledBefore = midiOn(await song(), targetId).length;
    await dropMidi(".lanes", lanes2.x + lanes2.width / 2, target.r.top + target.r.height / 2);
    const s2 = await song();
    check("with the arrangement scrolled, a MIDI lands on the row under the mouse", midiOn(s2, targetId).length === scrolledBefore + 1 && s2.trackOrder.length === order.length, `${target.i} ${s2.trackOrder.length}`);
    await page.keyboard.press("Control+z");
    await settle();
  }
  await page.evaluate(() => window.fhTest.view.set({ arrHeight: null }));
  await settle();
  // On the piano roll: the edited track, where it is let go of, on the grid.
  const g = await page.locator(".pgrid canvas:not(.playhead-layer)").boundingBox();
  const v = await page.evaluate(() => ({ startTick: window.fhTest.view.state.startTick, pxPerTick: window.fhTest.view.state.pxPerTick }));
  await dropMidi(".pgrid", g.x + (2 * BAR + 30 - v.startTick) * v.pxPerTick, g.y + 40);
  s = await song();
  const edited = s.context.activeTrackId;
  check("a MIDI dropped on the piano roll lands on its track, snapped to the grid", midiOn(s, edited).some((n) => n.start === 2 * BAR), JSON.stringify(midiOn(s, edited).map((n) => n.start)));
  // Under the tracks: a new track named after the file.
  await dropMidi(".thdrs", undefined, undefined, "Arpegio.mid");
  s = await song();
  const added = s.trackOrder.find((id) => !order.includes(id));
  check("a MIDI dropped under the tracks makes a new track with it", added && s.tracks[added].name === "Arpegio" && midiOn(s, added).length === 1, JSON.stringify(added && s.tracks[added]));
  await page.keyboard.press("Control+z");
  await settle();
  check("…and one Ctrl+Z takes track and notes away", (await song()).trackOrder.length === order.length);
  await page.keyboard.press("Control+z");
  await settle();
  // A file that is neither MIDI nor a known type still goes to the sound banks.
  check("a dropped MIDI is not sent to the sound banks", !/bancos/.test(await page.locator(".notice").innerText().catch(() => "")));
  await page.evaluate((id) => window.fhTest.replica.setContext({ activeTrackId: id }), before.context.activeTrackId);
  await settle();
}

// Parts in the arrangement (ESTUDIO_EDICION_ARREGLO.md, phase 1, 16/12/2026).
{
  await page.keyboard.press("Escape");
  await page.evaluate(() => window.fhTest.view.set({ tool: "arrow", arrHeight: null, arrZoom: null, partSel: [] }));
  await settle();
  const lanesCanvas = page.locator(".lanes canvas:not(.playhead-layer)").first();
  const geo = async () => {
    const box = await lanesCanvas.boundingBox();
    const t0 = Number(await lanesCanvas.getAttribute("data-t0"));
    const total = Number(await lanesCanvas.getAttribute("data-total"));
    const rows = await page.locator(".thdr").evaluateAll((els) => els.map((el) => el.getBoundingClientRect().toJSON()));
    return { box, x: (tick) => box.x + ((tick - t0) / total) * box.width, y: (i) => rows[i].top + rows[i].height / 2 };
  };
  const partsOf = (s, trackId) => Object.values(s.parts ?? {}).filter((p) => p.trackId === trackId).sort((a, b) => a.start - b.start);
  let s0 = await song();
  const order = s0.trackOrder;
  // A track (the second) and its first part with notes.
  const ti = 1;
  const src = order[ti];
  const part = partsOf(s0, src).find((p) => Object.values(s0.notes).some((n) => n.trackId === src && n.start >= p.start && n.start < p.end));
  let g = await geo();
  const mid = (p) => g.x(p.start + (p.end - p.start) / 2);
  // Click: selects it and its track becomes the edited one.
  await page.mouse.click(mid(part), g.y(ti) + 8);
  await settle();
  check("a click on a part selects it", (await page.evaluate(() => window.fhTest.view.state.partSel)).join() === part.id);
  check("…and its track becomes the edited one", (await song()).context.activeTrackId === src);
  // Drag it one track down: it goes there with its notes, in one step.
  const notesIn = (s, p, track) => Object.values(s.notes).filter((n) => n.trackId === track && n.start >= p.start && n.start < p.end).map((n) => n.id).sort();
  const moving = notesIn(s0, part, src);
  await page.mouse.move(mid(part), g.y(ti) + 8);
  await page.mouse.down();
  await page.mouse.move(mid(part) + 2, g.y(ti + 1) + 8, { steps: 6 });
  await page.mouse.up();
  await settle();
  let s1 = await song();
  check("dragging a part to the next track moves it there", s1.parts[part.id]?.trackId === order[ti + 1], JSON.stringify(s1.parts[part.id]));
  check("…with its notes", moving.every((id) => s1.notes[id]?.trackId === order[ti + 1]));
  check("…and its label", /^pasaste «.+» a .+ \(c\. [\d–]+\)$/.test(await lastLabel()), await lastLabel());
  await page.keyboard.press("Control+z");
  await settle();
  s1 = await song();
  check("Ctrl+Z brings it back, notes and all", s1.parts[part.id]?.trackId === src && moving.every((id) => s1.notes[id]?.trackId === src));
  // Alt: a copy, and the original stays.
  g = await geo();
  await page.mouse.move(mid(part), g.y(ti) + 8);
  await page.keyboard.down("Alt");
  await page.mouse.down();
  await page.mouse.move(mid(part) + 2, g.y(ti + 1) + 8, { steps: 6 });
  await page.mouse.up();
  await page.keyboard.up("Alt");
  await settle();
  s1 = await song();
  check("Alt + drag copies the part", s1.parts[part.id]?.trackId === src && /^copiaste/.test(await lastLabel()), await lastLabel());
  await page.keyboard.press("Control+z");
  await settle();
  // The scissors (5): a click inside the part splits it there; no note is cut.
  const before = Object.keys((await song()).notes).length;
  await page.keyboard.press("5");
  await settle();
  check("5 chooses the scissors", (await page.evaluate(() => window.fhTest.view.state.tool)) === "scissors");
  await page.mouse.click(mid(part), g.y(ti) + 8);
  await settle();
  s1 = await song();
  const halves = partsOf(s1, src).filter((p) => p.start >= part.start && p.end <= part.end);
  check("a click with the scissors splits the part in two", halves.length === 2 && halves[0].end === halves[1].start, JSON.stringify(halves));
  check("…without cutting any note", Object.keys(s1.notes).length === before);
  check("…and its label", /^dividiste «.+» en el c\. \d+$/.test(await lastLabel()), await lastLabel());
  await page.keyboard.press("1");
  // G with both halves selected joins them again.
  g = await geo();
  if (halves.length === 2) {
  await page.mouse.click(g.x(halves[0].start + (halves[0].end - halves[0].start) / 2), g.y(ti) + 8);
  await page.keyboard.down("Shift");
  await page.mouse.click(g.x(halves[1].start + (halves[1].end - halves[1].start) / 2), g.y(ti) + 8);
  await page.keyboard.up("Shift");
  await settle();
  check("Shift + click adds a part to the selection", (await page.evaluate(() => window.fhTest.view.state.partSel)).length === 2);
  await page.keyboard.press("g");
  await settle();
  s1 = await song();
  check("G joins the selected parts", partsOf(s1, src).filter((p) => p.start >= part.start && p.end <= part.end).length === 1 && /^uniste 2 partes/.test(await lastLabel()), await lastLabel());
  }
  // Alt + X splits the selected part at the cursor.
  const at = part.start + Math.round((part.end - part.start) / 2 / 3840) * 3840;
  await page.evaluate((tick) => window.fhTest.replica.setContext({ cursor: tick }), at);
  await page.mouse.click(mid(part), g.y(ti) + 8);
  await page.keyboard.press("Alt+x");
  await settle();
  s1 = await song();
  check("Alt + X splits the selected part at the cursor", partsOf(s1, src).some((p) => p.start === at), JSON.stringify(partsOf(s1, src).map((p) => [p.start, p.end])));
  await page.keyboard.press("Control+z");
  await settle();
  // D duplicates it right after.
  await page.mouse.click(mid(part), g.y(ti) + 8);
  await page.keyboard.press("d");
  await settle();
  s1 = await song();
  check("D duplicates the part right after it", partsOf(s1, src).some((p) => p.start === part.end && p.end === 2 * part.end - part.start) || /^duplicaste/.test(await lastLabel()), await lastLabel());
  await page.keyboard.press("Control+z");
  await settle();
  // Supr deletes the selected part with its notes; Ctrl+Z gives them back.
  await page.mouse.click(mid(part), g.y(ti) + 8);
  await page.keyboard.press("Delete");
  await settle();
  s1 = await song();
  check("Supr deletes the selected part and its notes", !s1.parts[part.id] && moving.every((id) => !s1.notes[id]));
  await page.keyboard.press("Control+z");
  await settle();
  s1 = await song();
  check("…and Ctrl+Z gives them back", !!s1.parts[part.id] && moving.every((id) => s1.notes[id]));
  // Right click: the part's menu, which never deletes by itself.
  await page.mouse.click(mid(part), g.y(ti) + 8, { button: "right" });
  await settle();
  const menuText = await page.locator(".menu, [role=menu]").last().innerText({ timeout: 2000 }).catch(() => "");
  check("right click opens the part's menu", /Dividir en el cursor/.test(menuText) && /Duplicar/.test(menuText) && /Renombrar/.test(menuText) && !!(await song()).parts[part.id], menuText);
  await page.getByText("Renombrar").click();
  await settle();
  await page.locator(".partname input").fill("Tema");
  await page.keyboard.press("Enter");
  await settle();
  check("Renombrar names the part", (await song()).parts[part.id]?.name === "Tema", (await song()).parts[part.id]?.name);
  // A click among the notes gives the keys back to them.
  await page.mouse.click(mid(part), g.y(ti) + 8);
  const gb = await page.locator(".pgrid canvas:not(.playhead-layer)").boundingBox();
  await page.mouse.click(gb.x + gb.width - 30, gb.y + 20);
  await settle();
  check("a click in the piano roll deselects the parts", (await page.evaluate(() => window.fhTest.view.state.partSel)).length === 0);
  await page.evaluate((id) => window.fhTest.replica.setContext({ activeTrackId: id, selection: [] }), s0.context.activeTrackId);
  await settle();
}

// H4 (20/10/2026): expression and modulation lanes: draw a crescendo, a straight line with Shift, erase.
await page.locator('.vtab [role="tab"]', { hasText: "Expresión" }).click();
await settle();
const lane = await page.locator(".vlane canvas").boundingBox();
const activeId = (await song()).context.activeTrackId;
await page.mouse.move(lane.x + 100, lane.y + lane.height - 10);
await page.mouse.down();
for (let i = 1; i <= 10; i++) await page.mouse.move(lane.x + 100 + i * 20, lane.y + lane.height - 10 - i * 5);
await page.mouse.up();
await settle();
let curve = (await song()).tracks[activeId].curves?.expression ?? [];
check("drawing in the Expresión lane writes a rising curve", curve.length >= 4 && curve[0].value < curve.at(-1).value, JSON.stringify(curve.slice(0, 3)));
check("the curve's history label", /^dibujaste la expresión de .* \(c\. \d/.test(await lastLabel()), await lastLabel());
await page.keyboard.down("Shift");
await page.mouse.move(lane.x + 500, lane.y + 10);
await page.mouse.down();
await page.mouse.move(lane.x + 650, lane.y + lane.height - 10);
await page.mouse.up();
await page.keyboard.up("Shift");
await settle();
curve = (await song()).tracks[activeId].curves?.expression ?? [];
const lineFrom = await page.evaluate((x) => window.fhTest.view.state.startTick + x / window.fhTest.view.state.pxPerTick, 500 - 2);
const line = curve.filter((p) => p.tick >= lineFrom);
check("Shift draws a straight falling line", line.length >= 4 && line[0].value > line.at(-1).value, JSON.stringify(line.map((p) => p.value)));
await page.keyboard.press("3");
await page.mouse.move(lane.x + 60, lane.y + 30);
await page.mouse.down();
await page.mouse.move(lane.x + 720, lane.y + 30);
await page.mouse.up();
await page.keyboard.press("1");
await settle();
check("the eraser clears the curve it passes over", !(await song()).tracks[activeId].curves, JSON.stringify((await song()).tracks[activeId].curves));
await page.evaluate(() => window.fhTest.replica.undoLast());
await settle();
await page.locator(".vlane canvas").click({ button: "right", position: { x: 200, y: 30 } });
await page.getByRole("menuitem", { name: "Borrar toda la curva de la pista" }).click();
await settle();
check("the lane menu deletes the whole curve", !(await song()).tracks[activeId].curves);
await page.locator('.vtab [role="tab"]', { hasText: "Velocidad" }).click();

// H4 (20/10/2026): MIDI out: a track set to "Tu DAW" from its menu, the card, back from the card.
await page.locator(".thdr").nth(1).click({ button: "right", position: { x: 120, y: 12 } });
await page.getByRole("menuitem", { name: /^Suena en/ }).click();
await page.getByRole("menuitem", { name: /^Tu DAW \(salida MIDI, canal \d+\)/ }).click();
await settle();
const secondId = (await song()).trackOrder[1];
check("a track goes out to the DAW from its menu, and its header says so", (await song()).tracks[secondId].output === "external" && /Tu DAW \(canal \d+\)/.test(await page.locator(".thdr").nth(1).locator(".tsnd").innerText()));
check("its history label names the channel", /suena en tu DAW \(canal \d+\)/.test(await lastLabel()), await lastLabel());
check("the external channel goes to the router, not the synth", await page.evaluate((id) => window.fhTest.audio.externalStrips().has(window.fhTest.audio.stripOf(window.fhTest.replica.song.tracks[id])), secondId));
await page.locator(".thdr").nth(1).click({ button: "right", position: { x: 120, y: 12 } });
await page.getByRole("menuitem", { name: /^Suena en/ }).click();
await page.getByRole("menuitem", { name: /Configurar la salida MIDI/ }).click();
await settle();
check("the MIDI out card lists every track with its channel", (await page.locator(".midiout .mochans li").count()) === (await song()).trackOrder.length);
await page.locator(".midiout .mochans li").nth(1).getByRole("radio", { name: "Four Hands" }).click();
await settle();
check("the card brings it back to Four Hands", !(await song()).tracks[secondId].output);
await page.keyboard.press("Escape");
await settle();

// Fase 2, test S2 and interfaz 2: a track sounds through a plugin, chosen in its Sonido menu; its window opens.
await page.locator(".thdr").nth(1).click({ button: "right", position: { x: 120, y: 12 } });
await page.getByRole("menuitem", { name: /^Sonido…/ }).click();
await page.waitForSelector(".snd .sndsearch input");
await settle();
check("Sonido… opens the Sonidos tab for that track", (await page.getByRole("tab", { name: "Sonidos" }).getAttribute("aria-selected")) === "true" && (await page.locator(".sndfor b").innerText()) === (await song()).tracks[(await song()).trackOrder[1]].name);
await page.locator(".sndsearch input").fill("kontakt");
await page.waitForSelector('.sndit[data-sound^="plugin:"]');
check("the browser finds the plugin, not the effects", (await page.locator(".sndit .nm", { hasText: "Ozone" }).count()) === 0 && (await page.locator(".sndit").count()) === 1);
await page.locator(".sndit", { hasText: "Kontakt 8" }).dblclick();
await settle();
const pluginId = (await song()).trackOrder[1];
check("the track sounds through Kontakt", (await song()).tracks[pluginId].output === "plugin" && (await song()).tracks[pluginId].plugin?.name === "Kontakt 8");
check("its history label names the plugin", /suena con Kontakt 8/.test(await lastLabel()), await lastLabel());
check("its header shows the plugin", /Kontakt 8/.test(await page.locator(".thdr").nth(1).locator(".tsnd").innerText()));
check(
  "the plugin is loaded in the track's slot and its channel leaves the built-in sound",
  await page.evaluate((id) => {
    const ch = window.fhTest.audio.stripOf(window.fhTest.replica.song.tracks[id]);
    return window.fhTest.ai.engine.loaded.get(ch) === "VST3-Kontakt 8-1" && window.fhTest.audio.pluginStrips().has(ch);
  }, pluginId),
);
await page.locator(".thdr").nth(1).click({ button: "right", position: { x: 120, y: 12 } });
await page.getByRole("menuitem", { name: "Abrir ventana de Kontakt 8" }).click();
await settle();
check("the track menu opens the plugin's window", await page.evaluate((id) => window.fhTest.ai.engine.shown.includes(window.fhTest.audio.stripOf(window.fhTest.replica.song.tracks[id])), pluginId));

// Interface 2, part 2: the Pista tab, the card of the active track.
await page.locator(".thdr").nth(1).click({ position: { x: 60, y: 10 } });
await page.getByRole("tab", { name: "Pista" }).click();
await settle();
check("the Pista tab shows the active track and its plugin", (await page.locator(".tcard .tcname").innerText()) === (await song()).tracks[pluginId].name && /Kontakt 8/.test(await page.locator(".tcard .tcsoundname").innerText()));
await page.locator(".tcard").getByRole("button", { name: "Abrir ventana" }).click();
await settle();
check("the card opens the plugin's window too", await page.evaluate((id) => window.fhTest.ai.engine.shown.filter((s) => s === window.fhTest.audio.stripOf(window.fhTest.replica.song.tracks[id])).length === 2, pluginId));
check("only the plugin track has the window button in its header", (await page.locator(".thdr .plugb").count()) === 1);
await page.locator(".thdr .plugb").click();
await settle();
check("the header's button opens the plugin's window in one click", await page.evaluate((id) => window.fhTest.ai.engine.shown.filter((s) => s === window.fhTest.audio.stripOf(window.fhTest.replica.song.tracks[id])).length === 3, pluginId) && (await page.locator(".thdr .plugb").getAttribute("title")) === "Abrir Kontakt 8");
const colorBefore = (await song()).tracks[pluginId].color;
await page.locator(".tcswatches .sw").nth((colorBefore + 3) % 10).click();
await settle();
check("a swatch changes the track colour", (await song()).tracks[pluginId].color === (colorBefore + 3) % 10);
await page.locator(".tcard .tcout").getByRole("radio", { name: /Tu DAW/ }).click();
await settle();
check("the card sends the track to the DAW", (await song()).tracks[pluginId].output === "external");
await page.locator(".tcard .tcout").getByRole("radio", { name: "Four Hands" }).click();
await settle();
check("…and back to Four Hands, to its plugin", (await song()).tracks[pluginId].output === "plugin");
await page.locator(".tcard").getByRole("button", { name: "Cambiar…" }).click();
await settle();
check("Cambiar… opens Sonidos", (await page.locator(".snd").count()) === 1);
await page.locator(".sndsearch input").fill("piano");
await page.locator(".sndit").filter({ has: page.locator(".nm", { hasText: /^Piano$/ }) }).first().dblclick();
await settle();
await page.getByRole("tab", { name: "Pista" }).click();
await settle();
check("a Four Hands sound replaces the plugin: one sound per track", !(await song()).tracks[pluginId].output && !(await song()).tracks[pluginId].plugin && /Piano/.test(await page.locator(".tcard .tcsoundname").innerText()));
await page.locator(".thdr").nth(1).locator(".tsnd").click();
await settle();
check("the sound in the header opens Sonidos", (await page.getByRole("tab", { name: "Sonidos" }).getAttribute("aria-selected")) === "true");
await page.getByRole("tab", { name: "Pista" }).click();
const upBefore = (await song()).trackOrder.indexOf(pluginId);
await page.locator(".tcfoot").getByRole("button", { name: /Bajar/ }).click();
await settle();
check("the card moves the track", (await song()).trackOrder.indexOf(pluginId) === upBefore + 1);
await page.evaluate(() => window.fhTest.replica.undoLast());
await settle();
// Interface 2, part 3: the Sonidos browser.
await page.getByRole("tab", { name: "Sonidos" }).click();
await page.locator(".sndsearch input").fill("");
await settle();
check("by category, the group of the current sound is open", (await page.locator(".sndgh:not(.closed)").count()) === 1 && (await page.locator(".sndit.cur").count()) === 1);
await page.locator(".sndsearch input").fill("ORGANO");
await settle();
check("search ignores accents and case", (await page.locator(".sndit .nm").allInnerTexts()).join() === "Órgano");
await page.locator(".sndsearch input").fill("");
await page.getByRole("radio", { name: "Plugins" }).click();
await settle();
check("the Plugins filter shows only plugins", (await page.locator(".sndit").count()) === 2 && (await page.locator('.sndit:not([data-sound^="plugin:"])').count()) === 0);
await page.locator(".sndit", { hasText: "Kontakt 8" }).locator(".st").click();
await settle();
await page.getByRole("radio", { name: "Favoritos" }).click();
await settle();
check("a star makes a favourite, and it is kept", (await page.locator(".sndit").count()) === 1 && (await page.evaluate(() => window.fhTest.ai.soundPrefs())).favorites.includes("plugin:VST3-Kontakt 8-1"));
await page.getByRole("radio", { name: "Todo" }).click();
await page.getByRole("radio", { name: "Fabricante" }).click();
await settle();
check("grouped by vendor, Four Hands's own first", /de serie/.test(await page.locator(".sndgh .sndgname").first().innerText()));
await page.getByRole("radio", { name: "Categoría" }).click();
await page.locator(".sndsearch input").fill("synth");
await settle();
const dropTo = (await song()).trackOrder[3];
await page.locator(".sndit", { hasText: "Four Hands Test Synth" }).dragTo(page.locator(".thdr").nth(3), { targetPosition: { x: 100, y: 12 } });
await settle();
check("dragged onto a header, the sound goes to that track", (await song()).tracks[dropTo].plugin?.name === "Four Hands Test Synth");
const countBeforeDrop = (await song()).trackOrder.length;
await page.locator(".sndsearch input").fill("arpa");
await settle();
await page.locator(".sndit", { hasText: "Arpa" }).dragTo(page.locator(".addtrack"));
await settle();
check("dragged under the tracks, it makes a new track with it", (await song()).trackOrder.length === countBeforeDrop + 1 && /Arpa/.test((await song()).tracks[(await song()).trackOrder.at(-1)].name));
await page.evaluate(() => window.fhTest.replica.undoLast());
await page.evaluate(() => window.fhTest.replica.undoLast());
await settle();
await page.locator(".sndsearch input").fill("test synth");
await settle();
await page.locator(".sndit", { hasText: "Four Hands Test Synth" }).click({ button: "right" });
await page.getByRole("menuitem", { name: "Esconder este plugin" }).click();
await settle();
check("a plugin can be hidden", (await page.locator(".sndit").count()) === 0);
await page.getByRole("button", { name: "Ajustes", exact: true }).click();
await page.locator('.setnavb[data-section="plugins"]').click();
await settle();
check("Ajustes › Plugins lists it and brings it back", (await page.locator(".sethidden li").count()) === 1);
await page.locator(".sethidden").getByRole("button", { name: "Mostrar" }).click();
await page.keyboard.press("Escape");
await settle();
check("…shown again", (await page.locator(".sndit").count()) === 1);
await page.locator(".sndsearch input").fill("");

await page.getByRole("tab", { name: "IA" }).click();
await settle();
check("the IA tab is the activity panel", (await page.locator(".pbody .concept").count()) === 1);

// 29/10/2026: the side column folds away and comes back when needed.
await page.locator(".pbody").click({ position: { x: 5, y: 5 } });
await page.keyboard.press("F6");
await settle();
check("F6 on the IA tab folds the column, and the rail stays", (await page.locator(".activity.side").count()) === 0 && (await page.locator(".rail").isVisible()));
await page.waitForTimeout(450);
check("folded is remembered", await page.evaluate(() => JSON.parse(localStorage.getItem("fh.layout") ?? "{}").panelOpen === false));
await page.keyboard.press("F5");
await settle();
check("F5 opens it on Sonidos", (await page.getByRole("tab", { name: "Sonidos" }).getAttribute("aria-selected")) === "true");
await page.keyboard.press("F5");
await settle();
check("F5 again folds it", (await page.locator(".activity.side").count()) === 0);
await page.locator(".thdr").nth(0).locator(".tsnd").click();
await settle();
check("folded, a track's sound opens Sonidos for a moment", (await page.locator(".snd").count()) === 1);
await page.locator(".sndsearch input").fill("celesta");
await page.locator(".sndit", { hasText: "Celesta" }).dblclick();
await settle();
check("…and once the sound is chosen it folds again", (await page.locator(".activity.side").count()) === 0 && (await song()).tracks[(await song()).trackOrder[0]].program === 8);
await page.evaluate(() => window.fhTest.replica.undoLast());
await page.locator(".rail").getByRole("button", { name: "IA" }).click();
await settle();
check("the rail opens it on a tab, and it stays open", (await page.locator(".pbody .concept").count()) === 1);

// H4 (20/10/2026): Tu IA > Sus opiniones, direct by default and remembered.
await page.locator(".askmanage").click();
await page.waitForSelector(".skillspanel .skill");
await settle();
check("opinions are direct by default", (await page.locator('.skillspanel [data-tone="direct"][aria-checked="true"]').count()) === 1);
await page.locator('.skillspanel [data-tone="gentle"]').click();
await settle();
check("with tact is chosen and kept", (await page.evaluate(() => window.fhTest.ai.aiTone())) === "gentle" && /empieza por lo que funciona/.test(await page.locator(".skillspanel .tonebox").first().innerText()));
await page.locator('.skillspanel [data-tone="direct"]').click();
await page.keyboard.press("Escape");
await settle();

// ESTUDIO_INTERFAZ_2 (28/10/2026): Ajustes, with what the Help menu used to hold.
await page.getByRole("button", { name: "Ajustes", exact: true }).click();
await settle();
check("the gear opens Ajustes on Tu IA", (await page.locator('.settings[data-section="ai"]').count()) === 1 && (await page.locator(".settings .tonebox").count()) === 2);
await page.locator('.setnavb[data-section="plugins"]').click();
await page.waitForSelector(".setplugins .setbig");
await settle();
check("Plugins says what the engine found", /3 plugins · 2 instrumentos/.test(await page.locator(".setplugins .setbig").innerText()), await page.locator(".setplugins .setbig").innerText());
await page.getByRole("button", { name: "Añadir carpeta…" }).click();
await settle();
check("a plugin folder can be added and removed", (await page.locator(".setplugins .setlist li", { hasText: "D:\\VST3" }).count()) === 1);
await page.locator(".setplugins .setlist li", { hasText: "D:\\VST3" }).getByRole("button", { name: "Quitar" }).click();
await settle();
check("…and it is gone", (await page.locator(".setplugins .setlist li", { hasText: "D:\\VST3" }).count()) === 0);
await page.locator('.setnavb[data-section="folders"]').click();
await settle();
check("Carpetas lists songs, exports, backups, sounds and skills", (await page.locator(".setfolders li").count()) === 5, await page.locator(".setfolders li").allInnerTexts());
await page.keyboard.press("Escape");
await settle();
check("Esc closes Ajustes", (await page.locator(".settings").count()) === 0);
await page.keyboard.press("Control+Comma");
await settle();
check("Ctrl + , opens Ajustes", (await page.locator(".settings").count()) === 1);
await page.locator(".setveil").click({ position: { x: 5, y: 5 } });
await settle();
check("a click outside closes it", (await page.locator(".settings").count()) === 0);
await page.locator(".aichip .chipbtn").click();
await settle();
check("the AI chip, when no AI is connected, opens Tu IA", (await page.locator('.settings[data-section="ai"] .setconnect').count()) === 1);
await page.keyboard.press("Escape");
await settle();

// H4 (20/10/2026): Con / Sin of the last AI intervention, applied straight into the song.
const aiWrites = (label, group) =>
  page.evaluate(([label, group, bar]) => {
    const doc = window.fhTest.ai.doc;
    const claude = { by: "ai", client: "claude-ai" };
    doc.transact({ actor: claude, label, group }, (tx) => {
      const id = `n${8000 + Math.floor(Math.random() * 900)}`;
      tx.set(["notes", id], { id, trackId: doc.song.trackOrder[0], pitch: 72, start: 6 * bar, duration: 960, velocity: 80, createdBy: claude, shapedBy: claude });
    });
  }, [label, group, BAR]);
await aiWrites("Una nota de prueba", "i90");
await settle();
check("no Con / Sin bar while the intervention is open", (await page.locator(".cmpbar").count()) === 0);
await page.evaluate(() => window.fhTest.ai.doc.closeGroup("i90"));
await settle();
check("the bar appears when the intervention ends", (await page.locator(".cmpbar").count()) === 1 && /Una nota de prueba/.test(await page.locator(".cmpbar").innerText()));
await page.keyboard.press("b");
await page.waitForTimeout(150);
const heardWithout = await page.evaluate(() => window.fhTest.audio.compare);
check("B plays the song without it", heardWithout === "without" && (await page.locator(".cmpbar.sin").count()) === 1, heardWithout);
check("the song itself keeps the AI's note", Object.values((await song()).notes).some((n) => n.createdBy.by === "ai" && n.pitch === 72 && n.start === 6 * BAR));
await page.keyboard.press("b");
await page.waitForTimeout(150);
check("B again plays it with it", (await page.evaluate(() => window.fhTest.audio.compare)) === "with");
await page.keyboard.press("b");
await page.waitForTimeout(150);
await page.evaluate(() => window.fhTest.replica.run("tu cambio", [{ type: "setSongProperties", props: { title: "Prueba Con Sin" } }]));
await settle();
check("anything else on top hides the bar and plays the song as it is", (await page.locator(".cmpbar").count()) === 0 && (await page.evaluate(() => window.fhTest.audio.compare)) === "with");
await page.evaluate(() => window.fhTest.replica.undoLast());
await settle();
check("undoing the user's change brings the bar back", (await page.locator(".cmpbar").count()) === 1);
await page.locator(".cmpbar .btn.aibtn").click();
await settle();
check("Deshacer undoes the intervention", (await page.locator(".cmpbar").count()) === 0 && !Object.values((await song()).notes).some((n) => n.createdBy.by === "ai" && n.pitch === 72 && n.start === 6 * BAR));

// 30. Tempo and key along the song (H4): from the bar numbers, the Tempo and Key rulers appear.
await page.keyboard.press("Escape");
await page.evaluate(() => window.fhTest.replica.run("x", [{ type: "setTempoChanges", points: [] }, { type: "setKeyChanges", changes: [] }]));
await settle();
check("no Tempo ruler without changes", (await page.locator(".rrow.tempo").count()) === 0);
await page.locator(".rrow.bars").click({ button: "right", position: { x: 300, y: 12 } });
await page.locator(".menu [role=menuitem]", { hasText: /^Calderón aquí$/ }).click();
await settle();
check("a fermata from the bar numbers: two points and the Tempo ruler", ((await song()).tempoChanges ?? []).length === 2 && (await page.locator(".rrow.tempo .tferm").count()) === 1);
await page.locator(".rrow.tempo .rfill").dblclick({ position: { x: 40, y: 12 } });
await page.keyboard.type("90");
await page.keyboard.press("Enter");
await settle();
check("a tempo typed on the Tempo ruler", ((await song()).tempoChanges ?? []).some((p) => p.tempo === Math.round(60_000_000 / 90)), JSON.stringify((await song()).tempoChanges));
await page.locator(".rrow.tempo .tmark.tjump").first().click({ button: "right" });
await page.locator(".menu [role=menuitem]", { hasText: /^Llegar poco a poco/ }).click();
await settle();
check("a jump becomes a ramp from its menu", ((await song()).tempoChanges ?? []).some((p) => p.ramp && p.tempo === Math.round(60_000_000 / 90)));
await page.locator(".rrow.bars").click({ button: "right", position: { x: 600, y: 12 } });
await page.locator(".menu [role=menuitem]", { hasText: /^Cambio de tonalidad aquí/ }).click();
await page.locator(".menu [role=menuitem]", { hasText: /^Re mayor$/ }).click();
await settle();
check("a key change from the bar numbers shows on the Key ruler", ((await song()).keyChanges ?? []).length === 1 && (await page.locator(".rrow.keys .kchange").count()) === 1);
await page.keyboard.press("Control+z");
await settle();
check("undo removes the key change", ((await song()).keyChanges ?? []).length === 0 && (await page.locator(".rrow.keys").count()) === 0);

// 31. Proposal mode (H4): the setting, the bar, its notes, Con / Sin, Aceptar and Descartar.
await page.keyboard.press("Escape");
const propose = async (group, label) => {
  await page.evaluate(([g, l]) => {
    const doc = window.fhTest.ai.doc;
    const claude = { by: "ai", client: "claude-ai" };
    const t = doc.song.context.activeTrackId ?? doc.song.trackOrder[0];
    doc.transact({ actor: claude, label: l, group: g }, (tx) => {
      const id = `n${doc.song.counters.n++}`;
      tx.set(["notes", id], { id, trackId: t, pitch: 79, start: 3840, duration: 900, velocity: 70, createdBy: claude, shapedBy: claude });
    });
    doc.closeGroup(g);
    doc.liftLastStep(g);
  }, [group, label]);
  await settle();
};
const g5 = () => Object.values(window.fhTest?.replica?.song?.notes ?? {});
void g5;
const has79 = async () => (await page.evaluate(() => Object.values(window.fhTest.replica.song.notes).some((n) => n.pitch === 79 && n.start === 3840)));
await propose("i90", "Una nota arriba");
check("the proposal bar shows, the note is not in the song", (await page.locator(".propbar").count()) === 1 && !(await has79()));
check("the proposal is heard by default", (await page.evaluate(() => window.fhTest.audio.proposalListen)) === "with");
await page.keyboard.press("b");
await page.waitForTimeout(150);
check("B plays the song without the proposal", (await page.evaluate(() => window.fhTest.audio.proposalListen)) === "without");
await page.locator(".propbar .btn.pri").click();
await settle();
check("Aceptar puts it in the song as the user's step", (await has79()) && (await page.locator(".propbar").count()) === 0);
await page.keyboard.press("Control+z");
await settle();
await propose("i91", "Otra nota arriba");
await page.locator(".propbar .btn", { hasText: /^Descartar$/ }).click();
await settle();
check("Descartar drops it and leaves the song", !(await has79()) && (await page.locator(".propbar").count()) === 0);
await page.locator(".askmanage").click().catch(() => {});
const hasPanel = (await page.locator(".skillspanel").count()) === 1;
if (hasPanel) {
  await page.locator('.skillspanel [data-apply="proposal"]').click();
  await page.waitForTimeout(100);
  check("Tu IA > Lo que escribe: como propuesta", (await page.evaluate(() => window.fhTest.ai.aiApply())) === "proposal");
  await page.keyboard.press("Escape");
}

// The history: its own box with a scroll, and a click goes back to a step.
if ((await page.locator(".ptab.ai").count()) === 0) await page.keyboard.press("F6");
await page.locator(".ptab.ai").click();
await settle();
const userWrites = (label, pitch) =>
  page.evaluate(([label, pitch, bar]) => {
    const doc = window.fhTest.ai.doc;
    const you = { by: "user" };
    doc.transact({ actor: you, label }, (tx) => {
      const id = `n${9000 + pitch}`;
      tx.set(["notes", id], { id, trackId: doc.song.trackOrder[0], pitch, start: 7 * bar, duration: 960, velocity: 80, createdBy: you, shapedBy: you });
    });
  }, [label, pitch, BAR]);
for (let n = 0; n < 9; n++) await userWrites(`paso de prueba ${n}`, 40 + n);
await settle();
const box = await page.locator(".histbox").evaluate((el) => ({ h: el.getBoundingClientRect().height, scroll: el.scrollHeight, oy: getComputedStyle(el).overflowY, os: getComputedStyle(el).overscrollBehaviorY }));
check("the history scrolls in its own box, about six entries high", box.oy === "auto" && box.h <= 280 && box.scroll > box.h && box.os === "auto", JSON.stringify(box));
check("the newest step is marked as where you are", /paso de prueba 8/.test(await page.locator(".hi.cur").innerText()));
const has = (pitch) => page.evaluate((p) => `n${9000 + p}` in window.fhTest.replica.song.notes, pitch);
await page.locator(".hi .hgo", { hasText: "paso de prueba 5" }).click();
await settle();
check("a click on a step goes back to right after it", (await has(45)) && !(await has(46)) && !(await has(48)));
check("the steps after it are in grey and it is where you are", (await page.locator(".hi.undone").count()) === 3 && /paso de prueba 5/.test(await page.locator(".hi.cur").innerText()));
check("going back leaves no undo entries in the list", !/deshiciste/.test(await page.locator(".histbox").innerText()));
await page.locator(".hi.undone .hgo", { hasText: "paso de prueba 7" }).click();
await settle();
check("a click on a grey step redoes up to it", (await has(47)) && !(await has(48)) && (await page.locator(".hi.undone").count()) === 1);
await userWrites("otra cosa", 60);
await settle();
check("a new change drops the grey steps", (await page.locator(".hi.undone").count()) === 0 && !/paso de prueba 8/.test(await page.locator(".histbox").innerText()));
await page.evaluate(() => window.fhTest.ai.setAi({ clients: [], reading: null, writing: [{ id: "i95", name: "Claude", description: "Bajo", notes: 0, trackIds: [], start: null, end: null }], mark: null }));
await settle();
check("while the AI writes, going back waits", (await page.locator(".hi .hgo:disabled").count()) > 0 && (await page.locator(".hi .hgo:not(:disabled)").count()) === 0);
await page.evaluate(() => window.fhTest.ai.setAi({ clients: [], reading: null, writing: [], mark: null }));
await settle();

// A2 (03/11/2026): no 15-track limit. Past 15 the button still adds, and every track has its own strip.
await page.keyboard.press("Escape");
while ((await song()).trackOrder.length < 18) {
  await page.locator(".addtrack button").click();
  await menuItem("Chelos").click();
  await settle();
}
check("«Añadir pista» still adds past 15 tracks", (await song()).trackOrder.length === 18 && (await page.locator(".addtrack button").isEnabled()));
const strips = await page.evaluate(() => window.fhTest.replica.song.trackOrder.map((id) => window.fhTest.audio.stripOf(window.fhTest.replica.song.tracks[id])));
check("each of the 18 tracks plays on a strip of its own", new Set(strips).size === 18, JSON.stringify(strips));

// F2.2 part B (03/11/2026): the console in the piano roll's place, F2 / F3.
await page.locator(".arrangement, .work").first().click({ position: { x: 5, y: 5 } }).catch(() => {});
await page.keyboard.press("F3");
await settle();
check("F3 opens the console where the piano roll was", (await page.locator(".console").count()) === 1 && (await page.locator("section.roll").count()) === 0);
const cStripCount = await page.locator(".console .cstrip.track").count();
check("the console has a strip per track and the Master", cStripCount === (await song()).trackOrder.length && (await page.locator(".console .cstrip.master").count()) === 1, String(cStripCount));
const ct0 = (await song()).trackOrder[0];
const cVol0 = (await song()).tracks[ct0].volume;
const cFader = page.locator(`.cstrip[data-track="${ct0}"] .cvfader`);
const cfb = await cFader.boundingBox();
await page.mouse.move(cfb.x + cfb.width / 2, cfb.y + cfb.height * 0.5);
await page.mouse.down();
await page.mouse.move(cfb.x + cfb.width / 2, cfb.y + cfb.height * 0.7, { steps: 4 });
await page.mouse.up();
await settle();
const cVol1 = (await song()).tracks[ct0].volume;
check("dragging a fader down lowers the track's volume", cVol1 < cVol0, `${cVol0} → ${cVol1}`);
await page.keyboard.press("Control+z");
await settle();
check("one undo puts the fader back", (await song()).tracks[ct0].volume === cVol0);
await cFader.focus();
await page.keyboard.press("ArrowUp");
await settle();
const cUp = (await song()).tracks[ct0].volume;
check("an arrow on the fader moves it 1 dB", Math.abs(40 * Math.log10(Math.round(cUp * 127) / 127) - 40 * Math.log10(Math.round(cVol0 * 127) / 127) - 1) < 0.35, `${cVol0} → ${cUp}`);
await page.locator(`.cstrip[data-track="${ct0}"] .msb`, { hasText: "M" }).click();
await settle();
const cMixMuted = await page.evaluate((id) => window.fhTest.ai.engine.mix.find((m) => m.track === id), ct0);
check("M in the console mutes the track and turns its engine strip off", (await song()).tracks[ct0].mute === true && cMixMuted?.on === false, JSON.stringify(cMixMuted));
await page.locator(`.cstrip[data-track="${ct0}"] .msb`, { hasText: "M" }).click();
const ct1 = (await song()).trackOrder[1];
await page.locator(`.cstrip[data-track="${ct1}"] .msb`, { hasText: "S" }).click();
await settle();
const cOffs = await page.evaluate(() => window.fhTest.ai.engine.mix.filter((m) => m.on === false).map((m) => m.track));
check("S turns every other track's strip off, and dims them", cOffs.length === (await song()).trackOrder.length - 1 && !cOffs.includes(ct1) && (await page.locator(".cstrip.track.muted").count()) === cOffs.length, JSON.stringify(cOffs));
await page.locator(`.cstrip[data-track="${ct1}"] .msb`, { hasText: "S" }).click();
await settle();
const cMf = page.locator(`.cstrip.master .cvfader`);
await cMf.focus();
await page.keyboard.press("ArrowDown");
await settle();
const cMv = (await song()).masterVolume;
check("the Master's fader writes the song's master volume and the engine gets its gain", typeof cMv === "number" && cMv < 1 && Math.abs(await page.evaluate(() => window.fhTest.ai.engine.master) - Math.pow(10, (40 * Math.log10(Math.round(cMv * 127) / 127)) / 20)) < 1e-9, String(cMv));
await page.locator(".cstrip.master .cvfader").dblclick();
await settle();
check("double click puts the Master back at 0 dB", (await song()).masterVolume === undefined);
await page.getByRole("button", { name: "Estrecho" }).click();
await settle();
check("«Estrecho» narrows every track strip", (await page.locator(".cstrip.track.narrow").count()) === cStripCount);
await page.getByRole("button", { name: "Normal" }).click();
await page.getByRole("button", { name: "Ampliar" }).click();
await settle();
check("«Ampliar» hides the arrangement and «Reducir» brings it back", (await page.locator(".arrsplit").count()) === 0 && (await page.getByRole("button", { name: "Reducir" }).count()) === 1);
await page.getByRole("button", { name: "Reducir" }).click();
await settle();
const cLoadShown = await page.locator(".load").count();
check("«Carga» shows only while the engine gives its load", cLoadShown === 0 || (await page.locator(".load").innerText()).includes("Carga"));
await page.evaluate(() => (window.fhTest.ai.engine.load = { avgLoad: 0.8, maxLoad: 0.9, dropouts: 0 }));
await page.waitForTimeout(1300);
check("«Carga» turns amber from 70 %", (await page.locator(".load.hot").count()) === 1 && /80 %/.test(await page.locator(".load").innerText()));
// Typed values (03/11/2026): one click on the dB or the pan opens the field.
await page.locator(`.cstrip[data-track="${ct0}"] button.cdb`).click();
await page.keyboard.type("-6");
await page.keyboard.press("Enter");
await settle();
check("a click on the dB lets you type the volume", Math.abs(40 * Math.log10(Math.round((await song()).tracks[ct0].volume * 127) / 127) + 6) < 0.35, String((await song()).tracks[ct0].volume));
await page.locator(`.cstrip[data-track="${ct0}"] button.cval`).click();
await page.keyboard.type("L30");
await page.keyboard.press("Enter");
await settle();
check("a click on the pan lets you type it", (await song()).tracks[ct0].pan === -0.3);
await page.locator(".cstrip.master button.cdb").click();
await page.keyboard.type("-3");
await page.keyboard.press("Enter");
await settle();
check("the Master's dB can be typed too", Math.abs(40 * Math.log10(Math.round((await song()).masterVolume * 127) / 127) + 3) < 0.35);
await page.locator(".cstrip.master button.cdb").click();
await page.keyboard.type("hola");
await page.keyboard.press("Enter");
await settle();
check("text that is not a volume leaves it as it was", Math.abs(40 * Math.log10(Math.round((await song()).masterVolume * 127) / 127) + 3) < 0.35);
await page.keyboard.press("F2");
await settle();
check("F2 goes back to the editor", (await page.locator(".console").count()) === 0 && (await page.locator("section.roll").count()) === 1);

// One Mezcla / Editor button (proposal, 03/11/2026): it says where it takes you, in both bars.
await page.locator(".rtools .modeb").click();
await settle();
check("«Mezcla» in the piano roll's bar opens the console", (await page.locator(".console").count()) === 1);
check("in the console the same button says «Editor»", /Editor/.test(await page.locator(".ctoolbar .modeb").innerText()));
await page.locator(".ctoolbar .modeb").click();
await settle();
check("«Editor» goes back to the piano roll", (await page.locator("section.roll").count()) === 1);

// A shorter arrangement that scrolls (03/11/2026): the lanes follow, nothing goes black.
await page.evaluate(() => window.fhTest.view.set({ arrHeight: 170 }));
await settle();
await page.evaluate(() => (document.querySelector(".arr").scrollTop = 140));
await page.waitForTimeout(200);
const arrScroll = await page.evaluate(() => {
  const a = document.querySelector(".arr");
  const c = document.querySelector(".lanes canvas");
  return { scroll: a.scrollTop, top: c.getBoundingClientRect().top - a.getBoundingClientRect().top, h: c.getBoundingClientRect().height, view: a.clientHeight };
});
check("the lanes' canvas stays in view when the arrangement scrolls", arrScroll.scroll > 0 && Math.abs(arrScroll.top) < 1 && Math.abs(arrScroll.h - arrScroll.view) < 2, JSON.stringify(arrScroll));
const laneBox = await page.locator(".lanes canvas").first().boundingBox();
await page.mouse.click(laneBox.x + 30, laneBox.y + laneBox.height - 12);
await settle();
const picked = await page.evaluate(() => {
  const s = window.fhTest.replica.song;
  const a = document.querySelector(".arr");
  const lane = Math.floor((a.clientHeight - 12 + a.scrollTop - 22) / (document.querySelector(".thdr").getBoundingClientRect().height + 0 || 54));
  return { active: s.context.activeTrackId, under: s.trackOrder[Math.min(lane, s.trackOrder.length - 1)] };
});
check("a click on a scrolled lane picks the track under the mouse", picked.active === picked.under, JSON.stringify(picked));
await page.evaluate(() => window.fhTest.view.set({ arrHeight: null }));

// F2.2 part C1: effects in the console. Ozone is a favourite, so the short «+» menu has it.
await page.evaluate(() => window.fhTest.audio.updateSoundPrefs((p) => ({ ...p, favorites: [...p.favorites, "plugin:VST3-Ozone 11-3"] })));
await page.evaluate(() => window.fhTest.view.set({ bottom: "mix", mixNarrow: false, mixMax: false }));
await settle();
const fxTrack = (await song()).trackOrder[0];
const fxStrip = page.locator(`.cstrip[data-track="${fxTrack}"]`);
await fxStrip.locator("button.cslot.add").click();
await menuItem("EQ").click();
await settle();
let fxChain = (await song()).tracks[fxTrack].inserts ?? [];
check("«+» › EQ adds an EQ to the track, with its parameters", fxChain.length === 1 && fxChain[0].kind === "eq" && fxChain[0].params.lowMidFreq === 400, JSON.stringify(fxChain));
const fxSent = await page.evaluate((id) => window.fhTest.ai.engine.inserts.get(window.fhTest.audio.stripOf(window.fhTest.replica.song.tracks[id])), fxTrack);
check("the engine gets the track's chain", fxSent?.length === 1 && fxSent[0].kind === "eq" && fxSent[0].params.lowMidFreq === 400, JSON.stringify(fxSent));
await fxStrip.locator("button.cslot.add").click();
await menuItem("Compresor").click();
await settle();
await fxStrip.locator("button.cslot.add").click();
await page.locator(".menu [role=menuitem]", { hasText: "Ozone 11" }).first().click();
await settle();
fxChain = (await song()).tracks[fxTrack].inserts;
check("a plugin effect goes in the chain as which plugin it is", fxChain.length === 3 && fxChain[2].kind === "plugin" && fxChain[2].plugin.name === "Ozone 11");
await fxStrip.locator(".cslot[data-fx]").nth(2).dblclick();
await settle();
check("double click on a plugin effect opens its window", await page.evaluate((id) => window.fhTest.ai.engine.shownInserts.includes(id), fxChain[2].id));
// Drag the compressor before the EQ.
await fxStrip.locator(".cslot[data-fx]").nth(1).dragTo(fxStrip.locator(".cslot[data-fx]").nth(0));
await settle();
check("dragging a slot reorders the chain", (await song()).tracks[fxTrack].inserts.map((x) => x.kind).join() === "compressor,eq,plugin", (await song()).tracks[fxTrack].inserts.map((x) => x.kind).join());
// Down (04/11/2026): the first one onto the lower half of the second goes after it.
{
  const second = fxStrip.locator(".cslot[data-fx]").nth(1);
  const box = await second.boundingBox();
  await fxStrip.locator(".cslot[data-fx]").nth(0).dragTo(second, { targetPosition: { x: box.width / 2, y: box.height - 3 } });
  await settle();
  check("dragging a slot down onto the next one puts it after it", (await song()).tracks[fxTrack].inserts.map((x) => x.kind).join() === "eq,compressor,plugin", (await song()).tracks[fxTrack].inserts.map((x) => x.kind).join());
  await page.keyboard.press("Control+z");
  await settle();
}
// To another strip.
const fxOther = (await song()).trackOrder[1];
await fxStrip.locator(".cslot[data-fx]").nth(0).dragTo(page.locator(`.cstrip[data-track="${fxOther}"] button.cslot.add`));
await settle();
check("dragging a slot onto another strip moves the effect there", (await song()).tracks[fxOther].inserts?.[0]?.kind === "compressor" && (await song()).tracks[fxTrack].inserts.length === 2);
await page.keyboard.press("Control+z");
await settle();
check("one undo brings it back", (await song()).tracks[fxTrack].inserts.length === 3 && !(await song()).tracks[fxOther].inserts);
// Bypass from the menu.
await fxStrip.locator(".cslot[data-fx]").nth(1).click({ button: "right" });
await menuItem("Anular").click();
await settle();
check("«Anular» bypasses the effect and the slot shows it", (await song()).tracks[fxTrack].inserts[1].bypass === true && (await fxStrip.locator(".cslot.byp").count()) === 1);
// A name of the user's (04/11/2026).
await fxStrip.locator(".cslot[data-fx]").nth(0).click({ button: "right" });
await menuItem("Cambiar nombre").click();
await page.keyboard.press("Control+a");
await page.keyboard.type("Compresor voces");
await page.keyboard.press("Enter");
await settle();
check("«Cambiar nombre» gives the effect the user's name, shown in its slot", (await song()).tracks[fxTrack].inserts[0].name === "Compresor voces" && /Compresor voces/.test(await fxStrip.locator(".cslot[data-fx]").nth(0).innerText()));
check("its tooltip still says what it is", /Compresor voces · Compresor/.test(await fxStrip.locator(".cslot[data-fx]").nth(0).getAttribute("title")));
await fxStrip.locator(".cslot[data-fx]").nth(0).click({ button: "right" });
await menuItem("Volver a llamarlo Compresor").click();
await settle();
check("and it can go back to its own name", !("name" in (await song()).tracks[fxTrack].inserts[0]));
// Supr removes the selected effect, not notes.
const notesBefore = Object.keys((await song()).notes).length;
await fxStrip.locator(".cslot[data-fx]").nth(0).click();
await page.keyboard.press("Delete");
await settle();
check("Supr removes the selected effect and no notes", (await song()).tracks[fxTrack].inserts.length === 2 && Object.keys((await song()).notes).length === notesBefore);
// The Master's chain.
await page.locator(".cstrip.master button.cslot.add").click();
await menuItem("Limitador").click();
await settle();
check("the Master takes effects too", (await song()).masterInserts?.[0]?.kind === "limiter" && (await page.evaluate(() => window.fhTest.ai.engine.inserts.get(-1)?.[0]?.kind)) === "limiter");
// A plugin that fails is marked.
await page.evaluate(() => (window.fhTest.ai.engine.failPlugin = "VST3-Ozone 11-3"));
await fxStrip.locator("button.cslot.add").click();
await page.locator(".menu [role=menuitem]", { hasText: "Ozone 11" }).first().click();
await settle();
check("a plugin effect that cannot load is marked in amber with why", (await fxStrip.locator(".cslot.bad").count()) >= 1 && /no se pudo cargar/.test(await fxStrip.locator(".cslot.bad").last().getAttribute("title")));
// 04/11/2026: the «+» menu stays short; the whole list is in Sonidos › Efectos, folded.
await fxStrip.locator("button.cslot.add").click();
const plusItems = await page.locator(".menu [role=menuitem]").allInnerTexts();
check("«+» lists Four Hands' effects, the favourites and «Todos los efectos…», not every plugin", plusItems.some((x) => /^EQ$/.test(x)) && plusItems.some((x) => /Ozone 11/.test(x)) && plusItems.some((x) => /Todos los efectos/.test(x)), JSON.stringify(plusItems));
await page.locator(".menu [role=menuitem]", { hasText: "Todos los efectos" }).click();
await settle();
check("«Todos los efectos…» opens Sonidos with the effects", (await page.getByRole("radio", { name: "Efectos" }).getAttribute("aria-checked")) === "true" && (await page.locator("[data-effect]").count()) === 0 && (await page.locator(".sndgh").count()) > 0);
await page.locator(".sndgh", { hasText: "Ecualizadores" }).click();
await settle();
const fxBefore = (await song()).tracks[fxTrack].inserts.length;
await page.locator('[data-effect="fx:eq"]').dblclick();
await settle();
check("double click on an effect in Sonidos adds it to the active track", (await song()).tracks[fxTrack].inserts.length === fxBefore + 1 && (await song()).tracks[fxTrack].inserts.at(-1).kind === "eq");
await page.locator('[data-effect="fx:eq"]').dragTo(fxStrip.locator(".cslot[data-fx]").nth(0));
await settle();
check("dragging an effect from Sonidos onto a slot puts it there", (await song()).tracks[fxTrack].inserts.length === fxBefore + 2 && (await song()).tracks[fxTrack].inserts[0].kind === "eq");
await page.locator(".sndfor .linkbtn").click();
await settle();
const masterBefore = (await song()).masterInserts?.length ?? 0;
await page.locator('[data-effect="fx:eq"]').dblclick();
await settle();
check("«al Máster» sends the effects there", ((await song()).masterInserts?.length ?? 0) === masterBefore + 1);
await page.getByRole("radio", { name: "Instrumentos" }).click();
await page.evaluate(() => window.fhTest.view.set({ bottom: "editor" }));

// F2.2 part C2: the window of Four Hands' own effects.
await page.evaluate(() => window.fhTest.view.set({ bottom: "mix" }));
await settle();
const winTrack = (await song()).trackOrder[3];
await page.evaluate(async (t) => {
  await window.fhTest.replica.run("x", [{ type: "addInsert", target: t, spec: { kind: "eq" } }, { type: "addInsert", target: t, spec: { kind: "compressor" } }]);
}, winTrack);
await settle();
const [eqId, compId] = (await song()).tracks[winTrack].inserts.map((x) => x.id);
await page.locator(`.cslot[data-fx="${eqId}"]`).dblclick();
await settle();
check("double click on an own effect opens its window", (await page.locator(".fxwin.eq").count()) === 1 && /EQ/.test(await page.locator(".fxtitle").innerText()));
// Drag band 4 (high-mid) up: its gain rises, one undo step.
{
  const box = await page.locator(".fxcurve canvas").boundingBox();
  const pt = await page.locator(".fxpt").nth(3).boundingBox();
  await page.mouse.move(pt.x + pt.width / 2, pt.y + pt.height / 2);
  await page.mouse.down();
  await page.mouse.move(pt.x + pt.width / 2, box.y + box.height * 0.25, { steps: 4 });
  await page.mouse.up();
  await settle();
  const eq = (await song()).tracks[winTrack].inserts[0];
  check("dragging an EQ point up raises that band's gain", eq.params.highMidGain > 3, String(eq.params.highMidGain));
  const sent = await page.evaluate((id) => [...window.fhTest.ai.engine.inserts.values()].flat().find((x) => x.id === id)?.params.highMidGain, eqId);
  check("the engine gets the new gain", sent === eq.params.highMidGain, String(sent));
  await page.keyboard.press("Control+z");
  await settle();
  check("one undo puts the band back", (await song()).tracks[winTrack].inserts[0].params.highMidGain === 0);
}
// A typed value in a band.
await page.locator(".fxband").nth(2).locator("button.fxval").first().click();
await page.keyboard.press("Control+a");
await page.keyboard.type("250");
await page.keyboard.press("Enter");
await settle();
check("a frequency can be typed in its band", (await song()).tracks[winTrack].inserts[0].params.lowMidFreq === 250);
// The AI changes it: the window follows.
await page.evaluate(async (id) => window.fhTest.replica.run("x", [{ type: "updateInsert", id, changes: { params: { highGain: 4 } } }]), eqId);
await settle();
check("what changes in the song shows in the window at once", /\+4,0 dB/.test(await page.locator(".fxband").nth(4).innerText()));
await page.locator(".fxhead .tgl[aria-pressed]").click();
await settle();
check("«Activo» in the header bypasses the effect", (await song()).tracks[winTrack].inserts[0].bypass === true && (await page.locator(".fxwin.byp").count()) === 1);
await page.keyboard.press("Escape");
await settle();
check("Esc closes the window", (await page.locator(".fxwin").count()) === 0);
// The compressor: its faders, and its reduction meter.
await page.evaluate(() => (window.fhTest.ai.engine.reduction = 6));
await page.locator(`.cslot[data-fx="${compId}"]`).dblclick();
await settle();
await page.waitForTimeout(200);
check("the compressor's window shows how much it reduces", (await page.locator(".fxwin.compressor").count()) === 1 && /6,0/.test(await page.locator(".fxgrval").innerText()));
await page.locator(".fxrow").nth(1).locator(".fader").focus();
await page.keyboard.press("ArrowRight");
await settle();
check("a fader in the window changes its parameter (ratio)", (await song()).tracks[winTrack].inserts[1].params.ratio > 3, String((await song()).tracks[winTrack].inserts[1].params.ratio));
await page.locator(".fxhead .ibtn").click();

// FX4 (25/12/2026): the window of Curves: a ready-made curve, then drawing it by hand.
await page.keyboard.press("Escape");
await page.evaluate((t) => window.fhTest.replica.run("x", [{ type: "addInsert", target: t, spec: { kind: "curves" } }]), winTrack);
await settle();
{
  const curve = async () => (await song()).tracks[winTrack].inserts.at(-1).curves?.volume?.map((p) => [p.x, p.y, p.shape ?? "line"]) ?? null;
  await page.locator(`.cslot[data-fx="${(await song()).tracks[winTrack].inserts.at(-1).id}"]`).dblclick();
  await settle();
  check("Curves opens without a curve and offers some", (await page.locator(".fxwin.curves .cvnone .cvtool").count()) === 4);
  await page.locator(".cvnone .cvtool", { hasText: "Sube" }).click();
  await settle();
  check("…and one click puts it", JSON.stringify(await curve()) === '[[0,0,"line"],[1,1,"line"]]', JSON.stringify(await curve()));
  const box = await page.locator(".cved canvas").boundingBox();
  const at = (x, y) => [box.x + 58 + x * 690, box.y + 224 - y * 210];
  await page.mouse.click(...at(0.5, 0.1));
  await settle();
  check("a click with the arrow adds a point on the grid", JSON.stringify((await curve())[1]) === '[0.5,0.1,"line"]', JSON.stringify(await curve()));
  await page.keyboard.press("2");
  await page.mouse.move(...at(0.05, 0.02));
  await page.mouse.down();
  await page.mouse.move(...at(0.2, 0.02), { steps: 6 });
  await page.mouse.up();
  await settle();
  check("the pencil paints cells, in one undo step", (await curve()).filter((p) => p[2] === "hold").length === 2 && /^dibujaste la curva de volumen/.test(await lastLabel()), JSON.stringify(await curve()));
  check("…and its key does not change the piano roll's tool", (await page.evaluate(() => window.fhTest.view.state.tool)) !== "pencil");
  await page.evaluate(() => window.fhTest.ai.request({ type: "undo" }));
  await settle();
  check("…and it undoes at once", (await curve()).length === 3, JSON.stringify(await curve()));
  await page.keyboard.press("1");
  await page.mouse.click(...at(0.5, 0.1));
  await page.keyboard.press("Delete");
  await settle();
  check("Supr takes the chosen point away, not notes", (await curve()).length === 2, JSON.stringify(await curve()));
  // FX5: the bands it acts on, and the distortion.
  const params = async () => (await song()).tracks[winTrack].inserts.at(-1).params;
  await page.locator(".cvzone", { hasText: "Medios" }).click();
  await settle();
  check("a click on a band turns it off", (await params()).volumeBands === 5 && (await page.locator(".cvzone.on").count()) === 2, String((await params()).volumeBands));
  const cut = await page.locator(".cvcut button").first().boundingBox();
  await page.mouse.move(cut.x + 10, cut.y + 8);
  await page.mouse.down();
  await page.mouse.move(cut.x + 80, cut.y + 8, { steps: 5 });
  await page.mouse.up();
  await settle();
  check("a cut is dragged", (await params()).cross1 > 350 && (await params()).cross1 < 450, String((await params()).cross1));
  await page.locator(".cvcut button").last().click();
  await page.keyboard.type("2,5 kHz");
  await page.keyboard.press("Enter");
  await settle();
  check("…or typed with a click", (await params()).cross2 === 2500, String((await params()).cross2));
  await page.locator(".cvmod", { hasText: "Distorsión" }).click();
  await page.locator(".cvnone .cvtool", { hasText: "Golpe" }).click();
  await settle();
  await page.locator(".cvpars .tgl", { hasText: "Pliegue" }).click();
  await settle();
  check("the distortion has its curve and its character, on all the bands", (await song()).tracks[winTrack].inserts.at(-1).curves.distortion.length === 2 && (await params()).distortionType === 2 && (await params()).distortionBands === 0);
  // The last four (FX5, second part): eight cards in one row, the noise with what it listens to, the
  // width and the pan around their middle.
  const cards = page.locator(".cvmod");
  const tops = await cards.evaluateAll((all) => new Set(all.map((c) => Math.round(c.getBoundingClientRect().top))).size);
  check("there are eight curves, in the order of the signal and in one row", (await cards.locator("b").allInnerTexts()).join() === "Tiempo,Bits,Distorsión,Filtro,Ruido,Volumen,Anchura,Paneo" && tops === 1, (await cards.locator("b").allInnerTexts()).join());
  const tall = async () => Math.round((await page.locator(".fxwin.curves").boundingBox()).height);
  const before = await tall();
  await cards.nth(4).click();
  await page.locator(".cvnone .cvtool", { hasText: "Sube a golpes" }).click();
  await settle();
  await page.locator(".cvpars .tgl", { hasText: "El nivel general" }).click();
  await settle();
  check("the noise listens to the mids and highs, and follows what it is told", /Escucha/.test(await page.locator(".cvbands").innerText()) && (await page.locator(".cvzone.on").count()) === 2 && (await params()).noiseFollows === 1);
  await cards.nth(7).click();
  await page.locator(".cvnone .cvtool", { hasText: "Lado a lado" }).click();
  await settle();
  const pan = async () => (await song()).tracks[winTrack].inserts.at(-1).curves.pan.map((p) => p.y);
  await page.mouse.move(...at(0.5, 0));
  await page.mouse.down();
  await page.mouse.move(...at(0.5, 0.3), { steps: 4 });
  await page.mouse.move(...at(0.5, 0.485), { steps: 4 });
  await page.mouse.up();
  await settle();
  check("a point of the pan stays in the centre when it is near", (await pan())[1] === 0.5 && /centro/.test(await page.locator(".cvrow.point").innerText()), JSON.stringify(await pan()));
  await page.locator(".cvrow.point .fxval").nth(1).click();
  await page.keyboard.press("Control+a");
  await page.keyboard.type("-50");
  await page.keyboard.press("Enter");
  await settle();
  check("…and it is typed from -100 to 100", (await pan())[1] === 0.25 && /izq\. 50 %/.test(await page.locator(".cvrow.point").innerText()), JSON.stringify(await pan()));
  await cards.nth(1).click();
  await page.locator(".cvnone .cvtool", { hasText: "Se rompe" }).click();
  await settle();
  check("the window is as tall with any curve", (await tall()) === before && /3 bits/.test(await page.locator(".cvpars").innerText()), `${before} ${await tall()}`);
  await cards.nth(2).click();
  await settle();
  // What automation moves says so, and can be taken away from there.
  await page.evaluate((o) => window.fhTest.replica.run("x", [{ type: "setAutomation", owner: o.t, key: `fx:${o.id}:distortionAmount`, points: [{ tick: 0, value: 0 }, { tick: 96000, value: 0 }] }]), { t: winTrack, id: (await song()).tracks[winTrack].inserts.at(-1).id });
  await settle();
  check("an automated parameter says so in the window, with its value here", /Cantidad de distorsión: lo mueve la automatización. Aquí está en 0 %/.test(await page.locator(".fxauto").innerText()));
  await page.locator(".fxauto .tgl", { hasText: "Quitar" }).click();
  await settle();
  check("…and its automation can be removed there", (await page.locator(".fxauto").count()) === 0 && !Object.keys((await song()).tracks[winTrack].automation ?? {}).some((k) => k.includes("distortionAmount")));
  await page.keyboard.press("Escape");
}

// F2.2 part D (04/11/2026): buses and sends in the console. A song starts without buses; the user
// makes a «Reverb» bus with Four Hands' reverb (b1).
await page.evaluate(() => window.fhTest.view.set({ bottom: "mix", mixNarrow: false, mixMax: true }));
await settle();
check("a song starts without buses: no divider", (await song()).buses === undefined && (await page.locator(".cdivider").count()) === 0);
check("without buses the engine gets an empty routing", JSON.stringify((await page.evaluate(() => window.fhTest.ai.engine.routing))?.order) === "[]");
await page.evaluate(async () => {
  const r = window.fhTest.replica;
  await r.run("x", [{ type: "addBus", spec: { name: "Reverb" } }]);
  await r.run("x", [{ type: "addInsert", target: "b1", spec: { kind: "reverb" } }]);
});
await settle();
// A track with no sends yet.
const bTrack = await page.evaluate(() => { const s = window.fhTest.replica.song; return s.trackOrder.find((id) => !s.tracks[id].sends && !s.tracks[id].output); });
const bStrip = page.locator(`.cstrip[data-track="${bTrack}"]`);
check("the console has the «Buses» divider and the «Reverb» bus with its reverb", (await page.locator(".cdivider", { hasText: "Buses" }).count()) === 1 && (await page.locator('.cstrip.bus[data-bus="b1"] .cslot', { hasText: "Reverb" }).count()) === 1);
let routing = await page.evaluate(() => window.fhTest.ai.engine.routing);
check("the engine gets the routing: the Reverb bus; the instruments' own reverb stays in the engine", routing?.order?.length === 1 && routing.buses[0].out === -1 && routing.instrumentReverb === -1, JSON.stringify(routing));
await bStrip.locator("button.csend.add").click();
await menuItem("Reverb").click();
await settle();
check("«+ envío» › Reverb sends the track to the Reverb bus at half", JSON.stringify((await song()).tracks[bTrack].sends) === JSON.stringify([{ bus: "b1", level: 0.5 }]), JSON.stringify((await song()).tracks[bTrack].sends));
routing = await page.evaluate(() => window.fhTest.ai.engine.routing);
check("and the engine gets the send", routing.strips.some((r) => r.sends.length === 1 && r.sends[0].level === 0.5 && !r.sends[0].pre), JSON.stringify(routing.strips));
const sendBar = bStrip.locator('.csend[data-send="b1"]');
const sbb = await sendBar.boundingBox();
await page.mouse.move(sbb.x + sbb.width / 2, sbb.y + sbb.height / 2);
await page.mouse.down();
await page.mouse.move(sbb.x + sbb.width * 0.25, sbb.y + sbb.height / 2, { steps: 4 });
await page.mouse.up();
await settle();
const lowered = (await song()).tracks[bTrack].sends[0].level;
check("dragging the send to the left lowers it", lowered < 0.5 && lowered > 0.1, String(lowered));
await page.keyboard.press("Control+z");
await settle();
check("one undo puts the send back", (await song()).tracks[bTrack].sends[0].level === 0.5);
await sendBar.click({ button: "right" });
await menuItem("Antes del fader").click();
await settle();
check("right click › Antes del fader makes it pre-fader", (await song()).tracks[bTrack].sends[0].pre === true && (await page.locator('.csend.pre[data-send="b1"]').count()) === 1);
// The output: a new bus for the track, named in place.
await bStrip.locator("button.cout").click();
await menuItem("Nuevo bus…").click();
await settle();
check("the output › Nuevo bus… makes a bus and sends the track into it", (await song()).tracks[bTrack].bus === "b2" && (await song()).buses.b2 !== undefined);
await page.keyboard.press("Control+a");
await page.keyboard.type("Voces");
await page.keyboard.press("Enter");
await settle();
check("the new bus's name is typed in place", (await song()).buses.b2.name === "Voces" && /→ Voces/.test(await bStrip.locator("button.cout").innerText()));
check("a bus with tracks going in says it is a subgroup", /Subgrupo/.test(await page.locator('.cstrip.bus[data-bus="b2"] .cinst').innerText()));
await page.locator('.cstrip.bus[data-bus="b2"] .cvfader').focus();
await page.keyboard.press("ArrowDown");
await settle();
const vBus = (await song()).buses.b2.volume;
const vSent = await page.evaluate(() => window.fhTest.ai.engine.buses.find((b) => b.id === "b2"));
check("the bus's fader writes its volume and the engine gets the gain", vBus < 1 && vSent && Math.abs(vSent.gain - Math.pow(10, (40 * Math.log10(Math.round(vBus * 127) / 127)) / 20)) < 1e-9, JSON.stringify(vSent));
await page.locator('.cstrip.bus[data-bus="b2"] .msb', { hasText: "S" }).click();
await settle();
const soloOn = await page.evaluate(() => window.fhTest.ai.engine.mix.filter((m) => m.on !== false && m.track).map((m) => m.track));
check("S on a bus keeps on only what goes into it", JSON.stringify(soloOn) === JSON.stringify([bTrack]), JSON.stringify(soloOn));
await page.locator('.cstrip.bus[data-bus="b2"] .msb', { hasText: "S" }).click();
await settle();
// A bus cannot go into one that already goes into it.
await page.locator('.cstrip.bus[data-bus="b1"] button.cout').click();
await menuItem("Voces").click();
await settle();
await page.locator('.cstrip.bus[data-bus="b2"] button.cout').click();
check("a bus's output menu leaves out the buses that would loop", (await page.locator(".menu [role=menuitem]", { hasText: "Reverb" }).count()) === 0);
await page.keyboard.press("Escape");
await page.keyboard.press("Control+z");
await settle();
// Supr deletes the selected bus: the track goes back to the Master, with a notice.
await page.locator('.cstrip.bus[data-bus="b2"] .cname').click();
await page.keyboard.press("Delete");
await settle();
check("Supr deletes the selected bus and its track goes back to the Master", (await song()).buses.b2 === undefined && (await song()).tracks[bTrack].bus === undefined);
check("a notice says where its tracks went", /Voces.*Máster/.test(await page.locator(".notice").first().innerText().catch(() => "")), await page.locator(".notice").first().innerText().catch(() => "none"));
await page.keyboard.press("Control+z");
await settle();
check("one undo brings the bus back, with its track", (await song()).buses.b2?.name === "Voces" && (await song()).tracks[bTrack].bus === "b2");
await page.getByRole("button", { name: "Añadir bus" }).click();
await settle();
check("«Añadir bus» adds a bus after the others", JSON.stringify((await song()).busOrder) === JSON.stringify(["b1", "b2", "b3"]));
await page.keyboard.press("Escape");
// 04/11/2026: Four Hands' delay, in time with the song or in ms.
await page.locator('.cstrip.bus[data-bus="b1"] button.cslot.add').click();
await menuItem("Delay").click();
await settle();
const dly = (await song()).buses.b1.inserts.find((x) => x.kind === "delay");
check("«+» › Delay adds the delay, in time with the song (a quarter note)", dly?.params.sync === 1 && dly.params.note === 8, JSON.stringify(dly));
await page.locator(`.cslot[data-fx="${dly.id}"]`).dblclick();
await settle();
check("its window shows the note value", (await page.locator(".fxwin.delay").count()) === 1 && /Negra/.test(await page.locator(".fxwin.delay").innerText()));
await page.locator(".fxwin.delay .fxrow", { hasText: "Al tempo" }).locator("button.tgl").click();
await settle();
check("«Al tempo» off: the time in ms instead of the note", (await song()).buses.b1.inserts.find((x) => x.id === dly.id).params.sync === 0 && /375 ms/.test(await page.locator(".fxwin.delay").innerText()));
await page.keyboard.press("Escape");
await page.keyboard.press("Escape");
await page.evaluate(() => window.fhTest.view.set({ bottom: "editor", mixMax: false }));

// Library cards (05/11/2026): a plugin track gets a card in the user's catalog, edits it in Pista,
// and the same card links to another track from «Usar otra ficha…».
const libTrack = (await song()).trackOrder[0];
await page.evaluate(async (id) => {
  const r = window.fhTest.replica;
  await r.run("x", [{ type: "updateTrack", id, changes: { output: "plugin", plugin: { id: "VST3-Kontakt 8-1", name: "Kontakt 8" } } }]);
  r.setContext({ activeTrackId: id });
  window.fhTest.view.set({ panelOpen: true, panelTab: "track" });
}, libTrack);
await settle();
check("a plugin track without a card shows «Sin ficha» in Pista", /Sin ficha/.test(await page.locator(".tclibsec").innerText().catch(() => "")));
await page.getByRole("button", { name: "Crear ficha" }).click();
await settle();
check("«Crear ficha» links a new card (one undo step) and opens it to edit", !!(await song()).tracks[libTrack].library && (await page.locator(".tclib.edit").count()) === 1, JSON.stringify((await song()).tracks[libTrack].library));
await page.getByRole("radiogroup", { name: "Velocidad" }).getByRole("radio", { name: "Débil" }).click();
await page.getByLabel("Rango 1").fill("Do2");
await page.getByLabel("Rango 2").fill("Do6");
await page.locator(".tclib .lchip.add").click();
await page.getByLabel("Nota", { exact: true }).fill("Do1");
await page.getByLabel("Articulación", { exact: true }).fill("Sustain");
await page.getByLabel("Articulación", { exact: true }).press("Enter");
await page.getByRole("button", { name: "Guardar" }).click();
await settle();
const libText = await page.locator(".tclibsec .tclib").innerText().catch(() => "");
check("«Guardar» keeps the card: velocity, range and articulations, filled by the user", /Débil/.test(libText) && /Do2\s*–\s*Do6/.test(libText) && /Do1 Sustain/.test(libText) && /en Kontakt, C1\s*–\s*C5/.test(libText) && /Rellenada por ti/.test(libText), libText);
await page.keyboard.press("Control+z");
await settle();
check("undo unlinks the card from the track (the card stays in the catalog)", !(await song()).tracks[libTrack].library && /Sin ficha/.test(await page.locator(".tclibsec").innerText()));
await page.getByRole("button", { name: "Usar otra ficha…" }).click();
await menuItem((await page.evaluate(() => window.fhTest.replica.song.tracks[window.fhTest.replica.song.trackOrder[0]].name))).click();
await settle();
check("«Usar otra ficha…» lists the catalog's cards and links the chosen one", !!(await song()).tracks[libTrack].library && /Do1 Sustain/.test(await page.locator(".tclibsec").innerText()));

// --- F2.4, AU3: automation lanes in the arrangement (ESTUDIO_AUTOMATIZACION.md, 5.5 and 9.1)
{
  await page.keyboard.press("Escape");
  await page.evaluate(() => {
    window.fhTest.view.set({ tool: "arrow", bottom: "editor", autoOpen: [], laneHeights: {} });
    return window.fhTest.replica.run("x", [{ type: "setAutomation", owner: "t1", key: "vol", points: [{ tick: 0, value: -6 }] }]);
  });
  await settle();
  check("a lane does not open by itself", (await page.locator(".alh").count()) === 0);
  await page.locator(".thdr .autob:not(.none)").first().click();
  await settle();
  check("the A badge opens the track's lanes", (await page.locator(".alh").count()) === 1 && /Volumen/.test(await page.locator(".alh").first().innerText()));
  const lanes = await page.locator(".lanes canvas:not(.playhead-layer)").boundingBox();
  const lh = await page.locator(".alh").first().boundingBox();
  const at = (fx, fy) => ({ x: lanes.x + lanes.width * fx, y: lh.y + 4 + (lh.height - 9) * fy });
  const points = async () => (await song()).tracks.t1.automation?.vol?.points ?? [];
  const before = (await song()).trackOrder.map((id) => (s) => s).length;
  // Arrow: a click adds a point where it is; dragging it moves it.
  let p = at(0.5, 0.25);
  await page.mouse.click(p.x, p.y);
  await settle();
  check("a click on a lane adds a point there", (await points()).length === 2, JSON.stringify(await points()));
  const added = (await points()).find((q) => q.tick > 0);
  await page.mouse.move(p.x, p.y);
  await page.mouse.down();
  await page.mouse.move(p.x + 4, p.y + 8, { steps: 4 });
  await page.mouse.up();
  await settle();
  const moved = (await points()).find((q) => q.tick > 0);
  check("dragging a point moves it (one undo step)", moved && moved.value < added.value, `${added?.value} → ${moved?.value}`);
  check("…with its line in the history", /punto/.test((await lastLabel()) ?? ""), await lastLabel());
  // Supr deletes the chosen point (and not the notes of the piano roll).
  const notesBefore = Object.keys((await song()).notes).length;
  await page.keyboard.press("Delete");
  await settle();
  check("Supr deletes the chosen point, not notes", (await points()).length === 1 && Object.keys((await song()).notes).length === notesBefore);
  // Pencil: a stroke writes the lane under it.
  await page.evaluate(() => window.fhTest.view.set({ tool: "pencil" }));
  const a = at(0.2, 0.2);
  const b = at(0.45, 0.8);
  await page.mouse.move(a.x, a.y);
  await page.mouse.down();
  await page.mouse.move(b.x, b.y, { steps: 12 });
  await page.mouse.up();
  await settle();
  const drawn = (await points()).length;
  check("the pencil draws the lane", drawn > 3 && /dibujaste/.test((await lastLabel()) ?? ""), `${drawn} points`);
  // Eraser: a stroke removes the points under it.
  await page.evaluate(() => window.fhTest.view.set({ tool: "eraser" }));
  const c = at(0.15, 0.5);
  const d = at(0.5, 0.5);
  await page.mouse.move(c.x, c.y);
  await page.mouse.down();
  await page.mouse.move(d.x, d.y, { steps: 6 });
  await page.mouse.up();
  await settle();
  check("the eraser removes the points it crosses", (await points()).length < drawn, `${drawn} → ${(await points()).length}`);
  await page.keyboard.press("Control+z");
  await settle();
  check("Ctrl+Z brings them back", (await points()).length === drawn);
  await page.evaluate(() => window.fhTest.view.set({ tool: "arrow" }));
  // The lane's height, dragging its bottom edge.
  const grip = await page.locator(".alresize").first().boundingBox();
  await page.mouse.move(grip.x + 20, grip.y + 3);
  await page.mouse.down();
  await page.mouse.move(grip.x + 20, grip.y + 63, { steps: 5 });
  await page.mouse.up();
  await settle();
  const tall = await page.locator(".alh").first().boundingBox();
  check("a lane grows by dragging its edge", tall.height > 80, tall.height);
  // Right click offers; it never deletes by itself.
  const e = at(0.8, 0.5);
  await page.mouse.click(e.x, e.y + (tall.height - lh.height) / 2, { button: "right" });
  await settle();
  const menu = page.locator(".menu, [role=menu]").last();
  check("right click opens the lane's menu, without deleting", (await points()).length === drawn && /Quitar esta automatización/.test(await menu.innerText()));
  await page.getByText("Quitar esta automatización").click();
  await settle();
  check("…and removing the lane from it", !(await song()).tracks.t1.automation);
  void before;
}

// --- Automating by hand (30/12/2026, docs/design.md, "Automating by hand")
{
  await page.keyboard.press("Escape");
  const owner = "t1";
  const start = await page.evaluate(async () => {
    const { view, replica, ai } = window.fhTest;
    view.set({ tool: "arrow", bottom: "editor", autoOpen: [], laneHeights: {}, arrHeight: null });
    await replica.run("x", [
      { type: "addInsert", target: "t1", spec: { kind: "compressor" } },
      { type: "addInsert", target: "t1", spec: { kind: "plugin", plugin: { id: "VST3-sala", name: "Sala Grande" } } },
    ]);
    const chain = replica.song.tracks.t1.inserts;
    const [comp, plug] = chain.slice(-2).map((x) => x.id);
    ai.engine.published[plug] = ["Mix", "Decay", "MIDI CC 0|1", "High Cut"].map((name, index) => ({ index, name, text: "51", label: "%", value: 0.51 }));
    return { comp, plug };
  });
  await settle();
  const auto = async () => (await song()).tracks[owner].automation ?? {};
  const picker = page.locator(".autopick");
  check("a track without automation has its «A» to start one", (await page.locator(".thdr .autob.none").count()) >= 1);
  await page.locator(".thdr .autob.none").first().click();
  await settle();
  check("…which opens the list of that track", /Automatizar en/.test(await picker.innerText()) && /Volumen/.test(await picker.innerText()) && /Umbral/.test(await picker.innerText()));
  check("a plugin comes folded, with how many parameters it has", /Sala Grande\s*3/.test(await picker.innerText()) && !/High Cut/.test(await picker.innerText()), await picker.innerText());
  const keysBefore = JSON.stringify(await song());
  await picker.locator("input").fill("cut sala");
  await settle();
  check("the search finds a plugin's parameter, and typing touches nothing of the song", (await picker.locator(".aprow").count()) === 1 && /Sala Grande: High Cut/.test(await picker.innerText()) && JSON.stringify(await song()) === keysBefore);
  await page.keyboard.press("Enter");
  await settle();
  const key = `fx:${start.plug}:#3`;
  check("choosing it starts its lane at the value it had, with its name", (await auto())[key]?.points.length === 1 && (await auto())[key].points[0].value === 0.51 && (await auto())[key].name === "High Cut", JSON.stringify(await auto()));
  check("…opens it, lights it up and says how to go on", (await picker.count()) === 0 && (await page.locator(".alh.fresh").count()) === 1 && (await page.locator(".autohint").count()) === 1);
  check("…and tells the strips over the plugins' windows", await page.evaluate((id) => JSON.stringify(window.fhTest.ai.engine.strips?.automated ?? []).includes(`"who":"${id}","indexes":[3]`), start.plug));
  await page.keyboard.press("Control+z");
  await settle();
  check("Ctrl+Z takes it away in one step", !(await auto())[key]);
  // The strip over a plugin's window: the last control moved.
  await page.evaluate((id) => window.fhTest.ai.engine.strip({ action: "touched", who: id, index: 1, name: "Decay" }), start.plug);
  await page.evaluate(() => window.fhTest.actions.automateMenu("t1", 300, 200));
  await settle();
  check("the last control moved comes first in the list", /LO ÚLTIMO QUE HAS MOVIDO\s*Sala Grande: Decay/i.test(await picker.innerText()), await picker.innerText());
  await page.keyboard.press("Escape");
  await settle();
  check("Esc closes the list", (await picker.count()) === 0);
  await page.evaluate((id) => window.fhTest.ai.engine.strip({ action: "automate", who: id, index: 1, name: "Decay" }), start.plug);
  await settle();
  check("the strip's button starts that control's lane", (await auto())[`fx:${start.plug}:#1`]?.points[0].value === 0.51);
  // One of Four Hands' own controls, from its window.
  await page.evaluate((id) => window.fhTest.actions.openEffectWindow(id), start.comp);
  await settle();
  const row = page.locator(".fxwin .fxrow", { hasText: "Umbral" });
  await row.hover();
  await row.locator(".fxab").click();
  await settle();
  check("the «A» beside a control starts its lane where it stands", (await auto())[`fx:${start.comp}:threshold`]?.points.length === 1);
  check("…stays lit, and the window says it is automated", (await row.locator(".fxab.on").count()) === 1 && /Umbral: lo mueve la automatización/.test(await page.locator(".fxauto").innerText()));
  await page.locator(".fxwin .fxrow", { hasText: "Ratio" }).click({ button: "right", position: { x: 20, y: 8 } });
  await settle();
  check("right click on a control offers to automate it", /Automatizar «Ratio»/.test(await page.locator(".menu").innerText()));
  await page.keyboard.press("Escape");
  await page.evaluate(() => (window.fhTest.actions.closeMenus(), window.fhTest.actions.closeEffectWindow()));
  // The menus.
  await page.evaluate(() => window.fhTest.actions.trackMenu("t1", 300, 120));
  await settle();
  await page.getByRole("menuitem", { name: "Automatizar…" }).click();
  await settle();
  check("«Automatizar…» in the track's menu opens the same list", (await picker.count()) === 1 && (await picker.locator(".aphdr").count()) >= 3);
  await page.keyboard.press("Escape");
  await page.evaluate((id) => window.fhTest.actions.effectMenu(id, 300, 300), start.plug);
  await settle();
  await page.getByRole("menuitem", { name: "Automatizar…" }).click();
  await settle();
  check("…and in an effect's, only that effect, unfolded", (await picker.locator(".aphdr").count()) === 1 && /High Cut/.test(await picker.innerText()));
  await page.keyboard.press("Escape");
  await page.evaluate(({ comp, plug }) => window.fhTest.replica.run("x", [{ type: "removeInsert", id: comp }, { type: "removeInsert", id: plug }]), start);
  await page.evaluate(() => window.fhTest.view.set({ autoOpen: [] }));
  await settle();
}

// A1 (ESTUDIO_PISTAS_AUDIO.md): audio files dropped on the tracks. The harness "adds" each as 40 s.
{
  await page.evaluate(() => window.fhTest.view.set({ arrZoom: null, arrHeight: null, bottom: "editor" }));
  await settle();
  const before = await song();
  const dropAudio = (selector, x, y, names) =>
    page.evaluate(
      ({ selector, x, y, names }) => {
        const dt = new DataTransfer();
        for (const n of names) dt.items.add(new File(["RIFF"], n));
        const el = document.querySelector(selector);
        const at = { clientX: x, clientY: y };
        el.dispatchEvent(new DragEvent("dragover", { dataTransfer: dt, bubbles: true, cancelable: true, ...at }));
        el.dispatchEvent(new DragEvent("drop", { dataTransfer: dt, bubbles: true, cancelable: true, ...at }));
      },
      { selector, x, y, names },
    );
  // Under the tracks: a new audio track for each file, in one step.
  const lanes = await page.locator(".lanes").boundingBox();
  const lastHdr = await page.locator(".thdr").last().boundingBox();
  await page.evaluate(() => (document.querySelector(".arr").scrollTop = 1e6));
  await settle();
  const below = await page.locator(".addtrack").boundingBox();
  await dropAudio(".lanes", lanes.x + 5, below.y + 4, ["Voz guía - toma 3.wav", "Lluvia.mp3"]);
  await page.waitForTimeout(400);
  let s = await song();
  const added = s.trackOrder.filter((id) => !before.trackOrder.includes(id)).map((id) => s.tracks[id]);
  check("audio dropped under the tracks makes an audio track for each file", added.length === 2 && added.every((t) => t.kind === "audio") && added[0].name === "Voz guía - toma 3", JSON.stringify(added.map((t) => t.name)));
  check("…each with its clip from where it fell, named after its file", added.every((t) => Object.values(s.parts).some((p) => p.trackId === t.id && p.audio?.length === 40)));
  check("…the first audio track of the song shows over the piano roll", added[0].guide === true && !added[1].guide);
  check("…in one step, with its label", (await lastLabel()) === "añadiste 2 audios en pistas nuevas", await lastLabel());
  check("the header says what it is", (await page.locator(`.thdr[title="${added[0].name}"] .tsnd`).innerText()).includes("Audio · 1 trozo"));
  check("the voice shows as a row over the piano roll", (await page.locator(".rlab.guidelab").allInnerTexts()).some((x) => /voz guía/i.test(x)));
  // On that track's row: the file goes after where it falls, on the same track.
  const hdr = await page.locator(`.thdr[title="${added[0].name}"]`).boundingBox();
  await dropAudio(".lanes", lanes.x + lanes.width * 0.9, hdr.y + hdr.height / 2, ["Puente.wav"]);
  await page.waitForTimeout(400);
  s = await song();
  const clips = Object.values(s.parts).filter((p) => p.trackId === added[0].id);
  check("audio dropped on an audio track's row goes on that track", clips.length === 2 && s.trackOrder.length === before.trackOrder.length + 2, JSON.stringify(clips.map((p) => p.name)));
  check("…its header counts its clips", (await page.locator(`.thdr[title="${added[0].name}"] .tsnd`).innerText()).includes("Audio · 2 trozos"));
  // Its card: the clips with their files, and «Ver sobre el piano roll».
  await page.evaluate((id) => window.fhTest.replica.setContext({ activeTrackId: id, selection: [] }), added[0].id);
  await page.evaluate(() => window.fhTest.view.set({ panelOpen: true, panelTab: "track" }));
  await settle();
  check("an audio track's card lists its clips and their files", (await page.locator(".tcclip").count()) === 2 && /Voz guía - toma 3\.wav/.test(await page.locator(".tcclips").innerText()));
  check("with an audio track active, the piano roll says it has no notes to edit", (await page.locator(".audionote").count()) === 1);
  // A4a: the chosen clip follows the song's tempo (the harness hears 90 BPM in every file).
  const chosen = clips[0].id;
  const clipNow = async () => (await song()).parts[chosen];
  await page.evaluate((id) => window.fhTest.view.set({ partSel: [id] }), chosen);
  await settle();
  const fit = page.locator(".clipfit");
  check("the chosen clip's card says the tempo heard in it, and nothing is written yet", (await fit.locator("#fit-tempo").inputValue()) === "90" && /detectado/.test(await fit.innerText()) && (await clipNow()).audio.bpm === undefined, await fit.innerText());
  const asWas = await clipNow();
  await fit.getByLabel("Seguir el tempo").click();
  await settle();
  let nowClip = await clipNow();
  const beats = (nowClip.audio.seconds * 90) / 60;
  check("«Seguir el tempo» makes the clip last its beats", nowClip.audio.follow === true && nowClip.audio.bpm === 90 && nowClip.audio.bpmFrom === "heard" && Math.abs((nowClip.end - nowClip.start) / 960 - beats) < 0.01, JSON.stringify(nowClip));
  check("…and says what it does to it", /De 90 a [\d,]+ BPM: un \d+ % más (lento|rápido)|suena tal cual|compás a compás/.test(await fit.innerText()), await fit.innerText());
  await fit.getByRole("button", { name: "×2" }).click();
  await settle();
  nowClip = await clipNow();
  check("×2 doubles its original tempo, now the user's", nowClip.audio.bpm === 180 && nowClip.audio.bpmFrom === "user" && /puesto por ti/.test(await fit.innerText()));
  await fit.locator("#fit-tempo").fill("105,5");
  await fit.locator("#fit-tempo").press("Enter");
  await settle();
  check("a tempo typed with a comma is taken", (await clipNow()).audio.bpm === 105.5 && (await fit.locator("#fit-tempo").inputValue()) === "105,5");
  await fit.locator("#fit-tempo").fill("9");
  await fit.locator("#fit-tempo").press("Enter");
  await settle();
  check("a tempo out of range is refused", (await clipNow()).audio.bpm === 105.5 && (await fit.locator("#fit-tempo").inputValue()) === "105,5");
  for (let i = 0; i < 3; i++) await page.evaluate(() => window.fhTest.ai.request({ type: "undo" }));
  await settle();
  check("each change is one undo step", JSON.stringify(await clipNow()) === JSON.stringify(asWas), JSON.stringify(await clipNow()));
  // A4b: its key (the harness hears B minor in every file; by here the song is in D minor).
  check("the card says the key heard in it", (await fit.locator("#fit-key").inputValue()) === "2:minor" && /detectada/.test(await fit.innerText()), await fit.innerText());
  await fit.getByLabel("Ajustar a la tonalidad").click();
  await settle();
  check("«Ajustar a la tonalidad» moves it to the song's, and says how far", /De Si menor a Re menor: \+3.semitonos\./.test(await fit.innerText()) && (await clipNow()).audio.toKey === true && (await clipNow()).audio.keyFrom === "heard", await fit.innerText());
  await fit.getByRole("button", { name: "Un semitono más" }).click();
  await settle();
  check("a semitone by hand goes on top", /\+4 en total/.test(await fit.innerText()) && (await clipNow()).audio.semitones === 1, await fit.innerText());
  await fit.locator("#fit-key").selectOption("4:major");
  await settle();
  check("audio in the other mode goes to the relative", /De Mi mayor a Fa mayor, que tiene las notas de Re menor: \+1.semitono\./.test(await fit.innerText()) && /puesta por ti/.test(await fit.innerText()), await fit.innerText());
  for (let i = 0; i < 3; i++) await page.evaluate(() => window.fhTest.ai.request({ type: "undo" }));
  await settle();
  check("…each one undo step too", JSON.stringify(await clipNow()) === JSON.stringify(asWas), JSON.stringify(await clipNow()));
  await page.locator(".tcguide input").last().click();
  await settle();
  check("«Ver sobre el piano roll» off takes its row away", (await page.locator(".rlab.guidelab").count()) === 0 && !(await song()).tracks[added[0].id].guide);
  void lastHdr;
  // «Añadir pista» starts with «Pista de audio…», before the sounds.
  await page.evaluate(() => (document.querySelector(".arr").scrollTop = 1e6));
  await page.locator(".addtrack button").click();
  await settle();
  const first = (await page.locator(".menu, [role=menu]").last().innerText()).trim().split("\n")[0];
  check("«Añadir pista» offers an audio track first", first === "Pista de audio…", first);
  await page.keyboard.press("Escape");
}

// A5a (ESTUDIO_PISTAS_AUDIO.md, 12): the notes of a voice, from the clip's menu. The harness has no
// model: it "downloads" in a few steps and hears a note every 0.75 s.
{
  let s = await song();
  const voice = s.trackOrder.find((id) => s.tracks[id].name === "Voz guía - toma 3");
  const clip = Object.values(s.parts).find((p) => p.trackId === voice && p.audio);
  await page.evaluate(({ end }) => window.fhTest.view.set({ arrZoom: { start: 0, span: end }, arrHeight: 420 }), { end: clip.end + 3840 });
  await page.evaluate(() => (document.querySelector(".arr").scrollTop = 0));
  await settle();
  const lanes = await page.locator(".lanes").boundingBox();
  await page.locator(`.thdr[title="Voz guía - toma 3"]`).scrollIntoViewIfNeeded();
  await settle();
  const hdr = await page.locator(`.thdr[title="Voz guía - toma 3"]`).boundingBox();
  const span = clip.end + 3840;
  await page.mouse.click(lanes.x + (lanes.width * (clip.start + (clip.end - clip.start) / 2)) / span, hdr.y + hdr.height / 2, { button: "right" });
  await settle();
  const item = page.locator(".menu, [role=menu]").last().getByText("Sacar notas de la voz", { exact: true });
  check("an audio clip's menu offers «Sacar notas de la voz»", (await item.count()) === 1);
  await item.click();
  await page.waitForTimeout(200);
  const dlg = page.locator('[role=dialog][aria-label="Sacar notas de la voz"]');
  check("the first time, a window says the model is downloaded once, and its size", (await dlg.count()) === 1 && /236 MB/.test(await dlg.innerText()), await dlg.innerText().catch(() => ""));
  const order = s.trackOrder.length;
  await dlg.getByRole("button", { name: "Descargar" }).click();
  await page.waitForTimeout(800);
  s = await song();
  const made = s.trackOrder[s.trackOrder.indexOf(voice) + 1];
  const notes = Object.values(s.notes).filter((n) => n.trackId === made);
  check("…once downloaded, the window goes and the notes come in a track right under the voice", (await dlg.count()) === 0 && s.trackOrder.length === order + 1 && s.tracks[made].name === "Voz guía - toma 3 · notas", s.tracks[made]?.name);
  check("…with a choir, the user's notes, at the clip's bar", s.tracks[made].program === 52 && notes.length > 10 && notes.every((n) => n.createdBy.by === "user" && n.start >= clip.start && n.start < clip.end), `${notes.length}`);
  check("…in one step, with its label, and the new track active", /^sacaste \d+ notas de Voz guía - toma 3$/.test(await lastLabel()) && s.context.activeTrackId === made, await lastLabel());
  check("the clip shows no progress any more", (await page.evaluate(() => window.fhTest.actions.notesWorking)) === null);
  // The second time the model is there: straight to the notes.
  await page.evaluate((id) => window.fhTest.actions.notesFrom("voice", id), clip.id);
  await page.waitForTimeout(400);
  s = await song();
  check("with the model downloaded, the notes come with no window", (await dlg.count()) === 0 && s.trackOrder.length === order + 2);
  await page.keyboard.press("Control+z");
  await page.keyboard.press("Control+z");
  await page.waitForTimeout(300);
  check("each reading undoes in one step", (await song()).trackOrder.length === order);

  // A5b (13): those of an instrument, a track per instrument heard, with a model of its own.
  await page.mouse.click(lanes.x + (lanes.width * (clip.start + (clip.end - clip.start) / 2)) / span, hdr.y + hdr.height / 2, { button: "right" });
  await settle();
  const other = page.locator(".menu, [role=menu]").last().getByText("Sacar notas del instrumento", { exact: true });
  check("an audio clip's menu offers «Sacar notas del instrumento» too", (await other.count()) === 1);
  await other.click();
  await page.waitForTimeout(200);
  const dlg2 = page.locator('[role=dialog][aria-label="Sacar notas del instrumento"]');
  check("…its model is another download, with its own size", (await dlg2.count()) === 1 && /112 MB/.test(await dlg2.innerText()), await dlg2.innerText().catch(() => ""));
  await dlg2.getByRole("button", { name: "Descargar" }).click();
  await page.waitForTimeout(800);
  s = await song();
  const at = s.trackOrder.indexOf(voice);
  const pair = s.trackOrder.slice(at + 1, at + 3).map((id) => s.tracks[id]);
  check("…a track per instrument comes right under the audio, named after it, with its sound", (await dlg2.count()) === 0 && s.trackOrder.length === order + 2 && pair.map((x) => x.name).join("|") === "Voz guía - toma 3 · Piano|Voz guía - toma 3 · Cuerdas" && pair.map((x) => x.program).join() === "0,48", pair.map((x) => `${x.name} ${x.program}`).join("|"));
  const heard = Object.values(s.notes).filter((n) => n.trackId === s.trackOrder[at + 1]);
  check("…with the strength of its notes, the user's", heard.length > 10 && heard.every((n) => n.velocity === 70 && n.createdBy.by === "user"));
  await page.keyboard.press("Control+z");
  await page.waitForTimeout(300);
  check("…and all of them undo in one step", (await song()).trackOrder.length === order);
}

// A2 (ESTUDIO_PISTAS_AUDIO.md, 15): a clip's handles (fades from its corners, its volume from the
// middle), the same three typed in its card, and «Repetir…».
{
  let s = await song();
  const track = s.trackOrder.find((id) => s.tracks[id].name === "Voz guía - toma 3");
  const own = async () => Object.values((await song()).parts).filter((p) => p.trackId === track).sort((a, b) => a.start - b.start);
  const clip = (await own())[0];
  const now = async () => (await song()).parts[clip.id].audio;
  const asWas = JSON.stringify(await now());
  const span = clip.end + (clip.end - clip.start) * 4;
  await page.evaluate(({ id, span, track }) => {
    window.fhTest.view.set({ arrZoom: { start: 0, span }, arrHeight: 420, partSel: [], tool: "arrow", gridOn: true });
    return window.fhTest.replica.setContext({ activeTrackId: track, selection: [] });
  }, { id: clip.id, span, track });
  await page.locator(`.thdr[title="Voz guía - toma 3"]`).scrollIntoViewIfNeeded();
  await settle();
  const cv = page.locator(".lanes canvas").first();
  const box = await cv.boundingBox();
  const t0 = Number(await cv.getAttribute("data-t0"));
  const total = Number(await cv.getAttribute("data-total"));
  const X = (tick) => box.x + ((tick - t0) / total) * box.width;
  const hdr = await page.locator(`.thdr[title="Voz guía - toma 3"]`).boundingBox();
  const top = hdr.y + 19; // the fades' handles: 1 px into the wave
  const middle = hdr.y + 18 + 15.5; // 0 dB
  const left = X(clip.start) + 2;
  const right = X(clip.end) - 2;
  const wide = right - left;
  await page.mouse.move(left + wide * 0.3, middle);
  await settle();
  const cursor = () => cv.evaluate((c) => c.style.cursor);
  check("over a clip, between its handles, the mouse would move it", (await cursor()) === "grab", await cursor());
  await page.mouse.move(left + 9, top);
  await settle();
  check("over a corner's handle, it would drag a fade", (await cursor()) === "ew-resize", await cursor());
  await page.mouse.down();
  await page.mouse.move(left + wide * 0.25, top + 3, { steps: 5 });
  await settle();
  check("while it is dragged the song does not change", JSON.stringify(await now()) === asWas);
  await page.mouse.up();
  await settle();
  const lasts = (await now()).seconds;
  let a = await now();
  check("the corner's handle, dragged in, fades the clip in over that long, and it does not move nor trim", Math.abs(a.fadeIn - lasts * 0.25) < lasts * 0.02 && a.offset === JSON.parse(asWas).offset && (await own())[0].start === clip.start, JSON.stringify(a));
  check("…with its label", /^pusiste [\d,]+ s de fundido de entrada a /.test(await lastLabel()), await lastLabel());
  await page.mouse.move(right - 9, top);
  await page.mouse.down();
  await page.mouse.move(left - 40, top, { steps: 6 });
  await page.mouse.up();
  await settle();
  a = await now();
  check("the way out stops where the way in ends", Math.abs(a.fadeIn + a.fadeOut - lasts) < 0.01, JSON.stringify(a));
  await page.mouse.dblclick(left + wide * 0.25, top);
  await settle();
  a = await now();
  // The two handles are at the same place here: either may be the one taken away, and only that one.
  check("a double click on a fade's handle takes it away", (a.fadeIn === undefined) !== (a.fadeOut === undefined), JSON.stringify(a));
  for (let i = 0; i < 3; i++) { await page.keyboard.press("Control+z"); await settle(); }
  await settle();
  check("…and each one is an undo step", JSON.stringify(await now()) === asWas, JSON.stringify(await now()));
  await page.mouse.move(left + wide / 2, middle);
  await settle();
  check("over the middle's handle, it would change the volume", (await cursor()) === "ns-resize", await cursor());
  await page.mouse.down();
  await page.mouse.move(left + wide / 2 + 3, middle - 20, { steps: 4 });
  await page.mouse.up();
  await settle();
  check("the middle's handle, dragged up 20 px, makes the clip 4 dB louder", (await now()).gain === 4 && /en \+4 dB$/.test(await lastLabel()), `${JSON.stringify(await now())} ${await lastLabel()}`);
  // The same three, typed.
  const card = page.locator(".clipfit");
  check("its card says it", (await card.locator("#clip-gain").inputValue()) === "+4", await card.innerText());
  const type = async (id, text) => {
    await card.locator(id).fill(text);
    await card.locator(id).press("Enter");
    await settle();
  };
  await type("#clip-gain", "-40");
  check("a volume typed out of range stops at its end", (await now()).gain === -24 && (await card.locator("#clip-gain").inputValue()) === "−24");
  await type("#clip-fadeIn", "1,5");
  await type("#clip-fadeOut", "9999");
  a = await now();
  check("a fade typed too long takes what the other leaves", a.fadeIn === 1.5 && Math.abs(a.fadeOut - (lasts - 1.5)) < 0.01, JSON.stringify(a));
  await type("#clip-gain", "nada");
  check("what is not a number changes nothing", (await now()).gain === -24 && (await card.locator("#clip-gain").inputValue()) === "−24");
  await type("#clip-gain", "");
  await type("#clip-fadeOut", "0");
  await type("#clip-fadeIn", "0");
  check("nothing typed, or 0, takes them away", JSON.stringify(await now()) === asWas, JSON.stringify(await now()));

  // «Repetir…», from the menu of the last clip, so there is room after it.
  const last = (await own()).at(-1);
  const count = (await own()).length;
  await page.mouse.click((X(last.start) + X(last.end)) / 2 + 20, hdr.y + 45, { button: "right" });
  await settle();
  await page.locator(".menu").last().getByText("Repetir…", { exact: true }).click();
  await settle();
  const dlg = page.locator('[role=dialog][aria-label="Repetir…"]');
  check("«Repetir…» asks how many times more, and says which bars it will take", (await dlg.count()) === 1 && (await dlg.locator("input").inputValue()) === "1" && /Ocupará los compases [\d–-]+\./.test(await dlg.innerText()), await dlg.innerText().catch(() => ""));
  await dlg.getByRole("button", { name: "Una vez más" }).click();
  check("+ adds one", (await dlg.locator("input").inputValue()) === "2");
  await page.keyboard.press("Escape");
  await settle();
  check("Esc closes it and nothing is repeated", (await dlg.count()) === 0 && (await own()).length === count);
  await page.evaluate((id) => window.fhTest.actions.openRepeat([id], 500, 300), last.id);
  await settle();
  await dlg.locator("input").fill("3");
  await dlg.locator("input").press("Enter");
  await settle();
  const after = await own();
  const copies = after.slice(-4);
  check("three times more puts three copies, one right after another", after.length === count + 3 && copies.every((p, i) => i === 0 || p.start === copies[i - 1].end), JSON.stringify(copies.map((p) => [p.start, p.end])));
  check("…with its label and all of them selected", /^repetiste «.*» 3 veces más$/.test(await lastLabel()) && (await page.evaluate(() => window.fhTest.view.state.partSel)).length === 4, await lastLabel());
  await page.evaluate(() => window.fhTest.ai.request({ type: "undo" }));
  await settle();
  check("…and it undoes in one step", (await own()).length === count);

  // FX5: «Invertir» and «Copia al revés delante», from the menu, with I and in the card.
  const undo = async () => {
    await page.evaluate(() => window.fhTest.ai.request({ type: "undo" }));
    await settle();
  };
  const part = async () => (await song()).parts[last.id];
  const menuOn = async (p) => {
    await page.mouse.click((X(p.start) + X(p.end)) / 2 + 20, hdr.y + 45, { button: "right" });
    await settle();
    return page.locator(".menu").last();
  };
  const waveOf = (p) =>
    page.evaluate(
      ({ x, y, w, h }) => {
        const c = document.querySelector(".lanes canvas");
        const r = c.getBoundingClientRect();
        const k = c.width / r.width;
        const d = c.getContext("2d").getImageData(Math.round((x - r.left) * k), Math.round((y - r.top) * k), Math.round(w * k), Math.round(h * k));
        const out = [];
        for (let i = 0; i < d.width; i++) {
          let n = 0;
          for (let j = 0; j < d.height; j++) for (let c = 0; c < 3; c++) n += d.data[(j * d.width + i) * 4 + c];
          out.push(n / d.height);
        }
        return out;
      },
      { x: X(p.start) + 3, y: hdr.y + 19, w: X(p.end) - X(p.start) - 6, h: 28 },
    );
  await page.evaluate(({ id, fade }) => window.fhTest.actions.setClipShape([{ id, fadeOut: fade, fadeIn: 0 }], "fadeOut"), { id: last.id, fade: 2 });
  await settle();
  const forwards = await part();
  let menu = await menuOn(last);
  check("an audio clip's menu offers «Invertir», with its key, and the copy before it", /Repetir…\s+Invertir\s+I\s+Copia al revés delante/.test(await menu.innerText()), await menu.innerText());
  await menu.getByText("Invertir", { exact: true }).click();
  await settle();
  let turned = await part();
  check("«Invertir» turns it round where it is, and its fades with it", turned.audio.reverse === true && turned.start === forwards.start && turned.end === forwards.end && turned.audio.fadeIn === 2 && turned.audio.fadeOut === undefined, JSON.stringify(turned.audio));
  check("…with its label", (await lastLabel()) === `invertiste ${last.name}`, await lastLabel());
  await page.evaluate((id) => window.fhTest.view.set({ partSel: [id] }), last.id);
  await settle();
  const box2 = page.locator(".clipfit").getByLabel("Al revés");
  check("its card says so", await box2.isChecked());
  await box2.click();
  await settle();
  check("the card's box puts it back as it was", JSON.stringify(await part()) === JSON.stringify(forwards) && (await lastLabel()) === `devolviste ${last.name} a su sentido`, `${JSON.stringify(await part())} ${await lastLabel()}`);
  await page.evaluate(() => document.activeElement?.blur());
  await page.keyboard.press("i");
  await settle();
  check("I turns the chosen clips round", (await part()).audio.reverse === true);
  await undo();
  await undo();
  await undo();
  check("…and each one is an undo step", JSON.stringify(await part()) === JSON.stringify(forwards), JSON.stringify(await part()));
  // The wave is the file's from its end: the harness's peaks are not the same both ways.
  await page.evaluate(({ id }) => window.fhTest.actions.setClipShape([{ id, fadeOut: 0, fadeIn: 0 }], "fadeOut"), { id: last.id });
  await page.evaluate(() => window.fhTest.view.set({ partSel: [] }));
  await page.mouse.move(5, 5);
  await page.waitForTimeout(300);
  const w0 = await waveOf(last);
  await page.evaluate((id) => window.fhTest.actions.reverseClips([id]), last.id);
  await page.waitForTimeout(500);
  const w1 = await waveOf(last);
  // Smoothed: each pixel takes in many peaks, and not the same ones from the other end.
  const soft = (a) => a.map((_, i) => a.slice(Math.max(0, i - 3), i + 4).reduce((n, v) => n + v, 0) / Math.min(7, i + 4, a.length - i + 3));
  const apart = (a, b) => soft(a).reduce((n, v, i) => n + Math.abs(v - soft(b)[i]), 0) / a.length;
  check("the wave is seen turned round", apart(w1, [...w0].reverse()) < apart(w1, w0) * 0.6, `${apart(w1, [...w0].reverse()).toFixed(2)} against ${apart(w1, w0).toFixed(2)}`);
  if (process.env.FH_SHOT) await page.screenshot({ path: process.env.FH_SHOT });
  await undo();
  // The copy: ends where the clip starts, and never covers the clip before.
  const before2 = await own();
  const neighbour = before2.at(-2);
  const room = last.start - neighbour.end;
  menu = await menuOn(last);
  const item = menu.locator("button, [role=menuitem]").filter({ hasText: "Copia al revés delante" });
  if (room <= 0) {
    check("with no room before it, the copy is not offered", await item.isDisabled());
    await page.keyboard.press("Escape");
    await page.evaluate(({ id, by }) => window.fhTest.actions.moveParts([id], by, 0, false), { id: last.id, by: 1920 });
    await settle();
    menu = await menuOn(await part());
  }
  await menu.getByText("Copia al revés delante", { exact: true }).click();
  await settle();
  const three = await own();
  const [prev, copy, hit] = three.slice(-3);
  check("«Copia al revés delante» puts one that ends where the clip starts, after the one before", three.length === before2.length + 1 && copy.audio.reverse === true && copy.end === hit.start && copy.start >= prev.end && hit.id === last.id && !hit.audio.reverse, JSON.stringify(three.slice(-3).map((p) => [p.id, p.start, p.end, p.audio.offset, p.audio.seconds])));
  check("…with its label, and it is the one chosen", (await lastLabel()) === `pusiste una copia al revés delante de ${last.name}` && (await page.evaluate(() => window.fhTest.view.state.partSel)).join() === copy.id, await lastLabel());
  await undo();
  check("…and it undoes in one step", (await own()).length === before2.length);
}

// Frozen tracks (core frozen.ts; docs/design.md, "Frozen tracks"): one, several, out of tempo, and as audio.
{
  await page.goto(`http://localhost:${port}/index.html?song=invasion`);
  await page.waitForFunction(() => window.fhReady && window.fhTest);
  const undo = async () => {
    await page.evaluate(() => window.fhTest.replica.undoLast());
    await settle();
  };
  const ids = await page.evaluate(async () => {
    const { replica } = window.fhTest;
    const ids = replica.song.trackOrder.slice(0, 4);
    await replica.run("x", ids.slice(0, 3).flatMap((id) => [{ type: "updateTrack", id, changes: { output: "plugin", plugin: { id: "VST3-Kontakt 8-1", name: "Kontakt 8" } } }, { type: "addInsert", target: id, spec: { kind: "compressor" } }]));
    await replica.setContext({ activeTrackId: ids[0] });
    return ids;
  });
  await page.waitForTimeout(500);
  const [a, b, c, builtIn] = ids;
  const track = async (id) => (await song()).tracks[id];
  const head = (i) => page.locator(".thdr").nth(i);
  const menuOf = async (i) => {
    await head(i).click({ button: "right", position: { x: 40, y: 10 } });
    await settle();
    return page.locator(".menu");
  };
  const notice = () => page.evaluate(() => window.fhTest.actions.notice);
  const engine = () => page.evaluate(() => ({ loaded: [...window.fhTest.ai.engine.loaded.keys()], requests: window.fhTest.ai.freezeState.requests.length }));
  await page.evaluate(() => (window.fhTest.ai.freezeState.stepMs = 150));
  let menu = await menuOf(3);
  check("a built-in sound has nothing to freeze", !/Congelar/.test(await menu.innerText()));
  await page.keyboard.press("Escape");
  menu = await menuOf(0);
  check("a track with a plugin does", /Congelar pista[^]*Congelar varias…[^]*Convertir en pista de audio/.test(await menu.innerText()), await menu.innerText());
  await menu.getByText("Congelar pista", { exact: true }).click();
  await page.waitForTimeout(320);
  check("while it freezes, its header shows how far it is", (await head(0).locator('[role="progressbar"]').count()) === 1 && /Congelando/.test(await head(0).innerText()));
  await page.keyboard.press("Space");
  await settle();
  check("…and nothing plays", !(await page.evaluate(() => window.fhTest.audio.player.playing)) && /cuando termine/.test((await notice()) ?? ""), await notice());
  await page.waitForTimeout(700);
  const frozen = (await track(a)).frozen;
  check("frozen with its effects, in one undo step", frozen?.effects === true && /congelaste la pista/.test(await lastLabel()), JSON.stringify(frozen));
  check("the snowflake takes the place of the plugin's window button", (await head(0).locator(".frz").count()) === 1 && (await head(0).locator(".plugb").count()) === 1 && /Congelada con sus efectos/.test(await head(0).innerText()));
  const requests = await page.evaluate(() => window.fhTest.ai.freezeState.requests[0]);
  check("the engine was asked for that track alone", requests.tracks.length === 1 && requests.effects === true && new Set(requests.plan.midi.filter((e) => e.data[0] >> 4 === 9).map((e) => e.slot)).size === 1);

  const bar = page.locator(".frzbar");
  check("over its notes, why they do not move", /La partitura se ve, pero no se edita/.test(await bar.innerText()));
  const before = JSON.stringify((await song()).notes);
  const note = await page.evaluate((id) => {
    const { replica, view } = window.fhTest;
    const n = Object.values(replica.song.notes).filter((x) => x.trackId === id).sort((x, y) => x.start - y.start)[0];
    return { id: n.id, pitch: n.pitch };
  }, a);
  await page.keyboard.press("2");
  const grid = await page.locator(".pgrid canvas").first().boundingBox();
  await page.mouse.click(grid.x + 200, grid.y + 60);
  await settle();
  check("trying to write says it, and writes nothing", /para cambiar una nota hay que descongelarla/.test(await bar.innerText()) && JSON.stringify((await song()).notes) === before);
  await page.keyboard.press("1");
  await page.evaluate((id) => window.fhTest.replica.setContext({ selection: [id] }), note.id);
  await page.evaluate(() => document.activeElement?.blur());
  await page.keyboard.press("ArrowUp");
  await settle();
  check("moving it with the keys too", JSON.stringify((await song()).notes) === before && /está congelada: descongélala/.test((await notice()) ?? ""), await notice());
  await page.evaluate((id) => window.fhTest.replica.run("vol", [{ type: "updateTrack", id, changes: { volume: 0.4 } }]), a);
  check("its fader does move", (await track(a)).volume === 0.4);
  await undo();

  // Another tempo.
  await page.evaluate(() => window.fhTest.replica.run("tempo", [{ type: "setSongProperties", props: { tempo: 500000 } }]));
  await settle();
  check("with another tempo it says so, in its header", (await head(0).locator(".frz.out").count()) === 1 && /Otro tempo: recongelar/.test(await head(0).innerText()));
  menu = await menuOf(0);
  check("…in its menu, and it cannot be turned into audio as it is", /Volver a congelar/.test(await menu.innerText()) && (await menu.locator("button, [role=menuitem]").filter({ hasText: "Convertir en pista de audio" }).isDisabled()));
  await page.keyboard.press("Escape");
  await head(0).locator(".frzout").click();
  await page.waitForFunction((id) => window.fhTest.replica.song.tracks[id].frozen?.tempo === "[500000]", a, { timeout: 15000 });
  check("a click freezes it again at the new tempo", (await head(0).locator(".frz.out").count()) === 0 && (await track(a)).frozen.effects === true);

  // Cancelled: nothing changes.
  menu = await menuOf(1);
  await menu.getByText("Congelar pista", { exact: true }).click();
  await page.waitForTimeout(200);
  menu = await menuOf(1);
  await menu.getByText("Cancelar la congelación", { exact: true }).click();
  await page.waitForTimeout(500);
  check("cancelled, the track stays as it was", !(await track(b)).frozen && (await page.evaluate(() => window.fhTest.audio.freezing)) === null);

  // Changed meanwhile: not frozen.
  await page.evaluate((id) => void window.fhTest.actions.freeze([id]), b);
  await page.waitForTimeout(200);
  await page.evaluate((id) => window.fhTest.replica.run("nota", [{ type: "addNotes", trackId: id, notes: [{ pitch: 60, start: 0, duration: 100, velocity: 90 }] }]), b);
  await page.waitForTimeout(700);
  check("written on while it froze, it is not frozen, and says why", !(await track(b)).frozen && /ha cambiado mientras tanto/.test((await notice()) ?? ""), await notice());
  await undo();

  // Several.
  await page.evaluate(({ a, b, c }) => {
    window.fhTest.audio.workShares = new Map([[b, 0.13], [c, 0.1], [a, 0.01]]);
    window.fhTest.actions.openFreeze(true);
  }, { a, b, c });
  await settle();
  const dlg = page.locator(".frzdlg");
  const rows = await dlg.locator(".frzlist label").allInnerTexts();
  check("several: the ones that weigh most first and ticked, the frozen one apart", rows.length === 3 && /13 %/.test(rows[0]) && /ya congelada/.test(rows[2]) && /2 pistas: 23 % menos de trabajo/.test(await dlg.innerText()), `${rows.join(" | ")} ${await dlg.locator(".frzfoot").innerText()}`);
  await dlg.getByText("Dejar los efectos fuera").click();
  await settle();
  check("with the effects out, it promises less", /hasta 23 % menos de trabajo/.test(await dlg.innerText()));
  await dlg.getByRole("button", { name: "Congelar" }).click();
  await page.waitForFunction(({ b, c }) => [b, c].every((id) => window.fhTest.replica.song.tracks[id].frozen), { b, c }, { timeout: 5000 });
  check("both in one pass and one undo step, their effects playing on", !(await track(b)).frozen.effects && /congelaste 2 pistas/.test(await lastLabel()) && (await page.evaluate(() => window.fhTest.ai.freezeState.requests.at(-1).tracks.length)) === 2);

  // As audio.
  const count = (await song()).trackOrder.length;
  await page.evaluate((id) => window.fhTest.actions.frozenToAudio(id), b);
  await settle();
  const after = await song();
  const copy = after.tracks[after.trackOrder[after.trackOrder.indexOf(b) + 1]];
  check("turned into audio: a track under it, chosen, and the frozen one muted", after.trackOrder.length === count + 1 && copy.kind === "audio" && /\(audio\)$/.test(copy.name) && copy.inserts?.length >= 1 && after.tracks[b].mute && !!after.tracks[b].frozen && after.context.activeTrackId === copy.id, JSON.stringify(copy));
  await undo();
  await page.evaluate((id) => window.fhTest.replica.setContext({ activeTrackId: id }), a);
  await head(0).locator(".frz").click();
  await page.waitForTimeout(400);
  check("a click on the snowflake unfreezes it, its plugin comes back and its notes move again", !(await track(a)).frozen && (await head(0).locator(".plugb:not(.frz)").count()) === 1 && (await bar.count()) === 0);
}

// The sample browser (30/12/2026).
{
  const previews = () => page.evaluate(() => window.fhTest.ai.previews);
  await page.evaluate(() => window.fhTest.actions.samples.setHow({ loop: true, withSong: true, toTempo: true, toKey: true, gain: -6 }));
  await page.locator(".sndmode").count() || (await page.evaluate(() => window.fhTest.actions.openSounds(window.fhTest.replica.song.context.activeTrackId)));
  if (!(await page.locator(".sndmode").count())) await page.locator(".rail button, .ptab").filter({ hasText: "Sonidos" }).first().click();
  await settle();
  await page.locator(".sndmode").getByText("Samples").click();
  await settle();
  check("samples: with no folder, it asks for one", (await page.locator(".smp.folders").count()) === 1 && /nunca cambia tus archivos/.test(await page.locator(".smp").innerText()));
  await page.getByRole("button", { name: "Añadir carpeta…" }).click();
  await settle();
  const names = () => page.locator(".smprow .smpnm").allInnerTexts();
  check("with one, its samples, only those on the screen as rows", /420 samples/.test(await page.locator(".smp").innerText()) && (await names()).length < 60, `${(await names()).length}`);
  await page.locator(".smp input[type=search]").fill("deep kick");
  await settle();
  check("it searches by words", (await names()).every((n) => /^Deep Kick/.test(n)) && (await names()).length > 0, (await names()).join());
  await page.locator(".smp input[type=search]").fill("");
  await page.locator(".smp .sndchip").getByText("Loops", { exact: true }).click();
  await settle();
  const first = (await names())[0];
  await page.locator(".smprow").first().click();
  await page.waitForTimeout(250);
  let p = (await previews()).at(-1);
  check("a click plays it, at the song's tempo, in its key and in a loop", p && p.loop && p.withSong && p.bpm > 0 && p.beats > 0 && p.id.includes(first), JSON.stringify(p));
  check("the panel under the list has its name and its waveform", (await page.locator(".smphead b").innerText()) === first && (await page.locator(".smpwave.big .past").count()) > 0);
  await page.locator(".smpear").getByRole("switch", { name: "Al tempo de la canción" }).click();
  await page.waitForTimeout(100);
  p = (await previews()).at(-1);
  check("out of tempo, it is asked for again at its own speed", p.bpm === 0, JSON.stringify(p));
  await page.locator(".smpear").getByRole("switch", { name: "Al tempo de la canción" }).click();
  await page.getByRole("button", { name: "Un semitono más" }).click();
  await page.waitForTimeout(100);
  const up = (await previews()).at(-1);
  check("a semitone by hand is heard", up.semitones === p.semitones + 1, `${p.semitones} ${up.semitones}`);
  const before = await song();
  const tracksBefore = before.trackOrder.length;
  const audioActive = before.tracks[before.context.activeTrackId]?.kind === "audio";
  // Onto the empty part of the arrangement: a new audio track, as it was heard.
  await page.evaluate((id) => {
    const lanes = document.querySelector(".lanes");
    const r = lanes.getBoundingClientRect();
    const dataTransfer = new DataTransfer();
    dataTransfer.setData("application/x-fourhands-sample", id);
    const init = { bubbles: true, cancelable: true, dataTransfer, clientX: r.left + 40, clientY: r.bottom - 2 };
    lanes.dispatchEvent(new DragEvent("dragover", init));
    lanes.dispatchEvent(new DragEvent("drop", init));
  }, up.id);
  await page.waitForTimeout(200);
  const now = await song();
  const added = Object.values(now.parts).find((x) => !before.parts?.[x.id]);
  check("dropped, it goes in as it was heard, in one step", !!added?.audio?.follow && added.audio.semitones === 1 && added.audio.bpm === up.bpm && now.trackOrder.length - tracksBefore <= 1, `${JSON.stringify(added)} ${audioActive}`);
  check("and it stops sounding apart", (await previews()).at(-1) === null && (await page.locator(".smpgo .ibtn.on").count()) === 0);
  await page.evaluate(() => window.fhTest.actions.closeMenus());
  await page.locator(".smplist").focus();
  const count = (await previews()).length;
  await page.keyboard.press("ArrowDown");
  await page.waitForTimeout(200);
  check("the down arrow plays the next one, and moves no note", (await previews()).length === count + 1 && (await previews()).at(-1).id !== up.id && JSON.stringify((await song()).notes) === JSON.stringify(now.notes));
  await page.locator(".smprow.on .st").click();
  await page.locator(".smp .sndchip").getByText("Favoritos").click();
  await settle();
  check("the star keeps it in the favourites", (await names()).length === 1);
  await page.locator(".smp .sndchip").getByText("Todo", { exact: true }).click();
  // Tags.
  const total = async () => Number(/([\d.]+) samples/.exec(await page.locator(".smp .sndby .hint").first().innerText())[1].replace(".", ""));
  const everything = await total();
  await page.locator(".smptagbtn").click();
  await settle();
  const said = Number((await page.locator(".smptag").filter({ hasText: "strings" }).locator(".n").innerText()).replace(".", ""));
  await page.locator(".smptag").filter({ hasText: "strings" }).click();
  await page.locator(".smptag").filter({ hasText: "dark" }).click();
  await settle();
  const both = await total();
  check("tags: the count they promise, and only the samples with all of them", said < everything && both < said && both > 0, `${everything} ${said} ${both}`);
  await page.locator(".smptags input").fill("cine");
  check("they are searched too", (await page.locator(".smptag").count()) === 1);
  await page.keyboard.press("Escape");
  await settle();
  check("Escape closes them and the chosen ones stay in sight", (await page.locator(".smptags").count()) === 0 && (await page.locator(".smptagbtn").innerText()).includes("· 2"));
  await page.getByRole("button", { name: "Quitar «dark»" }).click();
  await settle();
  check("the × takes one off", (await total()) === said);
  await page.getByRole("button", { name: "Quitar todas" }).click();
  await page.locator(".smprow").first().click();
  await settle();
  await page.locator(".smpeartags button").first().click();
  await settle();
  check("a tag of the sample being heard filters by it", (await page.locator(".smptagbtn").innerText()).includes("· 1") && (await total()) < everything);
  await page.getByRole("button", { name: "Quitar todas" }).click();
  await page.locator(".sndmode").getByText("Instrumentos").click();
  await settle();
  check("leaving the samples, silence", (await previews()).at(-1) === null);
}

// The summary at the very end, so every block above is counted.
console.log(`${passed} passed, ${failures.length} failed`);
for (const f of failures) console.log("FAIL", f);
if (errors.length) console.log("page errors", errors);
await browser.close();
server.close();
process.exit(failures.length || errors.length ? 1 : 0);
