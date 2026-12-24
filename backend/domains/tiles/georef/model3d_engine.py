# -*- coding: utf-8 -*-
"""局部 GLB（Blender / 图生 3D）→ 3D Tiles 1.1 zip 的无损锚定引擎。

坐标约定（严格遵守）：
  Blender Z-up → glTF Y-up(+Y Up 导出) → Cesium 3D Tiles 自动还原为 ENU(Z-up)。
  因此 root.transform 只需要标准 ENU→ECEF 矩阵，禁止再手动画 X 轴 90° 旋转。
"""

from __future__ import annotations

from functools import lru_cache
import io
import json
import math
import struct
import zipfile
from typing import Any, Dict, Tuple

import numpy as np
from pyproj import CRS, Transformer

from .metadata import GeorefMetadata

MAX_MODEL_BYTES = 64 * 1024 * 1024
GLB_MAGIC = b"glTF"
_JSON_CHUNK = 0x4E4F534A
SCALE_MODES = ("metric_enu", "canvas_fit")


@lru_cache(maxsize=64)
def _cached_transformer(src_crs: str, dst_crs: str) -> Transformer:
    return Transformer.from_crs(src_crs, dst_crs, always_xy=True)


def _numeric_vec(value: Any, default: Tuple[float, ...], label: str) -> np.ndarray:
    """校验并转换 glTF 节点 TRS 数组：必须是与 default 等长的有限数值数组（畸形抛 ValueError）。"""
    if value is None:
        value = list(default)
    if not isinstance(value, (list, tuple)) or len(value) != len(default):
        raise ValueError(f"GLB 节点 {label} 必须是长度为 {len(default)} 的数值数组")
    try:
        arr = np.asarray(value, dtype=np.float64)
    except (TypeError, ValueError) as exc:
        raise ValueError(f"GLB 节点 {label} 含非数值") from exc
    if not np.all(np.isfinite(arr)):
        raise ValueError(f"GLB 节点 {label} 含非有限值")
    return arr


def _mat_from_node(node: Dict[str, Any]) -> np.ndarray:
    """节点 TRS / matrix → 4×4 局部变换矩阵（glTF 列主序）。"""
    raw_matrix = node.get("matrix")
    if raw_matrix is not None:
        if not isinstance(raw_matrix, list) or len(raw_matrix) != 16:
            raise ValueError("GLB 节点 matrix 必须是长度为 16 的数值数组")
        try:
            mat = np.asarray(raw_matrix, dtype=np.float64)
        except (TypeError, ValueError) as exc:
            raise ValueError("GLB 节点 matrix 含非数值") from exc
        if not np.all(np.isfinite(mat)):
            raise ValueError("GLB 节点 matrix 含非有限值")
        return mat.reshape((4, 4), order="F")
    t = _numeric_vec(node.get("translation"), (0.0, 0.0, 0.0), "translation")
    s = _numeric_vec(node.get("scale"), (1.0, 1.0, 1.0), "scale")
    q = _numeric_vec(node.get("rotation"), (0.0, 0.0, 0.0, 1.0), "rotation")
    x, y, z, w = q
    n = float(np.linalg.norm(q))
    if n > 0:
        x, y, z, w = x / n, y / n, z / n, w / n
    rot = np.array([
        [1 - 2 * (y * y + z * z), 2 * (x * y - z * w), 2 * (x * z + y * w)],
        [2 * (x * y + z * w), 1 - 2 * (x * x + z * z), 2 * (y * z - x * w)],
        [2 * (x * z - y * w), 2 * (y * z + x * w), 1 - 2 * (x * x + y * y)],
    ], dtype=np.float64)
    mat = np.eye(4, dtype=np.float64)
    mat[:3, :3] = rot @ np.diag(s)
    mat[:3, 3] = t
    return mat


