// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Tristan Hoellinger

// Every mutant of the core must be killed: a survivor is a missing test, or a change of no
// consequence, which the code is rewritten to rule out. Mutating in place lets the tests resolve
// their packages from tools/; CI starts from a clean checkout each time.
export default {
  testRunner: 'vitest',
  vitest: { configFile: 'tools/vitest.config.mjs' },
  checkers: ['typescript'],
  tsconfigFile: 'tools/tsconfig.json',
  plugins: ['@stryker-mutator/vitest-runner', '@stryker-mutator/typescript-checker'],
  mutate: ['src/core.ts'],
  inPlace: true,
  coverageAnalysis: 'perTest',
  thresholds: { high: 100, low: 100, break: 100 },
  reporters: ['clear-text', 'progress'],
  tempDirName: '.stryker-tmp',
};
