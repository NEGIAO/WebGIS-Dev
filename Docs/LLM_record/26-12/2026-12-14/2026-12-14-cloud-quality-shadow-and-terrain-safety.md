# 云画质、连续云影与大范围贴地保护

本轮修改在既有渲染/导入工作区上继续实现，没有启用全局按需渲染，也没有更换 Cesium 版本。

## 解决的问题

- 低分辨率主云曾把低分辨率 `gl_FragCoord` 当作全屏深度坐标，现改用 UV 反投影，积分段也限制在场景深度前。
- 无有效时域累积仍逐帧更换 STBN，导致云缘噪点闪烁。现在使用固定空间序列，`jitterStrength` 真正参与采样；移除面板上存在拖影风险的旧整屏历史 TAA 开关。
- 云图默认近邻放大，现使用 3×3 深度感知重建，仅过滤预乘云色，底图保持全分辨率。球壳间隙直接跳到下一边界，避免大空步跨过薄云。
- 云影原生 GL pass 未隔离 Cesium VAO/scissor/blend/颜色掩码/采样器等状态。现在独立 VAO、保存及还原状态，只有成功写完纹理才发布匹配的矩阵快照。禁用 resolve、RGBA8 光学深度编码、cascade 历史越界也一并修复。
- 云影缓存遗漏相机相关球心修正及投影参数，并强制至少等 8 帧。现包含必要世界状态；太阳小变化期间保留已渲染光源坐标系，按间隔更新，大幅太阳或相机变化立即刷新。
- 相对地形模式中主云空区间与 BSM 云层高度不一致，现统一加地形偏移。

## 预算与交互

三档保持相同默认天气与自然光照，切档保留用户天气/曝光设置，分别采用 55% / 70% / 85% 云采样分辨率上限与 128 / 176 / 240 主步数。太阳强度从旧流畅档 40 降到 8，曝光统一 1.2；极致多散射从 6 阶降到 3 阶，保留光束。全档保留云影，镜头光晕由用户按需开启。

`CloudRenderBudget` 根据实际帧间隔而非声称 GPU 时间调节云分辨率，目标 30/60 FPS 可选；两秒预热、四秒最短调整间隔、负载迟滞、慢速恢复，最低 40% 且不超过手动上限。后台暂停和极长帧不参加预算。阶段重建推迟到下一 rAF，保持 Aerial 存活及后续光晕顺序。

面板将常用项与云层/光照/云影/高级预算分组，记住折叠状态。初始化、关闭、快速重开、卸载、光晕迟到导入与失败均通过代次核验，连续渲染租约/监听器/GPU 资源成对回收；LUT 构造中途失败回收已分配纹理。

## 大范围 3D Tiles 的边界

根 `modelMatrix` 仍然是整份数据的刚性位移。包围盒基底采样增加中心与四角，保持不超过 256 点预算。残差跨度超过 50m、有效覆盖不足、视野样本不足或偏移异常时保留当前矩阵，返回结构化诊断。视野操作不再静默改用全域样本，且仍检查全域残差；菜单改称“按视野估算整体高程”。

这不是逐栋高程重建。合批平面建筑需在生产 3D Tiles 前按建筑/独立单元采样 DTM，统一水平及垂直基准，保存建筑本体高度，再生成全部 LOD 与包围体；连续摄影测量不能按同样方式拆移。仅移动叶节点会产生 LOD 接缝，也无法修复同一 tile 内部的建筑高差。

## 验证

- 相关 Cesium / 图层树 / 贴地样式回放：26 文件、155 项测试通过，包括云影刷新、原生 GL 状态、质量预算、异步生命周期、LUT 清理和大地形高差拒绝。
- `vue-tsc --noEmit`、修改代码 ESLint、`shaders:check` 通过；生产构建通过，保留现有 bundle 体积提示。
- Chrome WebGL2 / SwiftShader 实际编译主云、拆分云、回退云、空间重建、阴影解析共 5 种 shader；透明场景保留、预乘合成、深度边缘拒绝及白点过滤 4 项像素检查通过。
- 独立本地 Cesium Viewer 使用真实云纹理及 `setupCloudIntegration`，连续相机旋转期间确认云影纹理/FBO/resolve 正常、更新计数持续增加；三档切换、折叠状态和自动降分辨率正常，错误列表为空。预览使用程序化地面，无用户账号或真实山区数据。
- 上述 GPU 检查证明编译/合成及持续更新行为，不是用户硬件的 FPS 对照测试；55% 等缩放为云通道像素预算，不能等同整个系统等比例提速。

## 参考

- [Cesium PostProcessStage](https://cesium.com/learn/cesiumjs/ref-doc/PostProcessStage.html)：分辨率、输入采样与合成约定。
- [Cesium3DTileset](https://cesium.com/learn/cesiumjs/ref-doc/Cesium3DTileset.html)：根矩阵作用范围。
- [Takram three-geospatial clouds](https://github.com/takram-design-engineering/three-geospatial/blob/main/packages/clouds/README.md)：云阴影、降分辨率及滤波管线。
- [Takram ShadowPass](https://github.com/takram-design-engineering/three-geospatial/blob/main/packages/clouds/src/ShadowPass.ts)：cascade、渲染、resolve 与历史状态更新顺序。
- [NVIDIA STBN](https://developer.nvidia.com/blog/rendering-in-real-time-with-spatiotemporal-blue-noise-textures-part-2/)：噪声序列与滤波的配合。
