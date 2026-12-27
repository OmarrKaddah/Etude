// Listening tutor: turns audio into note onsets and aligns them with the score.
//
// Three practice modes share one result format (per expected note: hit/missed with
// timing, plus wrong/extra notes):
//   • WaitFollower   – no clock. The score waits on the current chord until every
//                      expected key has been struck (score-informed: a key also counts
//                      when its own salience jumps at an attack, which rescues chord
//                      tones the blind multi-pitch step missed).
//   • TimedFollower  – metronome clock. Each expected note has a target time; onsets
//                      are matched to the nearest unmatched target with that pitch.
//   • FreeFollower   – no metronome, but timing still matters. Online alignment with a
//                      bounded look-ahead (an online DTW restricted to steps of 0..3
//                      events) plus a local tempo estimate from recent inter-onset
//                      intervals to judge rhythmic evenness.
// alignOffline() aligns a whole recording to the score (global DTW) for uploaded files.

import { PianoAnalyzer, OnsetTracker, LO } from './detector.js';
import { events as scoreEvents, qnToSec, measureIndex } from './score.js';
import { median } from './music.js';

// ------------------------------------------------------------------ audio pipeline
export class AudioPipeline {
  constructor({ sampleRate, fftSize = 8192, hop = null, calibration = {} }) {
    this.sr = sampleRate;
    this.n = fftSize;
    this.hop = hop ?? Math.round(sampleRate * 0.02);
    this.an = new PianoAnalyzer({ sampleRate, fftSize, a4: calibration.a4 ?? 440, B: calibration.B ?? 3e-4 });
    if (calibration.templates?.length) this.an.setTemplates(calibration.templates);
    this.tracker = new OnsetTracker({ analyzer: this.an, hopSec: this.hop / sampleRate });
    // the analysis window is centred n/2 samples before its end: report onset times
    // at the window's centre-ish point to compensate for the long window's latency
    this.latency = (fftSize * 0.35) / sampleRate;
  }
  process(frame, timeEnd) {
    const res = this.an.analyze(frame);
    const t = timeEnd - this.latency;
    const tr = this.tracker.push(res, t);
    const tracker = this.tracker;
    return { time: t, onsets: tr.onsets, active: tr.active, attack: tr.attack, sal: res.sal, amps: res.amps, energy: res.energy, thr: tr.thr, rising: (m) => tracker.risingFraction(m, res.white) };
  }
}

// Run a pipeline over a whole decoded buffer. Returns onset list and frame count.
export async function analyzeBuffer(samples, sampleRate, calibration, { onProgress, onFrame } = {}) {
  const pipe = new AudioPipeline({ sampleRate, calibration });
  const onsets = [];
  const total = Math.floor((samples.length - pipe.n) / pipe.hop);
  for (let i = 0, k = 0; i + pipe.n <= samples.length; i += pipe.hop, k++) {
    const r = pipe.process(samples.subarray(i, i + pipe.n), (i + pipe.n) / sampleRate);
    onsets.push(...r.onsets);
    onFrame?.(r);
    if (k % 200 === 0) { onProgress?.(k / total); await new Promise((res) => setTimeout(res, 0)); }
  }
  onProgress?.(1);
  return onsets;
}

// ------------------------------------------------------------------ certainty
// The ear reports a note as soon as it is plausible (o.sure = false) and again once it is
// certain. An expected note is taken at the first report. A mistake is only called on a
// certain one, and not even then if it is the usual ghost of something that should be
// sounding: an octave, a twelfth, two octaves. A tutor that cries wolf is worse than none.
const GHOST = new Set([12, 19, 24, 28, 31, 36]);
export function isDoubtful(o, sounding) {
  if (o.p === undefined) return false;
  if (!o.sure) return true;
  return o.p < 0.85 && sounding.some((p) => GHOST.has(Math.abs(o.midi - p)));
}

// ------------------------------------------------------------------ shared result
function makeResult(score, evs) {
  return {
    notes: evs.flatMap((e) => e.notes.map((n) => ({ note: n, event: e.index, midi: n.midi, hand: n.hand, measure: e.measure, status: 'pending', dev: null, time: null }))),
    wrong: [],
    events: evs,
    startedAt: null,
    endedAt: null,
  };
}

