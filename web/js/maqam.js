// Maqam and quarter tones.
//
// A quarter tone sits exactly between two piano keys, so a note here is a key plus an
// offset: { midi, cents }, cents in {-50, 0, +50} after rounding to the 24-tone grid that
// Arabic notation uses. Performed intonation is finer than that grid and differs between
// regions and singers; when it was measured from a recording it is kept in `raw`.
//
// Steps are in quarter tones above the tonic (qarar).
const J = (name, ar, steps) => ({ name, ar, steps });
import { spell, keyAlters } from './music.js';
export const AJNAS = {
  rast: J('Rast', 'راست', [0, 4, 7, 10, 14]), bayati: J('Bayati', 'بياتي', [0, 3, 6, 10]), hijaz: J('Hijaz', 'حجاز', [0, 2, 8, 10]),
  saba: J('Saba', 'صبا', [0, 3, 6, 8]), sikah: J('Sikah', 'سيكاه', [0, 3, 7]), nahawand: J('Nahawand', 'نهاوند', [0, 4, 6, 10, 14]),
  kurd: J('Kurd', 'كرد', [0, 2, 6, 10]), ajam: J('Ajam', 'عجم', [0, 4, 8, 10, 14]), nikriz: J('Nikriz', 'نكريز', [0, 4, 6, 12, 14]),
};
// tonic: usual written tonic (MIDI pitch class), pianoReady: playable on a normal piano
export const MAQAMAT = [
  { id: 'rast', name: 'Rast', ar: 'راست', steps: [0, 4, 7, 10, 14, 18, 21], tonic: 0, mood: 'Settled, dignified; the “home” maqam', lower: 'rast', upper: 'rast' },
  { id: 'suznak', name: 'Suznak', ar: 'سوزناك', steps: [0, 4, 7, 10, 14, 16, 22], tonic: 0, mood: 'Rast that aches near the top', lower: 'rast', upper: 'hijaz' },
  { id: 'nairuz', name: 'Nairuz', ar: 'نيروز', steps: [0, 4, 7, 10, 14, 17, 20], tonic: 0, mood: 'Rast below, Bayati above', lower: 'rast', upper: 'bayati' },
  { id: 'bayati', name: 'Bayati', ar: 'بياتي', steps: [0, 3, 6, 10, 14, 16, 20], tonic: 2, mood: 'Warm, tender; the most sung of all', lower: 'bayati', upper: 'nahawand' },
  { id: 'saba', name: 'Saba', ar: 'صبا', steps: [0, 3, 6, 8, 14, 16, 20], tonic: 2, mood: 'Grief', lower: 'saba', upper: 'hijaz' },
  { id: 'huzam', name: 'Huzam', ar: 'هزام', steps: [0, 3, 7, 9, 15, 17, 21], tonic: 4, tonicCents: -50, mood: 'Longing; starts on the quarter tone itself', lower: 'sikah', upper: 'hijaz' },
  { id: 'hijaz', name: 'Hijaz', ar: 'حجاز', steps: [0, 2, 8, 10, 14, 16, 20], tonic: 2, mood: 'Desert distance; the wide step', lower: 'hijaz', upper: 'nahawand' },
  { id: 'hijazkar', name: 'Hijazkar', ar: 'حجازكار', steps: [0, 2, 8, 10, 14, 16, 22], tonic: 0, mood: 'Hijaz twice over; theatrical', lower: 'hijaz', upper: 'hijaz' },
  { id: 'nahawand', name: 'Nahawand', ar: 'نهاوند', steps: [0, 4, 6, 10, 14, 16, 22], tonic: 0, mood: 'Romantic; close to harmonic minor', lower: 'nahawand', upper: 'hijaz' },
  { id: 'kurd', name: 'Kurd', ar: 'كرد', steps: [0, 2, 6, 10, 14, 16, 20], tonic: 2, mood: 'Soft, modern; the pop ballad maqam', lower: 'kurd', upper: 'nahawand' },
  { id: 'ajam', name: 'Ajam', ar: 'عجم', steps: [0, 4, 8, 10, 14, 18, 22], tonic: 10, mood: 'Bright, ceremonial; the major scale', lower: 'ajam', upper: 'ajam' },
  { id: 'nikriz', name: 'Nikriz', ar: 'نكريز', steps: [0, 4, 6, 12, 14, 18, 20], tonic: 0, mood: 'Restless; Hijaz seen from below', lower: 'nikriz', upper: 'nahawand' },
];
for (const m of MAQAMAT) m.pianoReady = !m.tonicCents && m.steps.every((s) => s % 2 === 0);
export const maqamById = (id) => MAQAMAT.find((m) => m.id === id);

