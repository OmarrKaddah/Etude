// The Étude ear: a small neural network that hears which piano keys were struck, live.
//
// Trained (research/ear) on many pianos, rooms and microphones; ~57k weights, a few
// milliseconds per 20 ms frame in plain JavaScript, nothing leaves the device.
//
//   audio -> 22.05 kHz -> two spectra (186 ms for pitch, 46 ms for attacks), 36 bins/octave
//         -> for each key, the energy at its harmonics -> shared MLP
//         -> convolution across keys (is this key explained by another one?)
//         -> GRU over time (was it already ringing?) -> P(struck), P(sounding)
//
// The front end must match research/ear/common.py; tests/ear.test.mjs checks parity.
import { fft } from './fft.js';

export const EAR_SR = 22050, HOP = 441;
const NL = 4096, NS = 1024, NB = 310, NK = 88, LO = 21;
export const DECISION_DELAY = 0.055; // s between the hammer and the frame that reports it

function filterbank(n, a4) {
  const hz = EAR_SR / n, base = (27.5 * a4) / 440, bins = [];
  for (let i = 0; i < NB; i++) {
    const fc = base * 2 ** ((i - 1) / 36), half = Math.max(fc * (2 ** (1 / 36) - 1), hz);
    const lo = Math.max(0, Math.ceil((fc - half) / hz)), hi = Math.min(n / 2, Math.floor((fc + half) / hz));
    const w = []; let sum = 0;
    for (let k = lo; k <= hi; k++) { const v = Math.max(0, 1 - Math.abs(k * hz - fc) / half); w.push(v); sum += v; }
    bins.push({ lo, w: Float32Array.from(w, (v) => v / sum) });
  }
  return bins;
}

export class FrontEnd {
  constructor({ a4 = 440 } = {}) {
    this.sizes = [NL, NS].map((n) => {
      const win = new Float32Array(n); let s = 0;
      for (let i = 0; i < n; i++) { win[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / n); s += win[i]; }
      return { n, win, k: 2 / s, fb: filterbank(n, a4), re: new Float64Array(n), im: new Float64Array(n), mag: new Float32Array(n / 2 + 1) };
    });
  }
  // buf: ring-free view whose last sample is "now"; end = index after the last sample
  frame(buf, end, out = [new Float32Array(NB + 1), new Float32Array(NB + 1)]) {
    this.sizes.forEach(({ n, win, k, fb, re, im, mag }, c) => {
      for (let i = 0; i < n; i++) { const j = end - n + i; re[i] = j >= 0 ? buf[j] * win[i] : 0; im[i] = 0; }
      fft(re, im);
      for (let i = 0; i <= n / 2; i++) mag[i] = Math.hypot(re[i], im[i]) * k;
      const o = out[c];
      for (let b = 0; b < NB; b++) { const { lo, w } = fb[b]; let s = 0; for (let i = 0; i < w.length; i++) s += w[i] * mag[lo + i]; o[b] = Math.log10(s + 1e-5) * 0.5 + 1.5; }
      o[NB] = -1;
    });
    return out;
  }
}

function f16(buf) { // little-endian half floats -> Float32Array
  const u = new Uint16Array(buf), o = new Float32Array(u.length);
  for (let i = 0; i < u.length; i++) { const h = u[i], s = h & 0x8000 ? -1 : 1, e = (h >> 10) & 31, m = h & 1023; o[i] = e === 0 ? s * m * 2 ** -24 : s * (1 + m / 1024) * 2 ** (e - 15); }
  return o;
}
export function parseModel(json) {
  const bin = typeof atob === 'function' ? Uint8Array.from(atob(json.data), (c) => c.charCodeAt(0)) : new Uint8Array(Buffer.from(json.data, 'base64'));
  const all = f16(bin.buffer), t = {}; let o = 0;
  for (const [name, shape] of json.tensors) { const n = shape.reduce((a, b) => a * b, 1); t[name] = all.subarray(o, o + n); o += n; }
  return { ...json, data: undefined, t };
}

const sig = (x) => 1 / (1 + Math.exp(-x));

