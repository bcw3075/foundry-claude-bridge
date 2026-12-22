"""The three-painting vote (bridge 0.18.0): three paintings of one indoor floor become one. The painter fills empty floor with made-up things,
other ones each time, so what stands on the empty floor of one painting and not in the others is taken out, and the floor there comes from
another painting. Only empty floor is ever changed: walls, doors, pieces and all that is outside the rooms stay one painting's own (the base).
The base is the painting that lost the fewest pieces, then the one with the least on its floor.
usage: vote.py --check                                             exit 0 when the packages it needs are here
       vote.py <photo> <facts.json> <out.png> <painting> <painting> <painting>
Prints one JSON line {"base": 0..2} as soon as the base is known (a vote killed later still knows its best painting), then {"how": "voted",
"replaced": <share of the empty floor>} once out.png (the photograph's size) is written, or {"how": "nofloor"} with nothing written.
The facts' boxes are whole photograph pixels at 64 a square, the scale every distance here was tried at. Tried on round 7 of the painter
with test-data's consensus2.py, whose vote this is; needs numpy, pillow, scipy, PyMaxflow (requirements-vote.txt)."""
import json
import sys

HI, LO, GAIN, REACH = 1.15, .7, .3, 34      # a stray's core, its faint edge, how much better a donor must be, how far (px) the cut may wander
NEAR, LEAST = 34, 5000                      # how far a photograph's pixel may be from its floor's usual colour; the least floor (px) of a material
GLOW = 160                                  # how far (px) a fire's or lamp's light reaches: brighter, warmer floor there is no stray
LOST, GONE = .45, .2                        # a piece this much fainter than in the middle one of the three paintings is lost; than in the clearest one, when two lost it
BLACK = 12                                  # a painting whose floor is darker than this (of 255) failed

if __name__ == '__main__' and sys.argv[1:] == ['--check']:
    try:
        import maxflow, numpy, scipy.ndimage, scipy.sparse.linalg, PIL.Image  # noqa: F401,E401
    except Exception as e:
        print(f'{type(e).__name__}: {e}', file=sys.stderr); sys.exit(1)
    sys.exit(0)

import maxflow
import numpy as np
from PIL import Image
from scipy.ndimage import binary_dilation, binary_erosion, binary_opening, distance_transform_edt as DT, gaussian_filter as G, label, zoom
from scipy.sparse import coo_matrix
from scipy.sparse.linalg import spsolve


def boxes(shape, bs, grow=0):
    m = np.zeros(shape, bool)
    for x0, y0, x1, y1 in bs: m[max(0, y0 - grow):max(0, y1 + grow), max(0, x0 - grow):max(0, x1 + grow)] = True
    return m


def surfaces(ph, facts):
    """the empty floor by material, where a cut may run, and the pieces. A pixel is floor when it is in a room, clear of every piece, and
    has its material's own colour in the photograph (measured there: whatever else the photograph shows, a shadow line, a step, is left alone)"""
    shape = ph.shape[:2]; a = G(ph, (3, 3, 0)); taken = facts['pieces'] + facts['keep']
    margin, solid = boxes(shape, taken, 12), boxes(shape, taken, 4); cls, allow = {}, np.zeros(shape, bool)
    for k in sorted({r[4] for r in facts['rooms']}):
        room = boxes(shape, [r[:4] for r in facts['rooms'] if r[4] == k]); bare = room & ~margin
        if bare.sum() <= LEAST: continue
        near = np.abs(a - np.median(a[bare], 0)).max(2) < NEAR; m = binary_opening(bare & near, iterations=6)
        if m.sum() <= LEAST: continue
        # a cut may run right up to the wall, and between a piece and its margin, or half of a stray that leans on it stays behind
        cls[k] = m; allow |= room & near & binary_dilation(m, iterations=9) & ~solid
    return cls, allow, solid


def strayness(im, cls, glow):
    """how unlike its floor each spot is: its colour (a mere shadow is no stray, nor is light by a fire) and its busyness; and the shadow map"""
    lo = G(im, (9, 9, 0)); hi = np.sqrt(G(((im - lo) ** 2).mean(2), 9)); q, any_, sh = (np.full(im.shape[:2], v, np.float32) for v in (0, 0, 1))
    for m in cls.values():
        col = np.median(lo[m], 0); shade = np.clip((lo @ col) / max(col @ col, 1), .3, np.where(glow, 1.3, 1))
        dev = np.sqrt((((lo - col * shade[..., None]) / 16) ** 2).mean(2)) + np.maximum(0, .45 - shade) * 6; hh = np.median(hi[m])
        q[m] = (np.where(glow, 0, dev) + np.maximum(0, hi - 1.4 * hh) / 8 + np.maximum(0, .65 * hh - hi) / 3)[m]; any_[m] = 1
        plain = m & ((dev < 1.1) | glow) & (hi < 1.9 * hh); sh[plain] = shade[plain]
    return G(q, 6) / np.maximum(G(any_, 6), .05), G(sh, 2)


