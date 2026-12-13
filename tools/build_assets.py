"""Blender builder: models, GLB export, sky panorama and dream-loop target renders.

Run after tools/terrain.py and tools/bake-dials.mjs:

    blender -b -P tools/build_assets.py -- [--no-render] [--quick] [--dragon-only | --cobra-only]

Writes assets/models/{plane,balloons,props,dragon,cobra}.glb, assets/sky.hdr,
assets/world.json, and (unless --no-render) .dream-loop/target_{chase,cockpit}.png,
.dream-loop/target_dragon_{chase,side}.png and .dream-loop/target_cobra_{chase,side}.png.
--dragon-only writes just dragon.glb and the dragon targets; --cobra-only likewise.

Blender axes: x east, y north, z up; aeroplane and animals face -Y.
Three.js axes after glTF export: (x, z, -y).
"""

import json
import math
import os
import sys

import bmesh
import bpy
import numpy as np
from mathutils import Matrix, Vector

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
ARGS = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []
RENDER = "--no-render" not in ARGS
QUICK = "--quick" in ARGS
DRAGON_ONLY = "--dragon-only" in ARGS     # only dragon.glb and the dragon targets
COBRA_ONLY = "--cobra-only" in ARGS       # only cobra.glb and the cobra targets
ONLY = DRAGON_ONLY or COBRA_ONLY

sys.path.insert(0, os.path.join(ROOT, "tools"))
import terrain as T  # noqa: E402

ASSETS = os.path.join(ROOT, "assets")
DREAM = os.path.join(ROOT, ".dream-loop")
RES = (1280, 720)

SUN_AZ, SUN_EL = 215.0, 42.0          # degrees, azimuth clockwise from north
SUN_STRENGTH = 4.0
FOG_SIGMA = 1.0 / 5200.0              # fog = 1 - exp(-sigma * distance)
HORIZON = (0.62, 0.70, 0.80)          # linear sky radiance at the horizon
ZENITH = (0.10, 0.24, 0.62)
SKY_SCALE = 0.62
EYE = (0.0, 0.05, 1.04)               # pilot eye, Blender model space
COCKPIT_PITCH = -11.0                  # view tilted down so the panel shows
FOV_CHASE, FOV_COCKPIT = 60.0, 75.0   # vertical, degrees
BALLOON_SCALE = 1.6


# ---------------------------------------------------------------- helpers

def lin(hexstr):
    c = [int(hexstr[i:i + 2], 16) / 255.0 for i in (1, 3, 5)]
    return tuple(x / 12.92 if x <= 0.04045 else ((x + 0.055) / 1.055) ** 2.4 for x in c)


def material(name, color, rough=0.5, metal=0.0, coat=0.0, alpha=1.0, image=None,
             emit=0.0, double=False, vcol=None):
    m = bpy.data.materials.new(name)
    m.use_nodes = True
    nt = m.node_tree
    b = nt.nodes["Principled BSDF"]
    b.inputs["Base Color"].default_value = (*lin(color), 1.0)
    b.inputs["Roughness"].default_value = rough
    b.inputs["Metallic"].default_value = metal
    if coat:
        b.inputs["Coat Weight"].default_value = coat
        b.inputs["Coat Roughness"].default_value = 0.05
    if image:
        tex = nt.nodes.new("ShaderNodeTexImage")
        tex.image = bpy.data.images.load(image, check_existing=True)
        nt.links.new(tex.outputs["Color"], b.inputs["Base Color"])
        if emit:
            nt.links.new(tex.outputs["Color"], b.inputs["Emission Color"])
            b.inputs["Emission Strength"].default_value = emit
        if alpha < 1.0 or name.startswith("Reticle"):
            nt.links.new(tex.outputs["Alpha"], b.inputs["Alpha"])
    elif emit:
        b.inputs["Emission Color"].default_value = (*lin(color), 1.0)
        b.inputs["Emission Strength"].default_value = emit
    if vcol:
        attr = nt.nodes.new("ShaderNodeVertexColor")
        attr.layer_name = vcol
        mix = nt.nodes.new("ShaderNodeMix")
        mix.data_type = "RGBA"
        mix.blend_type = "MULTIPLY"
        mix.inputs["Factor"].default_value = 1.0
        mix.inputs["A"].default_value = (*lin(color), 1.0)
        nt.links.new(attr.outputs["Color"], mix.inputs["B"])
        nt.links.new(mix.outputs["Result"], b.inputs["Base Color"])
    if alpha < 1.0 and not image:
        b.inputs["Alpha"].default_value = alpha
    if alpha < 1.0 or name.startswith("Reticle"):
        m.surface_render_method = "BLENDED"
    m.use_backface_culling = not double
    return m


def link(obj, coll=None):
    (coll or bpy.context.scene.collection).objects.link(obj)
    return obj


def mesh_obj(name, verts, faces, mats, smooth=True, sharp_deg=None, mat_idx=None, uvs=None):
    me = bpy.data.meshes.new(name)
    me.from_pydata([tuple(v) for v in verts], [], [tuple(f) for f in faces])
    me.validate()
    for m in mats:
        me.materials.append(m)
    if mat_idx is not None:
        me.polygons.foreach_set("material_index", np.asarray(mat_idx, np.int32))
    if uvs is not None:
        layer = me.uv_layers.new(name="UVMap")
        loop_vi = np.zeros(len(me.loops), np.int32)
        me.loops.foreach_get("vertex_index", loop_vi)
        layer.data.foreach_set("uv", np.asarray(uvs, np.float32)[loop_vi].ravel())
    if smooth:
        me.shade_smooth()
        if sharp_deg:
            me.set_sharp_from_angle(angle=math.radians(sharp_deg))
    me.update()
    return link(bpy.data.objects.new(name, me))


def catmull(points, n):
    """Sample a Catmull-Rom spline through rows of `points` at n parameter values."""
    p = np.asarray(points, float)
    p = np.vstack([2 * p[0] - p[1], p, 2 * p[-1] - p[-2]])
    out = []
    segs = len(p) - 3
    for t in np.linspace(0, segs - 1e-9, n):
        i = int(t)
        u = t - i
        p0, p1, p2, p3 = p[i:i + 4]
        out.append(0.5 * ((2 * p1) + (-p0 + p2) * u + (2 * p0 - 5 * p1 + 4 * p2 - p3) * u * u
                          + (-p0 + 3 * p1 - 3 * p2 + p3) * u ** 3))
    return np.array(out)


def tube(name, pts, radius, mat, sides=8, closed=False):
    """Tube through `pts`; `radius` is a number or one radius per point (for tapers)."""
    pts = [Vector(p) for p in pts]
    verts, faces = [], []
    n = len(pts)
    radii = [float(r) for r in radius] if hasattr(radius, "__len__") else [float(radius)] * n
    for i, p in enumerate(pts):
        a = pts[(i + 1) % n] if closed else pts[min(i + 1, n - 1)]
        b = pts[(i - 1) % n] if closed else pts[max(i - 1, 0)]
        t = (a - b).normalized()
        nrm = t.orthogonal().normalized()
        bin_ = t.cross(nrm)
        for k in range(sides):
            ang = 2 * math.pi * k / sides
            verts.append(p + radii[i] * (math.cos(ang) * nrm + math.sin(ang) * bin_))
    for i in range(n if closed else n - 1):
        j = (i + 1) % n
        for k in range(sides):
            k2 = (k + 1) % sides
            faces.append((i * sides + k, i * sides + k2, j * sides + k2, j * sides + k))
    return mesh_obj(name, verts, faces, [mat])


def uv_sphere(name, center, scale, mat, seg=24, rings=14):
    verts, faces = [], []
    for r in range(rings + 1):
        th = math.pi * r / rings
        for s in range(seg):
            ph = 2 * math.pi * s / seg
            verts.append((center[0] + scale[0] * math.sin(th) * math.cos(ph),
                          center[1] + scale[1] * math.sin(th) * math.sin(ph),
                          center[2] + scale[2] * math.cos(th)))
    for r in range(rings):
        for s in range(seg):
            s2 = (s + 1) % seg
            faces.append((r * seg + s, (r + 1) * seg + s, (r + 1) * seg + s2, r * seg + s2))
    return mesh_obj(name, verts, faces, [mat])


def disc(name, center, radius, normal, mat, seg=40, up=(0, 0, 1), uv=False):
    n = Vector(normal).normalized()
    u_axis = Vector(up).cross(n).normalized()
    v_axis = n.cross(u_axis)
    c = Vector(center)
    verts = [c] + [c + radius * (math.cos(2 * math.pi * k / seg) * u_axis
                                 + math.sin(2 * math.pi * k / seg) * v_axis) for k in range(seg)]
    faces = [(0, k + 1, (k + 1) % seg + 1) for k in range(seg)]
    uvs = None
    if uv:
        uvs = [(0.5, 0.5)] + [(0.5 + 0.5 * math.cos(2 * math.pi * k / seg),
                               0.5 + 0.5 * math.sin(2 * math.pi * k / seg)) for k in range(seg)]
    return mesh_obj(name, verts, faces, [mat], smooth=False, uvs=uvs)


def box(name, center, size, mat):
    cx, cy, cz = center
    sx, sy, sz = (s / 2 for s in size)
    v = [(cx + x * sx, cy + y * sy, cz + z * sz) for x in (-1, 1) for y in (-1, 1) for z in (-1, 1)]
    f = [(0, 1, 3, 2), (4, 6, 7, 5), (0, 4, 5, 1), (2, 3, 7, 6), (0, 2, 6, 4), (1, 5, 7, 3)]
    return mesh_obj(name, v, f, [mat], smooth=False)


def join(name, objs):
    bpy.ops.object.select_all(action="DESELECT")
    for o in objs:
        o.select_set(True)
    bpy.context.view_layer.objects.active = objs[0]
    bpy.ops.object.join()
    objs[0].name = name
    return objs[0]


def parent_all(name, objs):
    e = link(bpy.data.objects.new(name, None))
    for o in objs:
        o.parent = e
    return e


# ---------------------------------------------------------------- aeroplane

FUSE = [  # y, half-width, half-height, centre z
    (-4.05, 0.40, 0.44, 0.02), (-3.70, 0.52, 0.58, 0.02), (-3.00, 0.58, 0.66, 0.03),
    (-2.00, 0.60, 0.70, 0.04), (-1.00, 0.60, 0.70, 0.05), (0.00, 0.57, 0.67, 0.07),
    (1.00, 0.50, 0.60, 0.10), (2.00, 0.40, 0.50, 0.14), (3.00, 0.28, 0.38, 0.20),
    (3.80, 0.16, 0.26, 0.26), (4.35, 0.04, 0.09, 0.30),
]
CK0, CK1 = -0.95, 0.55   # cockpit opening along y
FUSE_SEG = 32


def fuse_rings(n=56):
    return catmull(FUSE, n)


def fuselage(paint, interior):
    rings = fuse_rings()
    verts, faces, inner_v, inner_f = [], [], [], []
    for y, hw, hh, zc in rings:
        for m in range(FUSE_SEG):
            th = 2 * math.pi * m / FUSE_SEG
            verts.append((hw * math.sin(th), y, zc + hh * math.cos(th)))
    for i in range(len(rings) - 1):
        for m in range(FUSE_SEG):
            m2 = (m + 1) % FUSE_SEG
            th = 2 * math.pi * (m + 0.5) / FUSE_SEG
            yc = 0.5 * (rings[i][0] + rings[i + 1][0])
            top = math.cos(th) > math.cos(math.radians(56))
            if CK0 < yc < CK1 and top:
                continue
            faces.append((i * FUSE_SEG + m, i * FUSE_SEG + m2, (i + 1) * FUSE_SEG + m2, (i + 1) * FUSE_SEG + m))
    faces.append(tuple(range(FUSE_SEG - 1, -1, -1)))                    # nose cap
    last = (len(rings) - 1) * FUSE_SEG
    faces.append(tuple(last + m for m in range(FUSE_SEG)))              # tail cap
    body = mesh_obj("Fuselage", verts, faces, [paint])

    # Cockpit tub: inward-facing shell just inside the opening.
    sel = [r for r in rings if CK0 - 0.15 < r[0] < CK1 + 0.15]
    for y, hw, hh, zc in sel:
        for m in range(FUSE_SEG):
            th = 2 * math.pi * m / FUSE_SEG
            inner_v.append((0.96 * hw * math.sin(th), y, zc + 0.96 * hh * math.cos(th)))
    for i in range(len(sel) - 1):
        for m in range(FUSE_SEG):
            m2 = (m + 1) % FUSE_SEG
            if math.cos(2 * math.pi * (m + 0.5) / FUSE_SEG) > math.cos(math.radians(56)):
                continue                       # open top, like the fuselage cut-out
            inner_f.append((i * FUSE_SEG + m, (i + 1) * FUSE_SEG + m, (i + 1) * FUSE_SEG + m2, i * FUSE_SEG + m2))
    tub = mesh_obj("CockpitTub", inner_v, inner_f, [interior])
    return body, tub


def fuse_at(y):
    rings = fuse_rings(400)
    i = int(np.argmin(np.abs(rings[:, 0] - y)))
    return rings[i]


def naca(t, camber=0.02, n=22):
    xs = (1 - np.cos(np.linspace(0, math.pi, n))) / 2
    yt = 5 * t * (0.2969 * np.sqrt(xs) - 0.1260 * xs - 0.3516 * xs ** 2 + 0.2843 * xs ** 3 - 0.1036 * xs ** 4)
    yc = camber * 4 * xs * (1 - xs)
    upper = list(zip(xs[::-1], (yc + yt)[::-1]))           # TE -> LE
    lower = list(zip(xs[1:-1], (yc - yt)[1:-1]))           # LE -> TE (exclusive)
    return upper + lower


def surface_z(xc, t, camber=0.02):
    yt = 5 * t * (0.2969 * math.sqrt(xc) - 0.1260 * xc - 0.3516 * xc ** 2 + 0.2843 * xc ** 3 - 0.1036 * xc ** 4)
    return camber * 4 * xc * (1 - xc) + yt


class Surface:
    """Elliptical lifting surface: quarter-chord line straight along span."""

    def __init__(self, semi, root_chord, quarter_y, z0, dihedral, t_root, t_tip, camber=0.02):
        self.semi, self.c0, self.qy, self.z0 = semi, root_chord, quarter_y, z0
        self.dih = math.tan(math.radians(dihedral))
        self.t_root, self.t_tip, self.camber = t_root, t_tip, camber

    def chord(self, s):
        return self.c0 * max(math.sqrt(max(1 - s * s, 0.0)), 0.16)

    def thick(self, s):
        return self.t_root + (self.t_tip - self.t_root) * abs(s)

    def point(self, s, xc, zf):
        c = self.chord(s)
        return (s * self.semi, self.qy - 0.25 * c + xc * c, self.z0 + abs(s) * self.semi * self.dih + zf * c)

    def bottom(self, s, xc):
        t = self.thick(s)
        yt = 5 * t * (0.2969 * math.sqrt(xc) - 0.1260 * xc - 0.3516 * xc ** 2 + 0.2843 * xc ** 3 - 0.1036 * xc ** 4)
        return self.point(s, xc, self.camber * 4 * xc * (1 - xc) - yt)

    def top(self, s, xc, lift=0.004):
        x, y, z = self.point(s, xc, surface_z(xc, self.thick(s), self.camber))
        return (x, y, z + lift)

    def mesh(self, name, mats, tip_mat_from=None, mirror=True, stations=26):
        t = np.linspace(-1, 1, stations * 2 + 1) if mirror else np.linspace(0, 1, stations + 1)
        ss = np.sin(t * math.pi / 2) * 0.985
        verts, faces, midx = [], [], []
        loop_n = None
        for s in ss:
            loop = naca(self.thick(s), self.camber)
            loop_n = len(loop)
            verts += [self.point(s, xc, zf) for xc, zf in loop]
        for i in range(len(ss) - 1):
            tip = tip_mat_from is not None and abs(0.5 * (ss[i] + ss[i + 1])) > tip_mat_from
            for k in range(loop_n):
                k2 = (k + 1) % loop_n
                a, b = i * loop_n, (i + 1) * loop_n
                faces.append((a + k, a + k2, b + k2, b + k))
                midx.append(1 if tip else 0)
        faces.append(tuple(range(loop_n - 1, -1, -1)))
        last = (len(ss) - 1) * loop_n
        faces.append(tuple(last + k for k in range(loop_n)))
        midx += [1 if tip_mat_from is not None else 0] * 2
        return mesh_obj(name, verts, faces, mats, sharp_deg=40, mat_idx=midx)


