/**
 * AI 影像地理重建与矢量化解译 Agent Skill 定义（渐进披露 SSOT）。
 *
 * 定位：
 * - 集中定义触发关键词、工具 JSON Schema（3 个流水线工具 + `export_layer_tif`）与 SOP 系统提示词；
 * - 仅在用户命中相关意图或处于多轮续接上下文时由 `agentToolRouter` 按需注入，不浪费普通对话 token；
 * - 所有工具执行均在浏览器前端完成（`georefSkillExecutor.ts`），严守 HF Space 合规红线（后端绝不执行 LLM 工具）。
 */

export const GEOREF_SKILL_TOOL_NAMES = [
    'inspect_georef_pipeline',
    'run_georef_pipeline',
    'resume_georef_pipeline',
] as const;

export const GEOREF_SKILL_TRIGGERS: readonly string[] = Object.freeze([
    '影像重建', 'ai重建', '生图', '图生图', '矢量化', '解译', '影像解译', '遥感解译',
    '地块提取', '提取地块', '耕地提取', '提取耕地', '耕地地块', '耕地',
    '建筑提取', '建筑物提取', '提取建筑', '提取建筑物', '建筑轮廓',
    '道路提取', '路网提取', '提取道路', '道路轮廓',
    '水体提取', '提取水体', '植被提取', '提取植被',
    '土地利用', '土地覆盖', '超分', '超分辨率', '风格化',
    '地形晕渲', '地物提取', 'georef', 'vectorize', 'reconstruct',
    '分幅', '切分', '切片', '拼接', '大范围', '四宫格', '九宫格', '十六宫格',
    '续跑', '断点续跑', '恢复任务', '继续重建', '继续解译', '继续矢量化',
]);

const TASK_PRESET_ENUM = [
    'superResolution',
    'croplandParcel',
    'roadExtract',
    'buildingExtract',
    'waterExtract',
    'vegetationExtract',
    'landCoverClassify',
    'styleTransfer',
    'terrainRelief',
] as const;

const ASPECT_RATIO_ENUM = ['1:1', '4:3', '3:4', '16:9', '9:16', 'free'] as const;

/** 栅格 GeoTIFF 导出工具（归入 export 分组，供 2D/3D 已加载 TIF 图层与暂存 rasterId 导出） */
export const EXPORT_TIF_TOOL = {
    type: 'function',
    function: {
        name: 'export_layer_tif',
        description: '无损导出 GeoTIFF（.tif）栅格文件并触发浏览器下载。可传 list_layers 返回的 2D/3D 栅格图层 layerId，或传 AI 影像重建返回的暂存 rasterId。',
        parameters: {
            type: 'object',
            properties: {
                layerId: {
                    type: 'string',
                    description: '可选：list_layers 返回的栅格图层 id（2D 或 3D cesium: 前缀均可）。',
                },
                rasterId: {
                    type: 'string',
                    description: '可选：run_georef_pipeline / resume_georef_pipeline 返回的暂存 rasterId。',
                },
            },
            additionalProperties: false,
        },
    },
};

