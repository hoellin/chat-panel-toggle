// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Tristan Hoellinger

// Downloads what the end-to-end tests run, checks each file against e2e/pins.json before use, bar the
// canary's (below), and unpacks it where wdio.conf.mts finds it, so that the test run itself downloads nothing.
//
//   node fetch.mjs --app 1.15.1 --installer 1.15.1 --claudian 2.3.44[,2.3.43...]
//   node fetch.mjs --canary [--claudian 2.3.44]   (newest Claudian release and newest public Obsidian, each
//                                                  unpinned until pins.json holds it, beside any pinned Claudian named)

import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  createWriteStream,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { get } from 'node:https';
import { dirname, join } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { gunzipSync } from 'node:zlib';

const HERE = dirname(fileURLToPath(import.meta.url));
const OUT = join(HERE, '.cache', 'pinned');
const PLATFORM = `${process.platform}-${process.arch}`;
/**
 * GitHub's release downloads redirect once, or twice for a renamed repository; five stops a loop with room to
 * spare.
 */
const MAX_REDIRECTS = 5;
/** A transfer that stalls ends after a minute without data, rather than at the job's timeout. */
const SOCKET_TIMEOUT_MS = 60_000;
const OPTIONS = { headers: { 'user-agent': 'chat-panel-toggle-e2e' }, timeout: SOCKET_TIMEOUT_MS };
const OBSIDIAN_RELEASES = 'https://github.com/obsidianmd/obsidian-releases/releases/download/';
const CLAUDIAN_RELEASES = 'https://github.com/YishenTu/claudian/releases/';
/** wdio-obsidian-service's list of Obsidian releases as its project publishes it now, ahead of the pinned copy. */
const VERSION_LIST_HEAD =
  'https://raw.githubusercontent.com/jesse-r-s-hines/wdio-obsidian-service/HEAD/obsidian-versions.json';

const { values } = parseArgs({
  options: {
    app: { type: 'string' },
    installer: { type: 'string' },
    claudian: { type: 'string' },
    canary: { type: 'boolean', default: false },
  },
});
const pins = JSON.parse(readFileSync(join(HERE, 'pins.json'), 'utf8'));

/** Opens `url` and hands its response to `respond`. A stall ends the response or the request before it has one. */
function open(url, respond) {
  return new Promise((resolve, reject) => {
    let body = null;
    const pending = get(url, OPTIONS, (response) => {
      body = response;
      respond(response, resolve, reject);
    });
    pending.on('timeout', () => {
      (body ?? pending).destroy(new Error(`${url}: no data for ${SOCKET_TIMEOUT_MS / 1000} s`));
    });
    pending.on('error', reject);
  });
}

function request(url, redirects = 0) {
  return open(url, (response, resolve, reject) => {
    const { statusCode = 0, headers } = response;
    if (statusCode >= 300 && statusCode < 400 && headers.location) {
      response.resume();
      if (redirects >= MAX_REDIRECTS) reject(new Error(`${url}: more than ${MAX_REDIRECTS} redirects`));
      else resolve(request(new URL(headers.location, url).href, redirects + 1));
    } else if (statusCode !== 200) {
      response.resume();
      reject(new Error(`${url}: HTTP ${statusCode}`));
    } else {
      resolve(response);
    }
  });
}

/** Where `url` redirects to, without going there. */
function redirectOf(url) {
  return open(url, (response, resolve, reject) => {
    const { statusCode = 0, headers } = response;
    response.resume();
    if (statusCode >= 300 && statusCode < 400 && headers.location) resolve(new URL(headers.location, url).href);
    else reject(new Error(`${url}: HTTP ${statusCode} where a redirect was expected`));
  });
}

function sha256(path) {
  return createHash('sha256').update(readFileSync(path)).digest('hex');
}

/**
 * Downloads `pin.url` to `path` unless a file with the pinned digest is already there, and returns the file's digest.
 * A null sha256 skips the check; a pinned size fails a transfer of any other length before its digest is compared.
 */
