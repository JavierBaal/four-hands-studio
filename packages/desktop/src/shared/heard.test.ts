import { describe, expect, it } from "vitest";
import { INSTRUMENTS } from "../main/instrument/instruments.js";
import { HEARD_INSTRUMENTS } from "./heard.js";

describe("the instruments a recording can be heard with (A5b)", () => {
  it("every one the model tells apart has a name in both languages, and no other does", () => {
    expect(Object.keys(HEARD_INSTRUMENTS)).toEqual(INSTRUMENTS.map((i) => i.id));
    for (const names of Object.values(HEARD_INSTRUMENTS)) expect(names.every((n) => n.length > 1)).toBe(true);
  });
  it("no two have the same name: two tracks are told apart", () => {
    for (const lang of [0, 1]) expect(new Set(Object.values(HEARD_INSTRUMENTS).map((n) => n[lang])).size).toBe(73);
  });
});
