// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Tristan Hoellinger

import { describe, expect, it } from 'vitest';

import changelog from '../../CHANGELOG.md?raw';
import e2eLock from '../../e2e/package-lock.json' with { type: 'json' };
import e2ePackage from '../../e2e/package.json' with { type: 'json' };
import pins from '../../e2e/pins.json' with { type: 'json' };
import manifest from '../../manifest.json' with { type: 'json' };
import rootLock from '../../package-lock.json' with { type: 'json' };
import packageJson from '../../package.json' with { type: 'json' };
import readme from '../../README.md?raw';
import { CLAUDIAN_FLOOR } from '../../src/core';
import versions from '../../versions.json' with { type: 'json' };
import toolsLock from '../package-lock.json' with { type: 'json' };
import toolsPackage from '../package.json' with { type: 'json' };

describe('the end-to-end pins', () => {
  it('start from the Claudian release the plugin requires', () => {
    expect(pins.floor.claudian).toBe(CLAUDIAN_FLOOR);
    expect(Object.keys(pins.claudian)).toContain(CLAUDIAN_FLOOR);
  });
  it('start from the Obsidian release the manifest requires', () => {
    expect(pins.floor.obsidian).toBe(manifest.minAppVersion);
    expect(Object.keys(pins.apps)).toContain(manifest.minAppVersion);
  });
});

/** The newest of releases of the form x.y.z. */
function newest(releases: readonly string[]): string | undefined {
  return [...releases].sort((a, b) => a.localeCompare(b, 'en', { numeric: true })).at(-1);
}

/** A release's heading in the changelog, after its `## `, as scripts/release-check.mjs reads it. */
const HEADING = /^\[?(\d+\.\d+\.\d+)\]?(?:\s|$)/;

describe('the README', () => {
  const claudian = [CLAUDIAN_FLOOR, newest(Object.keys(pins.claudian))];
  const obsidian = [manifest.minAppVersion, newest(Object.keys(pins.apps))];
  it('claims, as the changelog does for this release, the releases from the floors to the newest the end-to-end tests pin', () => {
    // Each earlier section keeps the range its release claimed.
    const notes = changelog.split(/^## /m).find((section) => HEADING.exec(section)?.[1] === manifest.version);
    expect(notes).toBeDefined();
    const ranges = [...`${readme}\n${notes ?? ''}`.matchAll(/(?:Claudian|Obsidian) \d+\.\d+\.\d+ to \d+\.\d+\.\d+/g)];
    expect(new Set(ranges.map(([range]) => range))).toEqual(
      new Set([`Claudian ${claudian.join(' to ')}`, `Obsidian ${obsidian.join(' to ')}`]),
    );
  });
  it("names the floors and the newest pins as the releases CI's cells run", () => {
    const pairs = [...readme.matchAll(/(?:Claudian|Obsidian) \d+\.\d+\.\d+ and \d+\.\d+\.\d+/g)];
    expect(new Set(pairs.map(([pair]) => pair))).toEqual(
      new Set([`Claudian ${claudian.join(' and ')}`, `Obsidian ${obsidian.join(' and ')}`]),
    );
  });
});

describe('the release files', () => {
  it("agree on the plugin's version and on the Obsidian release it needs", () => {
    expect(packageJson.version).toBe(manifest.version);
    expect(new Map(Object.entries(versions)).get(manifest.version)).toBe(manifest.minAppVersion);
  });
});

// npm before 11.9.0 ignores the allow-git setting, and before 11.0.0 also runs a git dependency's prepare script
// under ignore-scripts, so what the lockfiles hold is what keeps such a dependency out.
const LOCKFILES: Readonly<Record<string, { readonly packages: Readonly<Record<string, unknown>> }>> = {
  'package-lock.json': rootLock,
  'tools/package-lock.json': toolsLock,
  'e2e/package-lock.json': e2eLock,
};
const PACKAGES: Readonly<Record<string, { readonly devDependencies: Readonly<Record<string, string>> }>> = {
  'package.json': packageJson,
  'tools/package.json': toolsPackage,
  'e2e/package.json': e2ePackage,
};
const EXACT = /^\d+\.\d+\.\d+$/;
/** esbuild and its binary for each platform: all that the build runs. */
const ESBUILD = /^node_modules\/(?:esbuild|@esbuild\/[^/]+)$/;

function field(entry: unknown, name: string): unknown {
  return typeof entry === 'object' && entry !== null ? Reflect.get(entry, name) : undefined;
}

function startsWith(value: unknown, prefix: string): boolean {
  return typeof value === 'string' && value.startsWith(prefix);
}

/** A git, file, or linked dependency has no registry address, no digest, or a link. */
function isFromRegistry(entry: unknown): boolean {
  return (
    startsWith(field(entry, 'resolved'), 'https://registry.npmjs.org/') &&
    startsWith(field(entry, 'integrity'), 'sha512-') &&
    field(entry, 'link') === undefined
  );
}

describe('every lockfile', () => {
  it('takes each package from the npm registry, checked against a sha512 digest', () => {
    const others: string[] = [];
    for (const [file, lock] of Object.entries(LOCKFILES)) {
      for (const [path, entry] of Object.entries(lock.packages)) {
        // The entry without a path is the project itself.
        if (path !== '' && !isFromRegistry(entry)) others.push(`${file}: ${path}`);
      }
    }
    expect(others).toEqual([]);
  });
});

describe('every package.json', () => {
  it("has development dependencies only, bar the root's peer dependency, each pinned to one exact version", () => {
    for (const [file, contents] of Object.entries(PACKAGES)) {
      const kinds = Object.keys(contents).filter((key) => /dependencies$/i.test(key));
      const loose = Object.entries(contents.devDependencies).filter(([, range]) => !EXACT.test(range));
      const allowed = file === 'package.json' ? ['devDependencies', 'peerDependencies'] : ['devDependencies'];
      expect(kinds, file).toEqual(allowed);
      expect(loose, file).toEqual([]);
    }
  });
});

// The jobs that build a release install the root lockfile with --omit=peer, which leaves out the root's peer
// dependency and all that it alone brings in; npm 10 omits by the flags stored there.
describe('the root package', () => {
  it("names Obsidian's typings as its one peer dependency, at the version the end-to-end tests pin", () => {
    expect(packageJson.peerDependencies).toEqual({ obsidian: e2ePackage.devDependencies.obsidian });
  });
  it('locks every package but esbuild and its binaries as a peer', () => {
    const entries = Object.entries(rootLock.packages).filter(([path]) => path !== '');
    const misplaced = entries.filter(([path, entry]) => ESBUILD.test(path) === (field(entry, 'peer') === true));
    expect(misplaced.map(([path]) => path)).toEqual([]);
  });
});