WING = Surface(semi=5.1, root_chord=2.3, quarter_y=-1.05, z0=-0.38, dihedral=6, t_root=0.14, t_tip=0.08)
TAIL = Surface(semi=1.75, root_chord=1.15, quarter_y=3.55, z0=0.26, dihedral=0, t_root=0.10, t_tip=0.07, camber=0.0)


def roundel_on_wing(surf, s, xc, radius, layers, name):
    objs = []
    c = surf.chord(s)
    cx, cy, _ = surf.point(s, xc, 0)
    for li, (r_frac, mat) in enumerate(layers):
        r = radius * r_frac
        seg = 36
        pts = [(cx, cy)] + [(cx + r * math.cos(2 * math.pi * k / seg), cy + r * math.sin(2 * math.pi * k / seg)) for k in range(seg)]
        verts = []
        for px, py in pts:
            ss = px / surf.semi
            cc = surf.chord(ss)
            xcc = (py - (surf.qy - 0.25 * cc)) / cc
            verts.append(surf.top(ss, min(max(xcc, 0.0), 1.0), 0.004 + 0.002 * li))
        faces = [(0, (k + 1) % seg + 1, k + 1) for k in range(seg)]
        faces = [(f[0], f[2], f[1]) for f in faces]
        objs.append(mesh_obj(f"{name}{li}", verts, faces, [mat], smooth=False))
    return objs


def roundel_on_fuselage(y0, z0, radius, layers, name, side):
    objs = []
    for li, (r_frac, mat) in enumerate(layers):
        r = radius * r_frac
        seg = 36
        pts = [(y0, z0)] + [(y0 + r * math.cos(2 * math.pi * k / seg), z0 + r * math.sin(2 * math.pi * k / seg)) for k in range(seg)]
        verts = []
        for py, pz in pts:
            _, hw, hh, zc = fuse_at(py)
            q = max(1 - ((pz - zc) / hh) ** 2, 0.0)
            verts.append((side * (hw * math.sqrt(q) + 0.004 + 0.002 * li), py, pz))
        faces = [(0, k + 1, (k + 1) % seg + 1) for k in range(seg)]
        if side < 0:
            faces = [(f[0], f[2], f[1]) for f in faces]
        objs.append(mesh_obj(f"{name}{li}", verts, faces, [mat], smooth=False))
    return objs


def canopy(glass, frame_mat):
    cy, cz, rx, ry, rz = -0.2, 0.45, 0.46, 1.0, 0.68
    seg, rings = 32, 16
    verts, faces = [], []
    for r in range(rings + 1):
        th = (math.pi / 2) * r / rings          # 0 = top, pi/2 = base
        for s in range(seg + 1):
            ph = math.pi * s / seg              # half ellipse around y from -y to +y
            verts.append((rx * math.sin(th) * math.sin(ph), cy - ry * math.sin(th) * math.cos(ph) * 1.0,
                          cz + rz * math.cos(th)))
    for r in range(rings):
        for s in range(seg):
            a, b = r * (seg + 1) + s, (r + 1) * (seg + 1) + s
            faces.append((a, a + 1, b + 1, b))
    right = mesh_obj("CanopyR", verts, faces, [glass])
    left_v = [(-x, y, z) for x, y, z in verts]
    left = mesh_obj("CanopyL", left_v, [tuple(reversed(f)) for f in faces], [glass])
    canopy_obj = join("Canopy", [right, left])

    frames = []
    for yy in (-0.92, 0.22):
        k = math.sqrt(max(1 - ((yy - cy) / ry) ** 2, 0.0))
        pts = [(rx * k * math.sin(p), yy, cz + rz * k * math.cos(p)) for p in np.linspace(-math.pi / 2, math.pi / 2, 24)]
        frames.append(tube(f"Frame{yy}", pts, 0.022, frame_mat, sides=6))
    return [canopy_obj] + frames


def cockpit_panel(m):
    objs = []
    objs.append(box("Panel", (0, -0.62, 0.50), (1.0, 0.03, 0.44), m["panel"]))
    # Coaming: half ellipse loft over the panel top, padded leather.
    pts_v, pts_f = [], []
    ys = np.linspace(-1.0, -0.58, 5)
    seg = 16
    for y in ys:
        for k in range(seg + 1):
            a = math.pi * k / seg
            pts_v.append((0.5 * math.cos(a), y, 0.70 + 0.07 * math.sin(a)))
    for i in range(len(ys) - 1):
        for k in range(seg):
            a, b = i * (seg + 1) + k, (i + 1) * (seg + 1) + k
            pts_f.append((a, b, b + 1, a + 1))
    cap = [len(ys) - 1]
    pts_f.append(tuple((cap[0]) * (seg + 1) + k for k in range(seg, -1, -1)))
    objs.append(mesh_obj("Coaming", pts_v, pts_f, [m["leather"]]))
    roll = [(0.5 * math.cos(math.pi * k / seg), -0.585, 0.70 + 0.07 * math.sin(math.pi * k / seg)) for k in range(seg + 1)]
    objs.append(tube("CoamingRoll", roll, 0.022, m["leather"], sides=8))

    layout = {"ASI": (-0.2, 0.615), "ATT": (0.0, 0.615), "ALT": (0.2, 0.615),
              "TRN": (-0.2, 0.44), "HDG": (0.0, 0.44), "VSI": (0.2, 0.44)}
    for name, (px, pz) in layout.items():
        # pilot looks along -Y, so pilot's left is +X: mirror X so the image reads correctly
        d = disc(f"Dial_{name}", (-px, -0.603, pz), 0.08, (0, 1, 0), m[f"dial_{name}"], uv=True, up=(0, 0, 1))
        objs.append(d)
        ring = [(-px + 0.087 * math.cos(a), -0.600, pz + 0.087 * math.sin(a)) for a in np.linspace(0, 2 * math.pi, 33)[:-1]]
        objs.append(tube(f"Bezel_{name}", ring, 0.009, m["bezel"], sides=6, closed=True))
    for i, x in enumerate((-0.42, -0.36, 0.36, 0.42)):
        objs.append(box(f"Switch{i}", (x, -0.6, 0.38), (0.025, 0.04, 0.025), m["metal"]))
        objs.append(box(f"Lever{i}", (x, -0.57, 0.40), (0.008, 0.06, 0.008), m["metal"]))
    objs.append(disc("ArmButton", (0.39, -0.603, 0.6), 0.022, (0, 1, 0), m["red"]))
    objs.append(disc("ArmLamp", (-0.39, -0.603, 0.6), 0.016, (0, 1, 0), m["lamp"]))

    # Reflector gunsight on the coaming.
    objs.append(box("SightBase", (0, -0.8, 0.80), (0.09, 0.16, 0.1), m["frame"]))
    glass_v = [(-0.075, -0.76, 0.86), (0.075, -0.76, 0.86), (0.075, -0.66, 1.1), (-0.075, -0.66, 1.1)]
    objs.append(mesh_obj("SightGlass", glass_v, [(0, 1, 2, 3)], [m["sightglass"]], smooth=False))
    r = 0.045
    ret_v = [(r, -0.70, EYE[2] - r), (-r, -0.70, EYE[2] - r), (-r, -0.70, EYE[2] + r), (r, -0.70, EYE[2] + r)]
    objs.append(mesh_obj("Reticle", ret_v, [(0, 1, 2, 3)], [m["reticle"]], smooth=False,
                         uvs=[(0, 0), (1, 0), (1, 1), (0, 1)]))
    return objs


def aeroplane():
    m = {
        "paint": material("Paint", "#c8262c", rough=0.32, coat=0.4),
        "white": material("PaintWhite", "#f1eee6", rough=0.35, coat=0.4),
        "yellow": material("PaintYellow", "#f3c22c", rough=0.3, coat=0.4),
        "navy": material("PaintNavy", "#1f3b7a", rough=0.35, coat=0.3),
        "interior": material("Interior", "#4a5446", rough=0.7),
        "glass": material("CanopyGlass", "#cfe4f2", rough=0.05, alpha=0.18, double=True),
        "frame": material("Frame", "#2b2d2f", rough=0.5, metal=0.3),
        "metal": material("Metal", "#5a5c60", rough=0.35, metal=0.9),
        "exhaust": material("Exhaust", "#3a2a22", rough=0.6, metal=0.6),
        "blur": material("PropBlur", "#2a2a2a", rough=0.6, alpha=0.14, double=True),
        "panel": material("PanelPaint", "#22251f", rough=0.6),
        "leather": material("Leather", "#2a1f17", rough=0.75),
        "bezel": material("Bezel", "#111111", rough=0.3, metal=0.6),
        "red": material("Red", "#d81e1e", rough=0.4),
        "lamp": material("Lamp", "#35ff6a", emit=2.0),
        "sightglass": material("SightGlass", "#a8d8c8", rough=0.02, alpha=0.12, double=True),
        "reticle": material("Reticle", "#000000", image=os.path.join(ASSETS, "dials", "reticle.png"),
                            emit=3.0, double=True),
    }
    for name in ("ASI", "ATT", "ALT", "HDG", "VSI", "TRN"):
        m[f"dial_{name}"] = material(f"Dial_{name}", "#ffffff", rough=0.25,
                                     image=os.path.join(ASSETS, "dials", f"{name}.png"), emit=0.35)

    parts = []
    body, tub = fuselage(m["paint"], m["interior"])
    parts += [body, tub]
    parts.append(WING.mesh("Wing", [m["paint"], m["white"]], tip_mat_from=0.86))
    parts.append(TAIL.mesh("Tailplane", [m["paint"], m["white"]], tip_mat_from=0.8))
    fin = Surface(semi=1.55, root_chord=1.25, quarter_y=3.6, z0=0.0, dihedral=0, t_root=0.10, t_tip=0.07, camber=0.0)
    fin_obj = fin.mesh("Fin", [m["white"]], mirror=False)
    fin_obj.data.transform(Matrix.Rotation(math.radians(-90), 4, "Y"))
    fin_obj.data.transform(Matrix.Translation((0, 0, 0.28)))
    parts.append(fin_obj)

    # White fuselage band near the tail.
    band_v, band_f = [], []
    rings = [r for r in fuse_rings(400) if 2.25 < r[0] < 2.6]
    for y, hw, hh, zc in rings:
        for k in range(FUSE_SEG):
            th = 2 * math.pi * k / FUSE_SEG
            band_v.append((1.012 * hw * math.sin(th), y, zc + 1.012 * hh * math.cos(th)))
    for i in range(len(rings) - 1):
        for k in range(FUSE_SEG):
            k2 = (k + 1) % FUSE_SEG
            band_f.append((i * FUSE_SEG + k, i * FUSE_SEG + k2, (i + 1) * FUSE_SEG + k2, (i + 1) * FUSE_SEG + k))
    parts.append(mesh_obj("Band", band_v, band_f, [m["white"]]))

    # Spinner and propeller disc.
    sp_v, sp_f = [], []
    n_r, seg = 12, 24
    for i in range(n_r + 1):
        t = i / n_r
        r = 0.40 * math.sqrt(max(1 - t ** 1.6, 0.0))
        for k in range(seg):
            a = 2 * math.pi * k / seg
            sp_v.append((r * math.cos(a), -4.02 - 0.72 * t, 0.02 + r * math.sin(a)))
    for i in range(n_r):
        for k in range(seg):
            k2 = (k + 1) % seg
            sp_f.append((i * seg + k, i * seg + k2, (i + 1) * seg + k2, (i + 1) * seg + k))
    parts.append(mesh_obj("Spinner", sp_v, sp_f, [m["yellow"]]))
    parts.append(disc("PropBlur", (0, -4.25, 0.02), 1.45, (0, -1, 0), m["blur"], seg=48))

    # Exhaust stubs, wing guns, pitot.
    for side in (-1, 1):
        for i in range(6):
            y = -3.55 + i * 0.2
            _, hw, hh, zc = fuse_at(y)
            parts.append(box(f"Exhaust{side}{i}", (side * (hw * 0.93), y, zc + 0.22), (0.12, 0.09, 0.07), m["exhaust"]))
        for s_gun in (0.36, 0.44):
            x, y, z = WING.point(side * s_gun, 0.0, 0.0)
            parts.append(tube(f"Gun{side}{s_gun}", [(x, y + 0.2, z), (x, y - 0.3, z)], 0.035, m["metal"], sides=8))
    x, y, z = WING.point(0.7, 0.0, 0.0)
    parts.append(tube("Pitot", [(x, y + 0.2, z - 0.05), (x, y - 0.45, z - 0.05)], 0.012, m["metal"], sides=6))
    parts.append(uv_sphere("ChinScoop", (0, -2.3, -0.62), (0.28, 0.9, 0.2), m["paint"]))
    # Radiator under the starboard wing, smaller oil cooler under the port wing,
    # each sunk 40% into the wing's lower surface so it is attached.
    for name, s_pos, size in (("Radiator", -0.3, (0.32, 0.8, 0.16)), ("OilCooler", 0.3, (0.2, 0.55, 0.12))):
        x, y, z = WING.bottom(s_pos, 0.45)
        parts.append(uv_sphere(name, (x, y, z - 0.6 * size[2]), size, m["paint"]))

    layers = [(1.0, m["yellow"]), (0.8, m["navy"]), (0.32, m["white"])]
    for side in (-1, 1):
        parts += roundel_on_wing(WING, side * 0.66, 0.42, 0.46, layers, f"RoundelW{side}")
        parts += roundel_on_fuselage(1.35, 0.15, 0.32, layers, f"RoundelF{side}", side)

    parts += canopy(m["glass"], m["frame"])
    parts += cockpit_panel(m)
    return parent_all("Aeroplane", parts), m


# ---------------------------------------------------------------- balloons

