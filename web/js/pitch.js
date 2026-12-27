// One voice or one instrument -> notes, on the quarter-tone grid when the music needs it.
//
//   1. f0 contour: YIN with parabolic refinement, 10 ms hop (or CREPE from the local engine)
//   2. tuning: ensembles rarely sit at A = 440, so the grid is shifted to where the singer
//      actually rests before anything is called a quarter tone
//   3. 24 or 12 tones? Measured, not assumed. A real quarter-tone degree is somewhere the
//      melody *rests*; a slide merely passes through
//   4. notes: Viterbi over (pitch grid + silence) with the scale found in 3 as a prior, so
//      vibrato and slides do not shatter into fragments
import { fft } from './fft.js';
import { fromQ24 } from './maqam.js';
import { median } from './music.js';

export function yin(x, sr, { hop = 0.01, fmin = 65, fmax = 1300, onProgress } = {}) {
  const W = Math.round(sr * 0.04), maxT = Math.ceil(sr / fmin), minT = Math.floor(sr / fmax), H = Math.round(hop * sr);
  let N = 1; while (N < 2 * (W + maxT)) N *= 2; const ar = new Float64Array(N), ai = new Float64Array(N), br = new Float64Array(N), bi = new Float64Array(N), d = new Float64Array(maxT + 2);
  const out = []; let pk = 0; for (let i = 0; i < x.length; i += 7) pk = Math.max(pk, Math.abs(x[i]));
  for (let s = 0; s + W + maxT + 1 < x.length; s += H) {
    let e0 = 0; for (let i = 0; i < W; i++) e0 += x[s + i] ** 2; const rms = Math.sqrt(e0 / W), t = (s + W / 2) / sr;
    if (rms < pk * 0.008) { out.push({ t, f: 0, c: 0, a: rms }); continue; }
    ar.fill(0); ai.fill(0); br.fill(0); bi.fill(0); for (let i = 0; i < W; i++) ar[i] = x[s + i]; for (let i = 0; i < W + maxT + 1; i++) br[i] = x[s + i];
    fft(ar, ai); fft(br, bi); for (let k = 0; k < N; k++) { const r = ar[k] * br[k] + ai[k] * bi[k], m = ar[k] * bi[k] - ai[k] * br[k]; ar[k] = r; ai[k] = -m; } fft(ar, ai); // conj trick: inverse via forward
    let e = e0, sum = 0; d[0] = 1; for (let T = 1; T <= maxT; T++) { e += x[s + W + T - 1] ** 2 - x[s + T - 1] ** 2; const v = Math.max(0, e0 + e - (2 * ar[T]) / N); sum += v; d[T] = sum > 0 ? (v * T) / sum : 1; }
    let best = -1; for (let T = Math.max(2, minT); T < maxT; T++) if (d[T] < 0.14 && d[T] <= d[T + 1]) { best = T; break; }
    if (best < 0) { let m = Infinity; for (let T = Math.max(2, minT); T < maxT; T++) if (d[T] < m) { m = d[T]; best = T; } }
    const a = d[best - 1], b = d[best], c = d[best + 1], q = a - 2 * b + c, off = q ? Math.max(-1, Math.min(1, (0.5 * (a - c)) / q)) : 0;
    out.push({ t, f: sr / (best + off), c: Math.max(0, 1 - b * 2.2), a: rms }); if (onProgress && out.length % 400 === 0) onProgress(s / x.length);
  }
  return out;
}

