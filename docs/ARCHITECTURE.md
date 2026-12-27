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
audio ─ Demucs ─┬ voice ──────── CREPE ─ pitch contour ───┐
                ├ bass ───────── CREPE ─ pitch contour ───┤
                ├ piano ──────── Transkun ────────────────┼─ one shared beat ─ two hands ─ fingering
                ├ guitar, rest ─ Transkun + Basic Pitch ──┤
                └ drums, bass ── beats ───────────────────┘
```

`companion/engine.py` does the left half, `web/js/song.js` and `web/js/arranger/` the right.

**Two transcribers.** Transkun is rarely wrong but only hears struck and plucked sounds. Basic Pitch
also hears bows and winds, and invents notes. Every Transkun note is kept. Basic Pitch fills the gaps
if its confidence passes a bar, from 0.65 when the two rarely agree (bowed or blown music) to 0.90
when they mostly agree (struck music).

**Voice to notes** (`pitch.js`). The tuning is estimated first, then whether the music uses 12 or 24
steps to the octave. Neighbouring notes on one pitch are joined unless the level really dipped between
them, so vibrato does not become repeated notes.

**Two hands** (`arranger/`). Levels 1 to 3 keep the tune and write an accompaniment from the
recognised chords. Levels 4 and 5 reduce the actual parts: at each moment, keep the most valuable
notes two hands can reach (the tune, then the bass, then thirds and sevenths). Modal music gets a
drone instead of invented chords. Fingering is dynamic programming over a stretch-and-crossing cost.

## 3. Maqam

`maqam.js` holds twelve maqamat on the 24-tone grid: Rast, Suznak, Nairuz, Bayati, Saba, Huzam, Hijaz,
Hijazkar, Nahawand, Kurd, Ajam and Nikriz. It also detects the maqam of a melody, plays iqa'at to
practise over, and moves quarter tones to the nearest key for an acoustic piano.

Accidentals use the nearest name on the line of fifths, so Hijaz on D is written E♭ F♯ and not
E♭ G♭. The key signature is the one that spells most of the scale as written.

## 4. What to practise

`store.js` keeps a grade for each bar, hand and piece, with a date when it is next due. `session.js`
builds the day from that: a warm-up, the weakest bars, new bars, some reading, then playing through.
It is arithmetic, not a model.

## The local server

`companion/server.py` uses only the Python standard library to start. It listens on this computer
only, checks the host name to stop DNS rebinding, and requires a header other websites cannot send.
Each model is optional; without any, the page still works.
