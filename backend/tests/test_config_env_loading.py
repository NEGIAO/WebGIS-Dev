from __future__ import annotations

import os
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from config import load as config_load


class ConfigEnvLoadingTests(unittest.TestCase):
    def test_flattened_subtree_layout_loads_env_from_app_root(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            container_root = Path(temp_dir) / "container-root"
            app_dir = Path(temp_dir) / "app"
            container_root.mkdir()
            app_dir.mkdir()
            (app_dir / ".env").write_text(
                "GUEST_PASSWORD=from-flat-env\n", encoding="utf-8"
            )

            with (
                patch.dict(os.environ, {}, clear=True),
                patch.object(config_load, "PROJECT_ROOT", container_root),
                patch.object(config_load, "BACKEND_DIR", app_dir),
            ):
                config_load.load_project_env()
                self.assertEqual(os.environ.get("GUEST_PASSWORD"), "from-flat-env")

    def test_local_compose_layout_loads_root_env_local(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            container_root = Path(temp_dir) / "container-root"
            app_dir = Path(temp_dir) / "app"
            container_root.mkdir()
            app_dir.mkdir()
            (container_root / ".env.local").write_text(
                "GUEST_PASSWORD=from-local-env\n", encoding="utf-8"
            )

            with (
                patch.dict(os.environ, {"APP_ENV": "development"}, clear=True),
                patch.object(config_load, "PROJECT_ROOT", container_root),
                patch.object(config_load, "BACKEND_DIR", app_dir),
            ):
                config_load.load_project_env()
                self.assertEqual(os.environ.get("GUEST_PASSWORD"), "from-local-env")

    def test_explicit_backend_env_file_takes_priority(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            root = Path(temp_dir)
            explicit_env = root / "deployment.env"
            explicit_env.write_text(
                "GUEST_PASSWORD=from-explicit-env\n", encoding="utf-8"
            )

            with (
                patch.dict(
                    os.environ,
                    {"BACKEND_ENV_FILE": str(explicit_env)},
                    clear=True,
                ),
                patch.object(config_load, "PROJECT_ROOT", root / "project"),
                patch.object(config_load, "BACKEND_DIR", root / "backend"),
            ):
                config_load.load_project_env()
                self.assertEqual(
                    os.environ.get("GUEST_PASSWORD"), "from-explicit-env"
                )

    def test_process_environment_is_not_overwritten(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            root = Path(temp_dir)
            env_file = root / ".env"
            env_file.write_text("GUEST_PASSWORD=from-file\n", encoding="utf-8")

            with (
                patch.dict(
                    os.environ,
                    {
                        "BACKEND_ENV_FILE": str(env_file),
                        "GUEST_PASSWORD": "from-secret",
                    },
                    clear=True,
                ),
                patch.object(config_load, "PROJECT_ROOT", root / "project"),
                patch.object(config_load, "BACKEND_DIR", root / "backend"),
            ):
                config_load.load_project_env()
                self.assertEqual(os.environ.get("GUEST_PASSWORD"), "from-secret")

    def test_catalog_defaults_are_authoritative_for_drift_keys(self) -> None:
        """配置默认漂移回归：catalog 登记默认是权威默认值，未设 env 时 get_int 必须回退它。

        - GUEST_IDENTITY_RETENTION_DAYS: 7（代码兜底与任务默认已对齐 7，不再用旧 90）
        - AGENT_MAX_TOKENS: 65536（deploy/.env* 的 32768 是部署显式覆盖，不是默认）
        - PRESENCE_IDLE_CHALLENGE_SECONDS: 300（deploy/.env 的 1800 是生产覆盖，不是默认）
        """
        from config.catalog import CONFIG_CATALOG

        self.assertEqual(CONFIG_CATALOG["GUEST_IDENTITY_RETENTION_DAYS"]["default"], 7)
        self.assertEqual(CONFIG_CATALOG["AGENT_MAX_TOKENS"]["default"], 65536)
        self.assertEqual(CONFIG_CATALOG["PRESENCE_IDLE_CHALLENGE_SECONDS"]["default"], 300)

        with patch.dict(os.environ, {}, clear=True):
            self.assertEqual(config_load.get_int("GUEST_IDENTITY_RETENTION_DAYS"), 7)
            self.assertEqual(config_load.get_int("AGENT_MAX_TOKENS"), 65536)
            self.assertEqual(config_load.get_int("PRESENCE_IDLE_CHALLENGE_SECONDS"), 300)


if __name__ == "__main__":
    unittest.main()
