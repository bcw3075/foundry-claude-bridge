"""Checks helper/vote.py on made-up pictures (0.18.0): prints one JSON object of true or false. Run by test/draft-helper.mjs."""
import json
import os
import subprocess
import sys
import tempfile
import numpy as np
from PIL import Image

VOTE = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'helper', 'vote.py'); W, H = 640, 512
rng = np.random.default_rng(7); R, P = [64, 64, 576, 448], [96, 96, 160, 160]


def picture(seed, stray=None, piece=True, tint=0):
    a = np.full((H, W, 3), (90, 130, 60), np.float32); a[52:460, 52:588] = (190, 185, 175); a[64:448, 64:576] = np.array((150, 104, 62)) + tint
    a[64:448:24, 64:576] *= .8      # boards, alike in every painting
    if piece: a[P[1]:P[3], P[0]:P[2]] = (60, 80, 150); a[P[1] + 8:P[1] + 14, P[0]:P[2]] = 230
    if stray: x, y = stray; a[y:y + 44, x:x + 44] = (40, 40, 42); a[y + 10:y + 16, x:x + 44] = (210, 60, 40)
    return np.clip(a + np.random.default_rng(seed).normal(0, 3, a.shape), 0, 255).astype(np.uint8)


def run(facts, *ims):
    with tempfile.TemporaryDirectory() as d:
        f = [os.path.join(d, f'{i}.png') for i in range(len(ims))]; out = os.path.join(d, 'o.png')
        for n, im in zip(f, ims): Image.fromarray(im).save(n)
        with open(os.path.join(d, 'f.json'), 'w') as q: json.dump(facts, q)
        r = subprocess.run([sys.executable, VOTE, f[0], os.path.join(d, 'f.json'), out, *f[1:]], capture_output=True, text=True)
        said = {}
        for l in r.stdout.splitlines(): said.update(json.loads(l))
        return said, np.asarray(Image.open(out).convert('RGB')) if os.path.exists(out) else None, r


facts = {'v': 1, 'w': W, 'h': H, 's': 64, 'rooms': [R + [0]], 'pieces': [P], 'keep': [], 'lights': []}
plan = picture(0); a, b, c = picture(1, (300, 250)), picture(2, (430, 120)), picture(3, (200, 330))
said, out, r = run(facts, plan, a, b, c); res = {'voted': said.get('how') == 'voted'}
if out is not None:
    base = [a, b, c][said['base']]; x, y = [(300, 250), (430, 120), (200, 330)][said['base']]; spot = np.s_[y + 4:y + 40, x + 4:x + 40]
    gone = lambda s: np.abs(out[s].astype(float).mean((0, 1)) - (146, 101, 60)).max() < 14
    res['every stray gone'] = all(gone(np.s_[v + 4:v + 40, u + 4:u + 40]) for u, v in ((300, 250), (430, 120), (200, 330)))
    res['piece kept to the bit'] = bool((out[P[1]:P[3], P[0]:P[2]] == base[P[1]:P[3], P[0]:P[2]]).all()); m = np.ones((H, W), bool); m[R[1]:R[3], R[0]:R[2]] = False
    res['outside kept to the bit'] = bool((out[m] == base[m]).all())
said, _, _ = run(facts, plan, picture(4, piece=False), picture(5, (300, 250)), picture(6, (430, 120)))
res['base has its pieces'] = said.get('base') in (1, 2) and said['lost'][0] == 1
said, _, _ = run(facts, plan, picture(4, piece=False), picture(5, piece=False), picture(6, (430, 120))); res['two lost it, the third is the base'] = said.get('base') == 2 and said['lost'] == [1, 1, 0]
_, out, r = run(facts, plan, np.zeros_like(a), b, c); res['a black painting: no vote'] = r.returncode != 0 and 'black' in r.stderr and out is None
full = {**facts, 'pieces': [R]}; said, out, _ = run(full, plan, a, b, c); res['a full room says nofloor'] = said == {'how': 'nofloor'} and out is None
_, out, r = run({**facts, 'w': W + 1}, plan, a, b, c); res["another photograph's facts refused"] = r.returncode != 0 and out is None
print(json.dumps(res))
