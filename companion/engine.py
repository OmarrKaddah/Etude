"""Étude's local engine: any recording -> separated parts -> notes, on your own machine.

    audio ── Demucs ──┬─ vocals ── CREPE ──────── pitch contour (the page turns it into notes,
                      │                           quarter tones included)
                      ├─ bass ──── CREPE ──────── contour
                      ├─ piano ─── Transkun ───── notes
                      ├─ guitar, other ── Transkun + Basic Pitch ── notes
                      └─ drums ─── beat tracking

Every model is optional. The engine reports what it found and uses the best it has; with
nothing installed it still serves the app. Nothing is uploaded anywhere.
"""
import importlib.util as iu, math, os, subprocess, sys, tempfile, threading
from pathlib import Path
try: import numpy as np
except ImportError: np = None  # bare Python: the page is served, the models are off

HERE = Path(__file__).resolve().parent
MODELS = Path(os.environ.get('ETUDE_MODELS', HERE / 'models'))
SR = 44100
has = lambda m: np is not None and iu.find_spec(m) is not None
_lock = threading.Lock(); _cache = {}


def device():
    if 'dev' not in _cache:
        import torch
        _cache['dev'] = 'cuda' if torch.cuda.is_available() else 'mps' if getattr(torch.backends, 'mps', None) and torch.backends.mps.is_available() else 'cpu'
    return _cache['dev']


def status():
    s = dict(piano='transkun' if has('transkun') else None,
             separation='demucs' if has('demucs_infer') or has('demucs') else 'htdemucs-onnx' if (MODELS / 'htdemucs.onnx').exists() and has('onnxruntime') and has('torch') else None,
             pitch='crepe' if has('torchcrepe') else None, notes='basic-pitch' if _bp_path() and has('onnxruntime') else None,
             beats='beat-this' if has('beat_this') else 'librosa' if has('librosa') else None, gpu=None)
    if has('torch'):
        try:
            import torch; s['gpu'] = torch.cuda.get_device_name(0) if device() == 'cuda' else 'Apple GPU' if device() == 'mps' else None
        except Exception: pass
    return s


def decode(data: bytes, sr=SR, channels=2):
    """Any container ffmpeg reads -> float32 [channels, n]."""
    exe = 'ffmpeg'
    if has('imageio_ffmpeg'):
        import shutil
        if not shutil.which('ffmpeg'):
            import imageio_ffmpeg; exe = imageio_ffmpeg.get_ffmpeg_exe()
    with tempfile.NamedTemporaryFile(delete=False) as f: f.write(data)
    try:
        p = subprocess.run([exe, '-v', 'error', '-i', f.name, '-vn', '-ac', str(channels), '-ar', str(sr), '-f', 'f32le', '-'], capture_output=True)
        if p.returncode: raise ValueError('That file could not be decoded: ' + p.stderr.decode(errors='ignore')[-200:])
        return np.frombuffer(p.stdout, np.float32).reshape(-1, channels).T.copy()
    finally: os.unlink(f.name)


