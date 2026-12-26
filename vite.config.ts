import { cloudflareTest } from '@cloudflare/vitest-plugin'
import { defineConfig } from 'vite-plus'

import { TEST_BINDINGS } from './src/mcp/test/bindings'

const MCP_TESTS = 'src/mcp/**/*.test.ts'

export default defineConfig({
    pack: {
        entry: [
            'src/index.ts',
            'src/di/testing.ts',
            'src/orpc/index.ts',
            'src/orpc/testing.ts',
            'src/mcp/index.ts',
            'src/mcp/testing.ts',
            'src/cloudflare-access.ts',
        ],
        format: ['esm'],
        dts: true,
        clean: true,
    },
    test: {
        projects: [
            { test: { name: 'node', include: ['src/**/*.test.ts'], exclude: [MCP_TESTS] } },
            {
                plugins: [
                    cloudflareTest({
                        main: './src/mcp/test/worker.ts',
                        miniflare: {
                            compatibilityDate: '2026-10-19',
                            compatibilityFlags: ['nodejs_compat', 'global_fetch_strictly_public'],
                            kvNamespaces: ['OAUTH_KV'],
                            bindings: TEST_BINDINGS,
                        },
                    }),
                ],
                test: { name: 'workerd', include: [MCP_TESTS], testTimeout: 20_000 },
            },
        ],
    },
    fmt: {
        printWidth: 130,
        tabWidth: 4,
        useTabs: false,
        semi: false,
        singleQuote: true,
        trailingComma: 'all',
        arrowParens: 'avoid',
        bracketSpacing: true,
        bracketSameLine: false,
        quoteProps: 'as-needed',
        endOfLine: 'lf',
        sortImports: {
            groups: ['builtin', 'external', ['internal', 'subpath'], ['parent', 'sibling', 'index'], 'unknown'],
            newlinesBetween: true,
        },
        overrides: [
            {
                files: ['*.yml', '*.yaml'],
                options: {
                    tabWidth: 2,
                },
            },
        ],
    },
    lint: {
        plugins: ['eslint', 'typescript', 'unicorn', 'oxc', 'import', 'promise'],
        categories: {
            correctness: 'error',
            suspicious: 'error',
            perf: 'error',
        },
        options: {
            typeAware: true,
            reportUnusedDisableDirectives: 'error',
        },
        env: {
            builtin: true,
            es2024: true,
        },
        rules: {
            'eslint/no-console': [
                'error',
                {
                    allow: ['info', 'warn', 'error'],
                },
            ],
            'eslint/eqeqeq': 'error',
            'eslint/no-var': 'error',
            'unicorn/import-style': ['error', { styles: { zod: { namespace: true, named: false, default: false } } }],
            'eslint/prefer-const': 'error',
            'typescript/consistent-type-imports': 'error',
            'typescript/no-explicit-any': 'error',
            'typescript/no-floating-promises': 'error',
            'typescript/no-misused-promises': 'error',
            'typescript/await-thenable': 'error',
            'typescript/no-unnecessary-type-assertion': 'error',
            'typescript/no-unsafe-argument': 'error',
            'typescript/no-unsafe-assignment': 'error',
            'typescript/no-unsafe-call': 'error',
            'typescript/no-unsafe-member-access': 'error',
            'typescript/no-unsafe-return': 'error',
            'typescript/no-unsafe-function-type': 'error',
            'typescript/no-deprecated': 'error',
            'typescript/no-non-null-assertion': 'error',
            'typescript/no-empty-object-type': 'error',
            'typescript/no-dynamic-delete': 'error',
            'typescript/no-mixed-enums': 'error',
            'typescript/no-import-type-side-effects': 'error',
            'typescript/ban-ts-comment': 'error',
            'typescript/consistent-type-assertions': 'error',
            'typescript/consistent-type-exports': 'error',
            'typescript/switch-exhaustiveness-check': 'error',
            'typescript/only-throw-error': 'error',
            'typescript/prefer-promise-reject-errors': 'error',
            'typescript/use-unknown-in-catch-callback-variable': 'error',
            'typescript/return-await': 'error',
            'typescript/restrict-plus-operands': 'error',
            'typescript/prefer-nullish-coalescing': ['error', { ignorePrimitives: { string: true } }],
            'typescript/prefer-optional-chain': 'error',
            'typescript/prefer-includes': 'error',
            'typescript/prefer-find': 'error',
            'typescript/prefer-string-starts-ends-with': 'error',
            'import/no-cycle': 'error',
            'import/no-duplicates': 'error',
            'import/no-self-import': 'error',
            'import/no-unassigned-import': 'error',
            'vite-plus/prefer-vite-plus-imports': 'error',
        },
        overrides: [
            {
                files: ['**/*.test.ts', '**/test/**'],
                plugins: ['vitest'],
                rules: {
                    'vitest/expect-expect': [
                        'error',
                        { assertFunctionNames: ['expect', 'expectTypeOf', 'expectPage', 'expectClientError'] },
                    ],
                    'typescript/no-unsafe-argument': 'off',
                    'typescript/no-unsafe-assignment': 'off',
                    'typescript/no-unsafe-call': 'off',
                    'typescript/no-unsafe-member-access': 'off',
                    'typescript/no-unsafe-return': 'off',
                    'typescript/prefer-promise-reject-errors': 'off',
                },
            },
        ],
        jsPlugins: [
            {
                name: 'vite-plus',
                specifier: 'vite-plus/oxlint-plugin',
            },
        ],
    },
})
