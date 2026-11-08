"""Shrinks the renders into the webp files the page loads:

    python web/scripts/laleng/pack_assets.py <work folder> <public folder>

Sizes are what the page shows at twice the pixel density and no more: the griddle
fills the screen, a bowl is about two hundred pixels across.
"""

import sys
from pathlib import Path

import cv2

WORK = Path(sys.argv[1])
PUBLIC = Path(sys.argv[2])
PUBLIC.mkdir(parents=True, exist_ok=True)


def pack(source, target, size, quality, keep_alpha=True):
    image = cv2.imread(str(WORK / source), cv2.IMREAD_UNCHANGED)
    if image is None:
        raise FileNotFoundError(source)
    height, width = image.shape[:2]
    if size and max(height, width) != size:
        scale = size / max(height, width)
        image = cv2.resize(image, (round(width * scale), round(height * scale)), interpolation=cv2.INTER_AREA)
    if not keep_alpha and image.shape[2] == 4:
        image = image[..., :3]
    cv2.imwrite(str(PUBLIC / target), image, [cv2.IMWRITE_WEBP_QUALITY, quality])
    print(f"{target}: {(PUBLIC / target).stat().st_size // 1024} KB")


pack("griddle.png", "griddle.webp", 1960, 86)
pack("griddle.png", "griddle-small.webp", 1100, 84)
for bowl in ("strawberry", "banana", "blueberry", "mango", "cream", "threads"):
    pack(f"bowl_{bowl}.png", f"bowl-{bowl}.webp", 520, 84)
for bottle in ("chocolate", "milk", "berry"):
    pack(f"bottle_{bottle}.png", f"bottle-{bottle}.webp", 520, 84)
pack("atlas.png", "atlas.webp", 1024, 86, keep_alpha=False)
pack("terrazzo.png", "terrazzo.webp", 768, 78, keep_alpha=False)
pack("sunlight.png", "sunlight.webp", 1600, 70, keep_alpha=False)
