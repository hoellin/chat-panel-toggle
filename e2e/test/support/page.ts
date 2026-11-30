// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Tristan Hoellinger

// Observations and actions shared by the specs. A function passed to executeObsidian runs inside
// Obsidian and travels as source text, so each one is self-contained. Observations reach every
// window through Obsidian's workspace, whatever window WebDriver addresses.

import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { env, platform, stdout } from 'node:process';
import { fileURLToPath } from 'node:url';

import { browser, expect } from '@wdio/globals';
import type { WorkspaceItem, WorkspaceLeaf } from 'obsidian';
import { obsidianPage } from 'wdio-obsidian-service';

const e2eDir = resolve(fileURLToPath(new URL('.', import.meta.url)), '..', '..');
const manifest: unknown = JSON.parse(
  readFileSync(join(resolve(e2eDir, env.SUBJECT_DIR ?? '..'), 'manifest.json'), 'utf8'),
);
const subjectId: unknown = typeof manifest === 'object' && manifest !== null ? Reflect.get(manifest, 'id') : undefined;
if (typeof subjectId !== 'string') throw new Error('the plugin under test has no manifest id');

/** The plugin under test, named by the manifest beside the main.js the specs load. */
export const SUBJECT = {
  id: subjectId,
  panel: `${subjectId}:toggle-panel`,
  box: `${subjectId}:toggle-floating-box`,
} as const;

/** A field of the selection.json fetch.mjs wrote: what this cell runs, and where it was unpacked. */
export function selected(field: 'installer' | 'claudian'): unknown {
  const selection: unknown = JSON.parse(readFileSync(join(e2eDir, '.cache', 'pinned', 'selection.json'), 'utf8'));
  return typeof selection === 'object' && selection !== null ? Reflect.get(selection, field) : undefined;
}

export const CLAUDIAN = 'realclaudian';
/** Claudian's "Toggle chat view". */
export const TOGGLE_CHAT_VIEW = 'realclaudian:open-view';
/** Claudian's "Toggle chat input focus", which the plugin's commands leave a way back to the note. */
export const TOGGLE_INPUT_FOCUS = 'realclaudian:focus-zen-mode-input';
/** The test-only plugin in e2e/test/fixtures/probe, which loads first. */
export const PROBE = 'e2e-probe';
/** The helper plugin wdio-obsidian-service installs and turns on in every session. */
const SERVICE_PLUGIN = 'wdio-obsidian-service-plugin';
export const SETTINGS_FILE = '.claudian/claudian-settings.json';

/** How long an absence is watched for, once the plugin has finished: longer than any change it causes takes. */
const ABSENCE_WINDOW_MS = 3000;
/** How often a watch for an absence looks; the probe counts any box shown and gone between two looks. */
const POLL_MS = 100;

export type Focus = 'chat-input' | 'box-input' | 'note' | 'elsewhere';
export type Place = 'none' | 'left' | 'right' | 'main' | 'window';

export interface Observed {
  readonly claudianReady: boolean;
  readonly zenSetting: boolean | null;
  /** A floating box is in the main area's element, where a person would see it. */
  readonly boxShown: boolean;
  readonly chatPlace: Place;
  readonly chatCount: number;
  /** The chat takes room on screen: its sidebar, if any, is expanded and its tab is in front. */
  readonly chatVisible: boolean;
  readonly chatActive: boolean;
  readonly chatDeferred: boolean;
  readonly leftCollapsed: boolean;
  readonly rightCollapsed: boolean;
  /** Where the cursor is: an element focused in a window that has the keyboard. */
  readonly focus: Focus;
  /** The window of the note that has the cursor, if any. */
  readonly noteWindow: 'main' | 'popout' | null;
  /** The file shown by the note that has the cursor, if any. */
  readonly noteFile: string | null;
  readonly mainWindowFocused: boolean;
  readonly chatWindowFocused: boolean;
  /** Obsidian windows the system reports as focused: at most one. */
  readonly focusedWindows: number;
}

export async function observe(): Promise<Observed> {
  return browser.executeObsidian(({ app, obsidian }) => {
    const ws = app.workspace;
    const claudian = app.plugins.getPlugin('realclaudian');
    const ready = claudian?.settings !== undefined;
    const placeOf = (leaf: WorkspaceLeaf): 'left' | 'right' | 'main' | 'window' => {
      const root = leaf.getRoot();
      if (root === ws.leftSplit) return 'left';
      if (root === ws.rightSplit) return 'right';
      return root === ws.rootSplit ? 'main' : 'window';
    };
    const leaves = ws.getLeavesOfType('claudian-view');
    const chat = leaves.find((leaf) => ['left', 'right'].includes(placeOf(leaf))) ?? leaves[0] ?? null;
    const place = chat ? placeOf(chat) : 'none';
    const collapsed = place === 'left' ? ws.leftSplit.collapsed : place === 'right' ? ws.rightSplit.collapsed : false;
    const host = ws.containerEl.querySelector(':scope > .workspace-split.mod-root');
    const boxLeaf = ready ? claudian.zenMode.getActiveLeaf() : null;
    const main = ws.containerEl;
    const windows = new Set<Window>([main.win]);
    ws.iterateAllLeaves((leaf) => windows.add(leaf.view.containerEl.win));
    // As the plugin judges it: the system gives the window the keyboard, and the page has focus.
    const focused = new Set([...windows].filter((win) => win.electronWindow?.isFocused() === true));
    const keyboardIn = (el: HTMLElement): boolean => focused.has(el.win) && el.doc.hasFocus();
    const composerFocused = (leaf: WorkspaceLeaf | null): boolean =>
      leaf !== null && keyboardIn(leaf.view.containerEl) && leaf.view.getActiveTab?.()?.composer?.isFocused() === true;
    const notes: WorkspaceLeaf[] = [];
    ws.iterateAllLeaves((leaf) => {
      const root = leaf.getRoot();
      const { containerEl } = leaf.view;
      const inSidebar = root === ws.leftSplit || root === ws.rightSplit;
      if (inSidebar || leaf.view.getViewType() === 'claudian-view') return;
      if (keyboardIn(containerEl) && containerEl.contains(containerEl.doc.activeElement)) notes.push(leaf);
    });
    const note = notes[0] ?? null;
    let focus: 'chat-input' | 'box-input' | 'note' | 'elsewhere' = 'elsewhere';
    if (boxLeaf && composerFocused(boxLeaf)) focus = 'box-input';
    else if (composerFocused(chat)) focus = 'chat-input';
    else if (note) focus = 'note';
    const width = chat?.view.containerEl.getBoundingClientRect().width ?? 0;
    return {
      claudianReady: ready,
      zenSetting: ready ? (claudian.settings?.enableZenMode ?? null) : null,
      boxShown: host !== null && host.querySelector(':scope > .claudian-zen') !== null,
      chatPlace: place,
      chatCount: leaves.length,
      chatVisible: chat !== null && !collapsed && chat.view.containerEl.isShown() && width > 0,
      chatActive: chat !== null && ws.getActiveViewOfType(obsidian.View)?.leaf === chat,
      chatDeferred: chat?.isDeferred ?? false,
      leftCollapsed: ws.leftSplit.collapsed,
      rightCollapsed: ws.rightSplit.collapsed,
      focus,
      noteWindow: note === null ? null : note.view.containerEl.win === main.win ? 'main' : 'popout',
      noteFile: note?.view instanceof obsidian.FileView ? (note.view.file?.path ?? null) : null,
      mainWindowFocused: keyboardIn(main),
      chatWindowFocused: chat !== null && keyboardIn(chat.view.containerEl),
      focusedWindows: focused.size,
    };
  });
}

/** Polls the observation until `check` holds, and reports the last one if it never does; tests may poll. */
export async function until(
  check: (observed: Observed) => boolean,
  description: string,
  milliseconds?: number,
): Promise<Observed> {
  let last: Observed | undefined;
  try {
    await browser.waitUntil(
      async () => {
        last = await observe();
        return check(last);
      },
      { ...(milliseconds === undefined ? {} : { timeout: milliseconds }), timeoutMsg: description },
    );
  } catch (error) {
    throw new Error(`${description}; last observed ${JSON.stringify(last)}`, { cause: error });
  }
  if (!last) throw new Error(description);
  return last;
}

