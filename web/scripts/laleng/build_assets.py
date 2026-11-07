"""Builds everything /labs/laleng draws that is not simulated, inside Blender.

The toppings and tools are generated here with numpy, exported to one binary for
the page, and the same geometry fills the bowls in the rendered sprites, so what
flies off a bowl is what was sitting in it. Run make_textures.py first, then:

    blender -b -P web/scripts/laleng/build_assets.py -- <work folder> <public folder> [griddle meshes bowls bottles]

One griddle radius is one unit here and on the page: about 18 cm.
"""

import json
import math
import struct
import sys
from pathlib import Path

import bpy
import numpy as np
from mathutils import Vector
from mathutils.bvhtree import BVHTree

args = sys.argv[sys.argv.index("--") + 1 :]
WORK = Path(args[0])
PUBLIC = Path(args[1])
JOBS = set(args[2:]) or {"griddle", "meshes", "bowls", "bottles"}
PUBLIC.mkdir(parents=True, exist_ok=True)

CELL = 512
ATLAS = 2048
rng = np.random.default_rng(23)


# ---------------------------------------------------------------------------
# Atlas addresses. Image coordinates, origin top left, the way the page reads them.
# ---------------------------------------------------------------------------


def cell_uv(column, row, s, t):
    return np.stack([(column + np.asarray(s)) * CELL / ATLAS, (row + np.asarray(t)) * CELL / ATLAS], -1)


def swatch_uv(index):
    return np.array([(index + 0.5) * 256 / ATLAS, (3.5 * CELL) / ATLAS], np.float32)


SWATCH = {"dark": 6, "cap": 3, "white": 0, "cocoa": 1}


# ---------------------------------------------------------------------------
# Geometry helpers. A mesh is a dict: positions, uvs, triangles, optional normals.
# ---------------------------------------------------------------------------


def grid_triangles(rows, columns, closed=True, start=0):
    tris = []
    span = columns if closed else columns - 1
    for r in range(rows - 1):
        for c in range(span):
            a = start + r * columns + c
            b = start + r * columns + (c + 1) % columns
            d = start + (r + 1) * columns + c
            e = start + (r + 1) * columns + (c + 1) % columns
            tris.append((a, b, e))
            tris.append((a, e, d))
    return tris


def combine(*parts):
    positions, uvs, tris, normals = [], [], [], []
    offset = 0
    for part in parts:
        positions.append(part["positions"])
        uvs.append(part["uvs"])
        tris.append(np.asarray(part["triangles"], np.int32) + offset)
        normals.append(part.get("normals"))
        offset += len(part["positions"])
    out = {
        "positions": np.concatenate(positions).astype(np.float32),
        "uvs": np.concatenate(uvs).astype(np.float32),
        "triangles": np.concatenate(tris),
    }
    if all(n is not None for n in normals):
        out["normals"] = np.concatenate(normals).astype(np.float32)
    return out


def computed_normals(positions, triangles):
    normals = np.zeros_like(positions)
    a = positions[triangles[:, 0]]
    b = positions[triangles[:, 1]]
    c = positions[triangles[:, 2]]
    face = np.cross(b - a, c - a)
    for i in range(3):
        np.add.at(normals, triangles[:, i], face)
    lengths = np.linalg.norm(normals, axis=1, keepdims=True)
    return normals / np.maximum(lengths, 1e-9)


def revolve(profile, uv_of, segments=32):
    """Turns a list of (radius, z) about the Z axis. `uv_of(ring, column)` paints it."""
    profile = np.asarray(profile, np.float32)
    rows = len(profile)
    positions = np.zeros((rows * segments, 3), np.float32)
    uvs = np.zeros((rows * segments, 2), np.float32)
    for r in range(rows):
        for c in range(segments):
            a = c / segments * 2 * math.pi
            positions[r * segments + c] = (profile[r, 0] * math.cos(a), profile[r, 0] * math.sin(a), profile[r, 1])
            uvs[r * segments + c] = uv_of(r / max(rows - 1, 1), c / segments, a, profile[r])
    return {"positions": positions, "uvs": uvs, "triangles": grid_triangles(rows, segments)}


def smooth_profile(points, per_corner=5, reach=0.008):
    """Rounds every corner of a lathe profile, since a sharp edge catches no light."""
    points = np.asarray(points, np.float64)
    out = [points[0]]
    for i in range(1, len(points) - 1):
        before = points[i - 1] - points[i]
        after = points[i + 1] - points[i]
        cut = min(reach, np.linalg.norm(before) * 0.45, np.linalg.norm(after) * 0.45)
        start = points[i] + before / np.linalg.norm(before) * cut
        end = points[i] + after / np.linalg.norm(after) * cut
        for k in range(per_corner + 1):
            t = k / per_corner
            out.append((1 - t) ** 2 * start + 2 * (1 - t) * t * points[i] + t**2 * end)
    out.append(points[-1])
    return np.asarray(out)


