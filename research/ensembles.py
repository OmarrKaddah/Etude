"""Ensemble benchmark: renders scores with other instruments and measures the local engine.
usage: python research/ensembles.py <soundfont dir with <instrument>/<midi>.mp3> <scores.json>"""
import sys, os, json, subprocess, io, wave, time, numpy as np
sys.path.insert(0, os.path.join(os.path.dirname(__file__), '..', 'companion')); import engine as E
SF, SCORES = sys.argv[1], {s['name']: s for s in json.load(open(sys.argv[2]))}; SR = 44100; rng = np.random.default_rng(0); bank = {}
def smp(i, m):
    if (i, m) not in bank:
        x = np.frombuffer(subprocess.run(['ffmpeg', '-v', 'error', '-i', f'{SF}/{i}/{m}.mp3', '-ac', '1', '-ar', str(SR), '-f', 'f32le', '-'], capture_output=True).stdout, np.float32).copy(); s = int(np.argmax(np.abs(x) > np.abs(x).max() * .05)); bank[i, m] = x[max(0, s - 50):] / (np.abs(x).max() + 1e-9)
    return bank[i, m]
def play(notes, inst, gain, pan, n, sustain):
    y = np.zeros(n, np.float32)
    for m, t, d in notes:
        s = smp(inst, m); L = int((d + .08) * SR)
        if sustain and L > len(s) * .7:  # loop the steady part
            b = int(len(s) * .62); f = 2000; tail = s[b - f:b]; a0 = int(len(s) * .3); c = np.correlate(s[a0:a0 + f + 1500], tail, 'valid') / np.sqrt(np.convolve(s[a0:a0 + f + 1500] ** 2, np.ones(f), 'valid') + 1e-9); a = a0 + int(c.argmax()); body = s[a:b];  # loop in phase, or the level dips at every join
            r = np.linspace(0, 1, f); out = s[:b].copy()
            while len(out) < L: out[-f:] = out[-f:] * (1 - r) + body[:f] * r; out = np.concatenate([out, body[f:]])
            s = out
        s = s[:L].copy(); k = min(len(s), int(.07 * SR)); s[-k:] *= np.linspace(1, 0, k); i = int(t * SR); s = s[:n - i]; y[i:i + len(s)] += s * (.8 + .2 * rng.random())
    y /= np.abs(y).max() + 1e-9; return np.stack([y * gain * (1 - pan), y * gain * pan])
def section(name, bars_qn, bpm, start=0):
    N = [n for n in SCORES[name]['notes'] if start <= n[1] < start + bars_qn]; k = 60 / bpm; return [(int(n[0]), (n[1] - start) * k + .4, n[2] * k * .95, n[3]) for n in N]
def split(N):
    R = [n for n in N if n[3]]; L = [n for n in N if not n[3]]; top = {}; low = {}
    for n in R: q = round(n[1], 2); top[q] = max(top.get(q, n), n, key=lambda v: v[0])
    for n in L: q = round(n[1], 2); low[q] = min(low.get(q, n), n, key=lambda v: v[0])
    mel, bas = list(top.values()), list(low.values()); inner = [n for n in N if n not in mel and n not in bas]; return [[(m, t, d) for m, t, d, _ in p] for p in (mel, bas, inner)]
def drums(n, bpm):
    y = np.zeros(n, np.float32); b = 60 / bpm; t = .4; i = 0
    while t < n / SR - .5:
        k = int(.12 * SR); q = np.arange(k) / SR; s = np.sin(2 * np.pi * (50 * q + 6 * np.exp(-q * 40))) * np.exp(-q * 22) if i % 4 in (0, 2) and i % 2 == 0 else rng.standard_normal(k) * np.exp(-q * (30 if i % 4 == 2 else 90)) * .5; a = int(t * SR); y[a:a + k] += s; t += b / 2; i += 1
    return np.stack([y, y]) * .5
