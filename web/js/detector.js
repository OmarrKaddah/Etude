// Piano-aware spectral analysis.
//
// For every piano key p we measure how much "harmonic evidence" the current frame has
// for that key, using the stiff-string partial model of a real piano:
//
//     f_h(p) = h · f0(p) · sqrt(1 + B·h²),   f0(p) = A4 · 2^((p-69)/12)
//
// A4 (tuning reference) and B (inharmonicity) are calibrated on the actual instrument,
// so an old piano tuned below 440 Hz, or with stretched octaves, still scores correctly.
//
// Pipeline per frame:
//   1. Hann-windowed FFT -> compressed log magnitude  L[k] = ln(1 + γ|X[k]|)
//   2. Spectral whitening: W[k] = max(0, L[k] - mean_{|j-k|<=K} L[j])   (removes timbre
//      tilt and broadband noise; peaks survive)
//   3. Partial amplitudes a(p,h) = max of W in a ±30 cent window around f_h(p)
//   4. Salience S(p) = Σ_h w(p,h)·a(p,h) / Σ_h w(p,h), where w is either a generic
//      prior or a template learned from this piano (per stop: piano / harpsichord / organ)
//   5. Sub-octave gate: a key's odd partials must be present, otherwise the evidence
//      is explained by the octave above (kills the classic p-12 ghost).
//
// The same analyzer serves three consumers: score-informed verification (is the
// expected chord sounding?), blind multi-pitch estimation (what was actually played?)
// and calibration (tuning, inharmonicity, timbre templates).

import { magnitudeSpectrum, parabolicPeak } from './fft.js';
import { midiToFreq, clamp, median } from './music.js';

export const LO = 21, HI = 108, NKEYS = HI - LO + 1;

export class PianoAnalyzer {
  constructor({ sampleRate, fftSize = 8192, a4 = 440, B = 3e-4, maxHarm = 10, maxFreq = 9000, gamma = 1000, floorBins = 16 } = {}) {
    this.sr = sampleRate;
    this.n = fftSize;
    this.a4 = a4;
    this.B = B;
    this.H = maxHarm;
    this.maxFreq = Math.min(maxFreq, sampleRate * 0.45);
    this.gamma = gamma;
    this.K = floorBins;
    this.templates = null; // Map midi -> Float32Array(H) weights
    this._build();
  }

  setTuning(a4) { this.a4 = a4; this._build(); }
  setInharmonicity(B) { this.B = B; this._build(); }
  // templates: [{midi, amps:[...]}]; nearest calibrated key's template is used for each key
  setTemplates(list) {
    if (!list || !list.length) { this.templates = null; this._build(); return; }
    const sorted = [...list].sort((a, b) => a.midi - b.midi);
    this.templates = new Map();
    for (let p = LO; p <= HI; p++) {
      let best = sorted[0];
      for (const t of sorted) if (Math.abs(t.midi - p) < Math.abs(best.midi - p)) best = t;
      this.templates.set(p, best.amps);
    }
    this._build();
  }

  partialFreq(p, h) { return h * midiToFreq(p, this.a4) * Math.sqrt(1 + this.B * h * h); }

  _build() {
    const binHz = this.sr / this.n;
    this.binHz = binHz;
    const H = this.H;
    this.center = new Int32Array(NKEYS * H).fill(-1);
    this.radius = new Int32Array(NKEYS * H);
    this.weight = new Float32Array(NKEYS * H);
    this.nh = new Int32Array(NKEYS);
    const tol = Math.pow(2, 30 / 1200) - 1; // ±30 cents
    for (let i = 0; i < NKEYS; i++) {
      const p = LO + i;
      const f0 = midiToFreq(p, this.a4);
      const tmpl = this.templates?.get(p);
      let count = 0;
      for (let h = 1; h <= H; h++) {
        const f = this.partialFreq(p, h);
        if (f > this.maxFreq) break;
        const idx = i * H + h - 1;
        this.center[idx] = Math.round(f / binHz);
        // tolerance grows slightly with h because B is only an estimate
        this.radius[idx] = Math.max(1, Math.round((f * tol * (1 + 0.04 * h)) / binHz));
        let w;
        if (tmpl) w = 0.15 + (tmpl[h - 1] || 0);
        else {
          w = 1 / Math.pow(h, 0.5);
          // fundamentals of bass strings are weak and poorly resolved
          if (f0 < 110 && h <= 2) w *= f0 < 60 ? 0.25 : 0.55;
        }
        this.weight[idx] = w;
        count++;
      }
      this.nh[i] = count;
    }
  }

