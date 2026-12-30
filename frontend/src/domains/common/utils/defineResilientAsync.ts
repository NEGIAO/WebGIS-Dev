/**
 * defineResilientAsync —— 带重试与占位的异步组件工厂
 *
 * 背景（2026-10-31）：
 *   仓库大量使用 `defineAsyncComponent(() => import('./X.vue'))` 做按需加载。
 *   这种裸写法有三个缺口：
 *     1. 没有任何 loading 占位 —— 分片在途期间该区域是**完全空白**；
 *     2. 没有重试 —— 移动网络下分片请求偶发超时/中断后，组件**永久**不可用；
 *     3. 没有超时兜底 —— 请求挂住（pending）时用户看不到任何反馈。
 *   叠加产物被拆成 100+ 个 chunk（按需加载扇出较大），一次 RTT 抖动就会
 *   表现成「数据在、界面没加载」的观感，且无自愈路径。
 *
 * 功能：包装 defineAsyncComponent，补齐「占位 / 重试 / 超时」三件事。
 * 参数：
 *   loader        —— 与 defineAsyncComponent 相同的动态导入函数
 *   options.label —— 加载失败时展示的文案（缺省不展示文字，仅占位块）
 *   options.retries      —— 失败重试次数，默认 2（合计最多 3 次尝试）
 *   options.retryDelayMs —— 重试间隔基数，按尝试次数线性递增，默认 400ms
 *   options.delayMs      —— 占位延迟显示时间，避免快网下闪烁，默认 180ms
 *   options.timeoutMs    —— 超时判定的展示阈值，默认 25000ms
 *   options.minHeight    —— 占位块最小高度，默认 160px（避免布局塌陷）
 *   options.variant      —— 占位骨架的**结构形态**，默认 'panel'
 *                           'panel'       通用面板（标题 + 正文行 + 卡片）
 *                           'chat'        AI 对话（左气泡 / 右气泡 / 输入栏）
 *                           'cards'       数据看板（指标卡 + 图表块）
 *                           'table'       数据表格（表头 + 数据行）
 *                           'list'        列表（图标 + 两行文本）
 *                           'map-control' 地图图层控制条轻量占位（尺寸与圆角由宿主 CSS 控制）
 * 返回：可直接在模板中使用的异步组件。
 * 核心逻辑：
 *   loader 外层包一层「线性退避重试」；占位与失败态均使用**内联布局样式**渲染，
 *   颜色与扫光则来自全局基元 `assets/skeleton.css` 的 `.sk` 类（该文件在入口
 *   CSS 中，不随懒加载分片下发）。两者分离的原因：
 *     - 内联负责「结构」—— 即使组件样式分片失败，骨架的尺寸与排布仍成立；
 *     - 全局类负责「观感」—— 颜色走 --shadow-rgb 令牌、扫光有统一的动效降级，
 *       21 个懒加载面板无需各自复制一份 keyframes。
 *   若全局 CSS 也缺失，骨架退化为无动画的灰块（`var()` 已带兜底色），仍可辨识。
 */

import { defineAsyncComponent, h, type Component, type VNode, type CSSProperties, type StyleValue } from 'vue';
import { translate } from '@common/app/useLocale';

/** 占位骨架的结构形态 */
export type SkeletonVariant = 'panel' | 'chat' | 'cards' | 'table' | 'list' | 'map-control';

export interface ResilientAsyncOptions {
    /** 加载失败时展示的文案；缺省只显示占位块 */
    label?: string;
    /** 失败重试次数（不含首次），默认 2 */
    retries?: number;
    /** 重试间隔基数（毫秒），按尝试次数线性递增，默认 400 */
    retryDelayMs?: number;
    /** 占位延迟显示时间（毫秒），默认 180 */
    delayMs?: number;
    /** 超时展示阈值（毫秒），默认 25000 */
    timeoutMs?: number;
    /** 占位块最小高度（像素），默认 160 */
    minHeight?: number;
    /** 占位骨架形态，默认 'panel'（见 SkeletonVariant） */
    variant?: SkeletonVariant;
}

/**
 * 以线性退避重试执行 loader。
 * @param loader 动态导入函数
 * @param retries 重试次数（不含首次）
 * @param retryDelayMs 间隔基数
 * @returns loader 的最终结果；全部尝试失败时抛出最后一次错误
 */
