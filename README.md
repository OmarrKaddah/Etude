# Étude

A piano tutor that listens to a real piano, follows the score, and coaches you. It runs in the
browser, and its larger models run on your own computer.

![The home screen: a candlelit piano you can play](docs/home.jpg)

**[Try it in the browser](https://claude.ai/artifact/VVqu4asEXe1v8s7ciEqUcc)**, or run it on your own
computer for the larger models.

## Start

You need [Python](https://www.python.org/downloads/) 3.10 or newer, and
[Git](https://git-scm.com/downloads) (or use Code → Download ZIP).

```sh
git clone https://github.com/OmarrKaddah/Etude
cd Etude
start.bat          # Windows
./start.sh         # Mac, Linux
```

Étude opens at http://localhost:8765. The first run downloads the models (a few GB); add `--lite` to
skip them and open straight away. For the coach, install [Ollama](https://ollama.com) and run
`ollama pull qwen3:8b`.

| | In the browser | With the local engine |
|---|---|---|
| Listening while you play | Yes | Yes |
| Second listen after a take | Basic Pitch | Transkun 2 |
| Turning a recording into piano | One mixed transcription, or one melody | Instruments separated, each with its own model |
| Coach | Written rules (Claude, on the hosted page) | Any Ollama model |

## What it does

- **Follows you** as you play an acoustic piano (microphone) or a MIDI keyboard. It can wait for the
  right note, keep time, or let you set the pace.
- **Concert**: notes run down a road to the keys, with streaks, multipliers and stars.
- **Marks a take twice.** Once live, then again from the recording with a larger model, which can
  forgive a mistake but never add one.
- **Turns any recording into piano.** It separates the instruments, transcribes each one, and writes
  two hands at one of five levels.
- **Plays the maqamat.** Twelve modes with real quarter tones, heard, written and played; iqa'at to
  practise over; and a nearest-key version for an acoustic piano, which cannot play a quarter tone.
- **Plans a daily session** from the bars you find hardest.

![Concert](docs/concert.jpg)

## How well does it hear?

| Test | F1 |
|---|---|
| Following a piano, two pianos it never trained on | **0.943** |
| Whole ensembles turned into notes, mean of eight | **0.844** |
| Best ensemble: choir and piano | 0.966 |
| Worst ensemble: fast brass and strings | 0.581 |

F1 combines how many notes were found with how many of those found were right; 1 is perfect. All of
it is measured on synthetic takes built from real instrument samples. **Nobody's live playing, and no
commercial recording, has been measured yet.** Method, full tables and what is untested:
[docs/ACCURACY.md](docs/ACCURACY.md).

## The songbook

*El Helwa Di* (Sayed Darwish) and *Lamma Bada Yatathanna* come with their notes. Songs by Mounir,
Umm Kulthum, Abdel Halim, Fairuz and Amr Diab are still in copyright, so the shelf holds a place for
each: add a recording you own and Étude writes it out. Keep those arrangements to yourself.

## Inside

| | |
|---|---|
| `web/` | The whole app: plain JavaScript modules, no build step. Any static host can serve it |
| `companion/` | The local engine and server ([details](companion/README.md)) |
| `research/` | Training code for the ear, and the benchmarks |
| `tests/` | JavaScript and Python tests |
| `docs/` | [How it works](docs/ARCHITECTURE.md), [accuracy](docs/ACCURACY.md), [what to do next](docs/ROADMAP.md) |

## Develop

```sh
npm install
npm test                                              # 24 tests
python -m unittest discover -s tests -p "test_*.py"   # the server; needs numpy
npm run bench                                         # the listening benchmark
```

The app needs no build: edit `web/`, reload the page.

GitHub Pages: set Settings → Pages → Source to GitHub Actions, then run the *pages* workflow from the
Actions tab. Pages gets the browser features only; the local engine needs the start script.

Run locally, your progress stays in your browser and your recordings stay on your computer.

## Licence

MIT. Samples, fonts, scores and models have their own: see [THIRD_PARTY.md](THIRD_PARTY.md).
