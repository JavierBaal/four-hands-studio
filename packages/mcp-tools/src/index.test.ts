import { describe, expect, it } from "vitest";
import { PROMPTS, SERVER_INSTRUCTIONS, TOOLS } from "./index.js";

const byName = Object.fromEntries(TOOLS.map((t) => [t.name, t]));

const READ_ONLY = ["analyze_mix", "compare_reference", "list_effect_parameters", "read_automation", "get_song_overview", "get_user_context", "read_notes", "analyze", "get_changes_since", "get_history", "summarize", "list_instruments", "get_levels", "list_skills", "load_skill", "point_to", "get_settings", "find_samples"];
const NEED_INTERVENTION = [
  "set_library_card",
  "add_effect",
  "set_effect",
  "automate",
  "remove_effect",
  "add_bus",
  "duplicate_track",
  "move_parts",
  "split_part",
  "remove_parts",
  "remove_bus",
  "move_effect",
  "end_intervention",
  "write_expression",
  "add_notes",
  "edit_notes",
  "repitch_notes",
  "move_notes",
  "copy_notes",
  "delete_notes",
  "quantize_notes",
  "shape_velocities",
  "write_pedal",
  "set_harmony",
  "set_sections",
  "set_song_properties",
  "set_tempo_changes",
  "set_key_changes",
  "add_track",
  "update_track",
  "set_mix",
  "move_track",
  "remove_track",
  "annotate",
  "remove_annotations",
  "set_clip",
  "set_sampler",
  "edit_parts",
  "update_bus",
];
/** What the app does besides the song, or as a step of its own (30/12/2026; docs/mcp.md, 7.1). */
const OF_THE_APP = ["freeze_tracks", "undo", "resolve_proposal", "playback", "set_view", "add_files", "preview_sample", "use_sample", "references", "song_file", "change_settings"];

