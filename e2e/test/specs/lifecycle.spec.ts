// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Tristan Hoellinger

import { copyFileSync, readdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { env } from 'node:process';

import { browser, expect } from '@wdio/globals';

import {
  box,
  boxAttachments,
  boxPaints,
  checkEveryTest,
  CLAUDIAN,
  createChatInRightSidebar,
  disablePlugin,
  disableSubject,
  enablePlugin,
  expectFocusedWindow,
  expectNever,
  expectNoOwnNotices,
  expectNotice,
  expectNotices,
  expectStartupRecord,
  focusFileExplorer,
  HOLD_CLASS,
  holdChatInput,
  holdSettingsSave,
  holdSettingsWrites,
  noticeTexts,
  observe,
  panel,
  PROBE,
  readPluginData,
  readSettingsText,
  readZenSetting,
  releaseChatInput,
  releaseSettingsSave,
  releaseSettingsWrites,
  resetBoxPaints,
  resetPluginData,
  resetWorkspace,
  restartObsidian,
  runCommand,
  selected,
  settingsModified,
  settingsSaveHold,
  settled,
  setZenSetting,
  startWithZenSavedOn,
  SUBJECT,
  TOGGLE_INPUT_FOCUS,
  triggerLayoutChange,
  until,
  writeZenSettingFile,
} from '../support/page';

checkEveryTest();

/** The main window property where tryHideToggleFocus keeps the member it removed, for restoreToggleFocus. */
const TOGGLE_FOCUS_STASH = 'e2eToggleFocus';

/** The main window property where a test keeps what it takes out of Obsidian's plugin manifests. */
const MANIFESTS_STASH = 'e2eManifests';

/** The main window property where an injected settings write keeps what the plugin's mutation did to each draft. */
const DRAFTS_STASH = 'e2eDrafts';

/** The notice the plugin shows when, still loaded, it reads back another record or none after saving its latest one. */
const RECORD_NOT_SAVED = 'Chat panel toggle could not save its record of Claudian\'s "Enable zen mode" in data.json';

/** The notice the plugin shows when its data.json, once emptied, reads back as neither emptied nor gone. */
const RECORD_NOT_EMPTIED = 'Chat panel toggle could not empty its data.json';

/** The notice the plugin shows when it loads a data.json that holds neither a record nor what restoring leaves. */
const RECORD_UNREADABLE = 'Chat panel toggle cannot read its data.json';

/** Longer than the plugin waits on Claudian, 10 s, so that its notice has come by then. */
const PAST_LIMIT_MS = 20_000;

/** The notice the plugin shows when Claudian cannot take the write that would turn zen back on. */
const UNRESTORED_ON =
  'Chat panel toggle could not turn Claudian\'s "Enable zen mode" back on, since Claudian cannot take the ' +
  "change now. Turn it on in Claudian's settings.";

/** The main window property where holdDrawing keeps its animation, for releaseDrawing. */
const DRAW_HOLD = 'e2eDrawHold';

/** Far longer than the 5 s the plugin waits for a chat to be drawn, so that only the test ends the hold. */
const DRAW_HOLD_MS = 60_000;

/** Half the 5 s after which that wait gives up by itself: one ended by turning the plugin off takes far less. */
const UNLOAD_ENDS_WITHIN_MS = 2500;

/**
 * Holds the plugin's wait for a drawn chat: an animation on the main window's body that changes nothing, which the
 * plugin takes for one that may still resize the chat.
 */
async function holdDrawing(): Promise<void> {
  await browser.executeObsidian(
    ({ app }, key, duration) => {
      const { doc, win } = app.workspace.containerEl;
      Reflect.set(win, key, doc.body.animate([{ opacity: 1 }, { opacity: 1 }], duration));
    },
    DRAW_HOLD,
    DRAW_HOLD_MS,
  );
}

/** Ends the animation of holdDrawing, as a sidebar's own ends once it has expanded. */
async function releaseDrawing(): Promise<void> {
  await browser.executeObsidian(({ app }, key) => {
    const { win } = app.workspace.containerEl;
    const animation: unknown = Reflect.get(win, key);
    Reflect.deleteProperty(win, key);
    if (animation instanceof Animation) animation.finish();
  }, DRAW_HOLD);
}

/**
 * Runs the panel command and returns once it waits for the chat's input, which holdChatInput keeps hidden. The cursor
 * starts in the file explorer: the command gives it to the note only once the revealed chat is drawn, then waits for
 * the input, whereas a cursor already in the note stays there from before the reveal.
 */
async function panelUntilInputWait(): Promise<void> {
  await focusFileExplorer();
  await panel();
  await until((o) => o.chatVisible && o.focus === 'note', 'the command has revealed the chat and waits for its input');
}

/** Makes Obsidian's writes of the plugin's data.json fail, as for a file another program holds; returns its path. */
async function holdDataWrites(): Promise<string> {
  return browser.executeObsidian(({ app }, id) => {
    const dir = app.plugins.manifests[id]?.dir;
    if (!dir) throw new Error(`Obsidian has no folder for ${id}`);
    const file = `${dir}/data.json`;
    const { adapter } = app.vault;
    if (Object.hasOwn(adapter, 'write')) throw new Error("the adapter's write is no method of its class");
    const write = adapter.write.bind(adapter);
    // This own property stands in for the method until releaseDataWrites deletes it.
    Reflect.set(adapter, 'write', async (...args: Parameters<typeof write>) => {
      if (args[0] === file) throw new Error(`${file} is held`);
      await write(...args);
    });
    return file;
  }, SUBJECT.id);
}

async function releaseDataWrites(): Promise<void> {
  await browser.executeObsidian(({ app }) => {
    Reflect.deleteProperty(app.vault.adapter, 'write');
  });
}

/** Puts the class of Claudian's dual-pane layout on the chat's content, or takes it off, without Claudian's steps. */
async function markDualPane(marked: boolean): Promise<void> {
  await browser.executeObsidian(({ app, obsidian }, wanted) => {
    const view = app.workspace.getLeavesOfType('claudian-view')[0]?.view;
    if (!(view instanceof obsidian.ItemView)) throw new Error('no chat view');
    view.contentEl.classList.toggle('claudian-wide-session-layout', wanted);
  }, marked);
}

/** Removes toggleFocus from the input of the chat's active tab, once Claudian has restored that tab. */
async function tryHideToggleFocus(): Promise<boolean> {
  return browser.executeObsidian(({ app }, key) => {
    const composer = app.workspace.getLeavesOfType('claudian-view')[0]?.view.getActiveTab?.()?.composer;
    if (composer === undefined) return false;
    const original: unknown = Reflect.get(composer, 'toggleFocus');
    Reflect.set(app.workspace.containerEl.win, key, original);
    // The member is the input object's own property, so it is overwritten here and put back afterwards.
    Reflect.set(composer, 'toggleFocus', undefined);
    return true;
  }, TOGGLE_FOCUS_STASH);
}

/** Puts Claudian's own settings write back in place of the one a test shadowed it with. */
async function restoreSettingsWrite(): Promise<void> {
  await browser.executeObsidian(({ app }) => {
    const host = app.plugins.getPlugin('realclaudian')?.providerHost;
    if (host) Reflect.deleteProperty(host, 'mutateSettingsConditionally');
  });
}

/** The main window property where queueHeldWrite keeps the write it queued and its release. */
const QUEUED_HOLD = 'e2eQueuedHold';

/** Queues a settings write of the test's own, which changes nothing and holds Claudian's queue until released. */
async function queueHeldWrite(): Promise<void> {
  await browser.executeObsidian(({ app }, key) => {
    const host = app.plugins.getPlugin('realclaudian')?.providerHost;
    if (!host) throw new Error('Claudian has no provider host');
    let release = (): void => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const done = host.mutateSettings(async () => {
      await gate;
    });
    Reflect.set(app.workspace.containerEl.win, key, { release, done });
  }, QUEUED_HOLD);
}

/** Lets the write queueHeldWrite queued finish, and waits until Claudian has saved it. */
async function releaseQueuedWrite(): Promise<void> {
  await browser.executeObsidian(async ({ app }, key) => {
    const win = app.workspace.containerEl.win;
    const hold: unknown = Reflect.get(win, key);
    Reflect.deleteProperty(win, key);
    if (typeof hold !== 'object' || hold === null) return;
    const release: unknown = Reflect.get(hold, 'release');
    if (typeof release === 'function') Reflect.apply(release, undefined, []);
    const done: unknown = Reflect.get(hold, 'done');
    await Promise.resolve(done);
  }, QUEUED_HOLD);
}

/** Waits until holdSettingsSave has seen `asked` writes and holds `held` of them. */
async function untilSaveHold(asked: number, held: number, description: string): Promise<void> {
  await browser.waitUntil(
    async () => {
      const hold = await settingsSaveHold();
      return hold.asked === asked && hold.held === held;
    },
    { timeoutMsg: description },
  );
}

/** Hides Claudian's zenMode.toggleVisibility, which the plugin needs for the box alone. */
async function hideToggleVisibility(): Promise<void> {
  await browser.executeObsidian(({ app }) => {
    const zenMode = app.plugins.getPlugin('realclaudian')?.zenMode;
    if (!zenMode) throw new Error('Claudian has no zen controller');
    // An own property hides the method; deleting it brings the method back.
    Reflect.set(zenMode, 'toggleVisibility', undefined);
  });
}

async function restoreToggleVisibility(): Promise<void> {
  await browser.executeObsidian(({ app }) => {
    const zenMode = app.plugins.getPlugin('realclaudian')?.zenMode;
    if (zenMode) Reflect.deleteProperty(zenMode, 'toggleVisibility');
  });
}

async function restoreToggleFocus(): Promise<void> {
  await browser.executeObsidian(({ app }, key) => {
    const win = app.workspace.containerEl.win;
    const original: unknown = Reflect.get(win, key);
    Reflect.deleteProperty(win, key);
    const composer = app.workspace.getLeavesOfType('claudian-view')[0]?.view.getActiveTab?.()?.composer;
    if (composer !== undefined && typeof original === 'function') Reflect.set(composer, 'toggleFocus', original);
  }, TOGGLE_FOCUS_STASH);
}

describe('A Claudian that cannot be used', function () {
  beforeEach(async function () {
    await resetWorkspace();
  });

  it('gets one notice from each command, and none from the background check, when it is turned off', async function () {
    // The instance is fresh, so that a notice from the background check would show: it repeats none already shown.
    await resetPluginData();
    await disablePlugin(CLAUDIAN);
    try {
      await triggerLayoutChange();
      await expectNotices('Claudian is turned off', 0);
      await panel();
      await expectNotices('Claudian is turned off', 1);
      await box();
      await expectNotices('Claudian is turned off', 1);
    } finally {
      await enablePlugin(CLAUDIAN);
      await until((o) => o.claudianReady, 'Claudian loaded again');
    }
  });

  for (const listed of [false, true]) {
    const where = listed ? ', though Obsidian still lists it as enabled' : '';
    it(`gets one notice from each command, and none from the background check, when it is not installed${where}`, async function () {
      await resetPluginData();
      await disablePlugin(CLAUDIAN);
      await browser.executeObsidian(
        ({ app }, key, enabled) => {
          const { manifests } = app.plugins;
          Reflect.set(app.workspace.containerEl.win, key, Reflect.get(manifests, 'realclaudian'));
          // Only Claudian's entry goes: Obsidian, the probe, and the plugin under test read the others.
          Reflect.deleteProperty(manifests, 'realclaudian');
          // As when community-plugins.json still names a Claudian whose folder was removed.
          if (enabled) app.plugins.enabledPlugins.add('realclaudian');
        },
        MANIFESTS_STASH,
        listed,
      );
      try {
        // An absent Claudian shows no box, so the layout change brings no notice.
        await triggerLayoutChange();
        await expectNotices('Claudian is not installed', 0);
        await panel();
        await expectNotices('Claudian is not installed', 1);
        await box();
        await expectNotices('Claudian is not installed', 1);
      } finally {
        // Obsidian enables a plugin from its manifest, so the entry returns first.
        await browser.executeObsidian(({ app }, key) => {
          const win = app.workspace.containerEl.win;
          const stashed: unknown = Reflect.get(win, key);
          Reflect.deleteProperty(win, key);
          app.plugins.enabledPlugins.delete('realclaudian');
          if (typeof stashed !== 'object' || stashed === null) throw new Error("Claudian's manifest was not kept");
          Reflect.set(app.plugins.manifests, 'realclaudian', stashed);
        }, MANIFESTS_STASH);
        await enablePlugin(CLAUDIAN);
        await until((o) => o.claudianReady, 'Claudian loaded again');
      }
    });
  }

  it('gets one notice naming its version when it is older than the floor', async function () {
    await settled();
    const original = await browser.executeObsidian(({ app }) => {
      const claudian = app.plugins.getPlugin('realclaudian');
      if (!claudian) throw new Error('no Claudian');
      const version = claudian.manifest.version;
      Reflect.set(claudian.manifest, 'version', '2.3.20');
      return version;
    });
    try {
      await panel();
      await settled();
      // The background check reports the same Claudian, and must not repeat the command's notice.
      await triggerLayoutChange();
      await expectNotices('Claudian 2.3.20 is installed', 1);
    } finally {
      await browser.executeObsidian(({ app }, version) => {
        const claudian = app.plugins.getPlugin('realclaudian');
        if (claudian) Reflect.set(claudian.manifest, 'version', version);
      }, original);
    }
  });

  for (const { reported, says } of [
    { reported: 'v2', says: 'Claudian reports version "v2", which is not of the form x.y.z.' },
    { reported: null, says: 'Claudian reports no version.' },
  ]) {
    it(`gets one notice saying so when it reports ${reported === null ? 'no version' : 'a version that is not x.y.z'}`, async function () {
      await settled();
      const original = await browser.executeObsidian(
        ({ app }, version, key) => {
          const claudian = app.plugins.getPlugin('realclaudian');
          if (!claudian) throw new Error('no Claudian');
          const before = claudian.manifest.version;
          // Obsidian's record keeps the version, in a copy: the plugin reads the one the running Claudian holds.
          Reflect.set(app.workspace.containerEl.win, key, Reflect.get(app.plugins.manifests, 'realclaudian'));
          Reflect.set(app.plugins.manifests, 'realclaudian', { ...claudian.manifest });
          Reflect.set(claudian.manifest, 'version', version);
          return before;
        },
        reported,
        MANIFESTS_STASH,
      );
      try {
        await panel();
        await settled();
        await triggerLayoutChange();
        await expectNotices(says, 1);
      } finally {
        await browser.executeObsidian(
          ({ app }, version, key) => {
            const win = app.workspace.containerEl.win;
            const claudian = app.plugins.getPlugin('realclaudian');
            if (claudian) Reflect.set(claudian.manifest, 'version', version);
            const stashed: unknown = Reflect.get(win, key);
            Reflect.deleteProperty(win, key);
            if (typeof stashed !== 'object' || stashed === null) throw new Error("Claudian's manifest was not kept");
            Reflect.set(app.plugins.manifests, 'realclaudian', stashed);
          },
          original,
          MANIFESTS_STASH,
        );
      }
    });
  }

  it('gets one notice naming the surface a newer release lacks, and nothing thrown into it', async function () {
    await settled();
    await hideToggleVisibility();
    try {
      await box();
      await settled();
      await triggerLayoutChange();
      await expectNotices('has no zenMode.toggleVisibility', 1);
    } finally {
      await restoreToggleVisibility();
    }
  });

  it('gets nothing written to its settings while it lacks a surface, though zen is on and the plugin would turn it off', async function () {
    // A fresh instance has reported nothing yet, so its background check speaks first.
    await resetPluginData();
    await hideToggleVisibility();
    try {
      await setZenSetting(true);
      const saved = await readSettingsText();
      const modified = await settingsModified();
      await triggerLayoutChange();
      await expectNotices('has no zenMode.toggleVisibility', 1);
      // A command repeats what the background check said.
      await box();
      await expectNotices('has no zenMode.toggleVisibility', 1);
      expect(await readSettingsText()).toBe(saved);
      expect(await settingsModified()).toBe(modified);
      expect(await readPluginData()).toBeNull();
    } finally {
      // The plugin could not write meanwhile: zen goes off before the member returns, so that it has nothing to undo.
      await setZenSetting(false);
      await restoreToggleVisibility();
    }
  });

  it('gets one notice when it has not loaded', async function () {
    await settled();
    await browser.executeObsidian(async ({ app }, subject) => {
      const claudian = app.plugins.getPlugin('realclaudian');
      const plugin = app.plugins.getPlugin(subject.id);
      if (!claudian || !plugin) throw new Error('Claudian and the plugin under test must both be loaded');
      const settings: unknown = Reflect.get(claudian, 'settings');
      // Claudian has no settings until its asynchronous load has built them, and its own handlers would throw without
      // them: they are back before this script yields to any event, since the command settles within microtasks.
      Reflect.set(claudian, 'settings', undefined);
      try {
        if (!app.commands.executeCommandById(subject.panel)) throw new Error(`${subject.panel} did not run`);
        const queue: unknown = Reflect.get(plugin, 'queue');
        if (!(queue instanceof Promise)) throw new Error('the plugin under test keeps no queue to wait on');
        await queue;
      } finally {
        Reflect.set(claudian, 'settings', settings);
      }
    }, SUBJECT);
    await expectNotices('Claudian has not loaded', 1);
  });
});

describe('An Obsidian whose plugin registry lacks a member the plugin reads', function () {
  beforeEach(async function () {
    await resetWorkspace();
  });

  for (const name of ['manifests', 'enabledPlugins', 'getPlugin'] as const) {
    it(`gets one notice from the command, naming app.plugins.${name}`, async function () {
      await settled();
      await browser.executeObsidian(
        async ({ app }, subject, member) => {
          const plugin = app.plugins.getPlugin(subject.id);
          if (!plugin) throw new Error('the plugin under test is not loaded');
          const own = Object.getOwnPropertyDescriptor(app.plugins, member);
          // Obsidian reads its registry whenever a plugin is turned on or off: the member is back before this script
          // yields to any event, since the command settles within microtasks.
          Object.defineProperty(app.plugins, member, { value: undefined, configurable: true });
          try {
            if (!app.commands.executeCommandById(subject.panel)) throw new Error(`${subject.panel} did not run`);
            const queue: unknown = Reflect.get(plugin, 'queue');
            if (!(queue instanceof Promise)) throw new Error('the plugin under test keeps no queue to wait on');
            await queue;
          } finally {
            // An own property goes back as it was; a method of the prototype shows again once its shadow is gone.
            if (own) Object.defineProperty(app.plugins, member, own);
            else Reflect.deleteProperty(app.plugins, member);
          }
        },
        SUBJECT,
        name,
      );
      await expectNotices(`This version of Obsidian has no app.plugins.${name} that Chat panel toggle can use.`, 1);
    });
  }
});

describe('A Claudian that Obsidian holds while it reads the plugin manifests again', function () {
  beforeEach(async function () {
    await resetWorkspace();
    await expectFocusedWindow();
  });

  it('is used all the same', async function () {
    await browser.executeObsidian(({ app }, key) => {
      Reflect.set(app.workspace.containerEl.win, key, app.plugins.manifests);
      // Obsidian starts that reading from an empty record, which it fills folder by folder.
      app.plugins.manifests = {};
    }, MANIFESTS_STASH);
    try {
      await panel();
      await settled();
      await until((o) => o.chatVisible && o.focus === 'chat-input', 'the panel is shown with the cursor in its input');
    } finally {
      await browser.executeObsidian(({ app }, key) => {
        const win = app.workspace.containerEl.win;
        Reflect.set(app.plugins, 'manifests', Reflect.get(win, key));
        Reflect.deleteProperty(win, key);
      }, MANIFESTS_STASH);
    }
  });
});

describe('A Claudian whose version carries a suffix', function () {
  beforeEach(async function () {
    await resetWorkspace();
    await expectFocusedWindow();
  });

  it('is used as the release the suffix follows', async function () {
    await settled();
    const original = await browser.executeObsidian(({ app }) => {
      const claudian = app.plugins.getPlugin('realclaudian');
      if (!claudian) throw new Error('no Claudian');
      const version = claudian.manifest.version;
      // Claudian has published builds named this way, such as 2.0.4-fix-selection.
      Reflect.set(claudian.manifest, 'version', `${version}-fix-e2e`);
      return version;
    });
    try {
      await panel();
      await settled();
      await until((o) => o.chatVisible && o.focus === 'chat-input', 'the panel is shown with the cursor in its input');
      await expectNoOwnNotices();
    } finally {
      await browser.executeObsidian(({ app }, version) => {
        const claudian = app.plugins.getPlugin('realclaudian');
        if (claudian) Reflect.set(claudian.manifest, 'version', version);
      }, original);
    }
  });
});

/** Where fetch.mjs unpacked each Claudian release it fetched, by version. */
function fetchedClaudians(): ReadonlyMap<string, string> {
  const releases = selected('claudian');
  if (typeof releases !== 'object' || releases === null) throw new Error('selection.json lists no Claudian release');
  const dirs = new Map<string, string>();
  const entries: [string, unknown][] = Object.entries(releases);
  for (const [version, dir] of entries) if (typeof dir === 'string') dirs.set(version, dir);
  return dirs;
}

async function claudianVersion(): Promise<string> {
  return browser.executeObsidian(({ app }) => app.plugins.getPlugin('realclaudian')?.manifest.version ?? 'absent');
}

/**
 * Moves Claudian to the release unpacked in `dir` as Obsidian updates a plugin: unloaded with its views left in place,
 * its files replaced, every manifest read again, then loaded as a plugin the person had on. With `zenSavedOn`, its
 * settings file holds zen on as it loads. Each file is removed before the new one is copied: the installed files may be
 * hard links to fetch.mjs's cache, which a write through them would change.
 */
async function updateClaudian(dir: string, zenSavedOn: boolean): Promise<void> {
  const target = await browser.executeObsidian(async ({ app, obsidian }) => {
    const { adapter } = app.vault;
    const folder = app.plugins.manifests.realclaudian?.dir;
    if (!(adapter instanceof obsidian.FileSystemAdapter) || folder === undefined) {
      throw new Error("Claudian's folder is not on disk");
    }
    await app.plugins.disablePlugin('realclaudian');
    return { base: adapter.getBasePath(), folder };
  });
  const into = join(target.base, target.folder);
  for (const name of readdirSync(dir)) {
    rmSync(join(into, name), { force: true });
    copyFileSync(join(dir, name), join(into, name));
  }
  if (zenSavedOn) await writeZenSettingFile(true);
  await browser.executeObsidian(async ({ app }) => {
    await app.plugins.loadManifests();
    await app.plugins.enablePlugin('realclaudian', true);
  });
}

/** What a test of Claudian coming back asserts beyond no box on screen, by the zen value saved as it loads. */
const cameBack = (zen: boolean): string =>
  zen ? 'no floating box painted and zen left saved off' : 'no floating box attached and nothing written';

/**
 * Asserts how Claudian came back with a chat in its collapsed sidebar: zen off, in memory and on disk, and no box
 * painted. With zen saved off as it loaded, the plugin also had nothing to do: no box was attached, and no record kept.
 */
async function expectLoadedWithoutBox(zen: boolean): Promise<void> {
  await until(
    (o) => o.claudianReady && o.chatPlace === 'right' && o.zenSetting === false,
    'Claudian is loaded, its chat in the sidebar, with zen off',
  );
  await settled();
  expect((await observe()).boxShown).toBe(false);
  expect(await boxPaints()).toBe(0);
  expect(await readZenSetting()).toBe(false);
  if (!zen) {
    expect(await boxAttachments()).toBe(0);
    expect(await readPluginData()).toBeNull();
  }
}

describe('Claudian loaded again', function () {
  beforeEach(async function () {
    await resetWorkspace();
    await expectFocusedWindow();
  });

  for (const zen of [true, false]) {
    const saved = `zen saved ${zen ? 'on' : 'off'}`;

    it(`reloads with ${saved} and its chat in a collapsed sidebar, ${cameBack(zen)}`, async function () {
      if (!zen) await resetPluginData();
      await createChatInRightSidebar();
      // Obsidian updates a plugin this way: unloaded, then loaded again, with its views left in place.
      await browser.executeObsidian(async ({ app }) => {
        await app.plugins.disablePlugin('realclaudian');
      });
      await writeZenSettingFile(zen);
      await resetBoxPaints();
      await browser.executeObsidian(async ({ app }) => {
        await app.plugins.enablePlugin('realclaudian', true);
      });
      await expectLoadedWithoutBox(zen);
    });

    it(`is used after an update to another release mid-session and back with ${saved}, ${cameBack(zen)}`, async function () {
      const running = await claudianVersion();
      // The e2e action names the other release; fetch.mjs fetched both.
      const other = env.CLAUDIAN_UPDATE ?? '';
      const fetched = fetchedClaudians();
      const runningDir = fetched.get(running);
      const otherDir = fetched.get(other);
      if (runningDir === undefined || otherDir === undefined) {
        throw new Error(`Claudian ${running} and ${other} (CLAUDIAN_UPDATE) were not both fetched`);
      }
      if (other === running) throw new Error(`CLAUDIAN_UPDATE names Claudian ${running}, the release already running`);
      if (!zen) await resetPluginData();
      await createChatInRightSidebar();
      try {
        for (const [version, dir] of [
          [other, otherDir],
          [running, runningDir],
        ] as const) {
          await resetBoxPaints();
          await updateClaudian(dir, zen);
          await expectLoadedWithoutBox(zen);
          expect(await claudianVersion()).toBe(version);
          await panel();
          await settled();
          await until((o) => o.chatVisible && o.focus === 'chat-input', `the panel is shown with Claudian ${version}`);
          await panel();
          await settled();
          await until((o) => o.rightCollapsed && o.focus === 'note', 'the panel is hidden, the cursor in the note');
        }
      } finally {
        if ((await claudianVersion()) !== running) await updateClaudian(runningDir, false);
      }
    });
  }

  it('is used once turned off and on by hand with zen saved off, no floating box attached and nothing written', async function () {
    await resetPluginData();
    await resetBoxPaints();
    await disablePlugin(CLAUDIAN);
    await enablePlugin(CLAUDIAN);
    await until((o) => o.claudianReady, 'Claudian loaded');
    await settled();
    expect(await boxAttachments()).toBe(0);
    expect(await readPluginData()).toBeNull();
    await panel();
    await settled();
    await until((o) => o.chatVisible && o.focus === 'chat-input', 'the panel is shown');
  });

  it('gets no floating box painted for a chat opened after it was turned off with the box shown and on again, zen left saved off', async function () {
    await box();
    await settled();
    await until((o) => o.boxShown && o.focus === 'box-input', 'the box is shown with the cursor in its input');
    await disablePlugin(CLAUDIAN);
    try {
      await until((o) => !o.boxShown, 'the box went with Claudian');
      await resetBoxPaints();
    } finally {
      await enablePlugin(CLAUDIAN);
    }
    await until((o) => o.claudianReady, 'Claudian loaded again');
    // Obsidian closes the views of a plugin the person turns off: zen, still saved on, could bring the box back only
    // with a chat in a collapsed sidebar.
    await createChatInRightSidebar();
    await until((o) => o.chatPlace === 'right' && o.zenSetting === false, 'the plugin has turned zen off');
    await settled();
    expect((await observe()).boxShown).toBe(false);
    expect(await boxPaints()).toBe(0);
    expect(await readZenSetting()).toBe(false);
  });
});

describe('The plugin turned off and on again', function () {
  beforeEach(async function () {
    await resetWorkspace();
    await expectFocusedWindow();
  });

  it('has no command while off, and its two again once back on', async function () {
    await resetPluginData();
    const commands = async (): Promise<string[]> =>
      browser.executeObsidian(
        ({ app }, prefix) => Object.keys(app.commands.commands).filter((id) => id.startsWith(prefix)),
        `${SUBJECT.id}:`,
      );
    await disableSubject();
    try {
      expect(await commands()).toEqual([]);
    } finally {
      await enablePlugin(SUBJECT.id);
      await settled();
    }
    const byName = (a: string, b: string): number => a.localeCompare(b);
    expect((await commands()).sort(byName)).toEqual([SUBJECT.box, SUBJECT.panel].sort(byName));
  });

  it("abandons a command waiting for the chat's input when turned off, and neither moves the cursor nor reports anything afterwards", async function () {
    await resetPluginData();
    await createChatInRightSidebar();
    await holdChatInput();
    try {
      await panelUntilInputWait();
      await disableSubject();
      await releaseChatInput();
      await expectNever((o) => o.focus === 'chat-input', 'the abandoned command moved the cursor into the input');
      await expectNoOwnNotices();
    } finally {
      await releaseChatInput();
      await enablePlugin(SUBJECT.id);
      await settled();
    }
  });

  it('abandons at once a command waiting for a chat it revealed to be drawn when turned off, and leaves the cursor where it was', async function () {
    await resetPluginData();
    await createChatInRightSidebar();
    await focusFileExplorer();
    await holdDrawing();
    try {
      await panel();
      await until(
        (o) => o.chatVisible && o.focus === 'elsewhere',
        'the command has revealed the chat and waits for it to be drawn',
      );
      const waited = await browser.executeObsidian(async ({ app }, id) => {
        const plugin = app.plugins.getPlugin(id);
        const start = performance.now();
        await app.plugins.disablePluginAndSave(id);
        const queue: unknown = plugin === null ? undefined : Reflect.get(plugin, 'queue');
        if (queue instanceof Promise) await queue;
        return performance.now() - start;
      }, SUBJECT.id);
      expect(waited).toBeLessThan(UNLOAD_ENDS_WITHIN_MS);
      await releaseDrawing();
      // Carried on, the command would give the cursor to the note, then to the chat's input.
      await expectNever((o) => o.focus !== 'elsewhere', 'the abandoned command moved the cursor');
      await expectNoOwnNotices();
    } finally {
      await releaseDrawing();
      await enablePlugin(SUBJECT.id);
      await settled();
    }
  });

  it("writes nothing to Claudian's settings when zen was already off", async function () {
    await resetPluginData();
    const saved = await readSettingsText();
    const modified = await settingsModified();
    await disableSubject();
    await enablePlugin(SUBJECT.id);
    await settled();
    expect(await settingsModified()).toBe(modified);
    expect(await readSettingsText()).toBe(saved);
  });

  it('restores nothing when Obsidian unloads it to update or reload it, and carries on from its record', async function () {
    await startWithZenSavedOn();
    try {
      // Obsidian updates a plugin this way: unloaded while it stays on the list of enabled plugins.
      await browser.executeObsidian(async ({ app }, id) => {
        const plugin = app.plugins.getPlugin(id);
        await app.plugins.disablePlugin(id);
        const queue: unknown = plugin === null ? undefined : Reflect.get(plugin, 'queue');
        if (queue instanceof Promise) await queue;
      }, SUBJECT.id);
      expect((await observe()).zenSetting).toBe(false);
      expect(await readZenSetting()).toBe(false);
      await browser.executeObsidian(async ({ app }, id) => {
        await app.plugins.enablePlugin(id, true);
      }, SUBJECT.id);
      await expectStartupRecord(true);
    } finally {
      await resetPluginData();
    }
  });

  it('takes down a box Claudian shows when the plugin is turned on, and saves zen off', async function () {
    await resetPluginData();
    await createChatInRightSidebar();
    await disableSubject();
    try {
      await setZenSetting(true);
      await until((o) => o.boxShown, 'Claudian shows the box for its chat in the collapsed sidebar');
    } finally {
      await enablePlugin(SUBJECT.id);
    }
    await until((o) => !o.boxShown && o.zenSetting === false, 'the plugin has taken the box down and turned zen off');
    await expectStartupRecord(true);
    expect(await readZenSetting()).toBe(false);
  });

  it("restores Claudian's zen setting, saved on before the plugin turned it off", async function () {
    await startWithZenSavedOn();
    try {
      await disableSubject();
      expect((await observe()).zenSetting).toBe(true);
      expect(await readZenSetting()).toBe(true);
    } finally {
      // Turned off while the plugin is away, zen leaves the plugin nothing to remember when it returns.
      await setZenSetting(false);
      await enablePlugin(SUBJECT.id);
      await settled();
    }
  });

  it("restores Claudian's zen setting, saved off, when turned off with the box shown", async function () {
    await resetPluginData();
    try {
      await box();
      await settled();
      await until((o) => o.boxShown && o.focus === 'box-input', 'the box is shown with the cursor in its input');
      expect(await readPluginData()).toEqual({ originalZen: false, lastZen: true });
      await disableSubject();
      const observed = await observe();
      expect(observed.boxShown).toBe(false);
      expect(observed.zenSetting).toBe(false);
      expect(await readZenSetting()).toBe(false);
    } finally {
      await enablePlugin(SUBJECT.id);
      await settled();
    }
  });

  it("leaves alone a zen setting the person changed after the plugin's last write", async function () {
    await startWithZenSavedOn();
    try {
      await createChatInRightSidebar();
      await box();
      await settled();
      await until((o) => o.boxShown, 'the box is shown');
      expect(await readPluginData()).toEqual({ originalZen: true, lastZen: true });
      // The person turns zen off in Claudian's settings, which takes the box away.
      await setZenSetting(false);
      await until((o) => !o.boxShown, 'the box is gone');
      await settled();
      await disableSubject();
      expect((await observe()).zenSetting).toBe(false);
      expect(await readZenSetting()).toBe(false);
    } finally {
      await enablePlugin(SUBJECT.id);
      await settled();
    }
  });

  it('restores the zen setting the person chose last, when that came after the one the plugin first found', async function () {
    await resetPluginData();
    try {
      await box();
      await settled();
      await until((o) => o.boxShown && o.focus === 'box-input', 'the box is shown with the cursor in its input');
      await box();
      await settled();
      await until((o) => !o.boxShown && o.focus === 'note', 'the box is gone, the cursor in the note');
      expect(await readPluginData()).toEqual({ originalZen: false, lastZen: false });
      // The person turns zen on in Claudian's settings; at its next check, the plugin turns it off again.
      await setZenSetting(true);
      await triggerLayoutChange();
      await until((o) => o.zenSetting === false, 'the plugin has turned zen off again');
      await settled();
      expect(await readPluginData()).toEqual({ originalZen: true, lastZen: false });
      await disableSubject();
      // Without the plugin, Claudian shows the box the person asked for.
      const observed = await until((o) => o.boxShown, 'Claudian shows the box');
      expect(observed.zenSetting).toBe(true);
      expect(await readZenSetting()).toBe(true);
    } finally {
      await setZenSetting(false);
      await enablePlugin(SUBJECT.id);
      await settled();
    }
  });

  it('leaves Claudian no temporary hide, so that zen turned on afterwards shows the box', async function () {
    await resetPluginData();
    try {
      await box();
      await settled();
      await until((o) => o.boxShown && o.focus === 'box-input', 'the box is shown with the cursor in its input');
      await box();
      await settled();
      await until((o) => !o.boxShown && o.focus === 'note', 'the box is gone, the cursor in the note');
      await disableSubject();
      await setZenSetting(true);
      await until((o) => o.boxShown, 'Claudian shows the box for its chat in the collapsed sidebar');
    } finally {
      await setZenSetting(false);
      await enablePlugin(SUBJECT.id);
      await settled();
    }
  });

  it('keeps the original it saved across a restart of Obsidian', async function () {
    await startWithZenSavedOn();
    try {
      await restartObsidian();
      expect(await readPluginData()).toEqual({ originalZen: true, lastZen: false });
      await disableSubject();
      expect((await observe()).zenSetting).toBe(true);
      expect(await readZenSetting()).toBe(true);
    } finally {
      await setZenSetting(false);
      await enablePlugin(SUBJECT.id);
      await settled();
    }
  });

  for (const { held, text, notices } of [
    { held: 'text that does not parse', text: '{', notices: 1 },
    { held: 'JSON that is no record', text: '[1]', notices: 1 },
    { held: 'the empty object restoring leaves', text: '{}', notices: 0 },
  ]) {
    it(`says ${notices === 0 ? 'nothing' : 'once that it cannot read it'} when its data.json holds ${held}`, async function () {
      try {
        await resetPluginData();
        await disableSubject();
        await browser.executeObsidian(
          async ({ app }, id, content) => {
            const dir = app.plugins.manifests[id]?.dir;
            if (!dir) throw new Error(`Obsidian has no folder for ${id}`);
            await app.vault.adapter.write(`${dir}/data.json`, content);
          },
          SUBJECT.id,
          text,
        );
        await enablePlugin(SUBJECT.id);
        await expectNotices(RECORD_UNREADABLE, notices);
      } finally {
        await resetPluginData();
      }
    });
  }

  it('empties an unreadable data.json when turned off, so that its next load says nothing', async function () {
    try {
      await resetPluginData();
      await disableSubject();
      const path = await browser.executeObsidian(async ({ app }, id) => {
        const dir = app.plugins.manifests[id]?.dir;
        if (!dir) throw new Error(`Obsidian has no folder for ${id}`);
        const file = `${dir}/data.json`;
        // JSON that is no record, so that the file parses below whether or not the plugin has emptied it.
        await app.vault.adapter.write(file, '[1]');
        return file;
      }, SUBJECT.id);
      await enablePlugin(SUBJECT.id);
      await expectNotices(RECORD_UNREADABLE, 1);
      await disableSubject();
      // Turned off, the plugin has no instance to load its data through, so the file itself is read.
      const text = await browser.executeObsidian(({ app }, file) => app.vault.adapter.read(file), path);
      const data: unknown = JSON.parse(text);
      expect(data).toEqual({});
      await enablePlugin(SUBJECT.id);
      await expectNotices(RECORD_UNREADABLE, 0);
    } finally {
      await resetPluginData();
    }
  });

  it('restores from a data.json it could not read at load, once the file reads again at turn-off', async function () {
    try {
      await resetPluginData();
      await disableSubject();
      const path = await browser.executeObsidian(async ({ app }, id) => {
        const dir = app.plugins.manifests[id]?.dir;
        if (!dir) throw new Error(`Obsidian has no folder for ${id}`);
        const file = `${dir}/data.json`;
        // Text that does not parse, as a read finds a file still being written.
        await app.vault.adapter.write(file, '{');
        return file;
      }, SUBJECT.id);
      await enablePlugin(SUBJECT.id);
      await expectNotices(RECORD_UNREADABLE, 1);
      // The record of an earlier load, which found zen on and turned it off.
      await browser.executeObsidian(
        ({ app }, file) => app.vault.adapter.write(file, JSON.stringify({ originalZen: true, lastZen: false })),
        path,
      );
      await disableSubject();
      expect((await observe()).zenSetting).toBe(true);
      expect(await readZenSetting()).toBe(true);
      const text = await browser.executeObsidian(({ app }, file) => app.vault.adapter.read(file), path);
      const data: unknown = JSON.parse(text);
      expect(data).toEqual({});
    } finally {
      await resetPluginData();
    }
  });

  it('forgets a data.json it could not read at load once it records a write of its own, and leaves the setting as last set by hand when turned off', async function () {
    try {
      await resetPluginData();
      await disableSubject();
      const path = await browser.executeObsidian(async ({ app }, id) => {
        const dir = app.plugins.manifests[id]?.dir;
        if (!dir) throw new Error(`Obsidian has no folder for ${id}`);
        const file = `${dir}/data.json`;
        // JSON that is no record stands for a file another program holds, which also takes no write until released.
        await app.vault.adapter.write(file, '[1]');
        return file;
      }, SUBJECT.id);
      await holdDataWrites();
      await enablePlugin(SUBJECT.id);
      await expectNotices(RECORD_UNREADABLE, 1);
      await box();
      await settled();
      await until((o) => o.boxShown && o.focus === 'box-input', 'the box is shown with the cursor in its input');
      await expectNotices(RECORD_NOT_SAVED, 1);
      // Zen turned off by hand makes the plugin forget the record of its write; the held file takes no emptying.
      await setZenSetting(false);
      await until((o) => !o.boxShown, 'the box is gone');
      await triggerLayoutChange();
      await expectNotices(RECORD_NOT_EMPTIED, 1);
      await releaseDataWrites();
      // Released, the file gives the record of an earlier load, which found zen on and turned it off.
      await browser.executeObsidian(
        ({ app }, file) => app.vault.adapter.write(file, JSON.stringify({ originalZen: true, lastZen: false })),
        path,
      );
      await disableSubject();
      expect((await observe()).zenSetting).toBe(false);
      expect(await readZenSetting()).toBe(false);
      const text = await browser.executeObsidian(({ app }, file) => app.vault.adapter.read(file), path);
      const data: unknown = JSON.parse(text);
      expect(data).toEqual({});
      await expectNoOwnNotices();
    } finally {
      await releaseDataWrites();
      await resetPluginData();
    }
  });

  it('says once that it could not empty its data.json after the setting changed by hand, and empties it when turned off', async function () {
    await resetPluginData();
    try {
      await box();
      await settled();
      await until((o) => o.boxShown && o.focus === 'box-input', 'the box is shown with the cursor in its input');
      const path = await holdDataWrites();
      // Zen turned off by hand makes the plugin forget its record, which the held file keeps.
      await setZenSetting(false);
      await until((o) => !o.boxShown, 'the box is gone');
      await triggerLayoutChange();
      await expectNotices(RECORD_NOT_EMPTIED, 1);
      expect(await readPluginData()).toEqual({ originalZen: false, lastZen: true });
      await releaseDataWrites();
      await disableSubject();
      const text = await browser.executeObsidian(({ app }, file) => app.vault.adapter.read(file), path);
      const data: unknown = JSON.parse(text);
      expect(data).toEqual({});
      await expectNoOwnNotices();
    } finally {
      await releaseDataWrites();
      await resetPluginData();
    }
  });

  it('says once that it could not empty its data.json when turned off', async function () {
    await startWithZenSavedOn();
    try {
      const path = await holdDataWrites();
      await disableSubject();
      await expectNotices(RECORD_NOT_EMPTIED, 1);
      expect(await readZenSetting()).toBe(true);
      const text = await browser.executeObsidian(({ app }, file) => app.vault.adapter.read(file), path);
      const data: unknown = JSON.parse(text);
      expect(data).toEqual({ originalZen: true, lastZen: false });
    } finally {
      await releaseDataWrites();
      await resetPluginData();
    }
  });

  it('says once that it could not save its record, and still shows the box with the cursor in its input', async function () {
    await resetPluginData();
    const path = await browser.executeObsidian(async ({ app }, id) => {
      const dir = app.plugins.manifests[id]?.dir;
      if (!dir) throw new Error(`Obsidian has no folder for ${id}`);
      // Obsidian's saveData drops the error of writing over a folder; its loadData logs one and reads nothing there.
      await app.vault.adapter.mkdir(`${dir}/data.json`);
      return `${dir}/data.json`;
    }, SUBJECT.id);
    try {
      await box();
      await settled();
      await until((o) => o.boxShown && o.focus === 'box-input', 'the box is shown with the cursor in its input');
      await expectNotices(RECORD_NOT_SAVED, 1);
    } finally {
      // Gone before any other write, so that turning the box off saves its record and reports nothing.
      await browser.executeObsidian(async ({ app }, folder) => {
        if (await app.vault.adapter.exists(folder)) await app.vault.adapter.rmdir(folder, true);
      }, path);
      if ((await observe()).boxShown) {
        await box();
        await settled();
        await until((o) => !o.boxShown && o.focus === 'note', 'the box is gone, the cursor in the note');
      }
      await resetPluginData();
    }
  });

  it("restores Claudian's zen setting, saved on, though Claudian lacks a surface the plugin needs only for the box", async function () {
    await startWithZenSavedOn();
    await hideToggleVisibility();
    try {
      await disableSubject();
      expect((await observe()).zenSetting).toBe(true);
      expect(await readZenSetting()).toBe(true);
    } finally {
      await restoreToggleVisibility();
      await setZenSetting(false);
      await enablePlugin(SUBJECT.id);
      await settled();
    }
  });

  it('names the zen setting to set by hand when Claudian cannot take the restore, and keeps its record for the next load', async function () {
    await startWithZenSavedOn();
    await browser.executeObsidian(({ app }) => {
      const host = app.plugins.getPlugin('realclaudian')?.providerHost;
      if (!host) throw new Error('Claudian has no provider host');
      // An own property hides Claudian's method until restoreSettingsWrite deletes it.
      Reflect.set(host, 'mutateSettingsConditionally', undefined);
    });
    try {
      await disableSubject();
      await expectNotices(UNRESTORED_ON, 1);
      expect((await observe()).zenSetting).toBe(false);
    } finally {
      await restoreSettingsWrite();
    }
    try {
      await enablePlugin(SUBJECT.id);
      await settled();
      expect(await readPluginData()).toEqual({ originalZen: true, lastZen: false });
    } finally {
      await resetPluginData();
    }
  });

  it('names the zen setting to set by hand when Claudian refuses the restore, and keeps its record for the next load', async function () {
    await startWithZenSavedOn();
    await browser.executeObsidian(({ app }) => {
      const host = app.plugins.getPlugin('realclaudian')?.providerHost;
      if (!host) throw new Error('Claudian has no provider host');
      Reflect.set(host, 'mutateSettingsConditionally', () => Promise.reject(new Error('disk full')));
    });
    try {
      await disableSubject();
      await expectNotices(UNRESTORED_ON, 1);
      expect((await observe()).zenSetting).toBe(false);
    } finally {
      await restoreSettingsWrite();
    }
    try {
      await enablePlugin(SUBJECT.id);
      await settled();
      expect(await readPluginData()).toEqual({ originalZen: true, lastZen: false });
    } finally {
      await resetPluginData();
    }
  });

  it("restores Claudian's zen setting, and reports the failure, when Claudian saves it and then fails", async function () {
    await startWithZenSavedOn();
    await browser.executeObsidian(({ app }) => {
      const host = app.plugins.getPlugin('realclaudian')?.providerHost;
      if (!host) throw new Error('Claudian has no provider host');
      const write = host.mutateSettingsConditionally.bind(host);
      Reflect.set(host, 'mutateSettingsConditionally', async (mutation: Parameters<typeof write>[0]) => {
        await write(mutation);
        throw new Error('saved, then failed');
      });
    });
    try {
      await disableSubject();
      await expectNotices('Chat panel toggle failed: saved, then failed.', 1);
      expect((await observe()).zenSetting).toBe(true);
      expect(await readZenSetting()).toBe(true);
    } finally {
      await restoreSettingsWrite();
      await setZenSetting(false);
      await enablePlugin(SUBJECT.id);
      await settled();
    }
  });

  it('records a write Claudian saves after the wait for it gave up, and still restores the setting when turned off', async function () {
    await startWithZenSavedOn();
    await createChatInRightSidebar();
    await holdSettingsWrites();
    try {
      await box();
      await expectNotice('Claudian did not save its settings within 10 s.', PAST_LIMIT_MS);
      await expectNotices('could not turn the floating box on: Claudian did not save its settings', 1);
    } finally {
      // The write lands now: zen goes on and Claudian shows a box nothing wants any more, which the plugin takes down
      // before it records the write.
      await releaseSettingsWrites();
    }
    await until((o) => !o.boxShown && o.zenSetting === false, 'the plugin has turned zen off again');
    await settled();
    expect(await readPluginData()).toEqual({ originalZen: true, lastZen: false });
    try {
      await disableSubject();
      expect((await observe()).zenSetting).toBe(true);
      expect(await readZenSetting()).toBe(true);
    } finally {
      await setZenSetting(false);
      await enablePlugin(SUBJECT.id);
      await settled();
    }
  });

  it('writes nothing over a write Claudian never finishes when turned off, names the value to set, and keeps its record', async function () {
    await startWithZenSavedOn();
    await createChatInRightSidebar();
    await browser.executeObsidian(({ app }) => {
      const host = app.plugins.getPlugin('realclaudian')?.providerHost;
      if (!host) throw new Error('Claudian has no provider host');
      const write: unknown = Reflect.get(host, 'mutateSettingsConditionally');
      if (typeof write !== 'function') throw new Error('Claudian has no settings write');
      let first = true;
      // The box command's write never settles; a later one, as a restore written over it would be, lands.
      Reflect.set(host, 'mutateSettingsConditionally', (...args: unknown[]) => {
        if (!first) {
          const landing: unknown = Reflect.apply(write, host, args);
          return landing;
        }
        first = false;
        return new Promise<void>(() => {
          // Never settles.
        });
      });
    });
    try {
      await box();
      await expectNotice('Claudian did not save its settings within 10 s.', PAST_LIMIT_MS);
      await expectNotices('could not turn the floating box on: Claudian did not save its settings', 1);
      // Turning the plugin off waits as long again for that write, then leaves Claudian's setting to the person.
      await disableSubject();
      await expectNotices(UNRESTORED_ON, 1);
      expect((await observe()).zenSetting).toBe(false);
      expect(await readZenSetting()).toBe(false);
    } finally {
      await restoreSettingsWrite();
    }
    try {
      await enablePlugin(SUBJECT.id);
      await settled();
      expect(await readPluginData()).toEqual({ originalZen: true, lastZen: false });
    } finally {
      await resetPluginData();
    }
  });

  it('neither writes nor names a value to set when turned off while Claudian still holds a write of the value zen already has', async function () {
    await startWithZenSavedOn();
    await createChatInRightSidebar();
    await holdSettingsSave();
    try {
      await box();
      await untilSaveHold(1, 1, "Claudian holds the box command's write before saving it");
      await expectNotice('Claudian did not save its settings within 10 s.', PAST_LIMIT_MS);
      await expectNotices('could not turn the floating box on: Claudian did not save its settings', 1);
      // Behind the held write, this one keeps Claudian from taking up the second press's write.
      await queueHeldWrite();
      await box();
      await untilSaveHold(2, 1, "the second press's write waits in Claudian's queue");
      // The first press's write lands: zen goes on, and Claudian shows the box the second press wants.
      await releaseSettingsSave();
      await until((o) => o.zenSetting === true, "the first press's write has landed");
      // The second press gives up after 10 s; the restore then waits as long again for the second press's write.
      await disableSubject();
      await expectNotices('could not turn the floating box on: Claudian did not save its settings', 1);
      expect((await observe()).zenSetting).toBe(true);
      expect(await readZenSetting()).toBe(true);
    } finally {
      await releaseSettingsSave();
      // Released, the second press's write reaches its turn and changes nothing: zen already holds its value.
      await releaseQueuedWrite();
      await setZenSetting(false);
      await enablePlugin(SUBJECT.id);
      await settled();
    }
  });

  for (const zen of [false, true]) {
    it(`restores Claudian's zen setting, saved ${zen ? 'on' : 'off'}, when turned off after a reload during which Claudian saves the box command's write`, async function () {
      if (zen) {
        await startWithZenSavedOn();
        await createChatInRightSidebar();
        await box();
        await until((o) => o.boxShown, 'the box command has shown the box');
        await settled();
      } else {
        await resetPluginData();
        await createChatInRightSidebar();
      }
      // Held: the write that shows the box with zen saved off, or the one that hides it with zen saved on.
      await holdSettingsSave();
      try {
        await box();
        await untilSaveHold(1, 1, "Claudian holds the box command's write before saving it");
        // As Obsidian reloads or updates a plugin: the old load stays listed, so it restores nothing, and nothing waits
        // for its queue. The new load's first task waits behind the held write.
        await browser.executeObsidian(async ({ app }, id) => {
          await app.plugins.disablePlugin(id);
          await app.plugins.enablePlugin(id, true);
        }, SUBJECT.id);
      } finally {
        await releaseSettingsSave();
      }
      await settled();
      await triggerLayoutChange();
      await settled();
      try {
        await disableSubject();
        expect((await observe()).zenSetting).toBe(zen);
        expect(await readZenSetting()).toBe(zen);
      } finally {
        await setZenSetting(false);
        await enablePlugin(SUBJECT.id);
        await resetPluginData();
      }
    });
  }
});

describe('Under an injected failure, the plugin', function () {
  beforeEach(async function () {
    await resetWorkspace();
    await expectFocusedWindow();
  });

  it('ends in one notice, with nothing uncaught, when Claudian fails to save the setting, and keeps away the box it could not show', async function () {
    await browser.executeObsidian(({ app }) => {
      const host = app.plugins.getPlugin('realclaudian')?.providerHost;
      if (host) Reflect.set(host, 'mutateSettingsConditionally', () => Promise.reject(new Error('disk full')));
    });
    try {
      await box();
      await expectNotices('could not turn the floating box on: disk full.', 1);
    } finally {
      await restoreSettingsWrite();
    }
    // The box the command could not show is not wanted: shown later, it is taken down.
    await setZenSetting(true);
    await until((o) => !o.boxShown && o.zenSetting === false, 'zen is turned off again');
    expect(await boxPaints()).toBe(0);
  });

  it('records a zen write that Claudian saved and then failed to apply, so that turning the plugin off undoes it', async function () {
    await resetPluginData();
    await createChatInRightSidebar();
    await browser.executeObsidian(({ app }) => {
      const host = app.plugins.getPlugin('realclaudian')?.providerHost;
      if (!host) throw new Error('Claudian has no provider host');
      const write = host.mutateSettingsConditionally.bind(host);
      // Claudian rejects like this when it has saved a setting and a listener of the change then fails.
      Reflect.set(host, 'mutateSettingsConditionally', async (mutation: Parameters<typeof write>[0]) => {
        await write(mutation);
        throw new Error('saved, then failed');
      });
    });
    try {
      await box();
      await expectNotices('could not turn the floating box on: saved, then failed.', 1);
    } finally {
      await restoreSettingsWrite();
    }
    expect(await readPluginData()).toEqual({ originalZen: false, lastZen: true });
    try {
      await disableSubject();
      expect((await observe()).zenSetting).toBe(false);
      expect(await readZenSetting()).toBe(false);
    } finally {
      await enablePlugin(SUBJECT.id);
      await settled();
    }
  });

  it('leaves unchanged a draft that holds no boolean zen setting, keeps no record, and ends in a notice', async function () {
    await resetPluginData();
    await browser.executeObsidian(({ app }, key) => {
      const host = app.plugins.getPlugin('realclaudian')?.providerHost;
      if (!host) throw new Error('Claudian has no provider host');
      const calls: { result: boolean; draft: Record<string, unknown> }[] = [];
      Reflect.set(app.workspace.containerEl.win, key, calls);
      // Drafts of a Claudian whose settings changed shape: the setting missing, then held as text.
      Reflect.set(host, 'mutateSettingsConditionally', (mutation: (draft: Record<string, unknown>) => boolean) => {
        const drafts: Record<string, unknown>[] = [{}, { enableZenMode: 'on' }];
        for (const draft of drafts) calls.push({ result: mutation(draft), draft });
        return Promise.resolve();
      });
    }, DRAFTS_STASH);
    try {
      await box();
      await expectNotice('the floating box did not appear within 10 s.', PAST_LIMIT_MS);
      await expectNotices('could not turn the floating box on: the floating box did not appear within 10 s.', 1);
    } finally {
      await restoreSettingsWrite();
    }
    const calls = await browser.executeObsidian(({ app }, key) => {
      const win = app.workspace.containerEl.win;
      const kept: unknown = Reflect.get(win, key);
      Reflect.deleteProperty(win, key);
      return kept;
    }, DRAFTS_STASH);
    expect(calls).toEqual([
      { result: false, draft: {} },
      { result: false, draft: { enableZenMode: 'on' } },
    ]);
    expect(await readPluginData()).toBeNull();
  });

  it('ends in one notice when Claudian never finishes saving the setting, and leaves the next command working', async function () {
    await createChatInRightSidebar();
    await browser.executeObsidian(({ app }) => {
      const host = app.plugins.getPlugin('realclaudian')?.providerHost;
      if (!host) throw new Error('Claudian has no provider host');
      Reflect.set(host, 'mutateSettingsConditionally', () => {
        return new Promise<void>(() => {
          // Never settles.
        });
      });
    });
    try {
      await box();
      await expectNotice('Claudian did not save its settings within 10 s.', PAST_LIMIT_MS);
      await expectNotices('could not turn the floating box on: Claudian did not save its settings', 1);
    } finally {
      await restoreSettingsWrite();
    }
    await panel();
    await settled();
    await until((o) => o.chatVisible && o.focus === 'chat-input', 'the panel is shown with the cursor in its input');
  });

  it('ends in one notice when Claudian never finishes opening the chat', async function () {
    await browser.executeObsidian(({ app }) => {
      const { workspace } = app;
      const getRightLeaf = workspace.getRightLeaf.bind(workspace);
      // An own property shadows Obsidian's method, which stays untouched, until it is deleted below.
      Reflect.set(workspace, 'getRightLeaf', (split: boolean) => {
        const leaf = getRightLeaf(split);
        if (leaf) {
          Reflect.set(leaf, 'setViewState', () => {
            return new Promise<void>(() => {
              // Never settles.
            });
          });
        }
        return leaf;
      });
    });
    try {
      await panel();
      await expectNotice('Claudian did not open the chat within 10 s.', PAST_LIMIT_MS);
      await expectNotices('could not create the chat: Claudian did not open the chat', 1);
    } finally {
      await browser.executeObsidian(({ app }) => {
        Reflect.deleteProperty(app.workspace, 'getRightLeaf');
      });
    }
  });

  it('ends in a notice naming the wait when the input never appears', async function () {
    await createChatInRightSidebar();
    await holdChatInput();
    try {
      await panel();
      await expectNotice("the chat's input did not appear within 10 s.", PAST_LIMIT_MS);
      await expectNotices("the chat's input did not appear within 10 s.", 1);
    } finally {
      await releaseChatInput();
    }
  });

  it('ends in one notice naming the member the chat input lacks', async function () {
    await createChatInRightSidebar();
    await browser.waitUntil(tryHideToggleFocus, { timeoutMsg: "Claudian has not restored the chat's tab" });
    try {
      await panel();
      await expectNotices('has no view.getActiveTab().composer.toggleFocus', 1);
    } finally {
      await restoreToggleFocus();
    }
  });

  it('ends in one notice when Claudian is turned off during a wait, and runs the panel command once it is back', async function () {
    await createChatInRightSidebar();
    await holdChatInput();
    try {
      await panel();
      await until((o) => o.chatVisible && o.focus === 'note', 'the command has revealed the chat');
      await disablePlugin(CLAUDIAN);
      await expectNotices('Claudian was turned off or reloaded', 1);
    } finally {
      await releaseChatInput();
      await enablePlugin(CLAUDIAN);
    }
    await until((o) => o.claudianReady, 'Claudian loaded again');
    await panel();
    await settled();
    await until((o) => o.chatVisible && o.focus === 'chat-input', 'the panel is shown with the cursor in its input');
  });

  it('shows the chat with the cursor in its input when Claudian leaves an opened tab active under its dual-pane layout', async function () {
    await createChatInRightSidebar();
    // The layout's class alone, on a chat too narrow for the layout: its opened tab stays active, as after a race.
    await markDualPane(true);
    try {
      await panel();
      await settled();
      await until((o) => o.chatVisible && o.focus === 'chat-input', 'the panel is shown with the cursor in its input');
    } finally {
      await markDualPane(false);
    }
  });

  it('ends in a notice naming the wait when Claudian marks a chat for its dual-pane layout and leaves it no tab', async function () {
    await createChatInRightSidebar();
    await markDualPane(true);
    await browser.executeObsidian(({ app, obsidian }) => {
      const view = app.workspace.getLeavesOfType('claudian-view')[0]?.view;
      if (!(view instanceof obsidian.ItemView)) throw new Error('no chat view');
      // An own property shadows the view's method, as when Claudian unloads the tabs and fails to show the preview.
      Reflect.set(view, 'getActiveTab', () => null);
    });
    try {
      await panel();
      await expectNotice('Claudian did not finish its dual-pane layout within 10 s.', PAST_LIMIT_MS);
      await expectNotices('could not let Claudian lay the chat out in two panes: Claudian did not finish', 1);
    } finally {
      await browser.executeObsidian(({ app }) => {
        const view = app.workspace.getLeavesOfType('claudian-view')[0]?.view;
        if (view) Reflect.deleteProperty(view, 'getActiveTab');
      });
      await markDualPane(false);
    }
  });

  it('ends in one notice when collapsing the sidebar has no effect', async function () {
    await panel();
    await settled();
    await until((o) => o.chatVisible && o.focus === 'chat-input', 'the panel is shown');
    await browser.executeObsidian(({ app }) => {
      // An own property shadows Obsidian's method, which stays untouched, until it is deleted below.
      Reflect.set(app.workspace.rightSplit, 'collapse', () => undefined);
    });
    try {
      await panel();
      await expectNotices('could not collapse the sidebar: it had no effect.', 1);
    } finally {
      await browser.executeObsidian(({ app }) => {
        Reflect.deleteProperty(app.workspace.rightSplit, 'collapse');
      });
    }
  });

  it('reports a floating box it cannot take down, tries again only when the layout changes, and takes it down once it can', async function () {
    await createChatInRightSidebar();
    await browser.executeObsidian(({ app }) => {
      const zenMode = app.plugins.getPlugin('realclaudian')?.zenMode;
      if (!zenMode) throw new Error('Claudian has no zen controller');
      // An own property shadows Claudian's method until restoreToggleVisibility deletes it.
      Reflect.set(zenMode, 'toggleVisibility', () => {
        throw new Error('the box is stuck');
      });
    });
    try {
      await setZenSetting(true);
      await until((o) => o.boxShown, 'Claudian shows a box the plugin cannot take down');
      await triggerLayoutChange();
      // One notice from the watch for the box, one from the check the layout change queued, and no check after it:
      // a check that queued another on failing would never let the queue settle.
      await settled();
      expect((await noticeTexts()).filter((text) => text.includes('the box is stuck')).sort()).toEqual([
        'Chat panel toggle could not turn the floating box off: the box is stuck.',
        'Chat panel toggle failed: the box is stuck.',
      ]);
      await expectNotices('the box is stuck.', 2);
      const stuck = await observe();
      expect(stuck.boxShown).toBe(true);
      expect(stuck.zenSetting).toBe(true);
    } finally {
      await restoreToggleVisibility();
    }
    await triggerLayoutChange();
    await until((o) => !o.boxShown && o.zenSetting === false, 'the plugin takes the box down once it can');
  });
});

describe('With an input Claudian builds late, the panel command', function () {
  beforeEach(async function () {
    await resetWorkspace();
    await expectFocusedWindow();
  });

  it("waits for the input, from which Claudian's focus toggle then returns to the note", async function () {
    await createChatInRightSidebar();
    await holdChatInput();
    try {
      await panelUntilInputWait();
      await releaseChatInput();
      await settled();
      await until((o) => o.focus === 'chat-input', 'the cursor reaches the input once it is there');
    } finally {
      await releaseChatInput();
    }
    await runCommand(TOGGLE_INPUT_FOCUS);
    await until((o) => o.focus === 'note', "Claudian's focus toggle returns to the note");
  });

  it("leaves in the input a cursor Claudian moves there during the wait, from which Claudian's focus toggle returns to the note", async function () {
    await createChatInRightSidebar();
    await holdChatInput();
    try {
      await panelUntilInputWait();
      // One script shows the input and focuses it, as Claudian does when it finishes building a chat.
      const focused = await browser.executeObsidian(({ app }, holdClass) => {
        const doc = app.workspace.containerEl.doc;
        doc.body.classList.remove(holdClass);
        doc.getElementById(holdClass)?.remove();
        const composer = app.workspace.getLeavesOfType('claudian-view')[0]?.view.getActiveTab?.()?.composer;
        if (composer === undefined) throw new Error('the chat has no active tab');
        const focus: unknown = Reflect.get(composer, 'focus');
        if (typeof focus !== 'function') throw new Error("the chat's input has no focus method");
        Reflect.apply(focus, composer, []);
        return composer.isFocused();
      }, HOLD_CLASS);
      // Checked before the plugin's wait resumes: later, the plugin itself would have put the cursor there.
      expect(focused).toBe(true);
    } finally {
      await releaseChatInput();
    }
    await settled();
    expect((await observe()).focus).toBe('chat-input');
    await runCommand(TOGGLE_INPUT_FOCUS);
    await until((o) => o.focus === 'note', "Claudian's focus toggle returns to the note");
  });
});

// Last in the file: each test leaves Obsidian started without Claudian, then turns Claudian on.
describe('Claudian turned on by hand after Obsidian started', function () {
  beforeEach(async function () {
    await resetWorkspace();
  });

  // A test that fails before turning Claudian on would leave it off for the next one.
  afterEach(async function () {
    await enablePlugin(CLAUDIAN);
  });

  for (const zen of [true, false]) {
    it(`loads with zen saved ${zen ? 'on' : 'off'} and a chat in a collapsed sidebar, ${cameBack(zen)}`, async function () {
      if (!zen) await resetPluginData();
      await createChatInRightSidebar();
      await restartObsidian({ plugins: [PROBE, SUBJECT.id] });
      const restarted = await observe();
      if (restarted.chatPlace !== 'right' || !restarted.rightCollapsed) {
        throw new Error('the chat leaf did not survive the restart in its collapsed sidebar, so no box could show');
      }
      await writeZenSettingFile(zen);
      await resetBoxPaints();
      await enablePlugin(CLAUDIAN);
      await expectLoadedWithoutBox(zen);
    });
  }
});
