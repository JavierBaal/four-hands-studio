import { describe, expect, it } from "vitest";
import { DEFAULT_OUTPUT, isDefaultOutput, outputMessage, outputSetting, outputsInfo } from "./engine.js";

// P5 (docs/audio-engine.md, 15): the output setting and the engine's answer.
describe("audio output (P5)", () => {
  it("keeps only what a mode allows: in shared mode Windows sets the rate and the block", () => {
    expect(outputSetting(undefined)).toEqual(DEFAULT_OUTPUT);
    expect(outputSetting({ mode: "shared", device: "", rate: 48000, buffer: 256 })).toEqual(DEFAULT_OUTPUT);
    expect(outputSetting({ mode: "exclusive", device: "Headphone", rate: 48000.4, buffer: 256 })).toEqual({ mode: "exclusive", device: "Headphone", rate: 48000, buffer: 256 });
    expect(outputSetting({ mode: "loud", rate: -1 })).toEqual(DEFAULT_OUTPUT);
    expect(isDefaultOutput(DEFAULT_OUTPUT)).toBe(true);
    expect(isDefaultOutput({ ...DEFAULT_OUTPUT, device: "Headphone" })).toBe(false);
  });

  it("asks for the Windows type of each mode, and elsewhere for the system's only type", () => {
    const windows = ["Windows Audio", "Windows Audio (Low Latency Mode)", "Windows Audio (Exclusive Mode)", "DirectSound"];
    expect(outputMessage({ mode: "fast", device: null, rate: 0, buffer: 144 }, windows)).toEqual({ type: "setOutput", outputType: "Windows Audio (Low Latency Mode)", device: "", rate: 0, buffer: 144 });
    expect(outputMessage({ mode: "exclusive", device: "TV", rate: 48000, buffer: 0 }, ["ALSA", "JACK"]).outputType).toBe("ALSA");
  });

  it("reads the outputs of the chosen mode, the system's among them, and only the modes there are", () => {
    const reply = {
      problem: "",
      types: [
        { type: "Windows Audio", devices: ["A", "B"], default: 1 },
        { type: "Windows Audio (Exclusive Mode)", devices: ["A"], default: 0 },
      ],
      current: { device: "B", rate: 48000, buffer: 480, rates: [44100, 48000], buffers: [480], outputLatency: 0.01, protection: 0.065, plugins: 0, latency: 0.075 },
    };
    const shared = outputsInfo(DEFAULT_OUTPUT, reply);
    expect(shared).toMatchObject({ modes: ["shared", "exclusive"], devices: ["A", "B"], systemDevice: "B", device: "B", rate: 48000, buffer: 480, latency: 0.075, problem: "" });
    expect(outputsInfo({ mode: "exclusive", device: null, rate: 0, buffer: 0 }, reply).devices).toEqual(["A"]);
    expect(outputsInfo(DEFAULT_OUTPUT, { types: [{ type: "ALSA", devices: ["default"], default: 0 }], current: {} }).modes).toEqual(["shared"]);
  });
});
