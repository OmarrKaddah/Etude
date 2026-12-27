// Pitch, key and duration utilities shared by every module.
// Times in the score model are in quarter notes ("qn"); MIDI numbers for pitch.

export const SHARP_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
export const FLAT_NAMES = ['C', 'Db', 'D', 'Eb', 'E', 'F', 'Gb', 'G', 'Ab', 'A', 'Bb', 'B'];
export const PIANO_LO = 21; // A0
export const PIANO_HI = 108; // C8

export const midiToFreq = (m, a4 = 440) => a4 * Math.pow(2, (m - 69) / 12);
export const freqToMidi = (f, a4 = 440) => 69 + 12 * Math.log2(f / a4);
export const centsBetween = (f, ref) => 1200 * Math.log2(f / ref);

// Key signatures as circle-of-fifths count: -7..7. Major tonic pitch class for each.
export const MAJOR_TONIC = { '-7': 11, '-6': 6, '-5': 1, '-4': 8, '-3': 3, '-2': 10, '-1': 5, 0: 0, 1: 7, 2: 2, 3: 9, 4: 4, 5: 11, 6: 6, 7: 1 };
export const KEY_NAMES = { '-7': 'Cb', '-6': 'Gb', '-5': 'Db', '-4': 'Ab', '-3': 'Eb', '-2': 'Bb', '-1': 'F', 0: 'C', 1: 'G', 2: 'D', 3: 'A', 4: 'E', 5: 'B', 6: 'F#', 7: 'C#' };

export function keyName(fifths, mode = 'major') {
  if (mode === 'minor') {
    const pc = (MAJOR_TONIC[fifths] + 9) % 12;
    return (fifths < 0 ? FLAT_NAMES : SHARP_NAMES)[pc] + ' minor';
  }
  return KEY_NAMES[fifths] + ' major';
}

// Spell a MIDI note in a key: returns {step, alter, octave}. Diatonic notes get
// the key's spelling; chromatic ones the nearest name on the line of fifths.
const STEPS = ['C', 'D', 'E', 'F', 'G', 'A', 'B'];
const STEP_PC = [0, 2, 4, 5, 7, 9, 11];
const SHARP_ORDER = ['F', 'C', 'G', 'D', 'A', 'E', 'B'];

export function keyAlters(fifths) {
  const alt = { C: 0, D: 0, E: 0, F: 0, G: 0, A: 0, B: 0 };
  if (fifths > 0) for (let i = 0; i < fifths; i++) alt[SHARP_ORDER[i]] = 1;
  if (fifths < 0) for (let i = 0; i < -fifths; i++) alt[SHARP_ORDER[6 - i]] = -1;
  return alt;
}

export function spell(midi, fifths = 0) {
  const pc = ((midi % 12) + 12) % 12;
  const alt = keyAlters(fifths);
  // 1) diatonic in key
  for (let i = 0; i < 7; i++) {
    const s = STEPS[i];
    if ((STEP_PC[i] + alt[s] + 12) % 12 === pc) {
      const octave = Math.floor((midi - STEP_PC[i] - alt[s]) / 12) - 1;
      return { step: s, alter: alt[s], octave };
    }
  }
  // 2) chromatic: the nearest name on the line of fifths, from the flat seventh to the sharp second
  // of the major key. That gives B♭, F♯ and D♯ in C, and the raised leading note of every minor key
  // (F♯ in G minor, G♯ in A minor) its right name.
  let line = fifths; while ((((line * 7) % 12) + 12) % 12 !== pc) line++;
  if (line > fifths + 9) line -= 12;
  const L = ((line + 1) % 7 + 7) % 7, step = SHARP_ORDER[L], alter = Math.floor((line + 1) / 7);
  const octave = Math.floor((midi - STEP_PC[STEPS.indexOf(step)] - alter) / 12) - 1;
  return { step, alter, octave };
}

export function noteName(midi, fifths = 0, withOctave = true) {
  const s = spell(midi, fifths);
  const acc = s.alter === 1 ? '♯' : s.alter === -1 ? '♭' : s.alter === 2 ? '𝄪' : s.alter === -2 ? '𝄫' : '';
  return s.step + acc + (withOctave ? s.octave : '');
}

export function parseNoteName(str) {
  const m = /^([A-Ga-g])([#b♯♭]?)(-?\d)$/.exec(str.trim());
  if (!m) throw new Error('Bad note name ' + str);
  const step = m[1].toUpperCase();
  const alter = m[2] === '#' || m[2] === '♯' ? 1 : m[2] === 'b' || m[2] === '♭' ? -1 : 0;
  return (parseInt(m[3], 10) + 1) * 12 + STEP_PC[STEPS.indexOf(step)] + alter;
}

export const isBlack = (m) => [1, 3, 6, 8, 10].includes(((m % 12) + 12) % 12);

// Note value names for durations in quarter notes (MusicXML <type>).
export const NOTE_TYPES = [
  [4, 'whole'], [2, 'half'], [1, 'quarter'], [0.5, 'eighth'], [0.25, '16th'], [0.125, '32nd'],
];

// Decompose a duration (qn) starting at `pos` (qn from measure start) into
// notatable pieces that respect beat boundaries reasonably. Returns [{dur,type,dots}].
export function splitDuration(dur, pos = 0, beatQn = 1) {
  // triplets: thirds of a beat that the binary values below cannot spell
  const third = (x) => Math.abs(x * 6 - Math.round(x * 6)) < 0.03 && Math.abs(x * 8 - Math.round(x * 8)) > 0.03;
  if (third(dur) || (third(pos) && dur < 1)) {
    const t = [[4 / 3, 'half'], [2 / 3, 'quarter'], [1 / 3, 'eighth'], [1 / 6, '16th'], [1 / 12, '32nd']], res = []; let left = dur;
    for (const [v, type] of t) while (left > v - 0.01 && res.length < 6) { res.push({ dur: v, type, dots: 0, trip: true }); left -= v; }
    if (left < 0.02 && res.length) return res;
  }
  const out = [];
  const eps = 1e-6;
  let remaining = dur;
  let p = pos;
  while (remaining > eps) {
    let chosen = null;
    for (const [base, type] of NOTE_TYPES) {
      for (const dots of [1, 0]) {
        const val = dots ? base * 1.5 : base;
        if (val > remaining + eps) continue;
        // don't let a value cross a beat boundary unless it starts on a beat
        const onBeat = Math.abs(p / beatQn - Math.round(p / beatQn)) < eps;
        const nextBeat = Math.ceil(p / beatQn - eps) * beatQn;
        if (!onBeat && p + val > nextBeat + eps && val > beatQn / 2 + eps) continue;
        // values longer than a beat must start on a beat
        if (val > beatQn + eps && !onBeat) continue;
        chosen = { dur: val, type, dots };
        break;
      }
      if (chosen) break;
    }
    if (!chosen) chosen = { dur: remaining, type: '32nd', dots: 0 };
    out.push(chosen);
    remaining -= chosen.dur;
    p += chosen.dur;
  }
  return out;
}

export const clamp = (x, a, b) => Math.max(a, Math.min(b, x));
export const mean = (a) => (a.length ? a.reduce((s, x) => s + x, 0) / a.length : 0);
export function median(a) {
  if (!a.length) return 0;
  const s = [...a].sort((x, y) => x - y);
  const h = s.length >> 1;
  return s.length % 2 ? s[h] : (s[h - 1] + s[h]) / 2;
}
export const uid = () => Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-4);
