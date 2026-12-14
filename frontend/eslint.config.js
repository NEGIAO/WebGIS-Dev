import js from '@eslint/js';
import prettier from 'eslint-config-prettier';
import vue from 'eslint-plugin-vue';
import tseslint from 'typescript-eslint';
import globals from 'globals';
import { importPipelineEntryRule } from './scripts/importPipelineRule.ts';

/**
 * OL 桶导入禁令（TODO P2「ol 桶导入会绕过 tree-shaking」）。
 * Vite dev 预打包按 import 说明符整包处理且不做 tree-shaking，`ol/geom` 这类桶会把
 * 同目录全部模块（含 GeoTIFF 等重依赖）带进首屏模块图；生产构建虽能 tree-shake，
 * 但 dev 表现极易被误判为「代码有问题」。一律走子路径（`ol/geom/Polygon.js`）。
 *
 * 用 `paths` 而非 `patterns`：gitignore 语义下 `ol/geom` 会连 `ol/geom/Polygon.js`
 * 一并命中（目录模式覆盖其下所有文件），无法表达「只禁桶、放行子路径」。
 */
const OL_BARREL_MESSAGE =
    '禁止 OL 桶导入（dev 预打包不做 tree-shaking，会把整个子目录带进首屏）：请改子路径，如 ol/geom/Polygon.js。';

const OL_BARREL_PATHS = [
    'ol/geom',
    'ol/control',
    'ol/source',
    'ol/layer',
    'ol/format',
    'ol/interaction',
].map((name) => ({ name, message: OL_BARREL_MESSAGE }));

export default [
    // 1. 全局忽略配置
    {
        ignores: [
            'dist/**',
            'node_modules/**',
            'public/**',
            'docs/**',
            // 第三方/预构建源码由上游维护，不纳入项目源码自动修复。
            'src/domains/cesium/vendors/**',
            'src/domains/cesium/modules/wind/index.mjs',
        ],
    },

    // 2. JS 基础推荐
    js.configs.recommended,

    // 3. TypeScript 推荐（ts 文件的 parser）
    ...tseslint.configs.recommended,

    // 4. Vue 推荐（放在 tseslint 之后，.vue 文件的 vue-eslint-parser 覆盖 tseslint parser）
    ...vue.configs['flat/recommended'],

    // 5. Vue 文件中使用 TypeScript 解析器处理 <script>
    {
        files: ['**/*.vue'],
        languageOptions: {
            parserOptions: {
                parser: tseslint.parser,
            },
        },
    },

    // 6. 自定义规则
    {
        files: ['**/*.{js,jsx,ts,tsx,vue}'],
        languageOptions: {
            ecmaVersion: 'latest',
            sourceType: 'module',
            globals: {
                ...globals.browser,
                __APP_VERSION__: 'readonly', // Vite define 注入，构建时从 README.md 自动提取
            },
        },
        rules: {
            'no-console': ['warn', { allow: ['warn', 'error'] }],
            'no-debugger': 'warn',

            // Vue
            'vue/block-lang': 'off',
            'vue/multi-word-component-names': 'off',
            'vue/no-v-html': 'warn',
            'vue/require-explicit-emits': 'warn',

            // 代码质量
            'prefer-const': 'error',
            '@typescript-eslint/no-unused-vars': ['error', {
                argsIgnorePattern: '^_',
                varsIgnorePattern: '^_',
                caughtErrorsIgnorePattern: '^_',
            }],

            // TypeScript：放宽部分限制
            '@typescript-eslint/no-explicit-any': 'off',
        },
    },

    // 7. Node.js 脚本和配置文件
    {
        files: ['scripts/**/*.mjs', '**/*.cjs', 'vite.config.js', '*.config.{js,mjs,ts}', '.tmp-test/**/*.mjs'],
        languageOptions: {
            globals: { ...globals.node, ...globals.browser },
        },
        rules: {
            '@typescript-eslint/no-require-imports': 'off',
        },
    },

    // 8. 领域单向依赖门禁（Docs/Refactor.md §3）
    //    允许：ol -> common、cesium -> common；禁止：common -> ol/cesium、ol <-> cesium。
    //    跨引擎互通必须经 common 的协议层（如 layer-tree/engineTreePort、basemap/catalogProjection）。
    //    等价的可执行审计脚本：python Scripts/CheckDomainDeps.py frontend/src
    //    OL 桶导入禁令对全部 src 生效，故先声明全局块，再由下方域块叠加域约束。
    {
        files: ['src/**/*.{js,ts,vue}'],
        rules: {
            'no-restricted-imports': ['error', { paths: OL_BARREL_PATHS }],
        },
    },
    {
        files: ['src/domains/common/**/*.{js,ts,vue}'],
        rules: {
            'no-restricted-imports': ['error', {
                paths: OL_BARREL_PATHS,
                patterns: [{
                    group: ['@ol/*', '@cesium-domain/*', '**/domains/ol/**', '**/domains/cesium/**'],
                    message: 'common 不得依赖 ol / cesium 域：请改走 common 的协议层（engineTreePort / catalogProjection / data-protocol）。',
                }],
            }],
        },
    },
    {
        files: ['src/domains/cesium/**/*.{js,ts,vue}'],
        rules: {
            'no-restricted-imports': ['error', {
                paths: OL_BARREL_PATHS,
                patterns: [{
                    group: ['@ol/*', '**/domains/ol/**'],
                    message: 'cesium 不得依赖 ol 域：共享能力请上移 common（如 basemap/catalogProjection）。',
                }],
            }],
        },
    },
    {
        files: ['src/domains/ol/**/*.{js,ts,vue}'],
        rules: {
            'no-restricted-imports': ['error', {
                paths: OL_BARREL_PATHS,
                patterns: [{
                    group: ['@cesium-domain/*', '**/domains/cesium/**'],
                    message: 'ol 不得依赖 cesium 域：共享能力请上移 common（如 layer-tree/engineTreePort）。',
                }],
            }],
        },
    },

    // 9. 视图层范式完整性由 python Scripts/CheckVueParadigm.py 校验（ESLint 无法按内容判定）：
    //    已范式化组件（`X.vue` 内仅一行 `<script lang="ts" src="./X.ts">`）禁止出现任何 import，
    //    且模板引用的每个符号必须在 `X.ts` 中有同名 public 成员。
    //    存量未迁移组件不追溯（无 `src` 的 `<script setup>` 继续允许）。

    // UI 只能提交导入请求；驱动与注册器留在引擎域，避免新增入口遗漏失败兜底。
    {
        files: ['src/app/**/*.{ts,vue}', 'src/domains/**/components/**/*.{ts,vue}'],
        plugins: { 'import-pipeline': { rules: { entry: importPipelineEntryRule } } },
        rules: { 'import-pipeline/entry': 'error' },
    },

    // 10. Prettier（最后）
    prettier,
];
