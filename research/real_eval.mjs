// End-to-end evaluator for Étude's real-audio benchmark:
// Runs Étude's actual JavaScript pipeline (partsToScore -> arrange L2/L3/L4 -> writeMusicXML)
// and scores:
//   1. Raw extracted notes F1 (strict pitch + octave-tolerant)
//   2. Melody recall — BOTH raw extracted AND what actually lands on the Right Hand piano keys!
//   3. Chord accuracy against RWC human chord labels + harmonic pitch-class coverage of arranged piano
//   4. Tempo accuracy (strict ±4% + octave-doubling flag), Beat F1 (±70 ms), Downbeat F1, Meter match
//   5. Arabic / Maqam metrics: 24-TET quarter-tone F1, quarter-tone detection, maqam top-1/top-2
//   6. Playability (hand span <= 14, poly <= 5) & valid MusicXML engraving round-trip
import fs from 'node:fs';
import path from 'node:path';
import { DOMParser } from '@xmldom/xmldom';
import { partsToScore } from '../web/js/song.js';
import { contourToNotes } from '../web/js/pitch.js';
import { rhythmAnalysis, secToBeat } from '../web/js/arranger/analysis.js';
import { arrange } from '../web/js/arranger/arrange.js';
import { detectMaqam, q24, hasQuarterTones } from '../web/js/maqam.js';
import { events, qnToSec, scoreEnd } from '../web/js/score.js';
import { writeMusicXML, readMusicXML } from '../web/js/musicxml.js';

const dir = process.argv[2];
const tag = process.argv[3] ?? path.basename(dir);

const mod12 = (x) => ((x % 12) + 12) % 12;

// Greedy 1-to-1 onset matching within tol seconds
function matchNotes(truth, est, { tol = 0.1, keyFn = (n) => n.midi } = {}) {
  const used = new Set();
  let tp = 0;
  for (const e of est) {
    let best = -1, bd = tol;
    const ek = keyFn(e);
    for (let i = 0; i < truth.length; i++) {
      if (used.has(i)) continue;
      if (keyFn(truth[i]) !== ek) continue;
      const d = Math.abs(truth[i].start - e.start);
      if (d <= bd) { bd = d; best = i; }
    }
    if (best >= 0) { used.add(best); tp++; }
  }
  const p = est.length ? tp / est.length : 0;
  const r = truth.length ? tp / truth.length : 1;
  const f1 = p + r > 0 ? (2 * p * r) / (p + r) : 0;
  return { tp, p, r, f1 };
}

function matchTimes(truth, est, tol = 0.07) {
  if (!truth?.length) return null;
  const used = new Set();
  let tp = 0;
  for (const t of est ?? []) {
    let best = -1, bd = tol;
    for (let i = 0; i < truth.length; i++) {
      if (used.has(i)) continue;
      const d = Math.abs(truth[i] - t);
      if (d <= bd) { bd = d; best = i; }
    }
    if (best >= 0) { used.add(best); tp++; }
  }
  const p = (est?.length ?? 0) ? tp / est.length : 0;
  const r = truth.length ? tp / truth.length : 1;
  return p + r > 0 ? (2 * p * r) / (p + r) : 0;
}

