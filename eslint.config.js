import js from '@eslint/js';
import { defineConfig, globalIgnores } from 'eslint/config';
import prettier from 'eslint-config-prettier';
import reactHooks from 'eslint-plugin-react-hooks';
import reactRefresh from 'eslint-plugin-react-refresh';
import globals from 'globals';
import tseslint from 'typescript-eslint';

export default defineConfig(
  globalIgnores(['**/dist/**', '**/node_modules/**', '**/coverage/**']),

  js.configs.recommended,
  tseslint.configs.recommended,

  // Backend, shared package and root config files run on Node
  {
    files: ['apps/api/**/*.ts', 'packages/**/*.ts', '*.js'],
    languageOptions: { globals: globals.node },
  },

  // Frontend runs in the browser
  {
    files: ['apps/web/**/*.{ts,tsx}'],
    languageOptions: { globals: globals.browser },
    plugins: {
      'react-hooks': reactHooks,
      'react-refresh': reactRefresh,
    },
    rules: {
      ...reactHooks.configs.recommended.rules,
      'react-refresh/only-export-components': ['warn', { allowConstantExport: true }],
    },
  },

  // Project-wide rules
  {
    rules: {
      '@typescript-eslint/consistent-type-imports': 'error',
      '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^_' }],
    },
  },

  {
    files: ['apps/api/src/**/*.ts'],
    ignores: [
      'apps/api/src/jobs/**',
      'apps/api/src/scripts/**',
      'apps/api/src/tenancy/**',
      'apps/api/src/test/**',
      'apps/api/src/**/*.test.ts',
    ],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              group: ['**/tenancy/system', '**/tenancy/system.js'],
              message:
                'runAsSystem skips workspace isolation. Only src/jobs and src/scripts may use it.',
            },
          ],
        },
      ],
    },
  },

  // Must stay last: turns off rules that clash with Prettier
  prettier,
);
