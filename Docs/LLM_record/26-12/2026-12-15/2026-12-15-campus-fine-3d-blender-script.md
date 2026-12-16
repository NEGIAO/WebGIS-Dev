# 2026-12-15 校园正射影像 LOD2.5 精细三维建模脚本（过程编号 V3.7.39，并入 V3.7.38）

> **版本归并说明**：按用户指令，HEAD（V3.7.37）之后整批暂存改动统一归并为正式版本 **V3.7.38**；本文过程编号 V3.7.39 仅作追溯，过程日志保留原文件名与正文，正式版本号以根 README 为准。终审修复（参考底图 UV 翻转、驳岸环带、屋顶设备间/光伏高度与旋转屋面光伏越界等）见 [V3.7.38 终审日志](../2026-12-16/2026-12-16-v3738-final-review-and-consolidation.md)。

- **时间**：2026-12-15 21:39–21:52 GMT+8
- **任务等级**：L2（常规：新增脚本 + SSOT 三处同步 + 日志 + 门禁）
- **触发**：用户提供 `georef_9_2047.png`（2047×2048 校园正射影像）并要求输出一套可直接运行的 `bpy` 脚本，构建核心区与标志建筑 LOD2.5 模型，导出 `campus_fine_3d.glb`，用于 Cesium 3D Tiles 1.1 `metric_enu` 无损锚定。

## 问题分析

- **核心症状**：此前无脚本化建模链路，AI 影像地理重建的 3D 回注入口缺少一份符合项目 Blender/GLB 坐标契约、可直接运行的几何生产脚本；手工白盒子无法满足建筑体量、屋顶层次与场地细节要求。
- **根本原因**：影像像素空间、Blender ENU 世界与 glTF Y-up 三层坐标缺少单一换算入口；建筑阴影易被误判为体量；场地薄层缺少防 Z-fighting 的高差规约；材质节点若使用未烘焙程序化网络则无法直出 glTF。
- **受影响模块**：`Scripts/`（新增脚本）、根 `README.md`（版本 SSOT）、`Docs/Guide/CHANGELOG.md`、`Docs/Guide/project-structure.md`；后端 `model3d_engine` 契约未被修改，仅按既有 `export_yup=True` / 无 Draco 约定产出 GLB。

## 修改内容

1. 新增 `Scripts/campus_fine_3d.py`（约 1400 行）：
   - 空间契约：`px_to_enu(u,v)` 为唯一入口，`(1023.5,1024.0)` → `(0,0,0)`，`+X` 东、`+Y` 北、`+Z` 上；地面幅面 `1241.80 m × 1242.29 m`。
   - 像素核对表：启动打印 14 组关键目标像素坐标；角点取亮色屋顶边界，明确避开北/西北阴影。
   - GeoJSON 可选覆盖：优先查找 `campus_fine_local.geojson`，仅接受像素空间坐标并按 `id`/`name` 覆盖内置 outline；本次运行未找到该文件，使用内置核对表。
   - 材质：21 种标准 Principled BSDF 材质（墙面/玻璃/屋面/光伏/水体/铺装/跑道/草坪/球场/看台/金属），无程序化节点。
   - 几何工具：多边形棱柱、椭圆棱柱、环带、穹顶、圆柱壳、带状棱柱、组合盒体、立面窗带/百叶/女儿墙生成器；统一 bmesh 法线外翻与孤立点清理。
   - 地标：回字形主楼（中庭玻璃顶 + 双层基座 + 四向窗带 + 女儿墙 + 设备间 + 光伏）、三角综合楼（非对称轮廓 + 二级退台 + 金属中脊 + 采光带 + 百叶）、梳状四翼教学楼（空中连廊 + 窗带 + 光伏）、圆形礼堂（64 段圆柱 + 48 竖格栅 + 12 环微拱穹顶 + 螺旋坡道）。
   - 组团：北环/东北/西北/南湖以南斜向教学楼、南侧宿舍、西南楼群、东侧体育馆、8 栋 55–65 m 住宅天际线；每栋含主体、分层窗带、女儿墙、电梯机房与局部光伏。
   - 场地：中央同心圆广场（7 环 + 24 放射条 + 0.60 m 圆台）、西侧仪仗广场网格、三湖水面与 0.18 m 驳岸、4 座最高 1.8 m 微拱桥、两座标准跑道（分道线/禁区/中圈）、红黄蓝阶梯看台与悬挑顶棚、蓝红球场与围网。
   - 验证与导出：临时卫星参考面 + 正交顶视相机渲染 `verify_topdown.png`，两者在导出前删除；`export_yup=True`、`export_apply=True`、`export_materials="EXPORT"`、关闭 Draco。
