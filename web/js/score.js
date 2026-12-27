// The internal score model. Everything (library pieces, MusicXML, MIDI, audio
// transcriptions, arrangements) is converted to this before practice.
//
// Score {
//   id, title, composer, source, level?,
//   tempo: quarter notes per minute,
//   time: [num, den], fifths: key signature, mode: 'major'|'minor',
//   pickup: length of an anacrusis in quarter notes (0 = none),
//   meters: [{ at, time: [num, den] }]  time-signature changes after the start (qn),
//   keys:   [{ at, fifths }]            key-signature changes after the start (qn),
//   notes: [{ midi, start, dur, hand: 'R'|'L', finger?, vel? }]   (start/dur in quarter notes)
// }

import { uid } from './music.js';

export const EPS = 1e-4;

export function makeScore(fields) {
  return {
    id: fields.id ?? uid(),
    title: fields.title ?? 'Untitled',
    composer: fields.composer ?? '',
    source: fields.source ?? 'manual',
    tempo: fields.tempo ?? 90,
    time: fields.time ?? [4, 4],
    fifths: fields.fifths ?? 0,
    mode: fields.mode ?? 'major',
    pickup: fields.pickup ?? 0,
    meters: (fields.meters ?? []).map((x) => ({ at: x.at, time: [...x.time] })).sort((a, b) => a.at - b.at),
    keys: (fields.keys ?? []).map((x) => ({ ...x })).sort((a, b) => a.at - b.at),
    level: fields.level ?? null,
    notes: (fields.notes ?? []).map((n) => ({ ...n })).sort((a, b) => a.start - b.start || a.midi - b.midi),
    ...(fields.barlist ? { barlist: fields.barlist } : {}), // exact bars of an engraved source
    ...(fields.xml ? { xml: fields.xml } : {}), // the source engraving itself
    meta: fields.meta ?? {},
  };
}

// ---------------------------------------------------------------- bars
// A score may change time signature from bar to bar (common in Arabic and other
// music with free-rhythm passages written as one long bar). Bars are derived from
// `time`, `pickup` and `meters`, and cached per score.
export const lenOf = (time) => (time[0] * 4) / time[1];
export const beatOf = (time) => (time[1] === 8 && time[0] % 3 === 0 && time[0] <= 12 ? 1.5 : 4 / time[1]);
export const beatLen = (s, m = null) => beatOf(m === null ? s.time : barTime(s, m));
export const measureLen = (s, m = null) => (m === null ? lenOf(s.time) : barLen(s, m));

export function scoreEnd(s) {
  return s.notes.reduce((e, n) => Math.max(e, n.start + n.dur), 0);
}

const barCache = new WeakMap();
export function bars(s) {
  if (s.barlist?.length) return s.barlist;
  const end = Math.max(scoreEnd(s), 0.01);
  const key = `${end}|${s.pickup}|${s.time}|${JSON.stringify(s.meters ?? [])}`;
  const hit = barCache.get(s);
  if (hit && hit.key === key) return hit.bars;
  const changes = (s.meters ?? []).filter((x) => x.at > EPS).sort((a, b) => a.at - b.at);
  const out = [];
  let cur = s.time, t = 0, ci = 0;
  if (s.pickup > EPS) { out.push({ start: 0, len: s.pickup, time: cur }); t = s.pickup; }
  while (t < end - EPS || out.length === 0) {
    while (ci < changes.length && changes[ci].at <= t + EPS) cur = changes[ci++].time;
    let len = lenOf(cur);
    // a change that falls inside a bar ends that bar early (keeps files with odd placements consistent)
    if (ci < changes.length && changes[ci].at < t + len - EPS) len = changes[ci].at - t;
    out.push({ start: t, len, time: cur });
    t += len;
    if (out.length > 20000) break;
  }
  barCache.set(s, { key, bars: out });
  return out;
}
export const barLen = (s, m) => { const b = bars(s); return (b[m] ?? b[b.length - 1]).len; };
export const barTime = (s, m) => { const b = bars(s); return (b[m] ?? b[b.length - 1]).time; };