export class EarNet {
  constructor(model) {
    this.m = model; const { H, C, G } = model.cfg; this.H = H; this.C = C; this.G = G;
    const harm = model.harm; this.nIn = harm.length * 3;
    this.ix = new Int16Array(NK * this.nIn);
    for (let i = 0; i < NK; i++) harm.forEach((h, j) => { for (let b = 0; b < 3; b++) { const k = 1 + 3 * i + Math.round(36 * Math.log2(h)) + b - 1; this.ix[(i * harm.length + j) * 3 + b] = k >= 0 && k < NB ? k : NB; } });
    this.z = new Float32Array(NK * H); this.pad = 12;
    this.c1 = new Float32Array(NK * C); this.h = new Float32Array(NK * G); this.c2 = new Float32Array(NK * C);
    this.on = new Float32Array(NK); this.snd = new Float32Array(NK);
    this.x = new Float32Array(this.nIn * model.lags.length);
    this.hist = [];
    // conv weights as [out][in][k] -> [k][in][out] so the inner loop is contiguous
    this.w1 = this._flip(model.t['c1.weight'], C, H); this.w2 = this._flip(model.t['c2.weight'], C, G);
    // linear layer transposed to [in][out]
    const l = model.t['l1.weight'], nx = this.x.length; this.l1 = new Float32Array(l.length);
    for (let o = 0; o < H; o++) for (let i = 0; i < nx; i++) this.l1[i * H + o] = l[o * nx + i];
  }
  _flip(w, O, I) { const r = new Float32Array(w.length); for (let o = 0; o < O; o++) for (let i = 0; i < I; i++) for (let k = 0; k < 25; k++) r[(k * I + i) * O + o] = w[(o * I + i) * 25 + k]; return r; }
  reset() { this.h.fill(0); this.hist = []; }
  _conv(src, I, w, bias, dst, O) {
    for (let p = 0; p < NK; p++) {
      const d = p * O; for (let o = 0; o < O; o++) dst[d + o] = bias[o];
      for (let k = Math.max(0, 12 - p); k < Math.min(25, NK + 12 - p); k++) {
        const s = (p + k - 12) * I;
        for (let i = 0; i < I; i++) { const v = src[s + i]; if (v === 0) continue; const b = (k * I + i) * O; for (let o = 0; o < O; o++) dst[d + o] += v * w[b + o]; }
      }
    }
  }
  // x: [long, short] log spectra (NB+1 each). Returns {on, snd} probabilities (reused arrays).
  step(x) {
    const { H, C, G, nIn } = this, t = this.m.t, lags = this.m.lags;
    this.hist.unshift(x); if (this.hist.length > 5) this.hist.pop();
    const bias = t['l1.bias'], emb = t.emb, z = this.z;
    for (let p = 0; p < NK; p++) {
      const d = p * H; for (let o = 0; o < H; o++) z[d + o] = bias[o] + emb[d + o];
      for (let c = 0; c < lags.length; c++) {
        const f = (this.hist[lags[c][1]] ?? this.hist[this.hist.length - 1])[lags[c][0]];
        for (let i = 0; i < nIn; i++) { const v = f[this.ix[p * nIn + i]], b = (c * nIn + i) * H; for (let o = 0; o < H; o++) z[d + o] += v * this.l1[b + o]; }
      }
      for (let o = 0; o < H; o++) if (z[d + o] < 0) z[d + o] = 0;
    }
    this._conv(z, H, this.w1, t['c1.bias'], this.c1, C);
    for (let i = 0; i < this.c1.length; i++) if (this.c1[i] < 0) this.c1[i] = 0;
    const wi = t['gru.weight_ih_l0'], wh = t['gru.weight_hh_l0'], bi = t['gru.bias_ih_l0'], bh = t['gru.bias_hh_l0'], h = this.h, nh = new Float32Array(G);
    for (let p = 0; p < NK; p++) {
      const ci = p * C, hi = p * G;
      const dot = (row, w, src, off, n) => { let s = 0; const r = row * n; for (let i = 0; i < n; i++) s += w[r + i] * src[off + i]; return s; };
      for (let g = 0; g < G; g++) {
        const r = sig(dot(g, wi, this.c1, ci, C) + bi[g] + dot(g, wh, h, hi, G) + bh[g]);
        const u = sig(dot(G + g, wi, this.c1, ci, C) + bi[G + g] + dot(G + g, wh, h, hi, G) + bh[G + g]);
        const n = Math.tanh(dot(2 * G + g, wi, this.c1, ci, C) + bi[2 * G + g] + r * (dot(2 * G + g, wh, h, hi, G) + bh[2 * G + g]));
        nh[g] = (1 - u) * n + u * h[hi + g];
      }
      h.set(nh, hi);
    }
    this._conv(h, G, this.w2, t['c2.bias'], this.c2, C);
    const ow = t['out.weight'], ob = t['out.bias'], N = C + G;
    for (let p = 0; p < NK; p++) {
      let a = ob[0], b = ob[1];
      for (let i = 0; i < C; i++) { const v = this.c2[p * C + i]; if (v > 0) { a += v * ow[i]; b += v * ow[N + i]; } }
      for (let i = 0; i < G; i++) { const v = h[p * G + i]; a += v * ow[C + i]; b += v * ow[N + C + i]; }
      this.on[p] = sig(a); this.snd[p] = sig(b);
    }
    return this;
  }
}

