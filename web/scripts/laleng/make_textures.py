"""Paints the textures for /labs/laleng with numpy: nothing here is photographed.

Writes atlas.png, the sheet every topping and tool is mapped onto; terrazzo.png,
the counter's tile, which wraps at its edges; griddle_*.png, the seasoned iron;
enamel_*.png, the bowls; sunlight.png, multiplied over the page. Blender reads
these, so run this first:

    python web/scripts/laleng/make_textures.py <work folder>
"""

import sys
from pathlib import Path

import cv2
import numpy as np
from scipy.ndimage import gaussian_filter

OUT = Path(sys.argv[1] if len(sys.argv) > 1 else "G:/laleng-work")
OUT.mkdir(parents=True, exist_ok=True)
CELL = 512
ATLAS = 2048
rng = np.random.default_rng(11)


def srgb(hex_colour):
    return np.array([int(hex_colour[i : i + 2], 16) / 255 for i in (1, 3, 5)], dtype=np.float32)


def smooth(edge0, edge1, x):
    t = np.clip((x - edge0) / (edge1 - edge0), 0, 1)
    return t * t * (3 - 2 * t)


def mix(a, b, t):
    t = np.asarray(t)[..., None] if np.ndim(t) else t
    return a * (1 - t) + b * t


def noise(shape, scale, seed=0, octaves=4):
    """Blurred random fields stacked by octave. Tiles, because the blur wraps."""
    g = np.random.default_rng(seed)
    total = np.zeros(shape, np.float32)
    amp = 1.0
    norm = 0.0
    for _ in range(octaves):
        field = g.random(shape).astype(np.float32)
        field = gaussian_filter(field, sigma=scale, mode="wrap")
        field = (field - field.mean()) / (field.std() + 1e-6)
        total += amp * field
        norm += amp
        amp *= 0.5
        scale = max(scale * 0.5, 0.6)
    total /= norm
    return np.clip(total * 0.28 + 0.5, 0, 1)


def strawberry_outline(n=256):
    t = np.linspace(0, 2 * np.pi, n, endpoint=False)
    x = 0.8 * np.sin(t) * (1 - 0.3 * np.cos(t))
    y = -0.96 * np.cos(t)
    y = y - 0.1 * np.exp(-((x / 0.2) ** 2)) * (y > 0)
    return np.stack([x, y], 1)


def paint_strawberry():
    size = CELL
    grid = np.linspace(-1, 1, size)
    u, v = np.meshgrid(grid, -grid)
    outline = ((strawberry_outline() * 0.5 + 0.5) * (size - 1)).astype(np.int32)
    outline[:, 1] = size - 1 - outline[:, 1]
    mask = np.zeros((size, size), np.uint8)
    cv2.fillPoly(mask, [outline], 255)
    inside = cv2.distanceTransform(mask, cv2.DIST_L2, 5).astype(np.float32) / (size * 0.5)
    outside = cv2.distanceTransform(255 - mask, cv2.DIST_L2, 5).astype(np.float32) / (size * 0.5)
    d = np.clip(inside / inside.max(), 0, 1)

    angle = np.arctan2(v + 0.08, u)
    rays = np.sin(angle * 34 + 3 * noise((size, size), 18, 3)) * 0.5 + 0.5
    rays = rays**3
    fine = noise((size, size), 3, 5, 3)

    skin = srgb("#b4141f")
    outer = srgb("#d9252b")
    mid = srgb("#ef5a50")
    pale = srgb("#f8b6a6")
    core = srgb("#fde5d8")
    color = np.ones((size, size, 3), np.float32) * skin
    color = mix(color, outer, smooth(0.0, 0.05, d))
    color = mix(color, mid, smooth(0.08, 0.3, d + (fine - 0.5) * 0.1))
    color = mix(color, pale, smooth(0.3, 0.62, d + (fine - 0.5) * 0.14))
    color = mix(color, core, smooth(0.6, 0.98, d + (fine - 0.5) * 0.18))
    # The vessels running from the core out to each seed.
    color = mix(color, core, rays * smooth(0.14, 0.5, d) * (1 - smooth(0.62, 0.96, d)) * 0.5)
    # A hollow at the very middle, the way a ripe berry has.
    hollow = np.exp(-(((u / 0.1) ** 2) + (((v + 0.02) / 0.26) ** 2)))
    color = mix(color, srgb("#fff3e8"), hollow * 0.8)
    # Seeds along the rim, cut through.
    seeds = np.zeros((size, size), np.float32)
    for point in outline[::9]:
        px, py = point
        toward = np.array([size / 2 - px, size / 2 - py], np.float32)
        toward /= np.linalg.norm(toward) + 1e-6
        cx, cy = (np.array([px, py]) + toward * 7).astype(int)
        cv2.ellipse(seeds, (int(cx), int(cy)), (5, 3), float(np.degrees(np.arctan2(toward[1], toward[0]))), 0, 360, 1.0, -1, cv2.LINE_AA)
    color = mix(color, srgb("#e9b949"), seeds * 0.9)
    color = mix(color, skin, smooth(0.0, 0.012, outside))
    return (np.clip(color, 0, 1) * 255).astype(np.uint8)


