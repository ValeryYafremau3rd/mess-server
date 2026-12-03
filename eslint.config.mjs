import js from '@eslint/js';
import globals from 'globals';
import config0 from './rest-api/eslint.config.mjs';
import config1 from './graphql-service/eslint.config.mjs';
import config2 from './websocket-service/eslint.config.mjs';
export default [
  {
    ignores: [
      '**/node_modules/**',
      '**/dist/**',
      '**/coverage/**',
      '**/eslint.config.mjs',
      '.lint-report.json',
    ],
  },
  ...config0
    .filter((config) => !config.ignores)
    .map((config) => ({ ...config, files: ['rest-api/**/*.ts'] })),
  ...config1
    .filter((config) => !config.ignores)
    .map((config) => ({ ...config, files: ['graphql-service/**/*.ts'] })),
  ...config2
    .filter((config) => !config.ignores)
    .map((config) => ({ ...config, files: ['websocket-service/**/*.ts'] })),
  {
    files: ['file-service/**/*.js'],
    languageOptions: { globals: globals.node },
    rules: js.configs.recommended.rules,
  },
];
