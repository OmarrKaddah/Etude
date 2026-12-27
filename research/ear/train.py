"""Trains the live listener. Per-key network with weights shared across the 88 keys:
harmonic patch -> MLP -> cross-key convolution (explaining away) -> GRU over time (what is
already ringing) -> cross-key convolution -> onset and sounding probabilities."""
import sys, time, math, json, numpy as np, torch, torch.nn as nn, torch.nn.functional as F
from common import *
torch.set_num_threads(int(__import__("os").environ.get("TH", 1)))
HARM = [.5, 1, 2, 3, 4, 5, 6, 7, 8, 10]
def gather_index():
    ix = np.zeros((NK, len(HARM), 3), np.int64)
    for i in range(NK):
        for j, h in enumerate(HARM):
            for b in range(3):
                k = 1 + 3 * i + round(36 * math.log2(h)) + b - 1
                ix[i, j, b] = k if 0 <= k < NB else NB      # NB = padding slot
    return ix.reshape(NK, -1)
class Ear(nn.Module):
    def __init__(s, H=40, C=24, G=28):
        super().__init__()
        s.register_buffer('ix', torch.from_numpy(gather_index())); s.cfg = dict(H=H, C=C, G=G)
        s.lags = [(0, 0), (0, 4), (1, 0), (1, 1), (1, 2), (1, 4)]   # (window, frames ago)
        s.l1 = nn.Linear(len(HARM) * 3 * len(s.lags), H); s.emb = nn.Parameter(torch.zeros(NK, H))
        s.c1 = nn.Conv1d(H, C, 25, padding=12); s.gru = nn.GRU(C, G, batch_first=True)
        s.c2 = nn.Conv1d(G, C, 25, padding=12); s.out = nn.Linear(C + G, 2)
    def forward(s, x, h=None):                      # x [B,T,2,NB]
        B, T = x.shape[:2]; x = F.pad(x, (0, 1), value=-1.0)
        ch = []
        for w, l in s.lags:
            y = x[:, :, w]; y = torch.cat([y[:, :1].expand(-1, l, -1), y[:, :T - l]], 1) if l else y
            ch.append(y[:, :, s.ix])
        z = F.relu(s.l1(torch.cat(ch, -1)) + s.emb)               # B T K H
        z = F.relu(s.c1(z.reshape(B * T, NK, -1).transpose(1, 2))).transpose(1, 2).reshape(B, T, NK, -1)
        g, h = s.gru(z.transpose(1, 2).reshape(B * NK, T, -1), h)
        g = g.reshape(B, NK, T, -1).transpose(1, 2)
        c = F.relu(s.c2(g.reshape(B * T, NK, -1).transpose(1, 2))).transpose(1, 2).reshape(B, T, NK, -1)
        return s.out(torch.cat([c, g], -1))
def load(p): return np.load(p + '_x.npy', mmap_mode='r'), np.load(p + '_y.npy')
def decode(prob, thr=.5, back=3):
    """online peak picking: list of (key, frame)"""
    ev = []; armed = np.ones(NK, bool); last = np.full(NK, -99)
    for t in range(len(prob)):
        for i in np.nonzero((prob[t] > thr) & armed & (t - last > back))[0]: ev.append((i, t)); armed[i] = False; last[i] = t
        armed |= prob[t] < thr * .5
    return ev
def score(net, X, Y, thr=.5):
    tp = fp = fn = 0; net.eval()
    with torch.no_grad():
        for k in range(len(X)):
            p = torch.sigmoid(net(torch.from_numpy(X[k:k + 1].astype(np.float32)))[0, :, :, 0]).numpy()
            on = Y[k] & 1; tr = []
            for i in range(NK):
                r = np.nonzero(np.diff(np.concatenate([[0], on[:, i]])) == 1)[0]; tr += [(i, t) for t in r]
            used = set(); ev = decode(p, thr)
            for i, t in ev:
                c = [q for q in tr if q[0] == i and abs(q[1] - t) <= 4 and q not in used]
                if c: used.add(min(c, key=lambda q: abs(q[1] - t))); tp += 1
                else: fp += 1
            fn += len(tr) - len(used)
    net.train(); P, R = tp / max(1, tp + fp), tp / max(1, tp + fn); return P, R, 2 * P * R / max(1e-9, P + R)
if __name__ == '__main__':
    minutes = float(sys.argv[1]); out = sys.argv[2]; sets = [load(p) for p in sys.argv[4:]]; VX, VY = load(sys.argv[3])
    net = Ear()
    if len(sys.argv) and __import__('os').path.exists(out + '.init'): net.load_state_dict(torch.load(out + '.init'))
    print('params', sum(p.numel() for p in net.parameters()), flush=True)
    opt = torch.optim.AdamW(net.parameters(), 3e-3, weight_decay=1e-4); rng = np.random.default_rng(0); t0 = time.time(); L = 100; BS = 8; step = 0; best = 0; run = []
    while (el := (time.time() - t0) / 60) < minutes:
        frac = el / minutes; lr = 3e-3 * min(1, (step + 1) / 200) * (0.5 * (1 + math.cos(math.pi * frac)) * .98 + .02)
        for g in opt.param_groups: g['lr'] = lr
        xs, ys = [], []
        for _ in range(BS):
            X, Y = sets[rng.integers(len(sets))]; k = rng.integers(len(X)); a = rng.integers(X.shape[1] - L); x = X[k, a:a + L].astype(np.float32)
            x = x + rng.uniform(-.1, .1)                                             # gain
            if rng.random() < .5: x = x + (np.cumsum(rng.normal(0, .012, NB)) * 1.0).astype(np.float32)  # random EQ
            xs.append(x); ys.append(Y[k, a:a + L])
        x = torch.from_numpy(np.stack(xs)); y = torch.from_numpy(np.stack(ys)); o = net(x)
        on = (y & 1).float(); ign = ((y & 2) > 0) & (on == 0); fr = ((y & 4) > 0).float()
        ce = F.binary_cross_entropy_with_logits(o[..., 0], on, reduction='none', pos_weight=torch.tensor(3.)) * (~ign)
        loss = ce[:, 8:].mean() * 20 + F.binary_cross_entropy_with_logits(o[..., 1][:, 8:], fr[:, 8:]) * 1.5
        opt.zero_grad(); loss.backward(); nn.utils.clip_grad_norm_(net.parameters(), 1.); opt.step(); step += 1; run.append(loss.item())
        if step % 250 == 0:
            s = score(net, VX[:12], VY[:12]); print(f'{el:.1f}min step {step} loss {np.mean(run[-250:]):.3f} val P {s[0]:.3f} R {s[1]:.3f} F1 {s[2]:.3f}', flush=True)
            if s[2] > best: best = s[2]; torch.save(net.state_dict(), out)
    print('best', best)