def sweep(path, section, uv_of):
    """Carries a closed cross-section along a path. `section(i)` returns it as (x, y) pairs in the path's frame."""
    path = np.asarray(path, np.float32)
    count = len(path)
    tangents = np.gradient(path, axis=0)
    tangents /= np.maximum(np.linalg.norm(tangents, axis=1, keepdims=True), 1e-9)
    up = np.array([0.0, 0.0, 1.0], np.float32)
    if abs(float(np.dot(tangents[0], up))) > 0.9:
        up = np.array([1.0, 0.0, 0.0], np.float32)
    frame_x = np.cross(up, tangents[0])
    frame_x /= np.linalg.norm(frame_x)
    rows = []
    uv_rows = []
    for i in range(count):
        # Parallel transport, so the section does not twist where the path turns.
        frame_x = frame_x - tangents[i] * np.dot(frame_x, tangents[i])
        frame_x /= max(np.linalg.norm(frame_x), 1e-9)
        frame_y = np.cross(tangents[i], frame_x)
        ring = np.asarray(section(i), np.float32)
        rows.append(path[i] + ring[:, 0, None] * frame_x + ring[:, 1, None] * frame_y)
        uv_rows.append([uv_of(i / max(count - 1, 1), c / len(ring)) for c in range(len(ring))])
    columns = len(rows[0])
    return {
        "positions": np.concatenate(rows).astype(np.float32),
        "uvs": np.asarray(uv_rows, np.float32).reshape(-1, 2),
        "triangles": grid_triangles(count, columns),
    }


# ---------------------------------------------------------------------------
# Toppings
# ---------------------------------------------------------------------------


def strawberry_slice():
    """A cut through a berry, painted to match the atlas: heart outline, pale core, seeds at the rim."""
    samples = 36
    t = np.linspace(0, 2 * np.pi, samples, endpoint=False)
    x = 0.8 * np.sin(t) * (1 - 0.3 * np.cos(t))
    y = -0.96 * np.cos(t)
    y = y - 0.1 * np.exp(-((x / 0.2) ** 2)) * (y > 0)
    scale = 0.0875
    half = 0.011
    rings = [(0.001, half), (0.5, half), (0.86, half), (0.985, half * 0.8), (1.03, 0), (0.985, -half * 0.8), (0.86, -half), (0.5, -half), (0.001, -half)]
    positions, uvs = [], []
    for ring, z in rings:
        positions.append(np.stack([x * scale * ring, y * scale * ring, np.full(samples, z)], 1))
        s = np.clip(x * ring * 0.5 + 0.5, 0, 1)
        v = np.clip(1 - (y * ring * 0.5 + 0.5), 0, 1)
        uvs.append(cell_uv(0, 0, s, v))
    return {
        "positions": np.concatenate(positions),
        "uvs": np.concatenate(uvs),
        "triangles": grid_triangles(len(rings), samples),
    }


def banana_slice():
    samples = 28
    t = np.linspace(0, 2 * np.pi, samples, endpoint=False)
    wobble = 1 + 0.02 * np.cos(3 * t + 0.5)
    radius = 0.095
    half = 0.0125
    rings = [(0.001, half), (0.5, half), (0.84, half), (0.965, half * 0.72), (1.0, 0), (0.965, -half * 0.72), (0.84, -half), (0.5, -half), (0.001, -half)]
    positions, uvs = [], []
    for ring, z in rings:
        positions.append(np.stack([np.cos(t) * wobble * radius * ring, np.sin(t) * wobble * radius * ring, np.full(samples, z)], 1))
        uvs.append(cell_uv(1, 0, np.cos(t) * ring * 0.47 + 0.5, 0.5 - np.sin(t) * ring * 0.47))
    return {
        "positions": np.concatenate(positions),
        "uvs": np.concatenate(uvs),
        "triangles": grid_triangles(len(rings), samples),
    }


def blueberry():
    """A berry with its crown sunk into a star. The crown is its own patch, or its colours would smear across the atlas."""
    columns = 20
    radius = 0.036
    crown_edge = 0.46

    def patch(polars, uv_at):
        positions = []
        uvs = []
        for polar in polars:
            for c in range(columns):
                a = c / columns * 2 * math.pi
                near_crown = max(0.0, 1 - polar / 0.72)
                sink = near_crown * near_crown * 0.34 * (1 + 0.45 * math.cos(a * 5))
                radial = radius * (1 - sink)
                positions.append((radial * math.sin(polar) * math.cos(a), radial * math.sin(polar) * math.sin(a), radial * math.cos(polar) * 0.9))
                uvs.append(uv_at(polar, a))
        return {
            "positions": np.asarray(positions, np.float32),
            "uvs": np.asarray(uvs, np.float32),
            "triangles": grid_triangles(len(polars), columns),
        }

    dark = swatch_uv(SWATCH["dark"])
    crown = patch(np.linspace(0, crown_edge, 3), lambda polar, a: dark)
    body = patch(
        np.linspace(crown_edge, math.pi, 10),
        lambda polar, a: cell_uv(2, 0, 0.5 + 0.42 * math.sin(polar) * math.cos(a), 0.5 + 0.42 * math.sin(polar) * math.sin(a) * (1 if polar < 1.57 else -1)),
    )
    return combine(crown, body)


