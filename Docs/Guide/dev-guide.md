# 开发指南与贡献指南

> 📌 本文件由根 [README](../../README.md) 的「开发指南」「贡献指南」章节拆分而来。返回 [README 首页](../../README.md)。
>
> ⚠️ 执行原则与边界见 [`AGENTS.md`](../../AGENTS.md) 与 [`Docs/Force_command.md`](../Force_command.md)，分层规范见 [`dev-conventions.md`](dev-conventions.md)，目录坐标见 [`project-structure.md`](project-structure.md)。

---

## 🛠️ 开发指南

### 添加新功能的标准流程

#### 1. 前端新增模块 / 页面

按引擎域判定落点（`domains/ol` / `domains/cesium` / `domains/common` / `app`），逻辑代码统一使用 **TypeScript（`.ts`）**：

```text
1. 若为独立业务视图（超 150 行有效逻辑）：按「X.vue（模板 + 内联 scoped 样式）+ X.ts（defineComponent 桥接 class Instance）」范式拆分
2. 若为纯工具/状态/组合函数：落入对应领域的 composables/、stores/ 或 utils/（.ts）
3. 页面级路由在 frontend/src/router/index.ts 注册；跨引擎面板经 domains/common/shell/domainPanelRegistry.ts 在 HomeView.ts 注入
4. 新增前端文件后必须同步更新 Docs/Guide/frontend-structure.md，并跑 python Scripts/CheckStructureTree.py 与 CheckVueParadigm.py
```

#### 2. 后端新增 API

```python
# backend/api/<domain>.py（并在 backend/app.py 挂载路由）
from fastapi import APIRouter

router = APIRouter(prefix="/api/my-domain", tags=["my-domain"])

@router.get("/items")
async def get_items():
    """返回示例数据"""
    return {"status": "success", "data": {}}
```

- 新增环境变量/配置项必须先登记 `deploy/.env.example` 与 `backend/config/catalog.py`，再写读取代码并跑 `python Scripts/CheckConfigRegistry.py`。
- 新增/删除后端文件后必须同步更新 `Docs/Guide/backend-structure.md` 并跑 `python Scripts/CheckDocumentation.py`。

#### 3. 前后端通信

按业务域从 `frontend/src/api/backend/<domain>.ts`（或 `@/api/backend/client`）导入，禁止在新代码中使用已废弃的 `api/backend.ts` 转发壳：

```ts
// frontend/src/api/backend/myDomain.ts
import backendAPI from './client';

export async function apiGetMyItems() {
    return backendAPI.get('/api/my-domain/items');
}
```

### 代码风格与门禁

- **前端**：TypeScript 严格模式（`npx vue-tsc --noEmit`）+ ESLint（`npx eslint src tests --max-warnings=0`）+ Vitest（`npx vitest run`）
- **后端**：Python 3.12 + Ruff / pytest（`cd backend && uv run pytest -q`）
- **仓库门禁**：每次提交前执行 `CheckStructureTree.py`、`CheckDocumentation.py`、`CheckConfigRegistry.py`、`CheckDomainDeps.py`、`CheckVueParadigm.py`、`CheckUiConventions.py`、`CheckVersionConsistency.py`

---

## 🤝 贡献指南

欢迎提交 Issue 和 Pull Request！

1. Fork 项目
2. 创建特性分支 (`git checkout -b feature/xxx`)
3. 按 `Docs/Force_command.md` 与 `Docs/Guide/dev-conventions.md` 完成代码、结构树同步、日志与门禁自检
4. 提交更改（Commit message 格式见 `Docs/Force_command.md` §4.3）
5. 推送分支 (`git push origin feature/xxx`) 并提交 Pull Request
