// Level-conditioned piano arrangement.
//
// Formulation. Given source notes S (melody M ⊂ S, harmony H inferred from S) and a
// target level ℓ, find a two-hand score A that maximizes fidelity F(A; M, H) subject
// to difficulty D(A) ≤ ℓ. We search a small structured space instead of a free one:
//
//   A = RH(M; grid_ℓ, transposition τ, octave o)  ∪  LH(H; pattern_ℓ, harmonic rhythm_ℓ)
//
// Each level fixes a rhythmic grid for the melody, a harmonic rhythm and an
// accompaniment pattern (single roots → roots/fifths → block triads → broken chords →
// octave bass + arpeggios with harmonized melody). τ is chosen to keep the key within
// the level's accidental budget. After building A we measure D(A) with the difficulty
// model and, if it overshoots, step down the most expensive dimension (melody grid,
// then accompaniment pattern) and rebuild — a greedy descent on the constraint.
//
// F has two terms: melody recall (share of source melody onsets kept with the right
// pitch class) and harmony coverage (share of beats whose sounding notes contain the
// chord root and third).

import { makeScore, beatLen, scoreEnd, measureIndex, measureStart, barLen, barTime, beatOf, bars, EPS } from '../score.js';
import { detectKey, recognizeChords, skyline, scoreMelodyTracks, QUALITIES, chordName } from './analysis.js';
import { assignFingering } from './fingering.js';
import { rateScore } from './difficulty.js';
import { reduceParts } from './reduce.js';
import { hasQuarterTones, detectMaqam, IQAAT } from '../maqam.js';

export const LEVELS = {
  1: { name: 'First steps', grid: 1, harm: 'bar', lh: 'root', maxAcc: 1, rhRange: [60, 79], desc: 'Melody in quarter notes, one bass note per bar, easy key' },
  2: { name: 'Beginner', grid: 0.5, harm: 'half', lh: 'root5', maxAcc: 2, rhRange: [60, 81], desc: 'Eighth-note melody, roots and fifths' },
  3: { name: 'Early intermediate', grid: 0.25, harm: 'half', lh: 'block', maxAcc: 3, rhRange: [60, 86], desc: 'Full melody rhythm, block chords' },
  4: { name: 'Intermediate', grid: 0.25, harm: 'beat', lh: 'broken', maxAcc: 4, rhRange: [55, 88], desc: 'Broken-chord accompaniment' },
  5: { name: 'Advanced', grid: 0.125, harm: 'beat', lh: 'full', maxAcc: 7, rhRange: [55, 91], desc: 'Octave bass, arpeggios, harmonized melody' },
};

const mod12 = (x) => ((x % 12) + 12) % 12;

// ------------------------------------------------------------- harmony
// Segments at the level's harmonic rhythm: whole bars, half bars (even meters) or beats.
function harmonySegments(src, mode) {
  const segs = [];
  const bs = bars(src);
  for (let m = 0; m < bs.length; m++) {
    const { start: ms, len: L, time } = bs[m];
    const me = ms + L, b = beatOf(time);
    let cuts = [ms, me];
    // very long (free-rhythm) bars are cut every 4 quarter notes so harmony can still move
    if (L > 8 + EPS) { cuts = []; for (let t = ms; t < me - EPS; t += 4) cuts.push(t); cuts.push(me); }
    else if (mode === 'half' && time[0] % 2 === 0 && L > 2 + EPS) cuts = [ms, ms + L / 2, me];
    if (mode === 'beat') { cuts = []; for (let t = ms; t < me - EPS; t += b) cuts.push(t); cuts.push(me); }
    for (let i = 0; i + 1 < cuts.length; i++) segs.push({ start: cuts[i], end: cuts[i + 1], strong: i === 0, bar: m });
  }
  return segs;
}

function mergeSame(chords) {
  const out = [];
  for (const c of chords) {
    const l = out[out.length - 1];
    if (l && l.root === c.root && l.quality === c.quality && Math.abs(l.end - c.start) < EPS) l.end = c.end;
    else out.push({ ...c });
  }
  return out;
}

