"""Procedural terrain: heightmap, colour map, detail texture and scatter lists.

Pure numpy (runs inside Blender's Python or a normal Python with numpy and
Pillow). Writes everything the game and the Blender target render share:

  assets/terrain/height.bin     float32 [HN*HN], row j = south->north, col i = west->east
  assets/terrain/color.png      2048^2 sRGB colour map (row 0 = north, image convention)
  assets/terrain/detail.png     512^2 tileable grey detail
  assets/terrain/conifer.bin    float32 rows [x, north, z, scale, rot, r, g, b]
  assets/terrain/broadleaf.bin  same layout
  assets/terrain/houses.bin     same layout

World axes here: x east, y north, z up (Blender). Three.js uses (x, z, -y).
"""

import json
import math
import os

import numpy as np

WORLD = 8000.0          # metres, square, centred on the origin
FFT_N = 512
HN = FFT_N + 1          # height grid samples per side
CN = 2048               # colour map texels per side
WATER = 40.0            # water surface height (m)
SEED = 20261121

LAKE_C = (350.0, 950.0)
LAKE_R = (720.0, 480.0)
VILLAGES = [(-560.0, -700.0, 230.0), (520.0, -2300.0, 180.0)]


def spectral(n, beta, seed):
    """Periodic fractal noise in [-1, 1] by spectral synthesis."""
    r = np.random.default_rng(seed)
    fx = np.fft.fftfreq(n)[None, :]
    fy = np.fft.fftfreq(n)[:, None]
    k = np.sqrt(fx * fx + fy * fy)
    k[0, 0] = 1.0
    spec = (r.normal(size=(n, n)) + 1j * r.normal(size=(n, n))) * k ** (-beta / 2)
    spec[0, 0] = 0.0
    f = np.fft.ifft2(spec).real
    f -= f.mean()
    return f / np.abs(f).max()


def wrap1(a):
    """Append the first row/column so a periodic n x n grid becomes (n+1) x (n+1)."""
    return np.pad(a, ((0, 1), (0, 1)), mode="wrap")


def smoothstep(e0, e1, x):
    t = np.clip((x - e0) / (e1 - e0), 0.0, 1.0)
    return t * t * (3 - 2 * t)


def resample(a, n):
    """Bilinear resample of a corner-aligned grid to n x n texel centres."""
    m = a.shape[0] - 1
    t = (np.arange(n) + 0.5) / n * m
    i0 = np.clip(np.floor(t).astype(int), 0, m - 1)
    f = t - i0
    rows = a[i0] * (1 - f)[:, None] + a[i0 + 1] * f[:, None]
    return rows[:, i0] * (1 - f) + rows[:, i0 + 1] * f


def river_x(y):
    return -250.0 + 420.0 * np.sin(y / 1250.0) + 160.0 * np.sin(y / 470.0 + 1.3)


def road_x(y):
    return river_x(y) + 300.0 + 90.0 * np.sin(y / 800.0)


def heights(X, Y):
    base = wrap1(spectral(FFT_N, 3.6, SEED + 1))
    detail = wrap1(spectral(FFT_N, 2.3, SEED + 2))
    ridged = (1.0 - np.abs(wrap1(spectral(FFT_N, 3.3, SEED + 3)))) ** 2.2

    h = 170.0 + 190.0 * base + 35.0 * detail
    h = WATER + 12.0 + np.logaddexp(0.0, (h - WATER - 12.0) / 25.0) * 25.0  # soft floor: no stray lakes

    # Mountains along the north, with a ragged front.
    north = smoothstep(900.0, 2700.0, Y + 500.0 * base)
    h += north * (560.0 * ridged + 240.0 * (base + 1.0))

    # Broad farmed valley following the river, ending in the lake.
    below_lake = smoothstep(LAKE_C[1] + 200.0, LAKE_C[1] - 300.0, Y)
    d_river = np.abs(X - river_x(Y))
    valley = np.exp(-(d_river / 1100.0) ** 2) * below_lake
    h = h * (1 - 0.85 * valley) + (62.0 + 18.0 * base + 6.0 * detail) * 0.85 * valley

    channel = np.exp(-(d_river / 30.0) ** 2) * below_lake
    h = h * (1 - channel) + (WATER - 6.0) * channel

    dl = np.sqrt(((X - LAKE_C[0]) / LAKE_R[0]) ** 2 + ((Y - LAKE_C[1]) / LAKE_R[1]) ** 2
                 ) + 0.08 * base
    lake = smoothstep(1.25, 0.85, dl)
    lake_floor = WATER - 4.0 - 25.0 * smoothstep(0.9, 0.2, dl)
    h = h * (1 - lake) + lake_floor * lake

    for vx, vy, vr in VILLAGES:
        d = np.hypot(X - vx, Y - vy)
        flat = smoothstep(vr * 1.6, vr * 0.6, d)
        h = h * (1 - 0.7 * flat) + 64.0 * 0.7 * flat
    return h.astype(np.float32)