def _parse_glb_enu_bounds(model_bytes: bytes) -> Tuple[np.ndarray, np.ndarray]:
    """解析 GLB JSON chunk 的默认 scene，返回 ENU 局部 AABB 的 min/max。

    采用 accessor.min/max + 节点 TRS 的 8 角点变换（纯 struct/json/numpy），
    不解析顶点流；AABB 会略保守，但对“画布适配/底面归零”足够且零重采样。
    """
    if len(model_bytes) < 20:
        raise ValueError("GLB 文件过短")
    magic, version, declared = struct.unpack_from("<4sII", model_bytes, 0)
    if magic != GLB_MAGIC or version != 2:
        raise ValueError("仅支持 glTF 2.0 的 .glb 文件")
    if declared > len(model_bytes):
        raise ValueError("GLB 声明长度超过实际字节数")
    offset, gltf = 12, None
    while offset + 8 <= declared:
        length, kind = struct.unpack_from("<II", model_bytes, offset)
        if offset + 8 + length > declared:
            raise ValueError("GLB chunk 长度越界")
        chunk = model_bytes[offset + 8: offset + 8 + length]
        if kind == _JSON_CHUNK:
            try:
                gltf = json.loads(chunk.decode("utf-8"))
            except (UnicodeDecodeError, json.JSONDecodeError) as exc:
                raise ValueError(f"GLB JSON chunk 非法：{exc}") from exc
            break
        offset += 8 + length
    if not isinstance(gltf, dict):
        raise ValueError("GLB 缺少 JSON chunk")

    def is_index(value: Any) -> bool:
        return isinstance(value, int) and not isinstance(value, bool)

    # 畸形 GLB 的顶层容器类型必须先校验：非数组 / 非对象条目会让后续遍历抛
    # AttributeError/TypeError 落到通用 500 分支，而契约要求畸形输入返回 400。
    containers: Dict[str, Any] = {}
    for key in ("nodes", "meshes", "accessors", "scenes"):
        value = gltf.get(key)
        if value is not None and not isinstance(value, list):
            raise ValueError(f"GLB 顶层 {key} 必须是数组")
        containers[key] = value or []
    nodes = containers["nodes"]
    meshes = containers["meshes"]
    accessors = containers["accessors"]
    scenes = containers["scenes"]

    # accessor.min/max 只能描述 base mesh 的静态包围盒。蒙皮、morph target 与 GPU 实例化
    # 都会在运行时改写顶点位置；若仍按静态 AABB 生成 region，Cesium 可能把模型整体裁掉。
    # 这类产物不被静默接受，改为明确拒绝并提示用户先在 Blender 里 Apply/A bake。
    extensions_used = gltf.get("extensionsUsed")
    if isinstance(extensions_used, list) and "EXT_mesh_gpu_instancing" in extensions_used:
        raise ValueError("不支持 EXT_mesh_gpu_instancing GLB：请先烘焙实例变换")
    for node in nodes:
        if not isinstance(node, dict):
            continue
        if node.get("skin") is not None:
            raise ValueError("不支持蒙皮 GLB：请先应用骨骼变换后再导出")
        node_extensions = node.get("extensions")
        if isinstance(node_extensions, dict) and "EXT_mesh_gpu_instancing" in node_extensions:
            raise ValueError("不支持 EXT_mesh_gpu_instancing GLB：请先烘焙实例变换")
    for mesh in meshes:
        if not isinstance(mesh, dict):
            continue
        primitives = mesh.get("primitives")
        for primitive in primitives if isinstance(primitives, list) else []:
            if isinstance(primitive, dict) and (primitive.get("targets") or []):
                raise ValueError("不支持 morph target GLB：请先应用形状键后再导出")

    scene_value = gltf.get("scene")
    scene_index = scene_value if is_index(scene_value) else 0
    if scene_index < 0 or scene_index >= len(scenes):
        scene_index = 0
    scene = scenes[scene_index] if scenes else None
    if scene is not None and not isinstance(scene, dict):
        raise ValueError("GLB scene 定义非法")
    scene_nodes = scene.get("nodes") if isinstance(scene, dict) else None
    if scene_nodes is not None and not isinstance(scene_nodes, list):
        raise ValueError("GLB scene.nodes 必须是数组")
    if scene_nodes is not None and len(scene_nodes) > 0:
        roots = scene_nodes
    else:
        # glTF 2.0 隐式根节点：未被任何 node.children 引用的节点（避免子节点被重复遍历）
        child_indices = {
            c
            for n in nodes
            if isinstance(n, dict) and isinstance(n.get("children"), list)
            for c in n["children"]
            if is_index(c)
        }
        roots = [i for i in range(len(nodes)) if i not in child_indices]

    gltf_min = np.full(3, np.inf, dtype=np.float64)
    gltf_max = np.full(3, -np.inf, dtype=np.float64)
    # glTF 2.0 §3.7.3.1 要求节点层级为森林：全局 visited 防止共享子节点 DAG 造成 O(2^N) 指数 DoS
    visited: set[int] = set()

    def visit(index: int, parent: np.ndarray) -> None:
        if index < 0 or index >= len(nodes):
            return
        if index in visited:
            return
        visited.add(index)
        node = nodes[index]
        if not isinstance(node, dict):
            return
        world = parent @ _mat_from_node(node)
        mesh_index = node.get("mesh")
        if is_index(mesh_index) and 0 <= mesh_index < len(meshes):
            mesh = meshes[mesh_index]
            primitives = mesh.get("primitives") if isinstance(mesh, dict) else None
            for prim in primitives if isinstance(primitives, list) else []:
                if not isinstance(prim, dict):
                    continue
                attributes = prim.get("attributes")
                pos = attributes.get("POSITION") if isinstance(attributes, dict) else None
                # 负索引在 Python 中会回绕到最后一个 accessor，必须显式拒绝
                if not is_index(pos) or pos < 0 or pos >= len(accessors):
                    continue
                acc = accessors[pos]
                if not isinstance(acc, dict):
                    continue
                lo, hi = acc.get("min"), acc.get("max")
                if not (isinstance(lo, list) and isinstance(hi, list) and len(lo) >= 3 and len(hi) >= 3):
                    continue
                try:
                    bounds = [
                        float(lo[0]), float(hi[0]),
                        float(lo[1]), float(hi[1]),
                        float(lo[2]), float(hi[2]),
                    ]
                except (TypeError, ValueError):
                    continue
                if not all(math.isfinite(v) for v in bounds):
                    continue
                for cx in (bounds[0], bounds[1]):
                    for cy in (bounds[2], bounds[3]):
                        for cz in (bounds[4], bounds[5]):
                            point = world @ np.array([cx, cy, cz, 1.0], dtype=np.float64)
                            gltf_min[:] = np.minimum(gltf_min, point[:3])
                            gltf_max[:] = np.maximum(gltf_max, point[:3])
        children = node.get("children")
        for child in children if isinstance(children, list) else []:
            if is_index(child):
                visit(child, world)

    for root in roots:
        if is_index(root):
            visit(root, np.eye(4, dtype=np.float64))

    if not np.all(np.isfinite(gltf_min)) or not np.all(np.isfinite(gltf_max)):
        raise ValueError("GLB 未找到可用的 POSITION accessor 边界（min/max）")

    # glTF(E,U,-N) → ENU(E,N,U)：x=x, y=-z, z=y
    corners = np.array([
        [gltf_min[0], gltf_min[1], gltf_min[2]],
        [gltf_min[0], gltf_min[1], gltf_max[2]],
        [gltf_min[0], gltf_max[1], gltf_min[2]],
        [gltf_min[0], gltf_max[1], gltf_max[2]],
        [gltf_max[0], gltf_min[1], gltf_min[2]],
        [gltf_max[0], gltf_min[1], gltf_max[2]],
        [gltf_max[0], gltf_max[1], gltf_min[2]],
        [gltf_max[0], gltf_max[1], gltf_max[2]],
    ], dtype=np.float64)
    enu = np.column_stack((corners[:, 0], -corners[:, 2], corners[:, 1]))
    return enu.min(axis=0), enu.max(axis=0)


