// Today's session: a warm-up, the bars that need it, a little reading, then music.
// Built from your own record, sized to your daily goal. The coach may comment on it but the
// plan itself is arithmetic you can inspect.
import { measureCount } from './score.js';

export function buildSession(store, piece, score) {
  const goal = Math.max(6, store.state.settings.goalMinutes ?? 15), n = measureCount(score), steps = [], m = store.mastery(piece.id, 'both'), seen = Object.keys(m).length, lab = (b) => (score.pickup > 0 ? b : b + 1), quarterTonal = score.meta?.maqam;
  const add = (kind, title, why, minutes, x = {}) => steps.push({ kind, title, why, minutes: Math.max(1, Math.round(minutes)), piece: piece.id, ...x });
  add('drill', quarterTonal ? 'Warm up in the maqam' : 'Warm up', quarterTonal ? 'Its scale, slowly' : 'Five fingers, in the key of your piece', goal * 0.13, { drill: quarterTonal ? 'maqam' : 'five' });
  if (!seen) {
    const k = Math.min(n, 4); add('listen', 'Listen first', `The opening ${k} bars, hands and all`, 1, { bars: [0, k - 1] });
    add('bars', `Bars ${lab(0)}–${lab(k - 1)}, right hand`, 'The tune on its own', goal * 0.27, { bars: [0, k - 1], hands: 'R', mode: 'wait' }); add('bars', `Bars ${lab(0)}–${lab(k - 1)}, left hand`, 'What holds it up', goal * 0.2, { bars: [0, k - 1], hands: 'L', mode: 'wait' }); add('bars', `Bars ${lab(0)}–${lab(k - 1)}, together`, 'Slowly. It waits for you.', goal * 0.25, { bars: [0, k - 1], hands: 'both', mode: 'wait' });
  } else {
    // weakest first, then the next bars you have not met
    const now = Date.now(), weak = Object.entries(m).map(([b, x]) => ({ b: +b, pr: 1 - x.grade + (x.due <= now ? 0.25 : 0), g: x.grade })).filter((x) => x.b < n && (x.g < 0.88 || x.pr > 0.3)).sort((a, b) => b.pr - a.pr);
    if (weak[0]) { const w = weak[0].b; if (weak[0].g < 0.6 && !quarterTonal) add('drill', `Bar ${lab(w)}, three ways`, 'The notes in changed rhythms, so the fingers stop guessing', goal * 0.18, { drill: 'bar', bar: w }); add('bars', `Bars ${lab(Math.max(0, w - 1))}–${lab(Math.min(n - 1, w + 1))}`, weak[0].g < 0.6 ? 'Your weakest spot, with a way in and out' : 'Due for review', goal * 0.25, { bars: [Math.max(0, w - 1), Math.min(n - 1, w + 1)], hands: 'both', mode: weak[0].g < 0.7 ? 'wait' : 'timed', ladder: weak[0].g >= 0.7 }); }
    const met = new Set(Object.keys(m).map(Number)); let next = 0; while (next < n && met.has(next)) next++;
    if (next < n && weak.filter((w) => w.g < 0.6).length < 5) { const e = Math.min(n - 1, next + 3); add('bars', `New: bars ${lab(next)}–${lab(e)}`, 'The next phrase', goal * 0.28, { bars: [next, e], hands: 'both', mode: 'wait' }); }
  }
  add('read', 'Read a few notes', 'Two minutes that make everything else faster', Math.min(3, goal * 0.14), {});
  const hi = Math.min(n - 1, Math.max(3, ...Object.keys(m).map(Number))); add('run', seen ? 'Play it through' : 'Once more, for pleasure', 'Your own pace. No stopping to fix things.', goal * 0.15, { bars: [0, Math.min(hi, 31)], hands: 'both', mode: 'free' });
  return steps;
}