# ------------------------------------------------------------------ separation
def _onnx_demucs(x, progress):
    """htdemucs (4 stems) through ONNX Runtime; spectrogram front end as in Demucs v4."""
    import torch, onnxruntime as ort
    if 'htd' not in _cache:
        prov = [p for p in ('CUDAExecutionProvider', 'CoreMLExecutionProvider', 'CPUExecutionProvider') if p in ort.get_available_providers()]
        o = ort.SessionOptions(); o.enable_cpu_mem_arena = False; o.enable_mem_pattern = False  # half the memory, so it fits an 8 GB laptop
        _cache['htd'] = ort.InferenceSession(str(MODELS / 'htdemucs.onnx'), o, providers=prov)
    net = _cache['htd']; names = [i.name for i in net.get_inputs()]; onames = [o.name for o in net.get_outputs()]
    SEG, HOP, N, LE, PAD = 343980, 1024, 4096, 336, 1536; win = torch.hann_window(N)
    x = torch.from_numpy(x); ref = x.mean(0); mu, sd = ref.mean(), ref.std() + 1e-8; x = (x - mu) / sd
    T = x.shape[-1]; step = int(SEG * .75); out = torch.zeros(4, 2, T); wsum = torch.zeros(T)
    w = torch.cat([torch.arange(1, SEG // 2 + 1), torch.arange(SEG - SEG // 2, 0, -1)]).float(); w /= w.max()
    starts = list(range(0, max(1, T), step))
    for k, s in enumerate(starts):
        n = min(SEG, T - s); left = (SEG - n) // 2; seg = torch.zeros(2, SEG)
        a = max(0, s - left); b = min(T, s - left + SEG); seg[:, a - (s - left):b - (s - left)] = x[:, a:b]
        p = torch.nn.functional.pad(seg[None], (PAD, PAD + LE * HOP - SEG), mode='reflect')[0]
        z = torch.stft(p, N, HOP, window=win, win_length=N, normalized=True, center=True, return_complex=True, pad_mode='reflect')[:, :-1, 2:2 + LE]
        cac = torch.view_as_real(z).permute(0, 3, 1, 2).reshape(1, 4, 2048, LE)
        o = net.run(onames, {names[0]: seg[None].numpy(), names[1]: cac.numpy()})
        m = torch.from_numpy(o[0])[0].reshape(4, 2, 2, 2048, LE).permute(0, 1, 3, 4, 2).contiguous(); zz = torch.view_as_complex(m)
        zz = torch.nn.functional.pad(zz, (2, 2, 0, 1)); ln = HOP * math.ceil(SEG / HOP) + 2 * PAD
        y = torch.istft(zz.reshape(8, 2049, -1), N, HOP, window=win, win_length=N, normalized=True, length=ln, center=True).reshape(4, 2, -1)[..., PAD:PAD + SEG] + torch.from_numpy(o[1])[0]
        out[..., s:s + n] += y[..., left:left + n] * w[left:left + n]; wsum[s:s + n] += w[left:left + n]; progress((k + 1) / len(starts))
    out = out / wsum.clamp_min(1e-6) * sd + mu; del net; _cache.pop('htd')  # make room for the next model
    return dict(zip(('drums', 'bass', 'other', 'vocals'), out.numpy()))


def separate(x, progress=lambda p: None):
    """-> {'vocals','drums','bass','other'[,'piano','guitar']}: float32 [2, n]"""
    lib = 'demucs_infer' if has('demucs_infer') else 'demucs' if has('demucs') else None
    if lib and not _cache.get('demucs_broken'):
        try:
            import importlib, torch
            if 'demucs' not in _cache: m = importlib.import_module(lib + '.pretrained').get_model('htdemucs_6s'); m.eval(); _cache['demucs'] = m
            m = _cache['demucs']; t = torch.from_numpy(x); ref = t.mean(0); mu, sd = ref.mean(), ref.std() + 1e-8
            with torch.no_grad(): y = importlib.import_module(lib + '.apply').apply_model(m, ((t - mu) / sd)[None], device=device(), split=True, overlap=.25, shifts=1 if device() != 'cpu' else 0)[0] * sd + mu
            progress(1); return {n: v.cpu().numpy() for n, v in zip(m.sources, y)}
        except Exception as e:  # weights not downloaded and no network, or out of memory
            _cache['demucs_broken'] = str(e); print('[etude] Demucs 6-stem unavailable:', str(e)[:160], file=sys.stderr)
    if (MODELS / 'htdemucs.onnx').exists(): return _onnx_demucs(x, progress)
    raise RuntimeError('No separation model. See companion/README.md')


# ------------------------------------------------------------------ transcription
def piano_notes(x, sr=SR):
    """Transkun 2: high-resolution piano transcription (Yan & Duan, 2024)."""
    import torch
    if 'tk' not in _cache:
        if not hasattr(torch.jit, 'script'): torch.jit.script = lambda f=None, *a, **k: f if f else (lambda g: g)  # newer PyTorch dropped it; plain Python gives the same result
        import transkun, moduleconf
        d = Path(transkun.__file__).parent / 'pretrained'; cm = moduleconf.parseFromFile(str(d / '2.0.conf')); net = cm['Model'].module.TransKun(conf=cm['Model'].config)
        ck = torch.load(str(d / '2.0.pt'), map_location='cpu', weights_only=False); net.load_state_dict(ck.get('best_state_dict', ck.get('state_dict')), strict=False); _cache['tk'] = net.to(device()).eval()
    net = _cache['tk']; y = x if x.ndim == 2 else np.stack([x, x])
    if sr != net.fs:
        import soxr; y = soxr.resample(y.T, sr, net.fs).T
    with torch.no_grad(): ev = net.transcribe(torch.from_numpy(np.ascontiguousarray(y.T.astype(np.float32))).to(device()), discardSecondHalf=False)
    return [dict(midi=int(e.pitch), start=float(e.start), dur=float(max(.03, e.end - e.start)), vel=int(e.velocity)) for e in ev if e.pitch > 0]


def _bp_path():
    if (MODELS / 'nmp.onnx').exists(): return MODELS / 'nmp.onnx'
    s = iu.find_spec('basic_pitch')
    p = Path(s.origin).parent / 'saved_models/icassp_2022/nmp.onnx' if s and s.origin else None
    return p if p and p.exists() else None


def poly_notes(x, sr=SR, onset=.5, frame=.3, min_len=.09, fmin=36, fmax=96):
    """Basic Pitch (Bittner et al., 2022): any pitched instrument, many notes at once."""
    import onnxruntime as ort, soxr
    if 'bp' not in _cache: _cache['bp'] = ort.InferenceSession(str(_bp_path()), providers=['CPUExecutionProvider'])
    net = _cache['bp']; FS, FH = 22050, 256; W, OV = FS * 2 - FH, 30 * FH
    y = (x.mean(0) if x.ndim == 2 else x).astype(np.float32); y = soxr.resample(y, sr, FS); n = len(y); y = np.concatenate([np.zeros(OV // 2, np.float32), y]); hop = W - OV; Os, Fs, Ts = [], [], []
    outs = [o.name for o in net.get_outputs()]
    for i in range(0, len(y), hop):
        w = y[i:i + W]; w = np.pad(w, (0, W - len(w))); r = dict(zip(outs, net.run(None, {net.get_inputs()[0].name: w[None, :, None]})))
        k = 15; nt, on = (r[next(o for o in outs if o.endswith(e))][0] for e in (':1', ':2'))  # :0 is the pitch contour
        Fs.append(nt[k:-k]); Os.append(on[k:-k]); Ts.append((i + np.arange(len(nt) - 2 * k) * FH) / FS)
    # a window yields 0.7 frames more than its hop, so every frame carries its own time (counting frames drifts 8.5 ms a window)
    F, O, at = np.concatenate(Fs), np.concatenate(Os), np.concatenate(Ts); fps = FS / FH; T = len(F)
    # onsets the network missed show up as sudden rises in the frame activation
    d = np.min([np.concatenate([np.zeros((k, 88)), F[k:] - F[:-k]]) for k in (1, 2)], 0); d[d < 0] = 0; d[:2] = 0; d = d * O.max() / (d.max() + 1e-9); O2 = np.maximum(O, d); out = []; E = F.copy()
    pk = np.zeros_like(O2, bool); pk[1:-1] = (O2[1:-1] > O2[:-2]) & (O2[1:-1] >= O2[2:]) & (O2[1:-1] >= onset)
    for t, p in sorted(zip(*np.nonzero(pk)), reverse=True):
        if not fmin <= p + 21 <= fmax: continue
        i, quiet = t + 1, 0
        while i < T - 1 and quiet < 11: quiet = quiet + 1 if E[i, p] < frame else 0; i += 1
        i -= quiet
        if (i - t) / fps < min_len: continue
        amp = float(F[t:i, p].mean()); E[t:i, max(0, p - 1):p + 2] = 0; out.append(dict(midi=int(p + 21), start=float(at[t]), dur=float(at[i] - at[t]), vel=int(np.clip(amp * 127, 20, 127)), p=round(float(O2[t, p]), 3)))
    return sorted(out, key=lambda v: v['start'])


def mixed_notes(x, sr=SR):
    """Any instruments. Transkun is almost never wrong but only hears struck and plucked strings;
    Basic Pitch hears bows and winds too but adds notes. Where the two mostly agree the sound is
    struck and Transkun decides; the less they agree, the more Basic Pitch may fill in."""
    if not status()['piano']: return poly_notes(x, sr, onset=.65, frame=.28)
    if not status()['notes']: return piano_notes(x, sr)
    sure, wide = piano_notes(x, sr), poly_notes(x, sr, onset=.65, frame=.28); near = lambda a: any(b['midi'] == a['midi'] and abs(b['start'] - a['start']) < .12 for b in sure)
    alone = [v for v in wide if not near(v)]; agree = 1 - len(alone) / len(wide) if wide else 1; bar = .65 + .25 * min(1, max(0, (agree - .35) / .15))
    return sorted(sure + [v for v in alone if v['p'] >= bar], key=lambda v: v['start'])


def contour(x, sr=SR, fmin=60., fmax=1200.):
    """CREPE (Kim et al., 2018) pitch contour every 10 ms: [[t, hz, confidence, loudness], ...]"""
    import torch, torchcrepe, soxr
    y = soxr.resample((x.mean(0) if x.ndim == 2 else x).astype(np.float32), sr, 16000); full = device() != 'cpu'
    f, c = torchcrepe.predict(torch.from_numpy(y)[None], 16000, 160, fmin, fmax, 'full' if full else 'tiny', batch_size=1024, device=device(), return_periodicity=True, decoder=torchcrepe.decode.weighted_argmax if not full else torchcrepe.decode.viterbi)
    c = torchcrepe.filter.median(c, 3)[0].cpu().numpy(); f = f[0].cpu().numpy(); n = min(len(f), len(y) // 160)
    a = np.sqrt(np.convolve(y ** 2, np.ones(400) / 400, 'same')[::160][:n] + 1e-12); quiet = a < max(a.max() * .02, 1e-4)
    return [[round(i * .01, 3), round(float(f[i]), 2), 0. if quiet[i] else round(float(c[i]), 3), round(float(a[i]), 5)] for i in range(n)]


def beats(x, sr=SR):
    y = x.mean(0) if x.ndim == 2 else x
    if has('beat_this') and not _cache.get('beat_broken'):
        try:
            from beat_this.inference import Audio2Beats
            if 'bt' not in _cache: _cache['bt'] = Audio2Beats(checkpoint_path='final0', device=device(), dbn=False)
            b, d = _cache['bt'](y, sr); return [float(v) for v in b], [float(v) for v in d]
        except Exception as e: _cache['beat_broken'] = str(e)
    if has('librosa'):
        import librosa; z = librosa.resample(y.astype(np.float32), orig_sr=sr, target_sr=22050); _, b = librosa.beat.beat_track(y=z, sr=22050, start_bpm=90, units='time'); return [float(v) for v in b], []
    return [], []


# ------------------------------------------------------------------ the whole song
def rms(x): return float(np.sqrt((x ** 2).mean()) + 1e-9)


def analyse(data: bytes, kind='auto', progress=lambda p, m: None):
    """kind: auto | piano | mix | solo. Returns (result dict, stems)."""
    if np is None: raise RuntimeError('The local models are not installed. Run the start script without --lite.')
    progress(.02, 'Decoding'); x = decode(data)
    if x.shape[1] < SR // 2: raise ValueError('That recording is too short.')
    x = x[:, :SR * 60 * 12]; st = status(); tracks, stems = [], {}; dur = x.shape[1] / SR; note = lambda name, role, notes: notes and tracks.append(dict(name=name, role=role, notes=notes))
    if kind == 'solo' and st['pitch']:
        progress(.2, 'Following the melody'); return dict(duration=dur, kind='solo', tracks=[dict(name='Melody', role='melody', contour=contour(x))], beats=beats(x)[0], downbeats=[], engine=st), {}
    if kind != 'piano' and st['separation']:
        progress(.05, 'Separating the instruments'); stems = separate(x, lambda p: progress(.05 + .5 * p, 'Separating the instruments'))
        level = {k: rms(v) for k, v in stems.items()}; top = max(level.values())
        rest = sum(level[k] ** 2 for k in level if k not in ('piano', 'other')); keys = sum(level.get(k, 0) ** 2 for k in ('piano', 'other'))
        # separation leaves scars; a recording that is only piano is better read whole
        if kind == 'auto' and level.get('piano', 0) == top and rest + level.get('other', 0) ** 2 < .03 * keys: kind = 'piano'
    if kind == 'piano':
        progress(.6, 'Transcribing the piano'); notes = piano_notes(x) if st['piano'] else poly_notes(x); note('Piano', 'piano', notes); stems = {}
    elif stems:
        loud = lambda k, r=.06: k in stems and level[k] > r * top
        if loud('vocals', .1) and st['pitch']: progress(.6, 'Following the voice'); tracks.append(dict(name='Voice', role='melody', contour=contour(stems['vocals'])))
        if loud('bass') and (st['pitch'] or st['notes']): progress(.7, 'Following the bass'); tracks.append(dict(name='Bass', role='bass', contour=contour(stems['bass'], fmin=32., fmax=420.))) if st['pitch'] else note('Bass', 'bass', poly_notes(stems['bass'], fmin=24, fmax=60))
        if loud('piano') and st['piano']: progress(.78, 'Transcribing the piano'); note('Piano', 'piano', piano_notes(stems['piano']))
        for k, nm in (('guitar', 'Guitar'), ('other', 'Strings, winds and others')):
            if loud(k) and (st['notes'] or st['piano']): progress(.86, f'Transcribing {nm.lower()}'); note(nm, 'harmony', mixed_notes(x if level[k] ** 2 > .93 * sum(v * v for v in level.values()) else stems[k]))  # alone, it is better read before separation
    elif st['notes'] or st['piano']: progress(.5, 'Transcribing everything together'); note('Everything', 'mix', mixed_notes(x))
    else: raise RuntimeError('No transcription model is installed. See companion/README.md')
    if not tracks: raise ValueError('No clear notes were found in that recording.')
    progress(.94, 'Finding the beat'); b, d = beats(stems['drums'] + stems.get('bass', 0) if stems and level['drums'] > .1 * top else x)
    return dict(duration=dur, kind=kind, tracks=tracks, beats=b, downbeats=d, engine=st, stems=sorted(k for k in stems if level[k] > .04 * top)), stems


def isolate(stems, which='piano'):
    """A WAV of one stem, or of everything except it (which='-piano')."""
    import io, wave
    y = sum(v for k, v in stems.items() if k != which[1:]) if which.startswith('-') else stems[which]; y = y / max(1., np.abs(y).max()); b = io.BytesIO()
    with wave.open(b, 'wb') as w: w.setnchannels(2); w.setsampwidth(2); w.setframerate(SR); w.writeframes((y.T * 32767).astype('<i2').tobytes())
    return b.getvalue()