def hash2(a, b):
    a = a.astype(np.int64)
    b = b.astype(np.int64)
    h = (a * 73856093) ^ (b * 19349663) ^ SEED
    h = (h ^ (h >> 13)) * 1274126177
    return ((h ^ (h >> 16)) & 0xFFFF) / 65535.0


def srgb(c):
    return np.array(c, dtype=np.float32) / 255.0


def colour_map(h_grid):
    xs = -WORLD / 2 + (np.arange(CN) + 0.5) / CN * WORLD
    X, Y = np.meshgrid(xs, xs)            # row 0 = south here; flipped at save
    h = resample(h_grid, CN)
    texel = WORLD / CN
    gy, gx = np.gradient(h, texel)
    slope = np.hypot(gx, gy)

    fine = spectral(CN, 2.0, SEED + 10)
    mid = resample(wrap1(spectral(FFT_N, 2.6, SEED + 11)), CN)
    forest_n = resample(wrap1(spectral(FFT_N, 3.0, SEED + 5)), CN)
    region = resample(wrap1(spectral(FFT_N, 3.8, SEED + 12)), CN)

    col = np.zeros((CN, CN, 3), np.float32)
    grass = srgb((98, 132, 58))
    col[:] = grass * (1 + 0.10 * mid[..., None])

    # Patchwork fields on flat lowland.
    angle = np.where(region < -0.2, 0.35, np.where(region < 0.25, -0.55, 1.05))
    u = X * np.cos(angle) + Y * np.sin(angle)
    v = -X * np.sin(angle) + Y * np.cos(angle)
    cu = np.floor(u / 190.0)
    v_off = hash2(cu, np.zeros_like(cu)) * 300.0
    cv = np.floor((v + v_off) / 150.0)
    fid = hash2(cu, cv)
    palette = np.array([
        srgb((112, 148, 62)), srgb((92, 126, 52)), srgb((136, 158, 72)),
        srgb((198, 172, 96)), srgb((214, 190, 116)), srgb((124, 96, 64)),
        srgb((222, 206, 70)), srgb((104, 140, 70)),
    ])
    field_col = palette[np.minimum((fid * len(palette)).astype(int), len(palette) - 1)]
    field_col *= (1 + 0.05 * fine[..., None])
    fu = np.abs(u - (cu + 0.5) * 190.0)
    fv = np.abs((v + v_off) - (cv + 0.5) * 150.0)
    hedge = (fu > 190.0 / 2 - 4.0) | (fv > 150.0 / 2 - 4.0)
    field_col[hedge] = srgb((58, 84, 40))
    fields = (slope < 0.16 + 0.04 * mid) & (h < 380.0) & (h > WATER + 4.0)
    col[fields] = field_col[fields]

    # Forest on hills.
    score = forest_n + 0.9 * np.clip(slope, 0, 1) + np.clip((h - 140.0) / 500.0, 0, 0.5)
    forest = (score > 0.55) & (h < 760.0 + 90.0 * mid) & (slope < 0.95) & (h > WATER + 3.0)
    forest_col = srgb((44, 70, 36)) * (1 + 0.18 * fine[..., None] + 0.1 * mid[..., None])
    col[forest] = forest_col[forest]

    meadow = (h > 700.0) & (slope < 0.7)
    col[meadow] = (srgb((124, 132, 82)) * (1 + 0.1 * fine[..., None]))[meadow]
    rock = ((slope > 0.95 + 0.15 * mid) & (h > 160.0)) | ((h > 780.0) & (slope > 0.55 + 0.2 * mid))
    rock_col = srgb((128, 118, 102)) * (1 + 0.15 * fine[..., None])
    col[rock] = rock_col[rock]
    snow = h > 1020.0 + 90.0 * mid - 80.0 * np.clip(0.7 - slope, 0, 1)
    col[snow] = srgb((236, 240, 244))

    # Villages, road, shore, water bed.
    road = (np.abs(X - road_x(Y)) < 4.0) & (h > WATER + 1.0) & (Y < LAKE_C[1] - LAKE_R[1])
    col[road] = srgb((168, 158, 136))
    shore = (h < WATER + 3.0)
    col[shore] = srgb((184, 170, 128))
    under = h < WATER
    depth = np.clip((WATER - h) / 20.0, 0, 1)[..., None]
    bed = srgb((96, 104, 84)) * (1 - depth) + srgb((34, 58, 64)) * depth
    col[under] = bed[under]

    masks = {"forest": forest, "fields": fields, "under": under, "road": road}
    return np.clip(col, 0, 1), masks


