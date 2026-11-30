// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Tristan Hoellinger

import { browser, expect } from '@wdio/globals';

import {
  box,
  boxAttachments,
  boxPaints,
  checkEveryTest,
  createChatInRightSidebar,
  expectFocusedWindow,
  expectNever,
  expectNotices,
  expectStartupRecord,
  holdSettingsWrites,
  LATE_MS,
  observe,
  openChatInPopout,
  panel,
  readPluginData,
  readSettingsText,
  readZenSetting,
  releaseSettingsWrites,
  resetBoxPaints,
  resetWorkspace,
  restartWithChatInCollapsedSidebar,
  restartWithZenSaved,
  runCommand,
  setPlacement,
  settingsModified,
  settled,
  TOGGLE_CHAT_VIEW,
  TOGGLE_INPUT_FOCUS,
  toggleSidebarByHand,
  until,
} from '../support/page';

checkEveryTest();

/** Resolves at the main window's next frame, once the probe has counted every box attached before it. */
async function nextFrame(): Promise<void> {
  await browser.executeObsidian(async ({ app }) => {
    await new Promise<void>((resolve) => {
      app.workspace.containerEl.win.requestAnimationFrame(() => {
        resolve();
      });
    });
  });
}

/** Whether Claudian has restored the chat's tab, which its zen mode needs before it can show the box. */
async function chatTabRestored(): Promise<boolean> {
  return browser.executeObsidian(
    ({ app }) => (app.workspace.getLeavesOfType('claudian-view')[0]?.view.getActiveTab?.() ?? null) !== null,
  );
}

async function openChatInMainArea(): Promise<void> {
  await browser.executeObsidian(async ({ app }) => {
    await app.workspace.getLeaf('tab').setViewState({ type: 'claudian-view', active: true });
  });
  await until((o) => o.chatPlace === 'main', 'the chat is in the main area');
}

/** Where Claudian shows no floating box for a chat, and how a test opens the chat there. */
const OUTSIDE_SIDEBARS = [
  { where: 'in the main area', open: openChatInMainArea },
  { where: 'in a pop-out window', open: openChatInPopout },
];

