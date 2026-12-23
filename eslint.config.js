import eslint from '@eslint/js';
import { defineConfig } from 'eslint/config';
import tseslint from 'typescript-eslint';

export default defineConfig(
  {
    ignores: [
      'node_modules/**',
      'coverage/**',
      'contracts/receiver/**',
      'contracts/treasury/**',
      'contracts/target/**',
      'contracts/evm/artifacts/**',
      'contracts/evm/cache/**',
    ],
  },
  eslint.configs.recommended,
  tseslint.configs.strictTypeChecked,
  tseslint.configs.stylisticTypeChecked,
  {
    // node:test runs what describe and it register, so their promises need no await.
    files: ['contracts/evm/test/**'],
    rules: { '@typescript-eslint/no-floating-promises': 'off' },
  },
  {
    languageOptions: {
      parserOptions: {
        projectService: { allowDefaultProject: ['*.js', 'bin/*.js'] },
        tsconfigRootDir: import.meta.dirname,
      },
    },
  },
);