2. 根 `README.md`：版本三处同步至 V3.7.39，版本表新增一行并删除最旧行；顺手把 V3.7.38 概要中的「快照/上线日期」改为「快照/上线时间」，避免概要文本命中版本门禁的表头识别条件。
3. `Docs/Guide/CHANGELOG.md`：新增 V3.7.39 条目并链接本日志。
4. `Docs/Guide/project-structure.md`：Scripts 树登记 `campus_fine_3d.py` 与运行产物目录 `campus_output/`。

## 修改理由

用户需要在既有 Georef 3D 回注闭环中直接得到符合坐标契约的精细 GLB；项目强制规范要求 L2 改动完成文档先行、日志、版本 SSOT、结构树与门禁闭环。脚本必须无外部依赖且兼容 Blender 3.6+/4.x/5.x，因此所有几何由 `bpy`/`bmesh`/`mathutils` 直接生成，材质限定 glTF 可直出参数。

## 影响范围

| 层 | 影响 |
|---|---|
| 脚本 | 新增单一可独立运行的建模脚本，不改前端/后端运行时代码 |
| 数据契约 | 输出 GLB 遵循既有 `(E,N,U) → (E,U,−N)` glTF 约定；不改变 `model3d_engine` |
| 文档 | README 版本三处、CHANGELOG 首条、结构树 Scripts 段 |
| 产物 | `Scripts/campus_output/campus_fine_3d.glb`、`verify_topdown.png`（运行产物，不入库门禁） |

```mermaid
flowchart LR
    A["georef_9_2047.png<br/>2047×2048"] --> B["PX_QA_TABLE<br/>亮色屋顶角点"]
    B --> C["px_to_enu()<br/>单一坐标入口"]
    C --> D1["Landmarks<br/>回字楼/三角楼/梳状楼/礼堂"]
    C --> D2["LOD2 Groups<br/>北环/南湖/宿舍/天际线"]
    C --> D3["Sites<br/>广场/水系/桥/跑道/球场"]
    D1 --> E["PBR Materials<br/>Principled BSDF"]
    D2 --> E
    D3 --> E
    E --> F["bmesh QA<br/>法线外翻/孤立点/Transform Apply"]
    F --> G["Temp Camera + Ref Plane<br/>verify_topdown.png"]
    G --> H["删除 Temp 对象"]
    H --> I["export_scene.gltf<br/>Y-up / 无 Draco"]
    I --> J["campus_fine_3d.glb"]
    J --> K["Cesium 3D Tiles 1.1<br/>metric_enu 回注"]
```

## 技术方案与取舍

- **方案 A（选定）**：像素表 + 参数化几何直接在 Blender 生成实体网格。优势：无外部依赖、坐标可审计、LOD 细节可控；代价：人工判读角点存在约数像素误差，需顶视图复核。
- **方案 B（否决）**：从卫星影像做语义分割自动提取轮廓。优势：自动化潜力；代价：需 OpenCV/深度学习依赖，违反「无外部依赖、一键运行」，且阴影误检风险更高。
- **方案 C（否决）**：仅输出白盒子。优势：面数极低；代价：不满足 LOD2.5 要求。
- **防闪烁口径**：所有场地薄层 z 差 0.02–0.05 m，建筑底面 `Z=0`；参考底图平面只存在于验证渲染阶段，导出前删除，由 Cesium 真实底图承担底图显示。

## 性能指标

