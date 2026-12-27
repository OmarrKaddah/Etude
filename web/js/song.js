// A recording -> a score the arranger can work with.
//   with the local engine: Demucs separates, each part gets its own model, then this file
//     turns the parts into notes on one shared beat
//   in the browser alone: Basic Pitch for anything polyphonic, or the melody tracker
//     (quarter tones included) for one voice or instrument
import { makeScore } from './score.js';
import { rhythmAnalysis, detectKey, secToBeat, skyline } from './arranger/analysis.js';
import { yin, contourToNotes } from './pitch.js';
import { hasQuarterTones, detectMaqam, signature, fromQ24 } from './maqam.js';

const ROLE_PRIO = { melody: 4, piano: 3, bass: 2, harmony: 1, mix: 1 };

// Remove cross-stem bleed duplicates (same pitch within 75ms across different stems), keeping highest-priority role.
function dedupAcrossStems(all) {
  const byPrio = [...all].sort((a, b) => a.start - b.start || (ROLE_PRIO[b.role] ?? 0) - (ROLE_PRIO[a.role] ?? 0));
  const kept = [];
  for (const n of byPrio) {
    const dup = kept.slice(-18).find((m) => m._t !== n._t && m.midi === n.midi && (m.cents ?? 0) === (n.cents ?? 0) && Math.abs(m.start - n.start) < 0.075);
    if (!dup) kept.push(n);
    else if ((ROLE_PRIO[n.role] ?? 0) > (ROLE_PRIO[dup.role] ?? 0)) {
      dup.role = n.role; dup._t = n._t; dup.dur = Math.max(dup.dur, n.dur);
    }
  }
  return kept.sort((a, b) => a.start - b.start);
}

// Fill long silent gaps in the vocal/lead melody (>= 2 beats, e.g. instrumental intros, hooks, solos)
// using the skyline of upper-register instrumental parts so the Right Hand stays musical throughout.
function stitchMelodyGaps(melNotes, tracks) {
  const inst = tracks.filter((t) => t.role !== 'melody' && t.role !== 'bass').flatMap((t) => t.notes).filter((n) => n.midi >= 55);
  if (!inst.length || !melNotes.length) return melNotes;
  const lead = skyline(inst, { minDur: 0.25 });
  const sorted = [...melNotes].sort((a, b) => a.start - b.start);
  const gaps = [];
  const firstStart = sorted[0].start;
  if (firstStart >= 2.0) gaps.push([0, firstStart - 0.25]);
  for (let i = 0; i + 1 < sorted.length; i++) {
    const end = sorted[i].start + sorted[i].dur;
    if (sorted[i + 1].start - end >= 2.5) gaps.push([end + 0.25, sorted[i + 1].start - 0.25]);
  }
  const lastEnd = sorted[sorted.length - 1].start + sorted[sorted.length - 1].dur;
  const instEnd = Math.max(...lead.map((n) => n.start + n.dur));
  if (instEnd - lastEnd >= 2.5) gaps.push([lastEnd + 0.25, instEnd]);
  if (!gaps.length) return melNotes;
  const fill = lead.filter((n) => gaps.some(([a, b]) => n.start >= a && n.start + n.dur <= b + 0.25));
  return [...melNotes, ...fill].sort((a, b) => a.start - b.start);
}