ANIMALS = {
    "Pig": {
        "color": "#ff8fb4",
        "balls": [("E", (0, 0, 0), 4.2, (1.0, 1.35, 0.95)), ("B", (0, -3.7, 1.1), 3.4, None),
                  ("E", (1.25, -3.6, 3.4), 1.3, (0.55, 0.3, 1.0)), ("E", (-1.25, -3.6, 3.4), 1.3, (0.55, 0.3, 1.0)),
                  ("B", (1.5, -1.6, -2.4), 1.4, None), ("B", (-1.5, -1.6, -2.4), 1.4, None),
                  ("B", (1.5, 1.8, -2.4), 1.4, None), ("B", (-1.5, 1.8, -2.4), 1.4, None),
                  ("B", (0, 4.3, 0.9), 0.9, None), ("B", (0.35, 4.8, 1.5), 0.7, None)],
        "extras": [("Snout", "#f06a96", (0, -3.7, 0.7), (0, -1, 0), (0.85, 0.45, 0.7)),
                   ("NostrilL", "#8a2a48", (0.3, -3.7, 0.75), (0.12, -1, 0), (0.14, 0.08, 0.2)),
                   ("NostrilR", "#8a2a48", (-0.3, -3.7, 0.75), (-0.12, -1, 0), (0.14, 0.08, 0.2))],
        "eyes": [((0, -3.7, 1.1), (0.45, -0.8, 0.45)), ((0, -3.7, 1.1), (-0.45, -0.8, 0.45))],
    },
    "Elephant": {
        "color": "#86b9ec",
        "balls": [("E", (0, 0.3, 0), 4.6, (1.0, 1.3, 0.95)), ("B", (0, -3.6, 1.5), 3.6, None),
                  ("B", (0, -5.6, 0.6), 1.4, None), ("B", (0, -6.1, -0.4), 1.3, None),
                  ("B", (0, -6.5, -1.4), 1.2, None), ("B", (0, -7.0, -2.0), 1.1, None),
                  ("B", (0, -7.5, -1.8), 1.0, None),
                  ("B", (1.7, -1.4, -2.6), 1.7, None), ("B", (-1.7, -1.4, -2.6), 1.7, None),
                  ("B", (1.7, 2.2, -2.6), 1.7, None), ("B", (-1.7, 2.2, -2.6), 1.7, None),
                  ("B", (0, 4.6, 0.2), 0.7, None)],
        "extras": [("EarL", "#6fa3db", (2.0, -3.2, 1.8), None, (0.25, 1.5, 1.7)),
                   ("EarR", "#6fa3db", (-2.0, -3.2, 1.8), None, (0.25, 1.5, 1.7))],
        "eyes": [((0, -3.6, 1.5), (0.5, -0.75, 0.45)), ((0, -3.6, 1.5), (-0.5, -0.75, 0.45))],
    },
    "Duck": {
        "color": "#ffd23a",
        "balls": [("E", (0, 0, 0), 4.4, (1.0, 1.3, 0.8)), ("B", (0, -2.7, 2.9), 3.2, None),
                  ("B", (0, 3.4, 1.0), 1.7, None),
                  ("E", (2.0, 0.4, 0.6), 2.4, (0.4, 1.0, 0.6)), ("E", (-2.0, 0.4, 0.6), 2.4, (0.4, 1.0, 0.6))],
        "extras": [("Beak", "#ff8a1c", (0, -2.7, 2.6), (0, -1, -0.05), (0.95, 1.0, 0.33))],
        "eyes": [((0, -2.7, 2.9), (0.45, -0.8, 0.4)), ((0, -2.7, 2.9), (-0.45, -0.8, 0.4))],
    },
    "Cat": {
        "color": "#ff9b3d",
        "balls": [("E", (0, 0, 0), 4.0, (1.0, 1.4, 0.9)), ("B", (0, -3.5, 1.7), 3.4, None),
                  ("E", (1.1, -3.4, 3.6), 1.4, (0.5, 0.35, 1.0)), ("E", (-1.1, -3.4, 3.6), 1.4, (0.5, 0.35, 1.0)),
                  ("B", (1.4, -1.6, -2.3), 1.3, None), ("B", (-1.4, -1.6, -2.3), 1.3, None),
                  ("B", (1.4, 1.9, -2.3), 1.3, None), ("B", (-1.4, 1.9, -2.3), 1.3, None),
                  ("B", (0, 3.8, 0.6), 1.1, None), ("B", (0, 4.6, 1.6), 1.0, None),
                  ("B", (0, 4.8, 2.8), 1.0, None), ("B", (0, 4.4, 3.8), 1.0, None)],
        "extras": [("Nose", "#ff5c8a", (0, -3.5, 1.4), (0, -1, 0), (0.28, 0.2, 0.2)),
                   ("Muzzle", "#ffe3c4", (0, -3.5, 1.1), (0, -1, -0.15), (0.75, 0.4, 0.5))],
        "eyes": [((0, -3.5, 1.7), (0.42, -0.8, 0.42)), ((0, -3.5, 1.7), (-0.42, -0.8, 0.42))],
    },
    "Bear": {
        "color": "#b97b4a",
        "balls": [("E", (0, 0, 0), 4.4, (1.0, 1.1, 1.1)), ("B", (0, -2.9, 2.4), 3.4, None),
                  ("B", (1.5, -2.9, 4.1), 1.3, None), ("B", (-1.5, -2.9, 4.1), 1.3, None),
                  ("B", (1.6, -1.4, -2.6), 1.5, None), ("B", (-1.6, -1.4, -2.6), 1.5, None),
                  ("B", (1.6, 1.4, -2.6), 1.5, None), ("B", (-1.6, 1.4, -2.6), 1.5, None)],
        "extras": [("Muzzle", "#e9c79b", (0, -2.9, 2.0), (0, -1, -0.1), (0.8, 0.55, 0.6)),
                   ("Nose", "#2a1a12", (0, -2.9, 2.25), (0, -1, 0.02), (0.3, 0.2, 0.22)),
                   ("Belly", "#e9c79b", (0, 0, 0), (0, -1, -0.3), (1.6, 0.4, 1.7))],
        "eyes": [((0, -2.9, 2.4), (0.42, -0.78, 0.48)), ((0, -2.9, 2.4), (-0.42, -0.78, 0.48))],
    },
    "Frog": {
        "color": "#68cf45",
        "balls": [("E", (0, 0, 0), 4.4, (1.2, 1.15, 0.7)), ("B", (1.3, -2.2, 1.7), 1.6, None),
                  ("B", (-1.3, -2.2, 1.7), 1.6, None),
                  ("E", (2.6, 1.2, -1.2), 1.9, (0.7, 1.2, 0.5)), ("E", (-2.6, 1.2, -1.2), 1.9, (0.7, 1.2, 0.5)),
                  ("B", (1.6, -2.0, -1.6), 1.2, None), ("B", (-1.6, -2.0, -1.6), 1.2, None)],
        "extras": [("Belly", "#d9f2a2", (0, 0, -0.6), (0, -1, -0.4), (1.9, 0.5, 1.0))],
        "eyes": [((1.3, -2.2, 1.7), (0.2, -0.75, 0.6)), ((-1.3, -2.2, 1.7), (-0.2, -0.75, 0.6))],
    },
    "Bunny": {
        "color": "#e6d6ff",
        "balls": [("E", (0, 0, 0), 3.9, (1.0, 1.2, 1.0)), ("B", (0, -2.8, 2.1), 3.2, None),
                  ("E", (0.75, -2.6, 4.9), 2.6, (0.32, 0.24, 1.0)), ("E", (-0.75, -2.6, 4.9), 2.6, (0.32, 0.24, 1.0)),
                  ("B", (1.3, -1.4, -2.2), 1.3, None), ("B", (-1.3, -1.4, -2.2), 1.3, None),
                  ("E", (1.4, 1.4, -2.2), 1.6, (0.8, 1.2, 0.6)), ("E", (-1.4, 1.4, -2.2), 1.6, (0.8, 1.2, 0.6))],
        "extras": [("Tail", "#ffffff", (0, 2.9, 0.4), (0, 1, 0), (0.9, 0.9, 0.9)),
                   ("Nose", "#ff7fae", (0, -2.8, 1.9), (0, -1, 0), (0.25, 0.18, 0.2))],
        "eyes": [((0, -2.8, 2.1), (0.42, -0.8, 0.42)), ((0, -2.8, 2.1), (-0.42, -0.8, 0.42))],
    },
}


def _ring(n, centre, radius, axis_plane, scale, color, name):
    """Spheres in a ring around `centre` (axis_plane 'xz' = facing -Y)."""
    out = []
    for k in range(n):
        a = 2 * math.pi * k / n
        if axis_plane == "xz":
            co = (centre[0] + radius * math.cos(a), centre[1], centre[2] + radius * math.sin(a))
        else:
            co = (centre[0] + radius * math.cos(a), centre[1] + radius * math.sin(a), centre[2])
        out.append((f"{name}{k}", color, co, None, scale))
    return out


def _on_ellipsoid(centre, radii, dirs, scale, color, name, lift=0.15):
    """Spheres stuck on an ellipsoid's surface along the given directions."""
    out = []
    for k, d in enumerate(dirs):
        n = math.sqrt(sum(v * v for v in d))
        co = tuple(centre[i] + (radii[i] + lift) * d[i] / n for i in range(3))
        out.append((f"{name}{k}", color, co, None, scale))
    return out


def _tentacles():
    balls = []
    for k in range(8):
        a = 2 * math.pi * (k + 0.5) / 8
        c, sn = math.cos(a), math.sin(a)
        for rad, z, r in ((2.0, -1.4, 1.35), (3.0, -2.8, 1.15), (3.9, -3.7, 1.0), (4.7, -3.6, 0.85), (5.2, -2.9, 0.7)):
            balls.append(("B", (c * rad, sn * rad, z), r, None))
    return balls


ANIMALS.update({
    "Giraffe": {
        "color": "#f6c945",
        "balls": [("E", (0, 0.5, 0), 3.8, (0.9, 1.3, 0.8)),
                  ("E", (1.3, -1.4, -3.0), 1.7, (0.6, 0.6, 1.6)), ("E", (-1.3, -1.4, -3.0), 1.7, (0.6, 0.6, 1.6)),
                  ("E", (1.3, 2.4, -3.0), 1.7, (0.6, 0.6, 1.6)), ("E", (-1.3, 2.4, -3.0), 1.7, (0.6, 0.6, 1.6)),
                  ("E", (0, -2.6, 3.0), 2.3, (0.7, 0.7, 1.6)), ("E", (0, -3.5, 5.6), 2.1, (0.65, 0.65, 1.5)),
                  ("E", (0, -4.5, 7.3), 2.2, (0.8, 1.3, 0.8)),
                  ("B", (0.5, -4.1, 8.7), 0.6, None), ("B", (-0.5, -4.1, 8.7), 0.6, None),
                  ("B", (0, 3.4, 0.8), 0.6, None)],
        "extras": [("Muzzle", "#ffe39a", (0, -4.5, 7.1), (0, -1, -0.2), (0.6, 0.5, 0.45)),
                   ("HornL", "#9a5a22", (0.5, -4.1, 9.15), None, (0.33, 0.33, 0.33)),
                   ("HornR", "#9a5a22", (-0.5, -4.1, 9.15), None, (0.33, 0.33, 0.33))]
                  + [(f"Spot{k}", "#b8681e", (0, 0.5, 0), d, (0.55, 0.55, 0.55)) for k, d in enumerate(
                      [(0.3, -0.3, 1), (-0.4, 0.5, 0.9), (0.9, 0.3, 0.4), (-0.9, -0.3, 0.3), (0.3, 0.9, 0.5),
                       (0.8, -0.6, 0.1), (-0.7, 0.8, -0.1), (0.1, 0.2, 1)])],
        "eyes": [((0, -4.5, 7.3), (0.5, -0.6, 0.5)), ((0, -4.5, 7.3), (-0.5, -0.6, 0.5))],
    },
    "Penguin": {
        "color": "#262a33",
        "balls": [("E", (0, 0, 0), 4.2, (1.0, 0.9, 1.25)), ("B", (0, -0.4, 3.6), 3.0, None),
                  ("E", (2.6, 0, 0.6), 2.0, (0.3, 0.6, 1.0)), ("E", (-2.6, 0, 0.6), 2.0, (0.3, 0.6, 1.0))],
        "extras": [("Belly", "#f6f4ef", (0, 0, -0.2), (0, -1, -0.1), (1.9, 0.6, 2.4)),
                   ("Face", "#f6f4ef", (0, -0.4, 3.6), (0, -1, 0.1), (1.25, 0.4, 1.0)),
                   ("Beak", "#ff9a1f", (0, -0.4, 3.3), (0, -1, -0.15), (0.5, 0.75, 0.35)),
                   ("FootL", "#ff9a1f", (0.95, -1.0, -3.9), None, (0.7, 1.1, 0.3)),
                   ("FootR", "#ff9a1f", (-0.95, -1.0, -3.9), None, (0.7, 1.1, 0.3))],
        "eyes": [((0, -0.4, 3.6), (0.4, -0.8, 0.45)), ((0, -0.4, 3.6), (-0.4, -0.8, 0.45))],
    },
    "Octopus": {
        "color": "#b26cf0",
        "balls": [("E", (0, 0, 1.6), 4.8, (1.0, 1.0, 1.2))] + _tentacles(),
        "extras": [(f"Spot{k}", "#dcaaff", (0, 0, 1.6), d, (0.6, 0.6, 0.6)) for k, d in enumerate(
                      [(0.4, 0.3, 1), (-0.5, 0.2, 0.9), (0.1, 0.7, 0.8), (0.8, 0.5, 0.5), (-0.8, 0.6, 0.4), (0, 0.9, 0.2)])],
        "eyes": [((0, 0, 1.6), (0.38, -0.85, 0.15)), ((0, 0, 1.6), (-0.38, -0.85, 0.15))],
    },
    "Whale": {
        "color": "#4a90da",
        "balls": [("E", (0, 0, 0), 5.0, (1.0, 1.6, 0.85)), ("B", (0, 4.6, 0.4), 1.8, None),
                  ("B", (0, 6.1, 0.9), 1.3, None),
                  ("E", (1.6, 7.1, 1.2), 1.8, (1.0, 0.5, 0.25)), ("E", (-1.6, 7.1, 1.2), 1.8, (1.0, 0.5, 0.25)),
                  ("E", (3.0, -1.5, -1.4), 1.8, (0.9, 0.5, 0.2)), ("E", (-3.0, -1.5, -1.4), 1.8, (0.9, 0.5, 0.2))],
        "extras": [("Belly", "#e2edf6", (0, -1, 0), (0, -0.4, -1), (2.4, 3.4, 1.0)),
                   ("Spout", "#bfe8ff", (0, -2.0, 4.6), None, (0.45, 0.45, 1.3)),
                   ("SpoutL", "#bfe8ff", (0.9, -2.0, 5.6), None, (0.35, 0.35, 0.35)),
                   ("SpoutR", "#bfe8ff", (-0.9, -2.0, 5.6), None, (0.35, 0.35, 0.35))],
        "eyes": [((0, -3.2, 0.2), (0.9, -0.3, 0.25)), ((0, -3.2, 0.2), (-0.9, -0.3, 0.25))],
    },
    "Lion": {
        "color": "#f2b43e",
        "balls": [("E", (0, 0.6, 0), 4.0, (1.0, 1.35, 0.9)), ("B", (0, -3.4, 1.9), 3.2, None),
                  ("B", (1.4, -1.0, -2.4), 1.4, None), ("B", (-1.4, -1.0, -2.4), 1.4, None),
                  ("B", (1.4, 2.4, -2.4), 1.4, None), ("B", (-1.4, 2.4, -2.4), 1.4, None),
                  ("B", (0, 4.4, 0.3), 0.8, None), ("B", (0, 5.2, 0.9), 0.7, None), ("B", (0, 5.6, 1.7), 0.7, None),
                  ("B", (1.5, -3.2, 3.9), 1.0, None), ("B", (-1.5, -3.2, 3.9), 1.0, None)],
        "extras": _ring(12, (0, -2.8, 1.9), 2.1, "xz", (0.95, 0.95, 0.95), "#b8611b", "Mane")
                  + [("Tuft", "#b8611b", (0, 5.75, 2.4), None, (0.7, 0.7, 0.7)),
                     ("Muzzle", "#ffe6b2", (0, -3.4, 1.5), (0, -1, -0.15), (0.85, 0.5, 0.6)),
                     ("Nose", "#7a3b1b", (0, -3.4, 1.85), (0, -1, 0.05), (0.32, 0.2, 0.22))],
        "eyes": [((0, -3.4, 1.9), (0.42, -0.8, 0.45)), ((0, -3.4, 1.9), (-0.42, -0.8, 0.45))],
    },
    "Dinosaur": {
        "color": "#7fd66c",
        "balls": [("E", (0, 0.5, 0), 4.2, (1.0, 1.3, 0.9)), ("B", (0, -2.6, 2.2), 1.8, None),
                  ("B", (0, -3.4, 3.8), 1.6, None), ("E", (0, -4.3, 5.3), 2.6, (0.9, 1.25, 0.8)),
                  ("B", (0, 4.2, 0.0), 1.6, None), ("B", (0, 5.6, -0.3), 1.2, None), ("B", (0, 6.8, -0.4), 0.9, None),
                  ("B", (1.6, -1.0, -2.6), 1.5, None), ("B", (-1.6, -1.0, -2.6), 1.5, None),
                  ("B", (1.6, 2.2, -2.6), 1.5, None), ("B", (-1.6, 2.2, -2.6), 1.5, None)],
        "extras": [(f"Spike{k}", "#ff9d36", (0, y, 0), (0, y * 0.3, 1), (0.4, 0.7, 0.75))
                   for k, y in enumerate((-1.6, -0.5, 0.6, 1.7))]
                  + [("Belly", "#dcf5a6", (0, 0, -0.5), (0, -0.6, -0.8), (1.6, 1.2, 1.2))],
        "eyes": [((0, -4.3, 5.3), (0.45, -0.7, 0.5)), ((0, -4.3, 5.3), (-0.45, -0.7, 0.5))],
    },
    "Turtle": {
        "color": "#82d25e",
        "balls": [("E", (0, 0, -0.4), 3.6, (1.1, 1.2, 0.5)), ("B", (0, -3.7, 0.3), 2.3, None),
                  ("E", (2.6, -2.0, -0.8), 1.6, (1.0, 0.7, 0.5)), ("E", (-2.6, -2.0, -0.8), 1.6, (1.0, 0.7, 0.5)),
                  ("E", (2.6, 2.0, -0.8), 1.6, (1.0, 0.7, 0.5)), ("E", (-2.6, 2.0, -0.8), 1.6, (1.0, 0.7, 0.5)),
                  ("B", (0, 3.4, -0.5), 0.8, None)],
        "extras": [("Shell", "#8d5b2c", (0, 0, 0.3), None, (3.1, 3.4, 2.0))]
                  + _on_ellipsoid((0, 0, 0.3), (3.1, 3.4, 2.0),
                                  [(0, 0, 1), (0.6, 0.5, 0.6), (-0.6, 0.5, 0.6), (0.6, -0.5, 0.6), (-0.6, -0.5, 0.6),
                                   (0, 0.8, 0.5), (0, -0.8, 0.5), (0.9, 0, 0.4), (-0.9, 0, 0.4)],
                                  (0.75, 0.75, 0.3), "#c79552", "ShellSpot", lift=-0.12),
        "eyes": [((0, -3.7, 0.3), (0.45, -0.75, 0.45)), ((0, -3.7, 0.3), (-0.45, -0.75, 0.45))],
    },
})