// ------------------------------------------------------------------ wait mode
export class WaitFollower {
  constructor(score, { hands = 'both', from = 0, to = Infinity, chordWindow = 0.45 } = {}) {
    this.score = score;
    this.evs = scoreEvents(score, { hands, from, to });
    this.res = makeResult(score, this.evs);
    this.i = 0;
    this.chordWindow = chordWindow;
    this.pendingHits = new Map(); // midi -> time
    this.firstHit = null;
    this.activatedAt = 0;
    this.baseline = null;
    this.recent = []; // recent onsets for re-strike suppression
    this.listeners = {};
  }
  on(ev, fn) { (this.listeners[ev] ??= []).push(fn); return this; }
  emit(ev, data) { for (const f of this.listeners[ev] ?? []) f(data); }
  get current() { return this.evs[this.i]; }
  get done() { return this.i >= this.evs.length; }

  push(frame) {
    if (this.done) return;
    const t = frame.time;
    if (this.res.startedAt === null && frame.onsets.length) this.res.startedAt = t;
    const ev = this.current;
    if (!this.baseline) { this.baseline = new Map(ev.pitches.map((p) => [p, (frame.sal?.[p - LO] ?? 0)])); this.activatedAt = t; }
    const prev = this.evs[this.i - 1];
    const near = [...ev.pitches, ...this.evs.slice(Math.max(0, this.i - 2), this.i).flatMap((e) => e.pitches)];
    for (const o of frame.onsets) {
      if (o.again && !ev.pitches.includes(o.midi) && t - (this.took?.get(o.midi) ?? -9) < 0.3) continue;
      if (ev.pitches.includes(o.midi) && !(o.again && t - (this.took?.get(o.midi) ?? -9) < 0.3)) { (this.took ??= new Map()).set(o.midi, t); if (!this.pendingHits.has(o.midi)) this.pendingHits.set(o.midi, t); }
      else if (isDoubtful(o, near)) { /* not certain enough to call a mistake */ }
      else if (prev && prev.pitches.includes(o.midi) && t - this.activatedAt < 0.25) { /* late re-trigger of previous chord */ }
      else if (ev.pitches.some((p) => Math.abs(p - o.midi) === 12) && o.strength < 1.2) { /* octave ambiguity, ignore */ }
      else if (this.evs.slice(Math.max(0, this.i - 3), this.i).some((e) => e.pitches.includes(o.midi)) && o.strength < 1.0) { /* ringing note resurfacing */ }
      else {
        const w = { played: o.midi, expected: ev.pitches, time: t, event: this.i, measure: ev.measure };
        this.res.wrong.push(w);
        this.emit('wrong', w);
      }
    }
    // score-informed rescue: expected key's salience jumps at an attack
    if (frame.attack && t - this.activatedAt > 0.12 && frame.rising) {
      for (const p of ev.pitches) {
        if (this.pendingHits.has(p)) continue;
        const s = (frame.sal?.[p - LO] ?? 0), b = this.baseline.get(p) ?? 0;
        if (s > Math.max(0.5, b * 1.6 + 0.25) && frame.rising(p) >= 0.6) this.pendingHits.set(p, t);
      }
    }
    if (this.pendingHits.size && this.firstHit === null) this.firstHit = t;
    const complete = ev.pitches.every((p) => this.pendingHits.has(p));
    if (complete) this.advance(t);
    else if (this.firstHit !== null && t - this.firstHit > this.chordWindow * 4) {
      // partial chord held long: keep waiting but tell the UI what is missing
      this.emit('missing', { event: this.i, missing: ev.pitches.filter((p) => !this.pendingHits.has(p)) });
      this.firstHit = t;
    }
  }

  advance(t) {
    const ev = this.current;
    for (const r of this.res.notes) if (r.event === this.i) { r.status = 'hit'; r.time = this.pendingHits.get(r.midi) ?? t; }
    this.emit('advance', { from: this.i, time: t, waited: t - this.activatedAt });
    this.i++;
    this.pendingHits.clear(); this.firstHit = null; this.baseline = null;
    if (this.done) { this.res.endedAt = t; this.emit('done', this.res); }
    void ev;
  }
  skip() { if (!this.done) { for (const r of this.res.notes) if (r.event === this.i) r.status = 'missed'; this.i++; this.pendingHits.clear(); this.baseline = null; if (this.done) this.emit('done', this.res); } }
}

