// Turns a follower result into a report: overall accuracy, per-hand timing, a
// per-measure grade and the few concrete issues most worth fixing next.

import { noteName } from './music.js';

export function summarize(score, res, { mode = 'wait' } = {}) {
  const total = res.notes.length;
  const hits = res.notes.filter((r) => r.status === 'hit');
  const missed = res.notes.filter((r) => r.status === 'missed');
  const fifths = score.fifths;
  const hand = {};
  for (const h of ['R', 'L']) {
    const hs = res.notes.filter((r) => r.hand === h);
    const devs = hs.filter((r) => r.status === 'hit' && r.dev !== null).map((r) => r.dev);
    hand[h] = {
      total: hs.length,
      hits: hs.filter((r) => r.status === 'hit').length,
      meanDevMs: devs.length ? (1000 * devs.reduce((s, x) => s + x, 0)) / devs.length : null,
      meanAbsDevMs: devs.length ? (1000 * devs.reduce((s, x) => s + Math.abs(x), 0)) / devs.length : null,
    };
  }
  // per-measure grade in [0,1]: note accuracy, minus wrong notes, minus timing spread
  const measures = new Map();
  const get = (m) => { if (!measures.has(m)) measures.set(m, { measure: m, total: 0, hits: 0, wrong: 0, devs: [] }); return measures.get(m); };
  for (const r of res.notes) { const g = get(r.measure); g.total++; if (r.status === 'hit') { g.hits++; if (r.dev !== null) g.devs.push(Math.abs(r.dev)); } }
  for (const w of res.wrong) if (w.measure !== undefined && w.measure !== null) get(w.measure).wrong++;
  for (const g of measures.values()) {
    const acc = g.total ? g.hits / g.total : 1;
    const timing = g.devs.length ? Math.min(1, (g.devs.reduce((s, x) => s + x, 0) / g.devs.length) / 0.25) : 0;
    g.grade = Math.max(0, acc - 0.15 * g.wrong - (mode === 'wait' ? 0 : 0.35 * timing));
  }
  // issues
  const issues = [];
  const wrongByKey = new Map();
  for (const w of res.wrong) {
    const exp = w.expected?.length ? w.expected.map((p) => noteName(p, fifths)).join('+') : '—';
    const k = `${w.measure}|${w.played}|${exp}`;
    wrongByKey.set(k, { ...(wrongByKey.get(k) ?? { n: 0 }), n: (wrongByKey.get(k)?.n ?? 0) + 1, w, exp });
  }
  for (const { n, w, exp } of [...wrongByKey.values()].sort((a, b) => b.n - a.n).slice(0, 3)) {
    const semis = w.expected?.length ? Math.min(...w.expected.map((p) => Math.abs(p - w.played))) : null;
    let why = '';
    if (semis === 1) why = ' — one key off; check the key signature and accidentals';
    else if (semis === 12) why = ' — right note, wrong octave';
    issues.push({ kind: 'wrong', measure: w.measure, text: `Bar ${label(score, w.measure)}: played ${noteName(w.played, fifths)} instead of ${exp}${n > 1 ? ` (×${n})` : ''}${why}`, weight: 2 + n });
  }
  const missByMeasure = new Map();
  for (const r of missed) { const k = `${r.measure}|${r.hand}`; missByMeasure.set(k, [...(missByMeasure.get(k) ?? []), r]); }
  for (const [k, rs] of [...missByMeasure].sort((a, b) => b[1].length - a[1].length).slice(0, 3)) {
    const [m, h] = k.split('|');
    issues.push({ kind: 'missed', measure: +m, text: `Bar ${label(score, +m)}, ${h === 'R' ? 'right' : 'left'} hand: missed ${rs.map((r) => noteName(r.midi, fifths)).join(', ')}`, weight: 1 + rs.length });
  }
  if (mode !== 'wait') {
    for (const h of ['R', 'L']) {
      const d = hand[h].meanDevMs;
      if (d !== null && Math.abs(d) > 60) issues.push({ kind: 'timing', text: `${h === 'R' ? 'Right' : 'Left'} hand is ${d < 0 ? 'rushing' : 'dragging'}: ${Math.round(Math.abs(d))} ms ${d < 0 ? 'early' : 'late'} on average`, weight: Math.abs(d) / 40 });
    }
    // uneven measures
    for (const g of measures.values()) {
      if (g.devs.length >= 3 && !issues.some((x) => x.measure === g.measure)) {
        const mad = g.devs.reduce((s, x) => s + x, 0) / g.devs.length;
        if (mad > 0.12) issues.push({ kind: 'timing', measure: g.measure, text: `Bar ${label(score, g.measure)}: uneven rhythm (notes off by ${Math.round(mad * 1000)} ms on average) — try it slower with the metronome`, weight: mad * 10 });
      }
    }
  }
  issues.sort((a, b) => b.weight - a.weight);
  const accuracy = total ? hits.length / (total + (mode === 'wait' ? res.wrong.length : 0)) : 0; // waiting always ends on the right note, so wrong tries count
  const elapsed = res.endedAt && res.startedAt ? res.endedAt - res.startedAt : null;
  return {
    accuracy, total, hits: hits.length, missed: missed.length, wrong: res.wrong.length, hand,
    measures: [...measures.values()].sort((a, b) => a.measure - b.measure), issues: issues.slice(0, 5), elapsed, mode,
    headline: headline(accuracy, res.wrong.length, issues),
  };
}

const label = (score, m) => (score.pickup > 0 ? m : m + 1);
export { label as measureLabel };

function headline(acc, wrong, issues) {
  if (acc > 0.97 && wrong === 0 && !issues.length) return 'Clean run. Time to speed it up or hide more hints.';
  if (acc > 0.9) return 'Nearly there: a few spots to polish.';
  if (acc > 0.7) return 'Good progress. Loop the weakest bars below.';
  return 'Slow it down and practice hands separately on the marked bars.';
}