// Iqa'at: [position, stroke] in eighths; D = dum (low), T = tak (high), k = light ka
export const IQAAT = {
  maqsum: { name: 'Maqsum', ar: 'مقسوم', time: [4, 4], hits: [[0, 'D'], [1, 'T'], [3, 'T'], [4, 'D'], [6, 'T']] },
  baladi: { name: 'Baladi', ar: 'بلدي', time: [4, 4], hits: [[0, 'D'], [1, 'D'], [3, 'T'], [4, 'D'], [6, 'T']] },
  saidi: { name: 'Saidi', ar: 'صعيدي', time: [4, 4], hits: [[0, 'D'], [1, 'T'], [3, 'D'], [4, 'D'], [6, 'T']] },
  wahda: { name: 'Wahda', ar: 'وحدة', time: [4, 4], hits: [[0, 'D'], [3, 'T'], [5, 'k'], [6, 'T']] },
  malfuf: { name: 'Malfuf', ar: 'ملفوف', time: [2, 4], hits: [[0, 'D'], [1.5, 'T'], [3, 'T']] },
  ayyub: { name: 'Ayyub', ar: 'أيوب', time: [2, 4], hits: [[0, 'D'], [1.5, 'k'], [2, 'D'], [3, 'T']] },
  samai: { name: "Sama'i Thaqil", ar: 'سماعي ثقيل', time: [10, 8], hits: [[0, 'D'], [3, 'T'], [5, 'D'], [6, 'D'], [7, 'T']] },
};

const mod = (x, n) => ((x % n) + n) % n;
export const q24 = (n) => n.midi * 2 + Math.round((n.cents ?? 0) / 50); // absolute quarter-tone number
// Quarter-tone number -> key + offset. Arabic practice writes half-flats (E half-flat), so an
// odd step is the key above, lowered: E−50 and B−50 rather than D♯+50.
export function fromQ24(q) { return q % 2 === 0 ? { midi: q / 2, cents: 0 } : halfFlat(q); }
const NATURAL = new Set([0, 2, 4, 5, 7, 9, 11]);
function halfFlat(q) { const up = (q + 1) / 2, dn = (q - 1) / 2; return NATURAL.has(mod(up, 12)) || !NATURAL.has(mod(dn, 12)) ? { midi: up, cents: -50 } : { midi: dn, cents: 50 }; }

const STEP_PC = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };
// Spell a scale with one letter per degree, the way it is written.
export function spellMaqam(m, tonicMidi = 60 + m.tonic) {
  const letters = 'CDEFGAB', tl = { 0: 'C', 1: 'D', 2: 'D', 3: 'E', 4: 'E', 5: 'F', 6: 'F', 7: 'G', 8: 'A', 9: 'A', 10: 'B', 11: 'B' }[mod(tonicMidi, 12)];
  const base = tonicMidi * 2 + Math.round((m.tonicCents ?? 0) / 50);
  return m.steps.map((s, i) => {
    const L = letters[(letters.indexOf(tl) + i) % 7], q = base + s;
    let d = mod(q - STEP_PC[L] * 2, 24); if (d > 12) d -= 24;
    return { q, letter: L, alter: d / 2, name: L + ({ '-2': '𝄫', '-1.5': '♭−', '-1': '♭', '-0.5': '½♭', 0: '', 0.5: '½♯', 1: '♯', 1.5: '♯+', 2: '𝄪' }[d / 2] ?? '?') };
  });
}

// The key signature that spells most of the scale as written (half-flats stay accidentals).
export function signature(m, tonicMidi = 60 + m.tonic) {
  const sp = spellMaqam(m, tonicMidi); let best = 0, bs = -1;
  for (const f of [0, -1, 1, -2, 2, -3, 3, -4, 4, -5, 5]) { const c = sp.reduce((a, x) => { const k = fromQ24(x.q), s = spell(k.midi, f); return a + (s.step === x.letter ? 1 : 0) + (Number.isInteger(x.alter) && s.alter === x.alter && keyAlters(f)[x.letter] === x.alter ? 0.5 : 0); }, 0); if (c > bs + 1e-9) { bs = c; best = f; } }
  return best;
}

