// Standard MIDI File reader/writer (format 0 and 1).

import { fromQ24 } from './maqam.js';

export function parseMidi(buffer) {
  const d = new DataView(buffer instanceof ArrayBuffer ? buffer : buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength));
  let p = 0;
  const str = (n) => { let s = ''; for (let i = 0; i < n; i++) s += String.fromCharCode(d.getUint8(p + i)); p += n; return s; };
  const u32 = () => { const v = d.getUint32(p); p += 4; return v; };
  const u16 = () => { const v = d.getUint16(p); p += 2; return v; };
  if (str(4) !== 'MThd') throw new Error('Not a MIDI file');
  const hlen = u32();
  const format = u16(), ntrk = u16(), division = u16();
  p = 8 + hlen;
  if (division & 0x8000) throw new Error('SMPTE time division is not supported');
  const ppq = division;
  const tracks = [], tempos = [], timeSigs = [], keySigs = [];
  // pitch bend per channel: Arabic MIDI files spell quarter tones this way
  const bends = Array.from({ length: 16 }, () => []), range = new Array(16).fill(2), rpn = new Array(16).fill(-1);
  for (let t = 0; t < ntrk && p < d.byteLength; t++) {
    const id = str(4); const len = u32(); const end = p + len;
    if (id !== 'MTrk') { p = end; continue; }
    let tick = 0, status = 0;
    const open = new Map();
    const tr = { name: '', notes: [], program: 0, channel: null };
    const vlq = () => { let v = 0, b; do { b = d.getUint8(p++); v = (v << 7) | (b & 0x7f); } while (b & 0x80); return v; };
    while (p < end) {
      tick += vlq();
      let b = d.getUint8(p);
      if (b & 0x80) { status = b; p++; } else if (status === 0) { p++; continue; }
      const type = status & 0xf0, ch = status & 0x0f;
      if (status === 0xff) {
        const mt = d.getUint8(p++); const ml = vlq(); const mp = p;
        if (mt === 0x03) { let s = ''; for (let i = 0; i < ml; i++) s += String.fromCharCode(d.getUint8(mp + i)); tr.name = s; }
        else if (mt === 0x51) tempos.push({ tick, usPerQ: (d.getUint8(mp) << 16) | (d.getUint8(mp + 1) << 8) | d.getUint8(mp + 2) });
        else if (mt === 0x58) timeSigs.push({ tick, num: d.getUint8(mp), den: 1 << d.getUint8(mp + 1) });
        else if (mt === 0x59) keySigs.push({ tick, fifths: d.getInt8(mp), minor: d.getUint8(mp + 1) === 1 });
        p = mp + ml;
        if (mt === 0x2f) break;
      } else if (status === 0xf0 || status === 0xf7) { const l = vlq(); p += l; }
      else if (type === 0x90 || type === 0x80) {
        const note = d.getUint8(p++), vel = d.getUint8(p++);
        const key = ch * 128 + note;
        if (type === 0x90 && vel > 0) {
          if (!open.has(key)) open.set(key, []);
          open.get(key).push({ tick, vel });
        } else {
          const st = open.get(key)?.shift();
          if (st && ch !== 9) tr.notes.push({ midi: note, startTick: st.tick, durTick: Math.max(1, tick - st.tick), vel: st.vel, channel: ch });
        }
        if (tr.channel === null && ch !== 9) tr.channel = ch;
      } else if (type === 0xc0) { tr.program = d.getUint8(p++); }
      else if (type === 0xe0) { const v = d.getUint8(p) | (d.getUint8(p + 1) << 7); p += 2; bends[ch].push({ tick, cents: ((v - 8192) / 8192) * range[ch] * 100 }); }
      else if (type === 0xb0) { const cc = d.getUint8(p), v = d.getUint8(p + 1); p += 2; if (cc === 101) rpn[ch] = v << 7; else if (cc === 100) rpn[ch] = (rpn[ch] & ~127) | v; else if (cc === 6 && rpn[ch] === 0) range[ch] = v; }
      else if (type === 0xd0) p += 1;
      else p += 2;
    }
    p = end;
    if (tr.notes.length) tracks.push(tr);
  }
  for (const b of bends) b.sort((x, y) => x.tick - y.tick);
  for (const tr of tracks) for (const n of tr.notes) { // the bend in force a third of the way in, past any scoop
    const at = n.startTick + n.durTick / 3; let c = 0; for (const b of bends[n.channel]) { if (b.tick > at) break; c = b.cents; }
    if (Math.abs(c) >= 25) { const q = Math.round((n.midi * 100 + c) / 50), up = fromQ24(q); n.midi = up.midi; if (up.cents) { n.cents = up.cents; n.raw = Math.round(c); } }
  }
  if (!tempos.length) tempos.push({ tick: 0, usPerQ: 500000 });
  tempos.sort((a, b) => a.tick - b.tick);
  return { format, ppq, tracks, tempos, timeSigs, keySigs };
}