def mango_cube():
    """A hand-cut cube: every face its own patch of the painted flesh, edges rounded with true normals."""
    half = 0.0445
    inner = half * 0.72
    n = 4
    faces = [
        ((1, 0, 0), (0, 1, 0), (0, 0, 1)),
        ((-1, 0, 0), (0, 0, 1), (0, 1, 0)),
        ((0, 1, 0), (0, 0, 1), (1, 0, 0)),
        ((0, -1, 0), (1, 0, 0), (0, 0, 1)),
        ((0, 0, 1), (1, 0, 0), (0, 1, 0)),
        ((0, 0, -1), (0, 1, 0), (1, 0, 0)),
    ]
    positions, normals, uvs, tris = [], [], [], []
    for index, (axis, tangent_a, tangent_b) in enumerate(faces):
        axis = np.array(axis, np.float32)
        tangent_a = np.array(tangent_a, np.float32)
        tangent_b = np.array(tangent_b, np.float32)
        start = len(positions)
        origin_s = rng.uniform(0.05, 0.55)
        origin_t = rng.uniform(0.05, 0.55)
        for j in range(n + 1):
            for i in range(n + 1):
                s = i / n * 2 - 1
                t = j / n * 2 - 1
                raw = axis * half + tangent_a * s * half + tangent_b * t * half
                clamped = np.clip(raw, -inner, inner)
                direction = raw - clamped
                direction /= max(np.linalg.norm(direction), 1e-9)
                positions.append(clamped + direction * (half - inner))
                normals.append(direction)
                uvs.append(cell_uv(3, 0, origin_s + (s * 0.5 + 0.5) * 0.4, origin_t + (t * 0.5 + 0.5) * 0.4))
        for j in range(n):
            for i in range(n):
                a = start + j * (n + 1) + i
                b = a + 1
                d = a + (n + 1)
                e = d + 1
                tris.append((a, b, e))
                tris.append((a, e, d))
    return {
        "positions": np.asarray(positions, np.float32) * np.array([1.0, 0.92, 0.88], np.float32),
        "uvs": np.asarray(uvs, np.float32),
        "triangles": tris,
        "normals": np.asarray(normals, np.float32),
    }


def cream_rosette():
    """A piped star: one continuous rope spiralling up to a pulled tip."""
    steps = 60
    points = 8
    path = []
    for i in range(steps):
        t = i / (steps - 1)
        turns = 2.35 * t * 2 * math.pi
        radius = 0.078 * (1 - t) ** 0.8 + 0.002
        z = 0.022 + 0.104 * t**1.15
        path.append((radius * math.cos(turns), radius * math.sin(turns), z))

    def section(i):
        t = i / (steps - 1)
        grow = min(1.0, (i + 0.5) / 4)
        width = (0.036 * (1 - t) + 0.011) * grow
        if i == steps - 1:
            width = 0.0009
        ring = []
        for c in range(points * 2):
            a = c / (points * 2) * 2 * math.pi
            reach = 1.0 if c % 2 == 0 else 0.68
            ring.append((math.cos(a) * width * reach, math.sin(a) * width * reach))
        return ring

    return sweep(path, section, lambda along, around: cell_uv(0, 1, 0.1 + along * 0.8, 0.1 + around * 0.8))


def thread_nest():
    """Foi thong: a loose nest of egg-yolk threads, each thread a closed wandering loop."""
    strands = []
    for strand in range(20):
        phase = rng.uniform(0, 6.28, 6)
        tilt = rng.uniform(-0.8, 0.8)
        samples = 34
        reach = rng.uniform(0.055, 0.118)
        shade = rng.uniform(0.04, 0.96)
        path = []
        for i in range(samples):
            t = i / (samples - 1) * 2 * math.pi
            x = reach * math.cos(t + phase[0]) + 0.018 * math.cos(3 * t + phase[1])
            y = reach * math.sin(t + phase[0]) * (0.75 + 0.25 * math.cos(tilt)) + 0.018 * math.sin(4 * t + phase[2])
            z = 0.022 + 0.018 * math.sin(2 * t + phase[3]) + tilt * 0.022 * math.sin(t + phase[4]) + 0.006 * math.sin(5 * t + phase[5])
            path.append((x, y, max(z, 0.006)))

        def section(_i):
            return [(math.cos(a) * 0.0038, math.sin(a) * 0.0038) for a in (0, 2.094, 4.189)]

        strands.append(sweep(path, section, lambda along, around, s=shade: cell_uv(1, 1, s, 0.2 + along * 0.6)))
    return combine(*strands)


# ---------------------------------------------------------------------------
# Tools
# ---------------------------------------------------------------------------


def ladle_bowl():
    """A hemisphere of steel, centre at the origin and rim at z = 0, the lip being the far side from the handle."""
    radius = 0.19
    thickness = 0.006
    profile = []
    for i in range(10):
        a = i / 9 * math.pi / 2
        profile.append((radius * math.sin(a), -radius * math.cos(a)))
    profile.append((radius + 0.006, 0.0))
    profile.append((radius + 0.006, 0.008))
    profile.append((radius - thickness, 0.006))
    for i in range(9, -1, -1):
        a = i / 9 * math.pi / 2
        profile.append(((radius - thickness) * math.sin(a), -(radius - thickness) * math.cos(a)))
    uv = swatch_uv(SWATCH["white"])
    return revolve(profile, lambda *_: uv, segments=32)


def ladle_handle():
    points = 16
    path = []
    for i in range(points):
        t = i / (points - 1)
        x = 0.185 + 1.25 * t
        z = 0.004 + 0.36 * t**0.8 + 0.1 * math.sin(t * math.pi) * 0.3
        path.append((x, 0.0, z))

    def section(i):
        t = i / (points - 1)
        wide = 0.03 * (0.72 + 0.5 * t)
        thin = 0.0065
        return [(math.cos(a) * wide, math.sin(a) * thin) for a in np.linspace(0, 2 * np.pi, 8, endpoint=False)]

    uv = swatch_uv(SWATCH["white"])
    return sweep(path, section, lambda *_: uv)


def wood_uv(along, around, row_offset=0.0):
    return cell_uv(0, 2, (along * 3.6) % 4, 0.05 + 0.9 * ((around * 0.5 + row_offset) % 1))


