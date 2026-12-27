// Second half of the ensemble benchmark: what the engine heard, turned into one score by the
// app's own code, against what was really played. node research/ensembles.mjs <dir of json>
import fs from 'node:fs'; import path from 'node:path'; import { partsToScore } from '../web/js/song.js'; import { contourToNotes } from '../web/js/pitch.js';
const dir = process.argv[2], out = {}; let S = [0, 0, 0], M = [0, 0];
const match = (T, E, tol = 0.1) => { const used = new Set(); let tp = 0; for (const e of E) { let b = -1, bd = tol; T.forEach((t, i) => { const d = Math.abs(t[1] - e.start); if (!used.has(i) && t[0] === e.midi && d <= bd) { b = i; bd = d; } }); if (b >= 0) { used.add(b); tp++; } } return tp; };
console.log('ensemble'.padEnd(18), 'notes P / R / F1     tune found   tempo (true)');
for (const f of fs.readdirSync(dir).filter((x) => x.endsWith('.json')).sort()) {
  const j = JSON.parse(fs.readFileSync(path.join(dir, f))), T = Object.values(j.truth).flat(), r = j.result;
  let E = r.tracks.flatMap((t) => (t.notes ?? contourToNotes(t.contour.map((c) => ({ t: c[0], f: c[1], c: c[2], a: c[3] })), { quarter: false }).notes).map((n) => ({ midi: n.midi, start: n.start })));
  E.sort((a, b) => a.start - b.start); E = E.filter((n, i) => !E.slice(Math.max(0, i - 12), i).some((m) => m.midi === n.midi && Math.abs(m.start - n.start) < 0.09)); // two parts reporting one note
  const tp = match(T, E), p = tp / E.length, rc = tp / T.length, tune = match(j.truth.mel, E, 0.15) / j.truth.mel.length, s = partsToScore(r.tracks, { title: j.name, beats: r.beats, downbeats: r.downbeats, duration: j.seconds });
  out[j.name] = { p, r: rc, f1: (2 * p * rc) / (p + rc), tune, bpm: s.tempo, true_bpm: j.bpm }; S = [S[0] + p, S[1] + rc, S[2] + out[j.name].f1]; M = [M[0] + tune, M[1] + 1];
  console.log(j.name.padEnd(18), p.toFixed(2), '/', rc.toFixed(2), '/', out[j.name].f1.toFixed(3), '   ', tune.toFixed(2), '        ', s.tempo, `(${j.bpm})`);
}
console.log('mean'.padEnd(18), S.map((v) => (v / M[1]).toFixed(3)).join(' / '), '  ', (M[0] / M[1]).toFixed(3)); fs.writeFileSync(path.join(path.dirname(new URL(import.meta.url).pathname), 'results', 'ensembles.json'), JSON.stringify(out, null, 1));