def to_mesh(obj, target_faces):
    bpy.ops.object.select_all(action="DESELECT")
    obj.select_set(True)
    bpy.context.view_layer.objects.active = obj
    bpy.ops.object.convert(target="MESH")
    mesh_o = bpy.context.view_layer.objects.active
    n = len(mesh_o.data.polygons)
    if n > target_faces:
        dec = mesh_o.modifiers.new("Decimate", "DECIMATE")
        dec.ratio = target_faces / n
        bpy.ops.object.modifier_apply(modifier=dec.name)
    mesh_o.data.shade_smooth()
    return mesh_o


def surface_hit(obj, origin, direction):
    """World-space surface point and normal along a ray from inside the object."""
    o, d = Vector(origin), Vector(direction).normalized()
    far = o + d * 30.0
    ok, loc, nrm, _ = obj.ray_cast(far, -d)       # from outside back towards the origin
    if not ok:
        raise RuntimeError(f"no surface hit on {obj.name} from {origin} dir {direction}")
    return loc, nrm


def balloon(name, spec, m_shared):
    mb = bpy.data.metaballs.new(f"MB{name}")
    mb.resolution = 0.22
    mb.render_resolution = 0.22
    mb_obj = link(bpy.data.objects.new(f"MB{name}", mb))
    spheres = []
    for kind, co, r, size in spec["balls"]:
        el = mb.elements.new(type="ELLIPSOID" if kind == "E" else "BALL")
        el.co = co
        el.radius = r
        if size:
            el.size_x, el.size_y, el.size_z = size
        reach = 0.62 * r * (max(size) if size else 1.0)
        spheres.append([co[0], co[1], co[2], reach])
    body_mat = material(f"Latex_{name}", spec["color"], rough=0.22, coat=0.7)
    body = to_mesh(mb_obj, 5000)
    body.name = f"{name}Body"
    body.data.materials.clear()
    body.data.materials.append(body_mat)
    bpy.context.view_layer.update()

    parts = [body]
    for ename, col, co, direction, scale in spec["extras"]:
        mat = material(f"Latex_{name}_{ename}", col, rough=0.25, coat=0.6)
        centre = Vector(co)
        if direction is not None:
            loc, nrm = surface_hit(body, co, direction)
            centre = loc - nrm * (0.25 * min(scale))
        parts.append(uv_sphere(f"{name}{ename}", centre, scale, mat, seg=20, rings=12))
        if max(scale) > 1.5:
            spheres.append([centre.x, centre.y, centre.z, 0.85 * max(scale)])
    for i, (co, direction) in enumerate(spec["eyes"]):
        loc, nrm = surface_hit(body, co, direction)
        parts.append(uv_sphere(f"{name}EyeWhite{i}", loc + nrm * 0.05, (0.62, 0.62, 0.62), m_shared["eyewhite"], seg=16, rings=10))
        pupil = loc + nrm * 0.42
        parts.append(uv_sphere(f"{name}Pupil{i}", pupil, (0.34, 0.34, 0.34), m_shared["pupil"], seg=14, rings=8))
        parts.append(uv_sphere(f"{name}Glint{i}", pupil + nrm * 0.26 + Vector((0, 0, 0.12)), (0.09, 0.09, 0.09),
                               m_shared["eyewhite"], seg=8, rings=6))
    low = min(v.co.z for v in body.data.vertices)
    parts.append(uv_sphere(f"{name}Knot", (0, 0.4, low - 0.15), (0.35, 0.35, 0.45), body_mat, seg=12, rings=8))
    string = [(0.25 * math.sin(t * 2.2), 0.4 + 0.2 * math.cos(t * 1.7), low - 0.4 - 7.0 * t) for t in np.linspace(0, 1, 16)]
    parts.append(tube(f"{name}String", string, 0.04, m_shared["string"], sides=5))
    for p in parts:
        p.data.transform(Matrix.Scale(BALLOON_SCALE, 4))
    spheres = [[v * BALLOON_SCALE for v in sph] for sph in spheres]
    return parent_all(f"Balloon_{name}", parts), spheres


# ---------------------------------------------------------------- dragon
#
# A friendly green dragon, the alternative to the aeroplane. Same axes (faces -Y, z up,
# origin near the centre of lift). Node layout in dragon.glb:
#   Dragon
#     DragonBody   meshes that never move relative to each other
#     WingL, WingR empties at the shoulder hinges; the game flaps them about local forward
#     Mouth        empty where the flames come out

DRAGON_SHOULDER = (0.55, -0.55, 0.75)          # left shoulder, Blender model space
HEAD_CENTRE, HEAD_SCALE = Vector((0.0, -3.1, 1.55)), 1.3   # the head is drawn at 1.3x about here
MB_REACH = 0.62                                 # metaball surface radius / element radius


def _hp(p):
    """Head-space point (designed at scale 1) to model space."""
    return HEAD_CENTRE + HEAD_SCALE * (Vector(p) - HEAD_CENTRE)


def _hs(semi):
    return tuple(HEAD_SCALE * v for v in semi)


def _smoothstep(e0, e1, x):
    t = np.clip((x - e0) / (e1 - e0), 0.0, 1.0)
    return t * t * (3 - 2 * t)


def _blob(mb, co, semi):
    """Metaball ellipsoid whose surface sits roughly at the given semi-axes."""
    el = mb.elements.new(type="ELLIPSOID")
    el.co = co
    el.radius = 1.0 / MB_REACH
    el.size_x, el.size_y, el.size_z = semi


def _chain(mb, pts, semis, n):
    """Blobs along a Catmull-Rom spline with semi-axes interpolated from `semis`."""
    path = catmull(pts, n)
    s = np.asarray(semis, float)
    for i, p in enumerate(path):
        t = i / (n - 1) * (len(s) - 1)
        k = min(int(t), len(s) - 2)
        semi = s[k] + (s[k + 1] - s[k]) * (t - k)
        _blob(mb, tuple(p), tuple(semi))


DRAGON_TAIL = [(0, 1.9, 0.02), (0, 2.9, -0.04), (0, 3.8, 0.08), (0, 4.6, 0.28), (0, 5.25, 0.42)]


def dragon_body_mesh(m):
    mb = bpy.data.metaballs.new("MBDragon")
    mb.resolution = mb.render_resolution = 0.07
    mb.threshold = 0.6
    mb_obj = link(bpy.data.objects.new("MBDragon", mb))
    _blob(mb, (0, -0.3, 0.1), (1.1, 1.1, 0.95))               # chest, the widest part
    _blob(mb, (0, 0.95, -0.05), (0.95, 1.15, 0.82))           # hips and belly
    _chain(mb, [(0, -1.25, 0.5), (0, -1.85, 0.85), (0, -2.35, 1.2), (0, -2.65, 1.42)],
           [(0.58, 0.55, 0.58), (0.46, 0.46, 0.46)], 7)         # neck
    _blob(mb, _hp((0, -3.08, 1.64)), _hs((0.72, 0.72, 0.64)))  # cranium
    _blob(mb, _hp((0, -3.78, 1.47)), _hs((0.5, 0.64, 0.38)))   # snout
    _blob(mb, _hp((0, -3.62, 1.2)), _hs((0.4, 0.58, 0.24)))    # jaw
    for sx in (-1, 1):
        _blob(mb, _hp((sx * 0.38, -3.32, 1.36)), _hs((0.28, 0.3, 0.28)))  # cheeks
        _blob(mb, _hp((sx * 0.3, -3.3, 1.98)), _hs((0.24, 0.26, 0.14)))   # brows
        _blob(mb, (sx * 0.72, 1.3, -0.45), (0.46, 0.62, 0.56))   # thighs
        _chain(mb, [(sx * 0.72, 1.6, -0.8), (sx * 0.72, 2.05, -0.9), (sx * 0.72, 2.45, -0.88)],
               [(0.33, 0.33, 0.33), (0.24, 0.24, 0.21)], 4)      # shins, tucked back
        _blob(mb, (sx * 0.72, 2.62, -0.86), (0.3, 0.38, 0.18))  # feet
        _chain(mb, [(sx * 0.6, -0.6, -0.5), (sx * 0.58, -0.85, -0.85), (sx * 0.55, -1.25, -0.95)],
               [(0.28, 0.28, 0.28), (0.21, 0.21, 0.19)], 4)      # arms, folded
    _chain(mb, DRAGON_TAIL, [(0.66, 0.66, 0.6), (0.46, 0.46, 0.42), (0.32, 0.32, 0.29), (0.22, 0.22, 0.2), (0.15, 0.15, 0.14)], 34)
    body = to_mesh(mb_obj, 16000)
    body.name = "DragonSkin"
    body.data.materials.clear()
    body.data.materials.append(m["skin"])

    # Colour: green back, pale yellow belly, darker along the spine.
    me = body.data
    nz = np.array([v.normal.z for v in me.vertices])
    green, belly, dark = (np.array(lin(c)) for c in ("#46b83c", "#f6df7c", "#2e8a32"))
    b = _smoothstep(0.0, -0.5, nz)[:, None]
    d = _smoothstep(0.45, 0.95, nz)[:, None]
    col = green * (1 - d) + dark * d
    col = col * (1 - b) + belly * b
    attr = me.color_attributes.new("tint", "FLOAT_COLOR", "POINT")
    attr.data.foreach_set("color", np.column_stack([col, np.ones(len(col))]).astype(np.float32).ravel())
    return body


def _cone(name, base, tip, r, mat, sides=8, blunt=0.03):
    """Tapered cone; `blunt` > 0.1 adds a rounded cap of that fraction of the base radius."""
    pts = [Vector(base).lerp(Vector(tip), t) for t in (0.0, 0.35, 0.7, 1.0)]
    cone = tube(name, pts, [r, r * (0.72 + 0.2 * blunt), r * (0.4 + 0.5 * blunt), r * blunt], mat, sides=sides)
    if blunt <= 0.1:
        return [cone]
    rc = r * blunt
    return [cone, uv_sphere(f"{name}Cap", Vector(tip), (rc, rc, rc), mat, seg=sides, rings=6)]


def _spade(m):
    """Flat arrowhead at the tail tip, lying in the horizontal plane."""
    tip = Vector(DRAGON_TAIL[-1]) + Vector((0, -0.15, -0.02))
    size = 1.3
    outline = [(0.0, 0.0), (0.2, 0.02), (0.55, 0.3), (0.32, 0.62), (0.0, 1.0), (-0.32, 0.62), (-0.55, 0.3), (-0.2, 0.02)]
    k = len(outline)
    ring = catmull(outline[-1:] + outline + outline[:2], 12 * (k + 2))
    pts = ring[12:12 * (k + 1)] * size             # one closed lap with smooth tangents at the seam
    n = len(pts)
    verts = []
    for scale, dz in ((1.0, 0.0), (0.6, 0.12), (0.6, -0.12)):
        for x, y in pts:
            verts.append(tip + Vector((x * scale, 0.4 + (y - 0.4) * scale, dz)))
    centre_top, centre_bot = len(verts), len(verts) + 1
    verts += [tip + Vector((0, 0.45, 0.15)), tip + Vector((0, 0.45, -0.15))]
    faces = []
    for j in range(n):
        j2 = (j + 1) % n
        faces.append((j, j2, n + j2, n + j))                    # top bevel
        faces.append((2 * n + j, 2 * n + j2, j2, j))            # bottom bevel
        faces.append((n + j, n + j2, centre_top))
        faces.append((2 * n + j2, 2 * n + j, centre_bot))
    return mesh_obj("DragonSpade", verts, faces, [m["spike"]])


def _surface_down(obj, x, y):
    ok, loc, nrm, _ = obj.ray_cast(Vector((x, y, 6.0)), Vector((0, 0, -1)))
    if not ok:
        raise RuntimeError(f"dragon spine raycast missed at y={y}")
    return loc, nrm


def dragon_body(m, shared):
    """Returns the body group and the mouth position (front of the snout, at the smile)."""
    skin = dragon_body_mesh(m)
    bpy.context.view_layer.update()
    parts = [skin]

    # Blunt spines along the back, biggest over the shoulders.
    for k, y in enumerate(np.linspace(-2.2, 4.7, 10)):
        loc, nrm = _surface_down(skin, 0.0, float(y))
        size = 0.42 * math.exp(-((y - 0.0) / 3.2) ** 2) + 0.14
        tip = loc + (nrm + Vector((0, 0.6, 0))).normalized() * size * 1.15
        parts += _cone(f"DragonSpine{k}", loc - nrm * 0.12, tip, size * 0.7, m["spike"], sides=12, blunt=0.22)
    parts.append(_spade(m))

    for sx in (-1, 1):
        side = "L" if sx > 0 else "R"
        # Short, stout horns curving back from above the brows.
        horn = catmull([_hp((sx * 0.3, -2.98, 1.98)), _hp((sx * 0.4, -2.7, 2.3)), _hp((sx * 0.5, -2.35, 2.45))], 10)
        parts.append(tube(f"DragonHorn{side}", horn, np.linspace(0.2, 0.06, 10), m["horn"], sides=12))
        parts.append(uv_sphere(f"DragonHornTip{side}", horn[-1], (0.06, 0.06, 0.06), m["horn"], seg=12, rings=6))
        # Big eyes set high and wide so they show from behind: white, amber iris, pupil, glint.
        loc, nrm = surface_hit(skin, _hp((0, -3.15, 1.75)), (sx * 0.75, -0.55, 0.5))
        # Mostly sunk into the head: the white stands about half its radius proud of the skin.
        centre = loc - nrm * 0.15
        parts.append(uv_sphere(f"DragonEyeWhite{side}", centre, (0.3, 0.3, 0.3), shared["eyewhite"], seg=24, rings=14))
        look = (nrm + Vector((0, -0.6, -0.15))).normalized()      # gaze forward rather than up and out
        iris = centre + look * 0.22
        parts.append(uv_sphere(f"DragonIris{side}", iris, (0.13, 0.13, 0.13), m["iris"], seg=18, rings=10))
        parts.append(uv_sphere(f"DragonPupil{side}", centre + look * 0.29, (0.075, 0.075, 0.075), shared["pupil"], seg=14, rings=8))
        parts.append(uv_sphere(f"DragonGlint{side}", centre + look * 0.34 + Vector((0, 0, 0.05)), (0.032, 0.032, 0.032),
                               shared["eyewhite"], seg=8, rings=6))
        # Nostrils and rosy cheeks.
        loc, nrm = surface_hit(skin, _hp((0, -3.8, 1.5)), (sx * 0.28, -0.85, 0.45))
        parts.append(uv_sphere(f"DragonNostril{side}", loc, (0.1, 0.1, 0.07), m["mouth"], seg=12, rings=8))
        loc, nrm = surface_hit(skin, _hp((0, -3.4, 1.38)), (sx * 0.85, -0.45, -0.05))
        parts.append(uv_sphere(f"DragonBlush{side}", loc - nrm * 0.03, (0.07, 0.2, 0.15), m["blush"], seg=16, rings=8))
        # Claws on the feet and hands.
        for j, dx in enumerate((-0.14, 0.0, 0.14)):
            base = Vector((sx * 0.72 + dx, 2.95, -0.9))
            parts += _cone(f"DragonToe{side}{j}", base, base + Vector((0, 0.22, -0.05)), 0.07, m["horn"], sides=8)
            hand = Vector((sx * 0.55 + dx * 0.8, -1.5, -1.02))
            parts += _cone(f"DragonFinger{side}{j}", hand, hand + Vector((0, -0.16, -0.08)), 0.055, m["horn"], sides=8)

    # Upturned smile along the jaw line.
    smile = catmull([(0.38, -3.36, 1.36), (0.3, -3.85, 1.27), (0.0, -4.23, 1.25), (-0.3, -3.85, 1.27), (-0.38, -3.36, 1.36)], 24)
    fixed = []
    for p in smile:
        d = Vector((p[0] * 1.6, -0.6, 0.0))
        loc, _ = surface_hit(skin, _hp((0, -3.6, p[2])), d if d.length > 0.01 else (0, -1, 0))
        fixed.append(loc)
    parts.append(tube("DragonSmile", fixed, 0.035, m["mouth"], sides=6))
    mouth, _ = surface_hit(skin, _hp((0, -3.6, 1.28)), (0, -1, 0))
    return parent_all("DragonBody", parts), mouth


