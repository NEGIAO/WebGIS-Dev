# 天地图矢量属性保留与派生字段对齐

> 日期：2026-12-12 · 等级：L2（既有解码/拓扑链修复）· 状态：✅ 代码与离线回归已完成；真实图源字段验收待用户
> 授权：用户“全部修复吧”；集中方案见 `Docs/TODO/2026-12-12-legacy-backlog-closeout-plan.md`。

## 问题与实际代码

前端 `tdtVectorTopology.ts` 已拆成入口重导出，实际属性拼装位于 `tdt/topology/builders.ts`。CE/AP 输出白名单丢弃 `Z5/I8` 等原始字段，CK/BM 合并后只留下 `S8`。更早的 `tdt/decode.ts::coerceCeProps` 还会删掉 `H/F/floor/FLOOR` 并数字化 `h`，因此仅在拓扑结果展开 `record.props` 不能恢复原始值。

只读对照相邻仓库 `NEGIAO.github.io/Pages/Note/resources/tdt-full-reverse/tdt_vector_fetch.mjs`：CE 已保留 `extra.raw` 并追加 `height_m/floors/name`，AP 保留 raw；CK/BM 虽有取属性并集代码，但 `items → globals` 漏传 `props`，不可照抄这一缺口。

## 选定方案与冲突规则

1. 解码 CE 时，在现有数字化前留 `rawProps` 快照；现有 `props.h/props.floors` 保持数值契约，不改变其他消费方。
2. CE/AP 拓扑以原始属性作为基底；CE 仅追加派生 `height_m/floors/name`，保留 `_layer` 元数据；CE 名称优先有效 `Z5`，再已有 name，最后 respt 挂名。AP 的 objectid 保持当前数值输出契约。
3. 同 id 多片（CE/AP）和同 S8 连通片（CK/BM）统一按输入顺序收集属性：同名键保留首个非 null/undefined 值，后片只补缺失值；0、false、空字符串均是有效原始值，不按 truthy 过滤。这个规则有意不猜哪片更可信，不制造新业务字段。
4. CK/BM 的属性要贯通核心裁剪、global 坐标、几何去重、连通组与最终要素。重复几何也先补齐属性再丢弃其重复环，确保去重不再丢字段。不同 S8 和不连通要素不互相串属性。
5. 保持几何裁剪、Union、面积守恒、审计行为不变；使用合成环与真实字段码回归，离线不请求上游瓦片、不读取 token。

```mermaid
flowchart LR
  P["decoded source properties"] --> R["CE rawProps snapshot"]
  P --> C["existing numeric h/floors"]
  R --> E["CE/AP merged raw properties"]
  C --> D["height_m / floors / name"]
  K["CK/BM source props"] --> I["clipped ring props"]
  I --> G["global ring + geometry dedup"]
  G --> M["connected members"]
  M --> E
  E --> O["GeoJSON properties"]
  D --> O
```

## 验证

测试覆盖 CE 原字段、派生键、respt 名称回退、同 id 补齐且首值优先；AP 原字段；CK/BM 多片、多环、重复几何与不同 S8 隔离；从真实标准 PBF 格式构造最小 CE 瓦片验证 decode 的 rawProps 快照与数字化 props 双路契约。执行相关 vitest、定向 ESLint 与 vue-tsc。真实图源字段覆盖仍需用户按实际范围抓取后查看属性表，不将离线用例称为上游实测。


## 同批验证补强：SQLite 并发用例

全量后端验证暴露 `test_with_block_serializes_concurrent_access` 的假绿：测试共享连接未设 `check_same_thread=False`，worker 在 with 退出提交阶段抛线程限制异常，主线程只看 peak=1 没检查工作完成。测试连接现采用与生产 `_try_connect` 一致的跨线程许可，仍不改变生产线程本地连接；worker 捕获异常交回主线程断言，并在提交退出后计数 4×25 次完成、active=0。每个 with 内还实际 SELECT 验证连接可用。用 `-W error::pytest.PytestUnhandledThreadExceptionWarning` 严格运行对应测试，避免未处理线程异常再次被当作通过。


## 实施与验证结果

- `tdt/decode.ts` 在 CE 数字化前留 `rawProps` 快照；既有 `props.h/floors` 仍数值化，原始字段和值由快照进入最终 GeoJSON。
- `tdt/topology/props.ts::mergeRawProperties` 统一首个非 null/undefined 优先的补齐规则；`builders.ts` 的 CE/AP 和 CK/BM 均消费该规则。
- CK/BM 重复环保留源 record 顺序，最终连通组按原顺序合并属性；CE 的 respt 挂名在同 id 合并后再回填，避免后片自带楼名被先前 fallback 压过。
- `vitest run tests/tdt/tdtVectorTopology.test.ts`：10 passed；三处源码及测试定向 ESLint：0 error / 0 warning；`vue-tsc --noEmit`：exit 0。
- SQLite 定向用例在 `-W error::pytest.PytestUnhandledThreadExceptionWarning` 下通过；同文件 13 passed。仍有环境中 pytest-asyncio/anyio 的弃用提示，与并发 worker 异常无关。
- 未请求上游图源、未执行外部部署或 Git 写操作。上述结果为本地离线验证，真实天地图抓取属性表仍需用户验收。