def _enu_to_ecef_matrix(lon_deg: float, lat_deg: float, altitude_m: float) -> np.ndarray:
    """ENU(Z-up) → ECEF 4×4 变换矩阵（列向量约定）。"""
    lon, lat = math.radians(lon_deg), math.radians(lat_deg)
    transformer = _cached_transformer("EPSG:4979", "EPSG:4978")
    ox, oy, oz = transformer.transform(lon_deg, lat_deg, altitude_m)
    east = np.array([-math.sin(lon), math.cos(lon), 0.0])
    north = np.array([-math.sin(lat) * math.cos(lon), -math.sin(lat) * math.sin(lon), math.cos(lat)])
    up = np.array([math.cos(lat) * math.cos(lon), math.cos(lat) * math.sin(lon), math.sin(lat)])
    mat = np.eye(4, dtype=np.float64)
    mat[:3, 0], mat[:3, 1], mat[:3, 2] = east, north, up
    mat[:3, 3] = [ox, oy, oz]
    if not np.all(np.isfinite(mat)):
        raise RuntimeError("ENU→ECEF 矩阵含非有限值")
    # 正交性自检：旋转部分必须是正交矩阵
    rotation = mat[:3, :3]
    if not np.allclose(rotation.T @ rotation, np.eye(3), atol=1e-9):
        raise RuntimeError("ENU→ECEF 旋转矩阵非正交")
    return mat