def rake():
    """A crepe rake: a thin bar along X, a dowel leaving its centre. Bar's lower edge at z = 0."""
    half_length = 0.28
    samples = 18
    path = [(-half_length + i / (samples - 1) * 2 * half_length, 0.0, 0.03) for i in range(samples)]

    def bar_section(i):
        edge = abs(i / (samples - 1) * 2 - 1)
        round_off = math.sqrt(max(1 - max(0, (edge - 0.94) / 0.06) ** 2, 0.02))
        return [(x * round_off, y * round_off) for x, y in ((-0.022, -0.03), (0.022, -0.03), (0.03, -0.018), (0.03, 0.02), (0.016, 0.03), (-0.016, 0.03), (-0.03, 0.02), (-0.03, -0.018))]

    bar = sweep(path, bar_section, lambda along, around: wood_uv(along * 0.2, around, 0.1))

    handle_points = 10
    handle_path = []
    for i in range(handle_points):
        t = i / (handle_points - 1)
        handle_path.append((0.0, 0.02 + t * 0.92, 0.04 + t * 0.62))

    def handle_section(i):
        t = i / (handle_points - 1)
        width = 0.019 * (0.8 + 0.3 * t)
        if i in (0, handle_points - 1):
            width *= 0.6
        return [(math.cos(a) * width, math.sin(a) * width) for a in np.linspace(0, 2 * np.pi, 8, endpoint=False)]

    handle = sweep(handle_path, handle_section, lambda along, around: wood_uv(along * 0.3 + 0.4, around, 0.45))
    return combine(bar, handle)


def spatula_blade():
    """A long palette knife: its tip at the origin pointing along -X."""
    steps = 22
    positions, uvs = [], []
    uv = swatch_uv(SWATCH["white"])
    for i in range(steps):
        t = i / (steps - 1)
        x = t * 0.86
        width = 0.058 * min(1.0, math.sqrt(max(t, 0) * 12 + 0.04)) * (1 - 0.32 * t)
        z = 0.003 + 0.09 * max(0.0, (t - 0.72) / 0.28) ** 2
        for side in (-1, 1):
            positions.append((x, side * width, z))
            uvs.append(uv)
    tris = []
    for i in range(steps - 1):
        a = i * 2
        tris.append((a, a + 1, a + 3))
        tris.append((a, a + 3, a + 2))
    return {"positions": np.asarray(positions, np.float32), "uvs": np.asarray(uvs, np.float32), "triangles": tris}


def spatula_handle():
    steps = 12
    path = []
    for i in range(steps):
        t = i / (steps - 1)
        path.append((0.84 + t * 0.58, 0.0, 0.092 + t * 0.09))

    def section(i):
        t = i / (steps - 1)
        grip = 0.03 * (0.75 + 0.42 * math.sin(t * math.pi))
        if i in (0, steps - 1):
            grip *= 0.72
        return [(math.cos(a) * grip * 0.68, math.sin(a) * grip) for a in np.linspace(0, 2 * np.pi, 10, endpoint=False)]

    return sweep(path, section, lambda along, around: wood_uv(along * 0.3, around, 0.72))


def bottle_body():
    """A squeeze bottle held nozzle down: its tip at the origin, its axis along +Z."""
    profile = smooth_profile([(0.045, 0.2), (0.075, 0.21), (0.14, 0.3), (0.14, 0.9), (0.118, 0.985), (0.001, 0.995)], per_corner=6, reach=0.05)
    uv = swatch_uv(SWATCH["white"])
    return revolve(profile, lambda *_: uv, segments=32)


def bottle_cap():
    profile = smooth_profile([(0.001, 0.0), (0.012, 0.0), (0.032, 0.15), (0.078, 0.175), (0.078, 0.215), (0.045, 0.222)], per_corner=4, reach=0.012)
    uv = swatch_uv(SWATCH["white"])
    return revolve(profile, lambda *_: uv, segments=16)


def face_outwards(mesh):
    """Every generator winds its own way round: this makes the triangles of a closed mesh all face out."""
    positions = np.asarray(mesh["positions"], np.float64)
    triangles = np.asarray(mesh["triangles"], np.int64)
    centre = positions.mean(axis=0)
    a = positions[triangles[:, 0]] - centre
    b = positions[triangles[:, 1]] - centre
    c = positions[triangles[:, 2]] - centre
    if float(np.einsum("ij,ij->i", a, np.cross(b, c)).sum()) < 0:
        mesh = dict(mesh)
        mesh["triangles"] = triangles[:, ::-1].astype(np.int32)
    return mesh


def build_meshes():
    meshes = {
        "strawberry": strawberry_slice(),
        "banana": banana_slice(),
        "blueberry": blueberry(),
        "mango": mango_cube(),
        "cream": cream_rosette(),
        "threads": thread_nest(),
        "ladleBowl": ladle_bowl(),
        "ladleHandle": ladle_handle(),
        "rake": rake(),
        "spatulaBlade": spatula_blade(),
        "spatulaHandle": spatula_handle(),
        "bottleBody": bottle_body(),
        "bottleCap": bottle_cap(),
    }
    return {name: face_outwards(mesh) for name, mesh in meshes.items()}


def bake_ao(mesh, rays=28, reach=0.26):
    """How much of the sky each vertex can see, cast through the mesh itself. Stored in the vertex colour."""
    positions = mesh["positions"]
    triangles = np.asarray(mesh["triangles"], np.int32)
    normals = mesh.get("normals")
    if normals is None:
        normals = computed_normals(positions, triangles)
    tree = BVHTree.FromPolygons([tuple(p) for p in positions.tolist()], [tuple(t) for t in triangles.tolist()], all_triangles=True)
    g = np.random.default_rng(5)
    samples = g.random((rays, 2))
    ao = np.zeros(len(positions), np.float32)
    for index, (position, normal) in enumerate(zip(positions, normals)):
        n = Vector(normal.tolist())
        helper = Vector((1, 0, 0)) if abs(n.x) < 0.8 else Vector((0, 1, 0))
        tangent = n.cross(helper).normalized()
        bitangent = n.cross(tangent)
        origin = Vector(position.tolist()) + n * 0.002
        open_rays = 0
        for u, v in samples:
            radius = math.sqrt(u)
            angle = 2 * math.pi * v
            direction = tangent * (radius * math.cos(angle)) + bitangent * (radius * math.sin(angle)) + n * math.sqrt(max(1 - u, 0))
            hit, _, _, _ = tree.ray_cast(origin, direction, reach)
            if hit is None:
                open_rays += 1
        ao[index] = open_rays / rays
    return np.clip(0.28 + 0.8 * ao, 0, 1), normals