def detail_texture(n=512):
    d = spectral(n, 1.6, SEED + 20) * 0.6 + spectral(n, 2.4, SEED + 21) * 0.4
    return np.clip(0.5 + 0.5 * d, 0, 1).astype(np.float32)


def sample_grid(a, x, y):
    """Bilinear lookup of a height grid at world points."""
    m = a.shape[0] - 1
    fx = np.clip((x + WORLD / 2) / WORLD * m, 0, m - 1e-4)
    fy = np.clip((y + WORLD / 2) / WORLD * m, 0, m - 1e-4)
    i, j = fx.astype(int), fy.astype(int)
    tx, ty = fx - i, fy - j
    return (a[j, i] * (1 - tx) * (1 - ty) + a[j, i + 1] * tx * (1 - ty)
            + a[j + 1, i] * (1 - tx) * ty + a[j + 1, i + 1] * tx * ty)


def sample_mask(mask, x, y):
    fx = np.clip(((x + WORLD / 2) / WORLD * CN).astype(int), 0, CN - 1)
    fy = np.clip(((y + WORLD / 2) / WORLD * CN).astype(int), 0, CN - 1)
    return mask[fy, fx]


def scatter(h_grid, masks):
    rng = np.random.default_rng(SEED + 30)
    spacing = 24.0
    g = np.arange(-WORLD / 2 + spacing / 2, WORLD / 2, spacing)
    gx, gy = np.meshgrid(g, g)
    x = (gx + rng.uniform(-0.45, 0.45, gx.shape) * spacing).ravel()
    y = (gy + rng.uniform(-0.45, 0.45, gy.shape) * spacing).ravel()
    keep = sample_mask(masks["forest"], x, y) & (rng.random(x.size) < 0.8)
    # Lone trees dotted along hedgerows and pastures.
    lone = sample_mask(masks["fields"], x, y) & (rng.random(x.size) < 0.012)
    keep |= lone
    x, y = x[keep], y[keep]
    z = sample_grid(h_grid, x, y)
    conifer_p = np.clip((z - 220.0) / 400.0, 0, 1) * 0.85 + 0.12
    is_conifer = rng.random(x.size) < conifer_p

    def rows(sel, base_tint):
        n = int(sel.sum())
        scale = rng.uniform(0.7, 1.35, n)
        rot = rng.uniform(0, 2 * math.pi, n)
        shade = rng.uniform(0.78, 1.15, n)
        tint = np.stack([shade * base_tint[0] * rng.uniform(0.9, 1.1, n),
                         shade * base_tint[1],
                         shade * base_tint[2] * rng.uniform(0.9, 1.1, n)], 1)
        return np.column_stack([x[sel], y[sel], z[sel] - 0.3, scale, rot, tint]).astype(np.float32)

    conifer = rows(is_conifer, (1.0, 1.0, 1.0))
    broadleaf = rows(~is_conifer, (1.0, 1.0, 1.0))

    hx, hy = [], []
    for vx, vy, vr in VILLAGES:
        n = 0
        while n < 34:
            a = rng.uniform(0, 2 * math.pi)
            r = vr * math.sqrt(rng.uniform(0.02, 1.0))
            px, py = vx + r * math.cos(a), vy + r * math.sin(a)
            if any(math.hypot(px - qx, py - qy) < 18.0 for qx, qy in zip(hx, hy)):
                continue
            hx.append(px)
            hy.append(py)
            n += 1
    # Farmhouses scattered over the fields.
    fx = rng.uniform(-WORLD / 2, WORLD / 2, 4000)
    fy = rng.uniform(-WORLD / 2, WORLD / 2, 4000)
    ok = sample_mask(masks["fields"], fx, fy)
    hx += list(fx[ok][:50])
    hy += list(fy[ok][:50])
    hx, hy = np.array(hx), np.array(hy)
    hz = sample_grid(h_grid, hx, hy)
    n = hx.size
    roof = np.array([[0.72, 0.30, 0.20], [0.55, 0.25, 0.18], [0.40, 0.36, 0.34], [0.78, 0.42, 0.26]])
    tint = roof[rng.integers(0, len(roof), n)] / 0.72
    houses = np.column_stack([hx, hy, hz - 0.5, rng.uniform(0.8, 1.3, n),
                              rng.uniform(0, 2 * math.pi, n), tint]).astype(np.float32)

    # Keep trees off houses and roads.
    def clear(t):
        d_road = np.abs(t[:, 0] - road_x(t[:, 1]))
        ok = ((d_road > 8.0) | (t[:, 1] > LAKE_C[1] - LAKE_R[1])) & (t[:, 2] > WATER + 1.0)
        for px, py in zip(hx, hy):
            ok &= np.hypot(t[:, 0] - px, t[:, 1] - py) > 12.0
        return t[ok]

    return clear(conifer), clear(broadleaf), houses


