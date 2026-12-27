import test from 'node:test';
import assert from 'node:assert/strict';
import { writeMidi, parseMidi } from '../web/js/midi.js';
import { partsToScore } from '../web/js/song.js';
import { arrange } from '../web/js/arranger/arrange.js';
import { rhythmAnalysis, recognizeChords } from '../web/js/arranger/analysis.js';
import { detectMaqam, maqamExercise } from '../web/js/maqam.js';
import { makeScore } from '../web/js/score.js';

test('writeMidi round-trips quarter tones via pitch bends without detuning natural notes', () => {
  const s = makeScore({
    title: 'Bayati test', tempo: 90, time: [4, 4], fifths: 0,
    notes: [
      { midi: 62, start: 0, dur: 1, hand: 'R' },
      { midi: 64, cents: -50, start: 1, dur: 1, hand: 'R' },
      { midi: 65, start: 2, dur: 1, hand: 'R' },
      { midi: 62, start: 1, dur: 2, hand: 'L' }, // simultaneous natural bass during E half-flat
    ],
  });
  const parsed = parseMidi(writeMidi(s));
  const rh = parsed.tracks[0].notes.sort((a, b) => a.startTick - b.startTick);
  const lh = parsed.tracks[1].notes;
  assert.equal(rh.length, 3);
  assert.equal(rh[0].midi, 62); assert.equal(rh[0].cents ?? 0, 0);
  assert.equal(rh[1].midi, 64); assert.equal(rh[1].cents, -50);
  assert.equal(rh[2].midi, 65); assert.equal(rh[2].cents ?? 0, 0);
  assert.equal(lh[0].midi, 62); assert.equal(lh[0].cents ?? 0, 0);
});

test('partsToScore deduplicates cross-stem bleed and stitches instrumental intros into melody', () => {
  const voice = [
    { midi: 67, start: 4.0, dur: 0.5 }, { midi: 69, start: 4.5, dur: 0.5 },
    { midi: 71, start: 5.0, dur: 0.5 }, { midi: 72, start: 5.5, dur: 0.5 },
  ];
  const other = [
    // Instrumental intro during beats 0..3.5
    { midi: 64, start: 0.0, dur: 0.5 }, { midi: 65, start: 0.5, dur: 0.5 },
    { midi: 67, start: 1.0, dur: 0.5 }, { midi: 69, start: 1.5, dur: 0.5 },
    // Cross-stem bleed duplicate of voice note 67 at t=4.03s (within 75ms)
    { midi: 67, start: 4.03, dur: 0.45 },
    { midi: 60, start: 4.0, dur: 1.0 }, { midi: 64, start: 4.0, dur: 1.0 },
  ];
  const beats = Array.from({ length: 14 }, (_, i) => i * 0.5);
  const downbeats = [0, 2, 4, 6];
  const score = partsToScore(
    [{ name: 'Vocals', role: 'melody', notes: voice }, { name: 'Other', role: 'harmony', notes: other }],
    { title: 'Pop test', beats, downbeats },
  );
  // Bleed duplicate at beat 8 (t=4.0s) should appear only once in score.notes
  const at8 = score.notes.filter((n) => Math.abs(n.start - 8) < 0.1 && n.midi === 67);
  assert.equal(at8.length, 1);
  // Stitched melody should include the instrumental intro before the vocal enters
  assert.ok(score.melody.some((n) => n.start < 4), 'melody should include instrumental intro');
  assert.ok(score.melody.some((n) => n.start >= 8 && n.midi === 67), 'melody should retain vocal notes');
});

test('rhythmAnalysis preserves fast orchestral tempo and detects 10/8 Samai Thaqil meter', () => {
  // Fast classical allegro at 214 bpm (beat period 0.2804s)
  const fastBeats = Array.from({ length: 24 }, (_, i) => i * (60 / 214));
  const fastDown = fastBeats.filter((_, i) => i % 4 === 0);
  const fastNotes = fastBeats.slice(0, 16).map((t, i) => ({ midi: 60 + (i % 7), start: t, dur: 0.24 }));
  const rFast = rhythmAnalysis(fastNotes, { beats: fastBeats, downbeats: fastDown });
  assert.ok(rFast.bpm >= 205 && rFast.bpm <= 222, `expected ~214 bpm, got ${rFast.bpm}`);
  assert.deepEqual(rFast.time, [4, 4]);

  // 10/8 Sama'i Thaqil: 5 quarter-note beats per bar (downbeats every 5 beats)
  const samaiBeats = Array.from({ length: 21 }, (_, i) => i * 0.9);
  const samaiDown = [0, 4.5, 9.0, 13.5, 18.0];
  const samaiNotes = samaiBeats.slice(0, 16).map((t, i) => ({ midi: 67 + [0, 2, 3, 5, 7][i % 5], start: t, dur: 0.4 }));
  const rSamai = rhythmAnalysis(samaiNotes, { beats: samaiBeats, downbeats: samaiDown });
  assert.deepEqual(rSamai.time, [10, 8]);
});