def align(handle, boundary):
    pad = (-handle.tell()) % boundary
    if pad:
        handle.write(b"\0" * pad)


def export_meshes(meshes):
    index = {}
    blob_path = PUBLIC / "meshes.bin"
    body = WORK / "meshes.body"
    with open(body, "wb") as handle:
        for name, mesh in meshes.items():
            ao, normals = bake_ao(mesh)
            positions = mesh["positions"]
            triangles = np.asarray(mesh["triangles"], np.uint16)
            align(handle, 4)
            entry = {"vertices": int(len(positions)), "indices": int(triangles.size)}
            entry["position"] = handle.tell()
            handle.write(positions.astype("<f4").tobytes())
            entry["normal"] = handle.tell()
            handle.write((np.clip(normals, -1, 1) * 127).astype(np.int8).tobytes())
            align(handle, 2)
            entry["uv"] = handle.tell()
            handle.write((np.clip(mesh["uvs"], 0, 1) * 65535).astype("<u2").tobytes())
            entry["ao"] = handle.tell()
            handle.write((ao * 255).astype(np.uint8).tobytes())
            align(handle, 2)
            entry["index"] = handle.tell()
            handle.write(triangles.astype("<u2").tobytes())
            index[name] = entry
    header = json.dumps(index, separators=(",", ":")).encode("utf-8")
    header += b" " * ((-len(header) - 4) % 4)
    with open(blob_path, "wb") as out:
        out.write(struct.pack("<I", len(header)))
        out.write(header)
        out.write(body.read_bytes())
    body.unlink()
    total = sum(entry["vertices"] for entry in index.values())
    print(f"meshes.bin: {blob_path.stat().st_size} bytes, {total} vertices")


# ---------------------------------------------------------------------------
# Blender: scene, materials, placing the geometry
# ---------------------------------------------------------------------------


def to_blender(name, mesh, material=None):
    data = bpy.data.meshes.new(name)
    triangles = np.asarray(mesh["triangles"], np.int32)
    data.from_pydata(mesh["positions"].tolist(), [], triangles.tolist())
    uv_layer = data.uv_layers.new(name="UVMap")
    vertex_of_loop = np.zeros(len(data.loops), np.int32)
    data.loops.foreach_get("vertex_index", vertex_of_loop)
    flat = mesh["uvs"][vertex_of_loop].copy()
    flat[:, 1] = 1 - flat[:, 1]
    uv_layer.uv.foreach_set("vector", flat.ravel())
    data.shade_smooth()
    data.update()
    obj = bpy.data.objects.new(name, data)
    bpy.context.collection.objects.link(obj)
    if material is not None:
        data.materials.append(material)
    return obj


def clear_scene():
    bpy.ops.wm.read_factory_settings(use_empty=True)
    prefs = bpy.context.preferences.addons["cycles"].preferences
    prefs.compute_device_type = "OPTIX"
    prefs.get_devices()
    for device in prefs.devices:
        device.use = device.type == "OPTIX"
    scene = bpy.context.scene
    scene.render.engine = "CYCLES"
    scene.cycles.device = "GPU"
    scene.cycles.use_denoising = True
    scene.cycles.denoiser = "OPENIMAGEDENOISE"
    scene.cycles.max_bounces = 8
    scene.render.film_transparent = True
    scene.render.image_settings.file_format = "PNG"
    scene.render.image_settings.color_mode = "RGBA"
    scene.render.image_settings.color_depth = "8"
    scene.view_settings.view_transform = "Khronos PBR Neutral"
    scene.view_settings.look = "None"
    return scene


def new_material(name):
    material = bpy.data.materials.new(name)
    material.use_nodes = True
    nodes = material.node_tree.nodes
    principled = next(n for n in nodes if n.type == "BSDF_PRINCIPLED")
    return material, principled


def linear(hex_colour):
    channels = [int(hex_colour[i : i + 2], 16) / 255 for i in (1, 3, 5)]
    return [(c / 12.92 if c <= 0.04045 else ((c + 0.055) / 1.055) ** 2.4) for c in channels] + [1.0]


def textured(name, roughness=0.5, subsurface=0.0, coat=0.0, radius=(0.03, 0.012, 0.006)):
    material, shader = new_material(name)
    image = bpy.data.images.load(str(WORK / "atlas.png"), check_existing=True)
    node = material.node_tree.nodes.new("ShaderNodeTexImage")
    node.image = image
    material.node_tree.links.new(node.outputs["Color"], shader.inputs["Base Color"])
    shader.inputs["Roughness"].default_value = roughness
    shader.inputs["Subsurface Weight"].default_value = subsurface
    shader.inputs["Subsurface Radius"].default_value = radius
    shader.inputs["Subsurface Scale"].default_value = 1.0
    shader.inputs["Coat Weight"].default_value = coat
    shader.inputs["Coat Roughness"].default_value = 0.18
    return material


