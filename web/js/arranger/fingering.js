// Fingering by dynamic programming over a hand's event sequence.
//
// Cost model after Parncutt et al. (1997) and Hart, Bosch & Tsai (2000): each ordered
// finger pair (a<b) has practical / comfortable / relaxed distance ranges in semitones.
// Moving between consecutive events costs stretch + span penalties, plus penalties for
// weak fingers, thumb on black keys and thumb crossings. Chords are assigned fingers in
// pitch order (ascending fingers for the right hand, descending for the left) and pay
// an intra-chord span cost. Viterbi gives the minimum-cost fingering.

import { isBlack } from '../music.js';

// [MinPrac, MinComf, MinRel, MaxRel, MaxComf, MaxPrac] for right hand, finger a -> b (a<b)
const TABLE = {
  '1-2': [-5, -3, 1, 5, 8, 10], '1-3': [-4, -2, 3, 7, 10, 12], '1-4': [-3, -1, 5, 9, 12, 14], '1-5': [-1, 1, 7, 10, 13, 15],
  '2-3': [1, 1, 1, 2, 3, 5], '2-4': [1, 1, 3, 4, 5, 7], '2-5': [2, 2, 5, 6, 8, 10],
  '3-4': [1, 1, 1, 2, 2, 4], '3-5': [1, 1, 3, 4, 5, 7], '4-5': [1, 1, 1, 2, 3, 5],
};

function pairCost(fa, fb, d, gap) {
  // d: semitone distance from note under fa to note under fb (RH orientation)
  if (fa === fb) {
    if (d === 0) return 0;
    // same finger on a different note = hand shift; cheap if there is time
    return (gap > 0.6 ? 1.5 : 6) + Math.abs(d) * (gap > 0.6 ? 0.1 : 0.4);
  }
  let a = fa, b = fb;
  if (a > b) { [a, b] = [b, a]; d = -d; }
  const [minP, minC, minR, maxR, maxC, maxP] = TABLE[`${a}-${b}`];
  let c = 0;
  if (d < minP || d > maxP) c += 10 + Math.abs(d < minP ? minP - d : d - maxP) * 2;
  if (d < minC) c += 2 * (minC - d); else if (d > maxC) c += 2 * (d - maxC);
  if (d < minR) c += minR - d; else if (d > maxR) c += d - maxR;
  if (a === 4 || b === 4) c += 0.5;
  if ((a === 3 && b === 4)) c += 0.5;
  if (a === 1 && d < 0) c += 1; // thumb crossing
  if (gap > 1.2) c *= 0.35; // long notes / rests allow repositioning
  return c;
}

function combos(n, k, from = 1) {
  if (k === 0) return [[]];
  const out = [];
  for (let f = from; f <= n - k + 1; f++) for (const rest of combos(n, k - 1, f + 1)) out.push([f, ...rest]);
  return out;
}

// events: [{t, pitches:[sorted asc], dur}] for one hand. hand: 'R'|'L'
export function fingerHand(events, hand) {
  if (!events.length) return [];
  const sign = hand === 'R' ? 1 : -1;
  // state: array of fingers aligned with pitches (ascending pitch)
  const statesOf = (ev) => {
    const k = Math.min(5, ev.pitches.length);
    return combos(5, k).map((c) => (hand === 'R' ? c : [...c].reverse()));
  };
  const local = (ev, fs) => {
    let c = 0;
    ev.pitches.slice(0, fs.length).forEach((p, i) => {
      if (isBlack(p) && fs[i] === 1) c += 1.5;
      if (isBlack(p) && fs[i] === 5) c += 0.5;
    });
    for (let i = 0; i + 1 < fs.length; i++) {
      const d = (ev.pitches[i + 1] - ev.pitches[i]) * sign;
      c += 0.6 * pairCost(fs[i], fs[i + 1], d, 0);
    }
    return c;
  };
  const trans = (e1, f1, e2, f2) => {
    const gap = e2.t - (e1.t + Math.min(e1.dur, e2.t - e1.t));
    const lead = e2.t - e1.t;
    // compare outer notes (top for RH melody, bottom for LH bass) and the other extreme
    const pick = (ev, fs, top) => (top ? [ev.pitches[fs.length - 1], fs[fs.length - 1]] : [ev.pitches[0], fs[0]]);
    let c = 0;
    for (const top of [true, false]) {
      const [p1, a] = pick(e1, f1, top), [p2, b] = pick(e2, f2, top);
      c += pairCost(a, b, (p2 - p1) * sign, Math.max(gap, lead > 1.5 ? 2 : 0));
    }
    return c / 2;
  };
  let layer = statesOf(events[0]).map((fs) => ({ fs, cost: local(events[0], fs), back: null }));
  const layers = [layer];
  for (let i = 1; i < events.length; i++) {
    const next = statesOf(events[i]).map((fs) => {
      let best = null, bc = Infinity;
      for (const prev of layer) {
        const c = prev.cost + trans(events[i - 1], prev.fs, events[i], fs);
        if (c < bc) { bc = c; best = prev; }
      }
      return { fs, cost: bc + local(events[i], fs), back: best };
    });
    layers.push(next); layer = next;
  }
  let node = layer.reduce((a, b) => (a.cost <= b.cost ? a : b));
  const total = node.cost;
  const out = [];
  while (node) { out.unshift(node.fs); node = node.back; }
  return { fingers: out, cost: total, perEvent: total / events.length };
}

// Assign fingers to a score's notes in place. Returns cost per hand.
export function assignFingering(score) {
  const res = {};
  for (const hand of ['R', 'L']) {
    const ns = score.notes.filter((n) => n.hand === hand).sort((a, b) => a.start - b.start || a.midi - b.midi);
    const evs = [];
    for (const n of ns) {
      const last = evs[evs.length - 1];
      if (last && Math.abs(last.t - n.start) < 1e-3) { last.notes.push(n); last.dur = Math.max(last.dur, n.dur); }
      else evs.push({ t: n.start, dur: n.dur, notes: [n] });
    }
    for (const e of evs) { e.notes.sort((a, b) => a.midi - b.midi); e.notes = e.notes.slice(0, 5); e.pitches = e.notes.map((n) => n.midi); }
    if (!evs.length) { res[hand] = 0; continue; }
    const { fingers, perEvent } = fingerHand(evs, hand);
    evs.forEach((e, i) => e.notes.forEach((n, j) => { n.finger = fingers[i][j]; }));
    res[hand] = perEvent;
  }
  return res;
}
