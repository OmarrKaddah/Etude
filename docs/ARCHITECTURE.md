# How Étude works

Three jobs: follow someone playing, turn a recording into piano music, and decide what to practise
next. Everything meets in one score format (`web/js/score.js`): notes with a pitch, a start and a
length in quarter notes, a hand, and an optional offset in cents for quarter tones.

## 1. Following you

```
microphone ─ capture-worklet ─ ear-worker (network) ─ follower ─ report ─ second listen ─ coach
MIDI keyboard ────────────────────────────────────────┘
```

**The ear** (`web/js/ear.js`, trained by `research/ear`). Audio at 22.05 kHz becomes two spectra every
20 ms, both ending at the present moment: 186 ms long for pitch, 46 ms for attacks, with 36 bins to
the octave. For each of the 88 keys the network gathers ten partials (0.5 to 10 times the
fundamental), then runs a small dense layer, a convolution across keys, a GRU over time, and another
convolution across keys. The weights are shared by all keys, 56,250 in total. The convolutions let a
key be explained away by its neighbours' overtones; the GRU remembers what is already ringing. It
outputs the probability that each key was struck, and that it is sounding. It is plain JavaScript in a
worker; a test checks it against the PyTorch model.

**Certainty.** A note counts as heard at once when the network is sure (0.8). A less certain one can
still confirm a note the score expects, but never counts as a mistake. Doubtful notes an octave, a
twelfth or two octaves from something sounding are ignored.

**The follower** (`follower.js`) has three modes. *Waits for you* stops at each chord until it is
played. *In time* compares with the metronome. *Your own pace* aligns a whole take, tempo changes
included.

**The second listen** (`second.js`) hears the recorded take again with a larger model. It may turn a
missed note into a right one, or withdraw an extra note. It never adds a mistake.

**The coach** (`coach.js`) receives the measurements and puts them into words. It does not judge the
playing itself.

## 2. A recording into piano music

```
audio ─ Demucs ─┬ voice / mono lead ── PESTO + harmonic STFT (or CREPE) ─ pitch contour ──┐
                ├ bass ─────────────── PESTO / CREPE ─ pitch contour ─────────────────────┤
                ├ piano ────────────── Transkun ──────────────────────────────────────────┼─ dedup & shared beat ─ two hands ─ fingering
                ├ guitar, rest ─────── Transkun + Basic Pitch (or mono lead contour) ─────┤
                ├ non-drum mix ─────── CQT harmonic & bass chroma (chord fusion) ─────────┤
                └ drums, bass ──────── Beat This! (beats, downbeats, meter) ──────────────┘
```

`companion/engine.py` does the left half, `web/js/song.js` and `web/js/arranger/` the right.

**Two transcribers.** Transkun is rarely wrong on struck and plucked sounds. Basic Pitch also hears
bows and winds. Every Transkun note is kept; Basic Pitch fills the gaps using a quiet-gated onset
detector when its confidence passes a bar tuned by stem agreement. When a recording has no separate
vocal stem and its `other` or `guitar` stem is monophonic (e.g. solo oud, nay, or violin), it is
tracked directly as a microtonal lead contour so quarter tones are preserved.

**Voice to notes** (`pitch.js`). A pitch-class-balanced circular mean estimates concert tuning
without letting a single microtonal degree pull the reference. Quarter-tone detection checks for
tight neutral-interval clusters (with windowed *sayr* modulation support) while guarding Western
12-TET bands against false triggers. Neighbouring notes on one pitch are joined unless the level
really dipped between them, and phrase-opening vocal scoops are absorbed.

**Two hands** (`arranger/`). Cross-stem bleed duplicates are merged and long vocal gaps are filled
from instrumental skylines. Levels 1 to 3 keep the tune and write an accompaniment from chords
recognised by fusing transcribed notes with the recording's CQT harmonic and bass chroma. Levels 4
and 5 reduce the actual parts with voice-leading continuity (while keeping solo-voice recordings in
accompaniment mode). Modal and 10/8 Sama'i music gets an authentic drone or *iqa'* pulse instead of
invented Western chords. Fingering is dynamic programming over a stretch-and-crossing cost.

## 3. Maqam

`maqam.js` holds twelve maqamat on the 24-tone grid: Rast, Suznak, Nairuz, Bayati, Saba, Huzam, Hijaz,
Hijazkar, Nahawand, Kurd, Ajam and Nikriz. It also detects the maqam of a melody, plays iqa'at to
practise over, and moves quarter tones to the nearest key for an acoustic piano.

Accidentals use the nearest name on the line of fifths, so Hijaz on D is written E♭ F♯ and not
E♭ G♭. The key signature is the one that spells most of the scale as written.

## 4. What to practise

`store.js` keeps a grade for each bar, hand and piece (plus saved pieces and optional play-along
backing tracks in IndexedDB, with automatic `localStorage` migration and fallback), with a date when
each bar is next due. `session.js` builds the day from that: a warm-up, the weakest bars, new bars,
some reading, then playing through. It is arithmetic, not a model.

## The local server

`companion/server.py` uses only the Python standard library to start. It listens on this computer
only, checks the host name to stop DNS rebinding, and requires a header other websites cannot send.
Each model is optional; without any, the page still works.
