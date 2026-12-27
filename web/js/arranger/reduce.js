// Orchestra (or band, or guitar and voice) -> two hands.
//
// A reduction is a choice: at every instant the ensemble may sound twenty notes and a
// pianist has ten fingers and two hands that each reach about a ninth. We keep the subset
// with the highest musical value that two hands can actually hold:
//
//   maximise   Σ w(n)·kept(n)
//   subject to each hand: |notes| <= poly(level), span <= reach(level), attacks/s <= rate(level)
//
// Weights follow what listeners notice: the tune first, then the bass, then chord thirds
// and sevenths, then the rest; doubled octaves are nearly free to drop. A note outside
// both hands' reach may move by an octave at a cost. Greedy by weight with an exact
// feasibility check per hand is enough here: the tune and the bass anchor the two hands
// and everything else is a local decision.
import { makeScore, EPS } from '../score.js';

const LIMITS = {
  1: { poly: [1, 1], reach: 7, rate: 1.5, inner: 0 }, 2: { poly: [1, 2], reach: 7, rate: 2, inner: 0.4 }, 3: { poly: [2, 2], reach: 9, rate: 3, inner: 0.7 },
  4: { poly: [3, 3], reach: 12, rate: 5, inner: 0.9 }, 5: { poly: [4, 4], reach: 14, rate: 11, inner: 1 },
};
const pc = (m) => ((m % 12) + 12) % 12;
const same = (a, b) => a.midi === b.midi && Math.abs(a.start - b.start) < 0.06;

// Tremolo and repeated inner notes faster than a hand should copy become one held note.
function calm(notes, minGap) {
  const by = new Map(), out = [];
  for (const n of [...notes].sort((a, b) => a.start - b.start)) {
    const l = by.get(n.midi);
    if (l && n.start - l.last < minGap && n.start - (l.n.start + l.n.dur) < 0.08) { l.n.dur = Math.max(l.n.dur, n.start + n.dur - l.n.start); l.last = n.start; if (++l.k >= 2) continue; continue; }
    const c = { ...n }; out.push(c); by.set(n.midi, { n: c, last: n.start, k: 0 });
  }
  return out;
}