async function download(pin, path) {
  const { url, sha256: expected, size } = pin;
  if (existsSync(path)) {
    if (expected === null) return sha256(path);
    // A file of another size cannot have the pinned digest, and need not be read to show it.
    if ((size === undefined || statSync(path).size === size) && sha256(path) === expected) return expected;
  }
  mkdirSync(dirname(path), { recursive: true });
  const response = await request(url);
  const announced = response.headers['content-length'];
  if (size !== undefined && announced !== undefined && Number(announced) !== size) {
    response.destroy();
    throw new Error(`${url}: ${announced} bytes announced, where pins.json gives ${size}`);
  }
  const partial = `${path}.partial`;
  const hash = createHash('sha256');
  let received = 0;
  response.on('data', (chunk) => {
    hash.update(chunk);
    received += chunk.length;
  });
  await pipeline(response, createWriteStream(partial));
  const actual = hash.digest('hex');
  const mismatch =
    size !== undefined && received !== size
      ? `${received} bytes, where pins.json gives ${size}`
      : expected !== null && actual !== expected
        ? `sha256 ${actual} does not match the pinned ${expected}`
        : null;
  if (mismatch !== null) {
    rmSync(partial, { force: true });
    throw new Error(`${url}: ${mismatch}`);
  }
  renameSync(partial, path);
  console.log(`${expected === null ? 'unpinned' : 'verified'} ${actual} ${url}`);
  return actual;
}

/**
 * Unpacks into a folder named after the archive's digest, so that no other pin's build is reused. A marker
 * written last keeps an interrupted unpacking from passing for a finished one, without renaming a folder, which
 * Windows refuses while it still scans the files.
 */
function unpacked(kind, digest, unpack) {
  const dir = join(OUT, kind, digest);
  const done = `${dir}.done`;
  if (existsSync(done)) return dir;
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  unpack(dir);
  writeFileSync(done, '');
  return dir;
}

function run(command, args) {
  execFileSync(command, args, { stdio: 'inherit' });
}

function findFile(dir, name, depth = 3) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isFile() && entry.name === name) return path;
    if (entry.isDirectory() && depth > 0) {
      const found = findFile(path, name, depth - 1);
      if (found) return found;
    }
  }
  return null;
}

async function fetchApp(version, pin) {
  // The launcher recognises the app by this file name, so it is kept.
  const name = `obsidian-${version}.asar`;
  const gz = join(OUT, 'downloads', `${name}.gz`);
  const dir = unpacked('app', await download(pin, gz), (into) => {
    writeFileSync(join(into, name), gunzipSync(readFileSync(gz)));
  });
  return join(dir, name);
}

/** Unpacks an installer the way obsidian-launcher would, and returns the Obsidian executable. */
async function fetchInstaller(version, pin) {
  const archive = join(OUT, 'downloads', `installer-${version}-${PLATFORM}${pin.url.slice(pin.url.lastIndexOf('.'))}`);
  const executable = { 'linux-x64': 'obsidian', 'darwin-arm64': 'Obsidian', 'win32-x64': 'Obsidian.exe' }[PLATFORM];
  const dir = unpacked('installer', await download(pin, archive), (into) => {
    if (PLATFORM === 'linux-x64') {
      run('tar', ['-xzf', archive, '-C', into]);
    } else if (PLATFORM === 'darwin-arm64') {
      const mount = join(OUT, 'mount');
      mkdirSync(mount, { recursive: true });
      run('hdiutil', ['attach', '-nobrowse', '-readonly', '-noautoopen', '-mountpoint', mount, archive]);
      try {
        run('cp', ['-R', join(mount, 'Obsidian.app'), into]);
      } finally {
        // A read-only image has nothing to lose, and a plain detach fails while the system still reads the volume.
        run('hdiutil', ['detach', '-force', mount]);
      }
      // A downloaded app carries the quarantine attribute, which would stop it from launching.
      run('xattr', ['-cr', join(into, 'Obsidian.app')]);
    } else if (PLATFORM === 'win32-x64') {
      const nsis = `${into}-nsis`;
      run('7z', ['x', '-y', `-o${nsis}`, archive, '$PLUGINSDIR/app-64.7z']);
      run('7z', ['x', '-y', `-o${into}`, join(nsis, '$PLUGINSDIR', 'app-64.7z')]);
      rmSync(nsis, { recursive: true, force: true });
    } else {
      throw new Error(`no installer is pinned for ${PLATFORM}`);
    }
  });
  const found = findFile(dir, executable, 4);
  if (!found) throw new Error(`${executable} not found after unpacking ${archive}`);
  return found;
}

