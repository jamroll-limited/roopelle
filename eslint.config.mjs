import js from '@eslint/js';
import hooks from 'eslint-plugin-react-hooks';
import ts from 'typescript-eslint';
export default ts.config(
  { ignores: ['**/dist/**', '**/.next*/**', '**/.next-e2e/**', '**/generated/**', '**/node_modules/**', '**/test-results/**', '**/next-env.d.ts'] },
  js.configs.recommended, ...ts.configs.recommended,
  { rules: { '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^_', varsIgnorePattern: '^_' }], 'no-undef': 'off' } },
  { files: ['apps/{storefront,admin}/**/*.tsx'], plugins: { 'react-hooks': hooks }, rules: { 'react-hooks/rules-of-hooks': 'error', 'react-hooks/exhaustive-deps': 'error' } },
);