/** Fails if `check` becomes true within the window: an absence can only be watched for. Errors fail too. */
async function never(check: () => Promise<boolean>, description: string, milliseconds: number): Promise<void> {
  const end = Date.now() + milliseconds;
  while (Date.now() < end) {
    if (await check()) throw new Error(`unexpected: ${description}`);
    await browser.pause(POLL_MS);
  }
}

/** Waits for the plugin under test to finish what it queued, then watches for `check` to stay false. */
export async function expectNever(
  check: (observed: Observed) => boolean,
  description: string,
  milliseconds = ABSENCE_WINDOW_MS,
): Promise<void> {
  await settled();
  await never(async () => check(await observe()), description, milliseconds);
}

/** How many of a spec file's slowest commands its log shows: enough to tell one outlier from several near a limit. */
const SLOWEST_SHOWN = 5;
/** When the first command or key press since the last wait for the plugin's queue was dispatched. */
let dispatchedAt: number | undefined;
let currentTest = '';
/**
 * The time from each such dispatch to the queue's end, the plugin's waits included: what its time limits are set
 * against, printed for each spec file.
 */
const commandTimes: { readonly test: string; readonly ms: number }[] = [];

/**
 * Waits until the plugin under test has run every command and check it queued, so that the state it
 * leaves can be asserted at once.
 */
export async function settled(): Promise<void> {
  await browser.executeObsidian(async ({ app }, id) => {
    const plugin = app.plugins.getPlugin(id);
    // A plugin turned off has nothing queued.
    if (!plugin) return;
    for (;;) {
      const queue: unknown = Reflect.get(plugin, 'queue');
      // Told by its tag: in a pop-out window, the page's Promise is not the one the plugin's queue comes from.
      if (Object.prototype.toString.call(queue) !== '[object Promise]') {
        throw new Error('the plugin under test keeps no queue to wait on');
      }
      await Promise.resolve(queue);
      // Work queued meanwhile, such as a check a command set off, extends the queue.
      if (Reflect.get(plugin, 'queue') === queue) return;
    }
  }, SUBJECT.id);
  if (dispatchedAt !== undefined) commandTimes.push({ test: currentTest, ms: Date.now() - dispatchedAt });
  dispatchedAt = undefined;
}

/**
 * Brings Obsidian's main window to the front. Showing it also makes Obsidian the application in use, which
 * on macOS focusing a window does not.
 */
export async function bringToFront(): Promise<void> {
  mark('bringToFront');
  const shown = await browser.executeObsidian(({ app }) => {
    const { electronWindow } = app.workspace.containerEl.win;
    if (electronWindow?.isFocused() === false) {
      electronWindow.show();
      return true;
    }
    return false;
  });
  mark(shown ? 'show() returned' : 'the window had the keyboard');
  if (shown) stdout.write(`Main window lacked the keyboard and was shown, in "${currentTest}"\n`);
}

/** Which native key codes a chord carries: Windows's as on main, macOS's own, or none. */
let nativeCodes: 'windows' | 'mac' | 'none' = 'windows';

export function useNativeCodes(kind: 'windows' | 'mac' | 'none'): void {
  nativeCodes = kind;
}

/** The macOS virtual key codes of the keys the probes press. */
const MAC_KEY_CODES: Readonly<Record<string, number>> = {
  ControlLeft: 59,
  ShiftLeft: 56,
  AltLeft: 58,
  MetaLeft: 55,
  KeyJ: 38,
};

function nativeCode(vector: KeyVector): { nativeVirtualKeyCode?: number } {
  if (nativeCodes === 'none') return {};
  return { nativeVirtualKeyCode: nativeCodes === 'mac' ? (MAC_KEY_CODES[vector.code] ?? 0) : vector.keyCode };
}

/** Tells the main window's web contents whether the app menu may answer the key events its page leaves unhandled. */
export async function ignoreMenuShortcuts(ignore: boolean): Promise<void> {
  await browser.executeObsidian(({ app }, flag) => {
    app.workspace.containerEl.win.electronWindow?.webContents.setIgnoreMenuShortcuts(flag);
  }, ignore);
}

/** How long a probe waits for the window to finish changing size: longer than the system's animation. */
const PROBE_MS = 1500;

/** Prints the main window's size once a probe's chord has had its effect, and gives the window its size back. */
export async function probeWindow(label: string): Promise<void> {
  await browser.pause(PROBE_MS);
  const inside = await mainWindowInside();
  stdout.write(`Probe, ${label}: inside ${inside}\n`);
  if (inside === sizedInside) return;
  await browser.executeObsidian(({ app }, width) => {
    const { win } = app.workspace.containerEl;
    win.electronWindow?.setSize(width, win.screen.availHeight);
  }, MAIN_WINDOW.width);
  await browser.pause(PROBE_MS);
  stdout.write(`Probe, size asked for again: inside ${await mainWindowInside()}\n`);
}

/** The harness's latest actions on the window, each with its time, for a run in which the window changes size. */
const timeline: string[] = [];
/** How many actions the timeline keeps: more than two chords with their repeats. */
const TIMELINE_LENGTH = 300;

function mark(action: string): void {
  timeline.push(`${new Date().toISOString().slice(11, 23)} ${action}`);
  if (timeline.length > TIMELINE_LENGTH) timeline.shift();
}

/** How long a system tool may take before the diagnosis goes on without it: Swift compiles its script first. */
const SCREEN_TOOL_MS = 120_000;
/** Lists what the window server shows, front to back, and the application in front; it needs no permission. */
const WINDOW_LIST = `import AppKit
import CoreGraphics
let listed = CGWindowListCopyWindowInfo([.optionOnScreenOnly], kCGNullWindowID) as? [[String: Any]] ?? []
for window in listed {
  let owner = window[kCGWindowOwnerName as String] ?? "?"
  let layer = window[kCGWindowLayer as String] ?? "?"
  let name = window[kCGWindowName as String] ?? ""
  let bounds = window[kCGWindowBounds as String] ?? "?"
  print("\\(owner) | layer \\(layer) | \\(name) | \\(bounds)")
}
print("in front: \\(NSWorkspace.shared.frontmostApplication?.localizedName ?? "?")")
`;
let screensDescribed = 0;

/** On macOS, keeps a capture of the runner's screen with the logs and prints every window the system shows. */
function describeScreen(when: string): void {
  if (platform !== 'darwin') return;
  const run = (file: string, args: readonly string[]): string => {
    try {
      return execFileSync(file, args, { encoding: 'utf8', timeout: SCREEN_TOOL_MS, stdio: ['ignore', 'pipe', 'pipe'] });
    } catch (error) {
      return `failed: ${String(error)}`;
    }
  };
  screensDescribed += 1;
  const logs = join(e2eDir, 'logs');
  const captured = run('/usr/sbin/screencapture', ['-x', join(logs, `screen-${String(screensDescribed)}.png`)]);
  const script = join(logs, 'windows.swift');
  writeFileSync(script, WINDOW_LIST);
  stdout.write(`Screen ${String(screensDescribed)}, ${when}: capture ${captured === '' ? 'kept' : captured}\n`);
  stdout.write(`macOS ${run('/usr/bin/sw_vers', ['-productVersion']).trim()}; windows, front to back:\n`);
  stdout.write(`${run('/usr/bin/swift', [script])}\n`);
  stdout.write(`Window manager settings:\n${run('/usr/bin/defaults', ['read', 'com.apple.WindowManager'])}\n`);
}