def paint_banana():
    size = CELL
    grid = np.linspace(-1, 1, size)
    u, v = np.meshgrid(grid, -grid)
    r = np.hypot(u, v)
    angle = np.arctan2(v, u)
    fibre = noise((size, size), 2.2, 8, 3)
    streak = np.sin(angle * 42 + noise((size, size), 22, 9) * 6) * 0.5 + 0.5
    color = np.ones((size, size, 3), np.float32) * srgb("#f7e8b4")
    color = mix(color, srgb("#fbf1cb"), (1 - smooth(0.3, 0.95, r)) * 0.7)
    color = mix(color, srgb("#ecd488"), (streak**4) * smooth(0.25, 0.8, r) * 0.42)
    color = mix(color, srgb("#e7cc7d"), smooth(0.76, 0.98, r) * 0.7)
    color = color * (0.965 + 0.07 * fibre[..., None])
    # The three-lobed heart of a banana, with its seeds.
    lobes = 0.34 * (1 + 0.28 * np.cos(3 * angle + 0.5))
    ring = np.exp(-(((r - lobes * 0.74) / 0.05) ** 2))
    color = mix(color, srgb("#dfc57c"), ring * 0.3)
    color = mix(color, srgb("#e8d28e"), (1 - smooth(0.02, lobes * 0.55, r)) * 0.3)
    arms = np.exp(-(((np.sin(1.5 * (angle - 0.17))) / 0.08) ** 2)) * smooth(0.02, 0.08, r) * (1 - smooth(lobes * 0.6, lobes * 0.86, r))
    color = mix(color, srgb("#d8bd74"), arms * 0.28)
    seeds = np.zeros((size, size), np.float32)
    for i in range(14):
        a = i / 14 * 2 * np.pi + 0.3
        rad = (0.14 + 0.13 * (i % 2)) * (1 + 0.28 * np.cos(3 * a + 0.5))
        cx, cy = int(size / 2 + np.cos(a) * rad * size / 2), int(size / 2 - np.sin(a) * rad * size / 2)
        cv2.ellipse(seeds, (cx, cy), (4, 2), float(np.degrees(-a)), 0, 360, 1.0, -1, cv2.LINE_AA)
    color = mix(color, srgb("#7a5730"), cv2.GaussianBlur(seeds, (0, 0), 0.9) * 0.6)
    return (np.clip(color, 0, 1) * 255).astype(np.uint8)


def paint_blueberry():
    size = CELL
    bloom = noise((size, size), 28, 21, 5)
    speck = noise((size, size), 1.8, 22, 2)
    color = np.ones((size, size, 3), np.float32) * srgb("#1f2650")
    color = mix(color, srgb("#39447c"), smooth(0.35, 0.6, bloom))
    color = mix(color, srgb("#7d8bb6"), smooth(0.52, 0.76, bloom) * 0.82)
    color = color * (0.9 + 0.2 * speck[..., None])
    return (np.clip(color, 0, 1) * 255).astype(np.uint8)