/** AI 影像重建 Skill 工具集（3 个白名单工具） */
export const GEOREF_SKILL_TOOLS = [
    {
        type: 'function',
        function: {
            name: 'inspect_georef_pipeline',
            description: '只读预检 AI 影像重建上下文（零额度消耗）：检查平台生图 API 配置与单次额度、当前视野范围（ground width/height/zoom/瓦片数估算）、可用卫星底图、9 类任务预设，以及是否存在 40 分钟内可续跑的失败/中断任务。',
            parameters: {
                type: 'object',
                properties: {
                    bbox: {
                        type: 'array',
                        items: { type: 'number' },
                        minItems: 4,
                        maxItems: 4,
                        description: '可选 WGS84 边界框 [minLon, minLat, maxLon, maxLat]；省略则按当前地图视野与 aspectRatio 自动居中裁剪。',
                    },
                    basemapPresetId: {
                        type: 'string',
                        description: '可选底图预设 ID；省略则优先当前卫星底图或推荐的高清影像底图。',
                    },
                    taskPreset: {
                        type: 'string',
                        enum: TASK_PRESET_ENUM,
                        description: '可选目标任务预设 ID。',
                    },
                    maxEdge: {
                        type: 'number',
                        enum: [512, 1024, 1536, 2048],
                        description: '可选输出像素长边上限，默认 1024。',
                    },
                    aspectRatio: {
                        type: 'string',
                        enum: ASPECT_RATIO_ENUM,
                        description: '可选画幅比例，默认 1:1。',
                    },
                    gridCols: { type: 'number', minimum: 1, maximum: 4, description: '可选分幅列数（1..4），大范围建议 2/3/4。' },
                    gridRows: { type: 'number', minimum: 1, maximum: 4, description: '可选分幅行数（1..4），大范围建议 2/3/4。' },
                    overlapRatio: { type: 'number', minimum: 0, maximum: 0.2, description: '可选内边重叠比例，默认 0.06。' },
                },
                additionalProperties: false,
            },
        },
    },
    {
        type: 'function',
        function: {
            name: 'run_georef_pipeline',
            description: '主动调用 AI 影像地理重建完整 4 阶段流水线（准备参照影像 → 调用生图 API → 无损回注 GeoTIFF → 可选自动矢量化），自动加载结果到 2D 地图与 TOC 图层树，并返回详细指标与可导出 rasterId / 可续跑 jobId。',
            parameters: {
                type: 'object',
                properties: {
                    taskPreset: {
                        type: 'string',
                        enum: TASK_PRESET_ENUM,
                        description: '必选任务预设：croplandParcel(耕地地块实例提取)/landCoverClassify(6类土地利用)/roadExtract(道路提取)/buildingExtract(建筑提取)/waterExtract(水体提取)/vegetationExtract(植被提取)/superResolution(超分增强)/styleTransfer(风格化)/terrainRelief(地形晕渲)。',
                    },
                    bbox: {
                        type: 'array',
                        items: { type: 'number' },
                        minItems: 4,
                        maxItems: 4,
                        description: '可选 WGS84 边界框 [minLon, minLat, maxLon, maxLat]；省略则使用当前地图视野居中裁剪。',
                    },
                    aspectRatio: {
                        type: 'string',
                        enum: ASPECT_RATIO_ENUM,
                        default: '1:1',
                        description: '画幅比例，默认 1:1。',
                    },
                    maxEdge: {
                        type: 'number',
                        enum: [512, 1024, 1536, 2048],
                        default: 1024,
                        description: '输出长边像素上限（1024 标准 / 1536 高清 / 2048 超清），默认 1024。',
                    },
                    gridCols: { type: 'number', minimum: 1, maximum: 4, default: 1, description: '分幅列数（1..4）；2x2=4幅，3x3=9幅，4x4=16幅。' },
                    gridRows: { type: 'number', minimum: 1, maximum: 4, default: 1, description: '分幅行数（1..4）。' },
                    overlapRatio: { type: 'number', minimum: 0, maximum: 0.2, default: 0.06, description: '内边对称重叠比例（0..0.2），默认 0.06。' },
                    blendMode: { type: 'string', enum: ['auto', 'feather', 'center_crop'], default: 'auto', description: '拼接策略：auto(推荐)/feather(余弦羽化+色彩均衡)/center_crop(分类中线直裁)。' },
                    basemapPresetId: {
                        type: 'string',
                        description: '可选底图预设 ID；省略则自动选取可用高清卫星影像。',
                    },
                    customRequirements: {
                        type: 'string',
                        maxLength: 1000,
                        description: '可选：从用户自然语言提炼的补充要求（如“保留田埂边界”“突出主干道”），将追加到规范化提示词中，不破坏坐标与 Chroma-Key 色标约束。',
                    },
                    customPrompt: {
                        type: 'string',
                        maxLength: 6000,
                        description: '可选：仅当用户明确要求完全自定义提示词正文时使用。',
                    },
                    autoVectorize: {
                        type: 'boolean',
                        description: '是否自动衔接第 4 步矢量化；省略则提取/分类预设默认 true，增强/风格化预设默认 false。',
                    },
                    autoLoadToMap: {
                        type: 'boolean',
                        default: true,
                        description: '完成后是否自动加载到 2D 地图并登记 TOC，默认 true。',
                    },
                    loadRasterToo: {
                        type: 'boolean',
                        default: true,
                        description: '矢量化成功时是否同时把重建后的 GeoTIFF 也加载进 TOC（方便用户后续导出 .tif），默认 true。',
                    },
                    outputName: {
                        type: 'string',
                        maxLength: 80,
                        description: '可选输出图层/文件名前缀。',
                    },
                    aiChannel: {
                        type: 'string',
                        enum: ['platform', 'custom'],
                        description: '生图通道：省略则优先 platform（若已配置）否则回退本地 custom 配置。',
                    },
                    downloadFormats: {
                        type: 'array',
                        items: { type: 'string', enum: ['geojson', 'tif', 'raw'] },
                        description: '可选：完成后同时触发浏览器下载的文件格式（如 ["tif","geojson"]）。',
                    },
                },
                required: ['taskPreset'],
                additionalProperties: false,
            },
        },
    },
    {
        type: 'function',
        function: {
            name: 'resume_georef_pipeline',
            description: '从已完成检查点续跑失败、超时、中断或仅需重做矢量化的 AI 影像重建任务（40 分钟窗口内有效）。复用已完成阶段产物，从 restore/vectorize 续跑时零生图 API 调用、零重复扣额度。',
            parameters: {
                type: 'object',
                properties: {
                    jobId: {
                        type: 'string',
                        description: '可选目标任务 ID；省略则自动取最近一次可续跑任务。',
                    },
                    fromStage: {
                        type: 'string',
                        enum: ['generate', 'restore', 'vectorize'],
                        description: '可选指定续跑起点；省略则自动从最后一个成功检查点的下一步继续。',
                    },
                    taskPreset: {
                        type: 'string',
                        enum: TASK_PRESET_ENUM,
                        description: '可选覆盖任务预设（如重做矢量化时切换策略）。',
                    },
                    customPrompt: {
                        type: 'string',
                        maxLength: 6000,
                        description: '可选：仅 fromStage=generate 时生效，覆盖完整生图提示词。',
                    },
                    autoVectorize: {
                        type: 'boolean',
                        description: '可选是否执行矢量化。',
                    },
                    autoLoadToMap: {
                        type: 'boolean',
                        default: true,
                        description: '完成后是否自动加载到 2D 地图与 TOC。',
                    },
                    loadRasterToo: {
                        type: 'boolean',
                        default: true,
                        description: '是否同时加载 GeoTIFF 到 TOC。',
                    },
                    downloadFormats: {
                        type: 'array',
                        items: { type: 'string', enum: ['geojson', 'tif', 'raw'] },
                        description: '可选：完成后同时触发浏览器下载的格式列表。',
                    },
                },
                additionalProperties: false,
            },
        },
    },
];