  // Analyze one time-domain frame (length fftSize). Returns per-key salience.
  analyze(frame) {
    const mag = magnitudeSpectrum(frame, this.n);
    const nb = mag.length;
    const L = new Float32Array(nb);
    let energy = 0;
    for (let k = 0; k < nb; k++) { L[k] = Math.log1p(this.gamma * mag[k]); energy += mag[k] * mag[k]; }
    // moving-average floor via prefix sums
    const cs = new Float64Array(nb + 1);
    for (let k = 0; k < nb; k++) cs[k + 1] = cs[k] + L[k];
    const W = new Float32Array(nb);
    const K = this.K;
    for (let k = 0; k < nb; k++) {
      const a = Math.max(0, k - K), b = Math.min(nb, k + K + 1);
      const floor = (cs[b] - cs[a]) / (b - a);
      W[k] = Math.max(0, L[k] - floor);
    }
    const res = this.saliences(W);
    res.white = W;
    res.mag = mag;
    res.energy = Math.sqrt(energy / nb);
    return res;
  }

  // Partial amplitudes + salience from a whitened spectrum (can be a modified copy).
  saliences(W) {
    const H = this.H;
    const amps = new Float32Array(NKEYS * H);
    const sal = new Float32Array(NKEYS);
    const raw = new Float32Array(NKEYS);
    for (let i = 0; i < NKEYS; i++) {
      let num = 0, den = 0, odd = 0, nOdd = 0, even = 0, nEven = 0;
      for (let h = 1; h <= this.nh[i]; h++) {
        const idx = i * H + h - 1;
        const c = this.center[idx], r = this.radius[idx];
        let m = 0;
        for (let k = Math.max(1, c - r); k <= Math.min(W.length - 1, c + r); k++) if (W[k] > m) m = W[k];
        amps[idx] = m;
        num += this.weight[idx] * m;
        den += this.weight[idx];
        if (h <= 6) { if (h % 2) { odd += m; nOdd++; } else { even += m; nEven++; } }
      }
      const s = den > 0 ? num / den : 0;
      raw[i] = s;
      const o = nOdd ? odd / nOdd : 0;
      const e = nEven ? even / nEven : 0;
      const gate = nEven ? clamp(o / (0.45 * e + 0.05), 0, 1) : 0.6; // single-partial keys are weak evidence
      sal[i] = s * gate;
    }
    return { sal, raw, amps };
  }

  // Remove the partials of key p from a whitened spectrum (explaining-away).
  // Uses all partials up to maxFreq (not only the H used for salience): the upper
  // partials of a mid-range note otherwise masquerade as top-octave keys.
  // Spectral-smoothness rule (Klapuri 2003): a chosen note only "owns" the part of each
  // partial that its smooth amplitude envelope predicts; any excess (a shared partial,
  // e.g. G3's 2nd partial = C3's 3rd) is left in place for the other notes.
  explain(W, p) {
    const tol = Math.pow(2, 35 / 1200) - 1;
    const parts = [];
    for (let h = 1; h <= 40; h++) {
      const f = this.partialFreq(p, h);
      if (f > this.maxFreq) break;
      const c = Math.round(f / this.binHz);
      const r = Math.max(1, Math.round((f * tol * (1 + 0.04 * h)) / this.binHz)) + 1;
      let m = 0;
      for (let k = Math.max(0, c - r); k <= Math.min(W.length - 1, c + r); k++) if (W[k] > m) m = W[k];
      parts.push({ c, r, m });
    }
    for (let j = 0; j < parts.length; j++) {
      const nb = [parts[j - 1]?.m, parts[j].m, parts[j + 1]?.m].filter((x) => x !== undefined);
      const smooth = nb.reduce((a, b) => a + b, 0) / nb.length;
      const sub = Math.min(parts[j].m, smooth * 1.15);
      const { c, r } = parts[j];
      for (let k = Math.max(0, c - r); k <= Math.min(W.length - 1, c + r); k++) W[k] = Math.max(0, W[k] - sub);
    }
  }

