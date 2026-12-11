"""坐标往返限流回归单测（V3.7.28）。

背景：`/api/georef/{export,restore}` 按用户决策**不扣下载配额**，但单次 `export`
最多抓 256 片瓦片、`restore` 要解码最大 8192px 图片。没有频率闸时一个登录账号即可
把后端当作免费瓦片抓取 / 图片解码服务。本测试锁定滑动窗口的四条不变量：

1. 窗口内前 N 次放行，第 N+1 次拒绝；
2. 被拒绝的请求**不写窗口**（否则持续重试会把窗口越推越远，形成惩罚性滚雪球）；
3. `retry_after` 落在 `1..WINDOW_SECONDS` 内（供 `Retry-After` 头直接使用）；
4. 不同主体互不影响，`reset_subject` 可单独清空。
"""

import sys
import unittest
from pathlib import Path
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from domains.tiles.georef import throttle


class GeorefThrottleTest(unittest.TestCase):
    """滑动窗口限流的核心行为。"""

    def setUp(self) -> None:
        throttle._buckets.clear()
        self._clock = 1000.0
        self._patches = [
            mock.patch.object(throttle, 'MAX_REQUESTS', 3),
            mock.patch.object(throttle, 'WINDOW_SECONDS', 60),
            mock.patch.object(throttle, '_now', side_effect=lambda: self._clock),
        ]
        for patcher in self._patches:
            patcher.start()

    def tearDown(self) -> None:
        for patcher in self._patches:
            patcher.stop()
        throttle._buckets.clear()

    def test_allows_up_to_limit_then_rejects(self) -> None:
        for index in range(3):
            allowed, retry_after = throttle.try_acquire('user-a')
            self.assertTrue(allowed, f'第 {index + 1} 次应放行')
            self.assertEqual(retry_after, 0)

        allowed, retry_after = throttle.try_acquire('user-a')
        self.assertFalse(allowed, '第 4 次应被拒绝')
        self.assertGreaterEqual(retry_after, 1)

    def test_rejected_request_does_not_extend_window(self) -> None:
        """连续被拒的请求不得推后窗口，否则重试会无限延长封锁。"""
        for _ in range(3):
            throttle.try_acquire('user-b')

        first_reject = throttle.try_acquire('user-b')[1]
        for _ in range(5):
            throttle.try_acquire('user-b')
        later_reject = throttle.try_acquire('user-b')[1]

        self.assertEqual(first_reject, later_reject, '重试不应改变剩余等待时间')

    def test_window_slides_after_expiry(self) -> None:
        for _ in range(3):
            throttle.try_acquire('user-c')
        self.assertFalse(throttle.try_acquire('user-c')[0])

        self._clock += 61
        allowed, _ = throttle.try_acquire('user-c')
        self.assertTrue(allowed, '窗口过期后应重新放行')

    def test_subjects_are_isolated_and_resettable(self) -> None:
        for _ in range(3):
            throttle.try_acquire('user-d')

        self.assertFalse(throttle.try_acquire('user-d')[0])
        self.assertTrue(throttle.try_acquire('user-e')[0], '其他主体不应被连带限流')

        throttle.reset_subject('user-d')
        self.assertTrue(throttle.try_acquire('user-d')[0], 'reset 后应恢复放行')

    def test_retry_after_within_window(self) -> None:
        for _ in range(3):
            throttle.try_acquire('user-f')
        _, retry_after = throttle.try_acquire('user-f')
        self.assertGreaterEqual(retry_after, 1)
        self.assertLessEqual(retry_after, 60, 'retry_after 不得超过窗口长度')


if __name__ == '__main__':
    unittest.main()
