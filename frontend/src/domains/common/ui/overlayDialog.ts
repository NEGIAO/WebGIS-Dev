/**
 * 统一全局遮罩弹层状态与接口（GlobalLoading Overlay Template）
 *
 * 定位：
 *   全站除轻量 toast（Message / useMessage）外，所有模态确认、提示、输入、
 *   选择、属性详情与安全校验均复用 GlobalLoading.vue 的同一 HUD 遮罩壳。
 *   业务方只需通过 showOverlay / confirmOverlay / promptOverlay / alertOverlay
 *   传入数据与回调，不再各自编写弹窗外壳、遮罩、按钮与键盘监听。
 */
import { reactive, ref } from 'vue';

export type OverlayTone = 'default' | 'brand' | 'warning' | 'danger' | 'success';
export type OverlaySize = 'sm' | 'md' | 'lg';
export type OverlayIcon =
    | 'info'
    | 'confirm'
    | 'warning'
    | 'danger'
    | 'success'
    | 'globe'
    | 'layers'
    | 'box'
    | 'navigation'
    | 'shield'
    | 'sliders'
    | 'link'
    | 'upload'
    | 'key'
    | 'search'
    | 'folder'
    | 'pin';

export type OverlayButtonVariant = 'primary' | 'secondary' | 'danger' | 'ghost';

export interface OverlayChip {
    label: string;
    icon?: OverlayIcon;
}

export interface OverlayStat {
    label: string;
    value: string;
    tone?: 'default' | 'on' | 'off';
    /** 0..100 可选进度条 */
    progress?: number;
}

export interface OverlayRow {
    label: string;
    value: string;
    mono?: boolean;
}

export interface OverlayChoice {
    id: string;
    label: string;
    description?: string;
    icon?: OverlayIcon;
    badge?: string;
}

export interface OverlayFieldOption {
    value: string;
    label: string;
    group?: string;
}

export interface OverlayField {
    key: string;
    type: 'text' | 'url' | 'password' | 'number' | 'textarea' | 'readonly' | 'select' | 'segmented';
    label?: string;
    placeholder?: string;
    value?: string;
    min?: number | string;
    max?: number | string;
    step?: number | string;
    rows?: number;
    options?: OverlayFieldOption[];
    searchable?: boolean;
    copyable?: boolean;
    required?: boolean;
    disabled?: boolean;
    hint?: string;
    error?: string;
    autofocus?: boolean;
    /** 按当前表单值决定字段是否显示 */
    visibleWhen?: (values: Record<string, string>) => boolean;
    /** 即时校验函数，返回空串表示通过，否则返回错误文案 */
    validate?: (value: string, values: Record<string, string>) => string;
}

export interface OverlayActionContext {
    id: string;
    values: Record<string, string>;
    close: (reason?: OverlayCloseReason) => void;
    update: (patch: Partial<OverlayDialogOptions>) => void;
    setFieldError: (key: string, error: string) => void;
}

export interface OverlayButton {
    id?: string;
    label: string;
    variant?: OverlayButtonVariant;
    icon?: OverlayIcon;
    badge?: string;
    disabled?: boolean | ((values: Record<string, string>) => boolean);
    loading?: boolean;
    fullWidth?: boolean;
    autofocus?: boolean;
    /** 点击后是否自动关闭弹层；若 onClick 显式返回 false 则保持打开 */
    closeOnClick?: boolean;
    onClick?: (
        values: Record<string, string>,
        ctx: OverlayActionContext,
    ) => void | boolean | Promise<void | boolean>;
}

export type OverlayCloseReason = 'close' | 'esc' | 'overlay' | 'replace' | 'api' | 'action';