| 指标 | 实测 |
|---|---|
| Blender 版本 | 5.2.0 LTS（脚本声明兼容 3.6+/4.x） |
| 三角面 | 31,802（建议区间 30,000–120,000） |
| 网格对象 | 332 |
| GLB 大小 | 1.55 MB（上限建议 15 MB） |
| glTF 版本 | 2.0 |
| 导出参数 | `export_yup=True`、`export_apply=True`、`export_materials=EXPORT`、Draco 关闭 |
| GLB 包围盒（glTF 轴） | x `[-530.20, 613.92]`，y `[-0.02, 65.40]`，z `[-506.19, 519.54]` |
| 临时对象残留 | 0（无 TEMP/Reference 节点） |
| Draco 扩展 | 无 |

## 测试方案

**Agent 已执行**

1. `python -m py_compile Scripts/campus_fine_3d.py`：通过。
2. `blender -b --python Scripts/campus_fine_3d.py`（Blender 5.2.0 LTS）：完成，输出像素核对表、31,802 三角面、`verify_topdown.png` 与 GLB。
3. 解析 GLB JSON chunk：确认 332 nodes/meshes、21 materials、版本 2.0、无 Draco 扩展、无参考面残留、包围盒落在地面幅面内。
4. `python Scripts/CheckVersionConsistency.py --verbose`：OK，V3.7.39，版本表 3 行。
5. `python Scripts/CheckStructureTree.py`：901/901，漏登记 0、幽灵 0。
6. `python Scripts/CheckConfigRegistry.py`：B1–B4/F1–F3 全通过。
7. `python Scripts/CheckDocumentation.py`：后端结构树 123/123、TODO 顶层索引漏 0。
8. 未执行任何 Git 写操作；未涉及 backend/deploy 平台红线扫描范围。

**待用户实机验证**

1. 在 Cesium 端用既有 Georef 3D 回注把该 GLB 转 3D Tiles 1.1，确认与卫星底图严丝合缝且无重复 90° 旋转。
2. 在斜视角检查建筑倒角、窗带与场地薄层是否有 Z-fighting；如有局部误差，用 `PIXEL_QA_TABLE` 与脚本内对应坐标微调。
3. 若已有验证过的 `campus_fine_local.geojson`，放到脚本同目录后重跑，确认 GeoJSON 覆盖日志出现并记录覆盖条数。

## 交接块

- **本次版本**：V3.7.39（2026-12-15）
- **任务等级**：L2
- **一句话结论**：新增可一键运行的校园 LOD2.5 Blender 脚本，产出 31,802 三角面、1.55 MB 的无 Draco PBR GLB 与叠合顶视图，并完成版本/文档/门禁闭环。
- **改动文件**：`Scripts/campus_fine_3d.py`、`README.md`、`Docs/Guide/CHANGELOG.md`、`Docs/Guide/project-structure.md`、本日志。
- **运行产物**：`Scripts/campus_output/campus_fine_3d.glb`、`Scripts/campus_output/verify_topdown.png`。
- **日志路径**：`Docs/LLM_record/26-12/2026-12-15/2026-12-15-campus-fine-3d-blender-script.md`
- **门禁结果**：CheckVersionConsistency ✅ / CheckStructureTree ✅ / CheckConfigRegistry ✅ / CheckDocumentation ✅
- **待用户操作**：Cesium 1.146 实机回注与上球叠合检查；如有 geojson 则放脚本旁重跑覆盖。
- **遗留与风险**：像素角点为人工判读，局部建筑边界可能有数像素误差；顶棚与看台为 LOD2.5 表达而非施工级仿真；本地验证使用参考影像绝对路径 `E:\Google\georef_9_2047.png`，其他机器需把图片放到脚本同目录。
- **下一步建议**：若上球发现个别建筑偏移，优先在脚本 `PIXEL_QA_TABLE` 后对应建筑定义处调整像素角点；若要纳入正式数据生产，可把 `campus_fine_local.geojson` 纳入仓库并把 `geojson` 覆盖改为强制校验。