// ------------------------------------------------------------- transposition
function chooseTransposition(key, maxAcc, preferNone) {
  let best = { cost: Infinity, t: 0 };
  for (let t = -6; t <= 5; t++) {
    const tonic = mod12(key.tonic + t);
    const majPc = key.mode === 'minor' ? (tonic + 3) % 12 : tonic;
    const fifths = { 0: 0, 7: 1, 2: 2, 9: 3, 4: 4, 11: 5, 6: -6, 1: -5, 8: -4, 3: -3, 10: -2, 5: -1 }[majPc];
    let cost = Math.abs(fifths) > maxAcc ? 100 + Math.abs(fifths) : 0;
    cost += Math.abs(t) * (preferNone ? 1 : 0.15) + Math.abs(fifths) * 0.3;
    if (cost < best.cost) best = { cost, t, fifths, tonic };
  }
  return best;
}

// ------------------------------------------------------------- melody
function simplifyMelody(mel, grid, src) {
  if (grid <= 0.125) return mel.map((n) => ({ ...n }));
  const sorted = [...mel].sort((a, b) => a.start - b.start);
  // Tempo-aware Level-2 simplification: at ballad/vocal tempos (65-115 bpm), 16th notes last
  // 130-230 ms and carry the vocal phrasing; at fast allegros (130+ bpm), thin notes faster than ~190 ms.
  if (grid === 0.5) {
    const minGap = Math.min(grid, Math.max(0.25, Math.round(((0.18 * (src.tempo || 90)) / 60) * 4) / 4));
    const out = [];
    for (let i = 0; i < sorted.length; i++) {
      const n = sorted[i];
      const prev = out[out.length - 1];
      const start = Math.max(0, Math.round(n.start / minGap) * minGap);
      if (prev && start - prev.start < minGap - EPS) {
        if (n.dur > prev.dur + 0.1) out[out.length - 1] = { midi: n.midi, ...(n.cents ? { cents: n.cents } : {}), start: prev.start, dur: Math.max(minGap, n.dur), hand: 'R' };
        continue;
      }
      if (prev && prev.start + prev.dur > start) prev.dur = Math.max(0.25, start - prev.start);
      const dur = Math.max(0.25, Math.round(n.dur * 4) / 4);
      out.push({ midi: n.midi, ...(n.cents ? { cents: n.cents } : {}), start, dur, hand: 'R' });
    }
    for (const n of out) n.dur = Math.min(n.dur, Math.max(1, barLen(src, measureIndex(src, n.start))));
    return out;
  }
  const cells = new Map();
  for (const n of sorted) {
    const c = Math.max(0, Math.round(n.start / grid));
    const cur = cells.get(c);
    const score = -Math.abs(n.start - c * grid) * 4 + n.dur;
    if (!cur || score > cur.score) cells.set(c, { n, score });
  }
  const keys = [...cells.keys()].sort((a, b) => a - b);
  const out = keys.map((c, i) => {
    const n = cells.get(c).n;
    const start = c * grid;
    const origEnd = Math.ceil((n.start + n.dur) / grid - EPS) * grid;
    const next = i + 1 < keys.length ? keys[i + 1] * grid : Infinity;
    return { midi: n.midi, ...(n.cents ? { cents: n.cents } : {}), start, dur: Math.max(grid, Math.min(origEnd, next) - start), hand: 'R' };
  });
  // break notes at barlines only by tie (writer handles), but cap at one bar
  for (const n of out) n.dur = Math.min(n.dur, Math.max(1, barLen(src, measureIndex(src, n.start))));
  return out;
}

function placeOctave(notes, [lo, hi]) {
  if (!notes.length) return notes;
  const ps = notes.map((n) => n.midi).sort((a, b) => a - b);
  const med = ps[ps.length >> 1];
  const center = (lo + hi) / 2 - 2;
  const shift = Math.round((center - med) / 12) * 12;
  return notes.map((n) => {
    let m = n.midi + shift;
    while (m < lo) m += 12;
    while (m > hi) m -= 12;
    return { ...n, midi: m };
  });
}

