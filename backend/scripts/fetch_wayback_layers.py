"""
ESRI Wayback World Imagery 动态图层获取工具

功能：
  1. 从 ESRI 服务自动拉取所有历史影像快照的日期↔ID 映射
  2. 生成瓦片 URL 模板（占位符顺序为 {z}/{y}/{x}，即 TileMatrix/TileRow/TileCol）
  3. 生成前端 basemap 配置代码或 JSON 数据

用法：
  python fetch_wayback_layers.py             # 默认：输出包含日期和瓦片 URL 模板的列表
  python fetch_wayback_layers.py --urls      # 同上
  python fetch_wayback_layers.py --pure-urls # 仅输出瓦片 URL 模板列表（每行一个 URL）
  python fetch_wayback_layers.py --json      # 输出 JSON 格式
  python fetch_wayback_layers.py --code      # 输出 TypeScript (basemapConfig.ts) 代码片段

数据来源：
  MapServer?f=json 返回的 Selection 数组（后端仅缓存并适配该元数据，不中转瓦片）

ESRI 官方服务端 URL：
  https://wayback-a.maptiles.arcgis.com/arcgis/rest/services/World_Imagery/WMTS/1.0.0/default028mm/MapServer?f=json

官方标准 WMTS（外部 GIS 客户端 / ArcGIS Pro / QGIS 共享请直接使用，无需自建封装）：
  https://wayback.maptiles.arcgis.com/arcgis/rest/services/World_Imagery/MapServer/WMTS/1.0.0/WMTSCapabilities.xml

瓦片 URL 模板（{z}/{y}/{x} 行/列顺序，不是常见的标准 XYZ {z}/{x}/{y}）：
  https://wayback-a.maptiles.arcgis.com/arcgis/rest/services/World_Imagery/WMTS/1.0.0/default028mm/MapServer/tile/{layer_id}/{z}/{y}/{x}
"""

import json
import sys
import urllib.request
import urllib.error
from datetime import datetime

# 源数据 URL（旧版 Selection 接口，作为回退）
SOURCE_URL = (
    "https://wayback-a.maptiles.arcgis.com/arcgis/rest/services/"
    "World_Imagery/WMTS/1.0.0/default028mm/MapServer?f=json"
)

# 官方 Wayback 完整配置 JSON（含每期 metadataLayerUrl 与 layerIdentifier）
WAYBACK_CONFIG_URL = (
    "https://s3-us-west-2.amazonaws.com/config.maptiles.arcgis.com/waybackconfig.json"
)

# 官方 Wayback tilemap 变更探测基址
WAYBACK_TILEMAP_BASE_URL = (
    "https://wayback.maptiles.arcgis.com/arcgis/rest/services/"
    "World_Imagery/MapServer/tilemap"
)

# 瓦片 URL 模板（{z}/{y}/{x} 为 TileMatrix/TileRow/TileCol 顺序）
TILE_URL_TEMPLATE = (
    "https://wayback-a.maptiles.arcgis.com/arcgis/rest/services/"
    "World_Imagery/WMTS/1.0.0/default028mm/MapServer/tile/{layer_id}/{z}/{y}/{x}"
)

# 占位符顺序标记：前端/外部消费方据此区分非标准 XYZ 行/列顺序
TILE_SCHEME = "zyx"

# ESRI 官方 WMTS 1.0.0 Capabilities（对外共享与 ArcGIS Pro / QGIS 加载入口）
WMTS_CAPABILITIES_URL = (
    "https://wayback.maptiles.arcgis.com/arcgis/rest/services/"
    "World_Imagery/MapServer/WMTS/1.0.0/WMTSCapabilities.xml"
)