def build(root):
    out = os.path.join(root, "assets", "terrain")
    os.makedirs(out, exist_ok=True)
    xs = np.linspace(-WORLD / 2, WORLD / 2, HN)
    X, Y = np.meshgrid(xs, xs)
    h = heights(X, Y)
    h.tofile(os.path.join(out, "height.bin"))

    col, masks = colour_map(h)
    detail = detail_texture()
    conifer, broadleaf, houses = scatter(h, masks)
    conifer.tofile(os.path.join(out, "conifer.bin"))
    broadleaf.tofile(os.path.join(out, "broadleaf.bin"))
    houses.tofile(os.path.join(out, "houses.bin"))

    info = {
        "world": WORLD, "hn": HN, "water": WATER,
        "minHeight": float(h.min()), "maxHeight": float(h.max()),
        "counts": {"conifer": len(conifer), "broadleaf": len(broadleaf), "houses": len(houses)},
    }
    with open(os.path.join(out, "terrain.json"), "w") as f:
        json.dump(info, f, indent=1)
    # Images are written by the caller (Blender or PIL), north up.
    return h, np.flipud(col), detail, info


if __name__ == "__main__":
    import sys
    from PIL import Image

    root = sys.argv[1] if len(sys.argv) > 1 else os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
    h, col, detail, info = build(root)
    out = os.path.join(root, "assets", "terrain")
    Image.fromarray((col * 255 + 0.5).astype(np.uint8)).save(os.path.join(out, "color.png"))
    Image.fromarray((detail * 255 + 0.5).astype(np.uint8)).save(os.path.join(out, "detail.png"))
    print(json.dumps(info))
