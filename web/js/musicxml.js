// MusicXML reader (score-partwise, uncompressed .musicxml/.xml) and writer.
// The writer produces a two-staff piano part with voices, ties, rests, fingering
// and tempo, which OpenSheetMusicDisplay engraves.

import { makeScore, measureStart, measureCount, EPS, beatOf, barLen, barTime, keyAt } from './score.js';
import { spell, splitDuration } from './music.js';
import { fromQ24 } from './maqam.js';

const STEP_PC = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };

// ---------------- reading ----------------
export function readMusicXML(text, { DOMParserImpl } = {}) {
  const Parser = DOMParserImpl ?? globalThis.DOMParser;
  const doc = new Parser().parseFromString(text, 'application/xml');
  const q = (el, sel) => el.getElementsByTagName(sel);
  const first = (el, sel) => q(el, sel)[0];
  const txt = (el, sel, def = null) => { const e = el && first(el, sel); return e ? e.textContent.trim() : def; };
  const root = doc.documentElement;
  if (!root || root.nodeName === 'parsererror' || q(doc, 'parsererror').length) throw new Error('Could not parse MusicXML');
  if (root.nodeName === 'score-timewise') throw new Error('Timewise MusicXML is not supported; export as partwise');

  const title = txt(root, 'work-title') || txt(root, 'movement-title') || 'Imported score';
  let composer = '';
  for (const c of Array.from(q(root, 'creator'))) if (c.getAttribute('type') === 'composer') composer = c.textContent.trim();
  const partNames = {};
  for (const sp of Array.from(q(root, 'score-part'))) partNames[sp.getAttribute('id')] = txt(sp, 'part-name', sp.getAttribute('id'));

  let tempo = null, fifths = null, mode = 'major', time = null, pickup = 0;
  const meterChanges = [], keyChanges = [];
  const parts = [], barlist = [];
  for (const part of Array.from(q(root, 'part'))) {
    const pid = part.getAttribute('id');
    let divisions = 1, t = 0, lastStart = 0, staves = 1;
    const notes = [];
    const openTies = new Map();
    const measures = Array.from(part.childNodes).filter((n) => n.nodeName === 'measure');
    measures.forEach((meas, mi) => {
      const mStart = t;
      let maxT = t;
      for (const el of Array.from(meas.childNodes)) {
        if (el.nodeType !== 1) continue;
        if (el.nodeName === 'attributes') {
          const dv = txt(el, 'divisions'); if (dv) divisions = parseFloat(dv);
          const st = txt(el, 'staves'); if (st) staves = parseInt(st, 10);
          const k = first(el, 'key');
          if (k && fifths === null) { fifths = parseInt(txt(k, 'fifths', '0'), 10); mode = txt(k, 'mode', 'major'); }
          else if (k && parts.length === 0 && mi > 0) keyChanges.push({ at: mStart, fifths: parseInt(txt(k, 'fifths', '0'), 10) });
          const tm = first(el, 'time');
          // beats can be compound ("3+2"); sum the parts
          const beatsOf = (x) => String(x).split('+').reduce((a, b) => a + (parseInt(b, 10) || 0), 0) || 4;
          if (tm && !time) time = [beatsOf(txt(tm, 'beats', '4')), parseInt(txt(tm, 'beat-type', '4'), 10)];
          else if (tm && parts.length === 0 && mi > 0) meterChanges.push({ at: mStart, time: [beatsOf(txt(tm, 'beats', '4')), parseInt(txt(tm, 'beat-type', '4'), 10)] });
        } else if (el.nodeName === 'direction' || el.nodeName === 'sound') {
          const snd = el.nodeName === 'sound' ? el : first(el, 'sound');
          if (snd && snd.getAttribute('tempo') && tempo === null) tempo = parseFloat(snd.getAttribute('tempo'));
          const pm = txt(el, 'per-minute');
          if (pm && tempo === null && !isNaN(parseFloat(pm))) tempo = parseFloat(pm);
        } else if (el.nodeName === 'backup') {
          t -= parseFloat(txt(el, 'duration', '0')) / divisions;
        } else if (el.nodeName === 'forward') {
          t += parseFloat(txt(el, 'duration', '0')) / divisions; maxT = Math.max(maxT, t);
        } else if (el.nodeName === 'note') {
          if (first(el, 'grace') || first(el, 'cue')) continue;
          const isChord = !!first(el, 'chord');
          const dur = parseFloat(txt(el, 'duration', '0')) / divisions;
          const start = isChord ? lastStart : t;
          if (!isChord) { lastStart = t; t += dur; maxT = Math.max(maxT, t); }
          const pitch = first(el, 'pitch');
          if (!pitch) continue;
          // alter may be fractional (E half-flat = -0.5): keep it as key + cents
          const { midi, cents } = fromQ24(((parseInt(txt(pitch, 'octave'), 10) + 1) * 12 + STEP_PC[txt(pitch, 'step')]) * 2 + Math.round(parseFloat(txt(pitch, 'alter', '0')) * 2));
          const staff = parseInt(txt(el, 'staff', '1'), 10);
          const ties = Array.from(q(el, 'tie')).map((x) => x.getAttribute('type'));
          const fing = txt(el, 'fingering');
          const key = midi + ':' + cents + ':' + staff;
          if (ties.includes('stop') && openTies.has(key)) {
            const n = openTies.get(key);
            n.dur = start + dur - n.start;
            if (!ties.includes('start')) openTies.delete(key);
            continue;
          }
          const n = { midi, start, dur, staff, finger: fing ? parseInt(fing, 10) || undefined : undefined };
          if (cents) n.cents = cents;
          notes.push(n);
          if (ties.includes('start')) openTies.set(key, n);
        }
      }
      t = Math.max(maxT, t);
      if (parts.length === 0) barlist.push({ start: mStart, len: Math.max(0.25, t - mStart), time: [...(meterChanges.length ? meterChanges[meterChanges.length - 1].time : time ?? [4, 4])] });
      // anacrusis: first measure shorter than the time signature
      if (mi === 0 && time && meas.getAttribute('implicit') === 'yes') pickup = t - mStart;
      else if (mi === 0 && time) {
        const full = (time[0] * 4) / time[1];
        if (t - mStart < full - EPS && t - mStart > EPS) pickup = t - mStart;
      }
    });
    parts.push({ id: pid, name: partNames[pid] ?? pid, staves, notes });
  }

  // Assemble the playable score: a 2-staff part maps staff 1 -> R, staff 2 -> L.
  // Several parts or one staff: split by pitch around middle C.
  const pianoPart = parts.find((p) => p.staves >= 2);
  let notes;
  if (pianoPart && parts.length === 1) notes = pianoPart.notes.map((n) => ({ ...n, hand: n.staff === 1 ? 'R' : 'L' }));
  else notes = parts.flatMap((p) => p.notes).map((n) => ({ ...n, hand: n.midi >= 60 ? 'R' : 'L' }));
  for (const n of notes) delete n.staff;
  const score = makeScore({
    title, composer, source: 'musicxml', tempo: tempo ?? 90, time: time ?? [4, 4], fifths: fifths ?? 0, mode: mode === 'minor' ? 'minor' : 'major', pickup, notes,
    meters: meterChanges, keys: keyChanges, barlist,
  });
  return { score, parts };
}

