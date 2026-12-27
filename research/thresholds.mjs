// Which certainty threshold is best? Runs the network once per take, then replays the decision
// rule for every pair. Tune on one piano, check on the other:
//   FLUID_DIR=… node research/thresholds.mjs            (Salamander: leave FLUID_DIR out)
import { pieces, CONDITIONS } from './bench.mjs'; import { renderNotes, degrade, perform, SR } from './render.mjs'; import { onsetF1 } from './metrics.mjs'; import { Ear, loadEar } from '../web/js/ear.js';
const model = await loadEar(), tot = {}, folder = process.env.FLUID_DIR ?? null;
for (const [r, d] of Object.values(CONDITIONS)) for (const [s, bpm] of Object.values(pieces(true))) {
  const truth = perform(s, { tempo: bpm }), x = degrade(renderNotes(truth, { ...r, folder }), d), a4 = r.cents ? 440 * 2 ** (r.cents / 1200) : 440, ear = new Ear(model, { sampleRate: SR, a4 }), rec = [], step = ear.net.step.bind(ear.net);
  ear.net.step = (f) => { const o = step(f); rec.push({ on: Float32Array.from(o.on), snd: Float32Array.from(o.snd) }); return o; }; for (let i = 0; i < x.length; i += 4096) ear.push(x.subarray(i, i + 4096));
  for (const lo of [0.15, 0.22, 0.3, 0.4]) for (const hi of [0.45, 0.55, 0.65, 0.72, 0.8, 0.87]) {
    const e = new Ear(model, { sampleRate: SR, a4, lo, hi }); let i = 0; e.net.step = () => rec[i++]; e.fe.frame = () => null; const on = []; for (const f of e.push(new Float32Array(rec.length * 0 + x.length))) for (const n of f.onsets) if (n.sure) on.push(n);
    const m = onsetF1(truth, on, 0.1), t = (tot[`lo ${lo} hi ${hi}`] ??= { tp: 0, fp: 0, fn: 0 }); t.tp += m.tp; t.fp += m.fp; t.fn += m.fn;
  }
}
for (const [k, t] of Object.entries(tot)) { const p = t.tp / (t.tp + t.fp), r = t.tp / (t.tp + t.fn); console.log(k.padEnd(18), p.toFixed(3), r.toFixed(3), ((2 * p * r) / (p + r)).toFixed(3)); }