/** What Electron says of each of Obsidian's windows and of the displays, and each change of the main window's size. */
async function electronState(): Promise<string> {
  return browser.executeObsidian(({ app }) => {
    const { win } = app.workspace.containerEl;
    const get = (target: unknown, key: string): unknown => {
      if ((typeof target !== 'object' && typeof target !== 'function') || target === null) return undefined;
      const value: unknown = Reflect.get(target, key);
      return value;
    };
    const call = (target: unknown, key: string, ...args: unknown[]): unknown => {
      const method = get(target, key);
      if (typeof method !== 'function') return undefined;
      const result: unknown = Reflect.apply(method, target, args);
      return result;
    };
    const electron = get(win, 'electron') ?? call(win, 'require', 'electron');
    const remote = get(electron, 'remote');
    const all = call(get(remote, 'BrowserWindow'), 'getAllWindows');
    const windows = (Array.isArray(all) ? all : []).map((one: unknown) => ({
      title: call(one, 'getTitle'),
      bounds: call(one, 'getBounds'),
      visible: call(one, 'isVisible'),
      focused: call(one, 'isFocused'),
      fullScreen: call(one, 'isFullScreen'),
      maximised: call(one, 'isMaximized'),
    }));
    const displays = call(get(remote, 'screen'), 'getAllDisplays');
    return JSON.stringify({ remote: remote !== undefined, windows, displays, resizes: get(win, 'e2eResizes') });
  });
}

/** Tries, one after another, the calls that might give the main window its size back, and says what each left. */
async function restoreAttempts(): Promise<string> {
  return browser.executeObsidian(async ({ app }, size) => {
    const { win } = app.workspace.containerEl;
    const target = win.electronWindow;
    if (!target) return 'the main window has no Electron window';
    const state = (): string =>
      `inside ${String(win.innerWidth)}x${String(win.innerHeight)}, ` +
      `bounds ${JSON.stringify(target.getBounds())}, normal bounds ${JSON.stringify(target.getNormalBounds())}, ` +
      `sizes from ${JSON.stringify(target.getMinimumSize())} to ${JSON.stringify(target.getMaximumSize())}, ` +
      `full screen ${String(target.isFullScreen())}, simple full screen ${String(target.isSimpleFullScreen())}, ` +
      `maximised ${String(target.isMaximized())}, minimised ${String(target.isMinimized())}, ` +
      `visible ${String(target.isVisible())}, focused ${String(target.isFocused())}, ` +
      `resizable ${String(target.isResizable())}`;
    const attempts: readonly (readonly [string, () => void])[] = [
      [
        'setFullScreen(false)',
        () => {
          target.setFullScreen(false);
        },
      ],
      [
        'unmaximize()',
        () => {
          target.unmaximize();
        },
      ],
      [
        'setSize to the width asked for',
        () => {
          target.setSize(size.width, win.screen.availHeight);
        },
      ],
      [
        'setBounds to the screen',
        () => {
          target.setBounds({ x: 0, y: 0, width: win.screen.availWidth, height: win.screen.availHeight });
        },
      ],
      [
        'setBounds as at the start',
        () => {
          target.setBounds({ x: 0, y: 0, width: size.width, height: size.height });
        },
      ],
    ];
    const lines = [`Found: ${state()}`];
    for (const [name, attempt] of attempts) {
      attempt();
      await new Promise<void>((resolve) => {
        win.setTimeout(resolve, 1500);
      });
      lines.push(`After ${name}: ${state()}`);
    }
    return lines.join('\n');
  }, MAIN_WINDOW);
}

/**
 * The size the main window is asked to take at each start: the Linux runner's whole screen. The macOS and Windows
 * runners have 1024x768 screens; both grant the width, and macOS caps the height at its screen's.
 */
const MAIN_WINDOW = { width: 1280, height: 1024 } as const;
/** The time between two readings of the main window's size, several frames: two equal readings mean it has settled. */
const RESIZE_READING_MS = 100;
/** How many readings at most, 4 s in all: a window that never settles delays a start no longer than that. */
const RESIZE_READINGS = 40;

/** The main window's inner size as sizeMainWindow left it, which resetWorkspace restores when it finds another. */
let sizedInside = '';

/** The main window's inner size, in the form sizeMainWindow records. */
export async function mainWindowInside(): Promise<string> {
  return browser.executeObsidian(({ app }) => {
    const { win } = app.workspace.containerEl;
    return `${String(win.innerWidth)}x${String(win.innerHeight)}`;
  });
}

/**
 * Asks the main window to take the size the suite assumes, and prints what the screen and the window measure, for
 * whoever reads a run: Obsidian opens its window at most 1024 px wide, within what the desktop leaves it.
 */
async function sizeMainWindow(): Promise<void> {
  mark('sizeMainWindow');
  await browser.executeObsidian(({ app }) => {
    const { win } = app.workspace.containerEl;
    if (Reflect.get(win, 'e2eResizes') !== undefined) return;
    const seen: string[] = [];
    Reflect.set(win, 'e2eResizes', seen);
    win.addEventListener('resize', () => {
      seen.push(`${new Date().toISOString().slice(11, 23)} ${String(win.innerWidth)}x${String(win.innerHeight)}`);
    });
  });
  const measured = await browser.executeObsidian(
    async ({ app }, size, readings, readingMs) => {
      const { win } = app.workspace.containerEl;
      const measure = (): string =>
        `screen ${String(win.screen.width)}x${String(win.screen.height)}, ` +
        `available ${String(win.screen.availWidth)}x${String(win.screen.availHeight)}, ` +
        `window ${String(win.outerWidth)}x${String(win.outerHeight)}, ` +
        `inside ${String(win.innerWidth)}x${String(win.innerHeight)}, ` +
        `pixel ratio ${String(win.devicePixelRatio)}`;
      const before = measure();
      win.electronWindow?.setBounds({ x: 0, y: 0, width: size.width, height: size.height });
      // A window manager applies a new size over several frames.
      let last = '';
      for (let reading = 0; reading < readings; reading += 1) {
        await new Promise<void>((resolve) => {
          win.setTimeout(resolve, readingMs);
        });
        const now = `${String(win.innerWidth)}x${String(win.innerHeight)}`;
        if (now === last) break;
        last = now;
      }
      return `${before}; asked for ${String(size.width)}x${String(size.height)}: ${measure()}`;
    },
    MAIN_WINDOW,
    RESIZE_READINGS,
    RESIZE_READING_MS,
  );
  sizedInside = await mainWindowInside();
  mark(`sizeMainWindow left ${sizedInside}`);
  stdout.write(`Main window: ${measured}\n`);
}

export async function expectFocusedWindow(): Promise<void> {
  // Focus assertions mean nothing while the main window itself lacks the keyboard.
  const { mainWindowFocused, focusedWindows } = await observe();
  expect({ mainWindowFocused, focusedWindows }).toEqual({ mainWindowFocused: true, focusedWindows: 1 });
}

export async function runCommand(id: string): Promise<void> {
  dispatchedAt ??= Date.now();
  await browser.executeObsidianCommand(id);
}

export async function panel(): Promise<void> {
  await runCommand(SUBJECT.panel);
}

export async function box(): Promise<void> {
  await runCommand(SUBJECT.box);
}

export async function readSettingsText(): Promise<string> {
  return obsidianPage.read(SETTINGS_FILE);
}

export async function readZenSetting(): Promise<boolean | undefined> {
  const parsed: unknown = JSON.parse(await readSettingsText());
  const value: unknown =
    typeof parsed === 'object' && parsed !== null ? Reflect.get(parsed, 'enableZenMode') : undefined;
  return typeof value === 'boolean' ? value : undefined;
}

/** When Claudian's settings file last changed: a write of the same text changes it too. */
export async function settingsModified(): Promise<number> {
  return browser.executeObsidian(
    async ({ app }, path) => (await app.vault.adapter.stat(path))?.mtime ?? 0,
    SETTINGS_FILE,
  );
}

/** Rewrites Claudian's saved zen setting while keeping the rest, as Claudian finds it at its next start. */
export async function writeZenSettingFile(value: boolean): Promise<void> {
  const parsed: unknown = JSON.parse(await readSettingsText());
  if (typeof parsed !== 'object' || parsed === null) throw new Error(`${SETTINGS_FILE} is not an object`);
  Reflect.set(parsed, 'enableZenMode', value);
  await obsidianPage.write(SETTINGS_FILE, `${JSON.stringify(parsed, null, 2)}\n`);
}

