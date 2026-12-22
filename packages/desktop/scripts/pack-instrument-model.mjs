// Puts the instrument model's pieces in the one file the app downloads (A5b; the format is in
// src/main/instrument/model-file.ts), and says its size and SHA-256 for INSTRUMENT_MODEL, there too.
//   node scripts/pack-instrument-model.mjs <folder with transcriber.onnx, repairer.onnx,
//   grouper.onnx and naming.f32> <file to write>
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

const [dir, out] = process.argv.slice(2);
if (!dir || !out) throw new Error("Say the folder and the file to write");
const index = {};
const pieces = [];
let at = 0;
for (const [name, file] of [["transcriber", "transcriber.onnx"], ["repairer", "repairer.onnx"], ["grouper", "grouper.onnx"], ["naming", "naming.f32"]]) {
  const data = fs.readFileSync(path.join(dir, file));
  index[name] = [at, data.length];
  at += data.length;
  pieces.push(data);
}
const json = Buffer.from(JSON.stringify(index));
const length = Buffer.alloc(4);
length.writeUInt32LE(json.length);
const all = Buffer.concat([Buffer.from("FHNOTES1"), length, json, ...pieces]);
fs.writeFileSync(out, all);
console.log(`bytes: ${all.length}\nsha256: ${createHash("sha256").update(all).digest("hex")}`);