// Tick -> seconds with a tempo map.
export function tickToSec(midi, tick) {
  let sec = 0, last = 0, us = midi.tempos[0].usPerQ;
  for (const t of midi.tempos) {
    if (t.tick > tick) break;
    sec += ((t.tick - last) / midi.ppq) * us / 1e6;
    last = t.tick; us = t.usPerQ;
  }
  return sec + ((tick - last) / midi.ppq) * us / 1e6;
}

// Write a score to a format-1 MIDI file (one track per hand).
export function writeMidi(score) {
  const ppq = 480;
  const bytes = [];
  const push = (...b) => bytes.push(...b);
  const u32 = (v) => [(v >>> 24) & 255, (v >>> 16) & 255, (v >>> 8) & 255, v & 255];
  const vlq = (v) => { const out = [v & 0x7f]; while ((v >>= 7)) out.unshift((v & 0x7f) | 0x80); return out; };
  const hands = ['R', 'L'];
  push(...[0x4d, 0x54, 0x68, 0x64], ...u32(6), 0, 1, 0, hands.length + 1, (ppq >> 8) & 255, ppq & 255);
  const track = (evs) => {
    evs.sort((a, b) => a.tick - b.tick || a.order - b.order);
    const body = [];
    let last = 0;
    for (const e of evs) { body.push(...vlq(e.tick - last), ...e.data); last = e.tick; }
    body.push(0, 0xff, 0x2f, 0);
    push(0x4d, 0x54, 0x72, 0x6b, ...u32(body.length), ...body);
  };
  const us = Math.round(60e6 / score.tempo);
  const den = Math.log2(score.time[1]);
  track([
    { tick: 0, order: 0, data: [0xff, 0x51, 3, (us >> 16) & 255, (us >> 8) & 255, us & 255] },
    { tick: 0, order: 0, data: [0xff, 0x58, 4, score.time[0], den, 24, 8] },
    { tick: 0, order: 0, data: [0xff, 0x59, 2, score.fifths & 255, score.mode === 'minor' ? 1 : 0] },
  ]);
  hands.forEach((h, i) => {
    const evs = [];
    const list = score.notes.filter((x) => (x.hand ?? 'R') === h);
    const hasMicro = list.some((n) => Math.abs(n.cents ?? 0) >= 25);
    const chStd = i, chMicro = i + 2; // separate channel so a bent note never detunes a simultaneous natural note
    if (hasMicro) {
      // RPN 0 (pitch bend sensitivity) = ±2 semitones on chMicro
      evs.push(
        { tick: 0, order: -4, data: [0xb0 | chMicro, 101, 0] },
        { tick: 0, order: -3, data: [0xb0 | chMicro, 100, 0] },
        { tick: 0, order: -2, data: [0xb0 | chMicro, 6, 2] },
        { tick: 0, order: -1, data: [0xb0 | chMicro, 38, 0] },
      );
    }
    for (const n of list) {
      const c = n.cents ?? 0, micro = Math.abs(c) >= 25, ch = micro ? chMicro : chStd;
      const on = Math.round(n.start * ppq), off = Math.max(on + 1, Math.round((n.start + n.dur) * ppq));
      if (micro) {
        const val = Math.max(0, Math.min(16383, Math.round(8192 + (c / 200) * 8192)));
        evs.push({ tick: on, order: 0.5, data: [0xe0 | ch, val & 0x7f, (val >> 7) & 0x7f] });
      }
      evs.push({ tick: on, order: 1, data: [0x90 | ch, n.midi, n.vel ?? 80] });
      evs.push({ tick: off, order: 0, data: [0x80 | ch, n.midi, 0] });
    }
    track(evs);
  });
  return new Uint8Array(bytes);
}
