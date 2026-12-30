import fs from "node:fs";
import { describe, expect, it } from "vitest";
import { TOOLS } from "@fourhands/mcp-tools";
import { DEFAULT_SHORTCUTS } from "../../renderer/shortcuts.js";
import { ACTIONS, COMMANDS, type Cover, DOORS, MENUS } from "./coverage.js";

const names = new Set(TOOLS.map((t) => t.name));
const read = (file: string) => fs.readFileSync(new URL(file, import.meta.url), "utf8");

// Fran's rule (30/12/2026): the AI can do whatever the app offers (docs/mcp.md, 7.1).
describe("everything the user can do, their AI can do", () => {
  it("each entry names tools that exist, or says why not", () => {
    for (const [what, cover] of [COMMANDS, ACTIONS, DOORS, MENUS].flatMap((m) => Object.entries(m) as Array<[string, Cover]>)) {
      if (typeof cover === "object" && "no" in cover) expect(cover.no.length, what).toBeGreaterThan(10);
      else for (const t of typeof cover === "string" ? [cover] : cover) expect(names.has(t), `${what}: ${t}`).toBe(true);
    }
  });

  it("covers every command, shortcut and menu there is", () => {
    const commands = [...read("../../../../core/src/command-data.ts").matchAll(/type: "(\w+)"/g)].map((m) => m[1]!);
    expect(Object.keys(COMMANDS).sort()).toEqual([...new Set(commands)].sort());
    for (const a of Object.keys(DEFAULT_SHORTCUTS)) expect(ACTIONS, a).toHaveProperty(a);
    const main = read("../main.ts");
    const menu = main.slice(main.indexOf("function buildMenu()"), main.indexOf("Menu.setApplicationMenu("));
    const labels = [...new Set([...menu.matchAll(/t\("(menu\w+)"\)/g)].map((m) => m[1]!))];
    expect(labels.length).toBeGreaterThan(30);
    expect(labels.filter((l) => !(l in MENUS))).toEqual([]);
  });

  it("every tool has someone who answers it", () => {
    const code = read("./desk.ts") + read("./app-tools.ts");
    for (const n of names) expect(new RegExp(`\\b${n}(: \\(|: async|: Tool = )`).test(code), n).toBe(true);
  });
});