describe("tool definitions", () => {
  it("have unique snake_case names", () => {
    const names = TOOLS.map((t) => t.name);
    expect(new Set(names).size).toBe(names.length);
    for (const n of names) expect(n).toMatch(/^[a-z][a-z0-9_]*$/);
  });

  it("all declare annotations and a short title (users read titles in Claude's settings)", () => {
    for (const t of TOOLS) {
      expect(typeof t.annotations.readOnlyHint).toBe("boolean");
      expect(typeof t.annotations.destructiveHint).toBe("boolean");
      expect(t.title.length).toBeLessThanOrEqual(28);
    }
  });

  // The annotations decide the permission group the user sees.
  it("reading tools are read-only, the rest are writes, and only deleting notes, parts, tracks, annotations, buses or effects, or changing the user's settings, is destructive", () => {
    expect(TOOLS.filter((t) => t.annotations.readOnlyHint).map((t) => t.name).sort()).toEqual([...READ_ONLY].sort());
    expect(TOOLS.filter((t) => t.annotations.destructiveHint).map((t) => t.name)).toEqual(["delete_notes", "remove_bus", "remove_effect", "remove_parts", "remove_track", "remove_annotations", "change_settings"]);
  });

  it("every write tool needs an intervention", () => {
    for (const n of NEED_INTERVENTION) expect(Object.keys(byName[n]?.inputSchema ?? {}), n).toContain("intervention_id");
    // + begin_intervention, export_audio (it writes a file, not the song) and get_clip_notes (the
    // user's notes, in a step of their own).
    expect(TOOLS.length).toBe(READ_ONLY.length + NEED_INTERVENTION.length + OF_THE_APP.length + 3);
    for (const n of OF_THE_APP) expect(Object.keys(byName[n]?.inputSchema ?? {}), n).not.toContain("intervention_id");
  });

  it("set_clip asks for the audio's tempo and key, not the wanted ones, and for nothing it cannot hear (A4a, A4b)", () => {
    const t = byName.set_clip!;
    expect(t.description).toMatch(/the ones the audio was recorded in, not the ones you want/);
    expect(t.description).toMatch(/without changing its pitch/);
    expect(t.description).toMatch(/hears no beat .* no clear key .* ask the user/);
  });

  it("get_clip_notes transcribes and never composes, and downloads the model only with the user's yes (A5b)", () => {
    const t = byName.get_clip_notes!;
    expect(t.annotations).toMatchObject({ readOnlyHint: false, destructiveHint: false });
    expect(t.description).toMatch(/never composes/);
    expect(t.description).toMatch(/The notes are the user's/);
    expect(t.description).toMatch(/with their yes pass download_model true/);
  });

  it("export_audio writes files only, never over an earlier export, and does not normalise (F2.4)", () => {
    const t = byName.export_audio!;
    expect(Object.keys(t.inputSchema)).not.toContain("intervention_id");
    expect(t.annotations).toMatchObject({ readOnlyHint: false, destructiveHint: false });
    expect(t.description).toMatch(/never over an earlier export/);
    expect(t.description).toMatch(/never normalises/);
    expect(t.description).toMatch(/Only when the user asks for a file/);
  });

  it("the instructions ask to load the basics skill before writing", () => {
    expect(SERVER_INSTRUCTIONS).toMatch(/load_skill\("four-hands-basics"\)/);
    expect(SERVER_INSTRUCTIONS).toMatch(/list_skills/);
    expect(byName.load_skill?.inputSchema).toHaveProperty("file");
  });

  it("analyze says it describes and does not judge, and the instructions ask to use it", () => {
    expect(byName.analyze?.description).toMatch(/does not judge/);
    expect(SERVER_INSTRUCTIONS).toMatch(/run analyze on what you touched/);
  });

  it("the instructions ask for honest opinions, whatever the tone (H4)", () => {
    expect(SERVER_INSTRUCTIONS).toMatch(/Honest opinions/);
    expect(SERVER_INSTRUCTIONS).toMatch(/never praise your own work/);
    expect(SERVER_INSTRUCTIONS).toMatch(/Don't change your opinion because the user insists/);
    expect(SERVER_INSTRUCTIONS).toMatch(/only the delivery\nchanges/);
    expect(SERVER_INSTRUCTIONS).not.toMatch(/never call the\s+user's choices errors/);
  });

  it("begin_intervention announces the 5-minute auto close", () => {
    expect(byName.begin_intervention?.description).toMatch(/5 minutes/);
  });

  it("point_to promises not to move the user's view", () => {
    expect(byName.point_to?.description).toMatch(/does NOT move the user's view/);
  });

  // The mandatory rules live in the tools, not in a skill (docs/mcp.md, 9).
  it("the tools that move notes promise to keep the played deviation", () => {
    for (const n of ["move_notes", "repitch_notes", "copy_notes", "edit_notes"]) expect(byName[n]?.description, n).toMatch(/deviation/);
    expect(byName.quantize_notes?.description).toMatch(/only when the user asks/);
  });

  it("the tools that change existing notes protect the user's later edits", () => {
    for (const n of ["edit_notes", "repitch_notes", "move_notes", "delete_notes", "quantize_notes", "shape_velocities", "remove_track"]) {
      expect(byName[n]?.description, n).toMatch(/user changed after/);
      expect(Object.keys(byName[n]?.inputSchema ?? {}), n).toContain("base_revision");
    }
  });

  it("the AI has solo too, never as a way to mix, and reads the mix before changing it", () => {
    expect(byName.set_mix?.description).toMatch(/solo is for listening to a few tracks apart, never a way to mix/);
    expect(byName.set_mix?.description).toMatch(/get_song_overview/);
    expect(byName.get_song_overview?.description).toMatch(/volume, pan, mute, output and sends/);
  });

  it("what is the user's to decide is done only when they say so (30/12/2026)", () => {
    expect(byName.resolve_proposal?.description).toMatch(/only when they have told you in the conversation/);
    expect(byName.change_settings?.description).toMatch(/Only when the user asks for it or says yes/);
    expect(byName.undo?.description).toMatch(/if the step is the user's, only when they ask/);
    expect(byName.song_file?.description).toMatch(/never writes over a file that exists/);
    expect(byName.add_files?.description).toMatch(/Only files the user names/);
    expect(SERVER_INSTRUCTIONS).toMatch(/do those when they ask for them or when what they asked needs them/);
  });

  it("no tool composes", () => {
    for (const t of TOOLS) expect(t.name).not.toMatch(/compose|generate|harmonize|variation|orchestrate/);
    expect(SERVER_INSTRUCTIONS).toMatch(/does not compose/);
  });

  it("the jury prompt loads the jury skill and changes nothing", () => {
    const jury = PROMPTS.find((p) => p.name === "call_the_jury")!;
    expect(jury.render({})).toMatch(/on the whole song: load_skill\("jury"\).*Do not change anything/);
    expect(jury.render({ range: "section:Coro" })).toContain("on section:Coro");
  });

  it("prompts render with their arguments", () => {
    expect(PROMPTS.find((p) => p.name === "compose_from_feelings")?.render({ feeling: "coming home" })).toContain("coming home");
  });
});