def place_light(scene, window_energy=260):
    """The one sun of the whole page: from the upper left, so every shadow falls down and to the right."""
    world = bpy.data.worlds.new("room")
    world.use_nodes = True
    background = world.node_tree.nodes["Background"]
    background.inputs["Color"].default_value = linear("#d8d4cc")
    background.inputs["Strength"].default_value = 0.62
    scene.world = world

    sun_data = bpy.data.lights.new("sun", "SUN")
    sun_data.energy = 2.6
    sun_data.angle = math.radians(5.5)
    sun_data.color = (1.0, 0.94, 0.86)
    sun = bpy.data.objects.new("sun", sun_data)
    bpy.context.collection.objects.link(sun)
    sun.rotation_mode = "XYZ"
    direction = Vector((-0.42, 0.55, 0.72)).normalized()
    sun.rotation_euler = direction.to_track_quat("Z", "Y").to_euler()

    # A window seen only in reflections, so iron and glaze have something to catch.
    window_data = bpy.data.lights.new("window", "AREA")
    window_data.shape = "RECTANGLE"
    window_data.size = 9
    window_data.size_y = 5
    window_data.energy = window_energy
    window_data.color = (1.0, 0.97, 0.93)
    window = bpy.data.objects.new("window", window_data)
    bpy.context.collection.objects.link(window)
    window.location = (-4.2, 5.4, 6.8)
    window.rotation_euler = (-Vector((-4.2, 5.4, 6.8))).to_track_quat("-Z", "Y").to_euler()
    window.visible_diffuse = False


def place_camera(scene, half_extent, resolution, height=8.0):
    data = bpy.data.cameras.new("camera")
    data.sensor_fit = "HORIZONTAL"
    data.sensor_width = 36
    data.lens = 18 / (half_extent / height)
    camera = bpy.data.objects.new("camera", data)
    bpy.context.collection.objects.link(camera)
    camera.location = (0, 0, height)
    scene.camera = camera
    scene.render.resolution_x = resolution
    scene.render.resolution_y = resolution
    scene.render.resolution_percentage = 100
    return camera


def shadow_catcher(z, size=8):
    data = bpy.data.meshes.new("catcher")
    data.from_pydata([(-size, -size, z), (size, -size, z), (size, size, z), (-size, size, z)], [], [(0, 1, 2, 3)])
    data.update()
    obj = bpy.data.objects.new("catcher", data)
    bpy.context.collection.objects.link(obj)
    obj.is_shadow_catcher = True
    return obj


def render(scene, path, samples):
    scene.cycles.samples = samples
    scene.render.filepath = str(path)
    bpy.ops.render.render(write_still=True)
    print("rendered", path)


# ---------------------------------------------------------------------------
# The griddle
# ---------------------------------------------------------------------------


def griddle_material():
    material, shader = new_material("iron")
    nodes = material.node_tree.nodes
    links = material.node_tree.links
    coords = nodes.new("ShaderNodeTexCoord")
    mapping = nodes.new("ShaderNodeMapping")
    mapping.inputs["Location"].default_value = (0.5, 0.5, 0)
    mapping.inputs["Scale"].default_value = (0.5 / 1.2, 0.5 / 1.2, 1)
    links.new(coords.outputs["Object"], mapping.inputs["Vector"])

    def image(filename, non_color=True):
        node = nodes.new("ShaderNodeTexImage")
        node.image = bpy.data.images.load(str(WORK / filename), check_existing=True)
        if non_color:
            node.image.colorspace_settings.name = "Non-Color"
        node.extension = "EXTEND"
        links.new(mapping.outputs["Vector"], node.inputs["Vector"])
        return node

    links.new(image("griddle_color.png", False).outputs["Color"], shader.inputs["Base Color"])
    links.new(image("griddle_rough.png").outputs["Color"], shader.inputs["Roughness"])
    bump = nodes.new("ShaderNodeBump")
    bump.inputs["Strength"].default_value = 0.2
    bump.inputs["Distance"].default_value = 0.002
    links.new(image("griddle_bump.png").outputs["Color"], bump.inputs["Height"])
    links.new(bump.outputs["Normal"], shader.inputs["Normal"])
    shader.inputs["Metallic"].default_value = 0.62
    # Ground on a lathe, so its highlight stands across the rings as a bow tie.
    shader.inputs["Anisotropic"].default_value = 0.72
    tangent = nodes.new("ShaderNodeTangent")
    tangent.direction_type = "RADIAL"
    tangent.axis = "Z"
    links.new(tangent.outputs["Tangent"], shader.inputs["Tangent"])
    return material


def steel_material(name, tone="#c9c7c1", roughness=0.28, anisotropy=0.55):
    material, shader = new_material(name)
    shader.inputs["Base Color"].default_value = linear(tone)
    shader.inputs["Metallic"].default_value = 1.0
    shader.inputs["Roughness"].default_value = roughness
    shader.inputs["Anisotropic"].default_value = anisotropy
    tangent = material.node_tree.nodes.new("ShaderNodeTangent")
    tangent.direction_type = "RADIAL"
    tangent.axis = "Z"
    material.node_tree.links.new(tangent.outputs["Tangent"], shader.inputs["Tangent"])
    return material


def plain_material(name, tone, roughness=0.5, metallic=0.0, coat=0.0):
    material, shader = new_material(name)
    shader.inputs["Base Color"].default_value = linear(tone)
    shader.inputs["Roughness"].default_value = roughness
    shader.inputs["Metallic"].default_value = metallic
    shader.inputs["Coat Weight"].default_value = coat
    return material


def lathe_object(name, profile, material, segments=256):
    mesh = revolve(profile, lambda *_: np.zeros(2, np.float32), segments=segments)
    return to_blender(name, mesh, material)


