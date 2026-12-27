import test from 'node:test'; import assert from 'node:assert/strict';
import { yin, contourToNotes } from '../web/js/pitch.js'; import { maqamExercise, detectMaqam, q24, MAQAMAT } from '../web/js/maqam.js';
import { onsetF1 } from '../research/metrics.mjs'; import { rng } from '../research/render.mjs';
const SR = 22050;
// a sung line: portamento, delayed vibrato, breath, formant-ish harmonics, off-440 tuning
export function sing(notes, { spq = 0.55, tune = 0, vib = 35, glide = 0.05, noise = 0.01, plucked = false, seed = 4 } = {}) {
  const r = rng(seed), end = Math.max(...notes.map((n) => n.start + n.dur)) * spq + 0.6, x = new Float32Array(Math.ceil(end * SR)), H = [1, 0.7, 0.5, 0.35, 0.2, 0.15, 0.1, 0.06], ph = new Float64Array(8); let prev = null, vp = 0;
  const truth = notes.map((n) => ({ ...n, time: n.start * spq + 0.3, d: n.dur * spq * 0.96 })); let e = 0;
  for (const n of truth) { const tgt = n.midi * 100 + (n.cents ?? 0) + tune + (r() - 0.5) * 14, i0 = Math.round(n.time * SR), i1 = Math.round((n.time + n.d) * SR); for (let i = i0; i < i1; i++) { const t = (i - i0) / SR; vp += (2 * Math.PI * 5.6) / SR; let c = tgt + (prev !== null && !plucked ? (prev - tgt) * Math.exp(-t / glide) : 0) + (t > 0.18 && !plucked ? vib * Math.min(1, (t - 0.18) * 5) * Math.sin(vp) : 0); const f = 440 * 2 ** ((c - 6900) / 1200); const env = plucked ? Math.exp(-t * 4) : 1, tgtE = env * Math.min(1, (i1 - i) / (0.04 * SR)); e += (tgtE - e) * 0.004; let s = 0; for (let h = 0; h < 8; h++) { ph[h] += (2 * Math.PI * f * (h + 1)) / SR; if (f * (h + 1) < 9000) s += H[h] * Math.sin(ph[h]); } x[i] = s * 0.12 * e + (r() - 0.5) * noise; } prev = tgt; }
  return { x, truth };
}
const run = (id, o) => { const ex = maqamExercise(id, { hands: false }), { x, truth } = sing(ex.notes, o), r = contourToNotes(yin(x, SR)); return { r, truth }; };
test('quarter tones are heard as quarter tones, and only when they are there', () => {
  let bad = 0; for (const m of MAQAMAT) for (const o of [{ tune: 0 }, { tune: 18, vib: 45 }, { tune: -30, plucked: true }]) {
    const { r, truth } = run(m.id, o), f = onsetF1(truth.map((n) => ({ midi: q24(n), time: n.time })), r.notes.map((n) => ({ midi: q24(n), time: n.start })), 0.12);
    const want = !m.pianoReady; if (process.env.V) console.log(m.id.padEnd(9), JSON.stringify(o).padEnd(28), 'F1', f.f1.toFixed(3), 'P', f.p.toFixed(2), 'R', f.r.toFixed(2), 'quarter', r.quarter, 'tuning', r.tuning, r.quarter === want ? '' : '  <<<', detectMaqam(r.notes).slice(0, 2).map((d) => d.maqam.id).join(','));
    if (r.quarter !== want) bad++; if (!process.env.V) assert.ok(f.f1 > 0.8, `${m.id} ${JSON.stringify(o)} F1 ${f.f1}`);
  }
  assert.equal(bad, 0);
});
