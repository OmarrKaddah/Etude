"""PyTorch checkpoint -> web/models/ear.json (half floats) + a parity fixture for the JS port."""
import sys, json, base64, numpy as np, torch
from train import Ear, HARM; from common import *
net = Ear(); net.load_state_dict(torch.load(sys.argv[1])); net.eval()
T, blob = [], b''
for k, v in net.state_dict().items():
    if k == 'ix': continue
    T.append([k, list(v.shape)]); blob += v.numpy().astype(np.float16).tobytes()
json.dump(dict(name='etude-ear', version=2, cfg=net.cfg, harm=HARM, lags=net.lags, tensors=T, data=base64.b64encode(blob).decode()), open('../../web/models/ear.json', 'w'))
rng = np.random.default_rng(5); n = SR * 1; t = np.arange(n) / SR
x = sum(np.sin(2 * np.pi * 261.63 * h * t) * np.exp(-3 * t) / h for h in range(1, 6)) * .1 * (t > .2) + rng.normal(0, .001, n); x = x.astype(np.float32)
for k, v in net.state_dict().items():
    if k != 'ix': v.copy_(torch.from_numpy(v.numpy().astype(np.float16).astype(np.float32)))
with torch.no_grad(): p = torch.sigmoid(net(torch.from_numpy(features(x))[None]))[0].numpy()
json.dump(dict(x=[round(float(v), 6) for v in x], on=[[round(float(v), 4) for v in r] for r in p[::7, :, 0]]), open('../../tests/fixtures/ear.json', 'w'))
print('weights', len(blob) // 2, 'max onset', p[..., 0].max())
