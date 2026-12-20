"""Lit-window mask for an AI building texture.

Glass and curtains are grey (almost no colour) and darker than stone trim;
brick and roofs carry colour or texture. Each glass texel is lit when its
texture-space block (about one pane) is picked, warm and a little varied.
The shader also drops roofs and switches whole floors on and off per building.
"""
import sys, random
import numpy as np
from PIL import Image
from scipy import ndimage

src, out, seed, block = sys.argv[1], sys.argv[2], int(sys.argv[3]), int(sys.argv[4])
im = np.asarray(Image.open(src).convert("RGB")).astype(np.float32) / 255
lum = im @ np.array([0.299, 0.587, 0.114])
sat = im.max(2) - im.min(2)
glass = (sat < 0.06) & (lum < 0.42)
glass = ndimage.binary_opening(glass, iterations=1)
# Large flat grey areas are roof or pavement, not glass: drop components bigger than a few panes.
lab, n = ndimage.label(glass)
sizes = ndimage.sum(glass, lab, range(1, n + 1))
big = np.isin(lab, np.nonzero(sizes > block * block * 12)[0] + 1)
glass &= ~big
glass = ndimage.binary_erosion(glass, iterations=1)
rng = np.random.default_rng(seed)
H, W = lum.shape
by, bx = H // block + 1, W // block + 1
pick = rng.random((by, bx)) < 0.38
tone = rng.random((by, bx))
yy, xx = np.mgrid[0:H, 0:W]
on = pick[yy // block, xx // block] & glass
t = tone[yy // block, xx // block][..., None]
warm = np.array([1.0, 0.62, 0.3]) * (1 - t) + np.array([1.0, 0.85, 0.62]) * t
k = (0.6 + 0.4 * t)
mask = np.where(on[..., None], warm * k, 0)
mask = ndimage.gaussian_filter(mask, sigma=(0.7, 0.7, 0))
Image.fromarray((np.clip(mask, 0, 1) * 255).astype(np.uint8)).resize((512, 512), Image.BILINEAR).save(out)
print(src, "glass", round(glass.mean(), 3), "lit", round(on.mean(), 3))
