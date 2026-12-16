#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
campus_fine_3d.py
=====================================================================
校园核心区 LOD2.5 精细三维建模 + GLB 导出（Blender 3.6+ / 4.x / 5.x）

空间契约（唯一口径）
--------------------
影像：2047 x 2048 px；已消除 EPSG:3857 纬度拉伸。
真实地面跨度：东西 1241.80 m，南北 1242.29 m，地面分辨率 0.6066 m/px。
Blender 世界：右手 Z-up，单位 METERS。
原点：影像中心 (u=1023.5, v=1024.0) 的地面。
+X = 东，+Y = 北，+Z = 上。

坐标换算函数 px_to_enu() 是全局唯一入口；所有建筑、广场、桥、球场、
看台均以原图像素坐标驱动。阴影位于建筑北/西北侧，建模角点一律取
亮色屋顶边界，不把阴影当作体量。

依赖：仅 Blender 内置 bpy / bmesh / mathutils / json / os / math。
运行：
    blender -b --python Scripts/campus_fine_3d.py
可选：把 georef_9_2047.png 放到脚本同目录，脚本会用它生成
verify_topdown.png（临时参考面在导出前删除，不会进入 GLB）。
"""

from __future__ import annotations

import json
import math
import os
from typing import Callable, Iterable, Sequence

import bmesh
import bpy
from mathutils import Vector


# =====================================================================
# 0. 全局配置
# =====================================================================

IMG_W = 2047.0
IMG_H = 2048.0
GROUND_W = 1241.80
GROUND_H = 1242.29
M_PER_PX_X = GROUND_W / IMG_W
M_PER_PX_Y = GROUND_H / IMG_H
M_PER_PX = (M_PER_PX_X + M_PER_PX_Y) * 0.5

SCRIPT_DIR = os.path.dirname(os.path.abspath(__file__))
OUTPUT_DIR = os.path.join(SCRIPT_DIR, "campus_output")
GLB_PATH = os.path.join(OUTPUT_DIR, "campus_fine_3d.glb")
VERIFY_PATH = os.path.join(OUTPUT_DIR, "verify_topdown.png")

REF_IMAGE_CANDIDATES = (
    os.path.join(SCRIPT_DIR, "georef_9_2047.png"),
    os.path.join(SCRIPT_DIR, "..", "E_Google_georef_9_2047.png"),
    r"E:\Google\georef_9_2047.png",
)

RENDER_VERIFY = True
ELLIPSE_SEGMENTS = 96
DOME_SEGMENTS = 64
DOME_RINGS = 12

# 像素级核对表：脚本启动时打印，便于与正射影像人工复核。
# 所有角点均取亮色屋顶/铺装边界，避开北向与西北向投影阴影。
PIXEL_QA_TABLE = (
    ("西侧回字形主楼/图书馆", "外轮廓四点", "(700,900) (845,882) (850,1140) (692,1112)", "中庭 (755,950)-(820,1060)"),
    ("北侧三角形综合楼", "非对称三角+后翼", "(870,820) (1010,700) (1165,810) (1040,845)", "中脊 (1010,700)-(1040,845)"),
    ("东侧梳状教学楼群", "四翼外框", "x=1160..1310, y=880..1150", "连廊 x=1285..1320"),
    ("西南圆形/螺旋礼堂", "圆心+半径", "(410,1192), r=68 px", "≥64 段圆柱 + 穹顶"),
    ("中央圆形广场", "圆心+外半径", "(1040,1020), r=120 px", "同心环 + 放射条带"),
    ("西侧仪仗广场", "矩形", "(300,980)-(520,1070)", "浅灰石材 Z=0.06"),
    ("北湖", "岸线控制点", "(930,430)-(1160,590)", "微拱桥 1 座"),
    ("南湖", "东西双水面", "(680,1215)-(1380,1365)", "微拱桥 2 座"),
    ("东湖", "岸线控制点", "(1400,900)-(1530,1060)", "微拱桥 1 座"),
    ("东侧田径场", "跑道外框", "(1560,640)-(1820,970)", "西侧红/黄/蓝看台 + 悬挑顶棚"),
    ("东南田径场", "跑道外框", "(1570,1510)-(1770,1820)", "标准分道线 + 草坪"),
    ("东南蓝/红球场", "矩形阵列", "(1330,1550)-(1600,1780)", "围网框线"),
    ("南侧宿舍条带", "三栋", "x=900..1335, y=1810..1880", "屋顶光伏阵列"),
    ("东侧高层住宅", "8 栋", "x=1890..2040, y=520..1450", "高度 55-65 m"),
)


# =====================================================================
# 1. 坐标换算（唯一入口）
# =====================================================================

def px_to_enu(u: float, v: float) -> tuple[float, float]:
    """原图像素 (u,v) → Blender ENU 平面 (x,y)，单位米。"""
    x = (u / IMG_W - 0.5) * GROUND_W
    y = (0.5 - v / IMG_H) * GROUND_H
    return x, y


def px_to_xyz(u: float, v: float, z: float) -> tuple[float, float, float]:
    x, y = px_to_enu(u, v)
    return x, y, z


def px_len_x(px: float) -> float:
    return px * M_PER_PX_X


def px_len_y(px: float) -> float:
    return px * M_PER_PX_Y


def signed_area_enu(pts_px: Sequence[tuple[float, float]]) -> float:
    enu = [px_to_enu(u, v) for u, v in pts_px]
    s = 0.0
    for i in range(len(enu)):
        x0, y0 = enu[i]
        x1, y1 = enu[(i + 1) % len(enu)]
        s += x0 * y1 - x1 * y0
    return 0.5 * s


def ccw_px(pts_px: Sequence[tuple[float, float]]) -> list[tuple[float, float]]:
    """返回 ENU 视角逆时针的像素点序列（避免顶面向下）。"""
    pts = [(float(u), float(v)) for u, v in pts_px]
    return list(reversed(pts)) if signed_area_enu(pts) < 0.0 else pts


def centroid_px(pts: Sequence[tuple[float, float]]) -> tuple[float, float]:
    return (
        sum(p[0] for p in pts) / len(pts),
        sum(p[1] for p in pts) / len(pts),
    )


def shrink_px(pts: Sequence[tuple[float, float]], factor: float) -> list[tuple[float, float]]:
    cx, cy = centroid_px(pts)
    return [(cx + (u - cx) * factor, cy + (v - cy) * factor) for u, v in pts]


def point_in_polygon_px(u: float, v: float, pts: Sequence[tuple[float, float]]) -> bool:
    """像素平面射线法点内判定（用于把屋顶光伏限制在真实屋面轮廓内）。"""
    inside = False
    n = len(pts)
    for i in range(n):
        u1, v1 = pts[i]
        u2, v2 = pts[(i + 1) % n]
        if (v1 > v) != (v2 > v):
            cross_u = u1 + (v - v1) * (u2 - u1) / (v2 - v1)
            if u < cross_u:
                inside = not inside
    return inside


def ellipse_px(
    center: tuple[float, float],
    rx: float,
    ry: float,
    segments: int = ELLIPSE_SEGMENTS,
    angle_deg: float = 0.0,
) -> list[tuple[float, float]]:
    """生成像素空间椭圆点列；angle_deg 为像素平面逆时针角。"""
    cx, cy = center
    a = math.radians(angle_deg)
    ca, sa = math.cos(a), math.sin(a)
    out = []
    for i in range(segments):
        t = 2.0 * math.pi * i / segments
        ex, ey = rx * math.cos(t), ry * math.sin(t)
        out.append((cx + ex * ca - ey * sa, cy + ex * sa + ey * ca))
    return out


def rotated_rect_px(
    center: tuple[float, float],
    width_px: float,
    height_px: float,
    angle_deg: float,
) -> list[tuple[float, float]]:
    cx, cy = center
    a = math.radians(angle_deg)
    ca, sa = math.cos(a), math.sin(a)
    hw, hh = width_px * 0.5, height_px * 0.5
    local = [(-hw, -hh), (hw, -hh), (hw, hh), (-hw, hh)]
    return [(cx + x * ca - y * sa, cy + x * sa + y * ca) for x, y in local]


# =====================================================================
# 2. 材质库（全部 Principled BSDF，glTF 2.0 直出）
# =====================================================================

MATERIAL_SPECS = {
    "wall_warm":   ((0.82, 0.78, 0.69), 0.78, 0.00),
    "wall_light":  ((0.76, 0.77, 0.75), 0.78, 0.00),
    "wall_dark":   ((0.44, 0.44, 0.42), 0.78, 0.00),
    "glass":       ((0.08, 0.14, 0.22), 0.12, 0.25),
    "roof":        ((0.55, 0.57, 0.58), 0.85, 0.00),
    "roof_dark":   ((0.32, 0.34, 0.36), 0.82, 0.00),
    "pv":          ((0.04, 0.10, 0.20), 0.20, 0.35),
    "metal":       ((0.34, 0.37, 0.40), 0.35, 0.45),
    "metal_dark":  ((0.10, 0.12, 0.14), 0.40, 0.40),
    "water":       ((0.04, 0.16, 0.14), 0.06, 0.10),
    "shore":       ((0.76, 0.76, 0.70), 0.88, 0.00),
    "plaza_light": ((0.70, 0.70, 0.68), 0.90, 0.00),
    "plaza_dark":  ((0.46, 0.47, 0.46), 0.90, 0.00),
    "stone":       ((0.74, 0.73, 0.69), 0.86, 0.00),
    "white_line":  ((0.92, 0.92, 0.90), 0.80, 0.00),
    "track":       ((0.48, 0.20, 0.13), 0.75, 0.00),
    "grass":       ((0.16, 0.38, 0.20), 0.90, 0.00),
    "court_blue":  ((0.10, 0.36, 0.68), 0.72, 0.00),
    "court_red":   ((0.72, 0.22, 0.16), 0.74, 0.00),
    "stand_red":   ((0.78, 0.10, 0.10), 0.70, 0.00),
    "stand_yellow":((0.92, 0.68, 0.10), 0.70, 0.00),
    "stand_blue":  ((0.10, 0.32, 0.78), 0.70, 0.00),
}

MATS: dict[str, bpy.types.Material] = {}


def create_materials() -> None:
    """创建标准 PBR 材质；不引入 Any/Noise/Voronoi 等不可直出节点。"""
    for name, (base, rough, metal) in MATERIAL_SPECS.items():
        mat = bpy.data.materials.new(name="MAT_" + name)
        mat.use_nodes = True
        mat.diffuse_color = (base[0], base[1], base[2], 1.0)
        nodes = mat.node_tree.nodes
        bsdf = nodes.get("Principled BSDF")
        if bsdf is None:
            bsdf = nodes.new("ShaderNodeBsdfPrincipled")
            out = nodes.get("Material Output") or nodes.new("ShaderNodeOutputMaterial")
            mat.node_tree.links.new(bsdf.outputs["BSDF"], out.inputs["Surface"])
        bsdf.inputs["Base Color"].default_value = (base[0], base[1], base[2], 1.0)
        bsdf.inputs["Roughness"].default_value = rough
        bsdf.inputs["Metallic"].default_value = metal
        MATS[name] = mat


def mat(name: str) -> bpy.types.Material:
    return MATS[name]


# =====================================================================
# 3. 场景与集合
# =====================================================================

def clear_scene() -> None:
    """彻底清空默认 Cube/Camera/Light 及任何残留对象。"""
    bpy.ops.object.select_all(action="SELECT")
    bpy.ops.object.delete(use_global=False)
    for block in (bpy.data.meshes, bpy.data.cameras, bpy.data.lights):
        for item in list(block):
            if item.users == 0:
                block.remove(item)
    scene = bpy.context.scene
    scene.unit_settings.system = "METRIC"
    scene.unit_settings.scale_length = 1.0
    scene.unit_settings.length_unit = "METERS"


def ensure_collection(name: str) -> bpy.types.Collection:
    col = bpy.data.collections.get(name)
    if col is None:
        col = bpy.data.collections.new(name)
        bpy.context.scene.collection.children.link(col)
    return col


COLLECTIONS = {}


def init_collections() -> None:
    for name in (
        "00_Materials_QA",
        "01_Landmarks",
        "02_CampusBuildings",
        "03_ResidentialSkyline",
        "04_PlazasAndWater",
        "05_TrackAndCourts",
        "06_Bridges",
        "99_TempReference",
    ):
        COLLECTIONS[name] = ensure_collection(name)


def col(key: str) -> bpy.types.Collection:
    return COLLECTIONS[key]


# =====================================================================
# 4. 通用网格工具
# =====================================================================

def mesh_object(
    name: str,
    verts: Sequence[Sequence[float]],
    faces: Sequence[Sequence[int]],
    material: bpy.types.Material,
    collection: bpy.types.Collection,
    bevel: float = 0.0,
    smooth: bool = False,
) -> bpy.types.Object:
    mesh = bpy.data.meshes.new(name + "_mesh")
    mesh.from_pydata([tuple(v) for v in verts], [], [tuple(f) for f in faces])
    mesh.update()
    obj = bpy.data.objects.new(name, mesh)
    collection.objects.link(obj)
    obj.data.materials.append(material)
    if bevel > 0.0:
        mod = obj.modifiers.new("Bevel", "BEVEL")
        mod.width = bevel
        mod.segments = 1
        mod.limit_method = "ANGLE"
        mod.angle_limit = math.radians(28.0)
        bpy.context.view_layer.objects.active = obj
        obj.select_set(True)
        try:
            bpy.ops.object.modifier_apply(modifier=mod.name)
        except RuntimeError:
            obj.modifiers.remove(mod)
        obj.select_set(False)
    if smooth:
        for poly in obj.data.polygons:
            poly.use_smooth = True
    return obj


def poly_prism_px(
    name: str,
    pts_px: Sequence[tuple[float, float]],
    z0: float,
    z1: float,
    material: bpy.types.Material,
    collection: bpy.types.Collection,
    bevel: float = 0.0,
) -> bpy.types.Object:
    """任意像素多边形 → 垂直棱柱；底面稳坐 z0，自动修正外向法线。"""
    pts = ccw_px(pts_px)
    n = len(pts)
    verts = [px_to_xyz(u, v, z0) for u, v in pts]
    verts += [px_to_xyz(u, v, z1) for u, v in pts]
    faces: list[tuple[int, ...]] = [tuple(reversed(range(n))), tuple(range(n, 2 * n))]
    for i in range(n):
        j = (i + 1) % n
        faces.append((i, j, n + j, n + i))
    return mesh_object(name, verts, faces, material, collection, bevel=bevel)


def box_px(
    name: str,
    x0: float,
    y0: float,
    x1: float,
    y1: float,
    z0: float,
    z1: float,
    material: bpy.types.Material,
    collection: bpy.types.Collection,
    bevel: float = 0.0,
) -> bpy.types.Object:
    return poly_prism_px(
        name,
        [(x0, y0), (x1, y0), (x1, y1), (x0, y1)],
        z0, z1, material, collection, bevel=bevel,
    )


def flat_poly_px(
    name: str,
    pts_px: Sequence[tuple[float, float]],
    z: float,
    material: bpy.types.Material,
    collection: bpy.types.Collection,
) -> bpy.types.Object:
    pts = ccw_px(pts_px)
    verts = [px_to_xyz(u, v, z) for u, v in pts]
    return mesh_object(name, verts, [tuple(range(len(pts)))], material, collection)


def ellipse_prism_px(
    name: str,
    center: tuple[float, float],
    rx: float,
    ry: float,
    z0: float,
    z1: float,
    material: bpy.types.Material,
    collection: bpy.types.Collection,
    segments: int = ELLIPSE_SEGMENTS,
    bevel: float = 0.0,
) -> bpy.types.Object:
    return poly_prism_px(
        name, ellipse_px(center, rx, ry, segments), z0, z1,
        material, collection, bevel=bevel,
    )


def annulus_px(
    name: str,
    center: tuple[float, float],
    r_outer: float,
    r_inner: float,
    z: float,
    material: bpy.types.Material,
    collection: bpy.types.Collection,
    segments: int = ELLIPSE_SEGMENTS,
) -> bpy.types.Object:
    outer = ccw_px(ellipse_px(center, r_outer, r_outer, segments))
    inner = ccw_px(ellipse_px(center, r_inner, r_inner, segments))
    verts = [px_to_xyz(u, v, z) for u, v in outer]
    verts += [px_to_xyz(u, v, z) for u, v in inner]
    faces = []
    for i in range(segments):
        j = (i + 1) % segments
        faces.append((i, j, segments + j, segments + i))
    return mesh_object(name, verts, faces, material, collection)


def annulus_ellipse_px(
    name: str,
    center: tuple[float, float],
    outer_rx: float,
    outer_ry: float,
    inner_rx: float,
    inner_ry: float,
    z: float,
    material: bpy.types.Material,
    collection: bpy.types.Collection,
    segments: int = ELLIPSE_SEGMENTS,
) -> bpy.types.Object:
    outer = ccw_px(ellipse_px(center, outer_rx, outer_ry, segments))
    inner = ccw_px(ellipse_px(center, inner_rx, inner_ry, segments))
    verts = [px_to_xyz(u, v, z) for u, v in outer]
    verts += [px_to_xyz(u, v, z) for u, v in inner]
    faces = [(i, (i + 1) % segments, segments + (i + 1) % segments, segments + i) for i in range(segments)]
    return mesh_object(name, verts, faces, material, collection)


def ring_between_polys_px(
    name: str,
    outer_px: Sequence[tuple[float, float]],
    inner_px: Sequence[tuple[float, float]],
    z: float,
    material: bpy.types.Material,
    collection: bpy.types.Collection,
) -> bpy.types.Object:
    """两个等长多边形之间的平面环带（湖岸镶边）。"""
    outer = ccw_px(outer_px)
    inner = ccw_px(inner_px)
    n = len(outer)
    verts = [px_to_xyz(u, v, z) for u, v in outer]
    verts += [px_to_xyz(u, v, z) for u, v in inner]
    faces = [(i, (i + 1) % n, n + (i + 1) % n, n + i) for i in range(n)]
    return mesh_object(name, verts, faces, material, collection)


def combined_boxes_px(
    name: str,
    boxes: Sequence[tuple[float, float, float, float, float, float]],
    material: bpy.types.Material,
    collection: bpy.types.Collection,
) -> bpy.types.Object:
    """将多段矩形合并为一个网格，降低 draw call（光伏板/窗间墙）。"""
    verts: list[tuple[float, float, float]] = []
    faces: list[tuple[int, ...]] = []
    for x0, y0, x1, y1, z0, z1 in boxes:
        pts = ccw_px([(x0, y0), (x1, y0), (x1, y1), (x0, y1)])
        base = len(verts)
        verts.extend(px_to_xyz(u, v, z0) for u, v in pts)
        verts.extend(px_to_xyz(u, v, z1) for u, v in pts)
        faces.extend((
            (base + 3, base + 2, base + 1, base + 0),
            (base + 4, base + 5, base + 6, base + 7),
            (base + 0, base + 1, base + 5, base + 4),
            (base + 1, base + 2, base + 6, base + 5),
            (base + 2, base + 3, base + 7, base + 6),
            (base + 3, base + 0, base + 4, base + 7),
        ))
    return mesh_object(name, verts, faces, material, collection)


# ---------------------------------------------------------------------
# 4.1 立面窗带 / 百叶 / 女儿墙：以 ENU 外法线生成薄带，避免 Z-fighting
# ---------------------------------------------------------------------

def add_wall_bands_px(
    name: str,
    pts_px: Sequence[tuple[float, float]],
    levels: Sequence[tuple[float, float]],
    material: bpy.types.Material,
    collection: bpy.types.Collection,
    inward: bool = False,
    offset_m: float = 0.06,
    thickness_m: float = 0.08,
) -> bpy.types.Object:
    """沿多边形边缘生成水平窗带/遮阳百叶/女儿墙压顶。"""
    pts = ccw_px(pts_px)
    n = len(pts)
    verts: list[tuple[float, float, float]] = []
    faces: list[tuple[int, ...]] = []
    for i in range(n):
        a = px_to_enu(*pts[i])
        b = px_to_enu(*pts[(i + 1) % n])
        dx, dy = b[0] - a[0], b[1] - a[1]
        length = math.hypot(dx, dy)
        if length < 1e-6:
            continue
        nx, ny = dy / length, -dx / length  # CCW 多边形外法线
        if inward:
            nx, ny = -nx, -ny
        for z0, z1 in levels:
            base = len(verts)
            for p, z in ((a, z0), (b, z0), (b, z1), (a, z1)):
                verts.append((p[0] + nx * offset_m, p[1] + ny * offset_m, z))
            for p, z in ((a, z0), (b, z0), (b, z1), (a, z1)):
                verts.append((p[0] + nx * (offset_m + thickness_m), p[1] + ny * (offset_m + thickness_m), z))
            faces.extend((
                (base + 0, base + 1, base + 5, base + 4),
                (base + 1, base + 2, base + 6, base + 5),
                (base + 2, base + 3, base + 7, base + 6),
                (base + 3, base + 0, base + 4, base + 7),
            ))
    return mesh_object(name, verts, faces, material, collection)


def window_levels(height: float, floor_h: float = 4.0, band_h: float = 1.35) -> list[tuple[float, float]]:
    levels = []
    z = floor_h * 0.75
    while z + band_h < height - 1.4:
        levels.append((z, z + band_h))
        z += floor_h
    return levels


def pv_boxes_on_poly(
    pts_px: Sequence[tuple[float, float]],
    z: float,
    rows: int = 4,
    cols: int = 6,
    coverage: float = 0.62,
) -> list[tuple[float, float, float, float, float, float]]:
    """按建筑屋顶包围盒生成光伏阵列像素框（不超出屋面）。"""
    us = [p[0] for p in pts_px]
    vs = [p[1] for p in pts_px]
    x0, x1 = min(us), max(us)
    y0, y1 = min(vs), max(vs)
    cx, cy = (x0 + x1) * 0.5, (y0 + y1) * 0.5
    w, h = (x1 - x0) * coverage, (y1 - y0) * coverage
    gx, gy = w / cols, h / rows
    boxes = []
    for r in range(rows):
        for c in range(cols):
            bx = cx - w * 0.5 + c * gx + gx * 0.12
            by = cy - h * 0.5 + r * gy + gy * 0.12
            bx1 = bx + gx * 0.76
            by1 = by + gy * 0.76
            corners = ((bx, by), (bx1, by), (bx1, by1), (bx, by1))
            # 旋转/斜向屋面（如南侧斜向教学楼）的包围盒阵列会伸出轮廓：逐块按四角点内判定过滤
            if not all(point_in_polygon_px(u, v, pts_px) for u, v in corners):
                continue
            boxes.append((bx, by, bx1, by1, z, z + 0.10))
    return boxes


# ---------------------------------------------------------------------
# 4.2 带状ribbon（跑道线、铺装放射条、桥、栏杆）
# ---------------------------------------------------------------------

def flat_strip_px(
    name: str,
    points_px: Sequence[tuple[float, float]],
    width_m: float,
    z: float,
    material: bpy.types.Material,
    collection: bpy.types.Collection,
) -> bpy.types.Object:
    """在 ENU 空间生成等宽平带；width_m 为实际米数。"""
    pts = [px_to_enu(u, v) for u, v in points_px]
    verts: list[tuple[float, float, float]] = []
    faces: list[tuple[int, ...]] = []
    half = width_m * 0.5
    for i, p in enumerate(pts):
        a = pts[max(0, i - 1)]
        b = pts[min(len(pts) - 1, i + 1)]
        dx, dy = b[0] - a[0], b[1] - a[1]
        L = math.hypot(dx, dy) or 1.0
        nx, ny = dy / L, -dx / L
        verts.append((p[0] + nx * half, p[1] + ny * half, z))
        verts.append((p[0] - nx * half, p[1] - ny * half, z))
    for i in range(len(pts) - 1):
        k = 2 * i
        faces.append((k, k + 1, k + 3, k + 2))
    return mesh_object(name, verts, faces, material, collection)


def variable_ribbon_prism_px(
    name: str,
    points_px: Sequence[tuple[float, float]],
    half_width_m: float,
    z_func: Callable[[float], float],
    thickness_m: float,
    material: bpy.types.Material,
    collection: bpy.types.Collection,
    lateral_offset_m: float = 0.0,
) -> bpy.types.Object:
    """带厚度、沿路径变高的带状棱柱（微拱桥面与栏杆）。"""
    pts = [px_to_enu(u, v) for u, v in points_px]
    verts: list[tuple[float, float, float]] = []
    n = len(pts)
    for i, p in enumerate(pts):
        a = pts[max(0, i - 1)]
        b = pts[min(n - 1, i + 1)]
        dx, dy = b[0] - a[0], b[1] - a[1]
        L = math.hypot(dx, dy) or 1.0
        nx, ny = dy / L, -dx / L
        ox, oy = p[0] + nx * lateral_offset_m, p[1] + ny * lateral_offset_m
        zt = z_func(i / max(1, n - 1))
        verts.extend((
            (ox + nx * half_width_m, oy + ny * half_width_m, zt),
            (ox - nx * half_width_m, oy - ny * half_width_m, zt),
            (ox - nx * half_width_m, oy - ny * half_width_m, zt - thickness_m),
            (ox + nx * half_width_m, oy + ny * half_width_m, zt - thickness_m),
        ))
    faces = []
    for i in range(n - 1):
        a, b = 4 * i, 4 * (i + 1)
        faces.extend((
            (a + 0, b + 0, b + 1, a + 1),
            (a + 1, b + 1, b + 2, a + 2),
            (a + 2, b + 2, b + 3, a + 3),
            (a + 3, b + 3, b + 0, a + 0),
        ))
    faces.append((0, 3, 2, 1))
    k = 4 * (n - 1)
    faces.append((k + 0, k + 1, k + 2, k + 3))
    return mesh_object(name, verts, faces, material, collection)


def bridge_px(
    name: str,
    points_px: Sequence[tuple[float, float]],
    width_m: float,
    z0: float,
    z_peak: float,
    collection: bpy.types.Collection,
) -> None:
    """微拱人行桥：桥面 + 双侧栏杆，最高点 z_peak。"""
    sampled: list[tuple[float, float]] = []
    for i in range(len(points_px) - 1):
        a, b = points_px[i], points_px[i + 1]
        for s in range(8):
            t = s / 8.0
            sampled.append((a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t))
    sampled.append(points_px[-1])
    zfun = lambda t: z0 + (z_peak - z0) * math.sin(math.pi * t)
    variable_ribbon_prism_px(name + "_deck", sampled, width_m * 0.5, zfun, 0.22, mat("stone"), collection)
    rail_z = lambda t: zfun(t) + 0.82
    for side, sign in (("L", 1.0), ("R", -1.0)):
        variable_ribbon_prism_px(
            name + "_rail_" + side, sampled, 0.055, rail_z, 0.10,
            mat("metal"), collection, lateral_offset_m=sign * (width_m * 0.5 - 0.08),
        )


def dome_px(
    name: str,
    center: tuple[float, float],
    rx_px: float,
    ry_px: float,
    z0: float,
    height: float,
    material: bpy.types.Material,
    collection: bpy.types.Collection,
    segments: int = DOME_SEGMENTS,
    rings: int = DOME_RINGS,
) -> bpy.types.Object:
    """微拱穹顶：环向 segments ≥ 48，径向 rings 层。"""
    verts: list[tuple[float, float, float]] = []
    for j in range(rings):
        phi = (math.pi * 0.5) * j / max(1, rings - 1)
        f = math.cos(phi)
        z = z0 + height * math.sin(phi)
        ring = ellipse_px(center, rx_px * f, ry_px * f, segments)
        verts.extend(px_to_xyz(u, v, z) for u, v in ring)
    top_index = len(verts)
    verts.append(px_to_xyz(center[0], center[1], z0 + height))
    faces = []
    for j in range(rings - 1):
        for i in range(segments):
            ni = (i + 1) % segments
            a, b = j * segments + i, j * segments + ni
            c, d = (j + 1) * segments + ni, (j + 1) * segments + i
            faces.append((a, b, c, d))
    last = (rings - 1) * segments
    for i in range(segments):
        faces.append((last + i, last + (i + 1) % segments, top_index))
    return mesh_object(name, verts, faces, material, collection, smooth=True)


def cylinder_shell_px(
    name: str,
    center: tuple[float, float],
    r_outer: float,
    r_inner: float,
    z0: float,
    z1: float,
    material: bpy.types.Material,
    collection: bpy.types.Collection,
    segments: int = DOME_SEGMENTS,
) -> bpy.types.Object:
    outer = ccw_px(ellipse_px(center, r_outer, r_outer, segments))
    inner = ccw_px(ellipse_px(center, r_inner, r_inner, segments))
    n = segments
    verts = [px_to_xyz(u, v, z0) for u, v in outer]
    verts += [px_to_xyz(u, v, z0) for u, v in inner]
    verts += [px_to_xyz(u, v, z1) for u, v in outer]
    verts += [px_to_xyz(u, v, z1) for u, v in inner]
    faces = []
    for i in range(n):
        j = (i + 1) % n
        faces.extend((
            (i, j, 2 * n + j, 2 * n + i),
            (n + j, n + i, 3 * n + i, 3 * n + j),
            (2 * n + i, 2 * n + j, 3 * n + j, 3 * n + i),
            (j, i, n + i, n + j),
        ))
    return mesh_object(name, verts, faces, material, collection)


# =====================================================================
# 5. 可选 GeoJSON 覆盖（若存在已验证 campus_fine_local.geojson）
# =====================================================================

def load_geojson_overrides() -> dict[str, list[tuple[float, float]]]:
    candidates = [
        os.path.join(SCRIPT_DIR, "campus_fine_local.geojson"),
        os.path.join(SCRIPT_DIR, "..", "data", "campus_fine_local.geojson"),
        os.path.join(os.getcwd(), "campus_fine_local.geojson"),
    ]
    for path in candidates:
        if not os.path.isfile(path):
            continue
        try:
            with open(path, "r", encoding="utf-8") as f:
                data = json.load(f)
        except Exception as exc:  # 不静默降级：明确报告并按内置表继续
            print("[GEOJSON] 读取失败 %s：%s（继续使用内置像素表）" % (path, exc))
            continue
        overrides: dict[str, list[tuple[float, float]]] = {}
        for feat in data.get("features", []):
            props = feat.get("properties") or {}
            ident = props.get("id") or props.get("name")
            pts = None
            for key in ("corners_px", "pixel_corners", "outline_px"):
                if props.get(key):
                    pts = [tuple(map(float, p)) for p in props[key]]
                    break
            if pts is None and (feat.get("geometry") or {}).get("type") == "Polygon":
                raw = feat["geometry"]["coordinates"][0]
                cand = [tuple(map(float, p[:2])) for p in raw]
                # 仅当坐标确为像素空间才接受，避免把经纬度当像素。
                if all(0.0 <= u <= IMG_W and 0.0 <= v <= IMG_H for u, v in cand):
                    pts = cand
            if ident and pts and len(pts) >= 3:
                overrides[str(ident)] = pts
        print("[GEOJSON] 已从 %s 读取 %d 条像素覆盖" % (path, len(overrides)))
        return overrides
    print("[GEOJSON] 未找到 campus_fine_local.geojson；使用脚本内置像素核对表")
    return {}


GEO_OVERRIDES: dict[str, list[tuple[float, float]]] = {}


def apply_geo_override(building: dict) -> list[tuple[float, float]]:
    pts = GEO_OVERRIDES.get(building["id"])
    if pts:
        print("[GEOJSON] 覆盖 %s → %d 点" % (building["id"], len(pts)))
        return pts
    return building["outline"]


# =====================================================================
# 6. LOD2.5 地标建筑
# =====================================================================

def build_courtyard_library() -> None:
    """西侧回字形主楼：镂空中庭 + 两层基座 + 玻璃窗带 + 女儿墙 + 设备间。"""
    name = "西侧回字形主楼_图书馆"
    outer = [(700, 900), (845, 882), (850, 1140), (692, 1112)]
    inner = [(742, 950), (812, 942), (818, 1068), (735, 1058)]
    if GEO_OVERRIDES.get("lib_w"):
        outer = GEO_OVERRIDES["lib_w"]

    # 四段环形体块：基座 0-7.6，主体 7.65-26.9
    for idx in range(4):
        j = (idx + 1) % 4
        bar_out = [outer[idx], outer[j], inner[j], inner[idx]]
        # 基座略微外扩 3 px，形成退台
        cx, cy = centroid_px(bar_out)
        podium = [(cx + (u - cx) * 1.035, cy + (v - cy) * 1.035) for u, v in bar_out]
        poly_prism_px(
            "%s_基座环段%d" % (name, idx + 1), podium, 0.0, 7.6,
            mat("wall_light"), col("01_Landmarks"), bevel=0.18,
        )
        poly_prism_px(
            "%s_主体环段%d" % (name, idx + 1), bar_out, 7.65, 26.9,
            mat("wall_warm"), col("01_Landmarks"), bevel=0.15,
        )
        # 外立面四道玻璃窗带
        add_wall_bands_px(
            "%s_外窗带_%d" % (name, idx + 1),
            [outer[idx], outer[j]],
            [(10.6, 12.1), (14.6, 16.1), (18.6, 20.1), (22.6, 24.1)],
            mat("glass"), col("01_Landmarks"), inward=False,
        )
        # 中庭侧窗带：内法线
        add_wall_bands_px(
            "%s_中庭窗带_%d" % (name, idx + 1),
            [inner[j], inner[idx]],
            [(9.0, 10.5), (13.0, 14.5), (17.0, 18.5), (21.0, 22.5)],
            mat("glass"), col("01_Landmarks"), inward=False,
        )
        # 女儿墙 1.1 m
        add_wall_bands_px(
            "%s_女儿墙_%d" % (name, idx + 1),
            [outer[idx], outer[j]],
            [(26.9, 28.0)], mat("roof"), col("01_Landmarks"),
            inward=False, offset_m=0.02, thickness_m=0.32,
        )
        add_wall_bands_px(
            "%s_内女儿墙_%d" % (name, idx + 1),
            [inner[j], inner[idx]],
            [(26.9, 28.0)], mat("roof"), col("01_Landmarks"),
            inward=True, offset_m=0.02, thickness_m=0.28,
        )

    # 中庭底部采光玻璃顶棚（Z=7.75，低于主体屋面）
    flat_poly_px(name + "_中庭采光顶棚", inner, 7.75, mat("glass"), col("01_Landmarks"))
    # 采光顶金属分格
    cx, cy = centroid_px(inner)
    for k in (-1, 0, 1):
        flat_strip_px(
            name + "_天窗分格_%d" % (k + 2),
            [(cx - 52, cy + k * 24), (cx + 52, cy + k * 24)],
            0.10, 7.79, mat("metal_dark"), col("01_Landmarks"),
        )
    # 屋顶设备间与局部光伏（主体屋面在 26.9，原 28.0/28.02 会悬空 1.1 m）
    box_px(name + "_屋顶设备间", 782, 908, 822, 938, 26.88, 30.08,
           mat("roof_dark"), col("01_Landmarks"), bevel=0.12)
    roof_boxes = pv_boxes_on_poly([outer[0], outer[1], inner[1], inner[0]], 26.92, rows=3, cols=5)
    if roof_boxes:
        combined_boxes_px(
            name + "_屋顶光伏", roof_boxes, mat("pv"), col("01_Landmarks"),
        )


def build_triangle_complex() -> None:
    """北侧非对称三角形综合楼：退台 + 阶梯屋顶 + 金属中脊 + 采光带 + 百叶。"""
    name = "北侧三角形综合楼"
    outline = [(870, 820), (1010, 700), (1165, 810), (1040, 845)]
    poly_prism_px(name + "_主体", outline, 0.0, 18.0, mat("wall_warm"), col("01_Landmarks"), bevel=0.20)

    lower = shrink_px(outline, 0.82)
    upper = shrink_px(outline, 0.62)
    poly_prism_px(name + "_一层退台", lower, 18.02, 19.4, mat("roof"), col("01_Landmarks"), bevel=0.10)
    poly_prism_px(name + "_二层退台", upper, 19.42, 21.2, mat("roof"), col("01_Landmarks"), bevel=0.10)

    # 深色金属中脊与玻璃采光带
    poly_prism_px(
        name + "_金属中脊",
        [(1004, 706), (1018, 702), (1048, 842), (1032, 846)],
        21.22, 22.3, mat("metal_dark"), col("01_Landmarks"), bevel=0.08,
    )
    flat_strip_px(name + "_中脊采光带A", [(960, 725), (1040, 810)], 0.9, 21.24,
                  mat("glass"), col("01_Landmarks"))
    flat_strip_px(name + "_中脊采光带B", [(1060, 720), (1044, 818)], 0.9, 21.24,
                  mat("glass"), col("01_Landmarks"))

    # 横向遮阳百叶/窗带
    add_wall_bands_px(
        name + "_横向百叶",
        outline,
        [(4.2, 5.3), (8.2, 9.3), (12.2, 13.3), (16.2, 17.3)],
        mat("glass"), col("01_Landmarks"), inward=False,
    )
    add_wall_bands_px(
        name + "_顶部女儿墙",
        outline, [(18.0, 19.1)], mat("roof"), col("01_Landmarks"),
        inward=False, offset_m=0.02, thickness_m=0.30,
    )


def build_comb_faculty() -> None:
    """东侧梳状多翼教学楼：四平行翼 + 空中连廊 + 窗带 + 女儿墙 + 光伏。"""
    name = "东侧梳状教学楼群"
    wings = [
        (1160, 880, 1305, 922, 23.0),
        (1160, 956, 1305, 998, 22.5),
        (1160, 1032, 1305, 1074, 22.0),
        (1160, 1108, 1305, 1150, 21.5),
    ]
    for i, (x0, y0, x1, y1, h) in enumerate(wings, 1):
        pts = [(x0, y0), (x1, y0), (x1, y1), (x0, y1)]
        poly_prism_px("%s_翼%d" % (name, i), pts, 0.0, h - 1.1,
                      mat("wall_warm"), col("01_Landmarks"), bevel=0.16)
        add_wall_bands_px(
            "%s_翼%d_窗带" % (name, i), pts, window_levels(h, 4.0, 1.25),
            mat("glass"), col("01_Landmarks"),
        )
        add_wall_bands_px(
            "%s_翼%d_女儿墙" % (name, i), pts, [(h - 1.1, h)],
            mat("roof"), col("01_Landmarks"), offset_m=0.02, thickness_m=0.28,
        )
        if i % 2 == 1:
            roof_boxes = pv_boxes_on_poly(pts, h - 1.08, rows=2, cols=7, coverage=0.80)
            if roof_boxes:
                combined_boxes_px(
                    "%s_翼%d_光伏" % (name, i), roof_boxes,
                    mat("pv"), col("01_Landmarks"),
                )
    # 空中连廊：东西两端各一条，接于 12-16 m 标高
    box_px(name + "_空中连廊西",
           1168, 905, 1192, 1126, 12.0, 16.0,
           mat("wall_light"), col("01_Landmarks"), bevel=0.12)
    box_px(name + "_空中连廊东",
           1282, 905, 1308, 1126, 12.0, 16.0,
           mat("wall_light"), col("01_Landmarks"), bevel=0.12)
    add_wall_bands_px(
        name + "_连廊玻璃带西",
        [(1168, 905), (1192, 905), (1192, 1126), (1168, 1126)],
        [(12.8, 15.2)], mat("glass"), col("01_Landmarks"),
    )
    add_wall_bands_px(
        name + "_连廊玻璃带东",
        [(1282, 905), (1308, 905), (1308, 1126), (1282, 1126)],
        [(12.8, 15.2)], mat("glass"), col("01_Landmarks"),
    )


def build_rotunda() -> None:
    """西南圆形/螺旋礼堂：64 段圆柱 + 阶梯退台 + 微拱穹顶 + 竖向格栅。"""
    name = "西南圆形螺旋礼堂"
    center = (410.0, 1192.0)

    ellipse_prism_px(name + "_基座环", center, 70, 70, 0.0, 4.2,
                     mat("wall_light"), col("01_Landmarks"), segments=DOME_SEGMENTS, bevel=0.18)
    ellipse_prism_px(name + "_主圆柱", center, 62, 62, 4.22, 15.8,
                     mat("wall_warm"), col("01_Landmarks"), segments=DOME_SEGMENTS, bevel=0.15)
    cylinder_shell_px(name + "_玻璃幕墙环", center, 62.7, 61.4, 8.6, 13.4,
                      mat("glass"), col("01_Landmarks"), segments=DOME_SEGMENTS)
    ellipse_prism_px(name + "_上退台", center, 53, 53, 15.82, 18.0,
                     mat("roof"), col("01_Landmarks"), segments=DOME_SEGMENTS, bevel=0.12)

    # 外立面竖向格栅（48 根，合并为单网格）
    fins = []
    cx, cy = center
    r = 63.2
    for i in range(48):
        a = 2.0 * math.pi * i / 48.0
        u = cx + r * math.cos(a)
        v = cy + r * math.sin(a)
        fins.append((u - 0.7, v - 0.7, u + 0.7, v + 0.7, 5.0, 15.6))
    combined_boxes_px(name + "_竖向格栅", fins, mat("metal_dark"), col("01_Landmarks"))

    dome_px(name + "_微拱穹顶", center, 50, 50, 18.02, 4.6,
            mat("roof"), col("01_Landmarks"), segments=DOME_SEGMENTS, rings=DOME_RINGS)
    # 螺旋坡道示意：绕圆心三段折线
    spiral = []
    for i in range(36):
        t = i / 35.0
        a = -math.pi * 0.5 + t * math.pi * 1.6
        r = 24 + t * 30
        spiral.append((cx + r * math.cos(a), cy + r * math.sin(a)))
    variable_ribbon_prism_px(
        name + "_螺旋坡道", spiral, 1.6,
        lambda t: 5.0 + 9.0 * t, 0.28,
        mat("metal"), col("01_Landmarks"),
    )


# =====================================================================
# 7. LOD2 组团建筑
# =====================================================================

def build_generic_building(item: dict, collection: bpy.types.Collection) -> None:
    """统一 LOD2 体块：主体 + 分层窗带 + 女儿墙 + 电梯机房 + 光伏 + 倒角。"""
    name = item["name"]
    outline = item["outline"]
    h = float(item["height"])
    pv = bool(item.get("pv", True))
    floor = float(item.get("floor", 4.0))

    poly_prism_px(name + "_主体", outline, 0.0, h - 1.1,
                  mat(item.get("wall", "wall_warm")), collection, bevel=0.18)
    add_wall_bands_px(
        name + "_分层窗带", outline, window_levels(h, floor, 1.25),
        mat("glass"), collection,
    )
    add_wall_bands_px(
        name + "_女儿墙", outline, [(h - 1.1, h)], mat("roof"), collection,
        offset_m=0.02, thickness_m=0.28,
    )
    # 屋顶电梯机房：居中于屋面（旋转/斜向轮廓不会偏出屋面），底面贴合屋面板（h-1.1）
    us = [p[0] for p in outline]
    vs = [p[1] for p in outline]
    x0, x1, y0, y1 = min(us), max(us), min(vs), max(vs)
    ew = max(10.0, (x1 - x0) * 0.16)
    eh = max(8.0, (y1 - y0) * 0.14)
    cx, cy = centroid_px(outline)
    box_px(name + "_电梯机房", cx - ew * 0.5, cy - eh * 0.5, cx + ew * 0.5, cy + eh * 0.5,
           h - 1.12, h + 1.28, mat("roof_dark"), collection, bevel=0.10)
    if pv:
        roof_boxes = pv_boxes_on_poly(outline, h - 1.08, rows=3, cols=5, coverage=0.58)
        if roof_boxes:
            combined_boxes_px(
                name + "_屋顶光伏", roof_boxes, mat("pv"), collection,
            )


GENERIC_BUILDINGS = [
    dict(id="nw_courtyard", name="西北庭院教学楼", outline=[(330, 735), (485, 728), (490, 890), (335, 900)], height=18.0),
    dict(id="n_long_w1", name="北环路西侧楼A", outline=[(700, 200), (960, 205), (958, 250), (702, 248)], height=16.0),
    dict(id="n_long_w2", name="北环路西侧楼B", outline=[(700, 265), (980, 268), (978, 330), (702, 326)], height=18.0),
    dict(id="n_center", name="北环路中部综合楼", outline=[(1120, 190), (1360, 195), (1358, 255), (1122, 250)], height=17.0),
    dict(id="n_center_s", name="北环路中部附属楼", outline=[(1140, 270), (1350, 273), (1348, 320), (1142, 316)], height=15.0),
    dict(id="ne_ring", name="东北环路楼", outline=[(1450, 190), (1580, 192), (1578, 250), (1452, 246)], height=16.0),
    dict(id="ne_a", name="东北组团A", outline=[(1180, 490), (1280, 470), (1310, 560), (1200, 585)], height=19.0),
    dict(id="ne_b", name="东北组团B", outline=[(1270, 540), (1350, 520), (1370, 620), (1290, 640)], height=17.0),
    dict(id="ne_c", name="东北组团C", outline=[(1160, 560), (1220, 545), (1240, 640), (1170, 650)], height=16.0),
    dict(id="ne_round", name="东北圆形附属楼", outline=[(1442, 612), (1488, 612), (1488, 658), (1442, 658)], height=14.0),
]

# 南侧斜向错落教学楼：angle 为像素平面顺时针角
for i, (cx, cy, w, h, ang) in enumerate([
    (670, 1435, 360, 38, 8.0),
    (650, 1485, 360, 38, 8.0),
    (610, 1535, 360, 38, 8.0),
    (560, 1585, 340, 38, 8.0),
], 1):
    GENERIC_BUILDINGS.append(dict(
        id="s_slant_%d" % i, name="南湖以南斜向教学楼%d" % i,
        outline=rotated_rect_px((cx, cy), w, h, ang), height=18.0 if i < 4 else 17.0,
    ))

GENERIC_BUILDINGS += [
    dict(id="s_center_block", name="南部中心实验楼", outline=[(1010, 1510), (1110, 1515), (1108, 1600), (1012, 1595)], height=20.0),
    dict(id="dorm_1", name="南侧宿舍楼A", outline=[(900, 1810), (1030, 1812), (1028, 1880), (902, 1878)], height=20.0, floor=3.4),
    dict(id="dorm_2", name="南侧宿舍楼B", outline=[(1040, 1810), (1170, 1812), (1168, 1880), (1042, 1878)], height=20.0, floor=3.4),
    dict(id="dorm_3", name="南侧宿舍楼C", outline=[(1180, 1810), (1335, 1812), (1333, 1880), (1182, 1878)], height=20.0, floor=3.4),
    dict(id="sw_low", name="西南低层教学楼", outline=[(330, 1300), (480, 1302), (478, 1350), (332, 1348)], height=14.0),
    dict(id="sw_teach", name="西南教学楼", outline=[(150, 1550), (300, 1552), (298, 1650), (152, 1648)], height=16.0),
    dict(id="s_west_1", name="西南宿舍楼A", outline=[(300, 1780), (430, 1782), (428, 1850), (302, 1848)], height=16.0, floor=3.4),
    dict(id="s_west_2", name="西南宿舍楼B", outline=[(430, 1800), (560, 1802), (558, 1870), (432, 1868)], height=16.0, floor=3.4),
    dict(id="e_solar_shed", name="东侧光伏棚", outline=[(1640, 550), (1800, 552), (1798, 610), (1642, 608)], height=12.0, pv=True),
    dict(id="e_gym", name="东侧体育馆", outline=[(1600, 1050), (1800, 1055), (1798, 1200), (1602, 1195)], height=18.0, pv=True),
    dict(id="se_admin", name="东南行政楼", outline=[(1400, 1220), (1550, 1222), (1548, 1330), (1402, 1328)], height=16.0),
]

RESIDENTIAL = []
for i, (y0, hgt) in enumerate([
    (520, 60.0), (640, 58.0), (760, 62.0), (880, 59.0),
    (1000, 61.0), (1120, 57.0), (1240, 63.0), (1360, 58.0),
], 1):
    RESIDENTIAL.append(dict(
        id="tower_e_%d" % i, name="东侧高层住宅%d" % i,
        outline=[(1895, y0), (2035, y0 + 2), (2033, y0 + 82), (1897, y0 + 80)],
        height=hgt, floor=3.1, pv=False,
    ))


def build_all_generic() -> None:
    for item in GENERIC_BUILDINGS:
        item = dict(item)
        if GEO_OVERRIDES.get(item["id"]):
            item["outline"] = apply_geo_override(item)
        build_generic_building(item, col("02_CampusBuildings"))
    for item in RESIDENTIAL:
        build_generic_building(item, col("03_ResidentialSkyline"))


# =====================================================================
# 8. 广场 / 水系 / 桥
# =====================================================================

def build_plazas() -> None:
    center = (1040.0, 1020.0)
    # 中央圆形广场：同心环 + 放射浅深灰条带 + 中央景观圆台
    ellipse_prism_px("中央广场_基层", center, 121, 121, 0.02, 0.06,
                     mat("plaza_light"), col("04_PlazasAndWater"))
    rings = [
        (121, 108, "plaza_dark", 0.08),
        (106, 94, "plaza_light", 0.10),
        (92, 80, "plaza_dark", 0.12),
        (78, 66, "plaza_light", 0.14),
        (64, 52, "plaza_dark", 0.16),
        (50, 38, "plaza_light", 0.18),
        (36, 24, "plaza_dark", 0.20),
    ]
    for i, (ro, ri, m, z) in enumerate(rings, 1):
        annulus_px("中央广场_同心环%d" % i, center, ro, ri, z, mat(m), col("04_PlazasAndWater"))
    for i in range(24):
        a = 2.0 * math.pi * i / 24.0
        p0 = (center[0] + 28 * math.cos(a), center[1] + 28 * math.sin(a))
        p1 = (center[0] + 112 * math.cos(a), center[1] + 112 * math.sin(a))
        flat_strip_px("中央广场_放射条带_%02d" % (i + 1), [p0, p1], 0.65, 0.22,
                      mat("plaza_light" if i % 2 else "plaza_dark"), col("04_PlazasAndWater"))
    ellipse_prism_px("中央广场_景观圆台", center, 22, 22, 0.22, 0.60,
                     mat("stone"), col("04_PlazasAndWater"), bevel=0.08)
    annulus_px("中央广场_圆台压顶", center, 22, 18, 0.62,
               mat("plaza_light"), col("04_PlazasAndWater"))

    # 西侧仪仗广场：规整石材地面 + 细网格分缝
    box_px("西侧仪仗广场", 300, 980, 520, 1070, 0.02, 0.06,
           mat("stone"), col("04_PlazasAndWater"))
    for u in range(320, 521, 25):
        flat_strip_px("仪仗广场_纵缝_%d" % u, [(u, 980), (u, 1070)], 0.10, 0.08,
                      mat("plaza_dark"), col("04_PlazasAndWater"))
    for v in range(995, 1071, 25):
        flat_strip_px("仪仗广场_横缝_%d" % v, [(300, v), (520, v)], 0.10, 0.09,
                      mat("plaza_dark"), col("04_PlazasAndWater"))


LAKES = [
    ("北湖", [(930, 430), (1020, 402), (1100, 420), (1155, 475), (1135, 555),
              (1070, 600), (1000, 585), (945, 530), (920, 475)]),
    ("南湖西", [(680, 1240), (770, 1215), (870, 1225), (950, 1260), (925, 1325),
                (840, 1358), (740, 1345), (690, 1295)]),
    ("南湖东", [(1010, 1235), (1110, 1212), (1230, 1222), (1345, 1250),
                (1375, 1300), (1290, 1345), (1170, 1345), (1075, 1315)]),
    ("东湖", [(1400, 930), (1470, 900), (1525, 930), (1530, 1000),
              (1475, 1045), (1410, 1025), (1390, 970)]),
]


def build_water_and_bridges() -> None:
    for name, shore in LAKES:
        # 驳岸是「外扩轮廓 − 湖岸轮廓」之间的环带；整面填充会以 z=0.18 盖住 z=0.05 的水面
        ring_between_polys_px(
            name + "_驳岸镶边", shrink_px(shore, 1.055), shore, 0.18,
            mat("shore"), col("04_PlazasAndWater"),
        )
        flat_poly_px(name + "_水面", shore, 0.05,
                     mat("water"), col("04_PlazasAndWater"))

    bridges = [
        ("北湖微拱桥", [(1085, 418), (1128, 472), (1158, 520)], 11.0),
        ("南湖西微拱桥", [(830, 1215), (880, 1275), (930, 1335)], 10.0),
        ("南湖东微拱桥", [(1165, 1220), (1220, 1280), (1280, 1340)], 10.0),
        ("东湖微拱桥", [(1408, 920), (1460, 975), (1518, 1025)], 9.0),
    ]
    for name, pts, width in bridges:
        bridge_px(name, pts, width, 0.20, 1.80, col("06_Bridges"))


# =====================================================================
# 9. 田径场 / 球场 / 看台 / 围网
# =====================================================================

def build_track(name: str, center: tuple[float, float], rox: float, roy: float,
                rix: float, riy: float, with_stands: bool) -> None:
    collection = col("05_TrackAndCourts")
    annulus_ellipse_px(name + "_塑胶跑道", center, rox, roy, rix, riy, 0.06,
                       mat("track"), collection)
    ellipse_prism_px(name + "_足球草坪", center, rix, riy, 0.08, 0.085,
                     mat("grass"), collection, segments=ELLIPSE_SEGMENTS)
    # 白色分道线（6 道，按外内半径线性插值）
    for k in range(1, 7):
        t = k / 7.0
        aox = rox + (rix - rox) * t
        aoy = roy + (riy - roy) * t
        annulus_ellipse_px(
            name + "_分道线_%d" % k, center,
            aox, aoy, aox - 0.9, aoy - 0.9, 0.09,
            mat("white_line"), collection,
        )
    # 禁区与中圈白线
    cx, cy = center
    box_px(name + "_禁区北", cx - 26, cy - riy + 8, cx + 26, cy - riy + 30,
           0.10, 0.11, mat("white_line"), collection)
    box_px(name + "_禁区南", cx - 26, cy + riy - 30, cx + 26, cy + riy - 8,
           0.10, 0.11, mat("white_line"), collection)
    annulus_px(name + "_中圈", center, 18, 17, 0.11, mat("white_line"), collection, segments=64)
    flat_strip_px(name + "_中线", [(cx, cy - riy), (cx, cy + riy)], 0.45, 0.11,
                  mat("white_line"), collection)

    if with_stands:
        # 东中部田径场西侧红/黄/蓝三段阶梯看台
        sx0, sx1 = cx - rox - 18, cx - rox + 18
        segs = [
            (cy - roy + 18, cy - roy + 100, "stand_red", 0.0, 3.0),
            (cy - roy + 102, cy - roy + 188, "stand_yellow", 0.0, 5.5),
            (cy - roy + 190, cy + roy - 18, "stand_blue", 0.0, 8.0),
        ]
        for i, (y0, y1, m, z0, z1) in enumerate(segs, 1):
            box_px(name + "_看台_%d" % i, sx0, y0, sx1, y1, z0, z1,
                   mat(m), collection, bevel=0.10)
        # 悬挑顶棚
        poly_prism_px(
            name + "_悬挑顶棚",
            [(sx0 - 12, cy - roy + 10), (sx1 + 34, cy - roy + 30),
             (sx1 + 34, cy + roy - 30), (sx0 - 12, cy + roy - 10)],
            10.0, 12.0, mat("metal_dark"), collection, bevel=0.15,
        )
        for k in range(5):
            y = cy - roy + 40 + k * 62
            box_px(name + "_顶棚支柱_%d" % (k + 1), sx1 + 26, y, sx1 + 32, y + 5,
                   0.0, 10.0, mat("metal"), collection)


def build_courts() -> None:
    collection = col("05_TrackAndCourts")
    # 东南部蓝/红双色球场块
    bx0, bx1 = 1330, 1600
    blue_y0, blue_y1 = 1550, 1700
    red_y0, red_y1 = 1702, 1780
    box_px("东南球场_蓝色块", bx0, blue_y0, bx1, blue_y1, 0.04, 0.08,
           mat("court_blue"), collection)
    box_px("东南球场_橙红块", bx0, red_y0, bx1, red_y1, 0.04, 0.08,
           mat("court_red"), collection)
    for i in range(1, 5):
        u = bx0 + (bx1 - bx0) * i / 5.0
        flat_strip_px("东南球场_分格_%d" % i, [(u, blue_y0), (u, red_y1)], 0.18, 0.10,
                      mat("white_line"), collection)
    # 简易围网框线：四边 + 角柱
    fence = [(bx0, blue_y0), (bx1, blue_y0), (bx1, red_y1), (bx0, red_y1), (bx0, blue_y0)]
    flat_strip_px("东南球场_围网", fence, 0.22, 2.6, mat("metal"), collection)
    for u, v in fence[:-1]:
        box_px("东南球场_围网柱_%d_%d" % (u, v), u - 1.2, v - 1.2, u + 1.2, v + 1.2,
               0.0, 2.7, mat("metal_dark"), collection)


def build_fields() -> None:
    build_track("东侧田径场", (1690.0, 805.0), 130, 165, 62, 92, with_stands=True)
    build_track("东南田径场", (1670.0, 1665.0), 100, 155, 52, 90, with_stands=False)
    build_courts()


# =====================================================================
# 10. 建模主流程
# =====================================================================

def build_all() -> None:
    build_courtyard_library()
    build_triangle_complex()
    build_comb_faculty()
    build_rotunda()
    build_all_generic()
    build_plazas()
    build_water_and_bridges()
    build_fields()


def print_pixel_qa_table() -> None:
    print("\n" + "=" * 78)
    print("关键建筑像素级定位核对表（角点取亮色屋顶，已避开北/西北阴影）")
    print("=" * 78)
    print("%-24s %-16s %-46s %s" % ("目标", "定位项", "原始像素坐标", "备注"))
    for row in PIXEL_QA_TABLE:
        print("%-24s %-16s %-46s %s" % row)
    print("=" * 78 + "\n")


# =====================================================================
# 11. 质检 / 顶视验证 / 导出
# =====================================================================

def qa_and_cleanup() -> tuple[int, int]:
    """法线朝外、清除孤立点、应用变换、统计三角面。"""
    meshes = [obj for obj in bpy.data.objects if obj.type == "MESH"]
    for obj in meshes:
        bm = bmesh.new()
        bm.from_mesh(obj.data)
        loose = [v for v in bm.verts if not v.link_faces]
        if loose:
            bmesh.ops.delete(bm, geom=loose, context="VERTS")
        bmesh.ops.recalc_face_normals(bm, faces=list(bm.faces))
        bm.to_mesh(obj.data)
        bm.free()
        obj.data.update()

    bpy.ops.object.select_all(action="DESELECT")
    for obj in meshes:
        obj.select_set(True)
    if meshes:
        bpy.context.view_layer.objects.active = meshes[0]
        bpy.ops.object.transform_apply(location=True, rotation=True, scale=True)
    bpy.ops.object.select_all(action="DESELECT")

    tris = sum(sum(len(p.vertices) - 2 for p in obj.data.polygons) for obj in meshes)
    return len(meshes), tris


def find_reference_image() -> str | None:
    for path in REF_IMAGE_CANDIDATES:
        if os.path.isfile(path):
            return os.path.abspath(path)
    return None


def add_temporary_reference_plane(image_path: str) -> bpy.types.Object:
    """仅在验证渲染期存在的卫星底图面；导出前必删。"""
    name = "TEMP_SatelliteReference_NotExported"
    verts = [
        px_to_xyz(0.0, 0.0, -0.02),
        px_to_xyz(IMG_W, 0.0, -0.02),
        px_to_xyz(IMG_W, IMG_H, -0.02),
        px_to_xyz(0.0, IMG_H, -0.02),
    ]
    mesh = bpy.data.meshes.new(name + "_mesh")
    mesh.from_pydata(verts, [], [(0, 1, 2, 3)])
    mesh.update()
    uv = mesh.uv_layers.new(name="UVMap")
    # Blender UV (0,0) 为图像左下、v=1 为图像顶部；顶点顺序为左上→右上→右下→左下（+Y 为图像上方）
    for loop_idx, coord in enumerate(((0.0, 1.0), (1.0, 1.0), (1.0, 0.0), (0.0, 0.0))):
        uv.data[loop_idx].uv = coord
    obj = bpy.data.objects.new(name, mesh)
    col("99_TempReference").objects.link(obj)

    img = bpy.data.images.load(image_path, check_existing=True)
    mat_ref = bpy.data.materials.new("MAT_TEMP_SatelliteReference")
    mat_ref.use_nodes = True
    nodes = mat_ref.node_tree.nodes
    bsdf = nodes.get("Principled BSDF")
    if bsdf is None:
        bsdf = nodes.new("ShaderNodeBsdfPrincipled")
        output = nodes.get("Material Output") or nodes.new("ShaderNodeOutputMaterial")
        mat_ref.node_tree.links.new(bsdf.outputs["BSDF"], output.inputs["Surface"])
    tex = nodes.new("ShaderNodeTexImage")
    tex.image = img
    tex.interpolation = "Closest"
    mat_ref.node_tree.links.new(tex.outputs["Color"], bsdf.inputs["Base Color"])
    obj.data.materials.append(mat_ref)
    return obj


def render_topdown_verify() -> None:
    if not RENDER_VERIFY:
        return
    os.makedirs(OUTPUT_DIR, exist_ok=True)
    image_path = find_reference_image()
    temp_plane = None
    if image_path:
        temp_plane = add_temporary_reference_plane(image_path)
        print("[VERIFY] 顶视图将叠加参考影像：%s" % image_path)
    else:
        print("[VERIFY] 未找到参考影像，渲染纯模型顶视图")

    cam_data = bpy.data.cameras.new("TEMP_TopCamera")
    cam = bpy.data.objects.new("TEMP_TopCamera", cam_data)
    col("99_TempReference").objects.link(cam)
    cam.location = (0.0, 0.0, 1300.0)
    cam.rotation_euler = (0.0, 0.0, 0.0)
    cam_data.type = "ORTHO"
    cam_data.ortho_scale = GROUND_H
    cam_data.clip_end = 5000.0
    bpy.context.scene.camera = cam

    scene = bpy.context.scene
    scene.render.resolution_x = 1024
    scene.render.resolution_y = 1024
    scene.render.resolution_percentage = 100
    scene.render.image_settings.file_format = "PNG"
    scene.render.filepath = VERIFY_PATH
    scene.render.film_transparent = False
    scene.render.engine = "BLENDER_WORKBENCH"
    try:
        scene.display.shading.light = "STUDIO"
        scene.display.shading.color_type = "TEXTURE" if image_path else "MATERIAL"
        scene.display.shading.show_shadows = True
    except Exception as exc:
        print("[VERIFY] Workbench 着色设置回退：%s" % exc)
    bpy.ops.render.render(write_still=True)
    print("[VERIFY] 顶视图已输出：%s" % VERIFY_PATH)

    # 关键：参考面与相机绝不进入 GLB
    for obj in (temp_plane, cam):
        if obj is not None:
            bpy.data.objects.remove(obj, do_unlink=True)


def export_glb() -> None:
    os.makedirs(OUTPUT_DIR, exist_ok=True)
    kwargs = dict(
        filepath=GLB_PATH,
        export_format="GLB",
        export_yup=True,
        export_apply=True,
        export_materials="EXPORT",
        export_draco_mesh_compression_enable=False,
    )
    try:
        bpy.ops.export_scene.gltf(**kwargs)
    except TypeError as exc:
        # 版本参数差异时显式告警并用最小稳定参数重试，绝不静默成功。
        print("[EXPORT] 完整参数不被当前 Blender 接受：%s" % exc)
        print("[EXPORT] 使用兼容参数重试（export_yup / export_apply / 无 Draco 保持不变）")
        bpy.ops.export_scene.gltf(
            filepath=GLB_PATH,
            export_format="GLB",
            export_yup=True,
            export_apply=True,
        )
    size_mb = os.path.getsize(GLB_PATH) / (1024.0 * 1024.0)
    print("[EXPORT] GLB：%s（%.2f MB）" % (GLB_PATH, size_mb))
    if size_mb > 15.0:
        print("[EXPORT] 警告：GLB 超过 15 MB 建议上限")


def main() -> None:
    print("[START] campus_fine_3d.py · Blender %s" % bpy.app.version_string)
    print("[SPACE] W=2047 H=2048 span=%.2fm x %.2fm origin=(1023.5,1024.0)"
          % (GROUND_W, GROUND_H))
    print("[SPACE] px_to_enu(1023.5,1024.0) = %s" % (px_to_enu(1023.5, 1024.0),))
    print_pixel_qa_table()

    clear_scene()
    init_collections()
    create_materials()

    global GEO_OVERRIDES
    GEO_OVERRIDES = load_geojson_overrides()

    build_all()
    obj_count, tri_count = qa_and_cleanup()
    print("[QA] 网格对象 %d 个，三角面 %d 个（建议区间 30,000-120,000）"
          % (obj_count, tri_count))

    render_topdown_verify()
    export_glb()
    print("[DONE] 校园 LOD2.5 模型与 GLB 导出完成")


if __name__ == "__main__":
    main()
