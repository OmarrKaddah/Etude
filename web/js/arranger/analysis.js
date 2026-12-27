// Musical analysis of a note list: tempo + beat tracking, quantization to a metrical
// grid, meter/downbeat estimation, key finding and chord recognition.

import { median } from '../music.js';

// ---------------------------------------------------------------- rhythm
// Notes in seconds -> onset strength envelope at `fps`.
export function onsetEnvelope(notes, fps = 100) {
  const end = Math.max(...notes.map((n) => n.start + n.dur)) + 1;
  const env = new Float32Array(Math.ceil(end * fps));
  for (const n of notes) {
    const i = Math.round(n.start * fps);
    // bass notes carry more metrical weight
    env[i] += (n.vel ?? 80) / 127 * (n.midi < 55 ? 1.5 : 1);
  }
  // Gaussian smoothing, σ = 20 ms
  const sig = 0.02 * fps, R = Math.ceil(3 * sig);
  const k = []; for (let j = -R; j <= R; j++) k.push(Math.exp(-(j * j) / (2 * sig * sig)));
  const out = new Float32Array(env.length);
  for (let i = 0; i < env.length; i++) if (env[i]) for (let j = -R; j <= R; j++) { const t = i + j; if (t >= 0 && t < out.length) out[t] += env[i] * k[j + R]; }
  return out;
}

// Global tempo from the autocorrelation of the envelope, weighted by a log-Gaussian
// prior on beat period centred at 0.55 s (~110 bpm), σ = 0.9 octaves (Ellis 2007).
export function estimateTempo(env, fps = 100) {
  const minLag = Math.round(0.3 * fps), maxLag = Math.round(1.5 * fps);
  let best = 0, bestLag = Math.round(0.55 * fps);
  const scores = [];
  for (let lag = minLag; lag <= maxLag; lag++) {
    let ac = 0;
    for (let i = lag; i < env.length; i++) ac += env[i] * env[i - lag];
    const prior = Math.exp(-0.5 * (Math.log2(lag / fps / 0.55) / 0.9) ** 2);
    const v = ac * prior;
    scores.push([lag, v]);
    if (v > best) { best = v; bestLag = lag; }
  }
  // refine with parabolic interpolation
  const i = scores.findIndex((s) => s[0] === bestLag);
  let lag = bestLag;
  if (i > 0 && i < scores.length - 1) {
    const [a, b, c] = [scores[i - 1][1], scores[i][1], scores[i + 1][1]];
    const d = a - 2 * b + c; if (d) lag += (0.5 * (a - c)) / d;
  }
  return { period: lag / fps, bpm: (60 * fps) / lag };
}

// Dynamic-programming beat tracker (Ellis 2007). Returns beat times in seconds.
export function trackBeats(envIn, fps, period, alpha = 100) {
  const P = period * fps;
  const n = envIn.length;
  // normalise so the transition weight α is scale-free
  let m = 0; for (const v of envIn) m += v * v;
  const sd = Math.sqrt(m / n) || 1;
  const env = envIn.map((v) => v / sd);
  const C = new Float32Array(n), back = new Int32Array(n).fill(-1);
  for (let t = 0; t < n; t++) {
    let best = -Infinity, bi = -1;
    for (let tau = Math.max(0, Math.round(t - 2 * P)); tau <= t - Math.round(P / 2); tau++) {
      const v = C[tau] - alpha * Math.log((t - tau) / P) ** 2;
      if (v > best) { best = v; bi = tau; }
    }
    C[t] = env[t] + (bi >= 0 ? Math.max(0, best) : 0);
    back[t] = bi >= 0 && best > 0 ? bi : -1;
  }
  // start from the best score in the final period
  let t = n - 1, bv = -Infinity;
  for (let i = Math.max(0, n - Math.round(P)); i < n; i++) if (C[i] > bv) { bv = C[i]; t = i; }
  const beats = [];
  while (t >= 0) { beats.push(t / fps); t = back[t]; }
  beats.reverse();
  // extend backwards to the first note if the DP started late
  while (beats.length && beats[0] - period > -0.05) beats.unshift(beats[0] - period);
  if (beats[0] < 0) beats[0] = Math.max(0, beats[0]);
  return beats;
}

