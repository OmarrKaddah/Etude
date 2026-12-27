# What to do next

**1. A benchmark of real recordings.** The biggest gap. The
[RWC Music Database](https://zenodo.org/records/17177919) (CC BY-NC 4.0) has 315 real recordings,
100 of them pop songs, and [aligned notes, melody, chords and beats](https://github.com/rwc-music/rwc-annotations).
Split it into songs to tune on and songs to score only at the end. Measure four things: notes, tune,
beats and bar lines, and chords.

**2. Arabic songs.** No open set of Egyptian songs with aligned notes was found. Two ways forward:
ensembles rendered from public-domain melodies with darbuka, accordion, oud, strings and quarter tones,
where every note is known; and recordings you own paired with scores you have.

**3. A score without an answer key.** Play the arrangement back and compare its harmony, tune and beat
with the original. Check first, on songs with known notes, that this agrees with the real score.

**4. Known weak spots**

| Problem | Where | Start with |
|---|---|---|
| Fast repeated notes in brass and strings (0.58) | `poly_notes` in `companion/engine.py` | Onset detection, or a multi-instrument model |
| Quick flute and oboe lines lost (22% and 57% of the tune) | `mixed_notes` | Slow attacks fall outside the timing window |
| Extra notes beside a voice (precision 0.68) | `web/js/pitch.js` | The renderer's sample loop caused part of it; check on real singing |
| Tempo wrong on soft music | `beats` | Test Beat This! first |
| Dense classical pieces lose recall (0.86 to 0.87) | `research/ear/train.py` | More training on fast, pedalled music |

**5. Then** test on a real piano, and fit the difficulty weights in `arranger/difficulty.js` to a
labelled corpus.
