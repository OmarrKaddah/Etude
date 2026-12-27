// The second listen. While you play, Étude has to decide within a twentieth of a second.
// Afterwards it can take its time: the recorded take is heard again by a larger model (the
// local engine's Transkun, or Basic Pitch in the browser) and the verdicts are revised.
// It may only change its mind in one direction per note: a "missed" note found in the
// recording becomes right, an "extra" note nobody else can hear is withdrawn.
import { median } from './music.js';

export function revise(res, onsets, { window = 0.16 } = {}) {
  const hits = res.notes.filter((r) => r.status === 'hit' && r.time !== null);
  // constant offset between the two models' idea of when a note starts
  const d = []; for (const h of hits) { const c = onsets.filter((o) => o.midi === h.midi && Math.abs(o.time - h.time) < 0.25); if (c.length === 1) d.push(c[0].time - h.time); }
  const off = d.length >= 4 ? median(d) : 0, pool = onsets.map((o) => ({ ...o, time: o.time - off, used: false })); let found = 0, withdrawn = 0;
  for (const h of hits) { const c = pool.filter((o) => !o.used && o.midi === h.midi && Math.abs(o.time - h.time) < 0.2).sort((a, b) => Math.abs(a.time - h.time) - Math.abs(b.time - h.time))[0]; if (c) c.used = true; }
  // when should a missed note have sounded? Its target, or the hits around it
  const evT = new Map(); for (const h of hits) if (!evT.has(h.event)) evT.set(h.event, h.time);
  const expect = (r) => { if (r.target !== undefined) return [r.target - window * 1.6, r.target + window * 1.6]; if (evT.has(r.event)) return [evT.get(r.event) - 0.3, evT.get(r.event) + 0.3]; let a = -Infinity, b = Infinity; for (const [e, t] of evT) { if (e < r.event) a = Math.max(a, t); if (e > r.event) b = Math.min(b, t); } return isFinite(a) && isFinite(b) ? [a, b] : null; };
  for (const r of res.notes) if (r.status === 'missed') { const w = expect(r); if (!w) continue; const mid = (w[0] + w[1]) / 2, c = pool.filter((o) => !o.used && o.midi === r.midi && o.time >= w[0] && o.time <= w[1]).sort((a, b) => Math.abs(a.time - mid) - Math.abs(b.time - mid))[0]; if (c) { c.used = true; r.status = 'hit'; r.time = c.time; r.dev = r.target !== undefined ? c.time - r.target : null; r.revised = true; found++; } }
  const before = res.wrong.length; res.wrong = res.wrong.filter((w) => pool.some((o) => !o.used && o.midi === w.played && Math.abs(o.time - w.time) < 0.2)); withdrawn = before - res.wrong.length;
  return { found, withdrawn };
}
