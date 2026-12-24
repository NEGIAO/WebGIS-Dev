# Shapefile DBF 中文属性乱码修复

- 日期：2026-12-24
- 状态：已完成（自动验证通过）

## 1. 背景与根因

用户反馈导入 `E:\Arc数据\中国自然地理分区数据集\中国自然地理分区数据集\中国农业自然区划quhua`（`quhua-nongye.shp` + `.dbf` + `.shx` + `.prj`，无 `.cpg`）后，属性弹窗与分类规则面板中的中文字段（`NAME_TEMP`、`NAME_RAIN`、`name`）出现乱码（`` 替换符）。

实测与代码排查结果：

1. **文件编码事实**：
   - 文件夹中**无 `.cpg` 文件**。
   - `quhua-nongye.dbf` 头部第 29 字节 LDID = `0x4d`（CP936 / GBK），共 150 条记录。
   - 按 `gbk` 解码正常（如：`寒温带` / `湿润区` / `大兴安岭北部区`）。
2. **代码根因**：
   - `frontend/src/domains/common/data-import/parsers/shpParser.ts` 在 `.dbf` 存在时优先交给 `shpjs` 解析（`shp(attempt.input)`）。
   - **`shpjs` 忽略 DBF 头部 LDID（`0x4d`）**，在未提供 `.cpg` 时固定按 UTF-8 解码 → 中文变成 ``。
   - 同时，`shpParser.ts` 原先直接把原始 `cpgBuffer` 透传给 `shpjs`，未经过 `detectDbfEncodingHint` 归一化——即使存在 `.cpg` 写明 `CP936`，实测 `shpjs` 也无法识别 `CP936`（同样乱码），只有 `GBK` / `GB18030` 才能被 `TextDecoder` 正常解码。
   - 仓库已有的 `parseDbfBuffer`（能正确读取 LDID `0x4d` → `CP936` → `gbk`）只在 `!usedAttempt.usesDbf` 时才会执行，因此从未触发。

## 2. 修复方案

最小改动、复用仓库已有 `detectDbfEncodingHint`（SSOT）：

1. **`frontend/src/domains/common/data-import/parsers/shp/encoding.ts`**：
   - `detectDbfEncodingHint` 补全 LDID `0x7b`（`SHIFT_JIS`）、`0x7c`（`EUC-KR`）及常见数字代码页归一（如 `936`/`CP936`/`GB2312` → `GBK`、`950` → `BIG5`、`65001` → `UTF-8`），与 `dbfParser.ts` 对齐。
2. **`frontend/src/domains/common/data-import/parsers/shpParser.ts`**：
   - 在调用 `shpjs` **之前** 读取 `cpgText` 与 `detectDbfEncodingHint(cpgText, dbfBuffer)`。
   - 当存在归一化编码提示（来自 `.cpg` 或 DBF LDID）且不是无 `.cpg` 时的默认 `CP1252` 时，构造规范化的 UTF-8 `cpgBuffer`（如 `GBK`）传入 `buildParseAttempts` / `shpjs`。
   - 若无 `.cpg` 且无有效 LDID（例如历史 shapefile `LDID=0x00`），而 `shpjs` 解码出的字符串属性中含 `\uFFFD`（替换符），自动尝试以 `GBK` 编码重解 DBF（仅在 `\uFFFD` 数量严格减少时采用），避免乱码。
3. **回归测试**：
   - 在 `frontend/tests/data-import/parserEncodingRegression.test.ts` 中新增用例：
     - 构造带 LDID `0x4d`、无 `.cpg` 的最小 SHP+DBF，验证 `parseShpPartsToGeoJSON` 正确解码中文（无 ``）。
     - 构造 `.cpg` 为 `CP936` 的最小 SHP+DBF，验证归一化后正确解码中文。
     - 构造无 `.cpg`、`LDID=0x00` 但含 GBK 字节的最小 SHP+DBF，验证回退机制正确解码中文。

## 3. 验收标准

1. 导入 `quhua-nongye`（`LDID=0x4d`，无 `.cpg`）后，`NAME_TEMP`、`NAME_RAIN`、`name` 正常显示中文，无 ``。
2. 已有 `parserEncodingRegression.test.ts` 与相关门禁/lint/typecheck 全部通过。

## 4. 验证结果

### Automated Verified
- `npx vitest run tests/data-import tests/crs`：18 文件 / 124 用例通过（含新增 3 个 SHP+DBF GBK 解码回归用例）。
- `eslint`（`encoding.ts`、`shpParser.ts`、`parserEncodingRegression.test.ts`，`--max-warnings=0`）：通过。
- `npm run typecheck`（`vue-tsc --noEmit`）：通过。
- 实测 `quhua-nongye.shp` + `.dbf` + `.shx`（`LDID=0x4d`）+ 合成 `GBK` cpg：150 个要素 `U+FFFD` 数量为 0，首条记录为 `寒温带 / 湿润区 / 大兴安岭北部区`。

### Needs Real-Device / Manual Verification
- 浏览器重新导入该文件夹，确认属性弹窗与「分类与规则」唯一值列表均正常显示中文。