// ------------------------------------------------------------------ metronome mode
export class TimedFollower {
  constructor(score, { hands = 'both', from = 0, to = Infinity, tempo = score.tempo, t0 = 0, window = null } = {}) {
    this.score = score;
    this.tempo = tempo;
    this.evs = scoreEvents(score, { hands, from, to });
    this.res = makeResult(score, this.evs);
    this.from = from;
    this.t0 = t0; // audio-clock time at which score position `from` sounds
    const beatSec = 60 / tempo;
    this.window = window ?? Math.min(0.3, Math.max(0.12, 0.45 * beatSec));
    for (const r of this.res.notes) r.target = t0 + qnToSec(score, r.note.start - from, tempo);
    this.listeners = {};
  }
  on(ev, fn) { (this.listeners[ev] ??= []).push(fn); return this; }
  emit(ev, data) { for (const f of this.listeners[ev] ?? []) f(data); }
  positionAt(t) { return this.from + ((t - this.t0) * this.tempo) / 60; }
  get done() { return this.res.notes.every((r) => r.status !== 'pending'); }

  push(frame) {
    const now = frame.time;
    for (const o of frame.onsets) {
      const t = o.time ?? now;
      let best = null;
      for (const r of this.res.notes) {
        if (r.status !== 'pending' || r.midi !== o.midi) continue;
        const d = t - r.target;
        if (Math.abs(d) <= this.window && (!best || Math.abs(d) < Math.abs(t - best.target))) best = r;
      }
      if (o.again && this.res.notes.some((r) => r.status === 'hit' && r.midi === o.midi && Math.abs(t - r.time) < 0.12)) continue;
      if (best) { best.status = 'hit'; best.dev = t - best.target; best.time = t; this.emit('hit', best); continue; }
      // ignore re-triggers of a note we just matched
      if (this.res.notes.some((r) => r.status === 'hit' && r.midi === o.midi && t - r.time < 0.2)) continue;
      if (isDoubtful(o, this.res.notes.filter((r) => Math.abs(t - r.target) < 1.2).map((r) => r.midi))) continue;
      // wrong note: report against the nearest pending target in time
      let near = null;
      for (const r of this.res.notes) if (r.status === 'pending' && Math.abs(t - r.target) <= this.window && (!near || Math.abs(t - r.target) < Math.abs(t - near.target))) near = r;
      const w = { played: o.midi, expected: near ? [near.midi] : [], time: t, measure: near ? near.measure : measureIndex(this.score, this.positionAt(t)), event: near?.event ?? null };
      this.res.wrong.push(w); this.emit('wrong', w);
    }
    for (const r of this.res.notes) if (r.status === 'pending' && now - r.target > this.window + 0.06) { r.status = 'missed'; this.emit('missed', r); }
    if (this.done && this.res.endedAt === null) { this.res.endedAt = now; this.emit('done', this.res); }
  }
}

