"""Shared front end of the Étude ear. web/js/ear.js implements exactly the same maths."""
import numpy as np

SR, HOP, NL, NS = 22050, 441, 4096, 1024   # 20 ms hop; 186 ms and 46 ms windows, both ending "now"
NB, NK, LO = 310, 88, 21                   # 36 log-spaced bins per octave from A0

def filterbank(n):
    hz = SR / n
    f = 27.5 * 2 ** ((np.arange(NB) - 1) / 36)
    k = np.arange(n // 2 + 1) * hz
    W = np.zeros((NB, len(k)), np.float32)
    for i, fc in enumerate(f):
        half = max(fc * (2 ** (1 / 36) - 1), hz)
        w = np.maximum(0, 1 - np.abs(k - fc) / half)
        W[i] = w / w.sum()
    return W

_FB = {n: filterbank(n) for n in (NL, NS)}
_WIN = {n: np.hanning(n + 1)[:n].astype(np.float32) for n in (NL, NS)}

def features(x):
    """x: mono float32 at SR. Returns [T, 2, NB]; frame t ends at sample (t+1)*HOP."""
    T = len(x) // HOP
    out = np.zeros((T, 2, NB), np.float32)
    pad = np.concatenate([np.zeros(NL, np.float32), x])
    for c, n in enumerate((NL, NS)):
        idx = np.arange(T)[:, None] * HOP + HOP + NL - n + np.arange(n)[None]
        for a in range(0, T, 512):
            fr = pad[idx[a:a + 512]] * _WIN[n]
            mag = np.abs(np.fft.rfft(fr, axis=1)).astype(np.float32) * (2 / _WIN[n].sum())
            out[a:a + 512, c] = np.log10(mag @ _FB[n].T + 1e-5) * 0.5 + 1.5
    return out