/** Sets Claudian's zen setting through its own coordinator, as its settings tab does. */
export async function setZenSetting(value: boolean): Promise<void> {
  await browser.executeObsidian(async ({ app }, wanted) => {
    const claudian = app.plugins.getPlugin('realclaudian');
    if (!claudian?.settingsCoordinator) throw new Error('Claudian has no settings coordinator');
    await claudian.settingsCoordinator.mutate((draft) => {
      draft.enableZenMode = wanted;
    });
  }, value);
}

export async function setPlacement(placement: 'right-sidebar' | 'left-sidebar' | 'main-tab'): Promise<void> {
  await browser.executeObsidian(async ({ app }, wanted) => {
    const claudian = app.plugins.getPlugin('realclaudian');
    if (!claudian?.settingsCoordinator) throw new Error('Claudian has no settings coordinator');
    await claudian.settingsCoordinator.mutate((draft) => {
      Reflect.set(draft, 'chatViewPlacement', wanted);
    });
  }, placement);
}

/** What the plugin under test saved in its data.json; null when nothing, which it writes as an empty object. */
export async function readPluginData(): Promise<unknown> {
  return browser.executeObsidian(async ({ app }, id) => {
    const data: unknown = await app.plugins.getPlugin(id)?.loadData();
    return typeof data === 'object' && data !== null && Object.keys(data).length > 0 ? data : null;
  }, SUBJECT.id);
}

/** Turns the plugin under test off as a person does, and waits for what it does as it unloads. */
export async function disableSubject(): Promise<void> {
  await browser.executeObsidian(async ({ app }, id) => {
    const plugin = app.plugins.getPlugin(id);
    await app.plugins.disablePluginAndSave(id);
    const queue: unknown = plugin === null ? undefined : Reflect.get(plugin, 'queue');
    // Told by its tag, as in settled().
    if (Object.prototype.toString.call(queue) === '[object Promise]') await Promise.resolve(queue);
  }, SUBJECT.id);
}

/** Starts the plugin under test afresh, with zen off and nothing saved, so that a test owns its history. */
export async function resetPluginData(): Promise<void> {
  await settled();
  await disableSubject();
  await setZenSetting(false);
  await browser.executeObsidian(async ({ app }, id) => {
    const dir = app.plugins.manifests[id]?.dir;
    if (!dir) throw new Error(`Obsidian has no folder for ${id}`);
    const path = `${dir}/data.json`;
    if (await app.vault.adapter.exists(path)) await app.vault.adapter.remove(path);
  }, SUBJECT.id);
  await enablePlugin(SUBJECT.id);
  await settled();
}

/** Opens a chat in the right sidebar without focus, as Claudian does for a chat it restores. */
export async function createChatInRightSidebar(): Promise<void> {
  await browser.executeObsidian(async ({ app }) => {
    const leaf = app.workspace.getRightLeaf(false);
    if (!leaf) throw new Error('no right sidebar leaf');
    await leaf.setViewState({ type: 'claudian-view', active: false });
  });
  await until((o) => o.chatCount > 0, 'a chat exists');
}

/** Opens a chat in the left sidebar, behind its other tabs, and collapses that sidebar. */
export async function createChatInLeftSidebar(): Promise<void> {
  await browser.executeObsidian(async ({ app }) => {
    const leaf = app.workspace.getLeftLeaf(false);
    if (!leaf) throw new Error('no left sidebar leaf');
    await leaf.setViewState({ type: 'claudian-view', active: false });
    app.workspace.leftSplit.collapse();
  });
  await until((o) => o.chatPlace === 'left' && o.leftCollapsed, 'a chat in the collapsed left sidebar');
}

/** Opens a note in the main window and gives it the cursor, which also gives that window the keyboard. */
export async function openNote(path = 'Note.md'): Promise<void> {
  await browser.executeObsidian(async ({ app }, wanted) => {
    const file = app.vault.getFileByPath(wanted);
    if (!file) throw new Error(`the vault has no ${wanted}`);
    const roots: WorkspaceLeaf[] = [];
    app.workspace.iterateRootLeaves((candidate) => {
      roots.push(candidate);
    });
    const leaf = roots[0] ?? app.workspace.getLeaf('tab');
    await leaf.openFile(file);
    app.workspace.setActiveLeaf(leaf, { focus: true });
  }, path);
  await until(
    (o) => o.focus === 'note' && o.noteWindow === 'main' && o.noteFile === path && o.mainWindowFocused,
    `the cursor is in ${path}`,
  );
}

/** Opens the chat in a new pop-out window, then gives the note of the main window the cursor back. */
export async function openChatInPopout(): Promise<void> {
  await browser.executeObsidian(async ({ app }) => {
    await app.workspace.openPopoutLeaf().setViewState({ type: 'claudian-view', active: false });
  });
  // The new window takes the keyboard, and Obsidian makes its chat the active leaf a moment later.
  await until(
    (o) => o.chatPlace === 'window' && o.chatWindowFocused && o.chatActive,
    'the pop-out window has the keyboard and its chat is active',
  );
  await openNote();
}

/** Opens a note in a new pop-out window and gives it the cursor. */
export async function openNoteInPopout(path = 'Note.md'): Promise<void> {
  await browser.executeObsidian(async ({ app }, wanted) => {
    const file = app.vault.getFileByPath(wanted);
    if (!file) throw new Error(`the vault has no ${wanted}`);
    const leaf = app.workspace.openPopoutLeaf();
    await leaf.openFile(file);
    app.workspace.setActiveLeaf(leaf, { focus: true });
  }, path);
  await until(
    (o) => o.focus === 'note' && o.noteWindow === 'popout' && o.noteFile === path && !o.mainWindowFocused,
    `the cursor is in ${path} in the pop-out window`,
  );
}

/** How long a test holds back a step the plugin waits on: longer than a wait that polls a fixed number of times. */
export const LATE_MS = 3000;

/** The event on the main window that lets the writes holdSettingsWrites holds go ahead. */
const RELEASE = 'e2e-release-settings-writes';

/** Holds every write through providerHost.mutateSettingsConditionally, the route of the plugin's zen writes. */
export async function holdSettingsWrites(): Promise<void> {
  await browser.executeObsidian(({ app }, release) => {
    const host = app.plugins.getPlugin('realclaudian')?.providerHost;
    if (!host) throw new Error('Claudian has no provider host');
    const write = host.mutateSettingsConditionally.bind(host);
    const win = app.workspace.containerEl.win;
    // An own property shadows Claudian's method, which stays untouched, until releaseSettingsWrites deletes it.
    Reflect.set(host, 'mutateSettingsConditionally', async (mutation: Parameters<typeof write>[0]) => {
      await new Promise<void>((resolve) => {
        win.addEventListener(
          release,
          () => {
            resolve();
          },
          { once: true },
        );
      });
      await write(mutation);
    });
  }, RELEASE);
}

/** Lets the held writes go ahead, and later ones reach Claudian's method directly. */
export async function releaseSettingsWrites(): Promise<void> {
  await browser.executeObsidian(({ app }, release) => {
    const host = app.plugins.getPlugin('realclaudian')?.providerHost;
    if (host) Reflect.deleteProperty(host, 'mutateSettingsConditionally');
    app.workspace.containerEl.win.dispatchEvent(new Event(release));
  }, RELEASE);
}

/** The main window property where holdSettingsSave keeps its counts and the release of the writes it holds. */
const SAVE_HOLD = 'e2eSaveHold';

/** The writes through holdSettingsSave so far: those asked for, and those it holds once the plugin's mutation ran. */
export interface SaveHold {
  readonly asked: number;
  readonly held: number;
}

/**
 * Holds each write through providerHost.mutateSettingsConditionally inside Claudian's settings queue, after the
 * plugin's mutation has run on Claudian's draft and before Claudian saves it: Claudian has taken the write up, the
 * setting keeps its old value, and every later settings write waits behind it. holdSettingsWrites holds a write before
 * it enters that queue: Claudian has not taken it up, and no other write waits behind it.
 */
