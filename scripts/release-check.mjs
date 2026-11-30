// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Tristan Hoellinger

// The release workflow runs this with the tag it was pushed for. Obsidian installs the release tagged
// exactly as manifest.json's version or, on an Obsidian older than its minAppVersion, the newest
// version versions.json allows, so the tag, manifest.json's and package.json's versions, and
// versions.json must agree, and versions.json may list no version without a release. The text under
// CHANGELOG.md's `## <version>` heading, which may add a date or put the version in brackets, becomes
// the release notes, written to the file named second.
//
//   node scripts/release-check.mjs 1.0.0 [notes.md]

import { readFileSync, writeFileSync } from 'node:fs';

const [version = '', notesFile] = process.argv.slice(2);
const json = (file) => JSON.parse(readFileSync(file, 'utf8'));
const manifest = json('manifest.json');
const packageJson = json('package.json');
const versions = new Map(Object.entries(json('versions.json')));

const problems = [];
// Obsidian reads x.y.z only; without leading zeros, no two tags can name one version.
const X_Y_Z = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;
const parts = (text) => text.split('.').map(Number);
const isAfter = ([major, minor, patch], [thisMajor, thisMinor, thisPatch]) =>
  (major - thisMajor || minor - thisMinor || patch - thisPatch) > 0;
if (!X_Y_Z.test(version)) problems.push(`"${version}" is not x.y.z`);
if (manifest.version !== version) problems.push(`manifest.json gives version ${manifest.version}`);
if (packageJson.version !== version) problems.push(`package.json gives version ${packageJson.version}`);
if (versions.get(version) !== manifest.minAppVersion)
  problems.push(`versions.json does not map ${version} to manifest.json's minAppVersion, ${manifest.minAppVersion}`);
for (const listed of versions.keys()) {
  if (!X_Y_Z.test(listed)) problems.push(`versions.json lists "${listed}", which is not x.y.z`);
  else if (X_Y_Z.test(version) && isAfter(parts(listed), parts(version)))
    problems.push(`versions.json lists ${listed}, a version after ${version} that has no release`);
}

const lines = readFileSync('CHANGELOG.md', 'utf8').split('\n');
const heading = /^## \[?(\d+\.\d+\.\d+)\]?(?:\s|$)/;
const starts = lines.flatMap((line, index) => (heading.exec(line)?.[1] === version ? [index] : []));
const body = starts.length === 1 ? lines.slice(starts[0] + 1) : [];
// The link definitions that close the file belong to no section: the oldest one would otherwise carry them.
const end = body.findIndex((line) => /^#{1,2} /.test(line) || /^\[[^\]]+\]: /.test(line));
const section = end === -1 ? body : body.slice(0, end);
const notes = section.join('\n').trim();
if (starts.length !== 1) problems.push(`CHANGELOG.md has ${starts.length} sections for ${version}, not one`);
else if (notes === '') problems.push(`CHANGELOG.md's section for ${version} is empty`);
// A placeholder left in a public file would ship in the release and on the plugin's listing.
for (const file of ['README.md', 'CHANGELOG.md', 'DECISIONS.md']) {
  if (readFileSync(file, 'utf8').includes('{{')) problems.push(`${file} still holds a {{placeholder}}`);
}

if (problems.length > 0) {
  process.stderr.write(`Release ${version}:\n${problems.map((problem) => `  ${problem}\n`).join('')}`);
  process.exit(1);
}
if (notesFile !== undefined) writeFileSync(notesFile, `${notes}\n`);
process.stdout.write(`Release ${version}: tag, manifest.json, package.json, versions.json, and CHANGELOG.md agree.\n`);
