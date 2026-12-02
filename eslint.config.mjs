// SPDX-License-Identifier: AGPL-3.0-only
// Licensing updated; previously distributed under Apache-2.0. See NOTICE.
import js from '@eslint/js';
import tseslint from 'typescript-eslint';

export default tseslint.config(
  { ignores: ['**/dist/**', '**/node_modules/**', '**/coverage/**', '.local/**'] },
  { files: ['**/*.ts', '**/*.tsx'], extends: [js.configs.recommended, ...tseslint.configs.recommended], rules: {
    '@typescript-eslint/no-explicit-any': 'error',
    '@typescript-eslint/consistent-type-imports': 'error',
    '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^_' }]
  } },
  { files: ['apps/server/**/*.ts'], rules: { 'no-restricted-imports': ['error', {
    patterns: [{group: ['@synauta/runner', '@synauta/runner/*', '@synauta/sdk-spike', '@anthropic-ai/*', '@openai/codex-sdk'], message: 'Server depends only on the shared protocol, never agent implementations.'}]
  }] } }
);
