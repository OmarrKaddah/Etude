# Accuracy

## What this is measured on

Everything here is synthetic: real instrument samples, played by a program from known notes. That
makes the answer key exact, and the test easier than real life. Not measured: live playing by a
person, commercial recordings, and any microphone.

A note counts when its pitch is right and its start is within 100 ms. **Precision** is the share of
reported notes that were really played, **recall** the share of played notes that were found, and
**F1** combines them.

## The ear

`npm run bench`. Eight pieces, human timing, four rooms, on two pianos kept out of training. Notes in
total: 9,256. Results: `research/results/listening.json`.

| | Precision | Recall | F1 |
|---|---|---|---|
| **All takes** | 0.963 | 0.925 | **0.943** |
| Salamander piano | 0.963 | 0.918 | 0.940 |
| FluidR3 piano | 0.963 | 0.931 | 0.947 |
| Close, quiet room | 0.965 | 0.931 | 0.948 |
| Laptop on the piano | 0.969 | 0.935 | 0.952 |
| Old upright, 28 cents flat | 0.958 | 0.925 | 0.941 |
| Noisy, echoing room | 0.959 | 0.908 | 0.933 |
| Twinkle (level 1) | 0.984 | 0.979 | 0.981 |
| Ode to Joy (level 1) | 0.981 | 0.974 | 0.977 |
| Minuet, arranged (level 2) | 0.964 | 1.000 | 0.982 |
| Prelude in C (level 3) | 0.987 | 1.000 | 0.994 |
| Gymnopédie (level 3) | 0.940 | 0.923 | 0.931 |
| Für Elise (level 4) | 0.954 | 0.946 | 0.950 |
| Waltz in A minor (level 4) | 0.952 | 0.868 | 0.908 |
| The Entertainer (level 5) | 0.971 | 0.864 | 0.915 |

Training used other pianos (the MusyngKite and FatBoy soundfonts). Some of the test pieces may share
composers or passages with the training scores; the pianos are what is held out.

### What moved it

| Change | Effect |
|---|---|
| Hand-written spectral detector (the starting point) | 0.75 to 0.81 on Salamander, by room |
| Trained network, certainty 0.55 | 0.915 on Salamander, 0.928 on FluidR3 |
| Certainty raised to 0.8, chosen on FluidR3 (levels 1 to 3) | 0.947 to 0.977 there; 0.930 to 0.967 on Salamander, which was not used to choose it |

`research/thresholds.mjs` repeats the last step.

## Whole ensembles

`research/ensembles.py` builds ensembles from instrument samples and runs the engine from audio to
notes. Results: `research/results/ensembles.json`. "Tune" is the share of the melody that was found.

| | Precision | Recall | F1 | Tune |
|---|---|---|---|---|
| Choir and piano | 0.93 | 1.00 | 0.966 | 1.00 |
| Solo guitar | 0.93 | 0.97 | 0.949 | 0.92 |
| String quartet | 0.89 | 0.97 | 0.928 | 0.94 |
| Orchestra (oboe, strings, basses) | 1.00 | 0.86 | 0.922 | 0.57 |
| Band with drums | 0.77 | 0.86 | 0.814 | 1.00 |
| Voice and piano | 0.68 | 1.00 | 0.811 | 1.00 |
| Winds | 0.97 | 0.66 | 0.782 | 0.22 |
| Brass and strings, fast repeated notes | 0.59 | 0.57 | 0.581 | 0.60 |
| **Mean** | 0.85 | 0.86 | **0.844** | 0.78 |

**These eight were also used for tuning**, so expect less on new material, and less again on dense,
mastered recordings.

### What moved it

- Basic Pitch frames now carry their own time. Counting them drifted 8.5 ms per window, about 170 ms
  after twenty.
- Transkun joined Basic Pitch, with the agreement rule described in
  [ARCHITECTURE.md](ARCHITECTURE.md). Transcription alone rose from about 0.68 to 0.85.
- Sung notes stopped splitting on vibrato: choir and piano rose from 0.79 to 0.95.
- The fallback beat tracker starts from 90 bpm. It had doubled five of the eight tempos; now four of
  those five are right and winds is still wrong (83 for 70). This came after the table above.

## Quarter tones

`tests/pitch.test.mjs`: 36 synthetic melodies, the twelve maqamat in three voices each. All 36 were
correctly judged to contain quarter tones or not.

## Not tested

- A real piano, player and microphone.
- Six-stem Demucs and Beat This!, which the start scripts install. The ensemble table used four-stem
  Demucs and librosa.
- A real Ollama model. The path was tested with a stand-in server.
- `start.bat` on Windows. `start.sh --lite` was tested on Linux.
- Camera fingering, which is experimental.
