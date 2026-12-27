// Sight-reading trainer.
//  • Note cards: one note on a staff, answered on the piano (mic) or on-screen keys.
//    Cards live in Leitner boxes (spaced repetition); stages unlock as boxes fill.
//  • Fragments from your songs: two bars of a piece you practise, shown with no hints.

import { noteName, parseNoteName } from './music.js';

export const STAGES = [
  { id: 'T1', clef: 'G', name: 'Treble: middle C position', notes: ['C4', 'D4', 'E4', 'F4', 'G4'] },
  { id: 'B1', clef: 'F', name: 'Bass: C position', notes: ['C3', 'D3', 'E3', 'F3', 'G3'] },
  { id: 'T2', clef: 'G', name: 'Treble: up to G5', notes: ['A4', 'B4', 'C5', 'D5', 'E5', 'F5', 'G5'] },
  { id: 'B2', clef: 'F', name: 'Bass: whole staff', notes: ['G2', 'A2', 'B2', 'A3', 'B3', 'F2'] },
  { id: 'T3', clef: 'G', name: 'Treble ledger lines', notes: ['A3', 'B3', 'A5', 'B5', 'C6'] },
  { id: 'B3', clef: 'F', name: 'Bass ledger lines', notes: ['C4', 'D4', 'E2', 'D2', 'C2'] },
  { id: 'X1', clef: 'G', name: 'Sharps and flats', notes: ['F#4', 'Bb4', 'C#5', 'Eb4', 'G#4', 'F#5'] },
];

const LANDMARKS = {
  G: { 64: 'bottom line (E)', 67: 'second line — the treble clef curls around G', 71: 'middle line (B)', 74: 'fourth line (D)', 77: 'top line (F)', 60: 'one ledger line below: middle C', 65: 'first space (F)', 69: 'second space (A)', 72: 'third space (C)', 76: 'top space (E)' },
  F: { 43: 'bottom line (G)', 47: 'second line (B)', 50: 'middle line (D)', 53: 'fourth line — the bass clef dots surround F', 57: 'top line (A)', 60: 'one ledger line above: middle C', 45: 'first space (A)', 48: 'second space (C)', 52: 'third space (E)', 55: 'top space (G)' },
};

export function cardsForStage(stage) {
  return stage.notes.map((n) => ({ id: `${stage.clef}:${n}`, clef: stage.clef, midi: parseNoteName(n), label: n, fifths: n.includes('b') ? -1 : 0 }));
}

export function unlockedStages(store) {
  const out = [];
  for (const st of STAGES) {
    out.push(st);
    const cards = cardsForStage(st).map((c) => store.readingCard(c.id));
    const meanBox = cards.reduce((s, c) => s + (c?.box ?? 0), 0) / cards.length;
    if (meanBox < 2) break; // finish this stage before the next appears
  }
  return out;
}

// pick the next card: due cards in low boxes first, a few new ones mixed in
export function nextCard(store, stages, last = null) {
  const now = Date.now();
  const all = stages.flatMap(cardsForStage);
  const scored = all.filter((c) => c.id !== last?.id).map((c) => {
    const s = store.readingCard(c.id);
    const isNew = !s;
    const due = s ? s.due <= now : true;
    const pr = (isNew ? 1.5 : due ? 3 - s.box * 0.5 : -s.box) + Math.random() * 0.9;
    return { c, pr };
  });
  scored.sort((a, b) => b.pr - a.pr);
  return scored[0].c;
}

export function explain(card, playedMidi) {
  const right = noteName(card.midi, card.fifths);
  const lm = LANDMARKS[card.clef][card.midi];
  if (playedMidi === null || playedMidi === undefined) return `It's ${right}${lm ? ' — ' + lm : ''}.`;
  const played = noteName(playedMidi, card.fifths);
  if (playedMidi % 12 === card.midi % 12) return `Right letter, wrong octave: you played ${played}, the note is ${right}${lm ? ' (' + lm + ')' : ''}.`;
  return `You played ${played}; the note is ${right}${lm ? ' — ' + lm : ''}.`;
}

// MusicXML for a single whole note on one staff
export function cardXML(card) {
  const m = /^([A-G])([#b]?)(\d)$/.exec(card.label);
  const alter = m[2] === '#' ? 1 : m[2] === 'b' ? -1 : 0;
  const clef = card.clef === 'G' ? '<sign>G</sign><line>2</line>' : '<sign>F</sign><line>4</line>';
  return `<?xml version="1.0" encoding="UTF-8"?><score-partwise version="4.0"><part-list><score-part id="P1"><part-name></part-name></score-part></part-list><part id="P1"><measure number="1"><attributes><divisions>1</divisions><key><fifths>0</fifths></key><time print-object="no"><beats>4</beats><beat-type>4</beat-type></time><clef>${clef}</clef></attributes><note><pitch><step>${m[1]}</step>${alter ? `<alter>${alter}</alter>` : ''}<octave>${m[3]}</octave></pitch><duration>4</duration><type>whole</type>${alter ? `<accidental>${alter > 0 ? 'sharp' : 'flat'}</accidental>` : ''}</note></measure></part></score-partwise>`;
}

export function readingStats(store) {
  const h = store.state.reading.history;
  const last = h.slice(-60);
  const acc = last.length ? last.filter((x) => x.correct).length / last.length : null;
  const ms = last.filter((x) => x.correct).map((x) => x.ms);
  const speed = ms.length ? ms.sort((a, b) => a - b)[ms.length >> 1] : null;
  return { answered: h.length, recentAccuracy: acc, medianMs: speed };
}
