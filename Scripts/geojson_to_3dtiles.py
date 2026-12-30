# -*- coding: utf-8 -*-
"""GeoJSON 建筑白模 -> 3D Tiles 1.1 四叉树 ZIP 离线切片 CLI。"""

from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

_BACKEND_DIR = Path(__file__).resolve().parent.parent / "backend"
if str(_BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(_BACKEND_DIR))

from domains.tiles.georef.baimo_tiles_engine import (  # noqa: E402
    DEFAULT_MAX_DEPTH,
    DEFAULT_MAX_LEAF_FEATURES,
    slice_geojson_to_3dtiles,
)


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        description="将 WGS84 GeoJSON 建筑面切片为 3D Tiles 1.1 ZIP 包"
    )
    parser.add_argument("input", type=Path, help="输入 GeoJSON 文件路径")
    parser.add_argument("-o", "--output", type=Path, required=True, help="输出 ZIP 文件路径")
    parser.add_argument("--max-leaf", type=int, default=DEFAULT_MAX_LEAF_FEATURES, help="单瓦片最大要素数")
    parser.add_argument("--max-depth", type=int, default=DEFAULT_MAX_DEPTH, help="四叉树最大深度")
    parser.add_argument("--default-height", type=float, default=0.0, help="缺失高度时的默认高度（米）")
    parser.add_argument("--color", type=str, default="#6E8296", help="建筑填充色（#RGB / #RRGGBB）")
    args = parser.parse_args(argv)

    if args.output.resolve() == args.input.resolve():
        print(f"Error: output path must differ from input path: {args.output}", file=sys.stderr)
        return 2

    try:
        raw = args.input.read_text(encoding="utf-8-sig")
    except (OSError, UnicodeDecodeError) as exc:
        print(f"Error: failed to read input file '{args.input}': {exc}", file=sys.stderr)
        return 2

    try:
        geojson_data = json.loads(raw)
    except (json.JSONDecodeError, RecursionError) as exc:
        print(f"Error: invalid GeoJSON in '{args.input}': {exc}", file=sys.stderr)
        return 2

    try:
        result = slice_geojson_to_3dtiles(
            geojson_data,
            max_leaf_features=args.max_leaf,
            max_depth=args.max_depth,
            default_height_m=args.default_height,
            fill_color=args.color,
            dataset_name=args.input.stem,
        )
    except ValueError as exc:
        print(f"Error: {exc}", file=sys.stderr)
        return 2

    zip_bytes: bytes = result["zip_bytes"]
    try:
        args.output.parent.mkdir(parents=True, exist_ok=True)
        args.output.write_bytes(zip_bytes)
    except OSError as exc:
        print(f"Error: failed to write output file '{args.output}': {exc}", file=sys.stderr)
        return 1

    print(
        f"Done: features={result['feature_count']} tiles={result['tile_count']} "
        f"size={len(zip_bytes)} bytes -> {args.output}"
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
