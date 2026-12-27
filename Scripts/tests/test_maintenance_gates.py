"""维护门禁集成 fixture：故意违规必须以非零退出，而非只打印告警。"""
from __future__ import annotations

from pathlib import Path
import importlib.util
import json
import os
import subprocess
import sys
import tempfile
import unittest

SCRIPTS = Path(__file__).resolve().parents[1]


class GateFixtures(unittest.TestCase):
    """用独立临时源码/文档树检验扫描器边界，不触碰实际工作区。"""

    def run_gate(
        self,
        script: str,
        *args: str,
        cwd: Path | None = None,
        env: dict[str, str] | None = None,
    ) -> subprocess.CompletedProcess[str]:
        """以真实 CLI 运行门禁，捕获退出码与 UTF-8 诊断输出。"""
        run_env = {**os.environ, **env} if env else None
        return subprocess.run(
            [sys.executable, "-X", "utf8", "-B", str(SCRIPTS / script), *args],
            cwd=cwd, capture_output=True, text=True, encoding="utf-8", check=False, env=run_env,
        )

    def put(self, root: Path, relative: str, content: str = "") -> Path:
        """写入 fixture 文件，自动建立限定在临时目录中的父目录。"""
        path = root / relative
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(content, encoding="utf-8")
        return path

    def domain_fixture(self, domain: str, source: str, suffix: str = "ts") -> subprocess.CompletedProcess[str]:
        """构造单文件领域源码并调用实际 CLI。"""
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            self.put(root, f"domains/{domain}/case.{suffix}", source)
            return self.run_gate("CheckDomainDeps.py", str(root))

    def test_domain_blocks_single_double_dynamic_and_reexports(self):
        """引号样式、类型导入、动态导入和重导出都不能穿过领域边界。"""
        cases = (
            "import value from '@ol/value';",
            'import type { Value } from "@cesium-domain/value";',
            'const panel = import("@ol/panel.vue");',
            "import '@ol/side-effect';",
            "export { value } from '@ol/value';",
            "export * from \"@cesium-domain/value\";",
            "const view = import(`@ol/view.vue`);",
            "import value from '../ol/value';",
            "import value from '@/domains/ol/value';",
        )
        for source in cases:
            with self.subTest(source=source):
                result = self.domain_fixture("common", source)
                self.assertEqual(result.returncode, 1, result.stdout + result.stderr)
                self.assertIn("TOTAL: 1", result.stdout)

    def test_domain_blocks_engine_cross_imports(self):
        """OL 与 Cesium 互相依赖也必须阻断。"""
        for domain, source in (("ol", "import x from '@cesium-domain/x';"), ("cesium", "import x from '@ol/x';")):
            with self.subTest(domain=domain):
                self.assertEqual(self.domain_fixture(domain, source).returncode, 1)

    def test_comments_strings_and_vue_markup_do_not_report(self):
        """说明注释、普通字符串和 Vue 模板不是模块依赖。"""
        source = """// import value from '@ol/ignored';
/* export { value } from "@cesium-domain/ignored"; */
const example = "import value from '@ol/ignored';";
const url = "https://example.test/*keep-string*/";
import value from '@common/value';
"""
        result = self.domain_fixture("common", source)
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        vue = """<!-- <script>import x from '@ol/comment';</script> -->
<template><p>import x from '@ol/template';</p></template>
<script lang="ts">import value from '@common/value';</script>
"""
        result = self.domain_fixture("common", vue, "vue")
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)

    def test_comment_between_dynamic_import_tokens_is_still_checked(self):
        """跳过注释不应吞掉真正的动态导入。"""
        result = self.domain_fixture("common", 'const p = import(/* chunk */ "@ol/panel.vue");')
        self.assertEqual(result.returncode, 1, result.stdout + result.stderr)

    def test_allowed_common_import_and_missing_root(self):
        """允许引擎消费 common；错误路径不能作为通过。"""
        self.assertEqual(self.domain_fixture("ol", "import x from '@common/x';").returncode, 0)
        with tempfile.TemporaryDirectory() as directory:
            result = self.run_gate("CheckDomainDeps.py", str(Path(directory) / "missing"))
            self.assertEqual(result.returncode, 2, result.stdout + result.stderr)

    def documentation_fixture(self, root: Path) -> None:
        """建立最小后端结构与索引，注释中的 ghost 路径不应触发检查。"""
        self.put(root, "backend/app.py", "pass")
        self.put(root, "backend/api/routes.py", "pass")
        self.put(root, "backend/data/runtime.json", "{}")
        self.put(root, "backend/.venv/private.py", "pass")
        self.put(root, "Docs/Guide/backend-structure.md", """# 后端
正文引用 `ghost.py` 不属于树条目。
```text
backend/
├── app.py # 示例引用 omitted.py
└── api/
    └── routes.py
```
""")
        self.put(root, "Docs/TODO/work-plan.md", "# plan")
        self.put(root, "Docs/TODO/README.md", "| 文件 | 状态 |\n|---|---|\n| `work-plan.md` | 实施中 |\n")

    def test_documentation_valid_tree_excludes_runtime_and_explanations(self):
        """真正树条目通过，运行时/虚拟环境与正文引用均不计入。"""
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            self.documentation_fixture(root)
            result = self.run_gate("CheckDocumentation.py", "--root", str(root))
            self.assertEqual(result.returncode, 0, result.stdout + result.stderr)

    def test_documentation_new_source_and_ghost_relative_path_fail(self):
        """漏后端文件与错误目录条目即使同名，也必须失败。"""
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            self.documentation_fixture(root)
            self.put(root, "backend/api/unregistered.py", "pass")
            result = self.run_gate("CheckDocumentation.py", "--root", str(root))
            self.assertEqual(result.returncode, 1, result.stdout + result.stderr)
            self.assertIn("api/unregistered.py", result.stdout)
            (root / "backend/api/unregistered.py").unlink()
            tree = root / "Docs/Guide/backend-structure.md"
            tree.write_text(tree.read_text(encoding="utf-8").replace("    └── routes.py", "    └── deeper/routes.py"), encoding="utf-8")
            result = self.run_gate("CheckDocumentation.py", "--root", str(root))
            self.assertEqual(result.returncode, 1, result.stdout + result.stderr)
            self.assertIn("api/deeper/routes.py", result.stdout)

    def test_documentation_missing_todo_index_fails(self):
        """正文提到方案名不足以满足表格索引覆盖。"""
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            self.documentation_fixture(root)
            index = root / "Docs/TODO/README.md"
            index.write_text("正文提到 `work-plan.md`，但未登记索引表。", encoding="utf-8")
            result = self.run_gate("CheckDocumentation.py", "--root", str(root))
            self.assertEqual(result.returncode, 1, result.stdout + result.stderr)
            self.assertIn("work-plan.md", result.stdout)

    def test_linked_forwarding_plan_is_indexed(self):
        """归档正文的旧路径转向页允许通过链接形式索引。"""
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            self.documentation_fixture(root)
            index = root / "Docs/TODO/README.md"
            index.write_text("| [`work-plan.md`](archive/work-plan.md) | 已归档 |", encoding="utf-8")
            result = self.run_gate("CheckDocumentation.py", "--root", str(root))
            self.assertEqual(result.returncode, 0, result.stdout + result.stderr)

    def test_config_registry_f2_catches_helper_vite_keys(self):
        """publicRuntime.ts 经 helper 间接传入的 VITE_ key 也必须登记于 deploy/.env.example。"""
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            self.put(root, "backend/config/catalog.py", "CONFIG_CATALOG = {}\n")
            self.put(root, "deploy/.env.example", "VITE_KNOWN_FLAG=1\n")
            self.put(
                root,
                "frontend/src/config/publicRuntime.ts",
                "\n".join([
                    "export const A = positiveNumberEnv('VITE_UNREGISTERED_TIMEOUT', 1000);",
                    "export const B = csvEnv('VITE_UNREGISTERED_URLS', []);",
                    "export const C = import.meta.env.VITE_KNOWN_FLAG;",
                ]),
            )
            failed = self.run_gate("CheckConfigRegistry.py", "--root", str(root))
            self.assertEqual(failed.returncode, 1, failed.stdout + failed.stderr)
            self.assertIn("VITE_UNREGISTERED_TIMEOUT", failed.stdout)
            self.assertIn("VITE_UNREGISTERED_URLS", failed.stdout)

            self.put(
                root,
                "deploy/.env.example",
                "VITE_KNOWN_FLAG=1\nVITE_UNREGISTERED_TIMEOUT=1000\nVITE_UNREGISTERED_URLS=\n",
            )
            passed = self.run_gate("CheckConfigRegistry.py", "--root", str(root))
            self.assertEqual(passed.returncode, 0, passed.stdout + passed.stderr)

    def test_config_registry_f2_checks_vite_config_ts(self):
        """frontend/vite.config.ts 中读取的 VITE_ key 未登记时必须阻断。"""
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            self.put(root, "backend/config/catalog.py", "CONFIG_CATALOG = {}\n")
            self.put(root, "deploy/.env.example", "")
            self.put(root, "frontend/vite.config.ts", "const flag = process.env.VITE_BUILD_CUSTOM_FLAG;\n")
            result = self.run_gate("CheckConfigRegistry.py", "--root", str(root))
            self.assertEqual(result.returncode, 1, result.stdout + result.stderr)
            self.assertIn("VITE_BUILD_CUSTOM_FLAG", result.stdout)

    def test_portrayal_assets_have_narrow_ui_exemptions(self):
        """地图纹理豁免不扩散到业务组件；预设令牌豁免只影响颜色计数。"""
        spec = importlib.util.spec_from_file_location("ui_gate_fixture", SCRIPTS / "CheckUiConventions.py")
        assert spec and spec.loader
        gate = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(gate)
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            self.put(root, "domains/common/portrayal/presets.ts", "const token = '#123456';")
            self.put(root, "domains/cesium/services/portrayal/cesiumEntityCompiler.ts", "const texture = '<svg><path fill=\"#123456\"/></svg>';")
            self.put(root, "domains/common/ui/Example.vue", "<template><svg fill=\"#abcdef\"/></template>")
            gate.SRC = str(root)
            errors, counts, _ = gate.scan()
            self.assertEqual(errors, [])
            self.assertEqual(counts["inline_svg"], 1)
            self.assertEqual(counts["hardcoded_hex"], 2)

    def test_check_app_import_protects_domains_first_party_package(self):
        """domains/ 是 tiles 域顶层第一方包，缺失时必须 loud 失败而不是被 MagicMock 桩化。"""
        spec = importlib.util.spec_from_file_location(
            "check_app_import_fixture", SCRIPTS.parent / "backend" / "scripts" / "check_app_import.py"
        )
        assert spec and spec.loader
        gate = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(gate)
        self.assertIn("domains", gate.FIRST_PARTY)
        self.assertIn("domains", (gate.__doc__ or ""))

    def test_bundle_budget_gate_ratchet_blocks_growth(self):
        """包体积门禁：本地 --update 拒绝；CI 可收紧；真实增长超出容差必须失败且拒绝抬高基线。"""
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            dist = root / "dist"
            baseline = root / "baseline.json"
            ci_env = {"CI": "true"}
            self.put(dist, "index.html", '<script type="module" src="./assets/index-aaa.js"></script>')
            self.put(dist, "assets/index-aaa.js", 'import{a}from"./dep-bbb.js";console.log(a);')
            self.put(dist, "assets/dep-bbb.js", "export const a=" + "1+" * 300 + "0;")

            local_update = self.run_gate(
                "CheckBundleBudget.py", "--dist", str(dist), "--baseline", str(baseline), "--update", env={"CI": "0"}
            )
            self.assertEqual(local_update.returncode, 2, local_update.stdout + local_update.stderr)
            self.assertIn("拒绝更新基线", local_update.stdout)

            init_res = self.run_gate(
                "CheckBundleBudget.py", "--dist", str(dist), "--baseline", str(baseline), "--update", env=ci_env
            )
            self.assertEqual(init_res.returncode, 0, init_res.stdout + init_res.stderr)

            pass_res = self.run_gate("CheckBundleBudget.py", "--dist", str(dist), "--baseline", str(baseline))
            self.assertEqual(pass_res.returncode, 0, pass_res.stdout + pass_res.stderr)

            # 注入不可压缩增长（gzip 后 > 0.5 kB 容差），硬指标 entry_closure 必须失败
            growth = "".join(f"{i * 7919 % 65536:04x}" for i in range(1200))
            self.put(
                dist,
                "assets/index-aaa.js",
                'import{a}from"./dep-bbb.js";console.log(a,"' + growth + '");',
            )
            grow_res = self.run_gate("CheckBundleBudget.py", "--dist", str(dist), "--baseline", str(baseline))
            self.assertEqual(grow_res.returncode, 1, grow_res.stdout + grow_res.stderr)
            self.assertIn("entry_closure_gzip_kb", grow_res.stdout)
            refuse_res = self.run_gate(
                "CheckBundleBudget.py", "--dist", str(dist), "--baseline", str(baseline), "--update", env=ci_env
            )
            self.assertEqual(refuse_res.returncode, 1, refuse_res.stdout + refuse_res.stderr)

            allow_res = self.run_gate(
                "CheckBundleBudget.py",
                "--dist", str(dist),
                "--baseline", str(baseline),
                "--update",
                "--allow-increase",
                env=ci_env,
            )
            self.assertEqual(allow_res.returncode, 0, allow_res.stdout + allow_res.stderr)

            # 已登记硬指标在当前构建缺失时，--update 必须拒绝并保留基线原值
            data = json.loads(baseline.read_text(encoding="utf-8"))
            data["landing_view_closure_gzip_kb"] = 10.0
            baseline.write_text(json.dumps(data, indent=2), encoding="utf-8")
            drop_res = self.run_gate(
                "CheckBundleBudget.py", "--dist", str(dist), "--baseline", str(baseline), "--update", env=ci_env
            )
            self.assertEqual(drop_res.returncode, 2, drop_res.stdout + drop_res.stderr)
            self.assertIn("拒绝更新基线", drop_res.stdout)
            self.assertIn("landing_view_closure_gzip_kb", drop_res.stdout)
            kept = json.loads(baseline.read_text(encoding="utf-8"))
            self.assertEqual(kept.get("landing_view_closure_gzip_kb"), 10.0)

    def test_bundle_budget_gate_advisory_metric_does_not_block(self):
        """entry_js 单分片仅告警：超出基线不得阻断门禁；硬指标缺失基线必须失败。"""
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            dist = root / "dist"
            baseline = root / "baseline.json"
            self.put(dist, "index.html", '<script type="module" src="./assets/index-aaa.js"></script>')
            self.put(dist, "assets/index-aaa.js", 'import{a}from"./dep-bbb.js";console.log(a);')
            self.put(dist, "assets/dep-bbb.js", "export const a=" + "1+" * 300 + "0;")

            init_res = self.run_gate(
                "CheckBundleBudget.py", "--dist", str(dist), "--baseline", str(baseline), "--update", env={"CI": "true"}
            )
            self.assertEqual(init_res.returncode, 0, init_res.stdout + init_res.stderr)

            data = json.loads(baseline.read_text(encoding="utf-8"))
            data["entry_js_gzip_kb"] = round(data["entry_js_gzip_kb"] - 10.0, 2)
            baseline.write_text(json.dumps(data, indent=2), encoding="utf-8")
            warn_res = self.run_gate("CheckBundleBudget.py", "--dist", str(dist), "--baseline", str(baseline))
            self.assertEqual(warn_res.returncode, 0, warn_res.stdout + warn_res.stderr)
            self.assertIn("WARN", warn_res.stdout)
            self.assertIn("告警指标", warn_res.stdout)

            data["landing_view_closure_gzip_kb"] = 10.0
            baseline.write_text(json.dumps(data, indent=2), encoding="utf-8")
            missing_res = self.run_gate("CheckBundleBudget.py", "--dist", str(dist), "--baseline", str(baseline))
            self.assertEqual(missing_res.returncode, 1, missing_res.stdout + missing_res.stderr)
            self.assertIn("MISSING", missing_res.stdout)

    def test_arch_guardrails_blocks_cycles_shims_vue_and_oversized(self):
        """架构防腐化门禁：阻断循环依赖、遗留桶回归、新增纯通配垫片、大内联 Vue 脚本与超长文件。"""
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            baseline = root / "arch-baseline.json"
            self.put(root, "frontend/src/a.ts", "export const a = 1;\n")
            self.put(root, "backend/pkg/__init__.py", "")
            self.put(root, "backend/pkg/one.py", "X = 1\n")

            init_res = self.run_gate("CheckArchGuardrails.py", "--root", str(root), "--baseline", str(baseline), "--update", "--allow-init")
            self.assertEqual(init_res.returncode, 0, init_res.stdout + init_res.stderr)
            self.assertEqual(self.run_gate("CheckArchGuardrails.py", "--root", str(root), "--baseline", str(baseline)).returncode, 0)

            # 1) 循环依赖
            self.put(root, "frontend/src/a.ts", "import { b } from './b';\nexport const a = b;\n")
            self.put(root, "frontend/src/b.ts", "import { a } from './a';\nexport const b = a;\n")
            res = self.run_gate("CheckArchGuardrails.py", "--root", str(root), "--baseline", str(baseline))
            self.assertEqual(res.returncode, 1, res.stdout + res.stderr)
            self.assertIn("前端循环依赖", res.stdout)
            self.put(root, "frontend/src/a.ts", "export const a = 1;\n")
            self.put(root, "frontend/src/b.ts", "export const b = 2;\n")

            # 2) 遗留桶回归
            self.put(root, "frontend/src/stores/index.ts", "export const x = 1;\n")
            res = self.run_gate("CheckArchGuardrails.py", "--root", str(root), "--baseline", str(baseline))
            self.assertEqual(res.returncode, 1, res.stdout + res.stderr)
            self.assertIn("遗留聚合桶禁止回归", res.stdout)
            (root / "frontend/src/stores/index.ts").unlink()

            # 3) 新增纯通配垫片
            self.put(root, "frontend/src/shim.ts", "export * from './a';\nexport * from './b';\nexport * from './c';\n")
            res = self.run_gate("CheckArchGuardrails.py", "--root", str(root), "--baseline", str(baseline))
            self.assertEqual(res.returncode, 1, res.stdout + res.stderr)
            self.assertIn("新增纯通配重导出垫片", res.stdout)
            (root / "frontend/src/shim.ts").unlink()

            # 4) Vue 内联脚本超过 150 行
            body = "\n".join(f"const v{i} = {i};" for i in range(155))
            self.put(root, "frontend/src/Big.vue", f"<template><div/></template>\n<script setup lang=\"ts\">\n{body}\n</script>\n")
            res = self.run_gate("CheckArchGuardrails.py", "--root", str(root), "--baseline", str(baseline))
            self.assertEqual(res.returncode, 1, res.stdout + res.stderr)
            self.assertIn("Vue 内联脚本超过 150 行", res.stdout)
            (root / "frontend/src/Big.vue").unlink()

            # 5) 新增超长 TS 文件
            self.put(root, "frontend/src/huge.ts", "\n".join(f"export const x{i} = {i};" for i in range(705)))
            res = self.run_gate("CheckArchGuardrails.py", "--root", str(root), "--baseline", str(baseline))
            self.assertEqual(res.returncode, 1, res.stdout + res.stderr)
            self.assertIn("新增超长 TS 文件", res.stdout)

    def test_structure_tree_detects_duplicate_basename_drift(self):
        """同名文件（如两个 index.ts）漏登记其中一个时必须报错。"""
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            self.put(root, "frontend/src/a/index.ts", "")
            self.put(root, "frontend/src/b/index.ts", "")
            self.put(
                root,
                "Docs/Guide/frontend-structure.md",
                "```text\nsrc/\n└── a/\n    └── index.ts\n```\n",
            )
            res = self.run_gate("CheckStructureTree.py", "--root", str(root))
            self.assertEqual(res.returncode, 1, res.stdout + res.stderr)
            self.assertIn("同名计数漂移 1", res.stdout)

    def test_config_registry_b2_effective_helpers_and_b5_default_drift(self):
        """get_effective_int 未登记触发 B2；字面量默认值与 catalog 不一致触发 B5。"""
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            self.put(
                root,
                "backend/config/catalog.py",
                "CONFIG_CATALOG = {'SAMPLE_LIMIT': {'layer': 'L1', 'default': 10, 'secret': False, 'description': 'limit'}}\n",
            )
            self.put(root, "deploy/.env.example", "SAMPLE_LIMIT=10\n")
            self.put(
                root,
                "backend/app_sample.py",
                "from config import get_effective_int\n"
                "A = get_effective_int('UNREG_EFF_KEY', 5)\n"
                "B = get_effective_int('SAMPLE_LIMIT', 99)\n",
            )
            fail_res = self.run_gate("CheckConfigRegistry.py", "--root", str(root))
            self.assertEqual(fail_res.returncode, 1, fail_res.stdout + fail_res.stderr)
            self.assertIn("UNREG_EFF_KEY", fail_res.stdout)
            self.assertIn("[B5]", fail_res.stdout)
            self.assertIn("99 != catalog 10", fail_res.stdout)

            self.put(
                root,
                "backend/app_sample.py",
                "from config import get_effective_int\nB = get_effective_int('SAMPLE_LIMIT', 10)\n",
            )
            ok_res = self.run_gate("CheckConfigRegistry.py", "--root", str(root))
            self.assertEqual(ok_res.returncode, 0, ok_res.stdout + ok_res.stderr)


if __name__ == "__main__":
    unittest.main()