test('recognizeChords fuses audio harmonic and bass chroma to recover chords when notes are sparse', () => {
  // Notes only contain the melody (G5 over C major, then A5 over F major)
  const notes = [
    { midi: 79, start: 0, dur: 4 },
    { midi: 81, start: 4, dur: 4 },
  ];
  const segs = [{ start: 0, end: 4, strong: true, bar: 0 }, { start: 4, end: 8, strong: true, bar: 1 }];
  // Audio chroma at 0.25s hop (tempo 120 -> 1 beat = 0.5s; 4 beats = 2.0s -> frames 0..7 are C maj, 8..15 are F maj)
  const cMaj = [1, 0, 0, 0, 0.9, 0, 0, 0.85, 0, 0, 0, 0];
  const fMaj = [0.85, 0, 0, 0, 0, 1, 0, 0, 0, 0.9, 0, 0];
  const cBass = [1, 0, 0, 0, 0, 0, 0, 0.3, 0, 0, 0, 0];
  const fBass = [0.3, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0];
  const chroma = {
    hop: 0.25,
    hpcp: [...Array(8).fill(cMaj), ...Array(8).fill(fMaj)],
    bass: [...Array(8).fill(cBass), ...Array(8).fill(fBass)],
  };
  const beatToSec = (qn) => qn * 0.5;
  const chords = recognizeChords(notes, segs, { tonic: 0, mode: 'major' }, { chroma, beatToSec });
  assert.equal(chords[0].root, 0); assert.equal(chords[0].quality, 'maj');
  assert.equal(chords[1].root, 5); assert.equal(chords[1].quality, 'maj');
});

test('solo voice recording gets two-hand piano accompaniment at Level 4 instead of empty reduceParts', () => {
  // Single vocal contour with rapid notes that could touch on quantization boundaries
  const contour = [];
  const pitches = [261.63, 293.66, 329.63, 349.23, 392.0, 349.23, 329.63, 293.66, 261.63, 329.63, 392.0, 261.63];
  pitches.forEach((f, idx) => {
    for (let k = 0; k < 35; k++) contour.push([idx * 0.38 + k * 0.01, f, 0.95, 0.2]);
  });
  const s = partsToScore([{ name: 'Melody', role: 'melody', contour }], { title: 'Solo vocal' });
  assert.equal(s.meta.soloMelody, true);
  const a4 = arrange(s, { level: 4, transpose: 0 });
  const lh = a4.notes.filter((n) => n.hand === 'L');
  const rh = a4.notes.filter((n) => n.hand === 'R');
  assert.ok(rh.length >= 8, 'RH should preserve vocal melody');
  assert.ok(lh.length >= 6, `LH should provide real Level 4 accompaniment, got ${lh.length}`);
  assert.notEqual(a4.meta.accompaniment, 'parts');
});

test('detectMaqam identifies Nahawand on G even when clip ends on a brief passing dominant', () => {
  // Continuous 10/8-like Nahawand on G with G cadences and a brief 0.5-beat passing D at the very end
  const notes = [
    { midi: 67, start: 0, dur: 1.0 }, { midi: 69, start: 1.0, dur: 0.25 }, { midi: 70, start: 1.25, dur: 0.25 },
    { midi: 72, start: 1.5, dur: 0.5 }, { midi: 70, start: 2.0, dur: 0.25 }, { midi: 69, start: 2.25, dur: 0.25 },
    { midi: 67, start: 2.5, dur: 1.0 }, { midi: 66, start: 3.5, dur: 0.25 }, { midi: 67, start: 3.75, dur: 1.25 },
    { midi: 63, start: 5.0, dur: 0.25 }, { midi: 62, start: 5.25, dur: 0.5 }, { midi: 66, start: 5.75, dur: 0.25 },
    { midi: 67, start: 6.0, dur: 1.25 }, { midi: 62, start: 7.25, dur: 0.5 }, // brief cutoff pickup on D
  ];
  const top = detectMaqam(notes)[0];
  assert.equal(top.maqam.id, 'nahawand');
  assert.equal(top.tonicQ, 14); // G
});

test('maqam Rast exercise preserves quarter tones in MusicXML-ready score and MIDI export', () => {
  const ex = maqamExercise('rast', { hands: true });
  const parsed = parseMidi(writeMidi(makeScore({ ...ex, tempo: 90, time: [4, 4] })));
  const qts = parsed.tracks.flatMap((t) => t.notes).filter((n) => Math.abs(n.cents ?? 0) >= 25);
  assert.ok(qts.length >= 2, 'Rast MIDI export should contain E half-flat and B half-flat');
});
