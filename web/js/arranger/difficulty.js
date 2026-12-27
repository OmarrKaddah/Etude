// Difficulty model: interpretable features of a two-hand score, combined into a
// 1–5 level estimate. The weights are hand-set and calibrated on the built-in
// library rather than fitted to a labelled corpus such as CIPI.

import { events, qnToSec, scoreEnd, beatLen } from '../score.js';
import { keyAlters } from '../music.js';
import { assignFingering } from './fingering.js';

export function difficultyFeatures(score, { fingering = true } = {}) {
  const f = {};
  const dur = Math.max(1, qnToSec(score, scoreEnd(score)));
  const alt = keyAlters(score.fifths);
  const scalePcs = new Set(Object.entries({ C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 }).map(([s, pc]) => (pc + alt[s] + 12) % 12));
  for (const h of ['R', 'L']) {
    const ev = events(score, { hands: h });
    const tops = ev.map((e) => (h === 'R' ? e.pitches[e.pitches.length - 1] : e.pitches[0]));
    const leaps = tops.slice(1).map((p, i) => Math.abs(p - tops[i]));
    f[h] = {
      events: ev.length,
      nps: ev.length / dur,
      maxPoly: Math.max(0, ...ev.map((e) => e.pitches.length)),
      maxSpan: Math.max(0, ...ev.map((e) => e.pitches[e.pitches.length - 1] - e.pitches[0])),
      meanLeap: leaps.length ? leaps.reduce((s, x) => s + x, 0) / leaps.length : 0,
      maxLeap: Math.max(0, ...leaps),
      range: tops.length ? Math.max(...tops) - Math.min(...tops) : 0,
    };
  }
  const ns = score.notes;
  f.shortest = Math.min(4, ...ns.map((n) => n.dur));
  f.shortFrac = ns.filter((n) => n.dur < 0.5 - 1e-6).length / Math.max(1, ns.length);
  f.chromatic = ns.filter((n) => !scalePcs.has(((n.midi % 12) + 12) % 12)).length / Math.max(1, ns.length);
  f.accidentals = Math.abs(score.fifths);
  const b = beatLen(score);
  f.offbeat = ns.filter((n) => Math.abs(n.start / b - Math.round(n.start / b)) > 1e-3 && n.dur >= b - 1e-3).length / Math.max(1, ns.length);
  const rOn = new Set(events(score, { hands: 'R' }).map((e) => e.t.toFixed(3)));
  const lOn = new Set(events(score, { hands: 'L' }).map((e) => e.t.toFixed(3)));
  const union = new Set([...rOn, ...lOn]);
  const shared = [...rOn].filter((x) => lOn.has(x)).length;
  f.independence = lOn.size && rOn.size ? 1 - shared / union.size : 0;
  f.tempo = score.tempo;
  if (fingering) {
    const copy = { ...score, notes: score.notes.map((n) => ({ ...n })) };
    const fc = assignFingering(copy);
    f.fingerCost = Math.max(fc.R ?? 0, fc.L ?? 0);
  }
  return f;
}

export function estimateLevel(f) {
  const nps = Math.max(f.R.nps, f.L.nps * 0.8);
  const d =
    0.55 * nps +
    0.45 * Math.max(0, f.R.maxPoly - 1) + 0.45 * Math.max(0, f.L.maxPoly - 1) +
    0.06 * Math.max(f.R.maxSpan, f.L.maxSpan) +
    0.08 * Math.max(f.R.meanLeap, f.L.meanLeap) +
    1.4 * f.shortFrac +
    0.2 * f.accidentals + 2.5 * f.chromatic +
    1.1 * f.independence * Math.min(1, Math.min(f.R.nps, f.L.nps) / 1.5) +
    1.2 * f.offbeat +
    0.05 * (f.fingerCost ?? 0);
  // piecewise-linear map from raw difficulty to levels 1..5
  const cuts = [0, 2.4, 3.3, 4.4, 5.6, 7.0];
  let level = 5;
  for (let i = 1; i < cuts.length; i++) if (d < cuts[i]) { level = i - 1 + (d - cuts[i - 1]) / (cuts[i] - cuts[i - 1]); break; }
  return { raw: d, level: Math.max(1, Math.min(5, 1 + level)) };
}

export function rateScore(score) {
  const f = difficultyFeatures(score);
  return { features: f, ...estimateLevel(f) };
}
