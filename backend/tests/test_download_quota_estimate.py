"""下载配额估算的坐标系一致性回归单测（V3.7.28）。

覆盖一条经济面硬约束：**瓦片数估算必须先把 bbox 归一到 EPSG:4326**。

修复前的缺陷：
    `create_download_task` 与 `GET /api/download/estimate-tiles` 直接把请求里的
    bbox 交给 `_estimate_tile_count`，而该函数按经纬度算瓦片范围。当调用方传
    `bbox_crs=EPSG:3857`（米制，数量级 1e7）时，`bbox4326_to_tile_range` 会把
    经度 `_clamp` 到 ±180、纬度到 ±85，四个角全部塌缩到同一瓦片 → 瓦片数恒为 1。

后果：
    预扣额度按 1 片瓦片计费，实际下载数千片后「补扣差额」因用户额度不足必然失败，
    日志只留一条 warning，形成静默的配额绕过。

本测试锁定两条不变量：
    1. 3857 输入经 `_normalize_bbox` 后与等价 4326 输入得到**相同**瓦片数；
    2. 未归一化的 3857 输入确实会退化成 1（防止有人「优化」掉归一化步骤而测试静默通过）。
"""

import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from domains.tiles.download.download import _estimate_tile_count, _normalize_bbox

# 约 3km × 2km 的范围，位于郑州附近（与人工验证时使用的坐标一致）
BBOX_3857 = [12680000.0, 4080000.0, 12683000.0, 4082000.0]
BBOX_4326 = [113.90638, 34.38043, 113.93333, 34.39526]
ZOOM = 17


class EstimateTileCountCrsTest(unittest.TestCase):
    """`_estimate_tile_count` 的输入必须已是 EPSG:4326。"""

    def test_3857_bbox_is_converted_before_estimate(self) -> None:
        """归一化后的 3857 输入应与等价 4326 输入得到同一瓦片数。"""
        normalized = _normalize_bbox(BBOX_3857, 'EPSG:3857')
        from_3857 = _estimate_tile_count(list(normalized), 1.0, zoom=ZOOM)
        from_4326 = _estimate_tile_count(BBOX_4326, 1.0, zoom=ZOOM)

        self.assertGreater(from_3857, 1, "归一化后不应再退化为单瓦片")
        self.assertEqual(
            from_3857,
            from_4326,
            f'3857 与 4326 口径不一致：{from_3857} vs {from_4326}',
        )

    def test_raw_3857_bbox_is_rejected(self) -> None:
        """未归一化的米制 bbox 必须被显式拒绝，而不是静默塌缩成 1 片。

        修复前它会返回 1（四个角被 clamp 到同一瓦片），调用方拿到一个「看起来正常」
        的错误数字；现在改为抛 ValueError，让漏掉归一化的调用方在开发期就炸掉。
        """
        with self.assertRaises(ValueError):
            _estimate_tile_count(BBOX_3857, 1.0, zoom=ZOOM)

    def test_4326_bbox_passthrough_is_unchanged(self) -> None:
        """EPSG:4326 输入归一化后数值不变，避免引入回归。"""
        normalized = _normalize_bbox(BBOX_4326, 'EPSG:4326')
        for expected, actual in zip(BBOX_4326, normalized):
            self.assertAlmostEqual(expected, actual, places=5)


if __name__ == '__main__':
    unittest.main()