def _region_from_local_bounds(
    enu_min: np.ndarray,
    enu_max: np.ndarray,
    root_transform: np.ndarray,
) -> list[float]:
    """由「变换后的模型 8 角点」求 3D Tiles region（弧度四至 + 椭球高区间）。

    heading 旋转、canvas_fit 缩放与 altitude 偏移都会让实际占用范围偏离原始影像幅面；
    若仍用未变换的幅面四至，Cesium 的视锥剔除可能在部分视角把模型整体裁掉。

    Args:
        enu_min/enu_max: 模型局部 ENU 包围盒最小/最大角点（米）。
        root_transform: 列向量约定的 ENU→ECEF 4×4 根变换（已含 heading 与局部缩放）。

    Returns:
        `[west, south, east, north, min_height, max_height]`。
    """
    ecef_to_geo = _cached_transformer("EPSG:4978", "EPSG:4979")
    lons: list[float] = []
    lats: list[float] = []
    heights: list[float] = []
    for ex in (float(enu_min[0]), float(enu_max[0])):
        for ny in (float(enu_min[1]), float(enu_max[1])):
            for uz in (float(enu_min[2]), float(enu_max[2])):
                point = root_transform @ np.array([ex, ny, uz, 1.0], dtype=np.float64)
                lon, lat, height = ecef_to_geo.transform(point[0], point[1], point[2])
                if not all(math.isfinite(float(v)) for v in (lon, lat, height)):
                    raise ValueError("模型包围区域换算为 WGS84 时出现非有限值")
                lons.append(float(lon))
                lats.append(float(lat))
                heights.append(float(height))
    west, east = min(lons), max(lons)
    south, north = min(lats), max(lats)
    # 平面墙/扁平几何允许极小 epsilon 扩展，避免误拒合法 2D 平面模型
    eps = 1e-7
    if west == east:
        west -= eps
        east += eps
    if south == north:
        south -= eps
        north += eps
    if not (west < east and south < north):
        raise ValueError("模型包围区域退化，无法生成合法 region")
    return [
        math.radians(west), math.radians(south),
        math.radians(east), math.radians(north),
        min(heights), max(heights),
    ]