export function reduceParts(src, { level = 5, melody = [], transpose = 0 } = {}) {
  const lim = LIMITS[level], spq = 60 / src.tempo;
  const parts = src.tracks?.length ? src.tracks.flatMap((t) => t.notes.map((n) => ({ ...n, part: t.name, role: t.role ?? n.role }))) : src.notes.map((n) => ({ ...n }));
  const isMel = (n) => melody.some((m) => same(m, n));
  // merge unisons between instruments, keeping the longest
  const uniq = new Map();
  for (const n of parts) { const k = `${n.midi}:${Math.round(n.start * 12)}`, u = uniq.get(k); if (!u) uniq.set(k, n); else { u.dur = Math.max(u.dur, n.dur); u.vel = Math.max(u.vel ?? 64, n.vel ?? 64); u.dbl = (u.dbl ?? 1) + 1; if (n.role === 'melody') u.role = 'melody'; } }
  const all = [...uniq.values()], mel = all.filter(isMel); for (const m of mel) m.mel = true;
  const rest = calm(all.filter((n) => !n.mel), 0.20 / spq);
  const pool = [...mel, ...rest].sort((a, b) => a.start - b.start || a.midi - b.midi);
  // group simultaneous attacks
  const evs = []; for (const n of pool) { const e = evs[evs.length - 1]; if (e && n.start - e.t < Math.max(0.06, 0.035 / spq)) e.ns.push(n); else evs.push({ t: n.start, ns: [n] }); }
  const out = [], held = { R: [], L: [] }, lastAtk = { R: -99, L: -99 };
  const minHold = Math.max(0.125, Math.min(0.5, Math.round((0.12 / spq) * 4) / 4));
  let anchorR = 72, prevR = [], prevL = [];
  for (const e of evs) {
    const sounding = pool.filter((n) => n.start <= e.t + EPS && n.start + n.dur > e.t + 0.05);
    const low = Math.min(...sounding.map((n) => n.midi)), root = pc(low);
    const m = e.ns.filter((n) => n.mel).sort((a, b) => b.midi - a.midi)[0];
    if (m) anchorR = m.midi;
    else if (e.ns.length) {
      const topP = Math.max(...e.ns.map((n) => n.midi));
      if (topP >= 55) anchorR = 0.7 * anchorR + 0.3 * topP;
    }
    const seen = new Set();
    const w = (n) => {
      if (n === m) return 100;
      if (n.midi === low && n.midi < 60) return 60;
      const iv = pc(n.midi - root), colour = [0.35, 0.6, 0.6, 1, 1, 0.6, 0.7, 0.45, 0.7, 0.75, 0.95, 0.9][iv];
      const beat = Math.abs(n.start - Math.round(n.start)) < 0.05 ? 1.25 : 0.8;
      return 10 * colour * beat * Math.min(1.4, 0.6 + n.dur * 0.4) * (0.5 + (n.vel ?? 64) / 128) * (n.role === 'melody' ? 1.6 : 1) * lim.inner * (0.8 + 0.2 * Math.min(3, n.dbl ?? 1));
    };
    const cand = e.ns.map((n) => [w(n), n]).filter(([x]) => x > 0.8).sort((a, b) => b[0] - a[0]);
    const now = { R: [], L: [] };
    for (const h of ['R', 'L']) held[h] = held[h].filter((n) => n.start + n.dur > e.t + 0.05);
    const fits = (h, midi, strong) => {
      const mine = now[h].map((x) => x.midi); if (mine.includes(midi)) return false;
      const lims = lim.poly[h === 'R' ? 0 : 1]; if (mine.length >= lims) return false;
      const all = [...mine, midi]; if (Math.max(...all) - Math.min(...all) > lim.reach) return false;
      const other = now[h === 'R' ? 'L' : 'R'].map((x) => x.midi); // hands may touch, not cross
      if (other.length && (h === 'R' ? midi <= Math.max(...other) : midi >= Math.min(...other))) return false;
      if (h === 'R' && mine.length === 0 && !strong && Math.abs(midi - anchorR) > lim.reach) return false;
      if (h === 'R' && m && midi > m.midi) return false; // nothing covers the tune
      return strong || e.t - lastAtk[h] >= 1 / (lim.rate * spq) - EPS || now[h].length > 0;
    };
    const put = (h, n, midi) => { const x = { midi, start: n.start, dur: n.dur, hand: h, ...(n.cents ? { cents: n.cents } : {}), ...(n.vel ? { vel: n.vel } : {}), src: n }; now[h].push(x); };
    for (const [weight, n] of cand) {
      const strong = weight >= 60, p0 = n.midi;
      if (n !== m && [...now.R, ...now.L].some((x) => pc(x.midi) === pc(p0)) && weight < 60 && (seen.has(pc(p0)) || level < 5)) continue;
      const opts = [];
      for (const s of n === m ? [0] : [0, 12, -12, 24, -24]) for (const h of ['R', 'L']) {
        const p = p0 + s; if (p < 28 || p > 103) continue; if (h === 'L' && p > 67) continue; if (h === 'R' && p < 50) continue;
        if (n === m && h === 'L') continue; if (strong && n !== m && h === 'R') continue;
        const free = h === 'R' && !m && held.R.some((x) => x.src.mel) ? 4 : 0; // do not disturb a held tune
        const prev = h === 'R' ? prevR : prevL;
        const vl = prev.length ? Math.min(...prev.map((q) => Math.abs(p - q))) / 18 : 0; // smooth voice leading
        if (fits(h, p, strong)) opts.push([Math.abs(s) / 12 * 3 + free + vl + (h === 'R' ? Math.abs(p - anchorR) / 12 : 0), h, p]);
      }
      if (!opts.length) { if (n === m) { put('R', n, Math.max(50, p0)); seen.add(pc(p0)); } continue; }
      opts.sort((a, b) => a[0] - b[0]); const [c, h, p] = opts[0]; if (!strong && c * 1.2 > weight) continue;
      put(h, n, p); seen.add(pc(p0));
    }
    // a new attack ends whatever the hand can no longer hold (the pedal, not the finger, sustains)
    for (const h of ['R', 'L']) if (now[h].length) {
      for (const x of held[h]) { const span = [...now[h].map((y) => y.midi), x.midi]; if (now[h].some((y) => y.midi === x.midi) || Math.max(...span) - Math.min(...span) > lim.reach || held[h].length + now[h].length > 5) x.dur = Math.max(minHold, e.t - x.start); }
      held[h] = [...held[h].filter((x) => x.start + x.dur > e.t + 0.05), ...now[h]]; lastAtk[h] = e.t; out.push(...now[h]);
      if (h === 'R') prevR = now.R.map((x) => x.midi); else prevL = now.L.map((x) => x.midi);
    }
  }
  const T = transpose, notes = out.map(({ src: s0, ...n }) => ({ ...n, midi: n.midi + T, dur: Math.max(0.125, n.dur) }));
  // what survived: the tune, and the share of sounding pitch classes over time
  const kept = mel.filter((x) => out.some((n) => n.src === x)).length; let have = 0, want = 0;
  const end = Math.max(...pool.map((n) => n.start + n.dur));
  for (let t = 0; t < end; t += 0.5) { const s = new Set(pool.filter((n) => n.start <= t + EPS && n.start + n.dur > t + EPS).map((n) => pc(n.midi))), g = new Set(out.filter((n) => n.start <= t + EPS && n.start + n.dur > t + EPS).map((n) => pc(n.midi))); want += s.size; for (const x of s) if (g.has(x)) have++; }
  return makeScore({ title: src.title, composer: src.composer, source: 'arranged', level, tempo: src.tempo, time: src.time, pickup: src.pickup, meters: src.meters, barlist: src.barlist, keys: transpose ? [] : src.keys, fifths: src.fifths, mode: src.mode, notes,
    meta: { fidelity: { melodyRecall: mel.length ? kept / mel.length : 1, harmonyCoverage: want ? have / want : 1, notesKept: out.length / Math.max(1, all.length) } } });
}