def paint_mango():
    size = CELL
    streaks = gaussian_filter(rng.random((size, size)).astype(np.float32), sigma=(1.3, 26), mode="wrap")
    streaks = (streaks - streaks.min()) / (streaks.max() - streaks.min())
    clouds = noise((size, size), 40, 31, 3)
    color = np.ones((size, size, 3), np.float32) * srgb("#f7a613")
    color = mix(color, srgb("#fdc437"), smooth(0.35, 0.72, clouds))
    color = mix(color, srgb("#ee8c0b"), smooth(0.58, 0.8, streaks) * 0.5)
    color = mix(color, srgb("#ffd768"), (1 - smooth(0.3, 0.56, streaks)) * 0.32)
    return (np.clip(color, 0, 1) * 255).astype(np.uint8)


def paint_threads():
    """A strip across which each golden thread picks its own shade."""
    size = CELL
    strip = np.linspace(0, 1, size)[None, :]
    strip = np.repeat(strip, size, 0)
    color = np.ones((size, size, 3), np.float32) * srgb("#f4b81f")
    color = mix(color, srgb("#fdd553"), smooth(0.0, 0.5, strip))
    color = mix(color, srgb("#e8970d"), smooth(0.62, 1.0, strip))
    return (np.clip(color, 0, 1) * 255).astype(np.uint8)


def paint_cream():
    size = CELL
    color = np.ones((size, size, 3), np.float32) * srgb("#fffaf0")
    color = color * (0.985 + 0.03 * noise((size, size), 3, 41, 2)[..., None])
    return (np.clip(color, 0, 1) * 255).astype(np.uint8)


def paint_wood(height, width):
    grain = gaussian_filter(rng.random((height, width)).astype(np.float32), sigma=(1.1, 60), mode="wrap")
    grain = (grain - grain.min()) / (grain.max() - grain.min())
    band = noise((height, width), 22, 51, 3)
    rings = np.sin((np.linspace(0, 1, height)[:, None] * 46) + band * 1.8) * 0.5 + 0.5
    color = np.ones((height, width, 3), np.float32) * srgb("#c79a62")
    color = mix(color, srgb("#dcb784"), smooth(0.25, 0.7, grain))
    color = mix(color, srgb("#a9783f"), (rings**5) * 0.46)
    return (np.clip(color, 0, 1) * 255).astype(np.uint8)


def paint_batter():
    size = CELL
    color = np.ones((size, size, 3), np.float32) * srgb("#efe0b8")
    color = color * (0.98 + 0.04 * noise((size, size), 18, 61, 2)[..., None])
    return (np.clip(color, 0, 1) * 255).astype(np.uint8)


def build_atlas():
    atlas = np.zeros((ATLAS, ATLAS, 3), np.uint8)
    layout = {
        (0, 0): paint_strawberry,
        (1, 0): paint_banana,
        (2, 0): paint_blueberry,
        (3, 0): paint_mango,
        (0, 1): paint_cream,
        (1, 1): paint_threads,
        (2, 1): paint_batter,
    }
    for (cx, cy), paint in layout.items():
        atlas[cy * CELL : (cy + 1) * CELL, cx * CELL : (cx + 1) * CELL] = paint()
    atlas[CELL * 2 : CELL * 3, 0:ATLAS] = paint_wood(CELL, ATLAS)
    # Row four is left for plain colours the tools pick by a single texel.
    swatches = ["#f0efe9", "#3b2312", "#e8e2d6", "#b5241d", "#f4ead2", "#c8423a", "#2a2d33", "#d9d4c7"]
    for i, swatch in enumerate(swatches):
        atlas[CELL * 3 : CELL * 4, i * 256 : (i + 1) * 256] = (srgb(swatch) * 255).astype(np.uint8)
    cv2.imwrite(str(OUT / "atlas.png"), atlas[..., ::-1])