export async function holdSettingsSave(): Promise<void> {
  await browser.executeObsidian(({ app }, key) => {
    const host = app.plugins.getPlugin('realclaudian')?.providerHost;
    if (!host) throw new Error('Claudian has no provider host');
    const write = host.mutateSettingsConditionally.bind(host);
    const hold = { asked: 0, held: 0, release: (): void => undefined };
    // A promise rather than an event, so that a write reaching the hold after the release passes at once.
    const released = new Promise<void>((resolve) => {
      hold.release = resolve;
    });
    Reflect.set(app.workspace.containerEl.win, key, hold);
    // An own property shadows Claudian's method, which stays untouched, until releaseSettingsSave deletes it.
    Reflect.set(host, 'mutateSettingsConditionally', (mutation: Parameters<typeof write>[0]) => {
      hold.asked += 1;
      return write(async (draft) => {
        const made = await mutation(draft);
        hold.held += 1;
        await released;
        return made;
      });
    });
  }, SAVE_HOLD);
}

export async function settingsSaveHold(): Promise<SaveHold> {
  return browser.executeObsidian(({ app }, key) => {
    const hold: unknown = Reflect.get(app.workspace.containerEl.win, key);
    const asked: unknown = typeof hold === 'object' && hold !== null ? Reflect.get(hold, 'asked') : undefined;
    const held: unknown = typeof hold === 'object' && hold !== null ? Reflect.get(hold, 'held') : undefined;
    if (typeof asked !== 'number' || typeof held !== 'number') throw new Error('holdSettingsSave holds nothing');
    return { asked, held };
  }, SAVE_HOLD);
}

/** Lets the held writes be saved, and later ones reach Claudian's method directly. */
export async function releaseSettingsSave(): Promise<void> {
  await browser.executeObsidian(({ app }, key) => {
    const host = app.plugins.getPlugin('realclaudian')?.providerHost;
    if (host) Reflect.deleteProperty(host, 'mutateSettingsConditionally');
    const win = app.workspace.containerEl.win;
    const hold: unknown = Reflect.get(win, key);
    Reflect.deleteProperty(win, key);
    const release: unknown = typeof hold === 'object' && hold !== null ? Reflect.get(hold, 'release') : undefined;
    if (typeof release === 'function') Reflect.apply(release, undefined, []);
  }, SAVE_HOLD);
}

/** Runs the plugin's background check at once, as every layout change does. */
export async function triggerLayoutChange(): Promise<void> {
  await browser.executeObsidian(({ app }) => {
    app.workspace.trigger('layout-change');
  });
}

/** Gives the file explorer, a view of the left sidebar, the cursor. */
export async function focusFileExplorer(): Promise<void> {
  await browser.executeObsidian(async ({ app }) => {
    const explorer = app.workspace.getLeavesOfType('file-explorer')[0];
    if (!explorer) throw new Error('no file explorer');
    await app.workspace.revealLeaf(explorer);
    app.workspace.setActiveLeaf(explorer, { focus: true });
  });
  await until((o) => o.focus === 'elsewhere' && !o.leftCollapsed, 'the file explorer has the cursor');
}

/** Collapses or expands a sidebar through Obsidian's own command, which its button runs. */
export async function toggleSidebarByHand(side: 'left' | 'right'): Promise<void> {
  await runCommand(side === 'left' ? 'app:toggle-left-sidebar' : 'app:toggle-right-sidebar');
}

/** The order in which Obsidian loaded the plugins when the session started: the order under test. */
let loadOrder: readonly string[] = [];

async function enabledPlugins(): Promise<string[]> {
  return browser.executeObsidian(({ app }) => [...app.plugins.enabledPlugins]);
}

/** WebDriver's handle of Obsidian's main window, recorded when a spec starts and after each restart. */
let mainHandle = '';
/** The window WebDriver addresses, which receives the key events press() sends. */
let addressed: 'main' | 'popout' = 'main';

/** Makes WebDriver address the main window or the one pop-out window open. */
async function address(target: 'main' | 'popout'): Promise<void> {
  if (target === addressed) return;
  if (target === 'main') {
    await browser.switchToWindow(mainHandle);
  } else {
    const popouts = (await browser.getWindowHandles()).filter((handle) => handle !== mainHandle);
    const [popout] = popouts;
    if (popout === undefined || popouts.length > 1) {
      throw new Error(`a press in a pop-out window needs exactly one open, not ${String(popouts.length)}`);
    }
    await browser.switchToWindow(popout);
  }
  addressed = target;
}

/**
 * The handle of the window holding the workspace's root. A restart reopens the pop-outs a test left, and WebDriver
 * may then address one of them.
 */
async function mainWindowHandle(): Promise<string> {
  for (const handle of await browser.getWindowHandles()) {
    await browser.switchToWindow(handle);
    if (await browser.executeObsidian(({ app }) => app.workspace.containerEl.win === window)) return handle;
  }
  throw new Error('no window holds the workspace after the restart');
}

/** Fails on what a session about to end leaves unchecked, since its log and notices end with it. */
async function checkBeforeRestart(): Promise<void> {
  await settled();
  await expectNoUncaughtErrors();
  await expectNoOwnNotices();
}

/** Saves the layout at once, which Obsidian does a second after a change: a restart must find the one a test left. */
async function saveLayout(): Promise<void> {
  await browser.executeObsidian(async ({ app }) => {
    app.workspace.requestSaveLayout();
    await app.workspace.requestSaveLayout.run();
  });
}

export interface Restart {
  /** The plugins to start, instead of those enabled in the order under test. */
  readonly plugins?: readonly string[];
}

/**
 * Restarts Obsidian, by default with the plugins enabled in the order under test. Turning a plugin off and on again
 * moves it to the end of Obsidian's list, which decides the order of the next start.
 */
export async function restartObsidian(restart: Restart = {}): Promise<void> {
  await address('main');
  const { plugins } = restart;
  const order =
    plugins ??
    (await browser.executeObsidian(async ({ app }, wanted) => {
      const enabled = app.plugins.enabledPlugins;
      // Deleting an id and adding it again moves it to the end: done in order, that restores the order.
      for (const id of wanted) {
        if (enabled.delete(id)) enabled.add(id);
      }
      await app.vault.adapter.write(`${app.vault.configDir}/community-plugins.json`, JSON.stringify([...enabled]));
      return [...enabled];
    }, loadOrder));
  await checkBeforeRestart();
  await saveLayout();
  if (plugins === undefined) await browser.reloadObsidian();
  else await browser.reloadObsidian({ plugins: [...plugins] });
  mainHandle = await mainWindowHandle();
  addressed = 'main';
  await sizeMainWindow();
  if (order.includes(CLAUDIAN)) await until((o) => o.claudianReady, 'Claudian loaded after the restart');
  await settled();
  const enabled = await enabledPlugins();
  const byName = (a: string, b: string): number => a.localeCompare(b);
  // Only the order under test is the harness's to keep; a list given here is checked as a set, without the helper
  // plugin wdio-obsidian-service turns on whatever the list.
  if (plugins === undefined) expect(enabled).toEqual(order);
  else expect(enabled.filter((id) => id !== SERVICE_PLUGIN).sort(byName)).toEqual([...plugins].sort(byName));
}

/**
 * Restarts Obsidian with Claudian's zen saved as given and no record, and waits for the plugin to turn zen off.
 * Claudian saves zen on by default and the plugin turns it off, so specs run each case after both kinds of start.
 */
export async function restartWithZenSaved(zen: boolean): Promise<void> {
  await resetPluginData();
  await writeZenSettingFile(zen);
  await restartObsidian();
  await until((o) => o.zenSetting === false, 'the plugin has turned zen off');
  await settled();
}

/** Asserts the record the plugin keeps after a start with zen saved as given: only a write of its own leaves one. */
export async function expectStartupRecord(zenSaved: boolean): Promise<void> {
  // The plugin records a write once Claudian has applied it.
  await settled();
  expect(await readPluginData()).toEqual(zenSaved ? { originalZen: true, lastZen: false } : null);
}