def normalize_wayback_url(raw_url):
    """将 ESRI http:// URL 规范化为 https://，避免禁重定向客户端撞 301。"""
    text = str(raw_url or "").strip()
    if text.lower().startswith("http://"):
        rest = text[7:]
        authority = rest.split("/", 1)[0].split("?", 1)[0].split("#", 1)[0].lower()
        if not (
            authority == "localhost"
            or authority.startswith("localhost:")
            or authority == "127.0.0.1"
            or authority.startswith("127.0.0.1:")
            or authority == "[::1]"
            or authority.startswith("[::1]:")
        ):
            return f"https://{rest}"
    return text


def _extract_wayback_date(name):
    """从 'World Imagery (Wayback YYYY-MM-DD)' 中提取日期字符串。"""
    text = str(name or "")
    marker = "(Wayback "
    idx = text.find(marker)
    if idx < 0:
        return ""
    rest = text[idx + len(marker):]
    end = rest.find(")")
    if end < 0:
        return ""
    return rest[:end].strip()


def _sort_entries_desc(entries):
    """按日期倒序、再按 release_num 数值倒序排列。"""
    def sort_key(e):
        try:
            dt = datetime.strptime(e["date"], "%Y-%m-%d")
        except (ValueError, IndexError):
            dt = datetime.min
        try:
            rid = int(e.get("layer_id") or 0)
        except (TypeError, ValueError):
            rid = 0
        return (dt, rid)

    entries.sort(key=sort_key, reverse=True)
    return entries


def parse_wayback_config_entries(config_map):
    """
    解析官方 waybackconfig.json 对象，返回按日期倒序的列表。
    每条：{ "date", "layer_id", "code", "name", "metadata_layer_url" }
    """
    if not isinstance(config_map, dict):
        return []
    entries = []
    for key, item in config_map.items():
        if not isinstance(item, dict):
            continue
        layer_id = str(key or "").strip()
        if not layer_id.isdigit() or int(layer_id) <= 0:
            continue
        name = str(item.get("itemTitle") or "").strip()
        date_str = _extract_wayback_date(name)
        if not date_str:
            continue
        code = str(item.get("layerIdentifier") or "").strip()
        metadata_url = normalize_wayback_url(item.get("metadataLayerUrl") or "").rstrip("/")
        entries.append({
            "date": date_str,
            "layer_id": layer_id,
            "code": code,
            "name": name,
            "metadata_layer_url": metadata_url,
        })
    return _sort_entries_desc(entries)


def fetch_selection():
    """从 ESRI 服务拉取 Selection 数组"""
    req = urllib.request.Request(SOURCE_URL, headers={"User-Agent": "curl/8.0"})
    try:
        with urllib.request.urlopen(req, timeout=30) as resp:
            data = json.loads(resp.read().decode("utf-8"))
            return data.get("Selection", [])
    except urllib.error.URLError as e:
        print(f"网络错误: {e}", file=sys.stderr)
        sys.exit(1)
    except json.JSONDecodeError as e:
        print(f"JSON 解析失败: {e}", file=sys.stderr)
        sys.exit(1)


def parse_entries(selection):
    """
    解析 Selection 条目，返回按日期排序的列表。
    每条：{ "date": "2014-02-20", "layer_id": "10", "code": "WB_2014_R01", "name": "..." }
    """
    entries = []
    for item in selection:
        name = item.get("Name", "")
        layer_id = item.get("M", "")
        code = item.get("ID", "")
        # 从 Name 中提取日期: "World Imagery (Wayback 2026-08-05)" → "2026-08-05"
        date_str = name.split("Wayback ")[-1].rstrip(")") if "Wayback" in name else ""
        entries.append({
            "date": date_str,
            "layer_id": str(layer_id),
            "code": code,
            "name": name,
        })
    # 按日期倒序（最新在前）
    def sort_key(e):
        try:
            return datetime.strptime(e["date"], "%Y-%m-%d")
        except (ValueError, IndexError):
            return datetime.min
    entries.sort(key=sort_key, reverse=True)
    return entries


def build_xyz_url(layer_id):
    """构建单图层的标准 XYZ 瓦片 URL（包含 {z}/{y}/{x}）"""
    return TILE_URL_TEMPLATE.replace("{layer_id}", str(layer_id))