async function fetchChromedriver(electron, pin) {
  const archive = join(OUT, 'downloads', `chromedriver-${electron}-${PLATFORM}.zip`);
  const dir = unpacked('chromedriver', await download(pin, archive), (into) => {
    if (process.platform === 'linux') run('unzip', ['-o', '-q', archive, '-d', into]);
    // Under the runner's Git Bash, tar is GNU tar, which reads no zip archive; 7-Zip ships with the image.
    else if (process.platform === 'win32') run('7z', ['x', '-y', `-o${into}`, archive]);
    // macOS's tar is bsdtar, which reads zip archives.
    else run('tar', ['-xf', archive, '-C', into]);
  });
  return join(dir, process.platform === 'win32' ? 'chromedriver.exe' : 'chromedriver');
}

async function fetchClaudian(version, pin) {
  const dir = join(OUT, 'claudian', version);
  for (const [name, file] of Object.entries(pin.files)) await download(file, join(dir, name));
  return dir;
}

async function json(url) {
  const response = await request(url);
  const chunks = [];
  for await (const chunk of response) chunks.push(chunk);
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

/** An unpinned source names releases by version, and at most a file in the chosen release's folder. */
function version(named, what) {
  if (typeof named !== 'string' || !/^\d+\.\d+\.\d+$/.test(named))
    throw new Error(`${what} is named ${JSON.stringify(named)}, not x.y.z`);
  return named;
}

/** The canary's choice: Claudian's newest release (not its HEAD manifest) and Obsidian's newest public release. */
async function canarySelection() {
  // The page of the newest release redirects to its tag, with no API to be rate-limited by.
  const latest = await redirectOf(`${CLAUDIAN_RELEASES}latest`);
  const tag = `${CLAUDIAN_RELEASES}tag/`;
  const claudian = version(latest.startsWith(tag) ? latest.slice(tag.length) : latest, "Claudian's newest release");
  const desktop = await json(
    'https://raw.githubusercontent.com/obsidianmd/obsidian-releases/HEAD/desktop-releases.json',
  );
  const app = version(desktop.latestVersion, "Obsidian's newest public release");
  // A release pins.json holds is checked like any other; a newer one is trusted on first use.
  const file = (name) => ({ url: `${CLAUDIAN_RELEASES}download/${claudian}/${name}`, sha256: null });
  const unpinned = {
    files: { 'main.js': file('main.js'), 'manifest.json': file('manifest.json'), 'styles.css': file('styles.css') },
  };
  return { app, installer: app, claudianPins: { [claudian]: pins.claudian[claudian] ?? unpinned } };
}

/**
 * A build the unpinned version list names, accepted only as a file of that release among Obsidian's own. The address
 * is compared, and requested, as parsed: a request resolves `..`, `%2e%2e`, and backslashes before it is sent.
 */
function fromObsidian(url, release, what) {
  const folder = `${OBSIDIAN_RELEASES}v${release}/`;
  const href = typeof url === 'string' && URL.canParse(url) ? new URL(url).href : null;
  if (href === null || !href.startsWith(folder) || !/^\w[\w.-]*$/.test(href.slice(folder.length)))
    throw new Error(`${what} would come from ${JSON.stringify(url)}, not from Obsidian's release ${release}`);
  return { url: href, sha256: null };
}

const INSTALLER_KIND = { 'linux-x64': 'tar', 'darwin-arm64': 'dmg', 'win32-x64': 'exe' }[PLATFORM];

/** Electron publishes SHASUMS256.txt with each release; the canary checks an unpinned chromedriver against it. */
async function electronChromedriver(named) {
  const electron = version(named, "The installer's Electron");
  const base = `https://github.com/electron/electron/releases/download/v${electron}`;
  const name = `chromedriver-v${electron}-${PLATFORM}.zip`;
  const sums = await request(`${base}/SHASUMS256.txt`);
  const chunks = [];
  for await (const chunk of sums) chunks.push(chunk);
  const line = Buffer.concat(chunks)
    .toString('utf8')
    .split('\n')
    .find((entry) => entry.trim().endsWith(name));
  if (!line) throw new Error(`Electron ${electron} lists no ${name}`);
  return { url: `${base}/${name}`, sha256: line.trim().split(/\s+/)[0] };
}

/** The pins of the Claudian releases listed, each checked against pins.json. */
function pinnedClaudians(list) {
  return Object.fromEntries(
    list.split(',').map((version) => {
      const pin = pins.claudian[version];
      if (!pin) throw new Error(`Claudian ${version} is not pinned in pins.json`);
      return [version, pin];
    }),
  );
}

let app, installer, claudianPins;
if (values.canary) {
  ({ app, installer, claudianPins } = await canarySelection());
  // A pinned release named beside the newest, which comes first, as the release the suite runs.
  if (values.claudian) Object.assign(claudianPins, pinnedClaudians(values.claudian));
} else {
  app = values.app;
  installer = values.installer;
  if (!app || !installer || !values.claudian) throw new Error('--app, --installer, and --claudian are required');
  claudianPins = pinnedClaudians(values.claudian);
}

// The pinned list serves every pinned release. Only an Obsidian release pins.json does not hold yet, which the canary
// alone runs, needs the list as published now: read unchecked and kept apart from the pinned copy.
const listUnpinned = values.canary && !(pins.apps[app] && pins.installers[installer]?.[PLATFORM]);
const versionsFile = join(OUT, listUnpinned ? 'obsidian-versions-head.json' : 'obsidian-versions.json');
await download(listUnpinned ? { url: VERSION_LIST_HEAD, sha256: null } : pins.versions, versionsFile);
const versionList = JSON.parse(readFileSync(versionsFile, 'utf8')).versions;
const appEntry = versionList.find((entry) => entry.version === app);
const installerEntry = versionList.find((entry) => entry.version === installer);
if (!appEntry || !installerEntry)
  throw new Error(`Obsidian ${app} or installer ${installer} is not in the version list`);

function pinOrCanary(pinned, unpinned, what) {
  if (pinned) return pinned;
  if (values.canary) return unpinned();
  throw new Error(`${what} is not pinned in pins.json`);
}
const appPin = pinOrCanary(
  pins.apps[app],
  () => fromObsidian(appEntry.downloads.asar, app, `Obsidian ${app}`),
  `Obsidian ${app}`,
);
const installerPin = pinOrCanary(
  pins.installers[installer]?.[PLATFORM],
  () => fromObsidian(installerEntry.downloads[INSTALLER_KIND], installer, `installer ${installer}`),
  `installer ${installer} for ${PLATFORM}`,
);
const electron = pins.installers[installer]?.electron ?? installerEntry.installers[INSTALLER_KIND].electron;
const chromedriverPin =
  pins.chromedrivers[electron]?.[PLATFORM] ?? (values.canary ? await electronChromedriver(electron) : null);
if (!chromedriverPin) throw new Error(`chromedriver for Electron ${electron} is not pinned for ${PLATFORM}`);

const selection = {
  app,
  installer,
  versionsFile,
  appPath: await fetchApp(app, appPin),
  binaryPath: await fetchInstaller(installer, installerPin),
  chromedriver: await fetchChromedriver(electron, chromedriverPin),
  claudian: Object.fromEntries(
    await Promise.all(
      Object.entries(claudianPins).map(async ([version, pin]) => [version, await fetchClaudian(version, pin)]),
    ),
  ),
};
writeFileSync(join(OUT, 'selection.json'), `${JSON.stringify(selection, null, 2)}\n`);
console.log(
  `Obsidian ${app} on installer ${installer} (Electron ${electron}); Claudian ${Object.keys(selection.claudian).join(', ')}`,
);
