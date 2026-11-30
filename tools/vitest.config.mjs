// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Tristan Hoellinger

import { fileURLToPath } from 'node:url';

import { defineConfig } from 'vitest/config';

export default defineConfig({
  root: fileURLToPath(new URL('..', import.meta.url)),
  cacheDir: 'tools/node_modules/.vite',
  test: {
    include: ['tools/test/**/*.test.ts'],
    environment: 'node',
    // The exhaustive tests walk millions of states in seconds, several times slower under Stryker's instrumentation,
    // where a test that times out would count as killing a mutant.
    testTimeout: 60_000,
    coverage: {
      provider: 'v8',
      // The core makes every decision, so all of it is exercised here; the adapter is covered end to end.
      include: ['src/core.ts'],
      thresholds: { lines: 100, branches: 100, functions: 100, statements: 100 },
      reporter: ['text'],
    },
  },
});