def _scallop(a, b, w, depth, n):
    """Points from a to b, bowed towards w by `depth` of the way at the middle."""
    a, b, w = Vector(a), Vector(b), Vector(w)
    out = []
    for t in np.linspace(0, 1, n):
        p = a.lerp(b, t)
        out.append(p.lerp(w, depth * math.sin(math.pi * t)))
    return out


def _membrane(apex, edge, sag, rows):
    """Fan of quads from `apex` out to the `edge` polyline, sagging down between the bones."""
    verts, faces = [], []
    n = len(edge)
    for i in range(rows + 1):
        u = i / rows
        for j, e in enumerate(edge):
            p = Vector(apex).lerp(e, u)
            p.z -= sag * u * math.sin(math.pi * j / (n - 1))
            verts.append(p)
    for i in range(rows):
        for j in range(n - 1):
            a = i * n + j
            faces.append((a, a + 1, a + n + 1, a + n))
    return verts, faces


def dragon_wing(m, sx):
    """Wing in hinge space (origin at the shoulder), built for the left side and mirrored."""
    S = Vector((0, 0, 0))
    E = Vector((1.6, 0.4, 0.3))                  # elbow
    W = Vector((3.3, -0.35, 0.72))               # wrist
    tips = [Vector(t) for t in ((6.5, 0.7, 0.35), (5.9, 2.55, 0.02), (4.4, 3.6, -0.16), (2.6, 3.5, -0.3))]
    R = Vector((0.15, 2.1, -0.62))               # where the membrane meets the flank

    parts = []
    verts, faces = [], []
    panels = [(W, _scallop(tips[0], tips[1], W, 0.28, 12)),
              (W, _scallop(tips[1], tips[2], W, 0.28, 12)),
              (W, _scallop(tips[2], tips[3], W, 0.28, 12)),
              (W, _scallop(tips[3], R, W, 0.16, 12)[:-1] + [R + (S - R) * t for t in np.linspace(0, 1, 6)]
               + [S.lerp(E, t) for t in np.linspace(0.2, 1, 4)])]
    for apex, edge in panels:
        v, f = _membrane(apex, edge, 0.22, 8)
        base = len(verts)
        verts += v
        faces += [tuple(base + i for i in q) for q in f]

    bones = [("Humerus", [S, S.lerp(E, 0.5) + Vector((0, 0, 0.12)), E], (0.2, 0.16, 0.13)),
             ("Forearm", [E, E.lerp(W, 0.5) + Vector((0, -0.12, 0.08)), W], (0.13, 0.11, 0.09))]
    bones += [(f"Finger{k}", [W, W.lerp(t, 0.5) + Vector((0, -0.06, 0.06)), t], (0.12, 0.08, 0.035))
              for k, t in enumerate(tips)]

    def mirror(v):
        return Vector((sx * v.x, v.y, v.z))

    vm = [mirror(v) for v in verts]
    fm = faces if sx > 0 else [tuple(reversed(f)) for f in faces]
    side = "L" if sx > 0 else "R"
    parts.append(mesh_obj(f"DragonMembrane{side}", vm, fm, [m["membrane"]]))
    for name, pts, radii in bones:
        path = catmull([mirror(p) for p in pts], 9)
        r = np.interp(np.linspace(0, 2, 9), [0, 1, 2], radii)
        parts.append(tube(f"Dragon{name}{side}", path, r, m["bone"], sides=10))
    parts.append(uv_sphere(f"DragonShoulder{side}", (0, 0, 0), (0.3, 0.34, 0.3), m["bone"], seg=16, rings=10))
    parts.append(uv_sphere(f"DragonElbow{side}", mirror(E), (0.15, 0.15, 0.15), m["bone"], seg=12, rings=8))
    parts.append(uv_sphere(f"DragonWrist{side}", mirror(W), (0.11, 0.11, 0.11), m["bone"], seg=12, rings=8))
    parts += _cone(f"DragonThumb{side}", mirror(W), mirror(W + Vector((0.05, -0.32, 0.12))), 0.08, m["horn"], sides=8)

    hinge = link(bpy.data.objects.new(f"Wing{side}", None))
    hinge.location = (sx * DRAGON_SHOULDER[0], DRAGON_SHOULDER[1], DRAGON_SHOULDER[2])
    for p in parts:
        p.parent = hinge
    return hinge


def dragon(shared):
    m = {"skin": material("DragonSkin", "#ffffff", rough=0.42, coat=0.25, vcol="tint"),
         "membrane": material("DragonMembrane", "#c2e86c", rough=0.6, double=True),
         "bone": material("DragonBone", "#3a9a38", rough=0.45, coat=0.2),
         "spike": material("DragonSpike", "#f39a2a", rough=0.4, coat=0.3),
         "horn": material("DragonHorn", "#f3e6c4", rough=0.35, coat=0.3),
         "iris": material("DragonIris", "#e8a51c", rough=0.15, coat=0.8),
         "mouth": material("DragonMouth", "#5a1a16", rough=0.6),
         "blush": material("DragonBlush", "#ff8f8a", rough=0.5)}
    body, mouth_pos = dragon_body(m, shared)
    wings = [dragon_wing(m, 1), dragon_wing(m, -1)]
    mouth = link(bpy.data.objects.new("Mouth", None))
    mouth.location = mouth_pos
    root = link(bpy.data.objects.new("Dragon", None))
    for o in [body, mouth] + wings:
        o.parent = root
    return root


# ---------------------------------------------------------------- cobra
#
# Bell AH-1W SuperCobra in olive drab (Marine Corps grey is accurate; olive looked better), the third vehicle. Same axes as the
# aeroplane (faces -Y, z up, +X is the left/port side). Origin on the mast axis, at
# mid-fuselage height; the skids sit at z = -1.44. Proportions come from the Wikimedia
# Commons three-view (Bell_AH-1W_SuperCobra_orthographical_image.svg) at 72.8 px/m, set
# by the 13.89 m main rotor. Node layout in cobra.glb:
#   Cobra
#     CobraBody                 meshes that never move relative to each other
#     MainRotor, TailRotor      empties at the hubs; the game spins them about local z / x
#     MainRotorBlur, TailRotorBlur   faint discs the game fades in at speed
#     GunMuzzle, RocketL, RocketR    empties where shots come from

COBRA_HUB = (0.0, 0.0, 2.36)
COBRA_TAIL_HUB = (-0.53, 8.59, 1.09)      # starboard side of the fin (-X)
COBRA_ROTOR_R, COBRA_TAIL_R = 6.945, 1.48
COBRA_POD_X, COBRA_POD_Z, COBRA_POD_Y = 1.06, -0.48, (-0.98, 0.72)
COBRA_GUN_TIP = (0.0, -5.05, -0.69)

# Fuselage: y, top z, bottom z, half-width. Measured off the side and plan views, except the
# nose: a smooth ogive like the AH-1G's in place of the AH-1W's sight turret.
COBRA_FUSE = [
    (-4.86, -0.10, -0.16, 0.03), (-4.78, 0.02, -0.30, 0.17), (-4.60, 0.12, -0.45, 0.29),
    (-4.30, 0.20, -0.58, 0.39), (-3.91, 0.27, -0.68, 0.46), (-3.60, 0.53, -0.78, 0.51), (-3.08, 0.96, -0.98, 0.55),
    (-2.20, 1.02, -1.03, 0.56), (-1.40, 1.04, -1.04, 0.57), (-1.10, 0.90, -1.04, 0.58),
    (-0.40, 0.86, -1.04, 0.60), (0.80, 0.82, -1.04, 0.60), (1.72, 0.70, -1.03, 0.56),
    (2.34, 0.45, -0.89, 0.48), (3.12, 0.12, -0.84, 0.36), (4.50, 0.09, -0.74, 0.31),
    (6.53, 0.04, -0.62, 0.22), (7.50, 0.01, -0.55, 0.16), (8.25, -0.02, -0.42, 0.08),
]
COBRA_DOGHOUSE = [  # transmission and engine-top fairing behind the canopy
    (-1.32, 0.90, 0.55, 0.30), (-1.05, 1.30, 0.55, 0.40), (-0.75, 1.55, 0.55, 0.44),
    (0.76, 1.58, 0.55, 0.46), (1.31, 1.44, 0.55, 0.44), (1.75, 1.05, 0.55, 0.34), (2.05, 0.75, 0.55, 0.18),
]
COBRA_NACELLE_X = 0.47
COBRA_NACELLE = [  # y, top, bottom, half-width; centred at |x| = COBRA_NACELLE_X
    (-0.28, 0.66, 0.46, 0.08), (-0.18, 0.90, 0.24, 0.20), (0.05, 1.00, 0.14, 0.25),
    (1.60, 1.03, 0.12, 0.26), (2.40, 1.00, 0.14, 0.25), (2.66, 0.98, 0.16, 0.24),
]
COBRA_EXHAUST = [(2.60, 0.97, 0.17, 0.25), (2.75, 0.97, 0.17, 0.25), (2.92, 0.96, 0.18, 0.24)]
COBRA_EXHAUST_HOLE = [(2.86, 0.90, 0.24, 0.19), (2.89, 0.90, 0.24, 0.19), (2.925, 0.90, 0.24, 0.19)]


def cobra_glass_floor(y):
    """Lower edge of the canopy glazing: low at the windscreen, rising aft."""
    return 0.05 + (y + 3.95) / 2.83 * 0.55


def section(n_exp, narrow, seg):
    """Unit superellipse section from the top, round through +x; narrower towards the top."""
    out = []
    for k in range(seg):
        th = 2 * math.pi * k / seg
        s, c = math.sin(th), math.cos(th)
        x = math.copysign(abs(s) ** (2 / n_exp), s)
        z = math.copysign(abs(c) ** (2 / n_exp), c)
        out.append((x * (1 - narrow * max(z, 0.0) ** 2), z))
    return out


def outward(obj):
    """Make every face of a closed mesh point outwards."""
    bm = bmesh.new()
    bm.from_mesh(obj.data)
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    bm.to_mesh(obj.data)
    bm.free()
    obj.data.update()
    return obj


def loft(name, stations, mats, x0=0.0, rings=80, seg=32, n_exp=2.4, narrow=0.3, mat_of=None):
    """Closed body through (y, z_top, z_bottom, half-width) stations, centred on x = x0."""
    rows = catmull(stations, rings)
    unit = section(n_exp, narrow, seg)
    verts, faces, midx = [], [], []
    for y, zt, zb, hw in rows:
        zc, hh = 0.5 * (zt + zb), 0.5 * (zt - zb)
        verts += [(x0 + hw * ux, y, zc + hh * uz) for ux, uz in unit]
    for i in range(len(rows) - 1):
        for k in range(seg):
            k2 = (k + 1) % seg
            q = (i * seg + k, i * seg + k2, (i + 1) * seg + k2, (i + 1) * seg + k)
            faces.append(q)
            if mat_of:
                c = np.mean([verts[j] for j in q], axis=0)
                midx.append(mat_of(*c))
    faces += [tuple(range(seg)), tuple((len(rows) - 1) * seg + k for k in range(seg))]
    midx += [0, 0] if mat_of else []
    return outward(mesh_obj(name, verts, faces, mats, sharp_deg=50, mat_idx=midx or None))


def slab(name, le0, le1, chord0, chord1, normal, mat, t0=0.12, t1=0.10):
    """Straight tapered aerofoil from section 0 to section 1. `chord` is a vector LE -> TE."""
    n = Vector(normal).normalized()
    verts, loop_n = [], 0
    for le, ch, t in ((le0, chord0, t0), (le1, chord1, t1)):
        le, ch = Vector(le), Vector(ch)
        loop = naca(t, camber=0.0)
        loop_n = len(loop)
        verts += [le + float(xc) * ch + float(zf) * ch.length * n for xc, zf in loop]
    faces = [(k, (k + 1) % loop_n, loop_n + (k + 1) % loop_n, loop_n + k) for k in range(loop_n)]
    faces += [tuple(range(loop_n)), tuple(loop_n + k for k in range(loop_n))]
    return outward(mesh_obj(name, verts, faces, [mat], sharp_deg=40))


def cobra_skids(m):
    parts = []
    for sx in (-1, 1):
        x = sx * 0.98
        path = catmull([(x, -2.98, -1.10), (x, -2.80, -1.31), (x, -2.52, -1.40), (x, -1.0, -1.40),
                        (x, 0.90, -1.40), (x, 1.06, -1.37)], 30)
        parts.append(tube(f"CobraSkid{sx}", path, 0.05, m["metal"], sides=10))
        for end in (path[0], path[-1]):
            parts.append(uv_sphere(f"CobraSkidCap{sx}{end[1]:.1f}", end, (0.05, 0.05, 0.05), m["metal"], seg=10, rings=6))
    for y in (-1.45, 0.50):
        arch = catmull([(-0.98, y, -1.40), (-0.95, y, -1.18), (-0.70, y, -1.00), (0.0, y, -0.99),
                        (0.70, y, -1.00), (0.95, y, -1.18), (0.98, y, -1.40)], 28)
        parts.append(tube(f"CobraCrossTube{y}", arch, 0.045, m["metal"], sides=10))
    return parts


def cobra_hellfire(m, x, z, y0=-1.0, length=1.63, r=0.089):
    tag = f"{x:.2f}{z:.2f}"
    parts = [tube(f"CobraHellfire{tag}", [(x, y0 + 0.12, z), (x, y0 + length, z)], r, m["missile"], sides=12),
             uv_sphere(f"CobraHellfireNose{tag}", (x, y0 + 0.12, z), (r, 0.16, r), m["seeker"], seg=12, rings=8),
             disc(f"CobraHellfireTail{tag}", (x, y0 + length, z), r, (0, 1, 0), m["missile"], seg=12)]
    parts.append(tube(f"CobraHellfireBand{tag}", [(x, y0 + 0.40, z), (x, y0 + 0.47, z)], r * 1.02, m["band"], sides=12))
    for k in range(4):
        a = math.pi / 4 + k * math.pi / 2
        d = Vector((math.cos(a), 0, math.sin(a)))
        for yc, span, chord in ((y0 + 0.62, 0.07, 0.30), (y0 + length - 0.12, 0.10, 0.16)):
            c = Vector((x, yc, z)) + d * (r + span / 2)
            fin = box(f"CobraHellfireFin{tag}{k}{yc:.2f}", (0, 0, 0), (0.012, chord, span), m["missile"])
            fin.data.transform(Matrix.Translation(c) @ Matrix.Rotation(-a + math.pi / 2, 4, "Y"))
            parts.append(fin)
    return parts


def cobra_rocket_pod(m, sx):
    x, z = sx * COBRA_POD_X, COBRA_POD_Z
    y0, y1 = COBRA_POD_Y
    r = 0.205
    parts = [tube(f"CobraPod{sx}", [(x, y0, z), (x, y1, z)], r, m["pod"], sides=20),
             tube(f"CobraPodRim{sx}", [(x, y0 - 0.02, z), (x, y0 + 0.06, z)], r * 1.03, m["pod"], sides=20),
             disc(f"CobraPodFace{sx}", (x, y0 - 0.02, z), r * 1.03, (0, -1, 0), m["podface"], seg=20)]
    rear = [(x, y1 + t * 0.26, z) for t in np.linspace(0, 1, 5)]
    parts.append(tube(f"CobraPodFairing{sx}", rear, [r * math.sqrt(max(1 - t * t, 0.02)) for t in np.linspace(0, 1, 5)],
                      m["pod"], sides=20))
    holes = [(0.0, 0.0)] + [(0.07 * math.cos(a), 0.07 * math.sin(a)) for a in np.linspace(0, 2 * math.pi, 7)[:-1]]
    holes += [(0.145 * math.cos(a), 0.145 * math.sin(a)) for a in np.linspace(0, 2 * math.pi, 13)[:-1]]
    for i, (hx, hz) in enumerate(holes):
        parts.append(disc(f"CobraPodTube{sx}{i}", (x + hx, y0 - 0.025, z + hz), 0.03, (0, -1, 0), m["hole"], seg=10))
    parts.append(box(f"CobraPylonIn{sx}", (x, -0.15, -0.15), (0.09, 0.9, 0.24), m["paint"]))
    return parts