export interface OverlayDialogOptions {
    id?: string;
    title?: string;
    subtitle?: string;
    tag?: string;
    icon?: OverlayIcon;
    tone?: OverlayTone;
    size?: OverlaySize;
    message?: string;
    hint?: string;
    warning?: string;
    error?: string;
    success?: string;
    countdown?: string;
    countdownExpired?: boolean;
    chips?: OverlayChip[];
    stats?: OverlayStat[];
    rows?: OverlayRow[];
    /** 字段分区标题与提示（如「重设源坐标系」） */
    sectionTitle?: string;
    sectionHint?: string;
    sectionWarning?: string;
    choices?: OverlayChoice[];
    onChoice?: (choiceId: string, ctx: OverlayActionContext) => void | boolean | Promise<void | boolean>;
    fields?: OverlayField[];
    /** 仅当存在需要真实 DOM 挂载的组件（如 TurnstileWidget）时开启 Teleport 宿主槽 */
    portalTarget?: boolean;
    /** 表单域变化回调 */
    onFieldChange?: (key: string, value: string, values: Record<string, string>) => void;
    buttons?: OverlayButton[];
    buttonLayout?: 'row' | 'stack' | 'dual-mode';
    showClose?: boolean;
    closeOnEsc?: boolean;
    closeOnOverlay?: boolean;
    onClose?: (reason: OverlayCloseReason) => void;
}

export interface OverlayDialogState {
    open: boolean;
    id: string;
    version: number;
    options: OverlayDialogOptions | null;
    values: Record<string, string>;
    fieldErrors: Record<string, string>;
}

export interface OverlayHandle {
    id: string;
    update: (patch: Partial<OverlayDialogOptions>) => void;
    close: (reason?: OverlayCloseReason) => void;
    getValues: () => Record<string, string>;
    setFieldError: (key: string, error: string) => void;
}

let overlaySeq = 0;

/** 供 GlobalLoading.vue 消费的全局唯一弹层状态 */
export const overlayDialogState = reactive<OverlayDialogState>({
    open: false,
    id: '',
    version: 0,
    options: null,
    values: {},
    fieldErrors: {},
});

/** Teleport 宿主槽是否已在 GlobalLoading 内挂载完成（供 Turnstile 等真实 DOM 部件使用） */
export const overlayPortalReady = ref(false);

export const OVERLAY_PORTAL_ID = 'global-loading-overlay-portal';

function initFieldValues(fields?: OverlayField[]): Record<string, string> {
    const map: Record<string, string> = {};
    if (!Array.isArray(fields)) return map;
    for (const field of fields) {
        map[field.key] = field.value ?? '';
    }
    return map;
}

function initFieldErrors(fields?: OverlayField[]): Record<string, string> {
    const map: Record<string, string> = {};
    if (!Array.isArray(fields)) return map;
    for (const field of fields) {
        if (field.error) map[field.key] = field.error;
    }
    return map;
}

function clearRecord(target: Record<string, string>) {
    for (const key of Object.keys(target)) {
        delete target[key];
    }
}

export function validateOverlayFields(options: OverlayDialogOptions | null = overlayDialogState.options): boolean {
    if (!options?.fields?.length) return true;
    let valid = true;
    for (const field of options.fields) {
        if (field.visibleWhen && !field.visibleWhen(overlayDialogState.values)) {
            overlayDialogState.fieldErrors[field.key] = '';
            continue;
        }
        const value = overlayDialogState.values[field.key] ?? '';
        let err = '';
        if (field.required && !String(value).trim()) {
            err = '此项不能为空';
        } else if (typeof field.validate === 'function') {
            err = field.validate(value, overlayDialogState.values) || '';
        }
        overlayDialogState.fieldErrors[field.key] = err;
        if (err) valid = false;
    }
    return valid;
}

export function setOverlayFieldValue(key: string, value: string): void {
    overlayDialogState.values[key] = value;
    const opts = overlayDialogState.options;
    if (!opts) return;
    const field = opts.fields?.find((item) => item.key === key);
    if (field?.validate) {
        overlayDialogState.fieldErrors[key] = field.validate(value, overlayDialogState.values) || '';
    } else if (overlayDialogState.fieldErrors[key]) {
        overlayDialogState.fieldErrors[key] = '';
    }
    opts.onFieldChange?.(key, value, { ...overlayDialogState.values });
}

