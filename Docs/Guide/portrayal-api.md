# 符号化与标注接口接入指南

> [现行架构与语义](../Architecture/unified-portrayal.md)。默认视觉模板由模板模块维护；业务模块只提供数据与表达意图。
> [人工测试步骤与固定数据](portrayal-manual-test.md)。

## 修改已有图层

先让图层经既有 OL 托管入口或 Cesium DataSource/draw/route 注册到 TOC。注册桥自动提供表达端口，调用方无需持有 SDK 对象。

```ts
import { findPresentationTarget, getPresentation, updatePresentation } from '@common/portrayal';

const target = findPresentationTarget(layerId, 'openlayers'); // 或 'cesium'
if (!target) throw new Error('目标尚未注册或ID存在歧义');
const snapshot = getPresentation(target)!;
const result = await updatePresentation({
    target,
    patch: {
        sourcePolicy: 'merge',
        symbol: { strokeWidth: 3, lineDash: 'dash' },
        label: { enabled: true, field: 'name', fontSize: 14, haloWidth: 2 },
    },
    expectedRevision: snapshot.revision,
    expectedBindingEpoch: snapshot.bindingEpoch,
});
if (!result.success) showError(result.message || result.code);
showDiagnostics(result.diagnostics);
```

只提交修改字段。`false`、`0`、空字符串均有含义；`reset: ['symbol.strokeWidth']` 删除覆盖并恢复继承。`sourcePolicy:'preserve'` 保留 KML 图形来源，显式改图层符号时选 merge/replace。文字可以在保留图形来源的同时独立编辑。

## 单要素与标签开关

```ts
import { setLabelVisibility, updatePresentation } from '@common/portrayal';

await setLabelVisibility({ ...target, featureId }, 'off');
await setLabelVisibility({ ...target, featureId }, 'inherit');
await updatePresentation({
    target: { ...target, featureId },
    patch: { symbol: { strokeWidth: 5 }, label: { color: '#23364d' } },
});
```

featureId 使用原始稳定 ID；不接受 renderer/sourcePolicy 等整层设置。临时选中用 `setFeatureState`，禁止另写 feature Style 或开启文字。图层 show/opacity/定位/删除仍使用原 TOC 管理接口。

标注距离必须满足 `0 <= nearDistance < farDistance`，分辨率满足 `minResolution <= maxResolution`；既校验稀疏补丁中明确给出的范围，也校验预设继承与 Cesium 逐要素解析后的最终范围。非法范围应返回失败并保留上次有效显示，不能等场景更新时才抛错。

TOC 规则表单只重建明确修改的条件；改色或改标题会保留原过滤 AST、数值/布尔/null 类型、分支文字设置与 fallback 符号。复杂筛选条件通过样式 JSON 编辑，避免表单把组合表达式简化成单字段比较。

## 预览、取消与配置往返

`beginPreview(target)` 返回 update/commit/cancel。每次 update 传“相对 committed 文档的完整当前稀疏补丁”；不把前一次草稿的增量累积当成当前草稿。较新 revision 或新的绑定代次使旧预览失效。

`serializePresentation` / `deserializePresentation` 用于样式 JSON；`exportPresentationProject` / `importPresentationProject` 用于表达与可支持业务数据的项目 JSON。项目恢复返回逐层结果，应展示失败或 queued 状态；`queued` 不代表已显示。独立文字调用 `createPresentationAnnotation`，提供 WGS84 坐标和纯文本，经同一个 codec 注册为 TOC 对象。

独立注记固定文字时会清除继承的标签 expression，保留原文档不变。KML/KMZ 导出使用业务实体，派生描边、外衬和标签不计入要素。XYZ 坐标保留高程并写 `altitudeMode=absolute`，二维坐标维持贴地默认；导入端仍遵循既有贴地策略，不能据此承诺三维显示高度往返。KMZ 自动绘制的 PNG 已含颜色和 alpha，标准 IconStyle 使用白色调制；自定义图标沿用原调色。任一打包图标读取失败均拒绝导出，不返回缺图标的成功文件。

## 扩展与排错

| 结果 | 处理 |
|---|---|
| TARGET_NOT_FOUND / TARGET_STALE / FEATURE_NOT_FOUND | 等待正确场景注册，重新读目标，不复活旧层 |
| REVISION_CONFLICT | 读最新配置，保留草稿并让用户重新应用 |
| VALIDATION_FAILED | 显示字段错误，修正后提交 |
| CAPABILITY_UNSUPPORTED | 禁用对应控件或选择目标支持的表达方式 |
| CAPABILITY_EMULATED | 显示实现限制，尤其图案、三维避让与复杂符号 |
| APPLY_FAILED / RECOVERY_FAILED | 显示失败；后者表示连旧显示恢复也失败，不能提示成功 |
| ADAPTER_NOT_READY / QUEUED | 明确区分未就绪和已应用；场景就绪后显式回放 |

新增引擎端口实现 exists/read/apply/capabilities，按需提供hasFeature校验实际要素身份，必要时实现 prepare、resolveContext、getDiagnostics、setFeatureState、dispose。apply 收到完整文档，成功后才提交元数据；注销必须清理自有监听和派生对象。common 中禁止 import 引擎模块。

Agent 的 `set_layer_style` 与 `set_layer_label` 经过同一服务。参数有字段白名单与数值校验，结果原样携带 revision、诊断和错误；后端只声明工具，不执行模型返回的系统调用。
