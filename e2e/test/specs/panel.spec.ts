// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Tristan Hoellinger

import { browser, expect } from '@wdio/globals';

import {
  box,
  boxPaints,
  checkEveryTest,
  createChatInRightSidebar,
  expectFocusedWindow,
  expectNoOwnNotices,
  expectStartupRecord,
  focusFileExplorer,
  HOLD_CLASS,
  holdChatInput,
  LATE_MS,
  panel,
  readZenSetting,
  releaseChatInput,
  resetWorkspace,
  restartWithZenSaved,
  runCommand,
  settled,
  setZenSetting,
  SUBJECT,
  TOGGLE_INPUT_FOCUS,
  toggleSidebarByHand,
  until,
} from '../support/page';

checkEveryTest();

for (const zen of [true, false]) {
  describe(`The panel command, with zen saved ${zen ? 'on' : 'off'} when the plugin started,`, function () {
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

    it('creates the chat on first use, shows it, and puts the cursor in its input', async function () {
      await panel();
      await settled();
      const observed = await until(
        (o) => o.chatPlace === 'right' && o.chatVisible && o.focus === 'chat-input',
        'the new chat is shown with the cursor in its input',
      );
      expect(observed.chatCount).toBe(1);
      expect(observed.boxShown).toBe(false);
    });

    it("leaves Claudian's focus toggle a way back to the note", async function () {
      await panel();
      await settled();
      await until((o) => o.focus === 'chat-input', 'the cursor is in the chat input');
      await runCommand(TOGGLE_INPUT_FOCUS);
      await until((o) => o.focus === 'note', 'the cursor is back in the note');
    });

    it('waits for an input Claudian builds late, then leaves the cursor in it with a way back to the note', async function () {
      await holdChatInput();
      try {
        // A timer in the page releases the input, so that the delay owes nothing to the harness's round trips.
        await browser.executeObsidian(
          ({ app }, late) => {
            const doc = app.workspace.containerEl.doc;
            app.workspace.containerEl.win.setTimeout(() => {
              doc.body.classList.remove(late.holdClass);
              doc.getElementById(late.holdClass)?.remove();
            }, late.delay);
            if (!app.commands.executeCommandById(late.command)) throw new Error(`${late.command} did not run`);
          },
          { holdClass: HOLD_CLASS, delay: LATE_MS, command: SUBJECT.panel },
        );
        await settled();
        await until(
          (o) => o.chatVisible && o.focus === 'chat-input',
          'the chat is shown with the cursor in its input once the input is built',
        );
      } finally {
        await releaseChatInput();
      }
      await runCommand(TOGGLE_INPUT_FOCUS);
      await until((o) => o.focus === 'note', "Claudian's focus toggle returns the cursor to the note");
    });

    it('waits for a chat Claudian opens late, then leaves the cursor in its input with a way back to the note', async function () {
      await browser.executeObsidian(({ app }, delay) => {
        const { workspace } = app;
        const getRightLeaf = workspace.getRightLeaf.bind(workspace);
        // Own properties shadow Obsidian's methods, which stay untouched: the one on the leaf deletes itself once run.
        Reflect.set(workspace, 'getRightLeaf', (split: boolean) => {
          const leaf = getRightLeaf(split);
          if (leaf) {
            const setViewState = leaf.setViewState.bind(leaf);
            Reflect.set(leaf, 'setViewState', async (viewState: Parameters<typeof setViewState>[0]) => {
              await new Promise<void>((resolve) => {
                workspace.containerEl.win.setTimeout(resolve, delay);
              });
              Reflect.deleteProperty(leaf, 'setViewState');
              await setViewState(viewState);
            });
          }
          return leaf;
        });
      }, LATE_MS);
      try {
        await panel();
        await settled();
        await until(
          (o) => o.chatPlace === 'right' && o.chatVisible && o.focus === 'chat-input',
          'the chat is shown with the cursor in its input once it is open',
        );
      } finally {
        await browser.executeObsidian(({ app }) => {
          Reflect.deleteProperty(app.workspace, 'getRightLeaf');
        });
      }
      await runCommand(TOGGLE_INPUT_FOCUS);
      await until((o) => o.focus === 'note', "Claudian's focus toggle returns the cursor to the note");
    });

    it('collapses the sidebar of a shown panel and puts the cursor back in the note', async function () {
      await panel();
      await settled();
      await until((o) => o.chatVisible && o.focus === 'chat-input', 'the panel is shown');
      await panel();
      await settled();
      const observed = await until(
        (o) => o.rightCollapsed && o.focus === 'note',
        'the sidebar is collapsed, the cursor in the note',
      );
      expect(observed.boxShown).toBe(false);
      expect(observed.zenSetting).toBe(false);
      expect(await boxPaints()).toBe(0);
    });

    it("collapses only the chat's sidebar when the cursor is in the file explorer, and puts the cursor in the note", async function () {
      await panel();
      await settled();
      await until((o) => o.chatVisible && o.focus === 'chat-input', 'the panel is shown');
      await focusFileExplorer();
      await until(
        (o) => o.focus === 'elsewhere' && !o.leftCollapsed && o.chatVisible,
        'the file explorer has the cursor, the chat still shown',
      );
      await panel();
      await settled();
      const observed = await until(
        (o) => o.rightCollapsed && o.focus === 'note',
        'the sidebar is collapsed, the cursor in the note',
      );
      expect(observed.leftCollapsed).toBe(false);
    });

    it('collapses a sidebar shared with other tabs instead of switching to one of them', async function () {
      await browser.executeObsidian(async ({ app }) => {
        const sibling = app.workspace.getRightLeaf(false);
        if (!sibling) throw new Error('no right sidebar leaf');
        await sibling.setViewState({ type: 'empty' });
      });
      await panel();
      await settled();
      await until((o) => o.chatVisible && o.focus === 'chat-input', 'the panel is shown');
      await panel();
      await settled();
      await until((o) => o.rightCollapsed && o.focus === 'note', 'the sidebar is collapsed, the cursor in the note');
      await toggleSidebarByHand('right');
      await settled();
      await until((o) => o.chatVisible, 'reopened by hand, the sidebar still shows the chat');
    });

    it('reveals a chat that sits behind another tab of an expanded sidebar', async function () {
      await createChatInRightSidebar();
      await browser.executeObsidian(async ({ app }) => {
        const sibling = app.workspace.getRightLeaf(false);
        if (!sibling) throw new Error('no right sidebar leaf');
        await sibling.setViewState({ type: 'empty' });
        await app.workspace.revealLeaf(sibling);
      });
      await until((o) => !o.rightCollapsed && !o.chatVisible, 'the chat is behind another tab');
      await panel();
      await settled();
      await until(
        (o) => o.chatVisible && o.focus === 'chat-input',
        'the chat is in front with the cursor in its input',
      );
    });

    it('turns a shown floating box off and shows the chat in its sidebar instead', async function () {
      await box();
      await settled();
      await until((o) => o.boxShown && o.focus === 'box-input', 'the box is shown');
      await panel();
      await settled();
      const observed = await until(
        (o) => !o.boxShown && o.chatVisible && o.focus === 'chat-input',
        'the panel replaces the box',
      );
      expect(observed.zenSetting).toBe(false);
      expect(await readZenSetting()).toBe(false);
    });

    it('never paints a floating box while hiding the panel with zen turned on behind its back', async function () {
      await panel();
      await settled();
      await until((o) => o.chatVisible && o.focus === 'chat-input', 'the panel is shown');
      await setZenSetting(true);
      // Claudian shows no box for a chat in an expanded sidebar, so zen stays on until the next command.
      await until((o) => o.zenSetting === true, 'zen is on, unnoticed by the plugin');
      await panel();
      await settled();
      const observed = await until(
        (o) => o.rightCollapsed && o.focus === 'note',
        'the sidebar is collapsed, the cursor in the note',
      );
      expect(observed.boxShown).toBe(false);
      expect(observed.zenSetting).toBe(false);
      expect(await boxPaints()).toBe(0);
      expect(await readZenSetting()).toBe(false);
    });

    it('leaves the chat shown with the cursor in its input, and no box or notice, when run just before and after a box command', async function () {
      await panel();
      await box();
      await panel();
      await settled();
      const observed = await until(
        (o) => o.chatVisible && o.focus === 'chat-input',
        'the chat is shown with the cursor in its input',
      );
      expect(observed.chatCount).toBe(1);
      expect(observed.boxShown).toBe(false);
      expect(observed.zenSetting).toBe(false);
      await expectNoOwnNotices();
    });
  });
}
