"""Turns a word into the pen strokes a squeeze bottle follows on the griddle.

The word is set in a Thai face, thinned to a one pixel skeleton, traced into
polylines and written to src/components/labs/laleng/lettering.ts, so the page
draws a real letterform in batter rather than something guessed by hand:

    python web/scripts/laleng/make_lettering.py <font file> [preview.png]
"""

import json
import sys
from pathlib import Path

import cv2
import numpy as np
from PIL import Image, ImageDraw, ImageFont

WORD = "ละเลง"
FONT = sys.argv[1]
PREVIEW = sys.argv[2] if len(sys.argv) > 2 else None
OUT = Path(__file__).resolve().parents[2] / "src/components/labs/laleng/lettering.ts"
SIZE = 460


def set_word():
    font = ImageFont.truetype(FONT, SIZE)
    left, top, right, bottom = font.getbbox(WORD)
    margin = 40
    image = Image.new("L", (right - left + margin * 2, bottom - top + margin * 2), 0)
    ImageDraw.Draw(image).text((margin - left, margin - top), WORD, fill=255, font=font)
    return (np.asarray(image) > 110).astype(np.uint8)


def thin(mask):
    """Zhang-Suen thinning, written with array shifts so a 1000 pixel word takes under a second."""
    image = mask.copy()
    while True:
        changed = 0
        for phase in (0, 1):
            p2 = np.roll(image, 1, 0)
            p3 = np.roll(p2, -1, 1)
            p4 = np.roll(image, -1, 1)
            p5 = np.roll(p4, -1, 0)
            p6 = np.roll(image, -1, 0)
            p7 = np.roll(p6, 1, 1)
            p8 = np.roll(image, 1, 1)
            p9 = np.roll(p8, 1, 0)
            neighbours = p2 + p3 + p4 + p5 + p6 + p7 + p8 + p9
            ring = [p2, p3, p4, p5, p6, p7, p8, p9, p2]
            crossings = sum(((ring[i] == 0) & (ring[i + 1] == 1)).astype(np.uint8) for i in range(8))
            if phase == 0:
                a = p2 * p4 * p6
                b = p4 * p6 * p8
            else:
                a = p2 * p4 * p8
                b = p2 * p6 * p8
            remove = (image == 1) & (neighbours >= 2) & (neighbours <= 6) & (crossings == 1) & (a == 0) & (b == 0)
            changed += int(remove.sum())
            image[remove] = 0
        if changed == 0:
            return image


NEIGHBOURS = [(-1, -1), (0, -1), (1, -1), (-1, 0), (1, 0), (-1, 1), (0, 1), (1, 1)]


def around(skeleton, x, y):
    out = []
    for dx, dy in NEIGHBOURS:
        nx, ny = x + dx, y + dy
        if 0 <= ny < skeleton.shape[0] and 0 <= nx < skeleton.shape[1] and skeleton[ny, nx]:
            out.append((nx, ny))
    return out


def trace(skeleton):
    """Walks the skeleton from its ends: each walk continues until it dead-ends or would repeat itself."""
    visited_edges = set()
    points = list(zip(*np.nonzero(skeleton)[::-1]))
    degree = {(int(x), int(y)): len(around(skeleton, int(x), int(y))) for x, y in points}
    starts = sorted((p for p, d in degree.items() if d == 1), key=lambda p: (p[0], p[1]))
    starts += sorted((p for p, d in degree.items() if d >= 3), key=lambda p: (p[0], p[1]))
    starts += sorted((p for p, d in degree.items() if d == 2), key=lambda p: (p[0], p[1]))
    strokes = []
    for start in starts:
        while True:
            options = [n for n in around(skeleton, *start) if (start, n) not in visited_edges]
            if not options:
                break
            stroke = [start]
            current = start
            heading = None
            while True:
                options = [n for n in around(skeleton, *current) if (current, n) not in visited_edges]
                if not options:
                    break
                if heading is None:
                    chosen = options[0]
                else:
                    # Carry straight on through a junction, as a hand would.
                    chosen = max(options, key=lambda n: (n[0] - current[0]) * heading[0] + (n[1] - current[1]) * heading[1])
                visited_edges.add((current, chosen))
                visited_edges.add((chosen, current))
                recent = stroke[-6:]
                heading = (chosen[0] - recent[0][0], chosen[1] - recent[0][1])
                stroke.append(chosen)
                current = chosen
            if len(stroke) > 22:
                strokes.append(stroke)
    return strokes


def simplify(stroke):
    curve = np.asarray(stroke, np.float32).reshape(-1, 1, 2)
    points = cv2.approxPolyDP(curve, 1.6, False).reshape(-1, 2)
    return points


def main():
    mask = set_word()
    skeleton = thin(mask)
    strokes = [simplify(s) for s in trace(skeleton)]
    strokes.sort(key=lambda s: float(s[:, 0].min()))
    width = mask.shape[1]
    height = mask.shape[0]
    scale = 1.5 / width
    output = []
    for stroke in strokes:
        xs = (stroke[:, 0] - width / 2) * scale
        ys = (height / 2 - stroke[:, 1]) * scale
        output.append([round(float(v), 3) for pair in zip(xs, ys) for v in pair])
    count = sum(len(s) // 2 for s in output)

    body = ",\n".join("  " + json.dumps(s, separators=(",", ":")) for s in output)
    OUT.write_text(
        "/**\n"
        " * The strokes of the griddle's opening word, traced from a Thai face by\n"
        " * scripts/laleng/make_lettering.py. Each stroke is x, y, x, y..., in griddle radii.\n"
        " */\n"
        f"export const LETTER_STROKES: readonly (readonly number[])[] = [\n{body},\n];\n",
        encoding="utf-8",
        newline="\n",
    )
    print(f"{len(output)} strokes, {count} points, wrote {OUT}")

    if PREVIEW:
        sheet = np.zeros((height, width, 3), np.uint8)
        sheet[mask > 0] = (60, 60, 60)
        for index, stroke in enumerate(strokes):
            colour = tuple(int(c) for c in cv2.cvtColor(np.uint8([[[index * 23 % 180, 220, 255]]]), cv2.COLOR_HSV2BGR)[0, 0])
            cv2.polylines(sheet, [stroke.astype(np.int32).reshape(-1, 1, 2)], False, colour, 3, cv2.LINE_AA)
            cv2.circle(sheet, tuple(int(v) for v in stroke[0]), 7, (255, 255, 255), -1)
        cv2.imwrite(PREVIEW, sheet)


main()