// Seconds -> beats via piecewise-linear interpolation of the beat grid.
export function secToBeat(beats, t) {
  if (t <= beats[0]) return (t - beats[0]) / (beats[1] - beats[0]);
  for (let i = 1; i < beats.length; i++) if (t <= beats[i]) return i - 1 + (t - beats[i - 1]) / (beats[i] - beats[i - 1]);
  const p = beats[beats.length - 1] - beats[beats.length - 2];
  return beats.length - 1 + (t - beats[beats.length - 1]) / p;
}

// Quantize a beat position: per beat choose binary (16ths) or ternary (triplets) grid,
// whichever explains the onsets in that beat with less error.
export function quantizeBeats(positions, { allowTriplets = true } = {}) {
  const byBeat = new Map();
  positions.forEach((p, i) => { const b = Math.floor(p + 1 / 8); if (!byBeat.has(b)) byBeat.set(b, []); byBeat.get(b).push(i); });
  const q = new Array(positions.length);
  for (const [b, idx] of byBeat) {
    const err = (div) => idx.reduce((s, i) => s + Math.abs(positions[i] * div - Math.round(positions[i] * div)) / div, 0);
    const div = allowTriplets && err(3) < 0.6 * err(4) && idx.length >= 2 ? 3 : 4;
    for (const i of idx) q[i] = Math.round(positions[i] * div) / div;
  }
  return q;
}

// Meter (2, 3, 4 or 5/10-8 beats per bar) and downbeat phase from where bass notes and chord
// changes fall. Returns {beatsPerBar, phase} with phase in beats (0..beatsPerBar-1).
export function estimateMeter(notesQn, { candidates = [4, 3] } = {}) {
  let best = { score: -Infinity, beatsPerBar: 4, phase: 0 };
  const w = new Map();
  for (const n of notesQn) {
    if (Math.abs(n.start - Math.round(n.start)) > 0.01) continue;
    const b = Math.round(n.start);
    const weight = (n.midi < 55 ? 2 : 1) * Math.min(4, n.dur);
    w.set(b, (w.get(b) ?? 0) + weight);
  }
  for (const bpb of candidates) {
    const pen = bpb === 4 ? 0 : bpb === 3 ? 0.15 : bpb === 5 ? 0.22 : 0.25;
    for (let ph = 0; ph < bpb; ph++) {
      let on = 0, off = 0, nOn = 0, nOff = 0;
      for (const [b, v] of w) { if (((b - ph) % bpb + bpb) % bpb === 0) { on += v; nOn++; } else { off += v; nOff++; } }
      const score = (on / Math.max(1, nOn)) - (off / Math.max(1, nOff)) - pen + (ph === 0 ? 0.08 * (on / Math.max(1, nOn)) : 0); // ties go to 'starts on the downbeat'
      if (score > best.score) best = { score, beatsPerBar: bpb, phase: ph };
    }
  }
  return best;
}