def restore_model3d_tileset(
    model_bytes: bytes,
    metadata: GeorefMetadata,
    scale_mode: str = "metric_enu",
    altitude_m: float = 0.0,
    heading_deg: float = 0.0,
) -> Dict[str, Any]:
    """把局部 GLB 锚定为 3D Tiles 1.1 zip（tileset.json + model.glb）。

    Returns:
        `{zip_bytes, true_width_m, true_height_m, scale, ...}`。
    """
    if scale_mode not in SCALE_MODES:
        raise ValueError(f"scale_mode 必须是 {', '.join(SCALE_MODES)} 之一")
    if not model_bytes:
        raise ValueError("GLB 文件为空")
    if len(model_bytes) > MAX_MODEL_BYTES:
        raise ValueError("GLB 文件超过 64MB 上限")
    if not all(math.isfinite(float(v)) for v in (altitude_m, heading_deg)):
        raise ValueError("altitude_m / heading_deg 必须是有限数值")

    enu_min, enu_max = _parse_glb_enu_bounds(model_bytes)

    cx_proj = metadata.x0 + 0.5 * metadata.width_m
    cy_proj = metadata.y0 - 0.5 * metadata.height_m
    # sidecar 的 crs 来自用户上传：无效 CRS / 坐标不可换算属输入错误（400），
    # 不能让 pyproj 的 CRSError 落到通用 500 分支并回显内部细节。
    src_crs_key = metadata.crs or metadata.crs_wkt
    try:
        to_wgs84 = _cached_transformer(src_crs_key, "EPSG:4326")
        lon_c, lat_c = to_wgs84.transform(cx_proj, cy_proj)
    except Exception as exc:
        raise ValueError(f"坐标元数据 CRS 无法转换到 WGS84：{metadata.crs}") from exc
    if not (math.isfinite(lon_c) and math.isfinite(lat_c)):
        raise ValueError("影像中心投影坐标无法转换为 WGS84")

    # 仅 Web Mercator（EPSG:3857 等别名）需乘 cos(lat) 消除墨卡托投影拉伸；UTM/CGCS2000 等本身即真实米制
    is_web_mercator = False
    try:
        epsg = CRS.from_user_input(src_crs_key).to_epsg()
        if epsg in (3857, 900913, 3785):
            is_web_mercator = True
        elif epsg is None:
            norm_crs = str(metadata.crs or "").strip().upper()
            is_web_mercator = norm_crs in {"EPSG:3857", "EPSG:900913", "EPSG:3785"}
    except Exception:
        norm_crs = str(metadata.crs or "").strip().upper()
        is_web_mercator = norm_crs in {"EPSG:3857", "EPSG:900913", "EPSG:3785"}
    if is_web_mercator:
        lat_scale = math.cos(math.radians(lat_c))
        if lat_scale <= 0:
            raise ValueError("影像中心纬度无法计算真实地面尺度")
    else:
        lat_scale = 1.0
    true_width_m = metadata.width_m * lat_scale
    true_height_m = metadata.height_m * lat_scale

    # heading：绕 ENU 的 Z（上）轴旋转
    heading = math.radians(float(heading_deg))
    m_heading = np.eye(4, dtype=np.float64)
    m_heading[0, 0] = m_heading[1, 1] = math.cos(heading)
    m_heading[0, 1] = -math.sin(heading)
    m_heading[1, 0] = math.sin(heading)

    m_local = np.eye(4, dtype=np.float64)
    scale = 1.0
    if scale_mode == "canvas_fit":
        dx, dy = float(enu_max[0] - enu_min[0]), float(enu_max[1] - enu_min[1])
        if dx <= 0 or dy <= 0:
            raise ValueError("GLB 水平包围盒无效，无法执行 canvas_fit")
        scale = min(true_width_m / dx, true_height_m / dy)
        cx_local = (enu_min[0] + enu_max[0]) / 2.0
        cy_local = (enu_min[1] + enu_max[1]) / 2.0
        min_z = float(enu_min[2])
        m_translate = np.eye(4, dtype=np.float64)
        m_translate[:3, 3] = [-cx_local, -cy_local, -min_z]
        m_scale = np.diag([scale, scale, scale, 1.0])
        m_local = m_scale @ m_translate

    m_enu = _enu_to_ecef_matrix(lon_c, lat_c, float(altitude_m))
    root_transform = m_enu @ m_heading @ m_local
    if not np.all(np.isfinite(root_transform)):
        raise RuntimeError("生成的 root.transform 含非有限值")
    # 包围区域按变换后的 8 角点求包络，覆盖 heading 旋转 / canvas_fit 缩放 / altitude 偏移
    region = _region_from_local_bounds(enu_min, enu_max, root_transform)

    tileset = {
        "asset": {
            "version": "1.1",
            "extras": {
                "georef": {
                    "center_lon": float(lon_c),
                    "center_lat": float(lat_c),
                    "scale_mode": scale_mode,
                    "true_width_m": float(true_width_m),
                    "true_height_m": float(true_height_m),
                    "altitude_m": float(altitude_m),
                    "heading_deg": float(heading_deg),
                    "auto_scale": float(scale),
                },
            },
        },
        "geometricError": float(max(true_width_m, true_height_m)),
        "root": {
            "transform": [float(v) for v in root_transform.flatten(order="F")],
            "boundingVolume": {"region": region},
            "refine": "ADD",
            "geometricError": 0.0,
            "content": {"uri": "model.glb"},
        },
    }

    buffer = io.BytesIO()
    with zipfile.ZipFile(buffer, "w") as archive:
        # tileset.json 用 DEFLATE 压缩；model.glb 已高度二进制压缩，用 ZIP_STORED 省去数秒无意义 CPU 压缩
        archive.writestr(
            "tileset.json",
            json.dumps(tileset, ensure_ascii=False, separators=(",", ":")),
            compress_type=zipfile.ZIP_DEFLATED,
        )
        archive.writestr("model.glb", model_bytes, compress_type=zipfile.ZIP_STORED)

    return {
        "zip_bytes": buffer.getvalue(),
        "true_width_m": true_width_m,
        "true_height_m": true_height_m,
        "scale": scale,
        "scale_mode": scale_mode,
        "center_lon": float(lon_c),
        "center_lat": float(lat_c),
    }