// Which maqam is a melody in? Each candidate (maqam, tonic) scores how much of the
// sounding time its scale explains, how much the melody rests on its tonic, and is charged
// for degrees it promises that never appear. A maqam is as much behaviour (sayr) as scale,
// so the runners-up are returned too.
export function detectMaqam(notes) {
  if (!notes.length) return [];
  const h = new Float64Array(24), rest = new Float64Array(24), s = [...notes].sort((a, b) => a.start - b.start); let tot = 0, rt = 0;
  const durs = s.map((n) => n.dur).sort((a, b) => a - b);
  const longDur = Math.min(2, Math.max(0.95, (durs[durs.length >> 1] || 0.5) * 2.5));
  s.forEach((n, i) => {
    const q = mod(q24(n), 24), next = s[i + 1], d = Math.min(n.dur, 4); h[q] += d; tot += d;
    const end = !next || next.start - (n.start + n.dur) > 0.6 || n.dur >= longDur;
    if (end) { const w = Math.min(n.dur, 4) + (n.dur >= longDur || (next && next.start - (n.start + n.dur) > 0.6) ? 0.5 : 0.15); rest[q] += w; rt += w; }
  });
  const lastNote = s[s.length - 1], last = mod(q24(lastNote), 24);
  const lastBonus = lastNote.dur >= longDur ? rt * 0.35 + 1 : rt * 0.12 + 0.25;
  rest[last] += lastBonus; rt += lastBonus;
  const out = [];
  for (const m of MAQAMAT) for (let t = 0; t < 24; t++) {
    const sc = m.steps.map((x) => mod(t + x, 24)); let cov = 0, miss = 0;
    for (const x of sc) { cov += h[x] / tot; if (h[x] / tot < 0.01) miss++; }
    const usual = mod(m.tonic * 2 + Math.round((m.tonicCents ?? 0) / 50), 24) === t ? 0.03 : t % 2 && !m.tonicCents ? -0.12 : 0;
    const third = h[sc[2]] / tot, second = h[sc[1]] / tot;
    out.push({ maqam: m, tonicQ: t, coverage: cov, score: cov * 1.6 + 0.9 * (rest[t] / rt) + 0.25 * (h[t] / tot) - 0.07 * miss + usual + Math.min(0.06, third * 0.3) + Math.min(0.04, second * 0.2) });
  }
  out.sort((a, b) => b.score - a.score);
  const seen = new Set();
  return out.filter((x) => { const k = x.maqam.id; if (seen.has(k)) return false; seen.add(k); return true; }).slice(0, 4)
    .map((x) => ({ ...x, tonic: fromQ24(x.tonicQ + 120) }));
}
export const hasQuarterTones = (notes) => notes.some((n) => Math.abs(n.cents ?? 0) >= 25);

// Per-pitch-class retuning, like the scale switches on an oriental keyboard: the key that
// stands for a quarter tone simply sounds 50 cents lower (or higher).
export function tuningOf(notes) {
  const by = new Map();
  for (const n of notes) { const pc = mod(n.midi, 12); if (!by.has(pc)) by.set(pc, {}); const b = by.get(pc), c = n.cents ?? 0; b[c] = (b[c] ?? 0) + n.dur; }
  const t = new Array(12).fill(0);
  for (const [pc, b] of by) { const [c, w] = Object.entries(b).sort((x, y) => y[1] - x[1])[0]; if (+c && w) t[pc] = +c; }
  return t;
}

// How to play a quarter tone on a piano that cannot be retuned.
//   nearest: the closest key that belongs to a real scale (each maqam's usual substitute)
//   crush:   both neighbours together, lower one released at once — the pianist's old trick
export function pianoSubstitute(notes, how = 'nearest') {
  const out = [];
  for (const n of notes) {
    const c = n.cents ?? 0;
    if (Math.abs(c) < 25) { out.push({ ...n, cents: 0 }); continue; }
    const a = c < 0 ? n.midi - 1 : n.midi, b = a + 1;
    if (how === 'crush') out.push({ ...n, midi: b, cents: 0, crush: a }, { ...n, midi: a, cents: 0, dur: Math.min(0.125, n.dur), grace: true });
    else out.push({ ...n, midi: a, cents: 0, was: c }); // the flat side: Bayati → Kurd, Rast → Nahawand
  }
  return out;
}

// Exercises for a maqam: up and down the scale, its lower jins as a turn, then a cadence.
export function maqamExercise(id, { tonic = null, hands = true } = {}) {
  const m = maqamById(id), t = tonic ?? 60 + (m.tonic > 7 ? m.tonic - 12 : m.tonic), base = t * 2 + Math.round((m.tonicCents ?? 0) / 50);
  const sc = [...m.steps.map((s) => base + s), base + 24], notes = []; let x = 0;
  const put = (q, d, hand = 'R', at = null) => { notes.push({ ...fromQ24(q), start: at ?? x, dur: d, hand }); if (at === null) x += d; };
  for (const q of sc) put(q, 1);
  for (const q of [...sc].reverse()) put(q, 1);
  const g = [0, 1, 2, 1, 2, 3, 2, 1, 1, 2, 3, 2, 3, 4, 3, 2]; for (const i of g) put(sc[i], 0.5);
  for (const [i, d] of [[4, 1.5], [3, 0.5], [2, 1], [1, 1], [2, 1], [1, 1], [0, 2]]) put(sc[i], d);
  if (hands) for (let b = 0; b < x; b += 4) { notes.push({ ...fromQ24(base - 24), start: b, dur: 2, hand: 'L' }); notes.push({ ...fromQ24(base - 24 + m.steps[4]), start: b + 2, dur: 2, hand: 'L' }); }
  return { title: `Maqam ${m.name}`, composer: m.ar, tempo: 80, time: [4, 4], fifths: signature(m, t), notes, meta: { maqam: { id: m.id, tonic: t }, exercise: true } };
}
