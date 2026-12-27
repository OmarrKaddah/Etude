// The listening benchmark. Pianos and pieces here are never used in training.
//   node research/bench.mjs [ear|spectral|both] [--quick] [--lo 0.22 --hi 0.8]
// Pianos: Salamander Grand (three velocity layers) and, if FLUID_DIR points at a folder of
// FluidR3 grand samples, that too. Rooms, noise and mistuning: see CONDITIONS.
import fs from 'node:fs'; import path from 'node:path'; import { fileURLToPath } from 'node:url'; import { DOMParser } from '@xmldom/xmldom';
import { LIBRARY, loadLibraryPiece } from '../web/js/library.js'; import { readMusicXML } from '../web/js/musicxml.js';
import { analyzeBuffer } from '../web/js/follower.js'; import { Ear, loadEar } from '../web/js/ear.js'; import { arrange } from '../web/js/arranger/arrange.js';
import { renderNotes, degrade, perform, SR } from './render.mjs'; import { onsetF1 } from './metrics.mjs';
const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
export const CONDITIONS = {
  'close, quiet room': [{ spread: 3 }, { rt60: 0.25, wet: 0.2, snr: 45 }], 'laptop on the piano': [{ spread: 5 }, { rt60: 0.5, snr: 32, thin: true }],
  'old upright, 28 cents flat': [{ cents: -28, spread: 9 }, { rt60: 0.6, wet: 0.4, snr: 28, thin: true }], 'noisy, echoing room': [{ spread: 6 }, { rt60: 0.9, wet: 0.5, snr: 18, thin: true }],
};
export function pieces(quick) {
  const out = {}, lib = (id) => { const s = loadLibraryPiece(LIBRARY.find((e) => e.id === id)); return s; }, xml = (id, bars) => { const { score } = readMusicXML(fs.readFileSync(`${ROOT}/web/library/${id}.xml`, 'utf8'), { DOMParserImpl: DOMParser }); const e = score.barlist[bars].start; return { ...score, notes: score.notes.filter((n) => n.start < e) }; };
  out['Twinkle (level 1)'] = [lib('twinkle'), 92]; out['Ode to Joy (level 1)'] = [lib('ode'), 90]; const m = lib('minuet-g'); out['Minuet, arranged (level 2)'] = [arrange(m, { level: 2, keepMelody: true, transpose: 0 }), 104];
  out['Prelude in C (level 3)'] = [xml('prelude-c', 8), 66]; out['Gymnopédie (level 3)'] = [xml('gymnopedie', 20), 76]; if (quick) return out;
  out['Für Elise (level 4)'] = [xml('fur-elise', 40), 66]; out['Waltz in A minor (level 4)'] = [xml('waltz-am', 17), 116]; out['The Entertainer (level 5)'] = [xml('entertainer', 16), 60]; return out;
}
export const engines = {
  spectral: async (x, cal) => (await analyzeBuffer(x, SR, cal)), ear: async (x, cal, o = {}) => { const ear = new Ear(await loadEar(), { sampleRate: SR, a4: cal.a4 ?? 440, ...o }), on = []; for (let i = 0; i < x.length; i += 1024) for (const f of ear.push(x.subarray(i, i + 1024))) for (const n of f.onsets) if (n.sure) on.push(n); return on; },
};
if (process.argv[1]?.endsWith('bench.mjs')) {
  const a = process.argv.slice(2), arg = (k, d) => (a.includes(k) ? parseFloat(a[a.indexOf(k) + 1]) : d), which = ['ear', 'spectral'].includes(a[0]) ? [a[0]] : ['spectral', 'ear'], ps = pieces(a.includes('--quick')), pianos = { Salamander: null, ...(process.env.FLUID_DIR ? { FluidR3: process.env.FLUID_DIR } : {}) }, tot = {};
  for (const [pn, folder] of Object.entries(pianos)) for (const [cn, [r, d]] of Object.entries(CONDITIONS)) for (const [name, [s, bpm]] of Object.entries(ps)) {
    const truth = perform(s, { tempo: bpm }), x = degrade(renderNotes(truth, { ...r, folder }), d), cal = r.cents ? { a4: 440 * 2 ** (r.cents / 1200) } : {};
    for (const e of which) { const m = onsetF1(truth, await engines[e](x, cal, { lo: arg('--lo', 0.22), hi: arg('--hi', 0.8) }), 0.1); for (const k of [`${e}|all`, `${e}|room: ${cn}`, `${e}|piano: ${pn}`, `${e}|piece: ${name}`]) { const t = (tot[k] ??= { tp: 0, fp: 0, fn: 0, dev: [] }); t.tp += m.tp; t.fp += m.fp; t.fn += m.fn; if (m.medDev !== null) t.dev.push([m.medDev, m.madDev]); } }
  }
  const out = {}; for (const [k, t] of Object.entries(tot)) { const p = t.tp / (t.tp + t.fp), r = t.tp / (t.tp + t.fn), dv = t.dev.map((x) => x[0]).sort((a, b) => a - b), md = t.dev.map((x) => x[1]).sort((a, b) => a - b); out[k] = { p, r, f1: (2 * p * r) / (p + r), n: t.tp + t.fn }; console.log(k.padEnd(44), 'P', p.toFixed(3), 'R', r.toFixed(3), 'F1', out[k].f1.toFixed(3), ' timing', Math.round(dv[dv.length >> 1] * 1000), '±', Math.round(md[md.length >> 1] * 1000), 'ms'); }
  if (a.includes('--save')) fs.writeFileSync(`${ROOT}/research/results/listening.json`, JSON.stringify(out, null, 1));
}