def cobra_hellfires(m, sx):
    xc = sx * 1.55
    parts = [box(f"CobraPylonOut{sx}", (xc, -0.15, -0.08), (0.09, 0.9, 0.16), m["paint"]),
             box(f"CobraLauncherBeam{sx}", (xc, -0.2, -0.20), (0.36, 1.3, 0.07), m["pod"]),
             box(f"CobraLauncherRail{sx}", (xc, -0.2, -0.37), (0.05, 1.3, 0.30), m["pod"])]
    for dx in (-0.12, 0.12):
        for z in (-0.25, -0.50):
            parts += cobra_hellfire(m, xc + dx, z)
    return parts


def cobra_gun(m):
    parts = [uv_sphere("CobraTurret", (0, -3.46, -0.86), (0.30, 0.31, 0.21), m["paint"], seg=24, rings=12),
             tube("CobraGunBreech", [(0, -3.50, -0.73), (0, -3.98, -0.71)], 0.085, m["gunmetal"], sides=12),
             tube("CobraGunClamp", [(0, -4.70, -0.693), (0, -4.78, -0.692)], 0.07, m["gunmetal"], sides=12)]
    for k in range(3):
        a = math.pi / 2 + k * 2 * math.pi / 3
        dx, dz = 0.045 * math.cos(a), 0.045 * math.sin(a)
        parts.append(tube(f"CobraBarrel{k}", [(dx, -3.95, -0.71 + dz), (dx, COBRA_GUN_TIP[1], COBRA_GUN_TIP[2] + dz)],
                          0.024, m["gunmetal"], sides=8))
    return parts


COBRA_CABIN = (-3.92, -1.15)    # cockpit openings along y: the inner shell and bulkheads span this


def cobra_cockpit(m):
    """Cabin seen through the glazing and from the gunner's seat: inner walls below the glass,
    bulkheads closing off the nose and the bay behind the pilot, a glareshield and panel in
    front of each crewman, seats, and the crew (gunner in front, pilot behind and higher)."""
    rows = [r for r in catmull(COBRA_FUSE, 400) if COBRA_CABIN[0] <= r[0] <= COBRA_CABIN[1]]
    seg = 40
    unit = section(2.4, 0.3, seg)
    def ring(r, k=0.985):   # just inside the skin, so no sight line slips between the two
        return [(k * r[3] * ux, r[0], 0.5 * (r[1] + r[2]) + k * 0.5 * (r[1] - r[2]) * uz) for ux, uz in unit]

    verts, faces = [], []
    for r in rows:
        verts += ring(r)
    for i in range(len(rows) - 1):
        for k in range(seg):
            q = (i * seg + k, (i + 1) * seg + k, (i + 1) * seg + (k + 1) % seg, i * seg + (k + 1) % seg)
            yc = 0.5 * (rows[i][0] + rows[i + 1][0])
            if min(verts[j][2] for j in q) < cobra_glass_floor(yc) + 0.02:   # walls reach the glazing
                faces.append(q)
    parts = [mesh_obj("CobraCabinShell", verts, faces, [m["interior"]])]
    # The front bulkhead closes the whole section: a sight line that misses the windscreen
    # would otherwise run on into the hollow nose, whose skin is invisible from inside.
    front = ring(rows[0], 1.0)
    rear = [p for p in ring(rows[-1]) if p[2] < cobra_glass_floor(rows[-1][0]) + 0.02]
    for name, pts in (("Front", front), ("Rear", rear)):
        parts.append(mesh_obj(f"CobraBulkhead{name}", pts, [tuple(range(len(pts)))], [m["interior"]], smooth=False))

    # Glareshield and instrument panel, one per cockpit, just under the glazing line.
    for name, y in (("Gunner", -3.62), ("Pilot", -2.50)):
        z = cobra_glass_floor(y)
        parts.append(box(f"CobraGlareshield{name}", (0, y, z - 0.02), (0.74, 0.30, 0.05), m["panel"]))
        parts.append(box(f"CobraPanel{name}", (0, y + 0.16, z - 0.20), (0.70, 0.04, 0.34), m["panel"]))
        for dx in (-0.17, 0.17):
            parts.append(box(f"CobraScreen{name}{dx}", (dx, y + 0.135, z - 0.19), (0.2, 0.01, 0.16), m["screen"]))
    for name, y, z in (("Gunner", -2.95, 0.55), ("Pilot", -1.75, 0.70)):
        parts.append(box(f"CobraSeat{name}", (0, y + 0.32, z - 0.12), (0.5, 0.12, 0.75), m["interior"]))
        parts.append(uv_sphere(f"CobraHelmet{name}", (0, y + 0.05, z + 0.12), (0.14, 0.15, 0.15), m["helmet"], seg=16, rings=10))
        parts.append(uv_sphere(f"CobraVisor{name}", (0, y - 0.04, z + 0.11), (0.12, 0.08, 0.07), m["seeker"], seg=12, rings=6))
        parts.append(uv_sphere(f"CobraTorso{name}", (0, y + 0.12, z - 0.22), (0.21, 0.15, 0.24), m["flightsuit"], seg=14, rings=8))
    return parts


def cobra_frames(m):
    """Canopy frame bars: windscreen arch, the bar between the cockpits, and the rear arch."""
    rows = catmull(COBRA_FUSE, 400)
    unit = section(2.4, 0.3, 64)
    bars = []
    for name, y in (("Windscreen", -3.82), ("Mid", -2.75), ("Rear", -1.20)):
        r = rows[int(np.argmin(np.abs(rows[:, 0] - y)))]
        zc, hh = 0.5 * (r[1] + r[2]), 0.5 * (r[1] - r[2])
        floor = cobra_glass_floor(y)
        pts = [(1.01 * r[3] * ux, y, zc + 1.01 * hh * uz) for ux, uz in unit if zc + hh * uz > floor]
        pts.sort(key=lambda p: math.atan2(p[0], p[2] - zc))
        bars.append(tube(f"CobraFrame{name}", pts, 0.016, m["frame"], sides=8))
    for sx in (-1, 1):   # sill along the bottom of the glazing
        sill = []
        for y in np.linspace(-3.9, -1.15, 24):
            r = rows[int(np.argmin(np.abs(rows[:, 0] - y)))]
            zc, hh = 0.5 * (r[1] + r[2]), 0.5 * (r[1] - r[2])
            z = cobra_glass_floor(y)
            u = min(max((z - zc) / hh, -1.0), 1.0)
            x = r[3] * (1 - abs(u) ** 2.4) ** (1 / 2.4) * (1 - 0.3 * max(u, 0.0) ** 2)   # inverse of section()
            sill.append((sx * 1.01 * x, y, z))
        bars.append(tube(f"CobraSill{sx}", sill, 0.022, m["frame"], sides=6))
    return bars


def cobra_main_rotor(m):
    """Rotor head and blades in hub space (origin at the hub). The rotor turns anticlockwise seen
    from above, so the blade on +X moves aft: its leading edge faces +Y."""
    parts = [box("CobraYoke", (0, 0, 0), (1.25, 0.30, 0.16), m["hub"]),
             tube("CobraHubCap", [(0, 0, -0.08), (0, 0, 0.16)], 0.14, m["hub"], sides=12)]
    blade = slab("CobraBladeA", (0.72, 0.19, 0.0), (COBRA_ROTOR_R, 0.19, 0.0),
                 (0, -0.75, 0), (0, -0.75, 0), (0, 0, 1), m["blade"], t0=0.10, t1=0.09)
    blade.data.transform(Matrix.Rotation(math.radians(-1.5), 4, "Y"))      # coning: tips rise
    grip = tube("CobraGripA", [(0.40, 0, 0), (0.85, 0, 0)], 0.085, m["hub"], sides=10)
    tip = box("CobraTipA", (COBRA_ROTOR_R - 0.15, -0.185, 0.0), (0.3, 0.77, 0.075), m["tipcap"])
    tip.data.transform(Matrix.Rotation(math.radians(-1.5), 4, "Y"))
    for o in (blade, grip, tip):
        twin = o.copy()
        twin.data = o.data.copy()
        twin.data.transform(Matrix.Rotation(math.pi, 4, "Z"))
        twin.name = o.name[:-1] + "B"
        link(twin)
        parts += [o, twin]
    hub = link(bpy.data.objects.new("MainRotor", None))
    hub.location = COBRA_HUB
    for p in parts:
        p.parent = hub
    return hub


def cobra_tail_rotor(m):
    """Two blades in hub space, spinning about local X."""
    parts = [tube("CobraTailShaft", [(0.45, 0, 0), (-0.12, 0, 0)], 0.05, m["hub"], sides=10),
             tube("CobraTailHub", [(0.06, 0, 0), (-0.10, 0, 0)], 0.08, m["hub"], sides=10)]
    blade = slab("CobraTailBladeA", (0, 0.08, 0.14), (0, 0.08, COBRA_TAIL_R), (0, -0.27, 0), (0, -0.27, 0),
                 (1, 0, 0), m["blade"], t0=0.10, t1=0.09)
    tip = box("CobraTailTipA", (0, -0.055, COBRA_TAIL_R - 0.08), (0.03, 0.27, 0.16), m["tipcap"])
    for o in (blade, tip):
        twin = o.copy()
        twin.data = o.data.copy()
        twin.data.transform(Matrix.Rotation(math.pi, 4, "X"))
        twin.name = o.name[:-1] + "B"
        link(twin)
        parts += [o, twin]
    hub = link(bpy.data.objects.new("TailRotor", None))
    hub.location = COBRA_TAIL_HUB
    for p in parts:
        p.parent = hub
    return hub


def cobra_body(m):
    glass_box = (-3.95, -1.15)

    def fuse_mat(x, y, z):
        return 1 if glass_box[0] < y < glass_box[1] and z > cobra_glass_floor(y) else 0

    parts = [loft("CobraFuselage", COBRA_FUSE, [m["paint"], m["glass"]], rings=140, seg=40, mat_of=fuse_mat),
             loft("CobraDoghouse", COBRA_DOGHOUSE, [m["paint"]], rings=40, seg=28, n_exp=3.0, narrow=0.35)]
    for sx in (-1, 1):
        nx = sx * COBRA_NACELLE_X
        parts.append(loft(f"CobraNacelle{sx}", COBRA_NACELLE, [m["paint"]], x0=nx, rings=40, seg=24, n_exp=2.2, narrow=0.1))
        # Oval exhaust: a dark rim, with the darker outlet standing just proud of its rear face.
        parts.append(loft(f"CobraExhaust{sx}", COBRA_EXHAUST, [m["exhaust"]], x0=nx, rings=4, seg=24, n_exp=2.2, narrow=0.0))
        parts.append(loft(f"CobraExhaustHole{sx}", COBRA_EXHAUST_HOLE, [m["hole"]], x0=nx, rings=3, seg=24, n_exp=2.2, narrow=0.0))
        parts.append(slab(f"CobraStubWing{sx}", (sx * 0.45, -0.62, 0.09), (sx * 1.66, -0.55, 0.05),
                          (0, 1.22, 0), (0, 1.08, 0), (0, 0, 1), m["paint"], t0=0.15, t1=0.13))
        parts.append(slab(f"CobraElevator{sx}", (sx * 0.2, 5.72, -0.24), (sx * 1.02, 5.86, -0.24),
                          (0, 0.68, 0), (0, 0.52, 0), (0, 0, 1), m["paint"], t0=0.12, t1=0.10))
        parts += cobra_rocket_pod(m, sx)
        parts += cobra_hellfires(m, sx)
    # Swept fin, its root buried in the boom; the tail rotor sits on its starboard face.
    parts.append(slab("CobraFin", (0, 6.70, -0.05), (0, 8.28, 1.12), (0, 1.22, -0.38), (0, 0.40, -0.02),
                      (1, 0, 0), m["paint"], t0=0.13, t1=0.10))
    parts.append(slab("CobraVentralFin", (0, 7.35, -0.45), (0, 7.55, -0.70), (0, 0.6, 0.12), (0, 0.32, 0.08),
                      (1, 0, 0), m["paint"], t0=0.10, t1=0.08))
    parts.append(uv_sphere("CobraTailGearbox", (-0.07, 8.55, 1.06), (0.12, 0.22, 0.14), m["paint"], seg=14, rings=8))
    parts.append(tube("CobraTailSkid", [(0, 7.55, -0.58), (0, 7.95, -0.86)], 0.025, m["metal"], sides=6))
    parts.append(tube("CobraMast", [(0, 0, 1.50), (0, 0, COBRA_HUB[2] - 0.05)], 0.10, m["hub"], sides=12))
    parts.append(tube("CobraSwashplate", [(0, 0, 1.86), (0, 0, 1.94)], 0.26, m["hub"], sides=16))
    for k in range(2):
        a = k * math.pi
        parts.append(tube(f"CobraPitchLink{k}", [(0.22 * math.cos(a), 0.22 * math.sin(a), 1.94),
                                                 (0.55 * math.cos(a), 0.18 * math.sin(a) + 0.12, COBRA_HUB[2] - 0.02)],
                          0.018, m["hub"], sides=6))
    # Wire cutters above and below, red beacon.
    parts += _cone("CobraWireCutterTop", (0, -1.24, 1.06), (0, -1.70, 1.56), 0.05, m["metal"], sides=6)
    parts += _cone("CobraWireCutterLow", (0, -2.58, -1.02), (0, -3.00, -1.32), 0.04, m["metal"], sides=6)
    parts.append(tube("CobraBeacon", [(0, -0.55, 1.55), (0, -0.55, 1.66)], 0.06, m["beacon"], sides=10))
    parts += cobra_gun(m)
    parts += cobra_skids(m)
    parts += cobra_cockpit(m)
    parts += cobra_frames(m)
    return parent_all("CobraBody", parts)


def cobra():
    m = {"paint": material("CobraPaint", "#5d6441", rough=0.6),
         "glass": material("CobraGlass", "#24343c", rough=0.04, alpha=0.38, double=True),
         "frame": material("CobraFrame", "#41462f", rough=0.6),
         "interior": material("CobraInterior", "#3a3e3b", rough=0.8, double=True),
         "panel": material("CobraPanelPaint", "#1d201f", rough=0.7),
         "screen": material("CobraScreen", "#3dff8a", emit=0.6),
         "helmet": material("CobraHelmet", "#6a6a58", rough=0.5),
         "flightsuit": material("CobraFlightSuit", "#59614a", rough=0.85),
         "metal": material("CobraMetal", "#7a7f82", rough=0.45, metal=0.6),
         "hub": material("CobraHub", "#3d4144", rough=0.45, metal=0.7),
         "gunmetal": material("CobraGunmetal", "#2f3133", rough=0.35, metal=0.8),
         "blade": material("CobraBlade", "#34383b", rough=0.55),
         "tipcap": material("CobraTipCap", "#d9d6cc", rough=0.5),
         "exhaust": material("CobraExhaust", "#3a3532", rough=0.6, metal=0.5),
         "hole": material("CobraHole", "#0d0d0e", rough=0.9),
         "pod": material("CobraPod", "#3f4330", rough=0.6),
         "podface": material("CobraPodFace", "#2f3225", rough=0.7),
         "missile": material("CobraMissile", "#646a4a", rough=0.5),
         "band": material("CobraBand", "#c9a438", rough=0.5),
         "seeker": material("CobraSeeker", "#121518", rough=0.08, coat=0.6),
         "beacon": material("CobraBeacon", "#ff2a1a", emit=2.0),
         "blur": material("CobraRotorBlur", "#2c2f31", rough=0.6, alpha=0.10, double=True)}
    body = cobra_body(m)
    main_rotor = cobra_main_rotor(m)
    tail_rotor = cobra_tail_rotor(m)
    blur = disc("MainRotorBlur", COBRA_HUB, COBRA_ROTOR_R, (0, 0, 1), m["blur"], seg=64, up=(0, 1, 0))
    tail_blur = disc("TailRotorBlur", COBRA_TAIL_HUB, COBRA_TAIL_R, (1, 0, 0), m["blur"], seg=32)
    empties = []
    for name, loc in (("GunMuzzle", COBRA_GUN_TIP),
                      ("RocketL", (COBRA_POD_X, COBRA_POD_Y[0] - 0.03, COBRA_POD_Z)),
                      ("RocketR", (-COBRA_POD_X, COBRA_POD_Y[0] - 0.03, COBRA_POD_Z))):
        e = link(bpy.data.objects.new(name, None))
        e.location = loc
        empties.append(e)
    root = link(bpy.data.objects.new("Cobra", None))
    for o in [body, main_rotor, tail_rotor, blur, tail_blur] + empties:
        o.parent = root
    return root