// ------------------------------------------------------------- accompaniment
function chordTones(ch) { return QUALITIES[ch.quality].map((x) => mod12(x + ch.root)); }

function nearestPitch(pc, target) {
  let best = null;
  for (let m = 24; m <= 96; m++) if (mod12(m) === pc && (best === null || Math.abs(m - target) < Math.abs(best - target))) best = m;
  return best;
}

// close-position triad (3 tones, 7th dropped below level 5) nearest to `center`
function voicing(ch, center, prev, withSeventh = false) {
  const pcs = chordTones(ch).slice(0, withSeventh ? 4 : 3);
  const cands = [];
  for (let inv = 0; inv < pcs.length; inv++) {
    const order = [...pcs.slice(inv), ...pcs.slice(0, inv)];
    for (let base = center - 9; base <= center + 3; base++) {
      if (mod12(base) !== order[0]) continue;
      const v = [base];
      for (let i = 1; i < order.length; i++) { let m = v[i - 1] + 1; while (mod12(m) !== order[i]) m++; v.push(m); }
      cands.push(v);
    }
  }
  const cost = (v) => (prev ? v.reduce((s, m, i) => s + Math.abs(m - (prev[i] ?? prev[prev.length - 1])), 0) : 0) + Math.abs((v[0] + v[v.length - 1]) / 2 - center) * 0.6;
  return cands.sort((a, b) => cost(a) - cost(b))[0];
}

function accompaniment(src, chords, pattern) {
  const out = [];
  let prevBass = 48, prevV = null;
  const add = (midi, start, dur) => out.push({ midi, start, dur, hand: 'L' });
  for (const ch of chords) {
    const tones = chordTones(ch);
    const center = pattern === 'root' ? 50 : 47;
    let bass = nearestPitch(ch.root, (prevBass + center) / 2);
    if (pattern === 'root') { while (bass < 48) bass += 12; while (bass > 55) bass -= 12; }
    else { while (bass < 40) bass += 12; while (bass > 52) bass -= 12; }
    prevBass = bass;
    const len = ch.end - ch.start;
    // split long chords at barlines so every bar has a bass articulation
    const pieces = [];
    for (let t = ch.start; t < ch.end - EPS;) {
      const m = measureIndex(src, t);
      const barEnd = measureStart(src, m + 1);
      const e = Math.min(ch.end, barEnd, t + 4); // re-strike at least every 4 quarter notes in long bars
      pieces.push([t, e - t]); t = e;
    }
    for (const [t, d] of pieces) {
      const time = barTime(src, measureIndex(src, t)), b = beatOf(time);
      if (pattern === 'root') add(bass, t, d);
      else if (pattern === 'root5') {
        const fifth = nearestPitch(tones[2] ?? mod12(ch.root + 7), bass + 7);
        if (d >= 2 * b - EPS && time[0] % 2 === 0) { add(bass, t, d / 2); add(fifth, t + d / 2, d / 2); }
        else add(bass, t, d);
      } else if (pattern === 'block') {
        const v = voicing(ch, 52, prevV); prevV = v;
        v.forEach((m) => add(m, t, d));
      } else if (pattern === 'broken') {
        const v = voicing(ch, 53, prevV); prevV = v;
        const [lo, mid, hi] = [bass, v[1], v[2]];
        if (time[0] === 3 && time[1] === 4) {
          // oom-pah-pah
          add(lo, t, Math.min(b, d));
          for (let x = t + b; x < t + d - EPS; x += b) { add(v[1], x, Math.min(b, t + d - x)); add(v[2], x, Math.min(b, t + d - x)); }
        } else {
          // Alberti bass in eighths: low, high, mid, high
          const pat = [lo, hi, mid, hi];
          let i = 0;
          for (let x = t; x < t + d - EPS; x += 0.5, i++) add(pat[i % 4], x, Math.min(0.5, t + d - x));
        }
      } else if (pattern === 'full') {
        const tenth = nearestPitch(tones[1], bass + 15);
        const fifth = nearestPitch(tones[2] ?? mod12(ch.root + 7), bass + 7);
        add(bass - 12 >= 28 ? bass - 12 : bass, t, Math.min(d, 2 * b));
        if (bass - 12 >= 28) add(bass, t, Math.min(d, 2 * b));
        const pat = [fifth, tenth, fifth + 12 <= tenth + 4 ? fifth : tenth];
        let i = 0;
        for (let x = t + 0.5; x < t + d - EPS; x += 0.5, i++) add(pat[i % 3], x, Math.min(0.5, t + d - x));
      }
    }
    void len;
  }
  return out;
}

