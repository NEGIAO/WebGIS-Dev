/**
 * ChatConfigPanel.vue 实例逻辑（个人 Agent 配置面板）
 */
import { computed, defineComponent, inject, nextTick, onMounted, reactive, ref, type ComputedRef, type Ref, type WritableComputedRef } from 'vue';
import {
    Boxes,
    ChevronDown,
    Eye,
    EyeOff,
    Globe,
    KeyRound,
    MessageSquareText,
    RefreshCw,
    RotateCcw,
    Save,
    SlidersHorizontal,
    Trash2,
} from '@lucide/vue';
import { useLocale } from '@common/app/useLocale';
import ThemedSelect from '@common/ui/ThemedSelect.vue';
import {
    saveDirectBrowser,
    saveStreamMode,
    STREAM_MODE_LABELS,
    type StreamMode,
} from '@common/chat/composables/agentConfig/streamPolicy';

export class Instance {
    public config: Record<string, any>;
    public t: any;
    public modelInputRef: Ref<HTMLInputElement | null>;
    /** V3.7.26：API Key 输入框 ref，用于挂载时清除浏览器密码管理器的自动回填 */
    public apiKeyInputRef: Ref<HTMLInputElement | null>;
    public showModelDropdown: Ref<boolean>;
    public showKey: Ref<boolean>;
    public openSections: Record<string, boolean>;
    public modelQuery: Ref<string>;
    public filteredModels: ComputedRef<any[]>;
    /** V3.7.8：Extra Body 文本 ↔ draft 对象的双向适配（对象 → 美化 JSON；输入 → 原样保留，保存时校验） */
    public extraBodyText: WritableComputedRef<string>;
    /** V3.7.25：流式模式四态选项（default 跟随管理员 / auto / on / off） */
    public streamModeOptions = (Object.keys(STREAM_MODE_LABELS) as StreamMode[]).map((value) => ({
        value,
        label: STREAM_MODE_LABELS[value],
    }));

    constructor() {
        this.config = inject<Record<string, any>>('chatAgentConfig', reactive({}));
        const { t } = useLocale();
        this.t = t;

        this.modelInputRef = ref<HTMLInputElement | null>(null);
        this.apiKeyInputRef = ref<HTMLInputElement | null>(null);
        this.showModelDropdown = ref(false);
        this.showKey = ref(false);

        this.openSections = reactive<Record<string, boolean>>({
            credentials: false,
            model: true,
            params: false,
            prompt: false,
        });

        this.modelQuery = ref('');

        this.filteredModels = computed<any[]>(() => {
            const q = this.modelQuery.value.trim().toLowerCase();
            const list: any[] = this.config.selectModels || [];
            if (!q) return list;
            return list.filter(
                (m: any) => m.id.toLowerCase().includes(q) || String(m.name || '').toLowerCase().includes(q),
            );
        });

        this.extraBodyText = computed<string>({
            get: () => {
                const v = this.config.userConfigDraft?.extra_body;
                if (typeof v === 'string') return v; // 用户正在编辑的原始文本原样回显
                return JSON.stringify(v ?? {}, null, 2);
            },
            set: (raw: string) => {
                // 输入过程仅暂存原始文本（非法 JSON 不打断打字），保存时统一校验转换
                this.config.userConfigDraft.extra_body = raw;
            },
        });

        // V3.7.26：浏览器密码管理器对 password 输入框的自动回填不可靠地忽略 autocomplete=off，
        // 会把历史错误 Key 写入 draft 进而透传 override_api_key 导致请求持续失败。
        // 这里在挂载后清空「非个人 Key 模式」下的草稿值；个人 Key 模式的合法草稿予以保留。
        //
        // 判据必须是 isPersonalMode 而非 isDirectMode：后者 = isDefaultAIMode || isPersonalMode，
        // 若用它作守卫，「默认 AI 模式」（最常见的免费模式）会被一并跳过——自动回填的旧 Key
        // 留在草稿里，保存时 personalApiKey 非空即误切个人 Key 模式，正是本缺陷要修的场景。
        onMounted(() => {
            void nextTick(() => {
                if (this.config.isPersonalMode) return;
                this.config.userConfigDraft.api_key = '';
                if (this.apiKeyInputRef.value) {
                    this.apiKeyInputRef.value.value = '';
                }
            });
        });
    }

    public toggleSection = (key: string) => {
        this.openSections[key] = !this.openSections[key];
    };

    /** V3.7.8：Extra Body 输入回写（TS 断言必须放在 .ts 实例层——外部 src 脚本的模板表达式按纯 JS 编译，`as` 会直接语法错误） */
    public onExtraBodyInput = (event: Event) => {
        this.extraBodyText.value = (event.target as HTMLTextAreaElement).value;
    };

    /** V3.7.25：流式模式切换即时持久化，改动对所有通道立即生效
     *  V3.7.25 CR：改用 ThemedSelect 后 @change 直接回传选项 value（不再是 DOM Event） */
    public onStreamModeChange = (value: StreamMode) => {
        saveStreamMode(value);
    };

    public toggleDirectBrowser = () => {
        const next = this.config.directBrowser === false;
        saveDirectBrowser(next);
    };

    public onModelQueryInput = (event: Event) => {
        this.modelQuery.value = (event.target as HTMLInputElement | null)?.value || '';
    };

    public pickModel = (id: string) => {
        this.config.userConfigDraft.model = id;
        this.modelQuery.value = '';
        this.showModelDropdown.value = false;
    };

    public openModelDropdown = () => {
        this.modelQuery.value = '';
        this.showModelDropdown.value = true;
    };

    public toggleModelDropdown = () => {
        this.showModelDropdown.value = !this.showModelDropdown.value;
        if (this.showModelDropdown.value) {
            this.modelQuery.value = '';
            this.modelInputRef.value?.focus();
        }
    };

    public onModelInputBlur = () => {
        setTimeout(() => {
            this.showModelDropdown.value = false;
        }, 150);
    };

    /** 强制刷新模型列表（绕过后端 180s 缓存） */
    public refreshModels = async () => {
        await this.config.reloadAgentConfig(true);
        await this.config.loadAvailableModels(true);
    };
}

export default defineComponent({
    name: 'ChatConfigPanel',
    components: {
        Boxes,
        ChevronDown,
        Eye,
        EyeOff,
        Globe,
        KeyRound,
        MessageSquareText,
        RefreshCw,
        RotateCcw,
        Save,
        SlidersHorizontal,
        ThemedSelect,
        Trash2,
    },
    setup() {
        return new Instance();
    },
});
