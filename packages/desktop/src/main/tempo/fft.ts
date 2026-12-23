/** The Fourier transform the tempo and the key of a file are heard with. */
const turns = new Map<number, { cos: Float64Array; sin: Float64Array }>();

/** In-place radix-2 FFT of `n` complex values. */
export function fft(re: Float64Array, im: Float64Array): void {
  const n = re.length;
  let turn = turns.get(n);
  if (!turn) {
    const cos = Float64Array.from({ length: n / 2 }, (_, k) => Math.cos((-2 * Math.PI * k) / n));
    const sin = Float64Array.from({ length: n / 2 }, (_, k) => Math.sin((-2 * Math.PI * k) / n));
    turns.set(n, (turn = { cos, sin }));
  }
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      [re[i], re[j]] = [re[j]!, re[i]!];
      [im[i], im[j]] = [im[j]!, im[i]!];
    }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const half = len >> 1;
    const every = n / len;
    for (let k = 0; k < half; k++) {
      const c = turn.cos[k * every]!;
      const s = turn.sin[k * every]!;
      for (let i = k; i < n; i += len) {
        const j = i + half;
        const x = re[j]! * c - im[j]! * s;
        const y = re[j]! * s + im[j]! * c;
        re[j] = re[i]! - x;
        im[j] = im[i]! - y;
        re[i]! += x;
        im[i]! += y;
      }
    }
  }
}
