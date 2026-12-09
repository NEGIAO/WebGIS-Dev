"""
管理员「今日用量」按配额主体查询的回归单测（V3.7.26）。

背景：`api_usage_daily.username` 存的是配额主体（`quota_subject`），游客为 `guest_uid`
而非展示名 `guest_<no>`。修复前 `_get_user_today_usage_sync` 直接按展示名查询，
游客用量恒为 0、角色回落 registered（限额口径错）。
"""

import sqlite3
import sys
import unittest
from pathlib import Path
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from api import api_management as api_mgmt


class TodayUsageSubjectTests(unittest.TestCase):
    def _make_conn(self) -> sqlite3.Connection:
        conn = sqlite3.connect(":memory:")
        conn.row_factory = sqlite3.Row
        conn.execute("CREATE TABLE users (username TEXT PRIMARY KEY, role TEXT)")
        conn.execute(
            "CREATE TABLE guest_identity_records "
            "(guest_uid TEXT, username TEXT, role TEXT)"
        )
        conn.execute(
            "CREATE TABLE api_usage_daily "
            "(username TEXT, usage_date TEXT, calls INTEGER)"
        )
        return conn

    def test_guest_usage_is_read_via_guest_uid(self):
        conn = self._make_conn()
        conn.execute(
            "INSERT INTO guest_identity_records VALUES ('guest_abc123', 'guest_7', 'guest')"
        )
        conn.execute(
            "INSERT INTO api_usage_daily VALUES ('guest_abc123', ?, 4)",
            (api_mgmt._utc_date_str(),),
        )

        with mock.patch.object(api_mgmt, "_db_connection", return_value=conn):
            result = api_mgmt._get_user_today_usage_sync("guest_7")

        self.assertEqual(result["used"], 4)
        self.assertEqual(result["role"], "guest")
        # 游客展示名保持原样，不把内部 uid 暴露给管理面板
        self.assertEqual(result["username"], "guest_7")

    def test_registered_user_still_queried_by_username(self):
        conn = self._make_conn()
        conn.execute("INSERT INTO users VALUES ('alice', 'registered')")
        conn.execute(
            "INSERT INTO api_usage_daily VALUES ('alice', ?, 9)",
            (api_mgmt._utc_date_str(),),
        )

        with mock.patch.object(api_mgmt, "_db_connection", return_value=conn):
            result = api_mgmt._get_user_today_usage_sync("alice")

        self.assertEqual(result["used"], 9)
        self.assertEqual(result["role"], "registered")

    def test_unknown_user_degrades_to_zero(self):
        conn = self._make_conn()

        with mock.patch.object(api_mgmt, "_db_connection", return_value=conn):
            result = api_mgmt._get_user_today_usage_sync("nobody")

        self.assertEqual(result["used"], 0)
        self.assertEqual(result["username"], "nobody")


if __name__ == "__main__":
    unittest.main()