const RES = 10; // histogram bins of 10 cents
// contour: [{t, f, c, a}] -> { notes:[{midi,cents,raw,start,dur,vel}] in seconds, tuning, quarter, degrees }
export function contourToNotes(contour, { minConf = 0.45, quarter = 'auto', minDur = 0.07 } = {}) {
  const n = contour.length; if (n < 5) return { notes: [], tuning: 0, quarter: false, degrees: [] };
  const hop = contour[1].t - contour[0].t, cents = new Float64Array(n).fill(NaN); // cents above MIDI 0
  for (let i = 0; i < n; i++) { const p = contour[i]; if (p.c >= minConf && p.f > 0) cents[i] = 6900 + 1200 * Math.log2(p.f / 440); }
  // repair octave slips against the local median
  const R = Math.round(0.15 / hop); for (let i = 0; i < n; i++) if (!isNaN(cents[i])) { const w = []; for (let j = Math.max(0, i - 2 * R); j <= Math.min(n - 1, i + 2 * R); j++) if (!isNaN(cents[j])) w.push(cents[j]); const m = median(w); for (const o of [-1200, 1200]) if (Math.abs(cents[i] + o - m) < 150 && Math.abs(cents[i] - m) > 900) cents[i] += o; }
  // centre line: averaging over about one vibrato cycle leaves the note being decorated
  const K = Math.round(0.09 / hop), mid = new Float64Array(n).fill(NaN), slope = new Float64Array(n);
  for (let i = 0; i < n; i++) if (!isNaN(cents[i])) { let s = 0, k = 0; for (let j = Math.max(0, i - K); j <= Math.min(n - 1, i + K); j++) if (!isNaN(cents[j]) && Math.abs(cents[j] - cents[i]) < 170) { s += cents[j]; k++; } mid[i] = s / k; }
  const S = Math.max(2, Math.round(0.05 / hop)); for (let i = S; i < n - S; i++) slope[i] = isNaN(mid[i - S]) || isNaN(mid[i + S]) ? 999 : Math.abs(mid[i + S] - mid[i - S]) / (2 * S * hop); // cents per second
  const rest = []; for (let i = 0; i < n; i++) if (!isNaN(mid[i]) && slope[i] < 220) rest.push(mid[i]);
  if (rest.length < 8) return { notes: [], tuning: 0, quarter: false, degrees: [] };
  // tuning offset: circular mean on the semitone circle (quarter tones pull it by equal and opposite amounts only if rare, so use the strongest mode)
  const semi = new Float64Array(100); for (const c of rest) semi[((Math.round(c) % 100) + 100) % 100]++;
  const smooth = (h, w) => h.map((_, i) => { let s = 0; for (let k = -w; k <= w; k++) s += h[(i + k + h.length) % h.length] * (1 - Math.abs(k) / (w + 1)); return s; });
  const sm = smooth(semi, 12); let top = 0; for (let i = 0; i < 100; i++) if (sm[i] > sm[top]) top = i; const tuning = top > 50 ? top - 100 : top;
  // where does the melody rest, over the octave, in 10-cent steps?
  const oct = new Float64Array(1200 / RES); for (const c of rest) oct[(((Math.round((c - tuning) / RES) % 120) + 120) % 120)]++; const h = smooth(oct, 2), tot = rest.length;
  // a quarter-tone degree is a peak of its own near x50, not the shoulder of a neighbour
  const strength = []; for (let pc = 0; pc < 12; pc++) {
    const c0 = pc * 10 + 5, at = (d) => h[(c0 + d + 120) % 120]; let pk = 0, pv = 0; for (let d = -2; d <= 2; d++) if (at(d) > pv) { pv = at(d); pk = d; }
    const lo = Math.max(at(-5), at(-4)), hi = Math.max(at(5), at(4)); let mass = 0; for (let d = -2; d <= 2; d++) mass += oct[(c0 + d + 120) % 120]; mass /= tot;
    strength.push({ q: pc * 2 + 1, mass, peak: pv > 0 && pv >= Math.max(lo, hi) * 0.8 && Math.abs(pk) <= 2 && at(pk) >= at(pk - 1) && at(pk) >= at(pk + 1), off: pk * RES });
  }
  const qdeg = strength.filter((s) => s.peak && s.mass > 0.035), use = quarter === 'auto' ? qdeg.length > 0 && qdeg.reduce((a, b) => a + b.mass, 0) > 0.06 : !!quarter;
  // prior: how much of the resting time each grid pitch class owns
  const own = new Float64Array(24); for (const c of rest) { const q = Math.round((c - tuning) / 50); own[((q % 24) + 24) % 24]++; }
  const okQ = new Set(qdeg.map((d) => d.q)), cost = new Float64Array(24).map((_, q) => (q % 2 && (!use || (quarter === 'auto' && !okQ.has(q))) ? Infinity : Math.min(2.2, -0.35 * Math.log(own[q] / tot + 0.002)) - 0.35));
  // intonation of each degree as actually sung (E half-flat is rarely exactly 50)
  const centre = new Float64Array(24); for (let q = 0; q < 24; q++) { const w = rest.map((c) => (((c - tuning - q * 50 + 600) % 1200) + 1200) % 1200 - 600).filter((v) => Math.abs(v) < 32); centre[q] = w.length > 12 ? Math.max(-22, Math.min(22, median(w))) : 0; }
  const all = []; for (let i = 0; i < n; i++) if (!isNaN(mid[i])) all.push(mid[i]); all.sort((a, b) => a - b); const loQ = Math.floor((all[0] - tuning) / 50) - 1, hiQ = Math.ceil((all[all.length - 1] - tuning) / 50) + 1, M = hiQ - loQ + 2; // last state = silence
  const D = new Float64Array(M).fill(0), back = []; const STAY = 0, MOVE = 5.5, SIL = 3.2;
  for (let i = 0; i < n; i++) {
    let b = 0; for (let s = 1; s < M; s++) if (D[s] < D[b]) b = s; const bd = D[b], bk = new Int16Array(M), v = !isNaN(mid[i]), onset = i > 2 && contour[i].a > 1.7 * contour[i - 3].a + 1e-5;
    const ND = new Float64Array(M);
    for (let s = 0; s < M; s++) {
      let em; if (s === M - 1) em = v ? 1.1 : 0; else { const q = s + loQ, pq = ((q % 24) + 24) % 24, k = cost[pq]; if (!v) em = 0.75; else if (k === Infinity) em = 50; else { const dv = mid[i] - tuning - q * 50 - centre[pq], sg = use ? 17 : 26; em = Math.min(4, 0.5 * (dv / sg) ** 2 * (slope[i] > 500 ? 0.25 : 0.55)) + k * 0.12; } }
      const mv = bd + (s === M - 1 || b === M - 1 ? SIL : MOVE) - (onset ? 1.5 : 0); if (D[s] + STAY <= mv) { ND[s] = D[s] + em; bk[s] = s; } else { ND[s] = mv + em; bk[s] = b; }
    }
    const m = Math.min(...ND); for (let s = 0; s < M; s++) D[s] = ND[s] - m; back.push(bk);
  }
  let s = 0; for (let k = 1; k < M; k++) if (D[k] < D[s]) s = k; const path = new Int16Array(n); for (let i = n - 1; i >= 0; i--) { path[i] = s; s = back[i][s]; }
  let notes = []; const peakA = Math.max(...contour.map((p) => p.a)); let a = 0;
  const flush = (i0, i1) => { if (path[i0] === M - 1 || (i1 - i0) * hop < minDur) return; const q = path[i0] + loQ, seg = []; let amp = 0; for (let i = i0; i < i1; i++) { if (!isNaN(cents[i])) seg.push(cents[i]); amp = Math.max(amp, contour[i].a); } if (seg.length < (i1 - i0) * 0.4 || amp < 0.05 * peakA) return; notes.push({ ...fromQ24(q), raw: Math.round(median(seg) - tuning - q * 50), start: contour[i0].t - hop / 2, dur: (i1 - i0) * hop, vel: Math.round(45 + 70 * Math.sqrt(amp / peakA)) }); };
  for (let i = 1; i <= n; i++) if (i === n || path[i] !== path[a]) { flush(a, i); a = i; }
  // the grid line a slide crosses on its way is not a note: hand its time to the arrival
  notes = notes.filter((x, k) => {
    const p = notes[k - 1], y = notes[k + 1]; if (!p || !y || x.dur > 0.14) return true; const Q = (v) => v.midi * 2 + (v.cents ?? 0) / 50, touch = x.start - (p.start + p.dur) < 0.03 && y.start - (x.start + x.dur) < 0.03;
    const i0 = Math.max(0, Math.round((x.start - contour[0].t) / hop)), i1 = i0 + Math.round(x.dur / hop); let sl = 0; for (let i = i0; i < i1; i++) sl += Math.min(3000, slope[i] ?? 0); sl /= Math.max(1, i1 - i0);
    if (touch && (Q(x) - Q(p)) * (Q(y) - Q(x)) > 0 && sl > 350) { y.dur += y.start - x.start; y.start = x.start; return false; } return true;
  });
  // repeated notes: a dip and a new attack inside one long note
  const out = []; for (const nt of notes) {
    const i0 = Math.round((nt.start - contour[0].t) / hop) + 6, i1 = Math.round((nt.start + nt.dur - contour[0].t) / hop) - 5; let cut = nt.start, last = i0;
    for (let i = i0; i < i1; i++) { const p = contour[i].a, lo = Math.min(...contour.slice(Math.max(0, i - 6), i).map((c) => c.a)); if (i - last > 9 && p > lo * 2.1 && p > peakA * 0.08) { const t = contour[i].t - 0.03; out.push({ ...nt, start: cut, dur: t - cut }); cut = t; last = i; } }
    out.push({ ...nt, start: cut, dur: nt.start + nt.dur - cut });
  }
  // vibrato, breath and several voices on one line make the level flutter. Two neighbours on the
  // same pitch are two notes only if the sound really sank between them and rose again.
  const W = Math.round(0.03 / hop), amp = new Float64Array(n); for (let i = 0; i < n; i++) { let s = 0, k = 0; for (let j = Math.max(0, i - W); j <= Math.min(n - 1, i + W); j++) { s += contour[j].a; k++; } amp[i] = s / k; }
  const ix = (t) => Math.max(0, Math.min(n - 1, Math.round((t - contour[0].t) / hop))), high = (a, b) => { let m = 0; for (let i = ix(a); i <= ix(b); i++) m = Math.max(m, amp[i]); return m; }, low = (a, b) => { let m = Infinity; for (let i = ix(a); i <= ix(b); i++) m = Math.min(m, amp[i]); return m; };
  const joined = []; for (const x of out) {
    const p = joined[joined.length - 1], end = p && p.start + p.dur;
    if (p && p.midi === x.midi && (p.cents ?? 0) === (x.cents ?? 0) && x.start - end < 0.16 && low(end - 0.08, x.start + 0.05) > 0.5 * Math.min(high(end - 0.3, end), high(x.start, x.start + 0.2))) p.dur = x.start + x.dur - p.start; else joined.push(x);
  }
  for (const x of joined) if (!x.cents) delete x.cents;
  return { notes: joined, tuning, quarter: use, degrees: qdeg.map((d) => ({ ...fromQ24(d.q), share: d.mass, sung: d.off + (d.q % 2 ? 50 : 0) })) };
}
