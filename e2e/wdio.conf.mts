// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Tristan Hoellinger

// One end-to-end cell: the Obsidian, installer, chromedriver, and Claudian builds that fetch.mjs
// unpacked, with the plugin under test before or after Claudian. Nothing here downloads anything.
//
//   CLAUDIAN    Claudian version, among those fetched (default: the first fetch.mjs lists)
//   ORDER       claudian-first (default) or plugin-first: the order in community-plugins.json
//   SUBJECT_DIR folder holding the plugin's manifest.json and main.js (default: the repository root)

import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { env } from 'node:process';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { browser } from '@wdio/globals';

const here = dirname(fileURLToPath(import.meta.url));

interface Selection {
  readonly app: string;
  readonly installer: string;
  readonly versionsFile: string;
  readonly appPath: string;
  readonly binaryPath: string;
  readonly chromedriver: string;
  readonly claudian: Readonly<Record<string, string>>;
}

function isSelection(value: unknown): value is Selection {
  if (typeof value !== 'object' || value === null) return false;
  const fields = ['app', 'installer', 'versionsFile', 'appPath', 'binaryPath', 'chromedriver'];
  const claudianDirs: unknown = Reflect.get(value, 'claudian');
  return (
    fields.every((field) => typeof Reflect.get(value, field) === 'string') &&
    typeof claudianDirs === 'object' &&
    claudianDirs !== null
  );
}

const parsed: unknown = JSON.parse(readFileSync(join(here, '.cache', 'pinned', 'selection.json'), 'utf8'));
if (!isSelection(parsed)) throw new Error('.cache/pinned/selection.json is not what fetch.mjs writes');
const selection = parsed;

const claudianVersion = env.CLAUDIAN ?? Object.keys(selection.claudian)[0];
const claudianDir = claudianVersion === undefined ? undefined : selection.claudian[claudianVersion];
if (claudianDir === undefined) throw new Error(`Claudian ${String(claudianVersion)} was not fetched`);
const subject = { path: resolve(here, env.SUBJECT_DIR ?? '..') };
const claudian = { path: claudianDir };
// Loaded first, so that it sees every floating box from startup on.
const probe = { path: join(here, 'test', 'fixtures', 'probe') };
/**
 * How much of a failed test's name its screenshot's file name keeps: with the logs folder before it, the path stays
 * under the 260 characters Windows allows one by default.
 */
const SCREENSHOT_NAME_LENGTH = 150;

export const config: WebdriverIO.Config = {
  runner: 'local',
  framework: 'mocha',
  // The contract spec sorts first, so that a changed Claudian surface is named before anything else fails.
  specs: ['./test/specs/**/*.spec.ts'],
  // Focus belongs to one window at a time: every spec runs alone.
  maxInstances: 1,
  capabilities: [
    {
      browserName: 'obsidian',
      browserVersion: selection.app,
      'wdio:chromedriverOptions': { binary: selection.chromedriver },
      'wdio:obsidianOptions': {
        installerVersion: selection.installer,
        binaryPath: selection.binaryPath,
        appPath: selection.appPath,
        vault: 'test/vaults/zen-off',
        plugins: env.ORDER === 'plugin-first' ? [probe, subject, claudian] : [probe, claudian, subject],
      },
    },
  ],
  services: [['obsidian', { versionsUrl: pathToFileURL(selection.versionsFile).href }]],
  reporters: ['spec'],
  // A test may restart Obsidian and outlast two of the plugin's 10 s waits.
  mochaOpts: { ui: 'bdd', timeout: 120_000 },
  // As long as the plugin's longest single wait. A poll of a command's end follows a wait for the plugin's queue,
  // which this limit does not bound, so it never has to outlast a whole command.
  waitforTimeout: 10_000,
  // A few frames: often enough that a wait adds no delay worth the name.
  waitforInterval: 50,
  logLevel: 'warn',
  cacheDir: join(here, '.cache', 'wdio'),
  outputDir: join(here, 'logs'),
  injectGlobals: false,
  // What the window showed when a test failed, kept with the logs.
  afterTest: async (test, _context, { passed }) => {
    if (passed) return;
    const name = `${test.parent} ${test.title}`.replace(/[^\w.-]+/g, '_').slice(0, SCREENSHOT_NAME_LENGTH);
    await browser.saveScreenshot(join(here, 'logs', `${name}.png`));
  },
};