/** Starts the plugin afresh while Claudian's zen is on, which the plugin turns off and records as the original. */
export async function startWithZenSavedOn(): Promise<void> {
  await resetPluginData();
  await disableSubject();
  await setZenSetting(true);
  await enablePlugin(SUBJECT.id);
  await until((o) => o.zenSetting === false, 'the plugin has turned zen off');
  await expectStartupRecord(true);
}

/**
 * Restarts Obsidian with a chat in the collapsed right sidebar and zen saved as given. Obsidian leaves that chat
 * unloaded. With zen on, Claudian's start races the plugin's: Claudian loads the chat, and attaches a box that the
 * plugin takes down unpainted, only if it gets there before the plugin's write turns zen off. The chat thus ends
 * loaded or not, with Claudian's temporary hide set or not; with zen off it stays unloaded.
 */
export async function restartWithChatInCollapsedSidebar(zen: boolean): Promise<void> {
  await createChatInRightSidebar();
  await writeZenSettingFile(zen);
  await restartObsidian();
  // Nothing guarantees that the restarted window is in front with the cursor in the note.
  await bringToFront();
  await openNote();
  if (zen) {
    await until(
      (o) => o.chatPlace === 'right' && o.rightCollapsed && !o.boxShown && o.zenSetting === false,
      'the chat is in the collapsed sidebar, and the plugin has turned zen off',
    );
    await settled();
    expect(await boxPaints()).toBe(0);
    expect(await readZenSetting()).toBe(false);
  } else {
    await until(
      (o) => o.chatPlace === 'right' && o.chatDeferred && o.rightCollapsed,
      'the chat in the collapsed sidebar is deferred',
    );
  }
  await expectFocusedWindow();
}

export interface DualPaneLayout {
  /** The chat view's content element carries the layout's class, where the plugin reads it. */
  readonly marked: boolean;
  /** The view's active tab is the preview the layout shows in place of the view's tabs. */
  readonly preview: boolean;
}

/** How far Claudian's dual-pane layout has got for the first chat or for the first one of the main area. */
export async function dualPaneLayout(where: 'any' | 'main' = 'any'): Promise<DualPaneLayout> {
  return browser.executeObsidian(({ app, obsidian }, place) => {
    const { workspace } = app;
    const chats = workspace.getLeavesOfType('claudian-view');
    const view = (place === 'main' ? chats.find((leaf) => leaf.getRoot() === workspace.rootSplit) : chats[0])?.view;
    const tab: unknown = view?.getActiveTab?.() ?? null;
    const state: unknown = typeof tab === 'object' && tab !== null ? Reflect.get(tab, 'lifecycleState') : undefined;
    return {
      marked: view instanceof obsidian.ItemView && view.contentEl.classList.contains('claudian-wide-session-layout'),
      preview: state === 'provisional',
    };
  }, where);
}

/** Zeroes the probe's counts of floating boxes attached and painted, which it keeps on the main window. */
export async function resetBoxPaints(): Promise<void> {
  await browser.executeObsidian(({ app }) => {
    const record: unknown = Reflect.get(app.workspace.containerEl.win, 'e2eBoxPaints');
    if (typeof record === 'object' && record !== null) {
      Reflect.set(record, 'attached', 0);
      Reflect.set(record, 'painted', 0);
    }
  });
}

/** One of the probe's counts, or -1 while it watches nothing, which fails any assertion of a count. */
async function probeCount(name: 'attached' | 'painted'): Promise<number> {
  return browser.executeObsidian(({ app }, key) => {
    const record: unknown = Reflect.get(app.workspace.containerEl.win, 'e2eBoxPaints');
    if (typeof record !== 'object' || record === null || Reflect.get(record, 'watching') !== true) return -1;
    const count: unknown = Reflect.get(record, key);
    return typeof count === 'number' ? count : -1;
  }, name);
}

/** Floating boxes Claudian attached since the last reset. */
export async function boxAttachments(): Promise<number> {
  return probeCount('attached');
}

/** Floating boxes still there at the next frame since the last reset: the ones a person would see. */
export async function boxPaints(): Promise<number> {
  return probeCount('painted');
}

export interface KeyVector {
  readonly key: string;
  readonly code: string;
  readonly keyCode: number;
}

/** The modifier bits of the Chrome DevTools Protocol's Input.dispatchKeyEvent. */
const MODIFIER_BITS = { Alt: 1, Control: 2, Meta: 4, Shift: 8 } as const;
export type Modifier = keyof typeof MODIFIER_BITS;
/** The modifiers' own keys, with the Windows virtual-key codes Chromium gives as key codes on every platform. */
const MODIFIER_KEYS: Readonly<Record<Modifier, KeyVector>> = {
  Alt: { key: 'Alt', code: 'AltLeft', keyCode: 18 },
  Control: { key: 'Control', code: 'ControlLeft', keyCode: 17 },
  Meta: { key: 'Meta', code: 'MetaLeft', keyCode: 91 },
  Shift: { key: 'Shift', code: 'ShiftLeft', keyCode: 16 },
};

/**
 * How many repeats a held key sends after its first key down: odd, so that a command run on every key down would
 * leave its toggle where it started.
 */
export const AUTO_REPEATS = 5;

export interface PressOptions {
  /** The key is held, so that it repeats. */
  readonly autoRepeat?: boolean;
  /** The window that has the keyboard: the main one or the one pop-out window open. */
  readonly window?: 'main' | 'popout';
}

/** The main window property where press() keeps the release of the hold it puts on the plugin's queue. */
const PRESS_HOLD = 'e2ePressHold';

/**
 * Holds the plugin's queue, so that a command a key down queues waits for the press's last key up. Chromium focuses
 * the page of each key event the protocol injects, and so its window: a key up sent after the command brought another
 * window forward would take the keyboard back, as no real key up does. A plugin with no queue is not held.
 */
async function holdQueue(): Promise<void> {
  await browser.executeObsidian(
    ({ app }, id, key) => {
      const plugin = app.plugins.getPlugin(id);
      const queue: unknown = plugin === null ? undefined : Reflect.get(plugin, 'queue');
      // Told by its tag, as in settled().
      if (plugin === null || Object.prototype.toString.call(queue) !== '[object Promise]') return;
      let release = (): void => undefined;
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      Reflect.set(
        plugin,
        'queue',
        Promise.resolve(queue).then(() => gate),
      );
      Reflect.set(app.workspace.containerEl.win, key, release);
    },
    SUBJECT.id,
    PRESS_HOLD,
  );
}

async function releaseQueue(): Promise<void> {
  await browser.executeObsidian(({ app }, key) => {
    const win = app.workspace.containerEl.win;
    const release: unknown = Reflect.get(win, key);
    Reflect.deleteProperty(win, key);
    if (typeof release === 'function') Reflect.apply(release, undefined, []);
  }, PRESS_HOLD);
}

/**
 * Presses a chord through the Chrome DevTools Protocol, which sets `key`, `code`, and the key code independently;
 * WebDriver key actions derive them from a US layout. WebDriver keeps addressing the window pressed in.
 */
export async function press(modifiers: readonly Modifier[], key: KeyVector, options: PressOptions = {}): Promise<void> {
  const target = options.window ?? 'main';
  await address(target);
  // The protocol delivers a key event to the page addressed whether or not it has the keyboard; a real one does not.
  if (!(await browser.execute(() => document.hasFocus()))) throw new Error(`the ${target} window lacks the keyboard`);
  dispatchedAt ??= Date.now();
  await holdQueue();
  try {
    await sendChord(modifiers, key, options.autoRepeat === true);
  } finally {
    await releaseQueue();
  }
}

