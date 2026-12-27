"""Synthesises training audio: many pianos, rooms, microphones, noises and playing styles."""
import sys, json, os, subprocess, numpy as np
from scipy.signal import fftconvolve, lfilter
from common import *
ROOT = os.environ.get('SF_DIR', '/tmp/sfd'); BSR = 44100
rng = np.random.default_rng(int(sys.argv[3]) if len(sys.argv) > 3 else 0)
PIANOS = [('mk_grand', 5), ('fb_grand', 5), ('MusyngKite_bright_acoustic_piano', 3), ('FatBoy_bright_acoustic_piano', 3), ('MusyngKite_honkytonk_piano', 2), ('FatBoy_honkytonk_piano', 2),
          ('MusyngKite_harpsichord', 1), ('FatBoy_harpsichord', 1), ('MusyngKite_reed_organ', 1), ('FatBoy_reed_organ', 1)]
bank = {}
def load(name):
    if name not in bank:
        d = {}
        for m in range(21, 109):
            raw = subprocess.run(['ffmpeg', '-v', 'error', '-i', f'{ROOT}/{name}/{m}.mp3', '-af', 'lowpass=f=10000', '-ac', '1', '-ar', str(BSR), '-f', 'f32le', '-'], capture_output=True).stdout
            x = np.frombuffer(raw, np.float32).copy(); pk = np.abs(x).max() + 1e-9
            s = int(np.argmax(np.abs(x) > pk * 0.03)); x = x[max(0, s - 60):] / pk
            # give single-layer samples a long natural ring instead of the sample's cut-off
            d[m] = x
        bank[name] = d
    return bank[name]
scores = json.load(open(sys.argv[1]))
def style_score():
    s = scores[rng.integers(len(scores))]; n = np.array(s['notes']); tot = n[:, 1].max()
    span = rng.uniform(20, 60); a = rng.uniform(0, max(0.1, tot - span)); n = n[(n[:, 1] >= a) & (n[:, 1] < a + span)].copy(); n[:, 1] -= a
    bpm = np.clip(s['tempo'], 40, 150) * rng.uniform(0.35, 1.1); k = 60 / bpm
    if rng.random() < .3: n = n[n[:, 3] == rng.integers(2)]
    n[:, 0] += rng.integers(-6, 7); return [(int(m), t * k, d * k) for m, t, d, _ in n]
def style_beginner():
    out, t = [], 0.; c = rng.integers(48, 77); p = c; beat = rng.uniform(.25, 1.1); lh = rng.random() < .5
    for i in range(rng.integers(20, 60)):
        r = rng.random()
        if r < .25: pass
        elif r < .8: p += rng.choice([-2, -1, 1, 2, 3, -3])
        else: p += rng.choice([-7, -5, 5, 7, 12, -12, 4, -4])
        p = int(np.clip(p, 36, 96)); d = beat * rng.choice([.5, 1, 1, 1, 2]); out.append((p, t, d * rng.uniform(.5, 1.05)))
        if lh and i % 4 == 0:
            b = int(rng.integers(33, 58)); 
            for q in ([b], [b, b + 7], [b, b + 4, b + 7], [b, b + 3, b + 7], [b, b + 12])[rng.integers(5)]: out.append((q, t, d * 2))
        t += d
    return out
def style_random():
    out, t = [], 0.
    while t < 40:
        for q in rng.choice(np.arange(21, 109), rng.integers(1, 7), replace=False): out.append((int(q), t + rng.uniform(0, .02), rng.uniform(.1, 2.5)))
        t += rng.exponential(.45) + .06
    return out