def build_terrazzo(size=1024):
    """A polished chip floor of the kind every old Thai shophouse has. Wraps at its edges."""
    base = srgb("#c9ccbf")
    g = np.random.default_rng(7)
    field = np.ones((size, size, 3), np.float32) * base
    # The binder drifts in tone, as a hand-laid slab does.
    drift = noise((size, size), 90, 71, 3)[..., None]
    field = field * (0.96 + 0.08 * drift)
    mottling = noise((size, size), 2.0, 72, 3)[..., None]
    field = field * (0.985 + 0.03 * mottling)

    palette = [
        (srgb("#f6f4ec"), 0.34),
        (srgb("#2c2d2a"), 0.2),
        (srgb("#8f9486"), 0.16),
        (srgb("#a8603f"), 0.1),
        (srgb("#d7b777"), 0.08),
        (srgb("#5f7468"), 0.12),
    ]
    colours = np.array([c for c, _ in palette])
    weights = np.array([w for _, w in palette])
    weights = weights / weights.sum()
    layers = [(420, 4.8, 9.5), (1400, 2.2, 4.4), (3400, 0.9, 1.9)]
    for count, small, large in layers:
        for _ in range(count):
            cx, cy = g.random(2) * size
            radius = g.uniform(small, large)
            sides = g.integers(4, 8)
            start = g.uniform(0, 2 * np.pi)
            angles = np.sort(start + g.uniform(0, 2 * np.pi, sides))
            radii = radius * g.uniform(0.62, 1.15, sides)
            colour = colours[g.choice(len(colours), p=weights)] * g.uniform(0.92, 1.05)
            for ox in (-size, 0, size):
                for oy in (-size, 0, size):
                    if not (-20 < cx + ox < size + 20 and -20 < cy + oy < size + 20):
                        continue
                    points = np.stack([cx + ox + np.cos(angles) * radii, cy + oy + np.sin(angles) * radii], 1)
                    cv2.fillPoly(field, [np.round(points * 8).astype(np.int32)], tuple(float(c) for c in colour), cv2.LINE_AA, shift=3)
    out = np.clip(field, 0, 1)
    cv2.imwrite(str(OUT / "terrazzo.png"), (out[..., ::-1] * 255).astype(np.uint8))


def polar(size):
    grid = (np.arange(size) + 0.5) / size * 2 - 1
    x, y = np.meshgrid(grid, grid)
    return x, y, np.hypot(x, y), np.arctan2(y, x)