for (const zen of [true, false]) {
  describe(`The box command, with zen saved ${zen ? 'on' : 'off'} when the plugin started,`, function () {
    before(async function () {
      await restartWithZenSaved(zen);
    });
    beforeEach(async function () {
      await resetWorkspace();
      await expectFocusedWindow();
    });

    it(
      zen
        ? 'starts from zen turned off at startup, with the value saved before recorded as the original'
        : 'starts from zen off at startup and no record, since the plugin wrote nothing',
      async function () {
        await expectStartupRecord(zen);
      },
    );

    it('creates the chat on first use, collapses its sidebar, and shows the box with the cursor in its input', async function () {
      await box();
      await settled();
      const observed = await until(
        (o) => o.boxShown && o.focus === 'box-input',
        'the box is shown with the cursor in its input',
      );
      expect(observed.rightCollapsed).toBe(true);
      expect(observed.zenSetting).toBe(true);
    });

    it("leaves Claudian's focus toggle a way back to the note", async function () {
      await box();
      await settled();
      await until((o) => o.focus === 'box-input', 'the cursor is in the box input');
      await runCommand(TOGGLE_INPUT_FOCUS);
      await until((o) => o.focus === 'note', 'the cursor is back in the note');
    });

    it('turns a shown box off, saves zen off, and puts the cursor back in the note', async function () {
      await box();
      await settled();
      await until((o) => o.boxShown && o.focus === 'box-input', 'the box is shown');
      await box();
      await settled();
      await until((o) => !o.boxShown && o.focus === 'note', 'the box is gone, the cursor in the note');
      expect(await readZenSetting()).toBe(false);
    });

    it('records the zen setting it found before its first write, and the last value it wrote', async function () {
      await box();
      await settled();
      await until((o) => o.boxShown && o.focus === 'box-input', 'the box is shown');
      expect(await readPluginData()).toEqual({ originalZen: zen, lastZen: true });
      await box();
      await settled();
      await until((o) => !o.boxShown && o.focus === 'note', 'the box is gone');
      expect(await readPluginData()).toEqual({ originalZen: zen, lastZen: false });
    });

    it('turns the panel into the box', async function () {
      await panel();
      await settled();
      await until((o) => o.chatVisible && o.focus === 'chat-input', 'the panel is shown');
      await box();
      await settled();
      const observed = await until((o) => o.boxShown && o.focus === 'box-input', 'the box replaces the panel');
      expect(observed.rightCollapsed).toBe(true);
    });

    it('clears a temporary hide Claudian left and shows the box', async function () {
      await box();
      await settled();
      await until((o) => o.boxShown && o.focus === 'box-input', 'the box is shown');
      await runCommand(TOGGLE_CHAT_VIEW);
      await until(
        (o) => !o.boxShown && o.zenSetting === false,
        "Claudian's Toggle chat view hides the box, and the plugin turns zen off",
      );
      await box();
      await settled();
      await until((o) => o.boxShown && o.focus === 'box-input', 'the box is back with the cursor in its input');
    });

    it('keeps the box away when the sidebar is collapsed by hand after the box went away', async function () {
      await createChatInRightSidebar();
      await box();
      await settled();
      await until((o) => o.boxShown && o.focus === 'box-input', 'the box is shown');
      await toggleSidebarByHand('right');
      await until(
        (o) => !o.boxShown && !o.rightCollapsed && o.zenSetting === false,
        'expanding the sidebar by hand takes the box away, and the plugin turns zen off',
      );
      await resetBoxPaints();
      await toggleSidebarByHand('right');
      await until((o) => o.rightCollapsed, 'the sidebar is collapsed by hand');
      await expectNever((o) => o.boxShown, 'a floating box is shown');
      expect(await boxPaints()).toBe(0);
      expect(await readZenSetting()).toBe(false);
    });

    it("keeps the box away when Claudian's Toggle chat view is pressed again after hiding it", async function () {
      await createChatInRightSidebar();
      await box();
      await settled();
      await until((o) => o.boxShown && o.focus === 'box-input', 'the box is shown');
      await runCommand(TOGGLE_CHAT_VIEW);
      await until((o) => !o.boxShown, "Claudian's Toggle chat view hides the box");
      // The plugin's zen-off write lands before the second press.
      await settled();
      expect((await observe()).zenSetting).toBe(false);
      await resetBoxPaints();
      await runCommand(TOGGLE_CHAT_VIEW);
      await until(
        (o) => o.chatPlace === 'right' && o.chatVisible,
        'Toggle chat view reveals the chat in its sidebar, as with zen off',
      );
      await expectNever((o) => o.boxShown, 'a floating box is shown');
      expect(await boxPaints()).toBe(0);
    });

    it("keeps the box away when Claudian's Toggle chat view is pressed again before zen is turned off", async function () {
      await createChatInRightSidebar();
      await box();
      await settled();
      await until((o) => o.boxShown && o.focus === 'box-input', 'the box is shown');
      try {
        await holdSettingsWrites();
        await runCommand(TOGGLE_CHAT_VIEW);
        await until((o) => !o.boxShown, "Claudian's Toggle chat view hides the box");
        await resetBoxPaints();
        await runCommand(TOGGLE_CHAT_VIEW);
        // With zen still on, the second press brings the box back, and the plugin takes it down unpainted.
        await browser.waitUntil(async () => (await boxAttachments()) >= 1, {
          timeoutMsg: "Toggle chat view brings Claudian's box back while zen is on",
        });
        await nextFrame();
        expect(await boxPaints()).toBe(0);
        const held = await observe();
        expect(held.zenSetting).toBe(true);
        expect(held.boxShown).toBe(false);
      } finally {
        await releaseSettingsWrites();
      }
      await settled();
      expect((await observe()).zenSetting).toBe(false);
      await expectNever((o) => o.boxShown, 'a floating box is shown');
      expect(await readZenSetting()).toBe(false);
      expect(await boxPaints()).toBe(0);
    });

    it('turns zen off once the chat under its box is closed, so that a new chat in a collapsed sidebar gets no box', async function () {
      await createChatInRightSidebar();
      await box();
      await settled();
      await until((o) => o.boxShown && o.focus === 'box-input', 'the box is shown');
      await browser.executeObsidian(({ app }) => {
        const chat = app.workspace.getLeavesOfType('claudian-view')[0];
        if (!chat) throw new Error('no chat');
        chat.detach();
      });
      await until(
        (o) => o.chatCount === 0 && !o.boxShown && o.zenSetting === false,
        'the box went with its chat, and the plugin turned zen off',
      );
      await settled();
      expect(await readZenSetting()).toBe(false);
      expect(await readPluginData()).toEqual({ originalZen: zen, lastZen: false });
      await resetBoxPaints();
      await createChatInRightSidebar();
      await until((o) => o.chatPlace === 'right' && o.rightCollapsed, 'a new chat is in the collapsed right sidebar');
      await browser.waitUntil(chatTabRestored, { timeoutMsg: "Claudian has not restored the new chat's tab" });
      await expectNever((o) => o.boxShown, 'a floating box is shown');
      // The plugin would take an unasked box down before it is painted; the probe counts it all the same.
      expect(await boxAttachments()).toBe(0);
      expect(await boxPaints()).toBe(0);
      expect((await observe()).zenSetting).toBe(false);
      expect(await readZenSetting()).toBe(false);
    });

    for (const { where, open } of OUTSIDE_SIDEBARS) {
      it(`explains that a chat ${where} cannot become a box, and writes nothing`, async function () {
        await open();
        await settled();
        const saved = await readSettingsText();
        const modified = await settingsModified();
        const data = await readPluginData();
        await box();
        await expectNotices('The chat is outside the sidebars', 1);
        expect(await readSettingsText()).toBe(saved);
        expect(await settingsModified()).toBe(modified);
        expect(await readPluginData()).toEqual(data);
        await expectNever((o) => o.boxShown, 'a floating box is shown');
      });
    }

    it('explains that Claudian opens new chats in the main area, creates none, and writes nothing', async function () {
      await setPlacement('main-tab');
      try {
        await settled();
        const saved = await readSettingsText();
        const modified = await settingsModified();
        const data = await readPluginData();
        await box();
        await expectNotices('Claudian opens new chats in the main area', 1);
        expect(await readSettingsText()).toBe(saved);
        expect(await settingsModified()).toBe(modified);
        expect(await readPluginData()).toEqual(data);
        await expectNever((o) => o.chatCount > 0, 'a chat is created');
      } finally {
        await setPlacement('right-sidebar');
      }
    });

    // Last: this restart saves zen off in both halves, since with zen saved on Claudian may load the chat first, so
    // a test after it would not run from the start the describe names.
    it('after a restart with zen saved off, waits for a chat Obsidian loads late, then shows the box with the cursor in its input and a way back to the note', async function () {
      await restartWithChatInCollapsedSidebar(false);
      await browser.executeObsidian(({ app }, delay) => {
        const leaf = app.workspace.getLeavesOfType('claudian-view')[0];
        if (!leaf?.isDeferred) throw new Error('no deferred chat');
        const load = leaf.loadIfDeferred.bind(leaf);
        // The plugin and Claudian's zen mode both load a deferred chat through this method, so the delay holds the
        // box back whichever loads it. An own property shadows Obsidian's method until it deletes itself.
        Reflect.set(leaf, 'loadIfDeferred', async () => {
          await new Promise<void>((resolve) => {
            app.workspace.containerEl.win.setTimeout(resolve, delay);
          });
          Reflect.deleteProperty(leaf, 'loadIfDeferred');
          await load();
        });
      }, LATE_MS);
      try {
        await box();
        await settled();
        await until(
          (o) => o.boxShown && !o.chatDeferred && o.rightCollapsed && o.focus === 'box-input',
          'the chat is loaded and shown as the box with the cursor in its input',
        );
      } finally {
        await browser.executeObsidian(({ app }) => {
          const leaf = app.workspace.getLeavesOfType('claudian-view')[0];
          if (leaf) Reflect.deleteProperty(leaf, 'loadIfDeferred');
        });
      }
      await runCommand(TOGGLE_INPUT_FOCUS);
      await until((o) => o.focus === 'note', "Claudian's focus toggle returns the cursor to the note");
    });
  });
}
