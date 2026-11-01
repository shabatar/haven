import js from '@eslint/js';
import globals from 'globals';

export default [
  { ignores: ['dist/', 'node_modules/'] },
  js.configs.recommended,
  {
    rules: {
      'no-unused-vars': ['error', { args: 'after-used', caughtErrors: 'none' }],
      'no-empty': ['error', { allowEmptyCatch: true }],
      eqeqeq: ['error', 'always', { null: 'ignore' }],
      'prefer-const': 'error',
      'no-var': 'error',
    },
  },
  { files: ['public/js/**'], languageOptions: { globals: globals.browser } },
  { files: ['server/**', 'desktop/**', 'test/**', '*.js'], languageOptions: { globals: globals.node } },
  { files: ['desktop/preload.cjs'], languageOptions: { sourceType: 'commonjs' } },
];
