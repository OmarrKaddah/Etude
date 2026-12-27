"""Runs Étude's local engine on the multi-genre real-audio benchmark (or custom user songs)
and triggers research/real_eval.mjs to score extraction, sheet music, and piano arrangement.

Usage:
  .venv/bin/python research/real_bench.py --tag baseline --split dev
  .venv/bin/python research/real_bench.py --tag iter3 --split all
  .venv/bin/python research/real_bench.py --tag custom --custom-dir /path/to/my_songs
"""
import argparse, json, os, subprocess, sys, time
from pathlib import Path
import numpy as np

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / 'companion'))
import engine as E

BENCH_DIR = ROOT / 'research' / '.cache' / 'real_bench'
RUNS_DIR = BENCH_DIR / 'runs'
STEM_CACHE = BENCH_DIR / 'stem_cache'


def load_custom_manifest(custom_dir: Path):
    """Build benchmark entries from a user folder of <song>.mp3/.wav + <song>.mid pairs."""
    sys.path.insert(0, str(ROOT / 'research'))
    from fetch_benchmark import parse_midi_truth
    items = []
    for audio in sorted(custom_dir.iterdir()):
        if audio.suffix.lower() not in ('.mp3', '.wav', '.flac', '.ogg', '.m4a'):
            continue
        mid = audio.with_suffix('.mid')
        if not mid.exists():
            mid = audio.with_suffix('.midi')
        notes, mel = parse_midi_truth(mid, 0.0, 600.0) if mid.exists() else ([], [])
        items.append(dict(
            id=audio.stem, category='custom', split='custom', kind='auto',
            audio=str(audio), duration=0.0, bpm=None, meter=None, maqam=None, quarter=False,
            beats=[], downbeats=[], melody=mel, notes=notes, chords=[],
        ))
    return items


def run_with_caches(data, kind, track_id, sep_key, tk_key):
    """Run E.analyse(), optionally reusing cached separated stems and exact-waveform Transkun notes."""
    import hashlib
    orig_sep = E.separate
    orig_tk = E.piano_notes

    if sep_key and kind not in ('piano', 'solo'):
        cache_p = STEM_CACHE / sep_key / f'{track_id}.npz'
        def cached_separate(x, progress=lambda p: None):
            if cache_p.exists():
                z = np.load(cache_p)
                stems = {k: z[k].astype(np.float32) for k in z.files}
                progress(1)
                return stems
            stems = orig_sep(x, progress)
            cache_p.parent.mkdir(parents=True, exist_ok=True)
            np.savez(cache_p, **{k: v.astype(np.float16) for k, v in stems.items()})
            return stems
        E.separate = cached_separate

    if tk_key:
        tk_dir = BENCH_DIR / 'tk_cache' / tk_key
        def cached_piano_notes(x, sr=E.SR):
            arr = np.asarray(x, dtype=np.float32)
            sig = hashlib.sha1(f'{sr}:{arr.shape}:'.encode() + arr.reshape(-1)[::257].tobytes()).hexdigest()[:16]
            p = tk_dir / f'{track_id}_{sig}.json'
            if p.exists():
                return json.loads(p.read_text())
            notes = orig_tk(x, sr)
            tk_dir.mkdir(parents=True, exist_ok=True)
            p.write_text(json.dumps(notes))
            return notes
        E.piano_notes = cached_piano_notes

    try:
        return E.analyse(data, kind)
    finally:
        E.separate = orig_sep
        E.piano_notes = orig_tk


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--tag', default='baseline')
    ap.add_argument('--split', default='dev', choices=['dev', 'test', 'all'])
    ap.add_argument('--only', nargs='*', default=None)
    ap.add_argument('--cat', nargs='*', default=None)
    ap.add_argument('--custom-dir', default=None)
    ap.add_argument('--stem-cache', default='v1', help='Cache key for stems (empty string disables cache)')
    ap.add_argument('--tk-cache', default='v1', help='Cache key for exact-waveform Transkun notes (empty disables)')
    ap.add_argument('--reuse-run', action='store_true', help='Skip Python engine if output JSON already exists for this tag')
    ap.add_argument('--no-eval', action='store_true', help='Skip running real_eval.mjs at the end (useful for parallel batches)')
    args = ap.parse_args()

    if args.custom_dir:
        manifest = load_custom_manifest(Path(args.custom_dir))
    else:
        manifest = json.loads((BENCH_DIR / 'manifest.json').read_text())

    selected = []
    for it in manifest:
        if args.split != 'all' and not args.custom_dir and it['split'] != args.split:
            continue
        if args.only and it['id'] not in args.only:
            continue
        if args.cat and it['category'] not in args.cat:
            continue
        selected.append(it)

    out_dir = RUNS_DIR / args.tag
    out_dir.mkdir(parents=True, exist_ok=True)
    print(f'[bench] tag={args.tag} split={args.split} tracks={len(selected)} engine={E.status()}', flush=True)

    for idx, it in enumerate(selected, 1):
        out_p = out_dir / f"{it['id']}.json"
        if args.reuse_run and out_p.exists():
            print(f"  [{idx:2d}/{len(selected)}] {it['id']:22s} (cached)", flush=True)
            continue
        data = Path(it['audio']).read_bytes()
        t0 = time.time()
        err = None
        res = None
        try:
            res, _ = run_with_caches(data, it['kind'], it['id'], args.stem_cache, args.tk_cache)
        except Exception as e:
            err = f'{type(e).__name__}: {e}'
        el = time.time() - t0
        payload = dict(meta={k: v for k, v in it.items() if k != 'audio'}, took=round(el, 2), error=err, result=res)
        out_p.write_text(json.dumps(payload))
        if err:
            print(f"  [{idx:2d}/{len(selected)}] {it['id']:22s} ERR ({el:.1f}s): {err}", flush=True)
        else:
            tr_summary = [(t['name'], len(t.get('notes', t.get('contour', [])))) for t in res['tracks']]
            print(f"  [{idx:2d}/{len(selected)}] {it['id']:22s} {el:5.1f}s  beats={len(res.get('beats',[])):3d}  tracks={tr_summary}", flush=True)

    if not args.no_eval:
        cmd = ['node', str(ROOT / 'research' / 'real_eval.mjs'), str(out_dir), args.tag]
        subprocess.run(cmd, check=True)


if __name__ == '__main__':
    main()
