# The local engine

`server.py` serves the app on http://localhost:8765 and runs the larger models for it. It listens
on this computer only, and refuses requests from other websites.

| Step | Model | Installed by |
|---|---|---|
| Separate voice, drums, bass, guitar, piano, the rest | Demucs v4, six stems (weights download on first use, about 55 MB) | `demucs-infer` |
| Piano, guitar, anything struck or plucked | Transkun 2 | `transkun` |
| Bows, winds, everything else | Basic Pitch | included here |
| Voice, microtonal lead and bass pitch, every 10 ms | PESTO with harmonic sub-cent refinement, or CREPE fallback | `pesto-pitch`, `torchcrepe` |
| Beats and bar lines | Beat This!, or librosa when it cannot load (weights download on first use) | `beat-this`, `librosa` |
| Coach | Any Ollama model | [ollama.com](https://ollama.com) |

Each one is optional. The app shows what it found under **Your piano → Models on this computer**.

## By hand

```sh
python3 -m venv .venv
.venv/bin/pip install torch torchaudio          # Windows with NVIDIA: add --index-url https://download.pytorch.org/whl/cu128
.venv/bin/pip install -r companion/requirements.txt
.venv/bin/python companion/server.py
```

Options: `--port 9000`, `--no-browser`. Environment: `ETUDE_LLM` picks the coach's model,
`OLLAMA_HOST` points at another Ollama, `ETUDE_MODELS` at another model folder.

## The coach

```sh
ollama pull qwen3:8b      # about 5 GB; qwen3:4b on a small laptop
```

Étude sends it the facts of a take (which bars, which notes, how early or late) and asks for a few
sentences. Without Ollama the advice comes from written rules.

## Four-stem Demucs without PyTorch Hub

If the six-stem weights cannot be downloaded, put an ONNX export of `htdemucs` at
`companion/models/htdemucs.onnx` and the engine uses it. Piano and guitar then arrive in one stem.