  // Blind multi-pitch estimate: greedy pick + explain-away. thr is in salience units.
  multiPitch(W, { thr = 0.9, maxPoly = 6, range = [LO, HI] } = {}) {
    const work = Float32Array.from(W);
    const found = [];
    for (let iter = 0; iter < maxPoly; iter++) {
      const { sal } = this.saliences(work);
      let best = -1, bv = 0;
      for (let p = range[0]; p <= range[1]; p++) {
        const v = sal[p - LO];
        if (v > bv) { bv = v; best = p; }
      }
      if (best < 0 || bv < thr) break;
      // a second pick needs to be meaningfully strong relative to the first
      if (found.length && bv < 0.3 * found[0].strength) break;
      found.push({ midi: best, strength: bv });
      this.explain(work, best);
    }
    return found;
  }

  // Octave-doubling test: if p and p+12 are both expected and p is sounding,
  // p+12 adds energy only to p's even partials. Ratio even/odd vs the template's.
  octaveAbove(amps, p) {
    const i = p - LO, H = this.H;
    let odd = 0, even = 0;
    for (let h = 1; h <= Math.min(6, this.nh[i]); h++) {
      const v = amps[i * H + h - 1];
      if (h % 2) odd += v; else even += v;
    }
    return even / (odd + 1e-3);
  }

  harmonicAmps(amps, p) {
    const i = p - LO, H = this.H;
    return Array.from(amps.slice(i * H, i * H + H));
  }
}

// Turns frame-by-frame analysis into note onsets.
//
// Each frame: blind multi-pitch (greedy pick + explaining-away) gives the set of keys
// that are sounding. A key produces an onset when it appears (absent in the previous
// frames) or when it is re-struck: a broadband attack (positive spectral flux well
// above its running median) coincides with a rise in that key's strength after it had
// decayed. A long analysis window keeps "filling up" for ~N/sr seconds after an attack,
// so a plain rise test would double-trigger; the decay requirement prevents that.
export class OnsetTracker {
  constructor({ analyzer, hopSec, absThr = 0.55, refractorySec = 0.16, maxPoly = 8, range = [LO, HI] } = {}) {
    this.an = analyzer;
    this.hop = hopSec;
    this.absThr = absThr;
    this.refr = refractorySec;
    this.maxPoly = maxPoly;
    this.range = range;
    this.prevWhite = null;
    this.fluxHist = [];
    this.state = new Map(); // midi -> {lastSeen, lastV, lastOnset, peak, min}
    this.whiteHist = [];
    this.noise = 0.25;
  }

  // Share of a key's partials that rose sharply versus the last ~80 ms. A true
  // re-strike lifts all of them; a different note that merely shares a partial or two
  // with a ringing key (C3's 5th partial = E4's 2nd) lifts only a few.
  risingFraction(midi, white) {
    const an = this.an, i = midi - LO, H = an.H;
    const past = this.whiteHist.slice(0, -1);
    if (!past.length) return 1;
    let rising = 0, n = 0;
    for (let h = 1; h <= Math.min(8, an.nh[i]); h++) {
      const idx = i * H + h - 1, c = an.center[idx], r = an.radius[idx];
      let now = 0, before = Infinity;
      for (let k = Math.max(1, c - r); k <= Math.min(white.length - 1, c + r); k++) now = Math.max(now, white[k]);
      for (const w of past) { let m = 0; for (let k = Math.max(1, c - r); k <= Math.min(w.length - 1, c + r); k++) m = Math.max(m, w[k]); before = Math.min(before, m); }
      if (now < 0.15 && before < 0.15) continue;
      n++;
      if (now > before + 0.35) rising++;
    }
    return n ? rising / n : 0;
  }