async function loadWithRetry<T>(
    loader: () => Promise<T>,
    retries: number,
    retryDelayMs: number,
): Promise<T> {
    let lastError: unknown = null;

    for (let attempt = 0; attempt <= retries; attempt += 1) {
        try {
            return await loader();
        } catch (error) {
            lastError = error;
            if (attempt < retries) {
                await new Promise((resolve) => setTimeout(resolve, retryDelayMs * (attempt + 1)));
            }
        }
    }

    throw lastError;
}

/* ==========================================================================
   骨架节点构造器（仅内联布局；颜色/扫光由全局 .sk 类提供）
   ========================================================================== */

/**
 * 构造一根骨架条。
 * @param width 宽度：数字按 px，字符串按原样（支持 '62%'）
 * @param height 高度（px）
 * @param extra 追加内联样式（如 margin、flex）
 */
function skBar(
    width: number | string,
    height = 10,
    extra: CSSProperties = {},
): VNode {
    return h('span', {
        class: 'sk',
        'aria-hidden': 'true',
        style: {
            display: 'block',
            height: `${height}px`,
            width: typeof width === 'number' ? `${width}px` : width,
            borderRadius: height <= 8 ? '999px' : '6px',
            flex: 'none',
            ...extra,
        } as CSSProperties,
    });
}

/** 构造一个骨架方块（图标 / 缩略图占位） */
function skSquare(size: number, radius = 7): VNode {
    return h('span', {
        class: 'sk',
        'aria-hidden': 'true',
        style: {
            display: 'block',
            width: `${size}px`,
            height: `${size}px`,
            borderRadius: `${radius}px`,
            flex: 'none',
        } as CSSProperties,
    });
}

/** 纵向文本堆叠容器 */
function skStack(children: VNode[], gap = 8, extra: CSSProperties = {}): VNode {
    return h(
        'div',
        { style: { display: 'flex', flexDirection: 'column', gap: `${gap}px`, minWidth: '0', ...extra } },
        children,
    );
}

/** 横向排列容器 */
function skRow(children: VNode[], gap = 10, extra: CSSProperties = {}): VNode {
    return h(
        'div',
        { style: { display: 'flex', alignItems: 'center', gap: `${gap}px`, minWidth: '0', ...extra } },
        children,
    );
}

/** 半透明卡片容器（无描边，靠明度差分层） */
function skCard(children: VNode[], extra: CSSProperties = {}): VNode {
    return h(
        'div',
        {
            style: {
                display: 'flex',
                flexDirection: 'column',
                gap: '10px',
                padding: '12px',
                borderRadius: '10px',
                background: 'rgba(var(--shadow-rgb, 20, 45, 25), 0.028)',
                minWidth: '0',
                ...extra,
            },
        },
        children,
    );
}

/** 通用面板骨架：标题行 + 3 行正文 + 两张卡片 */
function buildPanelSkeleton(): VNode {
    return h('div', { style: { display: 'flex', flexDirection: 'column', gap: '12px', padding: '14px' } }, [
        skRow([skSquare(26), skBar('46%', 14)]),
        skStack([skBar('92%'), skBar('78%'), skBar('64%')], 9),
        skCard([skBar('38%', 9), skBar('100%', 8)]),
        skCard([skBar('52%', 9), skBar('88%', 8)]),
    ]);
}

/** AI 对话骨架：助手气泡 + 用户气泡 + 助手气泡 + 输入栏 */
function buildChatSkeleton(): VNode {
    const assistantRow = (widths: string[]): VNode =>
        skRow(
            [
                skSquare(26, 13),
                skCard(widths.map((w) => skBar(w, 9)), { flex: '1 1 auto', padding: '11px 13px' }),
            ],
            8,
            { alignItems: 'flex-start' },
        );

    return h(
        'div',
        {
            style: {
                display: 'flex',
                flexDirection: 'column',
                gap: '14px',
                padding: '16px 14px',
                // 撑满外层骨架容器：否则 marginTop:auto 的输入栏无法贴底，
                // 侧栏高度较大时会在气泡与输入栏之间留下一条空白带。
                flex: '1 1 auto',
                minHeight: '0',
            },
        },
        [
            assistantRow(['86%', '72%', '48%']),
            skRow([skBar('58%', 34, { borderRadius: '14px', marginLeft: 'auto' })], 8, {
                justifyContent: 'flex-end',
            }),
            assistantRow(['90%', '80%', '62%']),
            // 第四组：短回复。侧栏对话面板高度普遍在 500px 以上，三组气泡会在中部
            // 留下大片空白，读起来像「内容加载中断」；补一组让占位密度贴近真实会话。
            assistantRow(['64%', '42%']),
            // 输入栏占位：贴在骨架底部，暗示「这里可以输入」
            skBar('100%', 38, { borderRadius: '12px', marginTop: 'auto' }),
        ],
    );
}

