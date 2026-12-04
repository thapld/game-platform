import js from '@eslint/js';
import tseslint from 'typescript-eslint';

export default [
  { ignores: ['**/.next/**', '**/dist/**', '**/next-env.d.ts', '**/playwright-report/**', '**/test-results/**', '**/visual-report/**'] },
  js.configs.recommended,
  ...tseslint.configs.recommended,
];