// Any sample rate -> 22.05 kHz with a windowed-sinc low-pass, streaming.
export class Resampler {
  constructor(from) {
    this.step = from / EAR_SR; this.pos = 0; this.buf = new Float32Array(0);
    const cut = Math.min(1, 1 / this.step) * 0.92; this.R = Math.ceil(12 * Math.max(1, this.step)); this.P = 64;
    this.tab = Array.from({ length: this.P + 1 }, (_, f) => { const w = new Float32Array(2 * this.R); let s = 0; for (let i = 0; i < w.length; i++) { const x = i - this.R + 1 - f / this.P, a = Math.PI * x * cut; w[i] = (Math.abs(x) < 1e-9 ? 1 : Math.sin(a) / a) * (0.5 + 0.5 * Math.cos((Math.PI * x) / this.R)); if (Math.abs(x) > this.R) w[i] = 0; s += w[i]; } return w.map((v) => v / s); });
  }
  push(x) {
    const b = new Float32Array(this.buf.length + x.length); b.set(this.buf); b.set(x, this.buf.length);
    const out = [], R = this.R;
    while (Math.floor(this.pos) + 2 * R <= b.length) { const i = Math.floor(this.pos), w = this.tab[Math.round((this.pos - i) * this.P)]; let s = 0; for (let k = 0; k < 2 * R; k++) s += b[i + k] * w[k]; out.push(s); this.pos += this.step; }
    const drop = Math.min(Math.floor(this.pos), b.length); this.buf = b.slice(drop); this.pos -= drop;
    return Float32Array.from(out);
  }
}

// Streaming listener. push(samples) returns one record per 20 ms:
//   { time, onsets: [{midi, time, p, sure}], on, snd }
// An onset is reported as soon as it is plausible (p >= lo) and reported again with
// sure = true once it is certain (p >= hi). A follower that expects the note can take the
// first; anything that would be called a mistake has to wait for the second.
export class Ear {
  constructor(model, { sampleRate, a4 = 440, lo = 0.22, hi = 0.8 } = {}) {
    this.net = new EarNet(model); this.fe = new FrontEnd({ a4 }); this.rs = Math.abs(sampleRate - EAR_SR) < 1 ? null : new Resampler(sampleRate);
    this.lo = lo; this.hi = hi; this.buf = new Float32Array(NL * 4); this.end = 0; this.done = 0; this.total = 0; this.t0 = 0;
    this.state = Array.from({ length: NK }, () => ({ armed: true, last: -9, sure: false }));
  }
  push(samples) {
    const x = this.rs ? this.rs.push(samples) : samples, out = [];
    let i = 0;
    while (i < x.length) {
      const need = HOP - (this.total % HOP), n = Math.min(need, x.length - i);
      if (this.end + n > this.buf.length) { this.buf.copyWithin(0, this.end - NL, this.end); this.end = NL; }
      this.buf.set(x.subarray(i, i + n), this.end); this.end += n; this.total += n; i += n;
      if (this.total % HOP === 0) out.push(this._frame());
    }
    return out;
  }
  _frame() {
    const f = this.fe.frame(this.buf, this.end), r = this.net.step(f), t = this.total / EAR_SR, onsets = [];
    for (let k = 0; k < NK; k++) {
      const p = r.on[k], s = this.state[k];
      if (p >= this.lo && s.armed && t - s.last > 0.07) { s.armed = false; s.last = t; s.sure = p >= this.hi; onsets.push({ midi: LO + k, time: t - DECISION_DELAY, p, sure: s.sure, strength: 1 + 2 * p }); }
      else if (!s.armed && !s.sure && p >= this.hi && t - s.last < 0.12) { s.sure = true; onsets.push({ midi: LO + k, time: s.last - DECISION_DELAY, p, sure: true, again: true, strength: 1 + 2 * p }); }
      if (p < this.lo * 0.6) s.armed = true;
    }
    return { time: t - DECISION_DELAY, onsets, on: Float32Array.from(r.on), snd: Float32Array.from(r.snd) };
  }
}

let cached = null;
export async function loadEar() {
  if (!cached) cached = (async () => {
    const url = new URL('../models/ear.json', import.meta.url);
    if (url.protocol === 'file:') { const fs = await import('node:fs'); return parseModel(JSON.parse(fs.readFileSync(url, 'utf8'))); }
    const r = await fetch(url); if (!r.ok) throw new Error('model missing'); return parseModel(await r.json());
  })().catch((e) => { cached = null; throw e; });
  return cached;
}