/** Sends a chord's key events, the modifiers first and last, with the key repeating when held. */
async function sendChord(modifiers: readonly Modifier[], key: KeyVector, held: boolean): Promise<void> {
  let bits = 0;
  const send = async (type: string, vector: KeyVector, repeat = false): Promise<void> => {
    mark(`${type} ${vector.code}, modifiers ${String(bits)}${repeat ? ', repeated' : ''}, ${nativeCodes} codes`);
    await browser.sendCommandAndGetResult('Input.dispatchKeyEvent', {
      type,
      modifiers: bits,
      key: vector.key,
      code: vector.code,
      windowsVirtualKeyCode: vector.keyCode,
      ...nativeCode(vector),
      autoRepeat: repeat,
    });
    mark('sent');
  };
  for (const modifier of modifiers) {
    bits |= MODIFIER_BITS[modifier];
    await send('rawKeyDown', MODIFIER_KEYS[modifier]);
  }
  await send('rawKeyDown', key);
  if (held) for (let i = 0; i < AUTO_REPEATS; i++) await send('rawKeyDown', key, true);
  await send('keyUp', key);
  for (const modifier of [...modifiers].reverse()) {
    bits &= ~MODIFIER_BITS[modifier];
    await send('keyUp', MODIFIER_KEYS[modifier]);
  }
}

export interface Binding {
  readonly modifiers: readonly string[];
  readonly key: string;
}

/** Writes hotkeys.json, whose key order Obsidian keeps: the first binding of a key that runs wins. */
export async function writeHotkeys(hotkeys: Readonly<Record<string, readonly Binding[]>>): Promise<void> {
  const text = JSON.stringify(hotkeys);
  // Obsidian reads an edit of hotkeys.json made outside the app at once.
  await obsidianPage.write('.obsidian/hotkeys.json', `${JSON.stringify(hotkeys, null, 2)}\n`);
  await browser.waitUntil(
    async () =>
      browser.executeObsidian(({ app }, wanted) => JSON.stringify(app.hotkeyManager.customKeys) === wanted, text),
    { timeoutMsg: 'Obsidian has not read hotkeys.json' },
  );
}

/**
 * Claudian's own uncaught errors, tolerated since CI has no Claude CLI; the releases tested raise none. Any other
 * uncaught error fails a test, bar two exemptions that are not Claudian's: the reports dropTeardownReports drops on
 * the installers below, and Chromium's report of a ResizeObserver loop, which marks no fault and which the probe,
 * telling it by its message, cancels in every window.
 */
const EXPECTED_ERRORS: readonly RegExp[] = [];

/**
 * What the log holds, on the installers below, once Obsidian has torn down its settings window or a pop-out window,
 * though not after every closing: reports of an exception that Chromium gives no message or place for, which reach
 * no error listener in any window, and at times an error of Obsidian's own, a call on the window already gone.
 */
const TEARDOWN_REPORTS: readonly RegExp[] = [
  /^\S+ 0:0 Uncaught$/,
  /^\S+\/app\.js \d+:\d+ Uncaught TypeError: \w+\.webContents\.getZoomFactor is not a function$/,
];

/** The installers on which Obsidian is known to log them. */
const TEARDOWN_REPORT_INSTALLERS: readonly string[] = ['1.5.11'];

/** Chromium's mark of an error nothing caught and Obsidian's of a plugin it failed to load. */
const UNCAUGHT = /Uncaught|Plugin failure/;

/** The name Obsidian gives each plugin's code, which the stack of an error raised in it shows. */
const sourceOf = (id: string): string => `plugin:${id}`;

/**
 * Whether a logged error was raised in the code of plugin `id`: the first frame of its stack is there. An error another
 * plugin raises while this one waits on it shows this one's frames further down.
 */
const raisedIn = (message: string, id: string): boolean =>
  message
    .split('\n')
    .find((line) => /^\s*at /.test(line))
    ?.includes(sourceOf(id)) === true;

/** Browser-log entries read and not yet judged: WebDriver hands out each entry once. */
const logged: unknown[] = [];

async function readLog(): Promise<void> {
  const entries: unknown = await browser.getLogs('browser');
  const read: readonly unknown[] = Array.isArray(entries) ? entries : [];
  logged.push(...read);
}

const messageOf = (entry: unknown): string | null => {
  const message: unknown = typeof entry === 'object' && entry !== null ? Reflect.get(entry, 'message') : undefined;
  return typeof message === 'string' ? message : null;
};

/**
 * The messages among `entries` that fail a test: an error nothing caught, a plugin Obsidian failed to load, and an
 * error raised in the code of a plugin of `ids`, which Obsidian catches and logs when a command or a startup callback
 * throws it.
 */
export function uncaughtMessages(entries: readonly unknown[], ids: readonly string[] = [SUBJECT.id]): string[] {
  return entries
    .map(messageOf)
    .filter((message): message is string => message !== null)
    .filter((message) => UNCAUGHT.test(message) || ids.some((id) => raisedIn(message, id)))
    .filter((message) => !EXPECTED_ERRORS.some((pattern) => pattern.test(message)));
}

/** Every browser-log entry not yet judged, for a test that judges them itself. */
export async function takeLog(): Promise<unknown[]> {
  await readLog();
  return logged.splice(0);
}

/** Fails on any browser-log entry that uncaughtMessages reports. */
export async function expectNoUncaughtErrors(): Promise<void> {
  await readLog();
  expect(uncaughtMessages(logged.splice(0))).toEqual([]);
}

/**
 * Drops those reports from the log for a window's closing, the only step known to log them, which `step` names and
 * whose caller judges the log first. It prints how many it dropped, so that a run shows where they arise. On an
 * installer not known to log them it drops nothing, and they fail the test. None can be the plugin's: an error
 * raised in its code names it in the first frame of its stack.
 */
export async function dropTeardownReports(step: string): Promise<void> {
  const installer = selected('installer');
  if (typeof installer !== 'string') throw new Error('selection.json names no installer');
  if (!TEARDOWN_REPORT_INSTALLERS.includes(installer)) return;
  await readLog();
  const kept = logged.filter((entry) => {
    const message = messageOf(entry) ?? '';
    return !TEARDOWN_REPORTS.some((pattern) => pattern.test(message));
  });
  const dropped = logged.length - kept.length;
  logged.splice(0, logged.length, ...kept);
  if (dropped > 0) {
    stdout.write(`Dropped ${String(dropped)} teardown reports as ${step}, in "${currentTest}"\n`);
  }
}

/** Drops what the plugin under test logs beside a failure notice: the error, whose stack is for a bug report. */
async function dropSubjectErrors(): Promise<void> {
  await readLog();
  const kept = logged.filter((entry) => {
    const message = messageOf(entry);
    return message === null || UNCAUGHT.test(message) || !raisedIn(message, SUBJECT.id);
  });
  logged.splice(0, logged.length, ...kept);
}

/**
 * The notices the plugin under test shows, every one naming it but those the last two patterns match; a test that
 * expects one clears it.
 */
const OWN_NOTICES: readonly RegExp[] = [
  /Chat panel toggle/,
  /^The chat is outside the sidebars/,
  /^Claudian opens new chats in the main area/,
];

/** The plugin's notices of a failure, beside which it logs the error, if one caused it. */
const FAILURE_NOTICE = /^Chat panel toggle (?:could not|failed)/;

const isOwn = (text: string): boolean => OWN_NOTICES.some((pattern) => pattern.test(text));

/**
 * Every notice recorded since the last clear, in the workspace windows and, once recordSettingsNotices has run, the
 * settings window: Obsidian removes them in seconds.
 */
export async function noticeTexts(): Promise<string[]> {
  return browser.executeObsidian(({ app }) => {
    const record: unknown = Reflect.get(app.workspace.containerEl.win, 'e2eNotices');
    const texts: unknown = typeof record === 'object' && record !== null ? Reflect.get(record, 'texts') : undefined;
    if (!Array.isArray(texts)) throw new Error('the probe records no notices');
    const recorded: readonly unknown[] = texts;
    return recorded.filter((text): text is string => typeof text === 'string');
  });
}

