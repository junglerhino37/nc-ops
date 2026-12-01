"""python scripts/make-icon.py -> media/icon.png (256 px): an amber twist drill on SoftJaw's dark ink, the toolpath
it has cut trailing behind its point."""
import os

import numpy as np
from PIL import Image, ImageDraw

S = 4 * 256                      # draw big, scale down for smooth edges
u = S / 256
INK = (29, 35, 33)
WHITE = (245, 242, 235)

img = Image.new("RGBA", (S, S), (0, 0, 0, 0))
d = ImageDraw.Draw(img)
d.rounded_rectangle([0, 0, S - 1, S - 1], radius=int(48 * u), fill=INK)

# the toolpath: passes ending at the drill's point, drawn first so the drill sits on it
tip = (176 * u, 206 * u)
path = [(36 * u, 214 * u), (36 * u, 176 * u), (90 * u, 176 * u), (90 * u, 214 * u), (146 * u, 214 * u), tip]
d.line(path, fill=WHITE, width=int(8 * u), joint="curve")
for p in path[:-1]:
    d.ellipse([p[0] - 4 * u, p[1] - 4 * u, p[0] + 4 * u, p[1] + 4 * u], fill=WHITE)

# the drill, upright, shaded per pixel: a cylinder (light down the middle) with two flutes winding round it
H = S
yy, xx = np.mgrid[0:H, 0:S].astype(np.float32)
cx, w = S / 2, 21 * u                                 # half width
top, flute_top, body_end, point = 44 * u, 100 * u, 214 * u, 236 * u
xn = (xx - cx) / w                                    # -1 .. 1 across the drill
inside = (np.abs(xn) <= 1) & (yy >= top) & (yy <= body_end)
cone = (yy > body_end) & (yy <= point) & (np.abs(xx - cx) <= w * (point - yy) / (point - body_end))
inside |= cone
shade = np.sqrt(np.clip(1 - xn ** 2, 0, 1))           # 0 at the edges, 1 down the middle
pitch = 62 * u
phase = (yy + pitch / np.pi * np.arcsin(np.clip(xn, -1, 1)) * 0.9) / pitch   # the helix seen from the side
frac = phase - np.floor(phase)
flute = (yy >= flute_top) & (((frac > 0.06) & (frac < 0.42)) | ((frac > 0.56) & (frac < 0.92)))
edge = (yy >= flute_top) & ((np.abs(frac - 0.06) < 0.025) | (np.abs(frac - 0.56) < 0.025))    # land highlights
amber = np.array([224, 160, 32], np.float32)
dark = np.array([120, 78, 8], np.float32)
hi = np.array([252, 214, 120], np.float32)
col = amber[None, None] * (0.62 + 0.38 * shade[..., None])
col = np.where(flute[..., None], dark[None, None] * (0.7 + 0.5 * shade[..., None]), col)
col = np.where(edge[..., None], hi[None, None], col)
col = np.where(((yy > flute_top - 4 * u) & (yy < flute_top))[..., None], dark[None, None], col)   # shank meets body
rgba = np.zeros((H, S, 4), np.uint8)
rgba[..., :3] = np.clip(col, 0, 255).astype(np.uint8)
rgba[..., 3] = np.where(inside, 255, 0).astype(np.uint8)
L = Image.fromarray(rgba, "RGBA")

R = L.rotate(34, resample=Image.BICUBIC, center=(cx, point))   # lean back to the upper left
img.alpha_composite(R, (int(tip[0] - cx), int(tip[1] - point)))

out = os.path.join(os.path.dirname(__file__), "..", "media", "icon.png")
img.resize((256, 256), Image.LANCZOS).save(out)
print(out)
