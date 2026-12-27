import test from 'node:test'; import assert from 'node:assert/strict'; import fs from 'node:fs'; import { root, parse, lib } from './helpers.mjs';
import { SCORES } from '../web/js/scores.js'; import { LIBRARY, loadLibraryPiece } from '../web/js/library.js'; import { bars, measureCount, makeScore } from '../web/js/score.js'; import { writeMusicXML } from '../web/js/musicxml.js'; import { parseMidi, writeMidi } from '../web/js/midi.js'; import { noteName } from '../web/js/music.js'; import { maqamExercise } from '../web/js/maqam.js';
const key = (n) => `${n.midi}/${n.cents ?? 0}@${n.start.toFixed(2)}`;
test('every library score has exactly the bars its engraving has', () => { for (const e of SCORES) { const x = fs.readFileSync(`${root}web/library/${e.id}.xml`, 'utf8'); assert.equal(measureCount(lib(e.id)), x.match(/<measure /g).length, e.id); assert.equal(lib(e.id).notes.length, e.notes); } });
test('famous openings are the right notes', () => { const at = (id, n) => lib(id).notes.slice(0, n).map((x) => noteName(x.midi)).join(' '); assert.match(at('fur-elise', 8), /^E5 D♯5 E5 D♯5 E5 B4 D5 C5$/); assert.match(at('prelude-c', 8), /^C4 E4 G4 C5 E5 G4 C5 E5$/); assert.match(at('moonlight', 5), /^C♯2 C♯3 G♯3 C♯4 E4$/); assert.equal(measureCount(lib('prelude-c')), 35); });
test('MusicXML survives a round trip: ties, triplets, meters, quarter tones', () => {
  for (const s of [...LIBRARY.map(loadLibraryPiece), makeScore({ time: [3, 4], notes: [0, 1, 2, 3, 4, 5].map((i) => ({ midi: 60 + i, start: i / 3, dur: 1 / 3, hand: 'R' })).concat([{ midi: 48, start: 0, dur: 5, hand: 'L' }]) }), makeScore(maqamExercise('rast')), makeScore(maqamExercise('huzam'))]) { const b = parse(writeMusicXML(s)).score, A = new Set(s.notes.map(key)), B = new Set(b.notes.map(key)); assert.equal(b.notes.length, s.notes.length, s.title); for (const k of A) assert.ok(B.has(k), `${s.title}: lost ${k}`); }
  assert.match(writeMusicXML(makeScore(maqamExercise('rast'))), /<alter>-0.5<\/alter>[\s\S]*quarter-flat/);
});
test('MIDI round trip and quarter tones written as pitch bends', () => {
  const s = loadLibraryPiece(LIBRARY[1]), m = parseMidi(writeMidi(s).buffer); assert.equal(m.tracks.reduce((a, t) => a + t.notes.length, 0), s.notes.length);
  const ev = [0, 0xe0, 0, 0x30, 0, 0x90, 64, 80, 96, 0x80, 64, 0, 0, 0xe0, 0, 0x40, 0, 0x90, 65, 80, 96, 0x80, 65, 0, 0, 0xff, 0x2f, 0], f = Uint8Array.from([0x4d, 0x54, 0x68, 0x64, 0, 0, 0, 6, 0, 0, 0, 1, 0, 96, 0x4d, 0x54, 0x72, 0x6b, 0, 0, 0, ev.length, ...ev]), n = parseMidi(f.buffer).tracks[0].notes; assert.deepEqual([n[0].midi, n[0].cents, n[1].midi, n[1].cents], [64, -50, 65, undefined]);
});
test('irregular bars stay where they are', () => { const b = bars(lib('fur-elise')); assert.equal(b.length, 106); for (let i = 1; i < b.length; i++) assert.ok(Math.abs(b[i].start - b[i - 1].start - b[i - 1].len) < 1e-6); });
test('the Arabic songs add up, bar by bar, and sit in their maqam', async () => {
  const { ARAB, SHELF } = await import('../web/js/library.js'); const { detectMaqam } = await import('../web/js/maqam.js');
  for (const e of ARAB) { const s = await SHELF.find((x) => x.id === 'lib-' + e.id).load(), r = s.notes.filter((n) => n.hand === 'R'); assert.equal(measureCount(s), e.bars, e.id); const len = (e.time[0] * 4) / e.time[1], p = e.pickup ?? 0; if (e.id === 'lamma-bada') for (let b = 0; b < 23; b++) assert.ok(r.some((n) => Math.abs(n.start - p - b * len) < 1e-6), `bar ${b + 1} starts with a note`); assert.equal(detectMaqam(r)[0].maqam.id, e.maqam.id, e.id); }
});
