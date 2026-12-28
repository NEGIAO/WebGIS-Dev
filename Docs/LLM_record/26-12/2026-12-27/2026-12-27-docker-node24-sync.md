# 修复 HF Space Docker 构建失败：将镜像 Node 版本同步升级至 24

> **日期与时间**：2026-12-27（21:25+08:00）
> **状态**：已完成（配置核验通过，待推送触发 HF Space 重建）
> **关联范围**：`deploy/Dockerfile`、`deploy/docker-compose.yml`

---

## 1. 根因定位

HF Space 构建在**阶段一（前端构建 `web-build`）**退出（并非后端运行时崩溃）：
- `frontend/package.json` 的 `engines.node` 已升级为 `">=24 <25"`（且 `frontend/.nvmrc` 为 `24`，GitHub Actions 均通过 `node-version-file: 'frontend/.nvmrc'` 使用 Node 24）；
- `vite.config.ts` 的 `assertToolchainAligned()` 检测到容器内 Node 为 `22.24.0`，不满足 `>=24 <25`，直接报错退出 `exit code: 1`；
- 漏改位置：`deploy/Dockerfile:21` 与 `deploy/docker-compose.yml:61` 仍为 `node:22-bookworm-slim`。

---

## 2. 方案与验收标准

将 `deploy/Dockerfile` 与 `deploy/docker-compose.yml` 中的 `node:22-bookworm-slim` 同步改为 `node:24-bookworm-slim`；确认仓库内无其他遗留 `node:22` 构建配置。

---

## 3. 验证结果

### Automated Verified

- `git grep -n "node:22" -- deploy/ .github/ frontend/ backend/ Docs/Guide/ Docs/Architecture/` 无任何命中（EXIT 1，已清理干净）。
- 仅修改 `deploy/Dockerfile:21` 与 `deploy/docker-compose.yml:61` 两处镜像标签，未改动后端代码。

### Needs Real-Device / Manual Verification

- 本次未执行 Docker 构建（需远端推送触发 HF Space 重建确认阶段一 `npm run build` 通过）。
