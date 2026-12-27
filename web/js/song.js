// A recording -> a score the arranger can work with.
//   with the local engine: Demucs separates, each part gets its own model, then this file
//     turns the parts into notes on one shared beat
//   in the browser alone: Basic Pitch for anything polyphonic, or the melody tracker
//     (quarter tones included) for one voice or instrument
import { makeScore } from './score.js';
import { rhythmAnalysis, detectKey, secToBeat } from './arranger/analysis.js';
import { yin, contourToNotes } from './pitch.js';
import { hasQuarterTones, detectMaqam, signature, fromQ24 } from './maqam.js';

// parts: [{name, role, notes:[sec]} | {name, role, contour}]
export function partsToScore(parts, { title, beats = null, downbeats = null, duration = 0 } = {}) {
  let quarter = false, tuning = 0;
  const tracks = parts.map((p) => {
    if (!p.contour) return { name: p.name, role: p.role, notes: p.notes.map((n) => ({ ...n })) };
    const r = contourToNotes(p.contour.map((c) => (Array.isArray(c) ? { t: c[0], f: c[1], c: c[2], a: c[3] } : c)), { quarter: p.role === 'bass' ? false : 'auto' });
    if (p.role !== 'bass') { quarter ||= r.quarter; tuning = r.tuning; }
    return { name: p.name, role: p.role, notes: r.notes, degrees: r.degrees };
  }).filter((t) => t.notes.length);
  const all = tracks.flatMap((t, i) => t.notes.map((n) => ({ ...n, _t: i, role: t.role }))).sort((a, b) => a.start - b.start);
  if (all.length < 6) throw new Error('Too few notes were found in that recording.');
  const r = rhythmAnalysis(all, { beats, downbeats });
  tracks.forEach((t, i) => { t.notes = r.notes.filter((n) => n._t === i).map(({ _t, ...n }) => n); });
  const notes = r.notes.map(({ _t, ...n }) => n), mel = tracks.find((t) => t.role === 'melody'), hands = notes.map((n) => ({ ...n, hand: tracks.length === 1 && mel ? 'R' : n.midi >= 60 ? 'R' : 'L' }));
  const s = makeScore({ title, source: 'audio', tempo: Math.round(r.bpm), time: [r.beatsPerBar, 4], pickup: r.pickup, notes: hands, meta: { duration, quarter, tuning } });
  s.fifths = quarter ? 0 : detectKey(s.notes).fifths; s.tracks = tracks.length > 1 ? tracks : null; if (mel) s.melody = mel.notes.map((n) => ({ ...n, hand: 'R' }));
  if (quarter || hasQuarterTones(notes)) { const d = detectMaqam((mel ?? tracks[0]).notes)[0]; if (d) { s.meta.maqam = { id: d.maqam.id, tonicQ: d.tonicQ, coverage: d.coverage }; s.fifths = signature(d.maqam, 60 + fromQ24(d.tonicQ).midi % 12); } }
  return s;
}
export async function melodyFromAudio(samples, sr, { onProgress } = {}) {
  // in slices, so the page stays alive on a long recording
  const N = Math.round(sr * 8), pad = Math.round(sr * 0.1), out = []; for (let i = 0; i < samples.length; i += N) { const seg = samples.subarray(i, Math.min(samples.length, i + N + pad)), t0 = i / sr; for (const p of yin(seg, sr)) if (p.t + t0 < (i + N) / sr || i + N >= samples.length) out.push({ ...p, t: p.t + t0 }); onProgress?.(Math.min(1, (i + N) / samples.length)); await new Promise((r) => setTimeout(r, 0)); }
  return out.sort((a, b) => a.t - b.t).filter((p, i, a) => i === 0 || p.t > a[i - 1].t + 0.004);
}
export { secToBeat };
