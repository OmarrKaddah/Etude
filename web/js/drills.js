// Exercises made for you: from the key you are in, or from the very bar that keeps going wrong.
import { makeScore, measureStart, barLen, barTime, keyAt, EPS } from './score.js';
import { assignFingering } from './arranger/fingering.js';
import { keyName, MAJOR_TONIC } from './music.js';
const MAJ = [0, 2, 4, 5, 7, 9, 11], MIN = [0, 2, 3, 5, 7, 8, 11];
const mk = (title, sub, notes, o = {}) => { const s = makeScore({ id: 'drill-' + title.toLowerCase().replace(/\W+/g, '-'), title, composer: sub, source: 'drill', tempo: 72, time: [4, 4], notes, meta: { exercise: true }, ...o }); if (s.notes.some((n) => !n.finger)) { const f = { ...s, notes: s.notes.map((n) => ({ ...n })) }; assignFingering(f); s.notes.forEach((n, i) => { n.finger ??= f.notes[i].finger; }); } return s; };
const line = (ps, d, hand, start = 0, fingers = []) => ps.map((midi, i) => ({ midi, start: start + i * d, dur: d, hand, ...(fingers[i] ? { finger: fingers[i] } : {}) }));

export function fiveFinger(fifths = 0, mode = 'major', hands = 'both') {
  const t = 60 + ((MAJOR_TONIC[fifths] + (mode === 'minor' ? 9 : 0)) % 12), T = t > 67 ? t - 12 : t, sc = mode === 'minor' ? MIN : MAJ, deg = [0, 1, 2, 3, 4, 3, 2, 1, 0, 2, 1, 3, 2, 4, 3, 1], n = [], F = [1, 2, 3, 4, 5];
  const end = 8; if (hands !== 'L') n.push(...line(deg.map((d) => T + sc[d]), 0.5, 'R', 0, deg.map((d) => F[d])), { midi: T, start: end, dur: 4, hand: 'R', finger: 1 }); if (hands !== 'R') n.push(...line(deg.map((d) => T - 12 + sc[d]), 0.5, 'L', 0, deg.map((d) => 6 - F[d])), { midi: T - 12, start: end, dur: 4, hand: 'L', finger: 5 });
  return mk('Five fingers', keyName(fifths, mode), n, { fifths, mode });
}
export function scale(fifths = 0, mode = 'major', hands = 'both') {
  const t = 60 + ((MAJOR_TONIC[fifths] + (mode === 'minor' ? 9 : 0)) % 12), T = t > 67 ? t - 12 : t, sc = mode === 'minor' ? MIN : MAJ, up = [...sc, 12], ps = [...up, ...[...up].reverse().slice(1)], n = [], std = [0, 1, 2, -1, 3, 4].includes(fifths) && mode === 'major' && fifths !== -1;
  const R = [1, 2, 3, 1, 2, 3, 4, 5], L = [5, 4, 3, 2, 1, 3, 2, 1], both = (a) => [...a, ...[...a].reverse().slice(1)];
  if (hands !== 'L') n.push(...line(ps.map((p) => T + p), 0.5, 'R', 0, std ? both(R) : [])); if (hands !== 'R') n.push(...line(ps.map((p) => T - 12 + p), 0.5, 'L', 0, std ? both(L) : [])); for (const x of n) if (Math.abs(x.start - 7) < EPS) x.dur = 1;
  return mk('Scale', keyName(fifths, mode), n, { fifths, mode });
}
// Three ways into one difficult bar: notes long-short, then short-long, then the bar itself.
export function rhythmDrill(score, bar, hand = 'both') {
  const a = measureStart(score, bar), L = barLen(score, bar), src = score.notes.filter((n) => n.start >= a - EPS && n.start < a + L - EPS && (hand === 'both' || n.hand === hand)); const out = [];
  [0.34, -0.34, 0].forEach((sw, k) => { // swing pairs inside each beat
    for (const n of src) { const p = n.start - a, beat = Math.floor(p + EPS), f = p - beat, warp = (x) => (x <= 0.5 ? x * (1 + sw) : 0.5 * (1 + sw) + (x - 0.5) * (1 - sw)), s = Math.abs(sw) > 0 ? Math.round((beat + warp(f)) * 8) / 8 : p, e = Math.abs(sw) > 0 ? Math.round((Math.floor(p + n.dur + EPS) + warp((p + n.dur) % 1)) * 8) / 8 : p + n.dur; out.push({ ...n, start: k * L + s, dur: Math.max(0.125, Math.min(e, L) - s) }); }
  });
  return mk(`Bar ${score.pickup > 0 ? bar : bar + 1}, three ways`, score.title, out, { fifths: keyAt(score, a), mode: score.mode, time: barTime(score, bar), tempo: Math.round(score.tempo * 0.6) });
}
