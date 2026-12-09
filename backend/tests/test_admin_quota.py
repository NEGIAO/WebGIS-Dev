"""
管理员配额扣减回归单测（V3.7.26）。

背景：修复前 admin 在 get_role_daily_quota 返回 None（无限额）、
_consume_api_quota_sync 提前返回且不写 api_usage_daily，导致管理员
「今日 API 配额」恒不变。修复后 admin 与其他角色共用扣减/封顶链路，
默认每日 9999，可经 L2 system_config.api_admin_daily_quota 覆盖。
"""

import sqlite3
import sys
import unittest
from pathlib import Path
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from api.auth import constants as auth_constants
from api.auth import quota as quota_module


class AdminQuotaMappingTests(unittest.TestCase):
    def test_admin_default_quota_is_9999(self):
        with mock.patch(
            "api.auth.system_config._get_system_config_value_sync", return_value=""
        ):
            self.assertEqual(auth_constants.get_role_daily_quota("admin"), 9999)

    def test_admin_quota_l2_override(self):
        with mock.patch(
            "api.auth.system_config._get_system_config_value_sync", return_value="500"
        ):
            self.assertEqual(auth_constants.get_role_daily_quota("admin"), 500)

    def test_normalized_admin_role_not_downgraded_to_registered(self):
        # 回归：二次 normalize_role(role, None) 曾把已归一化的 "admin" 降级为 registered
        with mock.patch(
            "api.auth.system_config._get_system_config_value_sync", return_value=""
        ):
            self.assertEqual(auth_constants.get_role_daily_quota("admin"), 9999)
            self.assertEqual(auth_constants.get_role_daily_quota("registered"), 1000)


class AdminQuotaConsumeTests(unittest.TestCase):
    def _make_conn(self) -> sqlite3.Connection:
        conn = sqlite3.connect(":memory:")
        conn.row_factory = sqlite3.Row
        conn.execute(
            "CREATE TABLE api_usage_daily "
            "(username TEXT, role TEXT, usage_date TEXT, calls INTEGER, "
            "updated_at TEXT, PRIMARY KEY(username, usage_date))"
        )
        conn.execute(
            "CREATE TABLE user_metrics "
            "(username TEXT PRIMARY KEY, total_api_calls INTEGER, updated_at TEXT)"
        )
        return conn

    @staticmethod
    def _patched(conn, date="2026-12-09"):
        # 隔离运行时 L2 配置：本机 system_config 可能已被管理面板写入非默认值，
        # 单测断言的是「缺省 9999」语义，不能依赖开发库当前状态。
        return (
            mock.patch.object(quota_module, "_db_connection", return_value=conn),
            mock.patch.object(quota_module, "_ensure_user_metric_row_sync"),
            mock.patch.object(quota_module, "_utc_date_str", return_value=date),
            mock.patch(
                "api.auth.system_config._get_system_config_value_sync",
                return_value="",
            ),
        )

    def test_admin_consumption_is_persisted(self):
        conn = self._make_conn()
        p1, p2, p3, p4 = self._patched(conn)
        with p1, p2, p3, p4:
            result = quota_module._consume_api_quota_sync("admin", "admin", "admin", cost=3)

        self.assertTrue(result["allowed"])
        self.assertEqual(result["used"], 3)
        self.assertEqual(result["limit"], 9999)
        self.assertEqual(result["remaining"], 9996)
        row = conn.execute(
            "SELECT calls FROM api_usage_daily WHERE username = 'admin'"
        ).fetchone()
        self.assertEqual(dict(row)["calls"], 3)

    def test_admin_quota_capped_at_limit(self):
        conn = self._make_conn()
        conn.execute(
            "INSERT INTO api_usage_daily VALUES ('admin', 'admin', '2026-12-09', 10001, '')"
        )
        p1, p2, p3, p4 = self._patched(conn)
        with p1, p2, p3, p4:
            result = quota_module._consume_api_quota_sync("admin", "admin", "admin", cost=1)

        self.assertFalse(result["allowed"])
        self.assertEqual(result["used"], 9999)
        self.assertEqual(result["remaining"], 0)


if __name__ == "__main__":
    unittest.main()
