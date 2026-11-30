// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Tristan Hoellinger

// The production build, and the only one: the community directory rebuilds main.js with this
// script and compares the result with the release, so it must depend on nothing but the
// tracked sources and the locked esbuild.

import { build } from 'esbuild';

await build({
  entryPoints: ['src/main.ts'],
  outfile: 'main.js',
  bundle: true,
  format: 'cjs',
  platform: 'browser',
  target: 'es2022',
  // Obsidian supplies these at run time; bundling them would ship a second copy.
  external: ['obsidian', 'electron', '@codemirror/*', '@lezer/*'],
  // A banner keeps the licence at the top; esbuild moves legal comments to the end otherwise.
  banner: {
    js: '/*! SPDX-License-Identifier: MIT\n * Copyright (c) 2026 Tristan Hoellinger */',
  },
  legalComments: 'none',
  // Obsidian's review checklist asks for a minified main.js; no sourcemap, which would carry every source.
  minify: true,
  sourcemap: false,
  charset: 'utf8',
  logLevel: 'warning',
});