// parts: [{name, role, notes:[sec]} | {name, role, contour}]
export function partsToScore(parts, { title, beats = null, downbeats = null, duration = 0, chroma = null } = {}) {
  let quarter = false, tuning = 0;
  // Count polyphonic 12-TET accompaniment notes to guard vocal pitch contours against false quarter-tone triggers on Western pop bands
  const polyAccompCount = parts.filter((p) => !p.contour && p.role !== 'bass').reduce((s, p) => s + (p.notes?.length ?? 0), 0);
  const tracks = parts.map((p) => {
    if (!p.contour) return { name: p.name, role: p.role, notes: p.notes.map((n) => ({ ...n })) };
    const cArr = p.contour.map((c) => (Array.isArray(c) ? { t: c[0], f: c[1], c: c[2], a: c[3] } : c));
    let r = contourToNotes(cArr, { quarter: p.role === 'bass' ? false : 'auto' });
    if (p.role !== 'bass' && r.quarter && polyAccompCount >= 40) {
      const qtFrac = r.notes.filter((n) => Math.abs(n.cents ?? 0) >= 25).length / Math.max(1, r.notes.length);
      if (qtFrac < 0.14) r = contourToNotes(cArr, { quarter: false });
    }
    if (p.role !== 'bass') { quarter ||= r.quarter; tuning = r.tuning; }
    return { name: p.name, role: p.role, notes: r.notes, degrees: r.degrees, fromContour: true };
  }).filter((t) => t.notes.length);
  const rawAll = tracks.flatMap((t, i) => t.notes.map((n) => ({ ...n, _t: i, role: t.role }))).sort((a, b) => a.start - b.start);
  const all = tracks.length > 1 ? dedupAcrossStems(rawAll) : rawAll;
  if (all.length < 6) throw new Error('Too few notes were found in that recording.');
  const r = rhythmAnalysis(all, { beats, downbeats });
  tracks.forEach((t, i) => {
    let tn = r.notes.filter((n) => n._t === i).map(({ _t, ...n }) => n);
    if (t.fromContour && tn.length > 1) {
      tn.sort((a, b) => a.start - b.start || b.dur - a.dur);
      const mono = [];
      for (const n of tn) {
        const prev = mono[mono.length - 1];
        if (prev && Math.abs(n.start - prev.start) < 0.01) { if (n.dur > prev.dur) mono[mono.length - 1] = n; continue; }
        if (prev && prev.start + prev.dur > n.start) prev.dur = Math.max(0.125, n.start - prev.start);
        mono.push(n);
      }
      tn = mono;
    }
    t.notes = tn;
  });
  const notes = tracks.flatMap((t) => t.notes).sort((a, b) => a.start - b.start), mel = tracks.find((t) => t.role === 'melody');
  const soloMelody = tracks.length === 1 && !!mel;
  const hands = notes.map((n) => ({ ...n, hand: soloMelody ? 'R' : n.midi >= 60 ? 'R' : 'L' }));
  const s = makeScore({
    title, source: 'audio', tempo: Math.round(r.bpm), time: r.time ?? [r.beatsPerBar, 4], pickup: r.pickup, notes: hands,
    meta: { duration, quarter, tuning, beatShift: r.shift ?? 0, beats: r.beats ?? null, soloMelody, ...(chroma ? { chroma } : {}) },
  });
  s.fifths = quarter ? 0 : detectKey(s.notes).fifths;
  s.tracks = tracks.length > 1 ? tracks : null;
  if (mel) s.melody = stitchMelodyGaps(mel.notes, tracks).map((n) => ({ ...n, hand: 'R' }));
  if (quarter || hasQuarterTones(notes) || (s.time[0] === 10 && s.time[1] === 8)) {
    const d = detectMaqam((mel ?? tracks[0]).notes)[0];
    if (d) { s.meta.maqam = { id: d.maqam.id, tonicQ: d.tonicQ, coverage: d.coverage }; s.fifths = signature(d.maqam, 60 + fromQ24(d.tonicQ).midi % 12); }
  }
  return s;
}
export async function melodyFromAudio(samples, sr, { onProgress } = {}) {
  // in slices, so the page stays alive on a long recording
  const N = Math.round(sr * 8), pad = Math.round(sr * 0.1), out = []; for (let i = 0; i < samples.length; i += N) { const seg = samples.subarray(i, Math.min(samples.length, i + N + pad)), t0 = i / sr; for (const p of yin(seg, sr)) if (p.t + t0 < (i + N) / sr || i + N >= samples.length) out.push({ ...p, t: p.t + t0 }); onProgress?.(Math.min(1, (i + N) / samples.length)); await new Promise((r) => setTimeout(r, 0)); }
  return out.sort((a, b) => a.t - b.t).filter((p, i, a) => i === 0 || p.t > a[i - 1].t + 0.004);
}
export { secToBeat };