def output_xyz_urls(entries, pure=False):
    """输出标准 XYZ URL 列表"""
    if pure:
        # 纯 URL 模式：每行一个 URL，方便批量导入或脚本读取
        for e in entries:
            print(build_xyz_url(e["layer_id"]))
    else:
        # 可读表格模式：带日期和 Layer ID
        print(f"\n{'='*110}")
        print(f"  ESRI Wayback World Imagery — 标准 XYZ 瓦片 URL 清单")
        print(f"  总计: {len(entries)} 个时间快照")
        print(f"{'='*110}\n")
        print(f"{'快照日期':<14} | {'Layer ID':<10} | {'标准 XYZ 瓦片 URL 模板'}")
        print(f"{'-'*14}-+-{'-'*10}-+-{'-'*80}")
        for e in entries:
            url = build_xyz_url(e["layer_id"])
            print(f"{e['date']:<14} | {e['layer_id']:<10} | {url}")
        print(f"\n{'='*110}\n")


def output_json(entries):
    """输出包含瓦片 URL 模板与官方 WMTS 入口的 JSON 结构"""
    layers = []
    for e in entries:
        tile_url = build_xyz_url(e["layer_id"])
        layers.append({
            "date": e["date"],
            "layer_id": e["layer_id"],
            "code": e["code"],
            "name": e["name"],
            "tile_url_template": tile_url,
            "tile_scheme": TILE_SCHEME,
            "xyz_url": tile_url,
        })

    result = {
        "total": len(entries),
        "url_template": TILE_URL_TEMPLATE,
        "tile_scheme": TILE_SCHEME,
        "wmts_capabilities_url": WMTS_CAPABILITIES_URL,
        "source_url": SOURCE_URL,
        "layers": layers,
    }
    print(json.dumps(result, ensure_ascii=False, indent=2))


def output_code(entries):
    """输出可直接粘贴到 TS 配置文件的代码片段"""
    lines = []
    lines.append("// ============================================================")
    lines.append(f"// ESRI Wayback World Imagery — 动态生成 ({len(entries)} 个时间快照)")
    lines.append("// 生成时间: " + datetime.now().strftime("%Y-%m-%d %H:%M"))
    lines.append("// 数据来源: " + SOURCE_URL)
    lines.append("// ============================================================")
    lines.append("")

    by_year = {}
    for e in entries:
        year = e["date"][:4]
        by_year.setdefault(year, []).append(e)

    for year in sorted(by_year.keys(), reverse=True):
        year_entries = by_year[year]
        lines.append(f"    // ===== {year}年 ({len(year_entries)} 个快照) =====")
        for e in year_entries:
            date_slug = e["date"].replace("-", "_")
            safe_id = f"wayback_{date_slug}"
            url = build_xyz_url(e["layer_id"])
            lines.append(f"    {{")
            lines.append(f"        id: '{safe_id}',")
            lines.append(f"        name: 'ESRI Wayback {e['date']}',")
            lines.append(f"        category: 'imagery',")
            lines.append(f"        group: 'ESRI Online',")
            lines.append(f"        url: '{url}',")
            lines.append(f"        serviceType: 'xyz',")
            lines.append(f"        createSource: () => prioritizeTileSourceRequest(new XYZ({{ url: '{url}' }})),")
            lines.append(f"    }},")
            lines.append("")

    print("\n".join(lines))


def main():
    print("正在从 ESRI 服务拉取 Wayback 历史影像数据...", file=sys.stderr)
    selection = fetch_selection()
    entries = parse_entries(selection)
    print(f"成功获取 {len(entries)} 个时间快照\n", file=sys.stderr)

    if "--json" in sys.argv:
        output_json(entries)
    elif "--code" in sys.argv:
        output_code(entries)
    elif "--pure-urls" in sys.argv:
        output_xyz_urls(entries, pure=True)
    else:
        # 默认或使用 --urls 参数
        output_xyz_urls(entries, pure=False)


if __name__ == "__main__":
    main()