def render(sec):
    notes = [style_score, style_beginner, style_random][rng.choice(3, p=[.58, .3, .12])]()
    names = [p[0] for p in PIANOS]; w = np.array([p[1] for p in PIANOS], float); name = names[rng.choice(len(names), p=w / w.sum())]
    B = load(name); N = int(sec * SR); x = np.zeros(N, np.float32); g = rng.uniform(-35, 35); sp = rng.uniform(0, 10); ck = rng.normal(0, sp, 128)
    ped = rng.uniform(.2, 2.5) if rng.random() < .4 else 0; dyn = rng.uniform(.05, .3); lab = []; jit = rng.uniform(0, .02); organ = 'organ' in name
    for m, t, d in notes:
        t = t + .3 + rng.normal(0, jit)
        if not 21 <= m <= 108 or t < 0 or t > sec - .15: continue
        d = max(.07, d * rng.uniform(.6, 1.05)) + ped; v = np.clip(rng.normal(.55, dyn), .08, 1)
        s = B[m]; n = min(int((d + .5) * SR), N - int(t * SR)); pos = np.arange(n) * (BSR / SR * 2 ** ((g + ck[m]) / 1200))
        y = np.interp(pos, np.arange(len(s)), s, right=0).astype(np.float32)
        if len(s) < pos[-1] or organ is False: y *= np.exp(-np.arange(n) / SR * rng.uniform(.0, .4))
        if v < .5 and rng.random() < .7:  # soft notes are duller
            a = .25 + v; y = lfilter([a], [1, a - 1], y).astype(np.float32)
        rel = int(d * SR)
        if rel < n: y[rel:] *= np.exp(-np.arange(n - rel) / (rng.uniform(.02, .12) * SR))
        i = int(t * SR); x[i:i + n] += y * v ** 1.3; lab.append((m, t, min(d, sec - t)))
    if rng.random() < .75:  # room
        rt = rng.uniform(.15, 1.1); L = int(rt * SR); ir = rng.standard_normal(L) * 10 ** (-3 * np.arange(L) / L); ir[:int(rng.uniform(.002, .015) * SR)] = 0; ir *= rng.uniform(.1, .9) / np.sqrt((ir ** 2).sum()); ir[0] = 1
        x = fftconvolve(x, ir)[:N].astype(np.float32)
    # microphone colour: random tilt and band limits
    if rng.random() < .7:
        a = np.exp(-2 * np.pi * rng.uniform(30, 220) / SR); x = lfilter([a, -a], [1, -a], x).astype(np.float32)
    if rng.random() < .5:
        b = 1 - np.exp(-2 * np.pi * rng.uniform(2500, 9000) / SR); x = lfilter([b], [1, b - 1], x).astype(np.float32)
    rms = np.sqrt((x ** 2).mean()) + 1e-6
    nz = rng.standard_normal(N); col = rng.uniform(0, .98); nz = lfilter([1], [1, -col], nz); nz /= nz.std(); x += nz.astype(np.float32) * rms * 10 ** (-rng.uniform(12, 55) / 20)
    if rng.random() < .15: x += (rms * 10 ** (-rng.uniform(15, 35) / 20) * np.sign(np.sin(2 * np.pi * 50 * np.arange(N) / SR))).astype(np.float32)
    if rng.random() < .25:  # metronome clicks, knocks, pedal thumps
        t = rng.uniform(0, 1); st = rng.uniform(.35, 1.2); reg = rng.random() < .6
        while t < sec - .1:
            n = int(rng.uniform(.004, .05) * SR); k = rng.standard_normal(n) * np.exp(-np.arange(n) / n * 5); fc = rng.uniform(.05, .9); k = lfilter([fc], [1, fc - 1], k)
            i = int(t * SR); x[i:i + n] += (k / (np.abs(k).max() + 1e-9) * rms * rng.uniform(.5, 6)).astype(np.float32); t += st if reg else rng.exponential(st) + .05
    x *= 10 ** (-rng.uniform(0, 32) / 20) / (np.abs(x).max() + 1e-6)
    return x, lab
if __name__ == '__main__':
    out, minutes = sys.argv[2], float(sys.argv[4]); SEC = 30; K = int(minutes * 2); T = SEC * SR // HOP
    F = np.lib.format.open_memmap(out + '_x.npy', 'w+', np.float16, (K, T, 2, NB)); Y = np.zeros((K, T, NK), np.uint8)  # bits: 1 onset, 2 ignore, 4 sounding
    for k in range(K):
        x, lab = render(SEC); F[k] = features(x)[:T]
        end = (np.arange(T) + 1) * HOP / SR
        for m, t, d in lab:
            i = m - LO; dt = end - t
            Y[k, (dt > .06) & (end < t + d), i] |= 4
        for m, t, d in lab:
            i = m - LO; dt = end - t
            Y[k, (dt > .015) & (dt < .125), i] |= 2
        for m, t, d in lab:
            i = m - LO; dt = end - t; Y[k, (dt >= .035) & (dt <= .085), i] = (Y[k, (dt >= .035) & (dt <= .085), i] | 1) & ~np.uint8(2)
        if k % 40 == 0: print(k, K, flush=True)
    np.save(out + '_y.npy', Y)
