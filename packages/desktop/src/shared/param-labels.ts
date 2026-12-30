/** What the parameters of Four Hands' own effects are called in the interface: their window, the lanes and the list to automate. */
import type { ParamDef } from "@fourhands/core";
import type { Lang } from "./i18n.js";

/** Spanish names for the parameters (the AI and the file keep the English ids). */
const ES_LABELS: Record<string, string> = {
  threshold: "Umbral",
  ratio: "Ratio",
  attack: "Ataque",
  release: "Relajación",
  knee: "Rodilla",
  makeup: "Ganancia",
  gain: "Entrada",
  ceiling: "Techo",
  // Reverb (F2.2 part D) and delay.
  mix: "Mezcla",
  sync: "Al tempo",
  note: "Figura",
  feedback: "Repeticiones",
  lowCut: "Corte graves",
  highCut: "Corte agudos",
  pingPong: "Ping-pong",
  time: "Tiempo",
  tone: "Brillo",
  preDelay: "Predelay",
  // Mastering effects (ESTUDIO_EFECTOS_MASTER.md).
  output: "Salida",
  drive: "Impulso",
  character: "Carácter",
  autoGain: "Volumen igualado",
  monoBelow: "Mono por debajo",
  monoFreq: "Hasta",
  range: "Rango",
  hold: "Retención",
  detector: "Medida",
  band4: "4 bandas",
  // Curves (the window has its own shorter names; these say which curve).
  timeEvery: "Largo de la curva de tiempo",
  timeAmount: "Cantidad de tiempo",
  timeBands: "Bandas del tiempo",
  bitsEvery: "Largo de la curva de bits",
  bitsAmount: "Cantidad de bits",
  bitsBands: "Bandas de los bits",
  bitsRate: "Muestreo de los bits",
  bitsDepth: "Bits que quedan",
  distortionEvery: "Largo de la curva de distorsión",
  distortionAmount: "Cantidad de distorsión",
  distortionBands: "Bandas de la distorsión",
  distortionType: "Carácter de la distorsión",
  distortionDrive: "Impulso de la distorsión",
  distortionTone: "Tono de la distorsión",
  filterEvery: "Largo de la curva de filtro",
  filterAmount: "Cantidad de filtro",
  filterBands: "Bandas del filtro",
  filterType: "Lo que deja pasar el filtro",
  filterFrom: "Filtro, abajo",
  filterTo: "Filtro, arriba",
  filterResonance: "Resonancia del filtro",
  filterDrive: "Impulso del filtro",
  noiseEvery: "Largo de la curva de ruido",
  noiseAmount: "Cantidad de ruido",
  noiseBands: "Bandas que escucha el ruido",
  noiseFrom: "Ruido, abajo",
  noiseTo: "Ruido, arriba",
  noiseFollows: "Lo que sigue el ruido",
  volumeEvery: "Largo de la curva de volumen",
  volumeAmount: "Cantidad de volumen",
  volumeBands: "Bandas del volumen",
  widthEvery: "Largo de la curva de anchura",
  widthAmount: "Cantidad de anchura",
  widthBands: "Bandas de la anchura",
  panEvery: "Largo de la curva de paneo",
  panAmount: "Cantidad de paneo",
  panBands: "Bandas del paneo",
  cross1: "Corte entre graves y medios",
  cross2: "Corte entre medios y agudos",
  cross3: "Corte entre agudos y aire",
  widthLow: "Anchura de los graves",
  widthMid: "Anchura de los medios",
  widthHigh: "Anchura de los agudos",
  lowCutFreq: "Corte graves: frecuencia",
  highCutFreq: "Corte agudos: frecuencia",
  repeat: "Se repite",
};

/** The bands of the EQ and the multiband, whose parameters are the same ones band after band. */
const ES_EQ_BANDS: Record<string, string> = { low: "Graves", lowMid: "Medios graves", highMid: "Medios agudos", high: "Agudos" };
const ES_EQ: Record<string, string> = {
  Freq: "frecuencia", Gain: "ganancia", Q: "Q", Dyn: "dinámica", Range: "rango", Auto: "automático", Threshold: "umbral", Attack: "ataque", Release: "relajación",
  Free: "disparo libre", TrigLow: "disparo desde", TrigHigh: "disparo hasta",
};
const ES_MB_BANDS = ["Graves", "Medios", "Agudos", "Aire"];
const ES_MB: Record<string, string> = { threshold: "umbral", ratio: "ratio", attack: "ataque", release: "relajación", gain: "ganancia", solo: "solo", off: "anulada" };

function bandLabel(id: string): string | undefined {
  const eq = /^(lowMid|highMid|low|high)([A-Z][A-Za-z]*)$/.exec(id);
  if (eq && ES_EQ[eq[2]!]) return `${ES_EQ_BANDS[eq[1]!]}: ${ES_EQ[eq[2]!]}`;
  const mb = /^([a-z]+)([1-4])$/.exec(id);
  if (mb && ES_MB[mb[1]!]) return `${ES_MB_BANDS[Number(mb[2]) - 1]}: ${ES_MB[mb[1]!]}`;
  return undefined;
}

export function paramLabel(def: ParamDef, lang: Lang): string {
  return lang === "es" ? (ES_LABELS[def.id] ?? bandLabel(def.id) ?? def.name) : def.name;
}