// ---------------- writing ----------------
const DIV = 24; // divisions per quarter: 32nds (3) and eighth triplets (8) are integers

const TRIP = '<time-modification><actual-notes>3</actual-notes><normal-notes>2</normal-notes></time-modification>';
// bracket a triplet group: opens on the group's first third, closes on its last
function tupletMark(pos, dur) {
  const unit = dur > 0.5 ? 2 : 1, a = pos / unit, b = (pos + dur) / unit, near = (x) => Math.abs(x - Math.round(x)) < 0.02;
  return (near(a) ? '<tuplet type="start" bracket="no"/>' : '') + (near(b) ? '<tuplet type="stop"/>' : '');
}

function assignVoices(notes) {
  // group chord members (same start & duration), then greedy into <= 2 voices
  const groups = [];
  for (const n of [...notes].sort((a, b) => a.start - b.start || b.dur - a.dur || a.midi - b.midi)) {
    const g = groups.find((x) => Math.abs(x.start - n.start) < EPS && Math.abs(x.dur - n.dur) < EPS);
    if (g) g.notes.push(n); else groups.push({ start: n.start, dur: n.dur, notes: [n] });
  }
  groups.sort((a, b) => a.start - b.start || b.dur - a.dur);
  const voices = [[], []];
  const end = [0, 0];
  for (const g of groups) {
    if (g.start >= end[0] - EPS) { voices[0].push(g); end[0] = g.start + g.dur; }
    else if (g.start >= end[1] - EPS) { voices[1].push(g); end[1] = g.start + g.dur; }
    else {
      // too much polyphony: shorten the voice-1 note that overlaps
      const last = voices[0][voices[0].length - 1];
      last.dur = Math.max(1 / 8, g.start - last.start);
      for (const n of last.notes) n._dur = last.dur;
      voices[0].push(g); end[0] = g.start + g.dur;
    }
  }
  return voices.filter((v, i) => i === 0 || v.length);
}