def oddness(ims, floor, glow):
    """what stands in one painting and not in the other two (its hue and its edges), so a brown chair on a brown floor is seen. Smooth
    differences don't count, and a hue counts only where this painting is at least as busy as the middle one: the painting that LACKS what
    the other two made up is not the odd one"""
    f = binary_erosion(floor, iterations=9); w = f.astype(np.float32); N = lambda x, k: G(x * w, k) / np.maximum(G(w, k), .02)
    hue, edge = [], []
    for im in ims:
        a = G(im, (3, 3, 0)); hue.append(a / np.maximum(a.sum(2, keepdims=True), 1))
        gy, gx = np.gradient(G(im.mean(2), 1.5)); edge.append(N(np.hypot(gx, gy), 6))
    mh, me = np.median(hue, 0), np.median(edge, 0); res = []
    for h, e in zip(hue, edge):
        d = h - mh; d = d - np.stack([N(d[..., c], 40) for c in range(3)], 2)
        q = np.where(glow | (e < me), 0, np.sqrt((d ** 2).sum(2)) / .035) + np.maximum(0, e - me - .5) / 1.6
        res.append(np.where(floor, N(q, 4), 0))
    return res


def lost(ims, pieces, cls, floor):
    """how many placed pieces each painting lost: a piece's box as plain as floor there while the others show it"""
    if not pieces: return [0] * len(ims)
    show = []
    for im in ims:
        gy, gx = np.gradient(G(im.mean(2), 1.5)); e = np.hypot(gx, gy); col = [np.median(im[m], 0) for m in cls.values()]; row = []; plain = e[floor].mean()
        for x0, y0, x1, y1 in pieces:
            S = np.s_[y0:y1, x0:x1]; mean = im[S].reshape(-1, 3).mean(0)
            row.append(max(0, e[S].mean() - plain) * 4 + min(np.abs(mean - c).mean() for c in col))
        show.append(row)
    show = np.array(show); mid = np.median(show, 0)
    top = show.max(0); return [int((((row < LOST * mid) & (mid > 12)) | ((row < GONE * top) & (top > 25))).sum()) for row in show]