# ---------------------------------------------------------------- props

def conifer(m):
    parts = [tube("ConiferTrunk", [(0, 0, -0.5), (0, 0, 3.2)], 0.35, m["bark"], sides=6)]
    for i, (z0, h, r) in enumerate([(2.0, 6.5, 3.3), (5.0, 6.0, 2.6), (8.0, 6.0, 1.8)]):
        seg = 9
        v = [(r * math.cos(2 * math.pi * k / seg + i), r * math.sin(2 * math.pi * k / seg + i), z0) for k in range(seg)]
        v.append((0, 0, z0 + h))
        v.append((0, 0, z0 + 0.6))
        f = [(k, (k + 1) % seg, seg) for k in range(seg)] + [((k + 1) % seg, k, seg + 1) for k in range(seg)]
        parts.append(mesh_obj(f"ConiferCone{i}", v, f, [m["needles"]], sharp_deg=50))
    return join("Conifer", parts)


def broadleaf(m):
    rng = np.random.default_rng(4)
    parts = [tube("BroadTrunk", [(0, 0, -0.5), (0, 0, 4.5)], 0.42, m["bark"], sides=6)]
    for i, (c, r) in enumerate([((0, 0, 7.6), 4.4), ((1.6, 0.8, 6.4), 3.0), ((-1.4, -1.0, 6.8), 3.1)]):
        bm = bmesh.new()
        bmesh.ops.create_icosphere(bm, subdivisions=2, radius=r)
        for v in bm.verts:
            v.co *= 1 + rng.uniform(-0.12, 0.12)
            v.co.z *= 0.85
            v.co += Vector(c)
        me = bpy.data.meshes.new(f"Crown{i}")
        bm.to_mesh(me)
        bm.free()
        me.materials.append(m["leaves"])
        me.shade_smooth()
        parts.append(link(bpy.data.objects.new(f"Crown{i}", me)))
    return join("Broadleaf", parts)


def broadleaf_low(m):
    """Low-detail broadleaf (about 90 triangles) for ?quality=low."""
    rng = np.random.default_rng(4)
    trunk = tube("BroadLowTrunk", [(0, 0, -0.5), (0, 0, 4.5)], 0.42, m["bark"], sides=4)
    bm = bmesh.new()
    bmesh.ops.create_icosphere(bm, subdivisions=2, radius=5.0)
    for v in bm.verts:
        v.co *= 1 + rng.uniform(-0.1, 0.1)
        v.co.z *= 0.85
        v.co += Vector((0, 0, 7.4))
    me = bpy.data.meshes.new("CrownLow")
    bm.to_mesh(me)
    bm.free()
    me.materials.append(m["leaves"])
    me.shade_smooth()
    return join("BroadleafLow", [trunk, link(bpy.data.objects.new("CrownLow", me))])


def house(m):
    walls = box("HouseWalls", (0, 0, 2.0), (6.0, 9.0, 5.0), m["walls"])
    v = [(-3.6, -4.9, 4.4), (3.6, -4.9, 4.4), (0, -4.9, 7.2), (-3.6, 4.9, 4.4), (3.6, 4.9, 4.4), (0, 4.9, 7.2)]
    f = [(0, 2, 5, 3), (2, 1, 4, 5), (0, 1, 2), (3, 5, 4), (0, 3, 4, 1)]
    roof = mesh_obj("HouseRoof", v, f, [m["roof"]], smooth=False)
    gable_v = [(-3.0, -4.5, 4.5), (3.0, -4.5, 4.5), (0, -4.5, 6.6), (-3.0, 4.5, 4.5), (3.0, 4.5, 4.5), (0, 4.5, 6.6)]
    gables = mesh_obj("HouseGables", gable_v, [(0, 1, 2), (3, 5, 4)], [m["walls"]], smooth=False)
    chimney = box("HouseChimney", (1.6, 2.5, 6.9), (0.7, 0.7, 2.0), m["brick"])
    return join("House", [walls, roof, gables, chimney])


# ---------------------------------------------------------------- poses

C = np.array([[1, 0, 0], [0, 0, 1], [0, -1, 0]], float)   # Blender -> three


def plane_basis(heading, pitch, bank):
    """Three.js-space forward, up, right for heading/pitch/bank in degrees."""
    ps, th, ph = (math.radians(a) for a in (heading, pitch, bank))
    f = np.array([math.sin(ps) * math.cos(th), math.sin(th), -math.cos(ps) * math.cos(th)])
    u0 = np.array([-math.sin(ps) * math.sin(th), math.cos(th), math.cos(ps) * math.sin(th)])
    r0 = np.cross(f, u0)
    u = u0 * math.cos(ph) + r0 * math.sin(ph)
    r = r0 * math.cos(ph) - u0 * math.sin(ph)
    return f, u, r


def three_pos(p):
    return np.array([p[0], p[2], -p[1]], float)


def look_matrix(eye, target, up=(0, 1, 0)):
    z = eye - target
    z /= np.linalg.norm(z)
    x = np.cross(up, z)
    x /= np.linalg.norm(x)
    y = np.cross(z, x)
    return np.column_stack([x, y, z])


def camera_pose(view, pose):
    """Mirror of src/views.js for the two target views. Returns (rotation, position) in three space."""
    P = three_pos(pose["pos"])
    f, u, r = plane_basis(pose["heading"], pose["pitch"], pose["bank"])
    if view == "chase":
        ff = np.array([f[0], 0.0, f[2]])
        ff /= np.linalg.norm(ff)
        eye = P - ff * 20.0 + np.array([0, 5.0, 0])
        target = P + ff * 30.0 + np.array([0, 1.0, 0])
        return look_matrix(eye, target), eye
    if view == "cockpit":
        Rp = np.column_stack([-r, u, f])                 # local x = left, y = up, z = forward
        eye_local = C @ np.array(EYE)
        eye = P + Rp @ eye_local
        pitch = math.radians(COCKPIT_PITCH)
        # camera looks along local +Z of the aeroplane, tilted down
        back = -(f * math.cos(pitch) + u * math.sin(pitch))
        up = u * math.cos(pitch) - f * math.sin(pitch)
        right = np.cross(up, back)
        return np.column_stack([right, up, back]), eye
    if view == "side":                                   # views.js view 3, from the left
        ff = np.array([f[0], 0.0, f[2]])
        ff /= np.linalg.norm(ff)
        right = np.cross(ff, np.array([0, 1.0, 0]))
        right /= np.linalg.norm(right)
        eye = P - right * 24.0 + np.array([0, 2.0, 0]) - ff * 2.0
        return look_matrix(eye, P), eye
    raise ValueError(view)


def to_blender_object(R_three, p_three, is_camera):
    Ci = C.T
    R = Ci @ R_three if is_camera else Ci @ R_three @ C
    M = Matrix(((R[0, 0], R[0, 1], R[0, 2], 0), (R[1, 0], R[1, 1], R[1, 2], 0),
                (R[2, 0], R[2, 1], R[2, 2], 0), (0, 0, 0, 1)))
    M.translation = Vector(Ci @ p_three)
    return M


def plane_rotation(pose):
    f, u, r = plane_basis(pose["heading"], pose["pitch"], pose["bank"])
    return np.column_stack([-r, u, f])


# ---------------------------------------------------------------- scene

def terrain_objects(mat):
    h = np.fromfile(os.path.join(ASSETS, "terrain", "height.bin"), np.float32).reshape(T.HN, T.HN)
    n = T.HN
    xs = np.linspace(-T.WORLD / 2, T.WORLD / 2, n)
    X, Y = np.meshgrid(xs, xs)
    verts = np.column_stack([X.ravel(), Y.ravel(), h.ravel()])
    i, j = np.meshgrid(np.arange(n - 1), np.arange(n - 1))
    a = (j * n + i).ravel()
    faces = np.column_stack([a, a + 1, a + n + 1, a + n])
    me = bpy.data.meshes.new("Terrain")
    me.vertices.add(len(verts))
    me.vertices.foreach_set("co", verts.astype(np.float32).ravel())
    me.loops.add(faces.size)
    me.loops.foreach_set("vertex_index", faces.astype(np.int32).ravel())
    me.polygons.add(len(faces))
    me.polygons.foreach_set("loop_start", (np.arange(len(faces)) * 4).astype(np.int32))
    uv = np.column_stack([(X.ravel() + T.WORLD / 2) / T.WORLD, (Y.ravel() + T.WORLD / 2) / T.WORLD])
    layer = me.uv_layers.new(name="UVMap")
    layer.data.foreach_set("uv", uv[faces.ravel()].astype(np.float32).ravel())
    me.update()
    me.validate()
    me.shade_smooth()
    me.materials.append(mat)
    objs = []
    for ta in (-1, 0, 1):
        for tb in (-1, 0, 1):
            o = link(bpy.data.objects.new(f"Terrain{ta}{tb}", me))
            o.location = (ta * T.WORLD, tb * T.WORLD, 0)
            o.scale = (-1 if ta else 1, -1 if tb else 1, 1)
            objs.append(o)
    return objs


def terrain_material():
    m = bpy.data.materials.new("Terrain")
    m.use_nodes = True
    nt = m.node_tree
    b = nt.nodes["Principled BSDF"]
    b.inputs["Roughness"].default_value = 0.95
    col = nt.nodes.new("ShaderNodeTexImage")
    col.image = bpy.data.images.load(os.path.join(ASSETS, "terrain", "color.png"))
    col.extension = "MIRROR"
    det = nt.nodes.new("ShaderNodeTexImage")
    det.image = bpy.data.images.load(os.path.join(ASSETS, "terrain", "detail.png"))
    det.image.colorspace_settings.name = "Non-Color"
    uv = nt.nodes.new("ShaderNodeUVMap")
    scale = nt.nodes.new("ShaderNodeVectorMath")
    scale.operation = "SCALE"
    scale.inputs["Scale"].default_value = T.WORLD / 64.0
    nt.links.new(uv.outputs["UV"], scale.inputs[0])
    nt.links.new(scale.outputs["Vector"], det.inputs["Vector"])
    # base * (0.7 + 0.6 * detail), identical to the game shader
    mul = nt.nodes.new("ShaderNodeMath")
    mul.operation = "MULTIPLY_ADD"
    mul.inputs[1].default_value = 0.6
    mul.inputs[2].default_value = 0.7
    nt.links.new(det.outputs["Color"], mul.inputs[0])
    mix = nt.nodes.new("ShaderNodeMix")
    mix.data_type = "RGBA"
    mix.blend_type = "MULTIPLY"
    mix.inputs["Factor"].default_value = 1.0
    nt.links.new(col.outputs["Color"], mix.inputs["A"])
    nt.links.new(mul.outputs["Value"], mix.inputs["B"])
    nt.links.new(mix.outputs["Result"], b.inputs["Base Color"])
    return m


def scatter_mesh(name, proto, rows, tint_material_names):
    """Merge many transformed copies of a prototype mesh, with a per-copy tint colour attribute."""
    me0 = proto.data
    me0.calc_loop_triangles()
    v0 = np.zeros(len(me0.vertices) * 3, np.float32)
    me0.vertices.foreach_get("co", v0)
    v0 = v0.reshape(-1, 3)
    tris = np.zeros(len(me0.loop_triangles) * 3, np.int32)
    me0.loop_triangles.foreach_get("vertices", tris)
    tris = tris.reshape(-1, 3)
    tmat = np.zeros(len(me0.loop_triangles), np.int32)
    me0.loop_triangles.foreach_get("material_index", tmat)
    n = len(rows)
    x, y, z, s, rot = rows[:, 0], rows[:, 1], rows[:, 2], rows[:, 3], rows[:, 4]
    c, sn = np.cos(rot), np.sin(rot)
    vx = v0[None, :, 0] * c[:, None] - v0[None, :, 1] * sn[:, None]
    vy = v0[None, :, 0] * sn[:, None] + v0[None, :, 1] * c[:, None]
    verts = np.stack([vx * s[:, None] + x[:, None], vy * s[:, None] + y[:, None],
                      v0[None, :, 2] * s[:, None] + z[:, None]], -1).reshape(-1, 3)
    faces = (tris[None] + (np.arange(n) * len(v0))[:, None, None]).reshape(-1, 3)
    me = bpy.data.meshes.new(name)
    me.vertices.add(len(verts))
    me.vertices.foreach_set("co", verts.astype(np.float32).ravel())
    me.loops.add(faces.size)
    me.loops.foreach_set("vertex_index", faces.astype(np.int32).ravel())
    me.polygons.add(len(faces))
    me.polygons.foreach_set("loop_start", (np.arange(len(faces)) * 3).astype(np.int32))
    me.update()
    for mat in me0.materials:
        me.materials.append(mat)
    me.polygons.foreach_set("material_index", np.tile(tmat, n))
    tint = np.repeat(rows[:, 5:8], len(v0), axis=0)
    attr = me.color_attributes.new("tint", "FLOAT_COLOR", "POINT")
    attr.data.foreach_set("color", np.column_stack([tint, np.ones(len(tint))]).astype(np.float32).ravel())
    me.shade_smooth()
    me.validate()
    return link(bpy.data.objects.new(name, me))


