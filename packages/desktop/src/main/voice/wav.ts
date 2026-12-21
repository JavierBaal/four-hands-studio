/**
 * Reading a WAV of the audio folder for the notes of a voice (A5a, ESTUDIO_PISTAS_AUDIO.md, 12):
 * the stretch a clip plays, mixed to one channel. The folder holds WAVs written by the engine
 * (24-bit) or copied as they came, so 16, 24 and 32-bit integers and 32-bit floats are read.
 */

export interface MonoAudio {
  rate: number;
  samples: Float32Array;
}

const WAVE_FORMAT_PCM = 1;
const WAVE_FORMAT_FLOAT = 3;
const WAVE_FORMAT_EXTENSIBLE = 0xfffe;

/** `seconds` of audio from `from` (both in seconds of the file), the channels averaged. */
export function readWavMono(data: Uint8Array, from = 0, seconds = Infinity): MonoAudio {
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const tag = (at: number) => String.fromCharCode(data[at]!, data[at + 1]!, data[at + 2]!, data[at + 3]!);
  if (data.byteLength < 12 || tag(0) !== "RIFF" || tag(8) !== "WAVE") throw new Error("Not a WAV file");
  let format = 0;
  let channels = 0;
  let rate = 0;
  let bits = 0;
  let dataAt = -1;
  let dataSize = 0;
  for (let at = 12; at + 8 <= data.byteLength; ) {
    const id = tag(at);
    const size = view.getUint32(at + 4, true);
    if (id === "fmt ") {
      format = view.getUint16(at + 8, true);
      channels = view.getUint16(at + 10, true);
      rate = view.getUint32(at + 12, true);
      bits = view.getUint16(at + 22, true);
      // The extensible header names the real format in the first two bytes of its GUID.
      if (format === WAVE_FORMAT_EXTENSIBLE && size >= 26) format = view.getUint16(at + 32, true);
    } else if (id === "data") {
      dataAt = at + 8;
      // A file whose writer never came back to fill the size: what is there.
      dataSize = Math.min(size, data.byteLength - dataAt);
      break;
    }
    at += 8 + size + (size & 1);
  }
  if (dataAt < 0 || !channels || !rate) throw new Error("A WAV file without its format or its data");
  const bytes = bits / 8;
  const known = (format === WAVE_FORMAT_PCM && (bits === 16 || bits === 24 || bits === 32)) || (format === WAVE_FORMAT_FLOAT && bits === 32);
  if (!known) throw new Error(`A WAV format this cannot read: ${format}, ${bits} bits`);
  const frame = bytes * channels;
  const frames = Math.floor(dataSize / frame);
  const first = Math.min(frames, Math.max(0, Math.round(from * rate)));
  const last = Math.min(frames, seconds === Infinity ? frames : first + Math.round(seconds * rate));
  const out = new Float32Array(Math.max(0, last - first));
  const read = (at: number): number => {
    if (format === WAVE_FORMAT_FLOAT) return view.getFloat32(at, true);
    if (bits === 16) return view.getInt16(at, true) / 32768;
    if (bits === 32) return view.getInt32(at, true) / 2147483648;
    const v = data[at]! | (data[at + 1]! << 8) | (data[at + 2]! << 16);
    return ((v << 8) >> 8) / 8388608;
  };
  for (let i = 0; i < out.length; i++) {
    let sum = 0;
    const at = dataAt + (first + i) * frame;
    for (let c = 0; c < channels; c++) sum += read(at + c * bytes);
    out[i] = sum / channels;
  }
  return { rate, samples: out };
}