// Parse Harte chord label (e.g. "Bb:maj7", "F:maj/3", "G:min", "N") -> { root, pcs }
const NOTE_PC = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };
function parseHarte(label) {
  if (!label || label === 'N' || label === 'X') return null;
  const m = /^([A-G])([#b]?)(?::([^/]+))?(?:\/(.+))?$/.exec(label.trim());
  if (!m) return null;
  const root = mod12(NOTE_PC[m[1]] + (m[2] === '#' ? 1 : m[2] === 'b' ? -1 : 0));
  const q = (m[3] || 'maj').toLowerCase();
  let ivs = [0, 4, 7];
  if (q.startsWith('min')) ivs = [0, 3, 7];
  else if (q.startsWith('dim')) ivs = [0, 3, 6];
  else if (q.startsWith('aug')) ivs = [0, 4, 8];
  else if (q.startsWith('sus2')) ivs = [0, 2, 7];
  else if (q.startsWith('sus4')) ivs = [0, 5, 7];
  if (q.includes('maj7')) ivs = [...ivs, 11];
  else if (q.includes('7')) ivs = [...ivs, 10];
  return { root, minor: q.startsWith('min') || q.startsWith('dim'), pcs: new Set(ivs.map((x) => mod12(root + x))) };
}

// Map score beat positions back to real audio seconds via the beat grid (or constant tempo)
function beatToSec(beats, shift, tempo, qn) {
  const b = qn + shift;
  if (beats?.length >= 2) {
    if (b <= 0) return beats[0] + b * (beats[1] - beats[0]);
    const i = Math.floor(b);
    if (i < beats.length - 1) return beats[i] + (b - i) * (beats[i + 1] - beats[i]);
    const p = beats[beats.length - 1] - beats[beats.length - 2];
    return beats[beats.length - 1] + (b - (beats.length - 1)) * p;
  }
  return (b * 60) / tempo;
}

// Evaluate arranged piano notes against ground truth in real audio time
function evalArrangement(score, arr, truth, rawAll, engineBeats, engineDownbeats) {
  const durSec = truth.duration || Math.max(10, ...truth.notes.map((n) => n.start + n.dur));
  // Recover exact beats & shift used by rhythmAnalysis even on unmodified baseline song.js
  let beatsUsed = score.meta?.beats ?? null;
  let shift = score.meta?.beatShift ?? null;
  if (beatsUsed === null || shift === null) {
    const r = rhythmAnalysis(rawAll, { beats: engineBeats, downbeats: engineDownbeats });
    beatsUsed = beatsUsed ?? r.beats;
    if (shift === null) {
      const minRawBeat = Math.min(...rawAll.map((n) => secToBeat(beatsUsed, n.start)));
      shift = Math.floor(Math.round(minRawBeat * 4) / 4);
      // Refine shift directly from first score note vs earliest raw note beat if available
      if (r.notes.length) {
        const rawFirst = secToBeat(beatsUsed, rawAll[0].start);
        shift = Math.round(rawFirst - r.notes[0].start);
      }
    }
  }
  const toSec = (q) => beatToSec(beatsUsed, shift, score.tempo, q);
  const trans = arr.meta?.transposition ?? 0;

  const rhSec = arr.notes.filter((n) => n.hand === 'R').map((n) => ({
    midi: n.midi - trans,
    cents: n.cents ?? 0,
    start: toSec(n.start),
    dur: Math.max(0.05, toSec(n.start + n.dur) - toSec(n.start)),
  }));
  const allSec = arr.notes.map((n) => ({
    midi: n.midi - trans,
    cents: n.cents ?? 0,
    start: toSec(n.start),
    dur: Math.max(0.05, toSec(n.start + n.dur) - toSec(n.start)),
  }));

  // 1) RH Melody coverage against truth melody (pitch-class + octave-aware within 180ms)
  let rhMelRecall = null, rhMelPcRecall = null;
  if (truth.melody?.length) {
    rhMelRecall = matchNotes(truth.melody, rhSec, { tol: 0.18, keyFn: (n) => truth.quarter ? q24(n) : n.midi }).r;
    rhMelPcRecall = matchNotes(truth.melody, rhSec, { tol: 0.18, keyFn: (n) => truth.quarter ? ((q24(n) % 24) + 24) % 24 : mod12(n.midi) }).r;
  } else if (truth.melody_f0?.length) {
    // Frame-level check against RWC melody F0
    let hit = 0, tot = 0;
    for (let k = 0; k < truth.melody_f0.length; k += 5) {
      const [t, hz] = truth.melody_f0[k];
      const truePc = mod12(Math.round(69 + 12 * Math.log2(hz / 440)));
      tot++;
      if (rhSec.some((n) => n.start - 0.1 <= t && n.start + n.dur + 0.1 >= t && mod12(n.midi) === truePc)) hit++;
    }
    rhMelPcRecall = tot ? hit / tot : null;
    rhMelRecall = rhMelPcRecall;
  }

  // 2) Frame-wise harmonic pitch-class F1 against truth notes (sampled every 0.25s)
  let harmP = 0, harmR = 0, harmN = 0;
  for (let t = 0.5; t < durSec - 0.5; t += 0.25) {
    const tPcs = new Set(truth.notes.filter((n) => n.start <= t && n.start + n.dur >= t).map((n) => mod12(n.midi)));
    if (!tPcs.size) continue;
    const ePcs = new Set(allSec.filter((n) => n.start <= t && n.start + n.dur >= t).map((n) => mod12(n.midi)));
    let inter = 0;
    for (const pc of ePcs) if (tPcs.has(pc)) inter++;
    harmP += ePcs.size ? inter / ePcs.size : 0;
    harmR += inter / tPcs.size;
    harmN++;
  }
  const harmF1 = harmN && (harmP + harmR > 0) ? (2 * (harmP / harmN) * (harmR / harmN)) / ((harmP + harmR) / harmN) : null;

  // 3) Chord root+maj/min accuracy against RWC human chord annotations (if present)
  let chordAcc = null;
  if (truth.chords?.length && arr.meta?.chords?.length) {
    let ok = 0, tot = 0;
    const estCh = arr.meta.chords.map((c) => ({
      a: toSec(c.start), b: toSec(c.end),
      root: mod12(c.root - trans),
      minor: c.quality === 'min' || c.quality === 'min7' || c.quality === 'dim',
    }));
    for (const [a, b, lbl] of truth.chords) {
      const tc = parseHarte(lbl);
      if (!tc) continue;
      for (let t = a + 0.1; t < b - 0.05; t += 0.25) {
        const ec = estCh.find((c) => c.a <= t && c.b >= t);
        tot++;
        if (ec && ec.root === tc.root && ec.minor === tc.minor) ok++;
      }
    }
    chordAcc = tot ? ok / tot : null;
  }

  // 4) Playability & XML validity
  let maxSpan = 0, maxPoly = 0;
  for (const h of ['R', 'L']) {
    for (const e of events(arr, { hands: h })) {
      maxPoly = Math.max(maxPoly, e.pitches.length);
      if (e.pitches.length > 1) maxSpan = Math.max(maxSpan, e.pitches.at(-1) - e.pitches[0]);
    }
  }
  let xmlOk = true;
  try {
    const xml = writeMusicXML(arr);
    readMusicXML(xml, { DOMParserImpl: DOMParser });
  } catch { xmlOk = false; }

  return { rhMelRecall, rhMelPcRecall, harmF1, chordAcc, playable: maxSpan <= 14 && maxPoly <= 5, xmlOk, maxSpan, maxPoly };
}

const files = fs.readdirSync(dir).filter((x) => x.endsWith('.json') && x !== '_summary.json').sort();
const rows = [];

for (const f of files) {
  const j = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'));
  const T = j.meta;
  if (j.error || !j.result) {
    rows.push({ id: T.id, cat: T.category, split: T.split, error: j.error || 'no result' });
    continue;
  }
  const r = j.result;
  // Convert engine tracks to seconds-space notes identically to song.js
  const rawTracks = r.tracks.map((tr) => {
    if (tr.notes) return { name: tr.name, role: tr.role, notes: tr.notes };
    const c = tr.contour.map((p) => (Array.isArray(p) ? { t: p[0], f: p[1], c: p[2], a: p[3] } : p));
    const res = contourToNotes(c, { quarter: tr.role === 'bass' ? false : 'auto' });
    return { name: tr.name, role: tr.role, notes: res.notes, quarter: res.quarter };
  });

  // Raw extracted notes (deduplicated slightly for fair multi-stem comparison)
  let rawAll = rawTracks.flatMap((t) => t.notes).sort((a, b) => a.start - b.start);
  const rawDedup = [];
  for (const n of rawAll) {
    if (!rawDedup.slice(-16).some((m) => m.midi === n.midi && (m.cents ?? 0) === (n.cents ?? 0) && Math.abs(m.start - n.start) < 0.08)) {
      rawDedup.push(n);
    }
  }

  const rawMatch = matchNotes(T.notes, rawDedup, { tol: 0.1, keyFn: (n) => T.quarter ? q24(n) : n.midi });
  const rawPcMatch = matchNotes(T.notes, rawDedup, { tol: 0.1, keyFn: (n) => T.quarter ? ((q24(n) % 24) + 24) % 24 : mod12(n.midi) });

  // Raw melody recall (strict + pitch-class)
  let rawMelR = null, rawMelPcR = null;
  if (T.melody?.length) {
    rawMelR = matchNotes(T.melody, rawDedup, { tol: 0.14, keyFn: (n) => T.quarter ? q24(n) : n.midi }).r;
    rawMelPcR = matchNotes(T.melody, rawDedup, { tol: 0.14, keyFn: (n) => T.quarter ? ((q24(n) % 24) + 24) % 24 : mod12(n.midi) }).r;
  }

  // Quarter-tone specific recall on Arabic quarter-tone tracks
  let qtF1 = null;
  if (T.quarter) {
    const tQt = T.melody.filter((n) => Math.abs(n.cents ?? 0) >= 25);
    const eQt = rawDedup.filter((n) => Math.abs(n.cents ?? 0) >= 25);
    qtF1 = matchNotes(tQt, eQt, { tol: 0.15, keyFn: (n) => q24(n) }).f1;
  }

  // Beat / Downbeat F1
  const beatF1 = matchTimes(T.beats, r.beats, 0.07);
  const downbeatF1 = matchTimes(T.downbeats, r.downbeats, 0.09);

  // Full Étude JS pipeline: partsToScore -> arrange (L2 chords/drone, L4 parts/reduction)
  let score = null, arr2 = null, arr4 = null, pipeErr = null;
  let ev2 = null, ev4 = null, bpmOk = null, bpmHalfDouble = false, meterOk = null, maqamOk = null, qtDetected = null, accMode = null;
  try {
    score = partsToScore(r.tracks, { title: T.id, beats: r.beats, downbeats: r.downbeats, duration: r.duration, chroma: r.chroma });
    arr2 = arrange(score, { level: 2, transpose: 0 });
    arr4 = arrange(score, { level: 4, transpose: 0 });
    ev2 = evalArrangement(score, arr2, T, rawAll, r.beats, r.downbeats);
    ev4 = evalArrangement(score, arr4, T, rawAll, r.beats, r.downbeats);

    if (T.bpm) {
      const ratio = score.tempo / T.bpm;
      bpmOk = Math.abs(ratio - 1) <= 0.05;
      bpmHalfDouble = !bpmOk && (Math.abs(ratio - 2) <= 0.08 || Math.abs(ratio - 0.5) <= 0.05);
    }
    if (T.meter) {
      const barBeats = (score.time[0] * 4) / score.time[1];
      meterOk = Math.abs(barBeats - T.meter) < 0.05 || score.time[0] === T.meter;
    }
    qtDetected = hasQuarterTones(score.notes) === !!T.quarter;
    if (T.maqam) {
      const det = detectMaqam(score.melody?.length ? score.melody : score.notes);
      maqamOk = det.slice(0, 2).some((d) => d.maqam.id === T.maqam);
      accMode = arr2.meta?.accompaniment;
    }
  } catch (e) {
    pipeErr = e.message;
  }

  rows.push({
    id: T.id, cat: T.category, split: T.split, took: j.took, pipeErr,
    rawP: rawMatch.p, rawR: rawMatch.r, rawF1: rawMatch.f1, rawPcF1: rawPcMatch.f1,
    rawMelR, rawMelPcR,
    rhMel2: ev2?.rhMelPcRecall ?? null, rhMel4: ev4?.rhMelPcRecall ?? null,
    harm2: ev2?.harmF1 ?? null, harm4: ev4?.harmF1 ?? null,
    chordAcc: ev2?.chordAcc ?? null,
    beatF1, downbeatF1,
    bpm: score?.tempo ?? null, trueBpm: T.bpm, bpmOk, bpmHalfDouble,
    time: score?.time?.join('/') ?? null, meterOk,
    qtF1, qtDetected, maqamOk, accMode,
    playable: (ev2?.playable && ev4?.playable) ?? false,
    xmlOk: (ev2?.xmlOk && ev4?.xmlOk) ?? false,
  });
}

const avg = (arr) => { const v = arr.filter((x) => x !== null && x !== undefined && !Number.isNaN(x)); return v.length ? v.reduce((a, b) => a + b, 0) / v.length : null; };
const fmt = (v) => (v === null || v === undefined ? '  -  ' : (v * 100).toFixed(1).padStart(5) + '%');

console.log(`\n==================== BENCHMARK REPORT: ${tag} ====================`);
console.log('Track                  Cat       RawF1  RawMel RH-L2  Harm4  Chord  Beat   BPM(true)    QtF1   Maq');
console.log('-'.repeat(104));
for (const r of rows) {
  if (r.error) { console.log(`${r.id.padEnd(22)} ${r.cat.padEnd(9)} ERROR: ${r.error}`); continue; }
  const bpmStr = r.trueBpm ? `${String(r.bpm ?? '-').padStart(3)}(${Math.round(r.trueBpm)})`.padEnd(10) + (r.bpmOk ? '✓' : r.bpmHalfDouble ? '×2' : '✗') : '    -       ';
  const maqStr = r.maqamOk === null ? '-' : (r.maqamOk ? '✓' : '✗') + (r.accMode ? '/' + r.accMode[0] : '');
  console.log(
    `${r.id.padEnd(22)} ${r.cat.padEnd(9)} ${fmt(r.rawF1)} ${fmt(r.rawMelPcR)} ${fmt(r.rhMel2)} ${fmt(r.harm4)} ${fmt(r.chordAcc)} ${fmt(r.beatF1)}  ${bpmStr.padEnd(12)} ${fmt(r.qtF1)} ${maqStr}` +
    (r.pipeErr ? `  [PIPE ERR: ${r.pipeErr}]` : '')
  );
}

const cats = [...new Set(rows.map((r) => r.cat))];
console.log('\n--- By Category ---');
const byCat = {};
for (const c of cats) {
  const sub = rows.filter((r) => r.cat === c && !r.error);
  byCat[c] = {
    n: sub.length,
    rawF1: avg(sub.map((r) => r.rawF1)),
    rawMel: avg(sub.map((r) => r.rawMelPcR)),
    rhMel2: avg(sub.map((r) => r.rhMel2)),
    harm4: avg(sub.map((r) => r.harm4)),
    chordAcc: avg(sub.map((r) => r.chordAcc)),
    beatF1: avg(sub.map((r) => r.beatF1)),
    bpmOk: avg(sub.map((r) => (r.bpmOk === null ? null : r.bpmOk ? 1 : 0))),
    qtF1: avg(sub.map((r) => r.qtF1)),
    maqamOk: avg(sub.map((r) => (r.maqamOk === null ? null : r.maqamOk ? 1 : 0))),
  };
  const s = byCat[c];
  console.log(`${c.padEnd(12)} n=${s.n} | RawF1=${fmt(s.rawF1)} RawMel=${fmt(s.rawMel)} RH-L2=${fmt(s.rhMel2)} Harm4=${fmt(s.harm4)} Chord=${fmt(s.chordAcc)} Beat=${fmt(s.beatF1)} BPM=${fmt(s.bpmOk)} QtF1=${fmt(s.qtF1)} Maq=${fmt(s.maqamOk)}`);
}

const valid = rows.filter((r) => !r.error);
const overall = {
  tag,
  tracks: valid.length,
  rawF1: avg(valid.map((r) => r.rawF1)),
  rawMel: avg(valid.map((r) => r.rawMelPcR)),
  rhMel2: avg(valid.map((r) => r.rhMel2)),
  harm4: avg(valid.map((r) => r.harm4)),
  chordAcc: avg(valid.map((r) => r.chordAcc)),
  beatF1: avg(valid.map((r) => r.beatF1)),
  bpmOk: avg(valid.map((r) => (r.bpmOk === null ? null : r.bpmOk ? 1 : 0))),
  qtF1: avg(valid.map((r) => r.qtF1)),
  maqamOk: avg(valid.map((r) => (r.maqamOk === null ? null : r.maqamOk ? 1 : 0))),
  playableRate: avg(valid.map((r) => (r.playable ? 1 : 0))),
  xmlOkRate: avg(valid.map((r) => (r.xmlOk ? 1 : 0))),
};
// Single composite hill-climbing score (0..100)
const compParts = [overall.rawF1, overall.rhMel2, overall.harm4, overall.chordAcc, overall.beatF1, overall.bpmOk, overall.qtF1].filter((x) => x !== null);
overall.composite = compParts.length ? compParts.reduce((a, b) => a + b, 0) / compParts.length : 0;

console.log('\n--- OVERALL ---');
console.log(`RawF1=${fmt(overall.rawF1)} | RH-Mel(L2)=${fmt(overall.rhMel2)} | Harm(L4)=${fmt(overall.harm4)} | Chord=${fmt(overall.chordAcc)} | Beat=${fmt(overall.beatF1)} | BPM=${fmt(overall.bpmOk)} | QtF1=${fmt(overall.qtF1)} | Playable=${fmt(overall.playableRate)} | XML=${fmt(overall.xmlOkRate)}`);
console.log(`>>> COMPOSITE SCORE: ${(overall.composite * 100).toFixed(2)}% <<<\n`);

fs.writeFileSync(path.join(dir, '_summary.json'), JSON.stringify({ overall, byCat, rows }, null, 2));
