// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Tristan Hoellinger

// The community directory's newest scanner layer, the UI wording rule the scanner leaves off, and
// typescript-eslint's strict and stylistic type-checked rules, with any warning failing the run. Inline
// configuration is refused, so no rule can be disabled in the code.

import { fileURLToPath } from 'node:url';

import { defineConfig, globalIgnores } from 'eslint/config';
import obsidianmd from 'eslint-plugin-obsidianmd';
import tseslint from 'typescript-eslint';

/** Set where CI has put a build of obsidianmd's master, at a pinned commit, in place of its release. */
const master = process.env.OBSIDIANMD_MASTER === 'true';

const root = fileURLToPath(new URL('..', import.meta.url));
/** The TypeScript files obsidianmd's type-checked rules apply to. */
const typescript = ['**/*.{ts,cts,mts,tsx}'];

export default defineConfig([
  globalIgnores([
    '**/node_modules/',
    'main.js',
    'coverage/',
    'reports/',
    '.stryker-tmp/',
    'e2e/.cache/',
    'e2e/logs/',
    '.eslint-master/',
  ]),
  ...obsidianmd.configs.recommended,
  // The master build brings its own typescript-eslint, which cannot share a namespace with this one.
  ...(master
    ? []
    : [
        {
          files: typescript,
          extends: [tseslint.configs.strictTypeChecked, tseslint.configs.stylisticTypeChecked],
          // obsidianmd's guide for stricter configs: its own no-misused-promises knows Obsidian's chaining calls.
          rules: { '@typescript-eslint/no-misused-promises': 'off' },
        },
      ]),
  {
    // Each TypeScript file takes its types from the nearest tsconfig.json: the plugin, tools/, or e2e/.
    files: typescript,
    languageOptions: { parserOptions: { projectService: true, tsconfigRootDir: root } },
  },
  {
    files: typescript,
    rules: {
      'obsidianmd/settings-tab/no-manual-html-headings': 'error',
      'obsidianmd/settings-tab/no-problematic-settings-headings': 'error',
      'obsidianmd/sample-names': 'error',
      'obsidianmd/no-sample-code': 'error',
      'obsidianmd/platform': 'error',
      'obsidianmd/no-plugin-as-component': 'error',
      'obsidianmd/detach-leaves': 'error',
      'obsidianmd/no-static-styles-assignment': 'error',
      'obsidianmd/no-view-references-in-plugin': 'error',
      'obsidianmd/no-unsupported-api': 'error',
      'obsidianmd/commands/no-command-in-command-id': 'error',
      'obsidianmd/commands/no-plugin-id-in-command-id': 'error',
      'obsidianmd/ui/sentence-case': ['error', { ignoreWords: ['Claudian'] }],
    },
  },
  {
    linterOptions: { noInlineConfig: true, reportUnusedDisableDirectives: 'error', reportUnusedInlineConfigs: 'error' },
  },
]);