// Level 5: add a chord tone a third or sixth below long, strong melody notes.
function harmonizeMelody(rh, chords, src) {
  const extra = [];
  for (const n of rh) {
    const ch = chords.find((c) => n.start >= c.start - EPS && n.start < c.end - EPS);
    if (!ch || n.dur < 1 - EPS) continue;
    const mi = measureIndex(src, n.start), L = barLen(src, mi);
    const inBar = n.start - measureStart(src, mi);
    if (!(Math.abs(inBar) < EPS || Math.abs(inBar - L / 2) < EPS)) continue;
    const tones = chordTones(ch);
    for (const d of [3, 4, 8, 9, 5]) {
      const m = n.midi - d;
      if (tones.includes(mod12(m)) && m >= 55) { extra.push({ midi: m, start: n.start, dur: n.dur, hand: 'R' }); break; }
    }
  }
  return extra;
}

// keep LH below RH: if overlap, drop LH notes an octave or remove them
function separateHands(rh, lh) {
  return lh.map((n) => {
    const over = rh.filter((r) => r.start < n.start + n.dur - EPS && r.start + r.dur > n.start + EPS);
    const lowR = over.length ? Math.min(...over.map((r) => r.midi)) : 999;
    let m = n.midi;
    while (m > lowR - 2 && m - 12 >= 33) m -= 12;
    return m > lowR - 2 ? null : { ...n, midi: m };
  }).filter(Boolean);
}

// ------------------------------------------------------------- fidelity
export function fidelity(arr, melody, chords, transposition) {
  const rh = arr.notes.filter((n) => n.hand === 'R');
  let kept = 0;
  for (const n of melody) {
    if (rh.some((r) => Math.abs(r.start - n.start) < 0.13 && mod12(r.midi) === mod12(n.midi + transposition))) kept++;
  }
  let covered = 0, total = 0;
  for (const c of chords) {
    for (let t = c.start; t < c.end - EPS; t += 1) {
      total++;
      const sounding = new Set(arr.notes.filter((n) => n.start <= t + EPS && n.start + n.dur > t + EPS).map((n) => mod12(n.midi)));
      const tones = chordTones(c).map((x) => mod12(x + transposition));
      const hit = tones.slice(0, 3).filter((pc) => sounding.has(pc)).length;
      if (hit >= 2) covered++; else if (hit === 1) covered += 0.4;
    }
  }
  return { melodyRecall: melody.length ? kept / melody.length : 1, harmonyCoverage: total ? covered / total : 1 };
}

