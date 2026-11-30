// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Tristan Hoellinger

// The one command behind `npm run check`, after `npm ci` in the root, tools/, and e2e/. Every step
// runs even when one fails, so that a run reports every problem; `npm run mutation` runs the
// mutation tests alone, since they take longer.

import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

/** A tool's own entry point, run with this Node so that no shell or platform shim is involved. */
function bin(pkg, name = pkg) {
  const dir = join('tools', 'node_modules', pkg);
  const { bin: entry } = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'));
  return join(dir, typeof entry === 'string' ? entry : entry[name]);
}

const STEPS = {
  format: [bin('prettier'), '--check', '.'],
  lint: [bin('eslint'), '--max-warnings', '0', '.'],
  'typecheck the plugin and its unit tests': [bin('typescript', 'tsc'), '-p', 'tools/tsconfig.json'],
  'typecheck the end-to-end tests': [bin('typescript', 'tsc'), '-p', 'e2e/tsconfig.json'],
  'unit tests with coverage': [bin('vitest'), 'run', '--config', 'tools/vitest.config.mjs', '--coverage'],
  build: ['scripts/build.mjs'],
  reproducibility: ['scripts/reproducible.mjs'],
};
const MUTATION = { 'mutation tests': [bin('@stryker-mutator/core', 'stryker'), 'run', 'tools/stryker.config.mjs'] };

const steps = process.argv[2] === 'mutation' ? MUTATION : STEPS;
const failed = [];
for (const [name, args] of Object.entries(steps)) {
  process.stdout.write(`\n> ${name}\n`);
  const { status } = spawnSync(process.execPath, args, { stdio: 'inherit' });
  if (status !== 0) failed.push(name);
}
if (failed.length > 0) {
  process.stderr.write(`\nFailed: ${failed.join(', ')}\n`);
  process.exit(1);
}
process.stdout.write('\nEvery step passed.\n');
