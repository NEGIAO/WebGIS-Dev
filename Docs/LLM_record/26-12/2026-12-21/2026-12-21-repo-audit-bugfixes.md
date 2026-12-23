# 2026-12-21 仓库体检缺陷修复

## 背景与问题清单

基于本仓库只读体检结果，用户确认 `51.la` 的 `hashMode` **保持为 `true`**，并要求修复其余已定位的 bug 与失败测试：

1. **后端 SQLite 存活/损坏探测在 SQLite 3.45+ 上失效**
   - 位置：`backend/api/auth/db.py`（快路径 `SELECT 1`）与 `backend/tests/test_db_transient_corruption.py`（`test_exhausted_corruption_resets_storage_ready_flag`）。
   - 根因：在 SQLite 3.45.1（Ubuntu 24.04 / Linux 容器环境）下，`SELECT 1` 不读取数据库文件头，即使文件是纯垃圾字节也返回 `[(1,)]`，导致：
     - 单元测试 `test_exhausted_corruption_resets_storage_ready_flag` 报 `AssertionError: DatabaseError not raised`；
     - 生产快路径探测无法在借出连接时检出文件头损坏。
2. **51.la `hashMode` 保持 `true` 且注释/测试自相矛盾**
   - 位置：`frontend/public/min-enhanced.js`、`frontend/tests/config/analyticsHashMode.test.ts`。
   - 根因：`min-enhanced.js` 注释同时包含“必须关闭”与“不能关闭”两句相互矛盾的说明，且 `analyticsHashMode.test.ts` 仍断言 `hashMode: false`。按用户确认决策保持 `hashMode: true`，清理矛盾注释并同步测试断言。
3. **前端 CRS 描述测试未显式固定语言环境**
   - 位置：`frontend/tests/crs/multiCrsImport.test.ts`。
   - 根因：`describeCrsForConfirm` 使用 `translate(...)` 随界面语言输出中文/英文；在英文/无中文 locale 的 Node 环境中默认返回英文，导致断言 `'UTM 投影'` 与 `'ESRI 投影坐标系'` 失败。
4. **`backend/pyproject.toml` 与 `uv.lock` 未声明测试依赖**
   - 位置：`backend/pyproject.toml`、`backend/uv.lock`、`deploy/Dockerfile`。
   - 根因：`pytest` 与 `pytest-asyncio` 未列入依赖，全新环境下直接执行 `cd backend && uv run pytest -q` 会落回全局 pipx 的 pytest 并因缺少项目依赖收集失败（44 个错误）。

## 拟定修复方案

1. `backend/api/auth/db.py`：快路径探测由 `SELECT 1` 改为 `SELECT name FROM sqlite_master LIMIT 1`，并同步注释（触发读文件头/schema 页以在获取时检出文件级损坏）。
2. `backend/tests/test_db_transient_corruption.py`：`test_exhausted_corruption_resets_storage_ready_flag` 改用 `SELECT name FROM sqlite_master LIMIT 1` 触发真实的 `DatabaseError`。
3. `frontend/public/min-enhanced.js`：保留 `hashMode: true`，清理互相矛盾的注释。
4. `frontend/tests/config/analyticsHashMode.test.ts`：更新测试名称与断言为锁定 `hashMode: true`。
5. `frontend/tests/crs/multiCrsImport.test.ts`：在依赖中文文案的用例/describe 中显式设置 `zh-CN` 语言环境（与既有 `georefPromptPresets.test.ts` 写法保持一致），并在结束后恢复原语言或使用独立 `beforeAll`/`afterAll`。
6. `backend/pyproject.toml`：新增 `[dependency-groups] dev = ["pytest>=8.0.0", "pytest-asyncio>=0.24.0"]`；`deploy/Dockerfile` 第 72 行改为 `RUN uv sync --no-cache --no-dev`，保持生产镜像精简；同步更新 `backend/uv.lock`。

## 不在本次改动范围

- `frontend/stats.html` 取消 Git 追踪涉及 `git rm --cached` 写操作，遵循 `AGENTS.md` Git 所有权红线，不代执行，留给用户自行处理。

## 验收标准

- 后端：`cd backend && uv run pytest -q` 全量通过（无 `--with` 临时参数）。
- 前端：`cd frontend && npm run typecheck && npx eslint src --max-warnings=0 && npx vitest run` 全量通过。
- 仓库门禁：`CheckStructureTree`、`CheckDocumentation`、`CheckConfigRegistry`、`CheckDomainDeps`、`CheckVueParadigm`、`CheckUiConventions`、`CheckVersionConsistency` 全部通过。

## 验证结果

- Automated Verified：
  - 后端 `cd backend && uv lock && uv run pytest -q`：**551 passed, 0 failed, 7 warnings, 24 subtests passed**（无需 `--with` 临时参数）。
  - 前端 `cd frontend && npm run typecheck && npx eslint src --max-warnings=0 && npx vitest run tests/config/analyticsHashMode.test.ts tests/crs/multiCrsImport.test.ts`：**通过**（`typecheck`、`eslint --max-warnings=0`、`analyticsHashMode` 1/1、`multiCrsImport` 14/14）。
  - 仓库门禁（`CheckStructureTree` / `CheckDocumentation` / `CheckConfigRegistry` / `CheckDomainDeps` / `CheckVueParadigm` / `CheckUiConventions` / `CheckVersionConsistency`）：**全部通过**。
- Needs Real-Device / Manual Verification：
  - Docker 构建验证（`deploy/Dockerfile` 新增 `--no-dev` 未在本地构建镜像验证）。
  - `frontend/stats.html` 仍待用户自行决定执行 `git rm --cached frontend/stats.html`。