def bend(diff, reg, allow):
    """the colour step along the cut, carried smoothly into the region; walls and pieces beside it don't pull on it"""
    s = 4; h, w = (n // s for n in reg.shape); q = lambda x: x[:h * s, :w * s].reshape(h, s, w, s, -1).mean((1, 3))
    r = q(reg.astype(np.float32))[..., 0] > 0; ok = q((allow & ~reg).astype(np.float32))[..., 0]
    d = q(diff * (allow & ~reg)[..., None]) / np.maximum(ok, .01)[..., None]; ring = binary_dilation(r) & ~r & (ok > .6)
    if not ring.any(): return np.zeros_like(diff)
    d = np.stack([G(d[..., c] * (ok > .6), 1.5) / np.maximum(G((ok > .6).astype(np.float32), 1.5), .05) for c in range(3)], 2)
    lum = d.mean(2, keepdims=True); d = lum.clip(-22, 22) + (d - lum).clip(-3, 3)     # brightness may bend, hue hardly
    idx = -np.ones((h, w), int); ys, xs = np.nonzero(r); idx[ys, xs] = np.arange(len(ys)); I, J, V = [], [], []; diag = np.full(len(ys), 1e-4); rhs = np.zeros((len(ys), 3))
    for dy, dx in ((0, 1), (0, -1), (1, 0), (-1, 0)):
        y, x = ys + dy, xs + dx; g = (y >= 0) & (y < h) & (x >= 0) & (x < w); k = np.arange(len(ys))[g]; y, x = y[g], x[g]
        n = r[y, x]; diag[k[n]] += 1; I.append(k[n]); J.append(idx[y[n], x[n]]); V.append(-np.ones(n.sum()))
        n = ring[y, x]; diag[k[n]] += 1; rhs[k[n]] += d[y[n], x[n]]
    n = np.arange(len(ys)); A = coo_matrix((np.concatenate(V + [diag]), (np.concatenate(I + [n]), np.concatenate(J + [n]))), (len(ys),) * 2).tocsc()
    f = np.where(ring[..., None], d, 0); f[ys, xs] = spsolve(A, rhs)
    near = DT(~(r | ring), return_distances=False, return_indices=True); f = f[near[0], near[1]]
    out = np.stack([zoom(f[..., c], s, order=1, grid_mode=True, mode='nearest') for c in range(3)], 2)
    return np.pad(out, ((0, reg.shape[0] - h * s), (0, reg.shape[1] - w * s), (0, 0)), 'edge')


def tone(to, frm):
    """bring one floor's colour to another's: the brightness wholly, the hue halfway (a full hue change turned leftover dirt pink)"""
    lum = to.mean() / max(frm.mean(), 1); return np.clip(lum * (to / np.maximum(frm, 1) / lum) ** .5, .7, 1.4)


def one_pass(ims, s, bad, allow, solid, cls, sh, wall):
    med = [{k: np.median(im[m], 0) for k, m in cls.items()} for im in ims]
    soft = {k: G(m.astype(np.float32), 5) + 1e-4 for k, m in cls.items()}; tot = sum(soft.values())
    gain = [sum((soft[k] / tot)[..., None] * tone(med[s][k], med[i][k]) for k in cls).astype(np.float32) for i in range(len(ims))]
    out = ims[s].copy(); done = np.zeros(allow.shape, bool); took = np.full(allow.shape, -1); o = [i for i in range(len(ims)) if i != s]
    bb = np.minimum.reduce([bad[i] for i in o]); better = bb < bad[s] - GAIN
    # a stray is taken out whole: it grows from its core to its faint edge
    core = binary_opening((bad[s] > HI) & better & allow, iterations=4); lab, _ = label((bad[s] > LO) & (bb < bad[s] - GAIN / 3) & allow | core)
    grown = np.isin(lab, np.unique(lab[core])[np.unique(lab[core]) > 0]); lab, n = label(binary_dilation(grown, iterations=8) & allow)
    for k in range(1, n + 1):
        must = (lab == k); ys, xs = np.nonzero(must); y0, y1, x0, x1 = max(0, ys.min() - 60), ys.max() + 61, max(0, xs.min() - 60), xs.max() + 61
        S = np.s_[y0:y1, x0:x1]; must = must[S]; al = allow[S]; sol = solid[S]; i = min(o, key=lambda i: (bad[i][S][must] ** 3).mean())      # the donor with the smallest worst spot, not the best average
        # where the two paintings throw their wall shadows differently, the base keeps its own
        ml, mn = label(binary_opening(np.abs(sh[s][S] - sh[i][S]) > .13, iterations=2))
        if mn:      # unless it is small and itself a stray's core (a sack, a chair): then it goes whole
            stray = np.bincount(ml[core[S]], minlength=mn + 1) / np.maximum(np.bincount(ml.ravel()), 1) > .2; stray &= np.bincount(ml.ravel(), minlength=mn + 1) < 3500; stray[0] = True
            sol = sol | binary_dilation(~stray[ml], iterations=7)
        # the cut runs where the two already look alike
        B, D = out[S], ims[i][S] * gain[i][S]; diff = G(B - D, (2, 2, 0)); cost = np.sqrt((diff ** 2).mean(2)) / 4 + np.maximum(0, bad[i][S] - .6) * 4 + .3
        dist = DT(~must); g = maxflow.Graph[float](); nodes = g.add_grid_nodes(must.shape); g.add_grid_edges(nodes, cost, symmetric=True)
        keep = (~al) | (dist > REACH); src = binary_erosion(must, iterations=5) & al & ~binary_dilation(solid[S], iterations=14) & ~binary_dilation(sol, iterations=2)
        # beside a wall or a piece the cut costs nothing extra: what stands there is the base's own
        g.add_grid_tedges(nodes, np.where(src, 1e6, 0), np.where(keep, 1e6 * ((dist > REACH) | sol) + 1e-3 * (~al), 0)); g.maxflow()
        reg = ~g.get_grid_segments(nodes) & al
        if reg.sum() < 200: continue
        D = D + bend(B - D, reg, al)      # soft everywhere but at a wall, where the edge is the wall's own
        wt = np.clip(G(reg.astype(np.float32), 2.5) / np.maximum(1 - G(wall[S].astype(np.float32), 2.5), .05), 0, 1) * al
        out[S] = B * (1 - wt[..., None]) + D * wt[..., None]; done[S] |= reg; took[S][reg] = i
    return out, done, took


def prepare(ims, facts, cls, allow):
    """each painting's strays and shadows, and which painting is the base"""
    floor = np.logical_or.reduce(list(cls.values())); shape = floor.shape; glow = np.zeros(shape, bool); yy, xx = np.ogrid[:shape[0], :shape[1]]
    for x, y in facts['lights']: glow |= (xx - x) ** 2 + (yy - y) ** 2 < GLOW ** 2
    bad, sh = zip(*[strayness(im, cls, glow) for im in ims]); bad = [b + o for b, o in zip(bad, oddness(ims, floor, glow))]
    seen = floor & ~glow if (floor & ~glow).sum() > LEAST else floor
    gone = lost(ims, facts['pieces'], cls, floor); stray = [float((b[seen] > HI).mean()) for b in bad]
    return bad, sh, min(range(len(ims)), key=lambda i: (gone[i], stray[i])), gone, stray


def vote(ims, s, bad, allow, solid, cls, sh):
    """two passes: the second takes out what the first one's donor brought in with it"""
    wall = ~allow & ~solid; bad, sh, ims = list(bad), list(sh), list(ims)
    out, done, took = one_pass(ims, s, bad, allow, solid, cls, sh, wall)
    b, h = bad[s].copy(), sh[s].copy()
    for i in range(len(ims)):
        if i != s: b[took == i] = bad[i][took == i]; h[took == i] = sh[i][took == i]
    ims[s], bad[s], sh[s] = out, b, h
    out, again, _ = one_pass(ims, s, bad, allow, solid, cls, sh, wall)
    return out, done | again


def crop(facts, size, pad=48):
    """the part of the picture the rooms are in, and the facts moved to it: nothing outside it is looked at or changed"""
    W, H = size; R = facts['rooms']; x0, y0 = max(0, min(r[0] for r in R) - pad), max(0, min(r[1] for r in R) - pad)
    x1, y1 = min(W, max(r[2] for r in R) + pad), min(H, max(r[3] for r in R) + pad)
    cut = lambda bs: [[max(0, b[0] - x0), max(0, b[1] - y0), min(x1, b[2]) - x0, min(y1, b[3]) - y0, *b[4:]] for b in bs if b[2] > x0 and b[0] < x1 and b[3] > y0 and b[1] < y1]
    return (x0, y0, x1, y1), {'rooms': cut(R), 'pieces': cut(facts['pieces']), 'keep': cut(facts.get('keep', [])), 'lights': [[x - x0, y - y0] for x, y in facts.get('lights', [])]}


def main(photo, facts_file, out_file, *paintings):
    say = lambda **k: print(json.dumps(k), flush=True)
    with open(facts_file, encoding='utf-8') as f: facts = json.load(f)
    ph = Image.open(photo).convert('RGB')
    if ph.size != (facts['w'], facts['h']) or facts['s'] != 64: raise SystemExit('the facts are for another photograph')
    full = [np.asarray(Image.open(p).convert('RGB').resize(ph.size, Image.LANCZOS)) for p in paintings]
    (x0, y0, x1, y1), facts = crop(facts, ph.size); C = np.s_[y0:y1, x0:x1]
    cls, allow, solid = surfaces(np.asarray(ph)[C].astype(np.float32), facts)
    if not cls: return say(how='nofloor')
    ims = [im[C].astype(np.float32) for im in full]
    if min(max(np.median(im[m], 0).max() for m in cls.values()) for im in ims) < BLACK: raise SystemExit('a painting came back black')
    bad, sh, s, gone, stray = prepare(ims, facts, cls, allow)
    say(base=s, lost=gone, stray=[round(v, 4) for v in stray])
    part, done = vote(ims, s, bad, allow, solid, cls, sh); out = full[s].copy()
    # only where a cut was made (and its soft edge): every other pixel is the base's, to the bit
    out[C] = np.where(allow[..., None], np.clip(part + .5, 0, 255).astype(np.uint8), full[s][C])
    Image.fromarray(out).save(out_file)
    say(how='voted', replaced=round(float(done.sum() / max(1, allow.sum())), 4))


if __name__ == '__main__':
    if len(sys.argv) != 7: raise SystemExit('usage: vote.py <photo> <facts.json> <out.png> <painting> <painting> <painting>')
    main(*sys.argv[1:])
