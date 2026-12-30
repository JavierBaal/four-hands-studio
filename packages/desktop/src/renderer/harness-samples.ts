/** A made-up sample library for the harness (interface tests and sketches): no file of anyone's. */
import { type Sample, SHAPE_POINTS, describeSample } from "../shared/samples.js";

const FOLDER = "D:\\Samples\\Muestras";
const LOOPS = ["Dusk Pad", "Low Drone", "Felt Piano", "Broken Choir", "Rain Texture", "Bowed Guitar", "Slow Drums", "Tape Strings"];
const HITS = ["Deep Kick", "Rim Snare", "Metal Impact", "Reverse Swell"];
const KEYS = ["Am", "Cmin", "F#min", "Emaj", "Dm", "Gmaj"];
const TEMPOS = [60, 72, 80, 90, 110, 120, 145];

function shape(seed: number, hit: boolean): string {
  let s = seed * 7919 + 1;
  let out = "";
  for (let i = 0; i < SHAPE_POINTS; i++) {
    s = (s * 48271) % 2147483647;
    const level = hit ? Math.exp(-i / 14) : 0.35 + 0.4 * Math.abs(Math.sin((i * (1 + (seed % 5))) / 11));
    out += String.fromCharCode(Math.min(255, Math.round(255 * level * (0.6 + 0.4 * (s / 2147483647)))));
  }
  return btoa(out);
}

export function harnessSamples(count = 420): Sample[] {
  return Array.from({ length: count }, (_, i) => {
    const hit = i % 4 === 3;
    const bpm = TEMPOS[i % TEMPOS.length]!;
    const said = i % 5 !== 0;
    const name = hit ? `${HITS[(i >> 2) % HITS.length]} ${String(i).padStart(3, "0")}` : `${LOOPS[i % LOOPS.length]} ${said ? `${bpm}bpm ${KEYS[i % KEYS.length]}` : String(i).padStart(3, "0")}`;
    const dir = hit ? "One Shots" : "Loops";
    const seconds = hit ? 1.4 : (60 / bpm) * 16;
    return describeSample(`${FOLDER}\\${dir}\\${name} ${i}.wav`, FOLDER, dir, name, { seconds, shape: shape(i + 1, hit), ...(said || hit ? {} : { tempo: { bpm, loop: true } }) }, said && !hit ? { loop: true, bpm, tags: ["cinematic", ...(i % 3 ? ["strings"] : ["pads"]), ...(i % 2 ? ["dark"] : [])] } : undefined);
  });
}