  push(res, time) {
    const { white, sal } = res;
    // noise level: median salience across keys (most keys are silent)
    let s = 0; const arr = Array.from(sal); arr.sort((a, b) => a - b);
    s = arr[arr.length >> 1];
    this.noise = 0.97 * this.noise + 0.03 * s;
    const thr = Math.max(this.absThr, this.noise * 3);
    // spectral flux (positive change of whitened spectrum)
    let flux = 0;
    if (this.prevWhite) for (let k = 0; k < white.length; k++) { const d = white[k] - this.prevWhite[k]; if (d > 0) flux += d; }
    this.prevWhite = white;
    this.whiteHist.push(white); if (this.whiteHist.length > 5) this.whiteHist.shift();
    const fMed = this.fluxHist.length ? median(this.fluxHist) : flux;
    const attack = flux > 1.8 * fMed + 5;
    this.fluxHist.push(flux); if (this.fluxHist.length > 50) this.fluxHist.shift();

    const notes = this.an.multiPitch(white, { thr, maxPoly: this.maxPoly, range: this.range });
    const present = new Map(notes.map((n) => [n.midi, n.strength]));
    const onsets = [];
    for (const [midi, v] of present) {
      let st = this.state.get(midi);
      if (!st) { st = { lastSeen: -1e9, lastV: 0, lastOnset: -1e9, peak: 0, min: Infinity }; this.state.set(midi, st); }
      // silent long enough: an appearance is new — unless the key was heard in the last
      // two seconds, in which case it may just be resurfacing through shared partials
      const gone = time - st.lastSeen > 0.3 && (time - st.lastSeen > 2 || this.risingFraction(midi, white) >= 0.5);
      // a key that is still ringing (or flickered out of the top-N for a frame) only
      // re-triggers with a real attack: broadband flux + its own strength jumping
      // above where it had decayed to
      const restrike = !gone && attack && time - st.lastOnset > 0.2 && this.risingFraction(midi, white) >= 0.55;
      if ((gone || restrike) && time - st.lastOnset > this.refr) {
        onsets.push({ midi, time, strength: v });
        st.lastOnset = time; st.peak = v; st.min = v;
      } else {
        st.peak = Math.max(st.peak, v);
        if (time - st.lastOnset > 0.15) st.min = Math.min(st.min, v);
      }
      st.lastSeen = time; st.lastV = v;
    }
    return { onsets, active: [...present.keys()], thr, attack };
  }
}

// ---------- calibration helpers ----------

// Precise frequency of the strongest peak near `fGuess` (±`cents`), averaged over frames.
export function measurePeakFreq(frames, sr, fGuess, cents = 80, padSize = 32768) {
  const ests = [];
  for (const fr of frames) {
    const mag = magnitudeSpectrum(fr, padSize);
    const binHz = sr / padSize;
    const lo = Math.floor((fGuess * Math.pow(2, -cents / 1200)) / binHz);
    const hi = Math.ceil((fGuess * Math.pow(2, cents / 1200)) / binHz);
    let best = lo, bv = -Infinity;
    const logm = (k) => Math.log(mag[k] + 1e-12);
    for (let k = lo; k <= hi; k++) if (mag[k] > bv) { bv = mag[k]; best = k; }
    if (best <= lo || best >= hi) continue;
    const pk = parabolicPeak({ [best - 1]: logm(best - 1), [best]: logm(best), [best + 1]: logm(best + 1) }, best);
    ests.push(pk.bin * binHz);
  }
  return ests.length ? median(ests) : null;
}

// Estimate tuning reference A4 from a sustained key p.
export function estimateA4(frames, sr, p, nominalA4 = 440) {
  // use the 2nd partial for low notes, fundamental otherwise; correct for typical B
  const f0 = midiToFreq(p, nominalA4);
  const f = measurePeakFreq(frames, sr, f0, 90);
  if (!f) return null;
  return nominalA4 * f / f0;
}

// Fit inharmonicity: (f_h/h)^2 = f0^2 + f0^2·B·h^2  (linear in h^2).
export function estimateInharmonicity(frames, sr, p, a4 = 440, maxH = 12) {
  const f0 = midiToFreq(p, a4);
  const xs = [], ys = [];
  let Bguess = 2e-4;
  for (let h = 1; h <= maxH; h++) {
    const guess = h * f0 * Math.sqrt(1 + Bguess * h * h);
    if (guess > sr * 0.4) break;
    const f = measurePeakFreq(frames, sr, guess, 45);
    if (!f) continue;
    xs.push(h * h);
    ys.push((f / h) ** 2);
    if (xs.length >= 3) {
      const fit = linfit(xs, ys);
      if (fit.a > 0 && fit.b > 0) Bguess = fit.b / fit.a;
    }
  }
  if (xs.length < 4) return null;
  const { a, b } = linfit(xs, ys);
  if (a <= 0) return null;
  return { f0: Math.sqrt(a), B: Math.max(0, b / a), partials: xs.length };
}

function linfit(xs, ys) {
  const n = xs.length;
  const mx = xs.reduce((s, x) => s + x, 0) / n, my = ys.reduce((s, y) => s + y, 0) / n;
  let sxx = 0, sxy = 0;
  for (let i = 0; i < n; i++) { sxx += (xs[i] - mx) ** 2; sxy += (xs[i] - mx) * (ys[i] - my); }
  const b = sxy / sxx;
  return { a: my - b * mx, b };
}
