"""python scripts/make-icon.py -> media/icon.png (256 px): an amber bookmark with a clock on SoftJaw's dark ink."""
import math
import os

from PIL import Image, ImageDraw

S = 4 * 256                      # draw big, scale down for smooth edges
INK, AMBER, DEEP, WHITE = (29, 35, 33), (224, 160, 32), (199, 140, 18), (245, 242, 235)
img = Image.new("RGBA", (S, S), (0, 0, 0, 0))
d = ImageDraw.Draw(img)
u = S / 256
d.rounded_rectangle([0, 0, S - 1, S - 1], radius=int(48 * u), fill=INK)

# bookmark ribbon
x0, x1, y0, y1, notch = 52 * u, 140 * u, 36 * u, 214 * u, 40 * u
d.polygon([(x0, y0), (x1, y0), (x1, y1), ((x0 + x1) / 2, y1 - notch), (x0, y1)], fill=AMBER)
d.polygon([(x0, y0), (x1, y0), (x1, y0 + 14 * u), (x0, y0 + 14 * u)], fill=DEEP)

# clock, overlapping the ribbon's lower right
cx, cy, r = 168 * u, 160 * u, 60 * u
d.ellipse([cx - r - 10 * u, cy - r - 10 * u, cx + r + 10 * u, cy + r + 10 * u], fill=INK)
d.ellipse([cx - r, cy - r, cx + r, cy + r], fill=WHITE)
for k in range(12):
    a = k * math.pi / 6
    ro, ri = r - 7 * u, r - (17 if k % 3 == 0 else 12) * u
    d.line([(cx + ri * math.sin(a), cy - ri * math.cos(a)), (cx + ro * math.sin(a), cy - ro * math.cos(a))],
           fill=INK, width=int((6 if k % 3 == 0 else 3) * u))
d.line([(cx, cy), (cx, cy - 38 * u)], fill=INK, width=int(9 * u))               # minute hand
d.line([(cx, cy), (cx + 28 * u, cy + 16 * u)], fill=DEEP, width=int(10 * u))    # hour hand, amber
d.ellipse([cx - 8 * u, cy - 8 * u, cx + 8 * u, cy + 8 * u], fill=INK)

out = os.path.join(os.path.dirname(__file__), "..", "media", "icon.png")
img.resize((256, 256), Image.LANCZOS).save(out)
print(out)