/** 数据看板骨架：3 张指标卡 + 1 块图表 + 2 块次级图表 */
function buildCardsSkeleton(): VNode {
    const metricCard = (): VNode =>
        skCard([skBar('54%', 8), skBar('72%', 16), skBar('40%', 7)], { flex: '1 1 0' });

    return h('div', { style: { display: 'flex', flexDirection: 'column', gap: '10px', padding: '12px' } }, [
        skRow([metricCard(), metricCard(), metricCard()], 8, { alignItems: 'stretch' }),
        skCard([skBar('30%', 9), skBar('100%', 120, { borderRadius: '8px' })], { gap: '10px' }),
        skRow(
            [
                skCard([skBar('40%', 8), skBar('100%', 64, { borderRadius: '8px' })], { flex: '1 1 0' }),
                skCard([skBar('40%', 8), skBar('100%', 64, { borderRadius: '8px' })], { flex: '1 1 0' }),
            ],
            8,
            { alignItems: 'stretch' },
        ),
    ]);
}

/** 表格骨架：表头 4 列 + 6 行数据 */
function buildTableSkeleton(): VNode {
    const widths = ['22%', '30%', '26%', '14%'];
    const head = h(
        'div',
        {
            style: {
                display: 'flex',
                alignItems: 'center',
                gap: '14px',
                padding: '10px 14px',
                background: 'rgba(var(--shadow-rgb, 20, 45, 25), 0.035)',
            },
        },
        widths.map((w) => skBar(w, 8)),
    );
    const rows = Array.from({ length: 6 }, (_, index) =>
        h(
            'div',
            {
                style: {
                    display: 'flex',
                    alignItems: 'center',
                    gap: '14px',
                    padding: '12px 14px',
                    borderTop: index === 0 ? 'none' : '1px solid rgba(var(--shadow-rgb, 20, 45, 25), 0.045)',
                },
            },
            widths.map((w, cellIndex) =>
                // 每行宽度做轻微错落，避免读成「一张网格图」
                skBar(cellIndex === widths.length - 1 ? w : `${parseInt(w, 10) - (index % 3) * 3}%`, 9),
            ),
        ),
    );

    return h(
        'div',
        {
            style: {
                display: 'flex',
                flexDirection: 'column',
                borderRadius: '10px',
                overflow: 'hidden',
                background: 'rgba(255, 255, 255, 0.55)',
            },
        },
        [head, ...rows],
    );
}

/** 列表骨架：5 行「图标 + 两行文本」 */
function buildListSkeleton(): VNode {
    const row = (index: number): VNode =>
        skRow(
            [
                skSquare(20, 6),
                skStack([skBar(`${78 - (index % 3) * 9}%`, 9), skBar(`${52 - (index % 2) * 8}%`, 7)], 6, {
                    flex: '1 1 auto',
                }),
            ],
            10,
            { padding: '9px 4px' },
        );

    return h(
        'div',
        { style: { display: 'flex', flexDirection: 'column', gap: '2px', padding: '8px 10px' } },
        Array.from({ length: 5 }, (_, index) => row(index)),
    );
}

/** 地图控件轻量占位：单块扫光，桌面/移动端尺寸与圆角交由宿主 CSS 控制 */
function buildMapControlSkeleton(): VNode {
    return h('span', {
        class: 'sk sk-map-control',
        'aria-hidden': 'true',
        style: {
            display: 'block',
            width: '100%',
            height: '100%',
            borderRadius: 'inherit',
        },
    });
}

/**
 * 按 variant 生成骨架树。
 * @param variant 结构形态
 * @param minHeight 最小高度（px）
 */