// ------------------------------------------------------------------ free tempo mode
export class FreeFollower {
  constructor(score, { hands = 'both', from = 0, to = Infinity, lookahead = 3 } = {}) {
    this.score = score;
    this.evs = scoreEvents(score, { hands, from, to });
    this.res = makeResult(score, this.evs);
    this.i = 0;
    this.hits = new Map(); // event index -> Map(midi -> time)
    this.look = lookahead;
    this.eventTimes = []; // [{qn, sec}] for tempo
    this.listeners = {};
  }
  on(ev, fn) { (this.listeners[ev] ??= []).push(fn); return this; }
  emit(ev, data) { for (const f of this.listeners[ev] ?? []) f(data); }
  get done() { return this.i >= this.evs.length; }
  secPerQn() {
    const ts = this.eventTimes.slice(-8);
    const r = [];
    for (let k = 1; k < ts.length; k++) { const dq = ts[k].qn - ts[k - 1].qn; if (dq > 0.05) r.push((ts[k].sec - ts[k - 1].sec) / dq); }
    return r.length >= 2 ? median(r) : null;
  }
  complete(j, t) {
    const ev = this.evs[j];
    const hm = this.hits.get(j) ?? new Map();
    const tFirst = Math.min(...hm.values(), t);
    const spq = this.secPerQn();
    const last = this.eventTimes[this.eventTimes.length - 1];
    let rhythmDev = null;
    if (spq && last) {
      const expected = (ev.t - last.qn) * spq;
      rhythmDev = (tFirst - last.sec) - expected; // seconds early(-)/late(+)
    }
    for (const r of this.res.notes) if (r.event === j) {
      if (hm.has(r.midi)) { r.status = 'hit'; r.time = hm.get(r.midi); r.dev = rhythmDev; }
      else r.status = 'missed';
    }
    this.eventTimes.push({ qn: ev.t, sec: tFirst });
    this.emit('advance', { from: j, time: t, rhythmDev });
  }
  push(frame) {
    const t = frame.time;
    if (this.res.startedAt === null && frame.onsets.length) this.res.startedAt = t;
    for (const o of frame.onsets) {
      if (this.done) break;
      if (o.again && t - (this.took?.get(o.midi) ?? -9) < 0.3) continue;
      // candidate events: current .. current+lookahead, preferring the one whose
      // expected time (from the local tempo) is closest to the onset — a stray onset
      // must not drag the alignment several events ahead
      const spq = this.secPerQn();
      const last = this.eventTimes[this.eventTimes.length - 1];
      const expectAt = (j) => (spq && last ? last.sec + (this.evs[j].t - last.qn) * spq : null);
      let target = -1, bestErr = Infinity;
      for (let j = this.i; j < Math.min(this.evs.length, this.i + this.look + 1); j++) {
        const hm = this.hits.get(j);
        if (!this.evs[j].pitches.includes(o.midi) || (hm && hm.has(o.midi))) continue;
        const ex = expectAt(j);
        const err = ex === null ? j - this.i : Math.abs(t - ex) + 0.05 * (j - this.i);
        if (err < bestErr) { bestErr = err; target = j; }
        if (ex === null) break;
      }
      // a jump past the current event needs timing support
      if (target > this.i && spq) {
        const exCur = expectAt(this.i);
        if (exCur !== null && t < exCur + 0.5 * (expectAt(target) - exCur)) target = -1;
      }
      if (target < 0) {
        const prev = this.evs[this.i - 1];
        const cur = this.hits.get(this.i);
        if (cur && cur.has(o.midi)) continue; // re-trigger inside the current chord
        if (prev && prev.pitches.includes(o.midi) && t - (last?.sec ?? 0) < 0.35) continue;
        // a sustained note of an earlier event resurfacing
        if (this.evs.slice(Math.max(0, this.i - 3), this.i).some((e) => e.pitches.includes(o.midi) && e.notes.some((n) => n.dur >= 1.5)) && o.strength < 1.0) continue;
        const ev = this.evs[this.i];
        if (isDoubtful(o, this.evs.slice(Math.max(0, this.i - 2), this.i + 2).flatMap((e) => e.pitches))) continue;
        const w = { played: o.midi, expected: ev ? ev.pitches : [], time: t, event: this.i, measure: ev?.measure };
        this.res.wrong.push(w); this.emit('wrong', w); continue;
      }
      if (!(o.p === undefined || o.sure) && target > this.i) continue; // never skip ahead on a guess
      (this.took ??= new Map()).set(o.midi, t);
      // jumping ahead closes skipped events (missed notes)
      while (this.i < target) { this.complete(this.i, t); this.i++; }
      if (!this.hits.has(target)) this.hits.set(target, new Map());
      this.hits.get(target).set(o.midi, t);
      if (this.evs[target].pitches.every((p) => this.hits.get(target).has(p))) { this.complete(target, t); this.i = target + 1; }
    }
    if (this.done && this.res.endedAt === null) { this.res.endedAt = t; this.emit('done', this.res); }
  }
}