const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

export function writeMusicXML(score, { title = score.title, firstNumber = null } = {}) {
  const nMeas = Math.max(1, measureCount(score));
  const staffs = { R: 1, L: 2 };
  const voicesByStaff = {};
  for (const h of ['R', 'L']) voicesByStaff[h] = assignVoices(score.notes.filter((n) => n.hand === h).map((n) => ({ ...n })));
  const clefFor = (h) => {
    const ms = score.notes.filter((n) => n.hand === h).map((n) => n.midi).sort((a, b) => a - b);
    const med = ms.length ? ms[ms.length >> 1] : h === 'R' ? 72 : 48;
    if (h === 'R') return med < 55 ? ['F', 4] : ['G', 2];
    return med >= 62 ? ['G', 2] : ['F', 4];
  };
  const out = [];
  out.push('<?xml version="1.0" encoding="UTF-8"?>');
  out.push('<!DOCTYPE score-partwise PUBLIC "-//Recordare//DTD MusicXML 4.0 Partwise//EN" "http://www.musicxml.org/dtds/partwise.dtd">');
  out.push('<score-partwise version="4.0">');
  out.push(`<work><work-title>${esc(title)}</work-title></work>`);
  if (score.composer) out.push(`<identification><creator type="composer">${esc(score.composer)}</creator></identification>`);
  out.push('<part-list><score-part id="P1"><part-name>Piano</part-name></score-part></part-list>');
  out.push('<part id="P1">');
  let prevTime = null, prevKey = null;
  for (let m = 0; m < nMeas; m++) {
    const ms = measureStart(score, m);
    const mlen = barLen(score, m);
    const me = ms + mlen;
    const tsig = barTime(score, m), beat = beatOf(tsig);
    const fifthsHere = keyAt(score, ms);
    const num = firstNumber !== null ? firstNumber + m : score.pickup > EPS ? m : m + 1;
    out.push(`<measure number="${num}"${m === 0 && score.pickup > EPS ? ' implicit="yes"' : ''}>`);
    if (m > 0 && (String(tsig) !== String(prevTime) || fifthsHere !== prevKey)) {
      out.push(`<attributes>${fifthsHere !== prevKey ? `<key><fifths>${fifthsHere}</fifths></key>` : ''}${String(tsig) !== String(prevTime) ? `<time><beats>${tsig[0]}</beats><beat-type>${tsig[1]}</beat-type></time>` : ''}</attributes>`);
    }
    prevTime = tsig; prevKey = fifthsHere;
    if (m === 0) {
      const [c1, l1] = clefFor('R'), [c2, l2] = clefFor('L');
      out.push(`<attributes><divisions>${DIV}</divisions><key><fifths>${score.fifths}</fifths><mode>${score.mode}</mode></key><time><beats>${score.time[0]}</beats><beat-type>${score.time[1]}</beat-type></time><staves>2</staves><clef number="1"><sign>${c1}</sign><line>${l1}</line></clef><clef number="2"><sign>${c2}</sign><line>${l2}</line></clef></attributes>`);
      out.push(`<direction placement="above"><direction-type><metronome><beat-unit>quarter</beat-unit><per-minute>${Math.round(score.tempo)}</per-minute></metronome></direction-type><sound tempo="${Math.round(score.tempo)}"/></direction>`);
    }
    let first = true;
    for (const h of ['R', 'L']) {
      voicesByStaff[h].forEach((voice, vi) => {
        const vnum = h === 'R' ? vi + 1 : vi + 5;
        const inMeas = voice.filter((g) => g.start < me - EPS && g.start + g.dur > ms + EPS);
        if (vi > 0 && !inMeas.length) return;
        if (!first) out.push(`<backup><duration>${Math.round(mlen * DIV)}</duration></backup>`);
        first = false;
        let t = ms;
        const rest = (len, hidden) => {
          for (const piece of splitDuration(len, t - ms, beat)) {
            const whole = Math.abs(len - mlen) < EPS;
            out.push(`<note${hidden ? ' print-object="no"' : ''}><rest${whole ? ' measure="yes"' : ''}/><duration>${Math.round(piece.dur * DIV)}</duration><voice>${vnum}</voice>${whole ? '' : `<type>${piece.type}</type>${'<dot/>'.repeat(piece.dots)}${piece.trip ? TRIP : ''}`}<staff>${staffs[h]}</staff></note>`);
            if (whole) break;
            t += piece.dur;
          }
          t = Math.max(t, ms) ;
        };
        for (const g of inMeas) {
          const gs = Math.max(g.start, ms), ge = Math.min(g.start + g.dur, me);
          if (gs > t + EPS) { const len = gs - t; rest(len, vi > 0); t = gs; }
          const pieces = splitDuration(ge - gs, gs - ms, beat);
          let pt = gs;
          pieces.forEach((piece, pi) => {
            const tieStart = pi < pieces.length - 1 || g.start + g.dur > me + EPS;
            const tieStop = pi > 0 || g.start < ms - EPS;
            g.notes.forEach((n, ni) => {
              const sp = spell(n.midi, n.cents ? 0 : fifthsHere), qt = n.cents ? n.cents / 100 : 0;
              if (qt) sp.alter += qt;
              const acc = qt ? `<accidental>${{ '-0.5': 'quarter-flat', 0.5: 'quarter-sharp', '-1.5': 'three-quarters-flat', 1.5: 'three-quarters-sharp' }[sp.alter] ?? 'natural'}</accidental>` : '';
              const ties = (tieStop ? '<tie type="stop"/>' : '') + (tieStart ? '<tie type="start"/>' : '');
              const tied = (tieStop ? '<tied type="stop"/>' : '') + (tieStart ? '<tied type="start"/>' : '');
              const fing = n.finger && pi === 0 && !tieStop ? `<technical><fingering>${n.finger}</fingering></technical>` : '';
              const tup = piece.trip && !ni ? tupletMark(pt - ms, piece.dur) : '';
              const notations = tied || fing || tup ? `<notations>${tied}${tup}${fing}</notations>` : '';
              out.push(`<note>${ni ? '<chord/>' : ''}<pitch><step>${sp.step}</step>${sp.alter ? `<alter>${sp.alter}</alter>` : ''}<octave>${sp.octave}</octave></pitch><duration>${Math.round(piece.dur * DIV)}</duration>${ties}<voice>${vnum}</voice><type>${piece.type}</type>${'<dot/>'.repeat(piece.dots)}${acc}${piece.trip ? TRIP : ''}<staff>${staffs[h]}</staff>${notations}</note>`);
            });
            pt += piece.dur;
          });
          t = ge;
        }
        if (t < me - EPS) {
          if (t <= ms + EPS && vi === 0) { t = ms; rest(mlen, false); }
          else rest(me - t, vi > 0);
        }
      });
    }
    if (m === nMeas - 1) out.push('<barline location="right"><bar-style>light-heavy</bar-style></barline>');
    out.push('</measure>');
  }
  out.push('</part></score-partwise>');
  return out.join('\n');
}