function createSkeletonTree(
    variant: SkeletonVariant,
    minHeight: number,
    extraClass?: unknown,
    extraStyle?: unknown,
): VNode {
    const builders: Record<SkeletonVariant, () => VNode> = {
        panel: buildPanelSkeleton,
        chat: buildChatSkeleton,
        cards: buildCardsSkeleton,
        table: buildTableSkeleton,
        list: buildListSkeleton,
        'map-control': buildMapControlSkeleton,
    };
    const build = builders[variant] || builders.panel;
    return h(
        'div',
        {
            class: ['async-skeleton', extraClass],
            role: 'status',
            'aria-busy': 'true',
            // 读屏语言必须跟随界面语言：translate 在 render 期读取 messages ref，
            // 因此切换语言会触发本节点重渲染（不再硬编码中文）
            'aria-label': translate('common.loading'),
            style: [
                {
                    minHeight: `${minHeight}px`,
                    width: '100%',
                    height: '100%',
                    display: 'flex',
                    flexDirection: 'column',
                    boxSizing: 'border-box',
                    borderRadius: '12px',
                    overflow: 'hidden',
                },
                extraStyle as StyleValue,
            ],
        },
        [build()],
    );
}

/**
 * 生成占位节点（加载中 / 加载失败）。
 * 加载态：结构化骨架（variant 决定形态），复刻目标面板的行高与卡片数，吸收布局跳动。
 * 失败态：纯文字块（此时展示骨架反而会让人误以为仍在加载）。
 *
 * 失败态**不做点击重试**（V3.7.24 修正）：`defineAsyncComponent` 只向 errorComponent
 * 注入 `{ error }`，从不注入 `retry`；其内部的 `retry()` 仅在该次 `load()` 的
 * catch 内调用才有效（靠 `resolve(retry())` 把新 Promise 接回原链路），失败后从
 * 外部再调只会重新拉一次分片而无人消费结果，界面不会更新。此前这里声明了
 * `retry` prop 并把 onClick / role / tabindex 写进了 `style` 对象，等于承诺了一个
 * 从未存在的入口。真正的自愈能力在 `loadWithRetry`（3 次尝试 + 线性退避），
 * 耗尽后需用户刷新页面。
 * @param minHeight 最小高度
 * @param failed 是否为失败态
 * @param label 失败态文案（缺省用 i18n 的「加载失败」）
 * @param variant 加载态骨架形态
 */
function createPlaceholder(
    minHeight: number,
    failed: boolean,
    label?: string,
    variant: SkeletonVariant = 'panel',
): Component {
    return {
        name: failed ? 'AsyncLoadFailed' : 'AsyncSkeleton',
        // defineAsyncComponent 会把 error 作为 prop 传入失败态；不透传到根节点，
        // 否则 DOM 上会多出 error="[object Object]"
        inheritAttrs: false,
        props: failed ? { error: { type: Object, default: null } } : {},
        setup(_props, { attrs }): () => VNode {
            if (!failed) return () => createSkeletonTree(variant, minHeight, attrs.class, attrs.style);

            return () =>
                h(
                    'div',
                    {
                        class: ['async-placeholder', 'async-placeholder--failed', attrs.class],
                        // 失败态是结果而非操作入口：不加 role="button" / cursor: pointer
                        role: 'alert',
                        style: [
                            {
                                minHeight: `${minHeight}px`,
                                display: 'flex',
                                alignItems: 'center',
                                justifyContent: 'center',
                                gap: '8px',
                                padding: '0 12px',
                                textAlign: 'center',
                                borderRadius: '12px',
                                background: 'rgba(198, 40, 40, 0.06)',
                                color: '#c62828',
                                fontSize: '12px',
                                letterSpacing: '0.02em',
                            },
                            attrs.style as StyleValue,
                        ],
                    },
                    label || translate('common.loadFailed'),
                );
        },
    };
}

/**
 * 创建带重试与占位的异步组件。
 * @param loader 动态导入函数，如 `() => import('./Panel.vue')`
 * @param options 见 ResilientAsyncOptions
 */
export function defineResilientAsync(
    loader: () => Promise<unknown>,
    options: ResilientAsyncOptions = {},
) {
    const {
        label,
        retries = 2,
        retryDelayMs = 400,
        delayMs = 180,
        timeoutMs = 25000,
        minHeight = 160,
        variant = 'panel',
    } = options;

    return defineAsyncComponent({
        loader: () => loadWithRetry(loader, retries, retryDelayMs) as Promise<Component>,
        loadingComponent: createPlaceholder(minHeight, false, undefined, variant),
        errorComponent: createPlaceholder(minHeight, true, label, variant),
        delay: delayMs,
        timeout: timeoutMs,
    });
}