def loop_handle(side):
    points = 28
    path = []
    for i in range(points):
        t = i / (points - 1) * math.pi
        x = 1.13 + 0.18 * math.sin(t)
        y = -0.3 * math.cos(t)
        path.append((x * side, y, -0.12))

    def section(_i):
        return [(math.cos(a) * 0.026, math.sin(a) * 0.026) for a in np.linspace(0, 2 * np.pi, 10, endpoint=False)]

    return sweep(path, section, lambda *_: np.zeros(2, np.float32))


def build_griddle_sprite():
    """The griddle, seen from straight above with the same camera the page uses, so radius 1 lands exactly."""
    scene = clear_scene()
    place_light(scene, window_energy=560)
    place_camera(scene, 1.4, 2240)

    iron = griddle_material()
    plate = smooth_profile(
        [(0.0005, 0.0), (0.962, 0.0), (0.985, 0.018), (1.018, 0.02), (1.038, 0.0), (1.044, -0.03)],
        reach=0.012,
    )
    lathe_object("plate", plate, iron)

    band = steel_material("band", "#b9b7b1", roughness=0.3, anisotropy=0.7)
    ring = smooth_profile(
        [(1.044, -0.036), (1.052, -0.012), (1.086, -0.012), (1.095, -0.04), (1.112, -0.28), (1.18, -0.3), (1.196, -0.34)],
        reach=0.01,
    )
    lathe_object("band", ring, band)

    cast = plain_material("cast", "#1d1b1a", roughness=0.46, metallic=0.5)
    for side in (-1, 1):
        to_blender(f"handle{side}", loop_handle(side), cast)

    # The burner tap at the front: a bakelite knob on a small steel tab.
    tab_angle = math.radians(-58)
    tab = steel_material("tab", "#a8a6a0", roughness=0.36, anisotropy=0.0)
    tab_mesh = revolve(smooth_profile([(0.0005, -0.27), (0.1, -0.27), (0.12, -0.33)], reach=0.012), lambda *_: np.zeros(2, np.float32), segments=48)
    tab_obj = to_blender("tab", tab_mesh, tab)
    tab_obj.location = (math.cos(tab_angle) * 1.26, math.sin(tab_angle) * 1.26, 0)
    knob = plain_material("knob", "#8c1d18", roughness=0.26, coat=0.7)
    knob_profile = smooth_profile([(0.0005, -0.16), (0.05, -0.16), (0.07, -0.2), (0.075, -0.27)], reach=0.012)
    knob_obj = to_blender("knob", revolve(knob_profile, lambda *_: np.zeros(2, np.float32), segments=48), knob)
    knob_obj.location = tab_obj.location
    pointer = plain_material("pointer", "#f3efe4", roughness=0.4)
    pointer_mesh = revolve([(0.0005, -0.155), (0.009, -0.155), (0.009, -0.17)], lambda *_: np.zeros(2, np.float32), segments=12)
    pointer_obj = to_blender("pointer", pointer_mesh, pointer)
    pointer_obj.scale = (1, 4, 1)
    pointer_obj.location = (tab_obj.location.x + 0.012, tab_obj.location.y + 0.034, 0)
    pointer_obj.rotation_euler = (0, 0, math.radians(-14))

    shadow_catcher(-0.34)
    render(scene, WORK / "griddle.png", 128)


# ---------------------------------------------------------------------------
# Bowls
# ---------------------------------------------------------------------------

BOWL_RADIUS = 0.47
BOWL_DEPTH = 0.13


def enamel_material(name):
    material, shader = new_material(f"enamel_{name}")
    nodes = material.node_tree.nodes
    links = material.node_tree.links
    coords = nodes.new("ShaderNodeTexCoord")
    mapping = nodes.new("ShaderNodeMapping")
    mapping.inputs["Location"].default_value = (0.5, 0.5, 0)
    scale = 0.5 / (BOWL_RADIUS + 0.03)
    mapping.inputs["Scale"].default_value = (scale, scale, 1)
    links.new(coords.outputs["Object"], mapping.inputs["Vector"])
    image = nodes.new("ShaderNodeTexImage")
    image.image = bpy.data.images.load(str(WORK / f"enamel_{name}.png"), check_existing=True)
    image.extension = "EXTEND"
    links.new(mapping.outputs["Vector"], image.inputs["Vector"])
    links.new(image.outputs["Color"], shader.inputs["Base Color"])
    shader.inputs["Roughness"].default_value = 0.17
    shader.inputs["Coat Weight"].default_value = 0.5
    shader.inputs["Coat Roughness"].default_value = 0.08
    return material


def bowl_profile():
    outer = []
    for i in range(14):
        t = i / 13
        radius = 0.001 + (BOWL_RADIUS - 0.001) * math.sin(t * math.pi / 2) ** 0.8
        outer.append((radius, -BOWL_DEPTH * math.cos(t * math.pi / 2) ** 1.2))
    return [*outer, (BOWL_RADIUS + 0.018, 0.004), (BOWL_RADIUS + 0.03, -0.004)]


def bowl_floor(x, y):
    """The inside of the bowl at a point, so a heap starts from where the enamel really is."""
    r = min(math.hypot(x, y) / BOWL_RADIUS, 0.999)
    t = math.asin(r ** (1 / 0.8)) / (math.pi / 2)
    return -BOWL_DEPTH * math.cos(t * math.pi / 2) ** 1.2