// Full pipeline: performance notes (seconds) -> notes in quarter notes + tempo, meter.
// `given`: beat times from a dedicated beat tracker, when one listened to the audio.
export function rhythmAnalysis(notes, { fps = 100, beats: given = null, downbeats = null } = {}) {
  let beats = given?.length > 8 ? given : null, bpm;
  let givenTrusted = !!beats;
  if (beats) {
    const d = beats.slice(1).map((b, i) => b - beats[i]);
    const medD = median(d);
    bpm = 60 / medD;
    // Detect irregular eighth-note tracking on asymmetric meters (e.g. 10/8 Sama'i):
    // if neural beats skip >20% of expected pulses and mark >55% of beats as downbeats, rebuild a steady quarter-note grid.
    const span = beats[beats.length - 1] - beats[0];
    const expected = span / medD + 1;
    const degenerateDB = downbeats?.length > 3 && downbeats.length > beats.length * 0.55;
    if (bpm > 115 && beats.length < expected * 0.82 && degenerateDB) {
      bpm /= 2;
      const period = 60 / bpm;
      const start = beats[0];
      const end = Math.max(beats[beats.length - 1], ...notes.map((n) => n.start + n.dur)) + period;
      beats = [];
      for (let t = start; t <= end; t += period) beats.push(t);
      givenTrusted = false;
    } else {
      // Only halve extreme tempos (>240 bpm); neural beat trackers already disambiguate fast allegros (180-220 bpm)
      while (bpm > 240) { beats = beats.filter((_, i) => i % 2 === 0); bpm /= 2; }
    }
  } else {
    const env = onsetEnvelope(notes, fps), e = estimateTempo(env, fps); bpm = e.bpm; beats = trackBeats(env, fps, e.period);
  }
  const starts = notes.map((n) => secToBeat(beats, n.start));
  const ends = notes.map((n) => secToBeat(beats, n.start + n.dur));
  const qs = quantizeBeats(starts);
  const grid = 0.25;
  const out = notes.map((n, i) => {
    const s = qs[i];
    const e = Math.max(s + grid, Math.round(ends[i] / grid) * grid);
    return { ...n, start: s, dur: e - s };
  });
  const minStart = Math.min(...out.map((n) => n.start));
  const shift = Math.floor(minStart);
  for (const n of out) n.start -= shift;
  let meter = estimateMeter(out, { candidates: givenTrusted ? [4, 3] : [4, 3, 5] });
  let time = meter.beatsPerBar === 5 ? [10, 8] : [meter.beatsPerBar, 4];
  if (givenTrusted && downbeats?.length > 3 && downbeats.length <= beats.length * 0.55) { // counted bars beat guessed ones
    const at = downbeats.map((t) => Math.round(secToBeat(beats, t)) - shift), gap = median(at.slice(1).map((b, i) => b - at[i]));
    if (gap === 10 && bpm > 110) {
      // 10 eighth-note pulses per bar (Sama'i Thaqil) -> convert to 10/8 at quarter-note tempo
      time = [10, 8]; meter = { beatsPerBar: 5, phase: 0 };
    } else if (gap >= 2 && gap <= 7) {
      const votes = new Array(gap).fill(0); for (const b of at) votes[((b % gap) + gap) % gap]++;
      meter = { beatsPerBar: gap, phase: votes.indexOf(Math.max(...votes)) };
      time = gap === 5 ? [10, 8] : gap === 6 && bpm >= 135 ? [6, 8] : [gap, 4];
    }
  }
  // pickup: notes before the first downbeat
  const phase = meter.phase;
  return { notes: out, bpm, beats, beatsPerBar: meter.beatsPerBar, time, pickup: phase, shift };
}

// ---------------------------------------------------------------- key
// Krumhansl–Kessler profiles
const KK_MAJ = [6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88];
const KK_MIN = [6.33, 2.68, 3.52, 5.38, 2.6, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17];

function corr(a, b) {
  const ma = a.reduce((s, x) => s + x, 0) / 12, mb = b.reduce((s, x) => s + x, 0) / 12;
  let num = 0, da = 0, db = 0;
  for (let i = 0; i < 12; i++) { num += (a[i] - ma) * (b[i] - mb); da += (a[i] - ma) ** 2; db += (b[i] - mb) ** 2; }
  return num / Math.sqrt(da * db + 1e-12);
}

export function pitchClassHistogram(notes) {
  const h = new Array(12).fill(0);
  for (const n of notes) h[((n.midi % 12) + 12) % 12] += Math.min(n.dur, 4);
  return h;
}

// Returns {tonic (pc), mode, fifths, confidence}
export function detectKey(notes) {
  const h = pitchClassHistogram(notes);
  let best = { r: -2 };
  for (let t = 0; t < 12; t++) for (const [mode, prof] of [['major', KK_MAJ], ['minor', KK_MIN]]) {
    const rot = prof.map((_, i) => prof[(i - t + 12) % 12]);
    const r = corr(h, rot);
    if (r > best.r) best = { r, tonic: t, mode };
  }
  return { ...best, fifths: fifthsOf(best.tonic, best.mode), confidence: best.r };
}

// Key signature for a tonic: choose the spelling with fewer accidentals.
export function fifthsOf(tonic, mode) {
  const majorPc = mode === 'minor' ? (tonic + 3) % 12 : tonic;
  const table = { 0: 0, 7: 1, 2: 2, 9: 3, 4: 4, 11: 5, 6: -6, 1: -5, 8: -4, 3: -3, 10: -2, 5: -1 };
  return table[majorPc];
}

// ---------------------------------------------------------------- chords
export const QUALITIES = {
  maj: [0, 4, 7], min: [0, 3, 7], dom7: [0, 4, 7, 10], maj7: [0, 4, 7, 11], min7: [0, 3, 7, 10], dim: [0, 3, 6], sus4: [0, 5, 7], sus2: [0, 2, 7], aug: [0, 4, 8],
};
const QUAL_NAMES = { maj: '', min: 'm', dom7: '7', maj7: 'maj7', min7: 'm7', dim: '°', sus4: 'sus4', sus2: 'sus2', aug: '+' };
const PC_NAMES = ['C', 'C♯', 'D', 'E♭', 'E', 'F', 'F♯', 'G', 'A♭', 'A', 'B♭', 'B'];
export const chordName = (c) => (c ? PC_NAMES[c.root] + QUAL_NAMES[c.quality] : 'N.C.');