export function setOverlayFieldError(id: string, key: string, error: string): void {
    if (!overlayDialogState.open || (id && overlayDialogState.id !== id)) return;
    overlayDialogState.fieldErrors[key] = error;
}

export function createOverlayActionContext(id: string): OverlayActionContext {
    return {
        id,
        get values() {
            return { ...overlayDialogState.values };
        },
        close: (reason = 'action') => hideOverlay(id, reason),
        update: (patch) => updateOverlay(id, patch),
        setFieldError: (key, error) => setOverlayFieldError(id, key, error),
    };
}

/**
 * 打开全局统一遮罩弹层（若当前已有其他弹层，会先触发其 onClose('replace')）。
 */
export function showOverlay(options: OverlayDialogOptions): OverlayHandle {
    const prevOpts = overlayDialogState.open ? overlayDialogState.options : null;
    const prevId = overlayDialogState.id;

    const id = options.id || `overlay_${++overlaySeq}`;

    // 若新弹层不再提供 portalTarget（或切换了弹层 ID），立即重置就绪标记防止 Teleport 悬空报错
    if (prevId !== id || (prevOpts?.portalTarget && !options.portalTarget)) {
        overlayPortalReady.value = false;
    }

    // 先切换状态再触发被顶替者的 onClose，防止旧回调误关新弹层
    overlayDialogState.id = id;
    overlayDialogState.options = {
        showClose: true,
        closeOnEsc: true,
        closeOnOverlay: true,
        tone: 'default',
        size: 'sm',
        buttonLayout: 'row',
        ...options,
    };
    clearRecord(overlayDialogState.values);
    Object.assign(overlayDialogState.values, initFieldValues(options.fields));
    clearRecord(overlayDialogState.fieldErrors);
    Object.assign(overlayDialogState.fieldErrors, initFieldErrors(options.fields));
    overlayDialogState.version += 1;
    overlayDialogState.open = true;

    if (prevOpts && prevId !== id) {
        try {
            prevOpts.onClose?.('replace');
        } catch (err) {
            console.error('[OverlayDialog] previous onClose threw:', err);
        }
    }

    return {
        id,
        update: (patch) => updateOverlay(id, patch),
        close: (reason = 'api') => hideOverlay(id, reason),
        getValues: () => ({ ...overlayDialogState.values }),
        setFieldError: (key, error) => setOverlayFieldError(id, key, error),
    };
}

/**
 * 局部更新当前活动遮罩弹层的内容、倒计时、按钮状态或字段定义。
 */
export function updateOverlay(id: string, patch: Partial<OverlayDialogOptions>): void {
    if (!overlayDialogState.open || (id && overlayDialogState.id !== id)) return;
    if (!overlayDialogState.options) return;

    const nextOptions: OverlayDialogOptions = {
        ...overlayDialogState.options,
        ...patch,
    };
    overlayDialogState.options = nextOptions;

    if (patch.fields) {
        for (const field of patch.fields) {
            if (!(field.key in overlayDialogState.values) && field.value !== undefined) {
                overlayDialogState.values[field.key] = field.value;
            }
            if (field.error !== undefined) {
                overlayDialogState.fieldErrors[field.key] = field.error;
            }
        }
    }
    overlayDialogState.version += 1;
}

/**
 * 关闭指定（或当前）全局遮罩弹层。
 */
export function hideOverlay(id?: string, reason: OverlayCloseReason = 'api'): void {
    if (!overlayDialogState.open) return;
    if (id && overlayDialogState.id !== id) return;

    const closingOptions = overlayDialogState.options;
    overlayDialogState.open = false;
    overlayDialogState.id = '';
    overlayDialogState.options = null;
    overlayPortalReady.value = false;
    clearRecord(overlayDialogState.values);
    clearRecord(overlayDialogState.fieldErrors);

    if (closingOptions?.onClose && reason !== 'action') {
        try {
            closingOptions.onClose(reason);
        } catch (err) {
            console.error('[OverlayDialog] onClose threw:', err);
        }
    }
}