def build_griddle(size=2048):
    """Seasoned iron, covering x and y from -1.2 to 1.2: colour, roughness and a height map."""
    x, y, r, angle = polar(size)
    r = r * 1.2
    clouds = noise((size, size), 70, 81, 4)
    blotch = noise((size, size), 26, 82, 4)
    fine = noise((size, size), 2.2, 83, 3)

    color = np.ones((size, size, 3), np.float32) * srgb("#191614")
    color = mix(color, srgb("#201c19"), smooth(0.36, 0.72, clouds))
    color = mix(color, srgb("#121110"), smooth(0.5, 0.82, blotch) * 0.5)
    # Years of butter polish the middle and bake a brown ring where the burner sits.
    ring = np.exp(-(((r - 0.56) / 0.2) ** 2))
    color = mix(color, srgb("#2b221b"), ring * smooth(0.3, 0.7, clouds) * 0.5)
    color = mix(color, srgb("#26201b"), (1 - smooth(0.0, 0.4, r)) * 0.4)
    # The rim where the batter never reaches stays rougher and rustier.
    rim = smooth(0.9, 0.99, r)
    color = mix(color, srgb("#3a2a1f"), rim * smooth(0.42, 0.7, blotch) * 0.55)

    # Scorched flecks: batter that stuck once and was scraped.
    g = np.random.default_rng(84)
    flecks = np.zeros((size, size), np.float32)
    for _ in range(420):
        a = g.uniform(0, 2 * np.pi)
        d = np.sqrt(g.uniform(0.01, 0.95))
        px = int((np.cos(a) * d / 1.2 * 0.5 + 0.5) * size)
        py = int((np.sin(a) * d / 1.2 * 0.5 + 0.5) * size)
        axes = (int(g.uniform(1, 5)), int(g.uniform(1, 3)))
        cv2.ellipse(flecks, (px, py), axes, float(g.uniform(0, 180)), 0, 360, float(g.uniform(0.3, 1)), -1, cv2.LINE_AA)
    flecks = gaussian_filter(flecks, 0.8)
    color = mix(color, srgb("#4a3424"), flecks * 0.55)

    # Pale tide marks left by oil at the edges of old crepes.
    tide = np.zeros((size, size), np.float32)
    for radius, width, strength in ((0.84, 0.006, 0.5), (0.87, 0.004, 0.35), (0.79, 0.005, 0.28)):
        wobble = 0.012 * np.sin(angle * 3 + radius * 40) + 0.008 * np.sin(angle * 7 + radius * 11)
        tide += np.exp(-(((r + wobble - radius) / width) ** 2)) * strength
    tide *= smooth(0.3, 0.6, noise((size, size), 40, 85, 3))
    color = mix(color, srgb("#463a2e"), np.clip(tide, 0, 1) * 0.5)
    color = color * (0.94 + 0.12 * fine[..., None])

    rough = 0.3 + 0.2 * clouds + 0.16 * blotch + 0.16 * flecks + 0.26 * rim
    rough = rough - 0.08 * (1 - smooth(0.0, 0.75, r))

    # Lathe marks, cut in rings, and the very faint unevenness of cast iron.
    lathe = np.sin(r * 640 + 2.2 * noise((size, size), 120, 86, 2)) * 0.5 + 0.5
    lathe2 = np.sin(r * 233 + 3.0 * noise((size, size), 90, 87, 2)) * 0.5 + 0.5
    height = 0.5 + 0.14 * (lathe - 0.5) + 0.1 * (lathe2 - 0.5) + 0.16 * (fine - 0.5) + 0.3 * flecks
    cv2.imwrite(str(OUT / "griddle_color.png"), (np.clip(color, 0, 1)[..., ::-1] * 255).astype(np.uint8))
    cv2.imwrite(str(OUT / "griddle_rough.png"), (np.clip(rough, 0, 1) * 255).astype(np.uint8))
    cv2.imwrite(str(OUT / "griddle_bump.png"), (np.clip(height, 0, 1) * 65535).astype(np.uint16))


ENAMELS = {
    "green": "#2f7a5b",
    "blue": "#2a5a9c",
    "red": "#c5352d",
    "navy": "#1f3560",
    "teal": "#2a8a8a",
    "mustard": "#c58f22",
}


def build_enamel(name, rim_hex, seed, size=1024):
    """The inside of an enamel bowl, planar: white glaze, a painted rim, chips with iron showing."""
    x, y, r, angle = polar(size)
    g = np.random.default_rng(seed)
    glaze = srgb("#f4f1e8")
    color = np.ones((size, size, 3), np.float32) * glaze
    color = color * (0.985 + 0.03 * noise((size, size), 30, seed, 3)[..., None])
    # Old enamel goes faintly grey where food has sat in it.
    color = mix(color, srgb("#ded9cb"), (1 - smooth(0.25, 0.72, r)) * 0.28)
    rim = srgb(rim_hex)
    color = mix(color, rim, smooth(0.905, 0.915, r))
    # The second, thinner painted line just inside the rim.
    color = mix(color, rim, np.exp(-(((r - 0.852) / 0.0065) ** 2)) * 0.92)
    # Chips, most of them on the rim.
    chips = np.zeros((size, size), np.float32)
    for _ in range(9):
        a = g.uniform(0, 2 * np.pi)
        d = g.uniform(0.885, 0.965)
        px = int((np.cos(a) * d * 0.5 + 0.5) * size)
        py = int((np.sin(a) * d * 0.5 + 0.5) * size)
        sides = g.integers(5, 9)
        radius = g.uniform(4, 13)
        turn = np.linspace(0, 2 * np.pi, sides, endpoint=False)
        pts = np.stack(
            [
                px + np.cos(turn) * radius * g.uniform(0.6, 1.2, sides),
                py + np.sin(turn) * radius * g.uniform(0.6, 1.2, sides),
            ],
            1,
        )
        cv2.fillPoly(chips, [pts.astype(np.int32)], 1.0, cv2.LINE_AA)
    halo = np.clip(gaussian_filter(chips, 3.2) * 1.6, 0, 1)
    color = mix(color, srgb("#7c5a3c"), halo * 0.5)
    color = mix(color, srgb("#23201f"), gaussian_filter(chips, 0.7))
    cv2.imwrite(str(OUT / f"enamel_{name}.png"), (np.clip(color, 0, 1)[..., ::-1] * 255).astype(np.uint8))