const ALL_CHORDS = [];
for (let r = 0; r < 12; r++) for (const q of Object.keys(QUALITIES)) ALL_CHORDS.push({ root: r, quality: q, pcs: QUALITIES[q].map((x) => (x + r) % 12) });

// Diatonic prior: chords built on the key's scale degrees get a bonus.
function diatonicBonus(ch, key) {
  const scale = key.mode === 'minor' ? [0, 2, 3, 5, 7, 8, 10, 11] : [0, 2, 4, 5, 7, 9, 11];
  const rel = (ch.root - key.tonic + 12) % 12;
  const inScale = ch.pcs.every((pc) => scale.includes((pc - key.tonic + 12) % 12));
  let b = inScale ? 0.12 : 0;
  if (rel === 0 || rel === 7 || rel === 5) b += 0.06; // I, V, IV
  if (key.mode === 'minor' && rel === 7 && (ch.quality === 'maj' || ch.quality === 'dom7')) b += 0.08; // harmonic minor V
  return b;
}

// Segment-wise chord recognition with HMM smoothing.
// Optional direct harmonic-stem CQT chroma (`chroma: { hop, hpcp, bass }` + `beatToSec`) is fused
// with note PCP when present, dramatically improving harmony recognition on full studio mixes.
export function recognizeChords(notes, segments, key, { stay = 0.35, chroma = null, beatToSec = null } = {}) {
  const emis = segments.map((seg) => {
    const pcp = new Array(12).fill(0);
    let lowest = null;
    for (const n of notes) {
      const ov = Math.min(n.start + n.dur, seg.end) - Math.max(n.start, seg.start);
      if (ov <= 0) continue;
      const onsetHere = n.start >= seg.start - 1e-6;
      const onBeat = Math.abs(n.start - Math.round(n.start)) < 1e-3;
      const first = Math.abs(n.start - seg.start) < 1e-3;
      const w = ov * (onsetHere ? 1.2 : 0.8) * (n.midi < 55 ? 1.3 : 1) * (first ? 1.6 : onBeat ? 1.15 : 0.7);
      pcp[((n.midi % 12) + 12) % 12] += w;
      if (lowest === null || n.midi < lowest) lowest = n.midi;
    }
    const tot = pcp.reduce((s, x) => s + x, 0);
    const npcp = tot > 0 ? pcp.map((x) => x / tot) : new Array(12).fill(0);

    // Fuse direct harmonic-stem audio CQT chroma + bass chroma when available
    let audioH = null, audioB = null;
    if (chroma?.hpcp?.length && beatToSec) {
      const t0 = beatToSec(seg.start), t1 = beatToSec(seg.end);
      const f0 = Math.max(0, Math.floor(t0 / chroma.hop)), f1 = Math.min(chroma.hpcp.length - 1, Math.ceil(t1 / chroma.hop));
      if (f1 >= f0) {
        audioH = new Array(12).fill(0); audioB = new Array(12).fill(0);
        let cnt = 0;
        for (let f = f0; f <= f1; f++) {
          const h = chroma.hpcp[f], b = chroma.bass?.[f];
          if (!h) continue;
          for (let k = 0; k < 12; k++) { audioH[k] += h[k]; if (b) audioB[k] += b[k]; }
          cnt++;
        }
        if (cnt > 0) {
          const hs = audioH.reduce((a, b) => a + b, 0) + 1e-9;
          const bs = audioB.reduce((a, b) => a + b, 0) + 1e-9;
          for (let k = 0; k < 12; k++) { audioH[k] /= hs; audioB[k] /= bs; }
        } else { audioH = null; audioB = null; }
      }
    }

    const mix = audioH ? npcp.map((v, k) => (tot > 0 ? 0.28 * v + 0.72 * audioH[k] : audioH[k])) : npcp;
    const hasData = tot > 0 || !!audioH;

    return ALL_CHORDS.map((ch) => {
      if (!hasData) return 0;
      let inC = 0;
      for (const pc of ch.pcs) inC += mix[pc];
      const out = 1 - inC;
      let s = inC - 0.6 * out;
      const missing = ch.pcs.filter((pc) => mix[pc] < 0.08).length;
      s -= missing * (ch.pcs.length === 4 ? 0.12 : 0.08);
      if (audioB) {
        s += 0.42 * audioB[ch.root];
        // Slash chords / first inversion: third in bass still supports the triad
        if (ch.pcs.length >= 2 && (ch.quality === 'maj' || ch.quality === 'min')) s += 0.16 * audioB[ch.pcs[1]];
      } else if (lowest !== null && lowest < 57 && ((lowest % 12) + 12) % 12 === ch.root) {
        s += 0.3;
      }
      if (ch.pcs.length === 4) s -= 0.09; // prefer triads unless seventh is clear
      if (ch.pcs.length === 4 && mix[ch.pcs[3]] < 0.15) s -= 0.12;
      if (ch.quality === 'dim' || ch.quality === 'aug') s -= 0.18;
      if (ch.quality === 'sus2' || ch.quality === 'sus4') {
        // Only choose sus2/sus4 when both major and minor thirds are clearly absent
        const third = Math.max(mix[(ch.root + 3) % 12], mix[(ch.root + 4) % 12]);
        s -= third > 0.06 ? 0.35 : 0.20;
      }
      s += diatonicBonus(ch, key);
      return s;
    });
  });
  // Viterbi: score = Σ emission + transition (stay bonus, or change cost lower on strong beats)
  const S = ALL_CHORDS.length;
  let prev = emis[0].slice();
  const back = [];
  for (let t = 1; t < segments.length; t++) {
    const cur = new Array(S), bp = new Array(S);
    let bestPrev = -Infinity, bestPrevI = 0;
    for (let j = 0; j < S; j++) if (prev[j] > bestPrev) { bestPrev = prev[j]; bestPrevI = j; }
    const changeCost = segments[t].strong ? stay * 0.5 : stay;
    for (let i = 0; i < S; i++) {
      const s1 = prev[i], s2 = bestPrev - changeCost;
      if (s1 >= s2) { cur[i] = s1 + emis[t][i]; bp[i] = i; } else { cur[i] = s2 + emis[t][i]; bp[i] = bestPrevI; }
    }
    back.push(bp); prev = cur;
  }
  let i = prev.indexOf(Math.max(...prev));
  const path = [i];
  for (let t = back.length - 1; t >= 0; t--) { i = back[t][i]; path.unshift(i); }
  return segments.map((seg, t) => ({ start: seg.start, end: seg.end, ...ALL_CHORDS[path[t]], name: chordName(ALL_CHORDS[path[t]]) }));
}