export function measureIndex(s, t) {
  const b = bars(s);
  const last = b[b.length - 1];
  if (t >= last.start + last.len - EPS) return b.length - 1 + Math.floor((t - last.start + EPS) / last.len);
  let lo = 0, hi = b.length - 1;
  while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (b[mid].start <= t + EPS) lo = mid; else hi = mid - 1; }
  return lo;
}

export function measureStart(s, m) {
  const b = bars(s);
  if (m < b.length) return b[Math.max(0, m)].start;
  const last = b[b.length - 1];
  return last.start + (m - b.length + 1) * last.len;
}

export function measureCount(s) {
  const end = scoreEnd(s);
  return measureIndex(s, Math.max(0, end - 0.01)) + 1;
}

// key signature in force at time t
export function keyAt(s, t) {
  let f = s.fifths;
  for (const k of s.keys ?? []) if (k.at <= t + EPS) f = k.fifths;
  return f;
}

// Group notes into "events": everything that starts together (a chord across hands).
export function events(s, { hands = 'both', from = 0, to = Infinity } = {}) {
  const ns = s.notes.filter((n) => (hands === 'both' || n.hand === hands) && n.start >= from - EPS && n.start < to - EPS);
  const out = [];
  for (const n of ns) {
    const last = out[out.length - 1];
    if (last && Math.abs(last.t - n.start) < 0.02) last.notes.push(n);
    else out.push({ t: n.start, notes: [n] });
  }
  for (const e of out) {
    e.pitches = [...new Set(e.notes.map((n) => n.midi))].sort((a, b) => a - b);
    e.measure = measureIndex(s, e.t);
    e.index = out.indexOf(e);
  }
  return out;
}

export const qnToSec = (s, qn, tempo = s.tempo) => (qn * 60) / tempo;
export const secToQn = (s, sec, tempo = s.tempo) => (sec * tempo) / 60;

export function cloneScore(s, patch = {}) {
  return makeScore({ ...JSON.parse(JSON.stringify(s)), id: uid(), ...patch });
}

export function transpose(s, semis) {
  return { ...s, notes: s.notes.map((n) => ({ ...n, midi: n.midi + semis })) };
}

// Compact text notation used for the built-in library:
//   "E4 E4 F4 G4 | G4/2 r/2 | [C4 E4 G4]/4"  token = pitch[/duration in qn], r = rest, [..] = chord
// Bar lines are only for readability (checked against the time signature if given).
export function parseVoice(text, { hand = 'R', start = 0, fingers = null } = {}) {
  const notes = [];
  let t = start;
  const toks = text.replace(/\[/g, ' [').replace(/\]/g, '] ').split(/\s+/).filter(Boolean);
  let chord = null;
  for (let tok of toks) {
    if (tok === '|') continue;
    if (tok.startsWith('[')) { chord = []; tok = tok.slice(1); if (!tok) continue; }
    if (chord && tok.startsWith(']')) {
      const dur = tok.length > 1 && tok[1] === '/' ? evalDur(tok.slice(2)) : 1;
      for (const m of chord) notes.push({ midi: m, start: t, dur, hand });
      t += dur; chord = null; continue;
    }
    const [p, d] = tok.split('/');
    const dur = d ? evalDur(d) : 1;
    if (chord) { chord.push(pitchOf(p)); continue; }
    if (p === 'r') { t += dur; continue; }
    notes.push({ midi: pitchOf(p), start: t, dur, hand });
    t += dur;
  }
  if (fingers) fingers.forEach((f, i) => { if (notes[i] && f) notes[i].finger = f; });
  return notes;
}
function evalDur(d) { return d.includes('.') || !d.includes(':') ? parseFloat(d) : d.split(':').reduce((a, b) => a / b); }
function pitchOf(p) {
  const m = /^([A-G])(#|b)?(-?\d)$/.exec(p);
  if (!m) throw new Error('bad pitch ' + p);
  const pc = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 }[m[1]] + (m[2] === '#' ? 1 : m[2] === 'b' ? -1 : 0);
  return (parseInt(m[3], 10) + 1) * 12 + pc;
}