ENS = {
    'orchestra': ('Swan_Lake.mxl', 48, 76, dict(mel=('MusyngKite_oboe', .5, .55), bass=('MusyngKite_contrabass', .5, .6), inner=('MusyngKite_string_ensemble_1', .45, .45)), False),
    'string quartet': ('Canon_in_D_easy.mxl', 48, 72, dict(mel=('MusyngKite_violin', .55, .4), bass=('MusyngKite_cello', .5, .6), inner=('MusyngKite_violin', .35, .55)), False),
    'voice and piano': ('Greensleeves_for_Piano_easy_and_beautiful.mxl', 45, 96, dict(mel=('MusyngKite_voice_oohs', .6, .5), bass=('fluid_grand', .5, .45), inner=('fluid_grand', .45, .45)), False),
    'pop band': ('Bella_Ciao.mxl', 48, 110, dict(mel=('MusyngKite_voice_oohs', .6, .5), bass=('MusyngKite_electric_bass_finger', .5, .5), inner=('MusyngKite_acoustic_guitar_nylon', .5, .35)), True),
    'solo guitar': ('Greensleeves_for_Piano_easy_and_beautiful.mxl', 45, 90, dict(mel=('MusyngKite_acoustic_guitar_nylon', .6, .5), bass=('MusyngKite_acoustic_guitar_nylon', .5, .5), inner=('MusyngKite_acoustic_guitar_nylon', .4, .5)), False),
    'winds': ('Ave_Maria_D839_-_Schubert_-_Solo_Piano_Arrg..mxl', 48, 70, dict(mel=('MusyngKite_flute', .5, .5), bass=('MusyngKite_french_horn', .5, .6), inner=('MusyngKite_clarinet', .42, .4)), False),
    'brass and strings': ('Beethoven_Symphony_No._5_1st_movement_Piano_solo.mxl', 40, 60, dict(mel=('MusyngKite_trumpet', .5, .5), bass=('MusyngKite_contrabass', .5, .6), inner=('MusyngKite_string_ensemble_1', .42, .4)), False),
    'choir and piano': ('Canon_in_D.mxl', 40, 80, dict(mel=('MusyngKite_choir_aahs', .5, .5), bass=('fluid_grand', .5, .6), inner=('fluid_grand', .42, .4)), False),
}
def wavb(x):
    b = io.BytesIO(); w = wave.open(b, 'wb'); w.setnchannels(2); w.setsampwidth(2); w.setframerate(SR); w.writeframes((np.clip(x, -1, 1).T * 32767).astype('<i2').tobytes()); w.close(); return b.getvalue()
if __name__ == '__main__':
    out = os.path.join(os.path.dirname(__file__), '.cache', 'ens'); os.makedirs(out, exist_ok=True); only = sys.argv[3:]
    for name, (sc, qn, bpm, parts, dr) in ENS.items():
        if only and name not in only: continue
        mel, bas, inn = split(section(sc, qn, bpm)); n = int((max(t + d for p in (mel, bas, inn) for _, t, d in p) + 1) * SR); x = np.zeros((2, n), np.float32)
        for p, k in ((mel, 'mel'), (bas, 'bass'), (inn, 'inner')):
            i, g, pan = parts[k]; x += play(p, i, g, pan, n, not any(z in i for z in ('grand', 'guitar', 'bass_finger')))
        if dr: x += drums(n, bpm)
        x /= np.abs(x).max() * 1.1; data = wavb(x); open(f'{out}/{name.replace(" ", "_")}.wav', 'wb').write(data); t0 = time.time(); r, st = E.analyse(data, 'auto'); el = time.time() - t0
        json.dump(dict(name=name, seconds=n / SR, took=el, result=r, truth=dict(mel=mel, bass=bas, inner=inn), bpm=bpm), open(f'{out}/{name.replace(" ", "_")}.json', 'w'))
        print(f'{name:18s} {n / SR:.0f}s of audio in {el:.0f}s ', [(t['name'], len(t.get('notes', t.get('contour', [])))) for t in r['tracks']], flush=True)
    subprocess.run(['node', os.path.join(os.path.dirname(__file__), 'ensembles.mjs'), out])
