// Radix-2 complex FFT with cached tables, plus helpers for windowed magnitude spectra.

const cache = new Map();

function tables(n) {
  let t = cache.get(n);
  if (t) return t;
  const levels = Math.log2(n);
  if (levels !== Math.floor(levels)) throw new Error('FFT size must be a power of 2');
  const rev = new Uint32Array(n);
  for (let i = 0; i < n; i++) {
    let r = 0;
    for (let b = 0; b < levels; b++) r = (r << 1) | ((i >>> b) & 1);
    rev[i] = r;
  }
  const cos = new Float64Array(n / 2);
  const sin = new Float64Array(n / 2);
  for (let i = 0; i < n / 2; i++) {
    cos[i] = Math.cos((2 * Math.PI * i) / n);
    sin[i] = Math.sin((2 * Math.PI * i) / n);
  }
  t = { rev, cos, sin };
  cache.set(n, t);
  return t;
}

// In-place FFT of (re, im).
export function fft(re, im) {
  const n = re.length;
  const { rev, cos, sin } = tables(n);
  for (let i = 0; i < n; i++) {
    const j = rev[i];
    if (j > i) {
      let t = re[i]; re[i] = re[j]; re[j] = t;
      t = im[i]; im[i] = im[j]; im[j] = t;
    }
  }
  for (let size = 2; size <= n; size <<= 1) {
    const half = size >> 1;
    const step = n / size;
    for (let i = 0; i < n; i += size) {
      for (let j = i, k = 0; j < i + half; j++, k += step) {
        const tr = re[j + half] * cos[k] + im[j + half] * sin[k];
        const ti = -re[j + half] * sin[k] + im[j + half] * cos[k];
        re[j + half] = re[j] - tr;
        im[j + half] = im[j] - ti;
        re[j] += tr;
        im[j] += ti;
      }
    }
  }
}

const windows = new Map();
export function hann(n) {
  let w = windows.get(n);
  if (!w) {
    w = new Float32Array(n);
    for (let i = 0; i < n; i++) w[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (n - 1));
    windows.set(n, w);
  }
  return w;
}

// Magnitude spectrum (n/2+1 bins) of a frame, Hann windowed, zero padded to `size`.
export function magnitudeSpectrum(frame, size = frame.length) {
  const n = frame.length;
  const w = hann(n);
  const re = new Float64Array(size);
  const im = new Float64Array(size);
  for (let i = 0; i < n; i++) re[i] = frame[i] * w[i];
  fft(re, im);
  const out = new Float32Array(size / 2 + 1);
  const norm = 2 / n;
  for (let k = 0; k <= size / 2; k++) out[k] = Math.hypot(re[k], im[k]) * norm;
  return out;
}

// Parabolic interpolation of a peak in a (log) spectrum. Returns fractional bin and height.
export function parabolicPeak(spec, k) {
  const a = spec[k - 1], b = spec[k], c = spec[k + 1];
  const d = a - 2 * b + c;
  if (d === 0 || !isFinite(d)) return { bin: k, value: b };
  const p = (0.5 * (a - c)) / d;
  return { bin: k + p, value: b - 0.25 * (a - c) * p };
}