// ------------------------------------------------------------------ offline alignment
// Global alignment of score events with performed onset clusters (Needleman–Wunsch /
// DTW with gap penalties). Returns a result in the shared format, plus a tempo curve.
export function alignOffline(score, onsets, { hands = 'both', from = 0, to = Infinity, clusterSec = 0.07 } = {}) {
  const evs = scoreEvents(score, { hands, from, to });
  const res = makeResult(score, evs);
  const sorted = [...onsets].sort((a, b) => a.time - b.time);
  const clusters = [];
  for (const o of sorted) {
    const c = clusters[clusters.length - 1];
    if (c && o.time - c.t0 < clusterSec) c.notes.push(o); else clusters.push({ t0: o.time, notes: [o] });
  }
  const n = evs.length, m = clusters.length;
  const GAP_E = 0.9, GAP_C = 0.7;
  const match = (e, c) => {
    const P = new Set(e.pitches), C = new Set(c.notes.map((x) => x.midi));
    let inter = 0; for (const p of C) if (P.has(p)) inter++;
    if (!inter) return 2.5;
    return 1 - inter / (P.size + C.size - inter);
  };
  const D = Array.from({ length: n + 1 }, () => new Float64Array(m + 1));
  const B = Array.from({ length: n + 1 }, () => new Int8Array(m + 1));
  for (let i = 1; i <= n; i++) { D[i][0] = i * GAP_E; B[i][0] = 1; }
  for (let j = 1; j <= m; j++) { D[0][j] = j * GAP_C; B[0][j] = 2; }
  for (let i = 1; i <= n; i++) for (let j = 1; j <= m; j++) {
    const a = D[i - 1][j - 1] + match(evs[i - 1], clusters[j - 1]);
    const b = D[i - 1][j] + GAP_E;
    const c = D[i][j - 1] + GAP_C;
    if (a <= b && a <= c) { D[i][j] = a; B[i][j] = 0; } else if (b <= c) { D[i][j] = b; B[i][j] = 1; } else { D[i][j] = c; B[i][j] = 2; }
  }
  const pairs = [];
  let i = n, j = m;
  while (i > 0 || j > 0) {
    const s = B[i][j];
    if (i > 0 && j > 0 && s === 0) { pairs.unshift([i - 1, j - 1]); i--; j--; }
    else if (i > 0 && (j === 0 || s === 1)) { pairs.unshift([i - 1, null]); i--; }
    else { pairs.unshift([null, j - 1]); j--; }
  }
  // tempo map from matched pairs -> expected time for each event via local regression
  const matched = pairs.filter(([a, b]) => a !== null && b !== null).map(([a, b]) => ({ qn: evs[a].t, sec: clusters[b].t0 }));
  const localSpq = (qn) => {
    const near = matched.filter((x) => Math.abs(x.qn - qn) <= 4);
    if (near.length < 2) return 60 / score.tempo;
    const r = []; for (let k = 1; k < near.length; k++) { const dq = near[k].qn - near[k - 1].qn; if (dq > 0.05) r.push((near[k].sec - near[k - 1].sec) / dq); }
    return r.length ? median(r) : 60 / score.tempo;
  };
  // expected onset time from a local robust line fit sec = a + b·qn over ±4 qn of
  // matched events (one wrong match cannot shift the expectation for its neighbours)
  const expectedAt = (qn) => {
    const near = matched.filter((x) => Math.abs(x.qn - qn) <= 4 && Math.abs(x.qn - qn) > 1e-6);
    if (near.length < 3) return null;
    const b = localSpq(qn);
    const a = median(near.map((x) => x.sec - b * x.qn));
    return a + b * qn;
  };
  let lastMatch = null;
  for (const [a, b] of pairs) {
    if (a !== null && b !== null) {
      const e = evs[a], c = clusters[b];
      const played = new Map(c.notes.map((x) => [x.midi, x.time]));
      const expectedSec = expectedAt(e.t) ?? (lastMatch ? lastMatch.sec + (e.t - lastMatch.qn) * localSpq(e.t) : c.t0);
      for (const r of res.notes) if (r.event === a) {
        if (played.has(r.midi)) { r.status = 'hit'; r.time = played.get(r.midi); r.dev = played.get(r.midi) - expectedSec; }
        else r.status = 'missed';
      }
      for (const [p, tm] of played) if (!e.pitches.includes(p)) res.wrong.push({ played: p, expected: e.pitches, time: tm, event: a, measure: e.measure });
      lastMatch = { qn: e.t, sec: c.t0 };
    } else if (a !== null) {
      for (const r of res.notes) if (r.event === a) r.status = 'missed';
    } else {
      const c = clusters[b];
      const near = lastMatch ? evs.find((e) => e.t >= lastMatch.qn) : evs[0];
      for (const x of c.notes) res.wrong.push({ played: x.midi, expected: near ? near.pitches : [], time: x.time, event: near?.index ?? null, measure: near?.measure ?? 0, extra: true });
    }
  }
  res.startedAt = clusters[0]?.t0 ?? 0;
  res.endedAt = clusters[m - 1]?.t0 ?? 0;
  res.tempoCurve = matched.map((x) => ({ qn: x.qn, bpm: 60 / localSpq(x.qn) }));
  return res;
}