// ------------------------------------------------------------- modal / maqam support
// Music built on a melodic mode rather than chord progressions (Arabic maqam, much
// folk and early music) is badly served by invented Western chords. Two signals:
//   harmonic fit = share of melody duration covered by the best major/minor triad of
//                  each bar (high for hymn-like tunes, low for modal melodies), and
//   monophony    = the source is a single line (nothing tells us the harmony).
// A monophonic source with low fit gets a drone instead: the mode's tonic (qarar)
// and its fifth, in patterns that grow with level.
export function harmonicFit(src, melody) {
  let covered = 0, total = 0;
  for (const bar of bars(src)) {
    const segs = bar.len > 8 ? Math.ceil(bar.len / 4) : 1;
    for (let k = 0; k < segs; k++) {
      const a = bar.start + (bar.len / segs) * k, b = a + bar.len / segs;
      const pcd = new Array(12).fill(0); let tot = 0;
      for (const n of melody) { const ov = Math.min(n.start + n.dur, b) - Math.max(n.start, a); if (ov > 0) { pcd[mod12(n.midi)] += ov; tot += ov; } }
      if (!tot) continue;
      let best = 0;
      for (let r = 0; r < 12; r++) for (const q of [[0, 4, 7], [0, 3, 7]]) best = Math.max(best, q.reduce((x, i) => x + pcd[(r + i) % 12], 0));
      covered += best; total += tot;
    }
  }
  return total ? covered / total : 1;
}
// Modal evidence: the same scale step used both natural and altered (B and B♭, E and
// E♭…), as when a maqam melody moves between ajnas, and free-rhythm passages written
// as one long bar. Western tunes rarely show more than two such pairs.
const PAIR_NAMES = [['C', 'C♯'], ['D', 'E♭'], ['E', 'E♭'], ['F', 'F♯'], ['G', 'G♯'], ['A', 'A♭'], ['B', 'B♭'], ['A', 'B♭']];
const PAIRS = [[0, 1], [2, 3], [4, 3], [5, 6], [7, 8], [9, 8], [11, 10], [9, 10]];
export function modalEvidence(src, melody) {
  const h = new Array(12).fill(0); let tot = 0;
  for (const n of melody) { h[mod12(n.midi)] += n.dur; tot += n.dur; }
  const f = h.map((x) => x / (tot || 1));
  const found = PAIRS.map((p, i) => [p, i]).filter(([[a, b]]) => f[a] > 0.025 && f[b] > 0.025).map(([, i]) => PAIR_NAMES[i].join(' and '));
  const freeBars = bars(src).filter((b) => b.len > 8 + EPS).length;
  return { pairs: found.length, pairNames: found, freeBars, modal: found.length >= 3 || freeBars >= 2 };
}

export const isMonophonic = (notes) => {
  const s = [...notes].sort((a, b) => a.start - b.start);
  let ov = 0;
  for (let i = 1; i < s.length; i++) if (s[i].start < s[i - 1].start + s[i - 1].dur - 0.05) ov++;
  return ov <= Math.max(2, s.length * 0.02);
};

// The mode's tonic: long notes and phrase endings weigh most (a maqam phrase comes
// to rest on its qarar), the final note most of all.
export function modalTonic(melody) {
  const w = new Array(12).fill(0);
  const s = [...melody].sort((a, b) => a.start - b.start);
  s.forEach((n, i) => {
    const next = s[i + 1];
    const phraseEnd = !next || next.start - (n.start + n.dur) >= 0.9 || n.dur >= 2;
    w[mod12(n.midi)] += Math.min(n.dur, 4) + (phraseEnd ? 2.5 : 0);
  });
  if (s.length) w[mod12(s[s.length - 1].midi)] += 8;
  return w.indexOf(Math.max(...w));
}