def build_sunlight(width=2400, height=1500):
    """
    The afternoon coming through a shophouse's folding slatted doors, and a potted
    plant in front of them. A multiply plate: white where the sun lands.
    """
    yy, xx = np.mgrid[0:height, 0:width].astype(np.float32)
    nx = xx / width
    ny = yy / height

    # Shadow lines skew the further they travel across the counter.
    shear = 0.52
    u = nx * 1.6 + ny * shear
    v = ny

    door = np.zeros((height, width), np.float32)
    for start, end in ((-0.3, 0.3), (0.42, 1.02), (1.14, 1.74), (1.86, 2.46)):
        door += smooth(start - 0.012, start + 0.012, u) * (1 - smooth(end - 0.012, end + 0.012, u))
    # The slats: one bright strip per louvre, softened as the sun is not a point.
    slats = np.sin(v * 2 * np.pi * 13 + u * 4.5) * 0.5 + 0.5
    slats = smooth(0.08, 0.7, slats)
    light = door * (0.5 + 0.5 * slats)
    light = gaussian_filter(light, 7)

    # The plant: stems with broad leaves, far enough from the counter to blur.
    g = np.random.default_rng(91)
    leaves = np.zeros((height, width), np.float32)
    clumps = [(0.03, 0.12, 1.0), (0.94, 0.86, 1.3), (0.87, 0.06, 0.8)]
    for cx, cy, spread in clumps:
        for stem in range(9):
            base_angle = g.uniform(0, 2 * np.pi)
            length = g.uniform(0.1, 0.26) * spread
            for step in np.linspace(0.25, 1, 5):
                a = base_angle + g.uniform(-0.3, 0.3)
                px = (cx + np.cos(a) * length * step) * width
                py = (cy + np.sin(a) * length * step * 1.5) * height
                axes = (int(g.uniform(60, 130) * spread), int(g.uniform(20, 40) * spread))
                cv2.ellipse(leaves, (int(px), int(py)), axes, float(np.degrees(a) + g.uniform(-30, 30)), 0, 360, 1.0, -1, cv2.LINE_AA)
    leaves = gaussian_filter(leaves, 19)

    lit = light * (1 - np.clip(leaves * 1.25, 0, 1) * 0.86)
    lit = lit * (0.92 + 0.16 * noise((height, width), 60, 92, 2))
    shade = np.array([0.755, 0.745, 0.785], np.float32)
    sun = np.array([1.0, 0.985, 0.94], np.float32)
    plate = shade + (sun - shade) * np.clip(lit, 0, 1)[..., None]
    cv2.imwrite(str(OUT / "sunlight.png"), (np.clip(plate, 0, 1)[..., ::-1] * 255).astype(np.uint8))


build_atlas()
build_terrazzo()
build_griddle()
for index, (enamel_name, enamel_rim) in enumerate(ENAMELS.items()):
    build_enamel(enamel_name, enamel_rim, 100 + index)
build_sunlight()
print("wrote", OUT)
