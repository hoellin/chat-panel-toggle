// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Tristan Hoellinger

// main.js must follow from the tracked files and the locked packages alone: build it again from a
// copy holding exactly what git tracks, and compare the bytes.

import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';

const digest = (path) => createHash('sha256').update(readFileSync(path)).digest('hex');
const tracked = execFileSync('git', ['ls-files', '-z'], { encoding: 'utf8' }).split('\0').filter(Boolean);
const copy = mkdtempSync(join(tmpdir(), 'chat-panel-toggle-'));
try {
  for (const file of tracked) {
    mkdirSync(dirname(join(copy, file)), { recursive: true });
    cpSync(file, join(copy, file));
  }
  symlinkSync(resolve('node_modules'), join(copy, 'node_modules'), 'junction');
  execFileSync(process.execPath, ['scripts/build.mjs'], { cwd: copy, stdio: 'inherit' });
  const built = digest('main.js');
  const rebuilt = digest(join(copy, 'main.js'));
  if (built !== rebuilt) {
    process.stderr.write(`main.js differs when built from the tracked files alone: ${built} against ${rebuilt}\n`);
    process.exit(1);
  }
  process.stdout.write(`main.js reproduced from the tracked files, sha256 ${built}\n`);
} finally {
  rmSync(copy, { recursive: true, force: true });
}