function droneAccompaniment(src, tonicPc, level, maqam = null) {
  const out = [];
  const add = (midi, start, dur) => out.push({ midi, start, dur, hand: 'L' });
  const low = nearestPitch(tonicPc, level <= 2 ? 48 : 43);
  // Use the maqam's true ghammaz (often 4th on Bayati/Hijaz/Kurd/Saba, 5th on Rast/Nahawand/Ajam)
  const ghammazSemi = maqam && ['bayati', 'hijaz', 'kurd', 'saba'].includes(maqam.id) ? 5 : 7;
  const fifth = low + ghammazSemi, oct = low + 12;
  const isSamai = src.time[0] === 10 && src.time[1] === 8;
  for (const bar of bars(src)) {
    const b = beatOf(bar.time);
    if (isSamai && level >= 3 && Math.abs(bar.len - 5) < EPS) {
      // Authentic Sama'i Thaqil (10/8: Dum-Tak-Dum-Dum-Tak at eighths 0, 3, 5, 6, 7)
      const hits = IQAAT.samai.hits;
      hits.forEach(([pos, st], idx) => {
        const next = idx + 1 < hits.length ? hits[idx + 1][0] : 10;
        const d = Math.max(0.5, (next - pos) / 2);
        if (st === 'D') { add(low, bar.start + pos / 2, d); if (level >= 4) add(oct, bar.start + pos / 2, d); }
        else add(fifth, bar.start + pos / 2, d);
      });
      continue;
    }
    // re-strike long bars every 4 quarter notes so the drone keeps sounding on a piano
    for (let t = bar.start; t < bar.start + bar.len - EPS; t += 4) {
      const d = Math.min(4, bar.start + bar.len - t);
      if (level === 1) add(low, t, d);
      else if (level === 2) { add(low, t, d); add(fifth, t, d); }
      else if (level === 3) { add(low, t, d); add(oct, t, Math.min(d, 2 * b)); if (d > 2 * b + EPS) add(fifth, t + 2 * b, d - 2 * b); }
      else {
        // pulse in the spirit of an iqa': a low "dum" on the first beat, lighter "tak"s after
        add(low, t, Math.min(d, b)); add(oct, t, Math.min(d, b));
        for (let x = t + b; x < t + d - EPS; x += b) { add(fifth, x, Math.min(b * 0.9, t + d - x)); if (level === 5) add(oct, x, Math.min(b * 0.9, t + d - x)); }
      }
    }
  }
  return out;
}

// Level 5 in drone mode: double long melody notes an octave below (heterophony, the
// way an ensemble shadows the singer) instead of adding Western harmony.
function heterophony(rh) {
  return rh.filter((n) => n.dur >= 1.5 && n.midi - 12 >= 55).map((n) => ({ ...n, midi: n.midi - 12 }));
}

function makeBeatToSec(src) {
  const beats = src.meta?.beats, shift = src.meta?.beatShift ?? 0, tempo = src.tempo || 90;
  return (qn) => {
    const b = qn + shift;
    if (beats?.length >= 2) {
      if (b <= 0) return beats[0] + b * (beats[1] - beats[0]);
      const i = Math.floor(b);
      if (i < beats.length - 1) return beats[i] + (b - i) * (beats[i + 1] - beats[i]);
      const p = beats[beats.length - 1] - beats[beats.length - 2];
      return beats[beats.length - 1] + (b - (beats.length - 1)) * p;
    }
    return (b * 60) / tempo;
  };
}