/** Empties the probe's record of notices and takes the notices off the screen. */
export async function clearNotices(): Promise<void> {
  await browser.executeObsidian(({ app }) => {
    const record: unknown = Reflect.get(app.workspace.containerEl.win, 'e2eNotices');
    const texts: unknown = typeof record === 'object' && record !== null ? Reflect.get(record, 'texts') : undefined;
    if (!Array.isArray(texts)) throw new Error('the probe records no notices');
    texts.splice(0);
    const docs = new Set<Document>([app.workspace.containerEl.doc]);
    app.workspace.iterateAllLeaves((leaf) => docs.add(leaf.view.containerEl.doc));
    for (const doc of docs) for (const notice of Array.from(doc.querySelectorAll('.notice'))) notice.remove();
  });
}

/** Has the probe record the notices shown in Obsidian's settings, which may open in a window of their own. */
export async function recordSettingsNotices(): Promise<void> {
  await browser.executeObsidian(({ app }) => {
    const record: unknown = Reflect.get(app.workspace.containerEl.win, 'e2eNotices');
    const watch: unknown = typeof record === 'object' && record !== null ? Reflect.get(record, 'watch') : undefined;
    if (typeof watch !== 'function') throw new Error('the probe records no notices');
    Reflect.apply(watch, record, [app.setting.modalEl.doc]);
  });
}

/** Fails on a notice of the plugin under test that its test did not expect and clear. */
export async function expectNoOwnNotices(): Promise<void> {
  expect((await noticeTexts()).filter(isOwn)).toEqual([]);
}

export async function expectNotice(text: string, milliseconds?: number): Promise<void> {
  await browser.waitUntil(async () => (await noticeTexts()).some((notice) => notice.includes(text)), {
    ...(milliseconds === undefined ? {} : { timeout: milliseconds }),
    timeoutMsg: `no notice containing "${text}"`,
  });
}

/**
 * Asserts, once the plugin has finished, that its notices since the last clear are exactly `count`, each containing
 * `text`, then clears them and the errors it logged beside them.
 */
export async function expectNotices(text: string, count: number): Promise<void> {
  await settled();
  const own = (await noticeTexts()).filter(isOwn);
  const matching = own.filter((notice) => notice.includes(text)).length;
  expect({ matching, others: own.filter((notice) => !notice.includes(text)) }).toEqual({ matching: count, others: [] });
  if (own.some((notice) => FAILURE_NOTICE.test(notice))) await dropSubjectErrors();
  await clearNotices();
}

/** Registers, for a whole spec file, the checks every test must pass, including errors raised by hooks. */
export function checkEveryTest(): void {
  before(async function () {
    loadOrder = await enabledPlugins();
    mainHandle = await browser.getWindowHandle();
    addressed = 'main';
    await sizeMainWindow();
    stdout.write(`Electron: ${await electronState()}\n`);
  });
  beforeEach(function () {
    currentTest = this.currentTest?.fullTitle() ?? '';
    mark(`test: ${currentTest}`);
    dispatchedAt = undefined;
  });
  afterEach(async function () {
    await address('main');
    // Work queued before the test's last assertion may still report.
    await settled();
    await expectNoUncaughtErrors();
    await expectNoOwnNotices();
    mark(`after the test: inside ${await mainWindowInside()}`);
  });
  after(expectNoUncaughtErrors);
  after(async () => {
    stdout.write(`Timeline:\n${timeline.join('\n')}\n`);
    stdout.write(`Electron: ${await electronState()}\n`);
  });
  after(() => {
    const slowest = [...commandTimes].sort((a, b) => b.ms - a.ms).slice(0, SLOWEST_SHOWN);
    if (slowest.length === 0) return;
    stdout.write(`Slowest commands: ${slowest.map(({ test, ms }) => `${String(ms)} ms in "${test}"`).join('; ')}\n`);
  });
}

/**
 * Starts a test from a known state: no chat or pop-out window, zen off, no temporary hide, sidebars
 * collapsed, the cursor in the note, and no notice. A pop-out window closes as the settings window does: with the log
 * judged first, and the reports of its teardown dropped once it is gone.
 */
export async function resetWorkspace(): Promise<void> {
  await address('main');
  await settled();
  await releaseChatInput();
  const popout = (await browser.getWindowHandles()).length > 1;
  if (popout) await expectNoUncaughtErrors();
  await browser.executeObsidian(({ app }) => {
    const { workspace } = app;
    const main: readonly WorkspaceItem[] = [workspace.rootSplit, workspace.leftSplit, workspace.rightSplit];
    const extra: WorkspaceLeaf[] = [];
    workspace.iterateAllLeaves((leaf) => {
      const type = leaf.view.getViewType();
      // Chats, leaves of pop-out windows, which close with their last leaf, and empty sidebar tabs tests opened.
      const sidebarTab = type === 'empty' && leaf.getRoot() !== workspace.rootSplit;
      if (type === 'claudian-view' || !main.includes(leaf.getRoot()) || sidebarTab) extra.push(leaf);
    });
    for (const leaf of extra) leaf.detach();
    workspace.rightSplit.collapse();
    workspace.leftSplit.collapse();
  });
  await settled();
  const subjectOn = await browser.executeObsidian(({ app }, id) => app.plugins.getPlugin(id) !== null, SUBJECT.id);
  if (subjectOn) {
    // Behaviour under test at every reset: whatever took its box away, the plugin turns zen off by itself.
    await until((o) => o.zenSetting !== true, 'the plugin under test turns zen off once its box is gone');
  } else {
    await browser.executeObsidian(async ({ app }) => {
      const claudian = app.plugins.getPlugin('realclaudian');
      if (claudian?.settingsCoordinator && claudian.settings?.enableZenMode === true) {
        await claudian.settingsCoordinator.mutate((draft) => {
          draft.enableZenMode = false;
        });
      }
    });
  }
  await browser.executeObsidian(({ app }) => {
    const claudian = app.plugins.getPlugin('realclaudian');
    // A temporary hide outlives the chat it hid and would keep a later test's box away; with no box shown, the
    // toggle only clears one and sets none.
    if (claudian?.settings && claudian.zenMode.getActiveLeaf() === null) claudian.zenMode.toggleVisibility();
  });
  await settled();
  await expectNoOwnNotices();
  await clearNotices();
  await bringToFront();
  await openNote();
  await resetBoxPaints();
  // A macOS runner once left the window half as wide as asked, too narrow for Claudian's dual-pane layout.
  if ((await mainWindowInside()) !== sizedInside) {
    stdout.write(`Main window found resized, in "${currentTest}"\n`);
    describeScreen('with the main window found resized');
    stdout.write(`Timeline:\n${timeline.join('\n')}\n`);
    stdout.write(`Electron: ${await electronState()}\n`);
    stdout.write(`${await restoreAttempts()}\n`);
    await sizeMainWindow();
  }
  if (popout) {
    await browser.waitUntil(async () => (await browser.getWindowHandles()).length === 1, {
      timeoutMsg: 'a pop-out window is still open after the reset',
    });
    await dropTeardownReports('a pop-out window closed');
  }
}

export async function enablePlugin(id: string): Promise<void> {
  await obsidianPage.enablePlugin(id);
}

export async function disablePlugin(id: string): Promise<void> {
  await obsidianPage.disablePlugin(id);
}

/** The body class, and the id of the style element, by which holdChatInput keeps chat inputs hidden. */
export const HOLD_CLASS = 'e2e-hold-chat-input';

/** Keeps every chat input of the main window invisible, as while Claudian builds it, until `releaseChatInput`. */
export async function holdChatInput(): Promise<void> {
  await browser.executeObsidian(({ app }, holdClass) => {
    const doc = app.workspace.containerEl.doc;
    const style = doc.createElement('style');
    style.id = holdClass;
    style.textContent = `body.${holdClass} .claudian-input { visibility: hidden !important; }`;
    doc.head.append(style);
    // A class on the body, unlike the style sheet alone, is a change the plugin's waits observe.
    doc.body.classList.add(holdClass);
  }, HOLD_CLASS);
}

export async function releaseChatInput(): Promise<void> {
  await browser.executeObsidian(({ app }, holdClass) => {
    const doc = app.workspace.containerEl.doc;
    doc.body.classList.remove(holdClass);
    doc.getElementById(holdClass)?.remove();
  }, HOLD_CLASS);
}
