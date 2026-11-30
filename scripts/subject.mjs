// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Tristan Hoellinger

// CI unpacks an artefact apart from the checkout, then runs this: the artefact must hold exactly the
// named files, each with its digest, and only then are they copied into place. A file the artefact
// should not hold never reaches the workspace, whose scripts the end-to-end jobs run.
//
//   node scripts/subject.mjs <unpacked folder> <target folder> main.js=<sha256> [manifest.json=<sha256>]

import { createHash } from 'node:crypto';
import { copyFileSync, mkdirSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const [from = '', to = '', ...expected] = process.argv.slice(2);
const files = new Map(
  expected.map((pair) => {
    const [name = '', digest = ''] = pair.split('=');
    return [name, digest];
  }),
);
const malformed = [...files].some(([name, digest]) => name === '' || !/^[0-9a-f]{64}$/.test(digest));
if (from === '' || to === '' || files.size === 0 || malformed) {
  throw new Error('usage: node scripts/subject.mjs <unpacked folder> <target folder> <file>=<sha256>...');
}

const held = readdirSync(from).sort();
const wanted = [...files.keys()].sort();
if (held.join('\n') !== wanted.join('\n')) {
  throw new Error(`${from} holds ${held.join(', ') || 'nothing'}, not exactly ${wanted.join(', ')}`);
}
for (const [name, digest] of files) {
  const actual = createHash('sha256')
    .update(readFileSync(join(from, name)))
    .digest('hex');
  if (actual !== digest) throw new Error(`${name} has sha256 ${actual}, not ${digest}`);
}
mkdirSync(to, { recursive: true });
for (const name of files.keys()) copyFileSync(join(from, name), join(to, name));
process.stdout.write(`${wanted.join(', ')}: digests match; copied to ${to}\n`);