class Heap:
    """A coarse height map of what is already in the bowl, so pieces come to rest on each other."""

    def __init__(self, cells=64, extent=0.5):
        self.cells = cells
        self.extent = extent
        self.heights = np.zeros((cells, cells), np.float32)
        for j in range(cells):
            for i in range(cells):
                self.heights[j, i] = bowl_floor(self.world(i), self.world(j))

    def world(self, cell):
        return (cell + 0.5) / self.cells * 2 * self.extent - self.extent

    def index(self, value):
        return int(np.clip((value + self.extent) / (2 * self.extent) * self.cells, 0, self.cells - 1))

    def drop(self, x, y, radius, thickness):
        reach = max(1, int(radius / (2 * self.extent / self.cells)))
        ci, cj = self.index(x), self.index(y)
        i0, i1 = max(ci - reach, 0), min(ci + reach + 1, self.cells)
        j0, j1 = max(cj - reach, 0), min(cj + reach + 1, self.cells)
        top = float(self.heights[j0:j1, i0:i1].max())
        self.heights[j0:j1, i0:i1] = np.maximum(self.heights[j0:j1, i0:i1], top + thickness * 0.72)
        return top


def fill_bowl(kind, source_object, count, radius, thickness, keep_flat=False, spread=0.8):
    heap = Heap()
    for index in range(count):
        angle = rng.uniform(0, 2 * math.pi)
        distance = BOWL_RADIUS * spread * math.sqrt(rng.uniform(0, 1))
        x, y = distance * math.cos(angle), distance * math.sin(angle)
        base = heap.drop(x, y, radius, thickness)
        clone = source_object.copy()
        bpy.context.collection.objects.link(clone)
        clone.location = (x, y, base + thickness * 0.5)
        tilt = 0.34 if keep_flat else math.pi
        clone.rotation_euler = (rng.uniform(-tilt, tilt), rng.uniform(-tilt, tilt), rng.uniform(0, 2 * math.pi))
        s = rng.uniform(0.92, 1.1)
        clone.scale = (s, s, s)
    source_object.hide_render = True
    source_object.hide_viewport = True


# Which enamel, then: how many pieces, how wide and thick each sits, whether it lies flat, how far out it spreads.
BOWLS = {
    "strawberry": ("green", (58, 0.07, 0.02, True, 0.88), dict(roughness=0.32, subsurface=0.45, coat=0.55, radius=(0.04, 0.012, 0.008))),
    "banana": ("blue", (44, 0.082, 0.021, True, 0.88), dict(roughness=0.36, subsurface=0.4, coat=0.2, radius=(0.03, 0.022, 0.01))),
    "blueberry": ("red", (190, 0.033, 0.046, False, 0.9), dict(roughness=0.44, subsurface=0.08, coat=0.1, radius=(0.01, 0.01, 0.03))),
    "mango": ("navy", (112, 0.046, 0.056, False, 0.88), dict(roughness=0.26, subsurface=0.5, coat=0.6, radius=(0.05, 0.028, 0.008))),
    "cream": ("teal", (22, 0.08, 0.05, True, 0.8), dict(roughness=0.44, subsurface=0.35, coat=0.0, radius=(0.02, 0.016, 0.012))),
    "threads": ("mustard", (26, 0.1, 0.028, True, 0.84), dict(roughness=0.3, subsurface=0.3, coat=0.3, radius=(0.02, 0.012, 0.004))),
}


def build_bowl_sprites(meshes):
    for name, (rim, recipe, surface) in BOWLS.items():
        scene = clear_scene()
        place_light(scene)
        place_camera(scene, 0.66, 720, height=8.0)
        lathe_object("bowl", bowl_profile(), enamel_material(rim), segments=128)
        count, radius, thickness, keep_flat, spread = recipe
        fruit = textured(name, **surface)
        source = to_blender(name, meshes[name], fruit)
        fill_bowl(name, source, count, radius, thickness, keep_flat, spread)
        shadow_catcher(-BOWL_DEPTH - 0.002)
        render(scene, WORK / f"bowl_{name}.png", 96)


# ---------------------------------------------------------------------------
# Sauce bottles, lying on the counter
# ---------------------------------------------------------------------------

BOTTLES = {
    "chocolate": ("#3a1b0c", "#2c1409"),
    "milk": ("#f1e6cd", "#fff7e6"),
    "berry": ("#b3131f", "#d61f28"),
}


def build_bottle_sprites(meshes):
    for name, (sauce, cap) in BOTTLES.items():
        scene = clear_scene()
        place_light(scene)
        place_camera(scene, 0.66, 720, height=8.0)
        body_material = plain_material(f"body_{name}", sauce, roughness=0.2, coat=1.0)
        cap_material = plain_material(f"cap_{name}", cap, roughness=0.3, coat=0.3)
        body = to_blender("body", meshes["bottleBody"], body_material)
        cap_obj = to_blender("cap", meshes["bottleCap"], cap_material)
        # Lying on its side, nozzle to the upper left, the way one rolls to a stop.
        for part in (body, cap_obj):
            part.rotation_mode = "XYZ"
            part.rotation_euler = (math.radians(90), 0, math.radians(40))
            part.location = (-0.34, 0.4, 0)
        shadow_catcher(-0.145)
        render(scene, WORK / f"bottle_{name}.png", 96)


# ---------------------------------------------------------------------------

if "griddle" in JOBS:
    build_griddle_sprite()

needs_meshes = JOBS & {"meshes", "bowls", "bottles"}
if needs_meshes:
    all_meshes = build_meshes()
    if "meshes" in JOBS:
        export_meshes(all_meshes)
    if "bowls" in JOBS:
        build_bowl_sprites(all_meshes)
    if "bottles" in JOBS:
        build_bottle_sprites(all_meshes)