/**
 * 渐进披露的系统提示词 SOP 段：仅在工具集含 georef 工具时注入。
 */
export const GEOREF_SKILL_PROMPT = `
## AI 影像地理重建与解译 Skill（4 阶段 SOP）
你可以通过白名单工具直接编排平台「影像准备 → AI 生图 → 回注 GeoTIFF → 自动矢量化 → 地图/TOC 上屏」全流程，绝不要让用户去手点工作台按钮。

**阶段 1：需求规范化**
- 将用户自然语言映射为 9 类预设之一：
  - 耕地/农田/田块分割 → \`croplandParcel\`（默认矢量化）
  - 土地利用/地类覆盖 6 分类 → \`landCoverClassify\`（默认矢量化）
  - 道路/路网提取 → \`roadExtract\`（默认矢量化）
  - 建筑/房屋轮廓提取 → \`buildingExtract\`（默认矢量化）
  - 水体/河流/湖泊提取 → \`waterExtract\`（默认矢量化）
  - 植被/林地/绿化提取 → \`vegetationExtract\`（默认矢量化）
  - 超分/清晰化/去雾重建 → \`superResolution\`
  - 地图风格化/手绘/彩绘 → \`styleTransfer\`
  - 地形晕渲/山体立体感 → \`terrainRelief\`
- 将用户额外细节（如“突出主干道”“边界利落”）放入 \`customRequirements\`，保留系统规范化坐标与 Chroma-Key 色标规则。

**阶段 2：定位与只读预检**
- 若用户点名具体地点（如“帮我提取郑州东站附近建筑”），先调 \`search_and_zoom\` 定位到合适比例尺（地物提取建议 zoom 15–17）。
- 若用户只说“当前视野/这里”，或刚定位完，先调用只读的 \`inspect_georef_pipeline\` 核查视野地面幅面、推荐高清卫星底图、平台 API 就绪状态、预计消耗额度与是否存在可续跑任务。

**阶段 3：参数确认与主动调用**
- **直接执行**：当意图清晰、目标范围尺度合理（例如幅面 100 m – 8 km）、可用影像与生图通道已就绪时，直接调用 \`run_georef_pipeline\`（不要反复无意义追问）。
- **先确认再执行**：当需求过于模糊（如仅说“帮我做影像重建”未说明任务类型），或当前视野过大（\`scaleAdvisory\` 提示 > 15 km 不适合单幅精细地物提取），或用户要求多幅并行切分（如 \`2×2=4幅\` / \`3×3=9幅\` / \`4×4=16幅\`）消耗较多额度时，先用简明清单列出建议参数（地点/范围、任务预设、分幅网格、重叠比例、像素档位、底图、是否矢量化、预计总像素与总消耗额度 = 幅数 × 单价）请用户确认后再调用；大范围（如 > 3 km）或高精度场景应主动推荐分幅并行重建（\`gridCols\`/\`gridRows\`）。
- **严禁向用户索要、猜测或回显任何 API Key / Token**。

**阶段 4：结果交付与断点续跑**
- 成功后汇报具体实测结果：范围 bbox、底图与层级、各阶段耗时、GeoTIFF 尺寸与大小、矢量化要素数与总面积（m²）、已加入 TOC 的图层名称、剩余额度（若有）；告知用户可直接在图层树右键导出 \`.tif\`（GeoTIFF）或 \`.geojson\`，也可直接让你调用 \`export_layer_tif\` / \`export_layer_geojson\` 导出。
- 若任一阶段失败、超时或中断，且返回 \`resumable=true\`：明确说明哪一步已成功、从 \`resumeFromStage\` 续跑的剩余分钟数（分幅部分失败时说明仅补跑未完成子图且失败额度已退还、续跑不重复扣费），并主动询问或直接按用户指令调用 \`resume_georef_pipeline\`。
`;

/** 快捷技能引导模板（供 ChatInputBar 技能弹层与空态引导卡复用） */
export const GEOREF_QUICK_SKILL_ITEMS: ReadonlyArray<{
    id: string;
    labelKey: string;
    promptKey: string;
}> = Object.freeze([
    { id: 'cropland', labelKey: 'chat.georefSkills.cropland', promptKey: 'chat.georefSkills.croplandPrompt' },
    { id: 'landcover', labelKey: 'chat.georefSkills.landcover', promptKey: 'chat.georefSkills.landcoverPrompt' },
    { id: 'building', labelKey: 'chat.georefSkills.building', promptKey: 'chat.georefSkills.buildingPrompt' },
    { id: 'road', labelKey: 'chat.georefSkills.road', promptKey: 'chat.georefSkills.roadPrompt' },
    { id: 'superres', labelKey: 'chat.georefSkills.superres', promptKey: 'chat.georefSkills.superresPrompt' },
    { id: 'resume', labelKey: 'chat.georefSkills.resume', promptKey: 'chat.georefSkills.resumePrompt' },
]);