// ------------------------------------------------------------- main
// src: score-like {notes (qn), time, tempo, pickup, fifths?, title} plus optional
//      tracks: [{name, notes}] for melody selection, melody: explicit melody notes
// opts: {level, transpose: 'auto'|number, melodyTrack: index, keepMelody: bool,
//        accompaniment: 'auto'|'chords'|'drone'}
export function arrange(src, { level = 2, transpose = 'auto', melodyTrack = null, keepMelody = false, maxIter = 4, accompaniment: accMode = 'auto' } = {}) {
  const all = src.notes;
  const key = detectKey(all.length ? all : [{ midi: 60, dur: 1 }]);
  if (src.fifths !== undefined && src.fifths !== null && src.source !== 'audio') {
    // trust a written key signature; keep the detected mode/tonic if consistent
    const tonicMaj = { '-7': 11, '-6': 6, '-5': 1, '-4': 8, '-3': 3, '-2': 10, '-1': 5, 0: 0, 1: 7, 2: 2, 3: 9, 4: 4, 5: 11, 6: 6, 7: 1 }[src.fifths];
    if (key.fifths !== src.fifths) { key.fifths = src.fifths; key.tonic = key.mode === 'minor' ? (tonicMaj + 9) % 12 : tonicMaj; }
  }
  let melody;
  if (src.melody) melody = src.melody;
  else if (keepMelody) melody = all.filter((n) => n.hand === 'R');
  else if (src.tracks?.length > 1) {
    const idx = melodyTrack ?? scoreMelodyTracks(src.tracks)[0].i;
    melody = skyline(src.tracks[idx].notes);
  } else melody = skyline(all.filter((n) => n.hand !== 'L').length > all.length * 0.3 ? all.filter((n) => n.hand !== 'L') : all);

  const fit = harmonicFit(src, melody);
  const mono = isMonophonic(all);
  const modal = modalEvidence(src, melody);
  const quarter = hasQuarterTones(all);
  const isSamai = src.time[0] === 10 && src.time[1] === 8;
  // quarter tones or Arabic 10/8 Sama'i settle it: Western triads fight the mode
  const drone = accMode === 'drone' || (accMode === 'auto' && ((mono && modal.modal) || quarter || isSamai));
  const maqam = quarter || modal.modal || isSamai || src.meta?.maqam ? detectMaqam(melody.length ? melody : all)[0] : null;
  const tonicPc = modalTonic(melody);

  const beatToSec = makeBeatToSec(src);
  const chroma = src.meta?.chroma ?? null;
  const chordCache = {};
  const chordsFor = (mode) => (chordCache[mode] ??= mergeSame(recognizeChords(all, harmonySegments(src, mode), key, { stay: mode === 'beat' ? 0.35 : mode === 'half' ? (chroma ? 0.28 : 0.12) : 0.08, chroma, beatToSec })));

  let L = Math.max(1, Math.min(5, Math.round(level)));
  const soloMelody = !!src.meta?.soloMelody || (src.tracks?.length === 1 && src.tracks[0].role === 'melody');
  // Real parts to work with and enough technique to play them: keep what the instruments
  // actually play instead of re-harmonising from chord symbols.
  if (accMode === 'parts' || (accMode === 'auto' && !mono && !soloMelody && !drone && L >= 4 && !keepMelody)) {
    const tr = transpose === 'auto' ? chooseTransposition(key, LEVELS[L].maxAcc, true) : { t: transpose, fifths: null };
    const s = reduceParts(src, { level: L, melody, transpose: tr.t });
    s.fifths = tr.fifths ?? (tr.t ? s.fifths : src.fifths ?? key.fifths); s.mode = key.mode; assignFingering(s);
    const r = rateScore(s);
    s.meta = { ...s.meta, arranged: true, key: { tonic: mod12(key.tonic + tr.t), mode: key.mode, fifths: s.fifths, original: key }, transposition: tr.t, chords: [], difficulty: r, targetLevel: L, accompaniment: 'parts', monophonic: mono, modal, tonic: mod12(modalTonic(melody) + tr.t), harmonicFit: harmonicFit(src, melody), lhPattern: 'parts' };
    return s;
  }
  let spec = { ...LEVELS[L] };
  // a maqam lives at its own pitch, and its key signature means nothing in Western terms
  const tr = transpose === 'auto' && !quarter ? chooseTransposition(key, spec.maxAcc, L >= 4) : { t: transpose === 'auto' ? 0 : transpose, fifths: quarter ? 0 : null };
  const t = tr.t;
  const newFifths = tr.fifths ?? (() => { const tk = { ...key, tonic: mod12(key.tonic + t) }; const maj = tk.mode === 'minor' ? (tk.tonic + 3) % 12 : tk.tonic; return { 0: 0, 7: 1, 2: 2, 9: 3, 4: 4, 11: 5, 6: -6, 1: -5, 8: -4, 3: -3, 10: -2, 5: -1 }[maj]; })();

  let gridStep = 0, patIdx = 0;
  const patterns = ['root', 'root5', 'block', 'broken', 'full'];
  const grids = [1, 0.5, 0.25, 0.125];
  let best = null;
  const log = [];
  for (let iter = 0; iter <= maxIter; iter++) {
    // grids are defined for quarter-note meters; x/8 meters count in eighths
    const unit = src.time[1] === 8 && (src.meters ?? []).every((m) => m.time[1] === 8) ? 0.5 : 1;
    const gi = Math.max(0, grids.indexOf(spec.grid) - gridStep);
    const grid = keepMelody ? 0.0625 : grids[gi] * unit;
    const pi = Math.max(0, patterns.indexOf(spec.lh) - patIdx);
    const lhPattern = patterns[pi];
    const chords = chordsFor(spec.harm).map((c) => ({ ...c, root: mod12(c.root + t) }));
    let rh = keepMelody ? melody.map((n) => ({ ...n, midi: n.midi + t, hand: 'R' })) : placeOctave(simplifyMelody(melody, grid, src).map((n) => ({ ...n, midi: n.midi + t })), spec.rhRange);
    const dLevel = Math.max(1, patterns.indexOf(lhPattern) + 1);
    if (lhPattern === 'full') rh = [...rh, ...(drone ? heterophony(rh) : harmonizeMelody(rh, chords, src))];
    const lh = separateHands(rh, drone ? droneAccompaniment(src, mod12(tonicPc + t), dLevel, maqam?.maqam) : accompaniment(src, chords, lhPattern));
    const arr = makeScore({
      title: src.title + (keepMelody ? '' : ` (level ${L})`), composer: src.composer ?? '', source: 'arranged', level: L,
      tempo: src.tempo, time: src.time, pickup: src.pickup ?? 0, fifths: newFifths, mode: key.mode,
      meters: src.meters, barlist: src.barlist, keys: (src.keys ?? []).map((k) => ({ at: k.at, fifths: t ? newFifths : k.fifths })),
      notes: [...rh, ...lh],
    });
    assignFingering(arr);
    const rating = rateScore(arr);
    const fid = fidelity(arr, melody, chords.map((c) => ({ ...c, root: mod12(c.root - t) })), t);
    if (drone) fid.harmonyCoverage = null;
    log.push({ iter, grid, lhPattern, estLevel: +rating.level.toFixed(2), ...fid });
    const cand = { score: arr, rating, fid, chords, grid, lhPattern };
    const fsum = (x) => x.melodyRecall * 1.4 + (x.harmonyCoverage ?? 0);
    const acceptable = rating.level <= L + 0.65;
    const bestAcceptable = best && best.rating.level <= L + 0.65;
    if (!best || (acceptable && (!bestAcceptable || fsum(fid) > fsum(best.fid))) || (!bestAcceptable && !acceptable && fid.melodyRecall >= 0.6 && rating.level < best.rating.level)) {
      // Do not replace a recognizable melody with a coarsened one that destroys >40% of the tune
      if (!best || fid.melodyRecall >= 0.55 || best.fid.melodyRecall < 0.55) best = cand;
    }
    if (acceptable || keepMelody) break;
    // Protect the melody first: simplify the left hand before coarsening the right-hand melody grid
    if (pi > 0) patIdx++;
    else if (gi > 0 && L <= 2 && fid.melodyRecall >= 0.65) gridStep++;
    else break;
  }
  best.score.meta = {
    arranged: true, key: { tonic: mod12(key.tonic + t), mode: key.mode, fifths: newFifths, original: key }, transposition: t,
    chords: best.chords.map((c) => ({ start: c.start, end: c.end, name: chordName(c), root: c.root, quality: c.quality })),
    difficulty: { level: best.rating.level, raw: best.rating.raw, features: best.rating.features },
    fidelity: best.fid, grid: best.grid, lhPattern: drone ? 'drone' : best.lhPattern, search: log, targetLevel: L,
    accompaniment: drone ? 'drone' : 'chords', harmonicFit: fit, monophonic: mono, modal, tonic: mod12(tonicPc + t), maqam: maqam ? { id: maqam.maqam.id, tonicQ: maqam.tonicQ, coverage: maqam.coverage } : null,
  };
  return best.score;
}