// ---------------------------------------------------------------- melody
// Choose the melody track among several (MIDI tracks / MusicXML parts).
export function scoreMelodyTracks(tracks) {
  return tracks.map((tr, i) => {
    const ns = tr.notes;
    if (!ns.length) return { i, score: -Infinity };
    const meanP = ns.reduce((s, n) => s + n.midi, 0) / ns.length;
    // monophony: fraction of notes not overlapping a simultaneous onset
    const starts = new Map(); for (const n of ns) starts.set(n.start.toFixed(3), (starts.get(n.start.toFixed(3)) ?? 0) + 1);
    const mono = [...starts.values()].filter((c) => c === 1).length / starts.size;
    const range = Math.max(...ns.map((n) => n.midi)) - Math.min(...ns.map((n) => n.midi));
    const score = (meanP - 60) / 12 + 2 * mono + Math.min(1, ns.length / 60) - (range > 30 ? 0.5 : 0) + (/melod|lead|vocal|voice|solo|right/i.test(tr.name ?? '') ? 1 : 0);
    return { i, score, meanP, mono };
  }).sort((a, b) => b.score - a.score);
}

// Skyline melody with continuity: at each onset keep the top note, then drop notes
// that are fully overlapped by a higher melody note.
export function skyline(notes, { minDur = 0.2 } = {}) {
  const byStart = new Map();
  for (const n of notes) { const k = Math.round(n.start * 1000); if (!byStart.has(k) || byStart.get(k).midi < n.midi) byStart.set(k, n); }
  const tops = [...byStart.values()].sort((a, b) => a.start - b.start);
  const out = [];
  for (const n of tops) {
    const last = out[out.length - 1];
    if (last && n.start < last.start + last.dur - 1e-6) {
      // overlapping: a lower note starting under a held melody note is accompaniment
      if (n.midi < last.midi - 2 && last.start + last.dur > n.start + n.dur - 1e-6) continue;
      last.dur = n.start - last.start;
    }
    if (n.dur >= minDur || !last) out.push({ ...n });
  }
  return out.filter((n) => n.dur > 1e-6);
}

export { median };