export interface AlertOverlayOptions {
    title?: string;
    message: string;
    hint?: string;
    tone?: OverlayTone;
    icon?: OverlayIcon;
    confirmText?: string;
}

/**
 * 单按钮信息提示遮罩（替代 window.alert）。
 */
export function alertOverlay(input: string | AlertOverlayOptions): Promise<void> {
    const opts: AlertOverlayOptions = typeof input === 'string' ? { message: input } : input;
    return new Promise<void>((resolve) => {
        let settled = false;
        const done = () => {
            if (settled) return;
            settled = true;
            resolve();
        };
        showOverlay({
            title: opts.title,
            message: opts.message,
            hint: opts.hint,
            tone: opts.tone ?? 'brand',
            icon: opts.icon ?? 'info',
            buttons: [
                {
                    id: 'ok',
                    label: opts.confirmText || '知道了',
                    variant: 'primary',
                    autofocus: true,
                    onClick: () => {
                        done();
                    },
                },
            ],
            onClose: done,
        });
    });
}

export interface ConfirmOverlayOptions {
    title?: string;
    message: string;
    hint?: string;
    confirmText?: string;
    cancelText?: string;
    tone?: OverlayTone;
    danger?: boolean;
}

/**
 * 双按钮确认遮罩（替代 window.confirm）。
 */
export function confirmOverlay(input: string | ConfirmOverlayOptions): Promise<boolean> {
    const opts: ConfirmOverlayOptions = typeof input === 'string' ? { message: input } : input;
    const isDanger = Boolean(opts.danger || opts.tone === 'danger');
    const tone: OverlayTone = opts.tone ?? (isDanger ? 'danger' : 'brand');
    return new Promise<boolean>((resolve) => {
        let settled = false;
        const finish = (value: boolean) => {
            if (settled) return;
            settled = true;
            resolve(value);
        };
        showOverlay({
            title: opts.title || '请确认',
            message: opts.message,
            hint: opts.hint,
            tone,
            icon: isDanger ? 'warning' : tone === 'warning' ? 'warning' : 'confirm',
            buttons: [
                {
                    id: 'cancel',
                    label: opts.cancelText || '取消',
                    variant: 'secondary',
                    autofocus: true,
                    onClick: () => finish(false),
                },
                {
                    id: 'confirm',
                    label: opts.confirmText || '确定',
                    variant: isDanger ? 'danger' : 'primary',
                    onClick: () => finish(true),
                },
            ],
            onClose: () => finish(false),
        });
    });
}

export interface PromptOverlayOptions {
    title?: string;
    message?: string;
    hint?: string;
    label?: string;
    placeholder?: string;
    defaultValue?: string;
    multiline?: boolean;
    rows?: number;
    confirmText?: string;
    cancelText?: string;
    tone?: OverlayTone;
    required?: boolean;
    validate?: (value: string) => string;
}

/**
 * 文本输入遮罩（替代 window.prompt）。
 */
export function promptOverlay(options: PromptOverlayOptions): Promise<string | null> {
    return new Promise<string | null>((resolve) => {
        let settled = false;
        const finish = (value: string | null) => {
            if (settled) return;
            settled = true;
            resolve(value);
        };
        showOverlay({
            title: options.title || '请输入',
            message: options.message,
            hint: options.hint,
            tone: options.tone ?? 'brand',
            icon: 'info',
            fields: [
                {
                    key: 'value',
                    type: options.multiline ? 'textarea' : 'text',
                    label: options.label,
                    placeholder: options.placeholder,
                    value: options.defaultValue ?? '',
                    rows: options.rows ?? 5,
                    required: options.required,
                    autofocus: true,
                    validate: options.validate,
                },
            ],
            buttons: [
                {
                    id: 'cancel',
                    label: options.cancelText || '取消',
                    variant: 'secondary',
                    onClick: () => finish(null),
                },
                {
                    id: 'confirm',
                    label: options.confirmText || '确定',
                    variant: 'primary',
                    onClick: (values) => {
                        finish(values.value ?? '');
                    },
                },
            ],
            onClose: () => finish(null),
        });
    });
}
