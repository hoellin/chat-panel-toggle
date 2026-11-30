// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Tristan Hoellinger

// Prints, for $GITHUB_OUTPUT, the end-to-end cells a CI matrix runs, all from releases pinned in
// pins.json bar the canary's:
//
//   node cells.mjs matrix            the release matrix
//   node cells.mjs one <cell>        one cell, written os,app,installer,claudian,order
//   node cells.mjs sweep-claudian    each pinned Claudian, newest first, on the current Obsidian
//   node cells.mjs sweep-obsidian    each pinned Obsidian from the floor, with the newest Claudian
//   node cells.mjs canary            Claudian's newest release on Obsidian's newest public release

import { readFileSync } from 'node:fs';
import { argv } from 'node:process';

const pins = JSON.parse(readFileSync(new URL('pins.json', import.meta.url), 'utf8'));
/** Pinned runner images: macos-26 runs on arm64, as the darwin-arm64 pins need. */
const RUNNERS = { linux: 'ubuntu-24.04', macos: 'macos-26', windows: 'windows-2025' };
const ORDERS = ['claudian-first', 'plugin-first'];

function parts(version) {
  if (typeof version !== 'string' || !/^\d+\.\d+\.\d+$/.test(version))
    throw new Error(`${JSON.stringify(version)} in pins.json is not a version x.y.z`);
  return version.split('.').map(Number);
}
const newestFirst = (a, b) => {
  const [x, y] = [parts(a), parts(b)];
  return y[0] - x[0] || y[1] - x[1] || y[2] - x[2];
};
const apps = Object.keys(pins.apps).sort(newestFirst);
const installers = Object.keys(pins.installers).sort(newestFirst);
const claudians = Object.keys(pins.claudian).sort(newestFirst);
const [current] = apps;
const oldInstaller = installers.at(-1);
const [newestClaudian] = claudians;
const floor = pins.floor;
if (!pins.installers[current])
  throw new Error(`the installer of Obsidian ${current}, the current release, is not pinned`);

/**
 * The supported Claudian release the update test moves to mid-session and back from: the other end of the supported
 * range, among the releases Obsidian `app` allows.
 */
function updateFor(app, claudian) {
  const usable = claudians.filter(
    (each) => newestFirst(each, floor.claudian) <= 0 && newestFirst(app, pins.claudian[each].minAppVersion) <= 0,
  );
  const [newest = claudian] = usable;
  return claudian === newest ? (usable.at(-1) ?? claudian) : newest;
}

function cell(os, app, installer, claudian, order = ORDERS[0]) {
  const where = installer === app ? `Obsidian ${app}` : `Obsidian ${app} on installer ${installer}`;
  return {
    runner: RUNNERS[os],
    name: `${os}, ${where}, Claudian ${claudian}, ${order}`,
    app,
    installer,
    claudian,
    update: updateFor(app, claudian),
    order,
  };
}

function matrix() {
  const cells = [];
  for (const [app, installer] of [
    [floor.obsidian, oldInstaller],
    [current, oldInstaller],
    [current, current],
  ])
    for (const claudian of [floor.claudian, newestClaudian])
      for (const order of ORDERS) cells.push(cell('linux', app, installer, claudian, order));
  cells.push(cell('macos', current, oldInstaller, newestClaudian));
  cells.push(cell('macos', current, current, newestClaudian));
  cells.push(cell('windows', current, current, newestClaudian));
  return cells;
}

function one(text) {
  const [os = '', app = '', installer = '', claudian = '', order = ''] = (text ?? '').split(',');
  // Own keys only: a name such as constructor is no system and no version.
  if (!Object.hasOwn(RUNNERS, os)) throw new Error(`unknown system "${os}"; one of ${Object.keys(RUNNERS).join(', ')}`);
  if (!Object.hasOwn(pins.apps, app)) throw new Error(`Obsidian ${app} is not pinned`);
  if (!Object.hasOwn(pins.installers, installer)) throw new Error(`installer ${installer} is not pinned`);
  if (!Object.hasOwn(pins.claudian, claudian)) throw new Error(`Claudian ${claudian} is not pinned`);
  if (!ORDERS.includes(order)) throw new Error(`unknown order "${order}"; one of ${ORDERS.join(', ')}`);
  return [cell(os, app, installer, claudian, order)];
}

const CELLS = {
  matrix,
  one: () => one(argv[3]),
  'sweep-claudian': () => claudians.map((claudian) => cell('linux', current, current, claudian)),
  'sweep-obsidian': () =>
    apps
      .filter((app) => newestFirst(app, floor.obsidian) <= 0)
      .reverse()
      .map((app) => cell('linux', app, oldInstaller, newestClaudian)),
  canary: () => [
    {
      runner: RUNNERS.linux,
      name: "linux, Obsidian's newest public release, Claudian's newest release, claudian-first",
      app: '',
      installer: '',
      claudian: '',
      // The other end of the range from the newest release, which the canary runs; the floor allows every Obsidian
      // the canary can fetch.
      update: floor.claudian,
      order: ORDERS[0],
      canary: 'true',
    },
  ],
};

/** Each Claudian release runs only on Obsidian releases its manifest allows; the canary's is unknown until fetched. */
function allowed(cells) {
  const kept = cells.filter((each) => {
    if (each.canary) return true;
    const needs = pins.claudian[each.claudian].minAppVersion;
    if (newestFirst(each.app, needs) <= 0) return true;
    // Standard error, so that $GITHUB_OUTPUT receives the cells alone.
    console.error(`Left out: ${each.name}, since Claudian ${each.claudian} needs Obsidian ${needs} or later`);
    return false;
  });
  if (kept.length === 0) throw new Error('no cell is left to run');
  return kept;
}

const mode = argv[2] ?? '';
if (!Object.hasOwn(CELLS, mode)) throw new Error(`unknown mode "${mode}"; one of ${Object.keys(CELLS).join(', ')}`);
console.log(`cells=${JSON.stringify(allowed(CELLS[mode]()))}`);
