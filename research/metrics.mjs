// Onset-level precision / recall / F1: a detected note counts when pitch matches and
// its onset lies within ±tol of a true onset (each true note matched at most once).
export function onsetF1(truth, est, tol = 0.1) {
  const byP = new Map();
  for (const n of truth) { if (!byP.has(n.midi)) byP.set(n.midi, []); byP.get(n.midi).push({ t: n.time, used: false }); }
  let tp = 0; const dev = [];
  for (const e of [...est].sort((a, b) => a.time - b.time)) {
    let best = null;
    for (const c of byP.get(e.midi) ?? []) if (!c.used && Math.abs(c.t - e.time) <= tol && (!best || Math.abs(c.t - e.time) < Math.abs(best.t - e.time))) best = c;
    if (best) { best.used = true; tp++; dev.push(e.time - best.t); }
  }
  const p = est.length ? tp / est.length : 0, r = truth.length ? tp / truth.length : 0;
  dev.sort((a, b) => a - b);
  return { p, r, f1: p + r ? (2 * p * r) / (p + r) : 0, tp, fp: est.length - tp, fn: truth.length - tp, medDev: dev.length ? dev[dev.length >> 1] : null, madDev: dev.length ? dev.map((d) => Math.abs(d - dev[dev.length >> 1])).sort((a, b) => a - b)[dev.length >> 1] : null };
}