def sky_world():
    w = bpy.data.worlds.new("Sky")
    bpy.context.scene.world = w
    w.use_nodes = True
    nt = w.node_tree
    nodes, links = nt.nodes, nt.links
    for nd in list(nodes):
        nodes.remove(nd)

    def node(kind, **props):
        nd = nodes.new(kind)
        for k, v in props.items():
            setattr(nd, k, v)
        return nd

    def math_node(op, a=None, b=None, va=None, vb=None):
        nd = node("ShaderNodeMath", operation=op)
        if a is not None:
            links.new(a, nd.inputs[0])
        elif va is not None:
            nd.inputs[0].default_value = va
        if b is not None:
            links.new(b, nd.inputs[1])
        elif vb is not None:
            nd.inputs[1].default_value = vb
        return nd.outputs[0]

    def mix_rgb(fac, a, b, blend="MIX"):
        nd = node("ShaderNodeMix", data_type="RGBA", blend_type=blend)
        if isinstance(fac, float):
            nd.inputs["Factor"].default_value = fac
        else:
            links.new(fac, nd.inputs["Factor"])
        for sock, val in (("A", a), ("B", b)):
            if isinstance(val, tuple):
                nd.inputs[sock].default_value = (*val, 1.0)
            else:
                links.new(val, nd.inputs[sock])
        return nd.outputs["Result"]

    tc = node("ShaderNodeTexCoord")
    sep = node("ShaderNodeSeparateXYZ")
    links.new(tc.outputs["Generated"], sep.inputs[0])
    dz = sep.outputs["Z"]
    up = math_node("POWER", math_node("MAXIMUM", dz, vb=0.0), vb=0.42)
    sky = mix_rgb(up, tuple(c * SKY_SCALE for c in HORIZON), tuple(c * SKY_SCALE for c in ZENITH))
    below = math_node("MINIMUM", math_node("MULTIPLY", math_node("MAXIMUM", math_node("MULTIPLY", dz, vb=-1.0), vb=0.0), vb=6.0), vb=1.0)
    sky = mix_rgb(below, sky, tuple(c * SKY_SCALE * 0.82 for c in HORIZON))

    # Warm glow around the sun.
    sun = sun_dir_blender()
    dot = node("ShaderNodeVectorMath", operation="DOT_PRODUCT")
    links.new(tc.outputs["Generated"], dot.inputs[0])
    dot.inputs[1].default_value = sun
    glow = math_node("POWER", math_node("MAXIMUM", dot.outputs["Value"], vb=0.0), vb=24.0)
    glow_col = mix_rgb(1.0, (0, 0, 0), (1.0, 0.85, 0.6))
    glow_add = node("ShaderNodeMix", data_type="RGBA", blend_type="ADD")
    links.new(glow, glow_add.inputs["Factor"])
    links.new(sky, glow_add.inputs["A"])
    links.new(glow_col, glow_add.inputs["B"])
    sky = glow_add.outputs["Result"]

    # Fair-weather cumulus on a plane 2.5 units above the viewer.
    inv = math_node("DIVIDE", va=1.0, b=math_node("MAXIMUM", dz, vb=0.02))
    px = math_node("MULTIPLY", sep.outputs["X"], inv)
    py = math_node("MULTIPLY", sep.outputs["Y"], inv)
    comb = node("ShaderNodeCombineXYZ")
    links.new(px, comb.inputs["X"])
    links.new(py, comb.inputs["Y"])
    noise = node("ShaderNodeTexNoise", noise_dimensions="3D")
    noise.inputs["Scale"].default_value = 0.55
    noise.inputs["Detail"].default_value = 7.0
    noise.inputs["Roughness"].default_value = 0.58
    links.new(comb.outputs["Vector"], noise.inputs["Vector"])
    ramp = node("ShaderNodeValToRGB")
    ramp.color_ramp.elements[0].position = 0.56
    ramp.color_ramp.elements[1].position = 0.72
    links.new(noise.outputs["Fac"], ramp.inputs["Fac"])
    fade = math_node("MULTIPLY", ramp.outputs["Color"],
                     math_node("MINIMUM", math_node("MULTIPLY", math_node("SUBTRACT", dz, vb=0.03), vb=5.0), vb=1.0))
    fade = math_node("MAXIMUM", fade, vb=0.0)
    shade = mix_rgb(noise.outputs["Fac"], (0.78, 0.80, 0.86), (1.25, 1.22, 1.18))
    cloud = mix_rgb(1.0, (0, 0, 0), shade)
    cloud_scaled = node("ShaderNodeMix", data_type="RGBA", blend_type="MULTIPLY")
    cloud_scaled.inputs["Factor"].default_value = 1.0
    links.new(cloud, cloud_scaled.inputs["A"])
    cloud_scaled.inputs["B"].default_value = (SKY_SCALE * 1.15,) * 3 + (1.0,)
    sky = mix_rgb(fade, sky, cloud_scaled.outputs["Result"])

    bg = node("ShaderNodeBackground")
    links.new(sky, bg.inputs["Color"])
    out = node("ShaderNodeOutputWorld")
    links.new(bg.outputs["Background"], out.inputs["Surface"])
    return w


def sun_dir_blender():
    az, el = math.radians(SUN_AZ), math.radians(SUN_EL)
    return (math.sin(az) * math.cos(el), math.cos(az) * math.cos(el), math.sin(el))


def add_fog(mat):
    """Mix every surface with the horizon colour by 1 - exp(-sigma * distance), as the game does."""
    nt = mat.node_tree
    out = next(n for n in nt.nodes if n.type == "OUTPUT_MATERIAL")
    src = out.inputs["Surface"].links[0].from_socket
    cam = nt.nodes.new("ShaderNodeCameraData")
    m1 = nt.nodes.new("ShaderNodeMath")
    m1.operation = "MULTIPLY"
    m1.inputs[1].default_value = -FOG_SIGMA
    nt.links.new(cam.outputs["View Distance"], m1.inputs[0])
    ex = nt.nodes.new("ShaderNodeMath")
    ex.operation = "EXPONENT"
    nt.links.new(m1.outputs[0], ex.inputs[0])
    fac = nt.nodes.new("ShaderNodeMath")
    fac.operation = "SUBTRACT"
    fac.inputs[0].default_value = 1.0
    nt.links.new(ex.outputs[0], fac.inputs[1])
    em = nt.nodes.new("ShaderNodeEmission")
    em.inputs["Color"].default_value = (*[c * SKY_SCALE for c in HORIZON], 1.0)
    mix = nt.nodes.new("ShaderNodeMixShader")
    nt.links.new(fac.outputs[0], mix.inputs[0])
    nt.links.new(src, mix.inputs[1])
    nt.links.new(em.outputs[0], mix.inputs[2])
    nt.links.new(mix.outputs[0], out.inputs["Surface"])


def export_glb(path, objs):
    bpy.ops.object.select_all(action="DESELECT")
    for o in objs:
        o.select_set(True)
        for c in o.children_recursive:
            c.select_set(True)
    bpy.ops.export_scene.gltf(filepath=path, export_format="GLB", use_selection=True,
                              export_apply=True, export_yup=True, export_extras=False)


def render_settings(scene):
    scene.render.engine = "BLENDER_EEVEE"
    scene.render.resolution_x, scene.render.resolution_y = RES
    scene.render.resolution_percentage = 50 if QUICK else 100
    scene.eevee.taa_render_samples = 16 if QUICK else 64
    scene.view_settings.view_transform = "Khronos PBR Neutral"
    scene.view_settings.look = "None"
    scene.view_settings.exposure = 0.0
    scene.render.image_settings.file_format = "PNG"
    scene.render.film_transparent = False


def set_camera(cam, view, pose, fov):
    R, p = camera_pose(view, pose)
    cam.matrix_world = to_blender_object(R, p, True)
    cam.data.sensor_fit = "VERTICAL"
    cam.data.angle_y = math.radians(fov)
    cam.data.clip_start = 0.05 if view == "cockpit" else 0.5
    cam.data.clip_end = 30000


def main():
    bpy.ops.wm.read_factory_settings(use_empty=True)
    os.makedirs(os.path.join(ASSETS, "models"), exist_ok=True)
    os.makedirs(DREAM, exist_ok=True)

    plane, plane_mats = aeroplane()
    if not ONLY:
        export_glb(os.path.join(ASSETS, "models", "plane.glb"), [plane])

    shared = {"eyewhite": material("EyeWhite", "#ffffff", rough=0.15, coat=0.5),
              "pupil": material("Pupil", "#101014", rough=0.1, coat=0.8),
              "string": material("String", "#f4f1ea", rough=0.8)}
    balloons, hit = {}, {}
    for i, (name, spec) in enumerate(ANIMALS.items()):
        root, spheres = balloon(name, spec, shared)
        root.location = (i * 30.0, 0, 0)
        balloons[name] = root
        hit[name] = spheres
    for root in balloons.values():
        root.location = (0, 0, 0)
    if not ONLY:
        export_glb(os.path.join(ASSETS, "models", "balloons.glb"), list(balloons.values()))
    drag = dragon(shared)
    if not COBRA_ONLY:
        export_glb(os.path.join(ASSETS, "models", "dragon.glb"), [drag])
    heli = cobra()
    if not DRAGON_ONLY:
        export_glb(os.path.join(ASSETS, "models", "cobra.glb"), [heli])

    pm = {"bark": material("Bark", "#5b4330", rough=0.9),
          "needles": material("Needles", "#2f5a2c", rough=0.85, vcol="tint"),
          "leaves": material("Leaves", "#4f7f34", rough=0.8, vcol="tint"),
          "walls": material("Walls", "#ece4d2", rough=0.85),
          "roof": material("Roof", "#b8503a", rough=0.75, vcol="tint"),
          "brick": material("Brick", "#8a4a36", rough=0.9)}
    props = [conifer(pm), broadleaf(pm), house(pm), broadleaf_low(pm)]
    if not ONLY:
        export_glb(os.path.join(ASSETS, "models", "props.glb"), props)

    # ---- world description shared with the game
    pose_chase = {"pos": (-560.0, -1900.0, 330.0), "heading": 14.0, "pitch": 2.0, "bank": 14.0}
    pose_cockpit = {"pos": (420.0, -900.0, 442.0), "heading": 20.0, "pitch": 3.0, "bank": -10.0}

    def ahead(pose, dist, lateral, dz):
        f, u, r = plane_basis(pose["heading"], 0, 0)
        p = three_pos(pose["pos"]) + f * dist + r * lateral + np.array([0, dz, 0])
        return [float(p[0]), float(-p[2]), float(p[1])]

    # Hand-placed targets: the first four sit in the two reference views.
    h_grid = np.fromfile(os.path.join(ASSETS, "terrain", "height.bin"), np.float32).reshape(T.HN, T.HN)

    def above_ground(x, y, agl):
        return [x, y, float(T.sample_grid(h_grid, np.array([x]), np.array([y]))[0]) + agl]

    placed = [  # (id, model, position, yaw)
        ("Pig", "Pig", ahead(pose_chase, 120, -34, 6), 70.0),
        ("Elephant", "Elephant", ahead(pose_chase, 300, 75, 35), -50.0),
        ("Duck", "Duck", ahead(pose_chase, 560, -120, 10), 110.0),
        ("Bear", "Bear", ahead(pose_cockpit, 170, 0, 9), 160.0),
        ("Cat", "Cat", [900.0, 300.0, 330.0], 20.0),
        ("Frog", "Frog", [-1300.0, -300.0, 260.0], -120.0),
        ("Bunny", "Bunny", [100.0, 1600.0, 420.0], 200.0),
    ]
    for ident, model, x, y, agl, yaw_deg in (
        ("Giraffe", "Giraffe", -200, -900, 220, 30), ("Penguin", "Penguin", 1300, -1200, 260, -60),
        ("Octopus", "Octopus", 300, 300, 300, 140), ("Whale", "Whale", 700, 1000, 350, 80),
        ("Lion", "Lion", -1500, -1700, 240, 200), ("Dinosaur", "Dinosaur", 1800, 200, 380, -30),
        ("Turtle", "Turtle", -900, 600, 260, 100), ("Pig2", "Pig", 2200, -2400, 250, 10),
        ("Duck2", "Duck", -2300, 500, 280, 60), ("Elephant2", "Elephant", -400, 2300, 300, 170),
        ("Cat2", "Cat", 1400, -2900, 230, 250), ("Whale2", "Whale", -2600, -2600, 320, 300),
        ("Octopus2", "Octopus", 2600, 1500, 400, 20), ("Penguin2", "Penguin", -1800, 2000, 300, 90),
        ("Giraffe2", "Giraffe", 900, -3300, 230, 0),
    ):
        placed.append((ident, model, above_ground(float(x), float(y), agl), float(yaw_deg)))
    world = {
        "sun": {"azimuth": SUN_AZ, "elevation": SUN_EL, "strength": SUN_STRENGTH,
                "dirThree": [float(v) for v in three_pos(sun_dir_blender())]},
        "fog": {"sigma": FOG_SIGMA, "color": [c * SKY_SCALE for c in HORIZON]},
        "eye": [float(v) for v in C @ np.array(EYE)],
        "cockpitPitch": COCKPIT_PITCH, "fov": {"chase": FOV_CHASE, "cockpit": FOV_COCKPIT},
        "balloons": [{"name": ident, "model": model, "pos": [float(v) for v in pos], "yaw": yaw_deg,
                      "hit": [[float(s[0]), float(s[2]), float(-s[1]), float(s[3])] for s in hit[model]]}
                     for ident, model, pos, yaw_deg in placed],
        "poses": {"chase": pose_chase, "cockpit": pose_cockpit},
    }
    if not ONLY:
        with open(os.path.join(ASSETS, "world.json"), "w") as f:
            json.dump(world, f, indent=1)

    # ---- scene for the renders
    scene = bpy.context.scene
    render_settings(scene)
    sky_world()

    # Sky panorama for the game (Cycles; world only).
    pano = link(bpy.data.objects.new("Pano", bpy.data.cameras.new("Pano")))
    pano.data.type = "PANO"
    pano.data.panorama_type = "EQUIRECTANGULAR"
    pano.rotation_euler = (math.pi / 2, 0, 0)
    scene.camera = pano
    for o in list(plane.children_recursive) + [plane] + [c for r in balloons.values() for c in [r] + list(r.children_recursive)] + props:
        o.hide_render = True
    for o in [drag, heli] + list(drag.children_recursive) + list(heli.children_recursive):
        o.hide_render = True
    scene.render.engine = "CYCLES"
    scene.cycles.samples = 16
    scene.render.resolution_x, scene.render.resolution_y = 2048, 1024
    scene.render.resolution_percentage = 100
    scene.render.image_settings.file_format = "HDR"
    scene.render.filepath = os.path.join(ASSETS, "sky.hdr")
    if not ONLY:
        bpy.ops.render.render(write_still=True)
    render_settings(scene)

    if not RENDER:
        return

    for o in list(plane.children_recursive) + [plane] + [c for r in balloons.values() for c in [r] + list(r.children_recursive)]:
        o.hide_render = False
    for o in plane.children_recursive:
        if o.type == "MESH" and o.data.materials and o.data.materials[0].name in ("CanopyGlass", "SightGlass", "PropBlur", "Reticle"):
            o.visible_shadow = False      # glass and the prop disc cast no shadow (matches the game)
    for o in heli.children_recursive:
        if o.type == "MESH" and o.data.materials and o.data.materials[0].name == "CobraRotorBlur":
            o.visible_shadow = False
    for p in props:
        p.hide_render = True
        p.location = (0, 0, -500)

    tmat = terrain_material()
    terrain_objects(tmat)
    water_mat = material("Water", "#1c3a44", rough=0.06)
    bpy.ops.mesh.primitive_plane_add(size=3 * T.WORLD, location=(0, 0, T.WATER))
    bpy.context.active_object.data.materials.append(water_mat)
    bpy.context.active_object.name = "Water"

    for kind, proto in (("conifer", props[0]), ("broadleaf", props[1]), ("houses", props[2])):
        rows = np.fromfile(os.path.join(ASSETS, "terrain", f"{kind}.bin"), np.float32).reshape(-1, 8)
        scatter_mesh(f"Scatter_{kind}", proto, rows, None)

    sun = link(bpy.data.objects.new("Sun", bpy.data.lights.new("Sun", "SUN")))
    sun.data.energy = SUN_STRENGTH
    sun.data.angle = math.radians(1.2)
    sun.rotation_euler = Vector(sun_dir_blender()).to_track_quat("Z", "Y").to_euler()

    used = set()
    for b in world["balloons"]:
        src = balloons[b["model"]]
        if b["model"] in used:            # repeat animal: linked copy sharing the meshes
            root = link(bpy.data.objects.new(f"Balloon_{b['name']}", None))
            for child in src.children:
                c = child.copy()
                link(c)
                c.parent = root
        else:
            root = src
            used.add(b["model"])
        root.location = b["pos"]
        root.rotation_euler = (0, 0, math.radians(-b["yaw"]))

    for mat in bpy.data.materials:
        if mat.use_nodes and any(n.type == "OUTPUT_MATERIAL" for n in mat.node_tree.nodes):
            add_fog(mat)

    cam = link(bpy.data.objects.new("Camera", bpy.data.cameras.new("Camera")))
    scene.camera = cam
    for view, pose, fov in (() if ONLY else (("chase", pose_chase, FOV_CHASE), ("cockpit", pose_cockpit, FOV_COCKPIT))):
        plane.matrix_world = to_blender_object(plane_rotation(pose), three_pos(pose["pos"]), False)
        plane_mats["blur"].node_tree.nodes["Principled BSDF"].inputs["Alpha"].default_value = 0.14
        set_camera(cam, view, pose, fov)
        scene.render.filepath = os.path.join(DREAM, f"target_{view}.png")
        bpy.ops.render.render(write_still=True)
        print("rendered", scene.render.filepath)


    # Dragon and Cobra targets: the others hidden, each at the chase pose, wings and rotors at rest.
    for o in [plane] + list(plane.children_recursive):
        o.hide_render = True
    for name, root, skip in (("dragon", drag, COBRA_ONLY), ("cobra", heli, DRAGON_ONLY)):
        if skip:
            continue
        for o in [root] + list(root.children_recursive):
            o.hide_render = False
        root.matrix_world = to_blender_object(plane_rotation(pose_chase), three_pos(pose_chase["pos"]), False)
        for view, fov in (("chase", FOV_CHASE), ("side", 50.0)):
            set_camera(cam, view, pose_chase, fov)
            scene.render.filepath = os.path.join(DREAM, f"target_{name}_{view}.png")
            bpy.ops.render.render(write_still=True)
            print("rendered", scene.render.filepath)
        for o in [root] + list(root.children_recursive):
            o.hide_render = True


main()
