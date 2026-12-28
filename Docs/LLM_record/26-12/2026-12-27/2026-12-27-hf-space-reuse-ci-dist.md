# HF 全栈 Space 改为复用 GitHub Actions 预构建同源 `dist`

> **日期与时间**：2026-12-27（21:36+08:00）
> **状态**：已完成（YAML 解析与结构树门禁通过，待推送触发 CI/HF 验证）
> **关联范围**：
> - 新增 `deploy/Dockerfile.hf`、`deploy/Dockerfile.hf.dockerignore`
> - 修改 `.github/workflows/deploy.yml`
> - 同步 `Docs/Guide/project-structure.md`（若登记 `deploy/` 文件）
> - **保留不动**：`deploy/Dockerfile`、`deploy/Dockerfile.dockerignore`（供本地 `docker compose` 源码构建）。

---

## 1. 痛点与根因

- `sync-to-huggingface` 此前把 `frontend/` 源码推到 `NEGIAO/WebGIS` Docker Space，由 HF 构建机在 `CPU basic`（2 vCPU）共享节点上**重复执行 `npm ci` + `vite build`**，导致 `rendering chunks...` 耗时超过 5 分钟甚至假死；
- 同时增加了 Node 版本漂移风险（此前刚因容器内 Node 22 与 `engines.node >=24` 不一致构建失败）。

---

## 2. 方案与验收标准

1. **在 CI `build` job 同源构建 `dist-fullstack`**：复用已热身的 `node_modules`，在静态 Pages `dist` 打包后追加一次 `VITE_BACKEND_URL=/`、`VITE_TILE_PROXY_BASE_URL=https://vpn.negiao.cn` 的同源构建并上传 artifact `dist-fullstack`。
2. **新增 `deploy/Dockerfile.hf` 与 `deploy/Dockerfile.hf.dockerignore`**：去掉 `node:24` 前端构建阶段，直接 `COPY dist/ /usr/share/nginx/html`，与 `python:3.12-slim` + `uv sync` + `nginx` 组装成最终镜像（预计 HF 构建从 5+ 分钟降至 20–30 秒）。
3. **更新 `sync-to-huggingface`**：下载 `dist-fullstack` 到 `hf_deploy/dist`，不再向 HF Space 推送 `frontend/` 源码；保留完整 LFS 规则并覆盖 `dist/ShareData/**`；兜底校验二进制未裸入库。
4. **验收标准**：`deploy.yml` YAML 解析通过、LFS 规则覆盖 `dist/` 下所有二进制类型、`CheckStructureTree.py` 等相关门禁通过。

---

## 3. 验证结果

### Automated Verified

- **YAML 语法校验**：`.github/workflows/deploy.yml` `yaml.safe_load` PASS（5 个 job：`build`, `deploy-to-self`, `sync-to-main-repo`, `deploy-frontend-to-hf`, `sync-to-huggingface`）。
- **门禁**：`CheckStructureTree.py`（1086/1086，后端 205/205，TODO 46/46）与 `CheckDocumentation.py` 全部通过（`GATES=0,0`）。
- **本地兼容**：`deploy/Dockerfile` 与 `deploy/Dockerfile.dockerignore` 保持原样，不影响本地 `docker compose` 构建。

### Needs Real-Device / Manual Verification

- 提交并推送后，观察 GitHub Actions `build`（上传 `dist-fullstack`）→ `sync-to-huggingface` → HF Space `NEGIAO/WebGIS` 构建速度（预计从 5+ 分钟降至 ~20–30 秒）及运行健康状态。
