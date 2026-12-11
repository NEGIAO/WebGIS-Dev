# 修复坐标回注上传 422：FormData 被 axios 序列化为 JSON

- **日期与时间**：2026-12-11 12:08 ~ 12:15
- **任务等级**：L2（Bug 修复：单文件请求配置改动 + 版本/日志收尾）
- **版本**：V3.7.32 → V3.7.33

---

## 问题分析

**核心症状**：用户在坐标往返面板上传编辑后 PNG 与 `.georef.json` 时，`POST /api/georef/restore` 返回 422；用户怀疑是坐标范围或分辨率不一致导致。

**根本原因**：**不是坐标问题**。共享 `backendAPI` 实例在 `axios.create()` 时设了默认 `Content-Type: application/json`。axios 1.20 的 `transformRequest` 对 `FormData` 的判断是：只要存在 JSON content-type，就把 FormData 经 `formDataToJSON()` **整体 `JSON.stringify`**，请求体变成 JSON 字符串。FastAPI 因此解析不到 `image` 文件字段，返回 `422 {"detail":[{"loc":["body","image"],"msg":"Field required"}]}`。

**复现与排除**：
- 用用户提供的两个真实文件（`遥感影像建筑湖泊标识编辑.png` 1312×1632、`georef_3_824-georef.georef.json` 824×1024）直接以正确 multipart 字段名调用后端：200，返回 6.4MB GeoTIFF，坐标范围不变。证明元数据与图像均无问题。
- 把 metadata 作为普通字符串字段发送：422 `Expected UploadFile, received: <class 'str'>`。
- 带 `Content-Type: application/json` 发送 multipart：422 `Field required image`，与用户现象一致。
- 检查 `node_modules/axios/lib/defaults/index.js`：确认 `isFormData && hasJSONContentType → JSON.stringify(formDataToJSON(data))`。

**受影响模块**：仅 `frontend/src/api/georef.ts` 的 `apiGeorefRestore()`；后端端点、坐标算法、元数据契约均无需改动。

### 数据流（Mermaid）

```mermaid
flowchart LR
    F["FormData(image + metadata)"] --> A["backendAPI 默认 CT=application/json"]
    A -->|修复前| B["axios JSON.stringify(FormData)"] --> C["FastAPI 422: image Field required"]
    A -->|修复后: CT=null| D["浏览器生成 multipart boundary"] --> E["FastAPI 200 GeoTIFF"]
```

---

## 修改内容

`apiGeorefRestore()` 请求配置加 `headers: { 'Content-Type': null }`：删除共享客户端的 JSON 默认头，让 axios/浏览器自行设置带 boundary 的 multipart content-type。注释写明 axios 1.20 的序列化行为，避免后续被「补回默认头」再次引入。

---

## 修改原因

这是本项目首个走 `backendAPI` 的 FormData 上传；共享实例的 JSON 默认头对普通 JSON 请求正确，但会破坏 multipart。清除该头是最小且精确的修复，不影响其他 API。

## 影响范围

仅坐标往返的还原上传；estimate/export 仍走 JSON，不受影响。

## 解决方案

**选型对比**：① 新建不带 JSON 默认头的 axios 实例（改动大、重复拦截器）；② 在上传请求上局部清除 Content-Type（采用）。验证 Node axios 1.20：清除后实际请求头为 `multipart/form-data; boundary=...`，请求体 3,093,672 字节，服务端完整接收。

## 性能指标

未做性能基准；修复前后仅改变请求序列化方式，上传字节量与后端处理不变。

## 测试方案

**Agent 已执行**：
- 用户真实文件直连后端（正确 multipart）：200 / `image/tiff` / 6,414,935 字节。
- axios 1.20 行为验证：默认头 → FormData 变字符串；`Content-Type: null` → 保留 FormData，服务端收到带 boundary 的 multipart。
- `vue-tsc --noEmit` 与 `eslint`（`api/georef.ts`）通过。

**待用户实机验证**：硬刷新页面后重新上传这两个文件，确认返回 GeoTIFF 下载而非 422。

## 变更文件清单

**修改（前端 1）**：`frontend/src/api/georef.ts`

**修改（文档 3）**：`README.md`、`Docs/Guide/CHANGELOG.md`、本篇日志

## 遗留与风险

- 若浏览器缓存了旧 bundle，需硬刷新（Ctrl+F5）或重启 dev server 后再试。
- 后端仍要求 `image` 字段名为 `image`、metadata 为 `metadata`；已与前端一致。

---

## 交接块

- **本次版本**：V3.7.33（2026-12-11）
- **任务等级**：L2
- **一句话结论**：修复 axios 默认 JSON 头把 FormData 序列化成字符串导致的还原 422；坐标算法与用户文件均无误。
- **改动文件**：见「变更文件清单」
- **日志路径**：`Docs/LLM_record/26-12/2026-12-11/2026-12-11-fix-georef-restore-422.md`
- **门禁结果**：`vue-tsc` ✅ / `eslint` ✅ / 版本一致性 ✅ / 结构树 ✅ / 配置登记 ✅
- **待用户操作**：硬刷新页面后重传；确认后自行 git add/commit（Agent 未执行 Git 写操作）
- **遗留与风险**：旧 bundle 缓存需刷新；后端字段名契约不变
- **下一步建议**：若后续新增其他 FormData 上传，统一封装 `uploadAPI` 或复用本请求的 header 清除写法

```
V3.7.33

summary:
修复坐标回注上传 422（L2）

1、- apiGeorefRestore 清除 backendAPI 默认 Content-Type: application/json，避免 axios 1.20 将 FormData 整体 JSON.stringify
2、- 使用用户真实 PNG + .georef.json 验证后端 multipart 200；Coordinates 与图像本身无误
3、- V3.7.33 版本、CHANGELOG 与日志同步；类型与 lint 通过
```
