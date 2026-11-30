// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Tristan Hoellinger

// The chat and the note away from the right sidebar and the main window.

import { browser, expect } from '@wdio/globals';
import type { WorkspaceLeaf } from 'obsidian';

import {
  box,
  boxPaints,
  bringToFront,
  checkEveryTest,
  createChatInLeftSidebar,
  createChatInRightSidebar,
  dropTeardownReports,
  dualPaneLayout,
  expectFocusedWindow,
  expectNever,
  expectNotices,
  expectNoUncaughtErrors,
  expectStartupRecord,
  focusFileExplorer,
  holdSettingsWrites,
  observe,
  openChatInPopout,
  openNoteInPopout,
  panel,
  readSettingsText,
  readZenSetting,
  recordSettingsNotices,
  releaseSettingsWrites,
  resetBoxPaints,
  resetWorkspace,
  restartWithChatInCollapsedSidebar,
  restartWithZenSaved,
  runCommand,
  setPlacement,
  settingsModified,
  settled,
  setZenSetting,
  TOGGLE_INPUT_FOCUS,
  toggleSidebarByHand,
  triggerLayoutChange,
  until,
} from '../support/page';

checkEveryTest();

/** A placement no Claudian release offers, which the plugin cannot open a chat at. */
const UNKNOWN_PLACEMENT = 'bottom-panel';

/** How long the cursor is watched after a command: Obsidian re-activates a leaf 100 ms after a window takes focus. */
const REFOCUS_WINDOW_MS = 1000;

/** Whether the chat is a tab of the file explorer's tab group, of which a sidebar shows one tab at a time. */
async function chatSharesExplorerGroup(): Promise<boolean> {
  return browser.executeObsidian(({ app }) => {
    const chat = app.workspace.getLeavesOfType('claudian-view')[0];
    const explorer = app.workspace.getLeavesOfType('file-explorer')[0];
    if (!chat || !explorer) return false;
    return chat.parent === explorer.parent;
  });
}

/** Whether the note of the main window takes room on screen. */
async function noteOnScreen(): Promise<boolean> {
  return browser.executeObsidian(({ app }) => {
    const el = app.workspace.getLeavesOfType('markdown')[0]?.view.containerEl;
    return el?.isShown() === true && el.getBoundingClientRect().width > 0;
  });
}

/** Gives the main window's note the cursor back, with the chat beside it. */
async function focusNoteBesideChat(): Promise<void> {
  await browser.executeObsidian(({ app }) => {
    const note = app.workspace.getLeavesOfType('markdown')[0];
    if (!note) throw new Error('no note');
    app.workspace.setActiveLeaf(note, { focus: true });
  });
  await until(
    (o) => o.chatPlace === 'main' && o.chatVisible && o.focus === 'note' && o.noteWindow === 'main',
    'the chat is beside the note, which has the cursor',
  );
  await expectFocusedWindow();
}

/** Opens a chat in a split beside the note, then gives the note the cursor back. */
async function openChatInSplit(): Promise<void> {
  await browser.executeObsidian(async ({ app }) => {
    await app.workspace.getLeaf('split').setViewState({ type: 'claudian-view', active: false });
  });
  // The commands under test start from a chat whose input Claudian has built.
  await browser.waitUntil(
    async () =>
      browser.executeObsidian(({ app }) => {
        const leaves = app.workspace.getLeavesOfType('claudian-view');
        return leaves.some((leaf) => leaf.view.getActiveTab?.()?.composer?.isVisible() === true);
      }),
    { timeoutMsg: 'the chat in the split has its input' },
  );
  await focusNoteBesideChat();
}

/**
 * Opens a chat below the note, as wide as the main area and so in Claudian's dual-pane layout, then gives the note
 * the cursor back once Claudian has focused the chat's input by itself, as that layout does when a view opens.
 */
async function openWideChatBelowNote(): Promise<void> {
  await browser.executeObsidian(async ({ app }) => {
    await app.workspace.getLeaf('split', 'horizontal').setViewState({ type: 'claudian-view', active: false });
  });
  await until(
    (o) => o.chatPlace === 'main' && o.chatVisible && o.focus === 'chat-input',
    'Claudian has focused the input of the chat below the note by itself',
  );
  if (!(await dualPaneLayout()).marked) throw new Error('Claudian shows the chat below the note without its two panes');
  await focusNoteBesideChat();
}

/** Claudian's dual-pane layout setting, which a test changes for a while. */
async function dualPane(): Promise<boolean> {
  return browser.executeObsidian(({ app }) => {
    const claudian = app.plugins.getPlugin('realclaudian');
    const enabled: unknown = claudian?.settings ? Reflect.get(claudian.settings, 'enableDualPane') : undefined;
    if (typeof enabled !== 'boolean') {
      const version = claudian?.manifest.version ?? 'absent';
      throw new Error(`Claudian ${version} lacks settings.enableDualPane, which this spec sets`);
    }
    return enabled;
  });
}

async function setDualPane(enabled: boolean): Promise<void> {
  await browser.executeObsidian(async ({ app }, wanted) => {
    const claudian = app.plugins.getPlugin('realclaudian');
    if (!claudian?.settingsCoordinator) throw new Error('Claudian has no settings coordinator');
    await claudian.settingsCoordinator.mutate((draft) => {
      Reflect.set(draft, 'enableDualPane', wanted);
    });
  }, enabled);
}

/** Opens Other.md in a tab after Note.md's and gives it the cursor, which makes it the more recent of two notes. */
async function openOtherNote(): Promise<void> {
  await browser.executeObsidian(async ({ app }) => {
    const file = app.vault.getFileByPath('Other.md');
    if (!file) throw new Error('the vault has no Other.md');
    const leaf = app.workspace.getLeaf('tab');
    await leaf.openFile(file);
    app.workspace.setActiveLeaf(leaf, { focus: true });
  });
  await until(
    (o) => o.focus === 'note' && o.noteWindow === 'main' && o.noteFile === 'Other.md' && o.mainWindowFocused,
    'the cursor is in Other.md',
  );
}

async function closeOtherNote(): Promise<void> {
  await browser.executeObsidian(({ app, obsidian }) => {
    for (const leaf of app.workspace.getLeavesOfType('markdown')) {
      if (leaf.view instanceof obsidian.MarkdownView && leaf.view.file?.path === 'Other.md') leaf.detach();
    }
  });
}

/** Leaves only chats outside the sidebars: opens one in the main area and closes every other tab there. */
async function leaveOnlyAChatInMainArea(): Promise<void> {
  await browser.executeObsidian(async ({ app }) => {
    const { workspace } = app;
    await workspace.getLeaf('tab').setViewState({ type: 'claudian-view', active: true });
    const others: WorkspaceLeaf[] = [];
    workspace.iterateRootLeaves((leaf) => {
      if (leaf.view.getViewType() !== 'claudian-view') others.push(leaf);
    });
    for (const leaf of others) leaf.detach();
  });
  await until((o) => o.chatCount > 0 && o.noteWindow === null, 'only a chat is left outside the sidebars');
}

/** Opens the note again in a tab of its own, for the tests that follow. */
async function reopenNote(): Promise<void> {
  await browser.executeObsidian(async ({ app }) => {
    const file = app.vault.getFileByPath('Note.md');
    if (!file) throw new Error('the vault has no Note.md');
    await app.workspace.getLeaf('tab').openFile(file);
  });
}

/**
 * Opens Obsidian's settings, in a window of their own, and waits until that window has the keyboard: a window the
 * system reports focused, with its document focused, while no workspace window is.
 */
async function openSettings(): Promise<void> {
  await browser.executeObsidian(({ app }) => {
    app.setting.open();
    // Obsidian opens the settings window before open returns, so the probe hears it from its first layout.
    const ignore: unknown = Reflect.get(app.workspace.containerEl.win, 'e2eIgnoreResizeLoops');
    if (typeof ignore !== 'function') throw new Error('the probe ignores no ResizeObserver loops');
    const { win } = app.setting.modalEl;
    if (win !== app.workspace.containerEl.win) Reflect.apply(ignore, undefined, [win]);
  });
  await browser.waitUntil(
    async () =>
      browser.executeObsidian(({ app }) => {
        const { modalEl } = app.setting;
        const main = app.workspace.containerEl;
        const windows = new Set<Window>([main.win]);
        app.workspace.iterateAllLeaves((leaf) => windows.add(leaf.view.containerEl.win));
        const workspaceFocused = [...windows].some((win) => win.electronWindow?.isFocused() === true);
        return (
          modalEl.doc !== main.doc &&
          modalEl.win.electronWindow?.isFocused() === true &&
          modalEl.doc.hasFocus() &&
          !workspaceFocused
        );
      }),
    { timeoutMsg: 'the settings window has not taken the keyboard' },
  );
}

/**
 * Closes Obsidian's settings, with the log judged first: tearing their window down then logs reports of Obsidian's
 * own, which are dropped on the installers known for them and fail the test on any other. The plugin attaches to no
 * window but the workspace's.
 */
async function closeSettings(): Promise<void> {
  await expectNoUncaughtErrors();
  await browser.executeObsidian(({ app }) => {
    app.setting.close();
  });
  await dropTeardownReports('the settings window closed');
}

/** The notice the plugin gives for a placement it does not know, as the running Claudian names its version. */
async function unknownPlacementText(placement: string): Promise<string> {
  const version = await browser.executeObsidian(
    ({ app }) => app.plugins.getPlugin('realclaudian')?.manifest.version ?? 'absent',
  );
  return `Claudian ${version} opens new chats at "${placement}", which Chat panel toggle does not know.`;
}

/** Claudian's live placement, whatever its value. */
async function livePlacement(): Promise<unknown> {
  return browser.executeObsidian(({ app }) => {
    const settings = app.plugins.getPlugin('realclaudian')?.settings;
    return settings ? Reflect.get(settings, 'chatViewPlacement') : undefined;
  });
}

/** Sets Claudian's live placement, unsaved, and returns the value it replaced. */
async function setLivePlacement(placement: unknown): Promise<unknown> {
  return browser.executeObsidian(({ app }, wanted) => {
    const settings = app.plugins.getPlugin('realclaudian')?.settings;
    if (!settings) throw new Error('Claudian has no settings');
    const previous: unknown = Reflect.get(settings, 'chatViewPlacement');
    if (!Reflect.set(settings, 'chatViewPlacement', wanted)) throw new Error("Claudian's settings refuse the change");
    return previous;
  }, placement);
}

/**
 * How a chat that starts in the collapsed sidebar gets loaded: by the command, unless Claudian, with zen saved on,
 * loaded it before the plugin turned zen off.
 */
const loaded = (zen: boolean): string => (zen ? 'loaded if Claudian had not loaded it' : 'loaded');

for (const zen of [true, false]) {
  describe(`With zen saved ${zen ? 'on' : 'off'} when the plugin started,`, function () {
    before(async function () {
      await restartWithZenSaved(zen);
    });

    if (zen) {
      it('the plugin records that zen was on before its write turned it off', async function () {
        await expectStartupRecord(zen);
      });
    }

    describe('a chat in the left sidebar', function () {
      before(async function () {
        await setPlacement('left-sidebar');
      });
      after(async function () {
        await setPlacement('right-sidebar');
      });
      beforeEach(async function () {
        await resetWorkspace();
        await expectFocusedWindow();
      });

      it('is created there on first use and given the cursor', async function () {
        await panel();
        await settled();
        const observed = await until(
          (o) => o.chatPlace === 'left' && o.chatVisible && o.focus === 'chat-input',
          'the chat is shown in the left sidebar with the cursor in its input',
        );
        expect(observed.chatCount).toBe(1);
      });

      it('is hidden by collapsing the left sidebar, with the cursor back in the note', async function () {
        await panel();
        await settled();
        await until((o) => o.chatVisible && o.focus === 'chat-input', 'the panel is shown');
        await panel();
        await settled();
        const observed = await until(
          (o) => o.leftCollapsed && o.focus === 'note',
          'the left sidebar is collapsed, the cursor in the note',
        );
        expect(observed.chatPlace).toBe('left');
        expect(observed.boxShown).toBe(false);
      });

      it('is still in front of the file explorer when the left sidebar is reopened by hand after the panel command hid it', async function () {
        await panel();
        await settled();
        await until((o) => o.chatVisible && o.focus === 'chat-input', 'the panel is shown');
        expect(await chatSharesExplorerGroup()).toBe(true);
        await panel();
        await settled();
        await until(
          (o) => o.leftCollapsed && o.focus === 'note',
          'the left sidebar is collapsed, the cursor in the note',
        );
        await toggleSidebarByHand('left');
        await settled();
        await until((o) => !o.leftCollapsed && o.chatVisible, 'reopened by hand, the left sidebar shows the chat');
      });

      it("leaves Claudian's focus toggle a way back to the note", async function () {
        await panel();
        await settled();
        await until((o) => o.chatPlace === 'left' && o.focus === 'chat-input', 'the cursor is in the chat input');
        await runCommand(TOGGLE_INPUT_FOCUS);
        await until((o) => o.focus === 'note' && o.noteWindow === 'main', 'the cursor is back in the note');
      });

      it('gives the cursor back to the more recent of two notes in the main area, after the panel and after the box', async function () {
        await openOtherNote();
        try {
          await panel();
          await settled();
          await until((o) => o.chatVisible && o.focus === 'chat-input', 'the panel is shown');
          await panel();
          await settled();
          await until(
            (o) => o.leftCollapsed && o.focus === 'note' && o.noteFile === 'Other.md',
            'the left sidebar is collapsed, the cursor back in Other.md',
          );
          await box();
          await settled();
          await until((o) => o.boxShown && o.focus === 'box-input', 'the box is shown');
          await box();
          await settled();
          await until(
            (o) => !o.boxShown && o.focus === 'note' && o.noteFile === 'Other.md',
            'the box is gone, the cursor back in Other.md',
          );
        } finally {
          await closeOtherNote();
        }
      });

      it('becomes the floating box while the left sidebar is collapsed', async function () {
        await box();
        await settled();
        const observed = await until(
          (o) => o.chatPlace === 'left' && o.leftCollapsed && o.boxShown && o.focus === 'box-input',
          'the box is shown for the chat in the collapsed left sidebar',
        );
        expect(observed.zenSetting).toBe(true);
      });

      it('does not become the floating box again when the left sidebar is collapsed by hand after the box went away', async function () {
        // The chat exists first, so that the test turns only on the box's return.
        await createChatInLeftSidebar();
        await box();
        await settled();
        await until((o) => o.boxShown && o.focus === 'box-input', 'the box is shown');
        await toggleSidebarByHand('left');
        await until(
          (o) => !o.boxShown && !o.leftCollapsed && o.zenSetting === false,
          'expanding the left sidebar by hand takes the box away, and the plugin turns zen off',
        );
        await settled();
        await resetBoxPaints();
        await toggleSidebarByHand('left');
        await until((o) => o.leftCollapsed, 'the left sidebar is collapsed by hand');
        await expectNever((o) => o.boxShown, 'a floating box is shown');
        expect(await boxPaints()).toBe(0);
        expect(await readZenSetting()).toBe(false);
      });
    });

    describe('a chat in the main area', function () {
      before(async function () {
        await setPlacement('main-tab');
      });
      after(async function () {
        await setPlacement('right-sidebar');
      });
      beforeEach(async function () {
        await resetWorkspace();
        await expectFocusedWindow();
      });

      it('is created as a tab on first use and given the cursor', async function () {
        await panel();
        await settled();
        const observed = await until(
          (o) => o.chatPlace === 'main' && o.chatVisible && o.focus === 'chat-input',
          'the chat tab has the cursor',
        );
        expect(observed.chatCount).toBe(1);
      });

      it('cannot be hidden, so the panel command moves the cursor between it and the note', async function () {
        await panel();
        await settled();
        await until((o) => o.focus === 'chat-input', 'the cursor is in the chat');
        await panel();
        await settled();
        await until(
          (o) => o.chatPlace === 'main' && o.focus === 'note' && o.noteWindow === 'main',
          'the cursor is back in the note',
        );
        await panel();
        await settled();
        const observed = await until((o) => o.focus === 'chat-input', 'the cursor is in the chat again');
        expect(observed.chatCount).toBe(1);
      });

      it('gives the cursor back to the more recent of two notes, though the new chat became the active leaf', async function () {
        await openOtherNote();
        try {
          await panel();
          await settled();
          await until(
            (o) => o.chatPlace === 'main' && o.chatActive && o.focus === 'chat-input',
            'the new chat is the active leaf, with the cursor in its input',
          );
          await panel();
          await settled();
          await until(
            (o) => o.focus === 'note' && o.noteWindow === 'main' && o.noteFile === 'Other.md',
            'the cursor is back in Other.md',
          );
        } finally {
          await closeOtherNote();
        }
      });

      describe('beside the note in a split', function () {
        // A chat 600 px wide or more takes Claudian's dual-pane layout, which focuses the chat's input by itself once
        // the view has opened, after the note took the cursor: with that layout off, the note keeps the cursor.
        let dualPaneBefore = true;
        before(async function () {
          dualPaneBefore = await dualPane();
          await setDualPane(false);
        });
        after(async function () {
          await setDualPane(dualPaneBefore);
        });

        it('takes the cursor and gives it back to the note on the panel command, both staying on screen', async function () {
          await openChatInSplit();
          await panel();
          await settled();
          await until((o) => o.chatVisible && o.focus === 'chat-input', 'the cursor is in the chat beside the note');
          expect(await noteOnScreen()).toBe(true);
          await panel();
          await settled();
          const observed = await until(
            (o) => o.chatVisible && o.focus === 'note' && o.noteWindow === 'main',
            'the cursor is back in the note, the chat still beside it',
          );
          expect(observed.chatPlace).toBe('main');
          expect(observed.chatCount).toBe(1);
        });

        it("leaves Claudian's focus toggle a way back to the note", async function () {
          await openChatInSplit();
          await panel();
          await settled();
          await until((o) => o.chatVisible && o.focus === 'chat-input', 'the cursor is in the chat beside the note');
          await runCommand(TOGGLE_INPUT_FOCUS);
          await until(
            (o) => o.chatVisible && o.focus === 'note' && o.noteWindow === 'main',
            "Claudian's focus toggle returns the cursor to the note",
          );
        });

        it("takes the cursor from the file explorer, and leaves Claudian's focus toggle a way back to the note", async function () {
          await openChatInSplit();
          await focusFileExplorer();
          await panel();
          await settled();
          await until((o) => o.chatVisible && o.focus === 'chat-input', 'the cursor is in the chat beside the note');
          await runCommand(TOGGLE_INPUT_FOCUS);
          await until(
            (o) => o.chatVisible && o.focus === 'note' && o.noteWindow === 'main',
            "Claudian's focus toggle returns the cursor to the note, not to the file explorer",
          );
        });
      });

      describe("below the note, as wide as the main area, in Claudian's dual-pane layout", function () {
        it('takes the cursor and gives it back to the note on the panel command, both staying on screen', async function () {
          await openWideChatBelowNote();
          await panel();
          await settled();
          await until((o) => o.chatVisible && o.focus === 'chat-input', 'the cursor is in the chat below the note');
          expect(await noteOnScreen()).toBe(true);
          await panel();
          await settled();
          const observed = await until(
            (o) => o.chatVisible && o.focus === 'note' && o.noteWindow === 'main',
            'the cursor is back in the note, the chat still below it',
          );
          expect(observed.chatPlace).toBe('main');
          expect(observed.chatCount).toBe(1);
        });

        it("leaves Claudian's focus toggle a way back to the note", async function () {
          await openWideChatBelowNote();
          await panel();
          await settled();
          await until((o) => o.chatVisible && o.focus === 'chat-input', 'the cursor is in the chat below the note');
          await runCommand(TOGGLE_INPUT_FOCUS);
          await until(
            (o) => o.chatVisible && o.focus === 'note' && o.noteWindow === 'main',
            "Claudian's focus toggle returns the cursor to the note",
          );
        });
      });
    });

    describe('a chat in a pop-out window', function () {
      beforeEach(async function () {
        await resetWorkspace();
        await expectFocusedWindow();
      });

      it('takes the cursor on the panel command, its window taking the keyboard, and gives it back to the note of the main window on the next', async function () {
        await openChatInPopout();
        await panel();
        await settled();
        await until(
          (o) =>
            o.chatPlace === 'window' &&
            o.focus === 'chat-input' &&
            o.chatWindowFocused &&
            !o.mainWindowFocused &&
            o.focusedWindows === 1,
          'the cursor is in the input of the chat in the pop-out window, which has the keyboard',
        );
        await panel();
        await settled();
        await until(
          (o) => o.focus === 'note' && o.noteWindow === 'main' && o.mainWindowFocused && o.focusedWindows === 1,
          'the cursor is back in the note of the main window, which has the keyboard',
        );
      });
    });

    describe('a note in a pop-out window', function () {
      beforeEach(async function () {
        await resetWorkspace();
        await expectFocusedWindow();
        await createChatInRightSidebar();
        await openNoteInPopout();
      });

      it('gives the cursor to the chat in the main window on the panel command, and gets it back on the next', async function () {
        await panel();
        await settled();
        await until(
          (o) => o.chatVisible && o.focus === 'chat-input' && o.mainWindowFocused && o.focusedWindows === 1,
          'the chat is shown in the main window, which has the keyboard, with the cursor in its input',
        );
        await panel();
        await settled();
        await until(
          (o) =>
            o.rightCollapsed &&
            o.focus === 'note' &&
            o.noteWindow === 'popout' &&
            !o.mainWindowFocused &&
            o.focusedWindows === 1,
          'the sidebar is collapsed, the cursor in the note of the pop-out window, which has the keyboard',
        );
      });

      it('gives the cursor to the floating box in the main window on the box command, and gets it back on the next', async function () {
        await box();
        await settled();
        await until(
          (o) => o.boxShown && o.focus === 'box-input' && o.mainWindowFocused && o.focusedWindows === 1,
          'the box is shown in the main window, which has the keyboard, with the cursor in its input',
        );
        await box();
        await settled();
        const observed = await until(
          (o) =>
            !o.boxShown &&
            o.focus === 'note' &&
            o.noteWindow === 'popout' &&
            !o.mainWindowFocused &&
            o.focusedWindows === 1,
          'the box is gone, the cursor in the note of the pop-out window, which has the keyboard',
        );
        expect(observed.zenSetting).toBe(false);
      });
    });

    describe('a note the person turns to while a background check runs', function () {
      beforeEach(async function () {
        await resetWorkspace();
        await expectFocusedWindow();
      });

      it('becomes the note the commands give the cursor back to', async function () {
        await holdSettingsWrites();
        try {
          // Zen turned on by hand stays on until the plugin's next check, whose write is held here, so that the check
          // is still running when the other note takes the cursor.
          await setZenSetting(true);
          await triggerLayoutChange();
          await openOtherNote();
        } finally {
          await releaseSettingsWrites();
        }
        try {
          await until((o) => o.zenSetting === false, 'the check has turned zen off');
          await panel();
          await settled();
          await until((o) => o.chatVisible && o.focus === 'chat-input', 'the panel is shown');
          await panel();
          await settled();
          await until(
            (o) => o.rightCollapsed && o.focus === 'note' && o.noteFile === 'Other.md',
            'the sidebar is collapsed, the cursor back in Other.md',
          );
        } finally {
          await closeOtherNote();
        }
      });
    });

    describe('with only chats outside the sidebars, and so no note,', function () {
      beforeEach(async function () {
        await resetWorkspace();
        await expectFocusedWindow();
      });

      it('a chat alone in the main area stays, and the panel command says why', async function () {
        await leaveOnlyAChatInMainArea();
        try {
          await panel();
          await expectNotices('no note is open to take the cursor', 1);
          const observed = await observe();
          expect(observed.chatPlace).toBe('main');
          expect(observed.chatVisible).toBe(true);
        } finally {
          await reopenNote();
        }
      });

      it('a sidebar chat is shown with the cursor in its input, then hidden, with no notice', async function () {
        await createChatInRightSidebar();
        await leaveOnlyAChatInMainArea();
        try {
          await panel();
          await settled();
          await until(
            (o) => o.chatPlace === 'right' && o.chatVisible && o.focus === 'chat-input',
            'the sidebar chat is shown with the cursor in its input',
          );
          await panel();
          await settled();
          await until((o) => o.rightCollapsed, 'the sidebar is collapsed');
        } finally {
          await reopenNote();
        }
      });
    });

    describe('with the settings in a window of their own, which takes the keyboard from the workspace,', function () {
      let inWindow: unknown;

      before(async function () {
        inWindow = await browser.executeObsidian(({ app }) => {
          const previous = app.vault.getConfig('settingsPopoutWindow');
          app.vault.setConfig('settingsPopoutWindow', true);
          return previous;
        });
      });
      after(async function () {
        await browser.executeObsidian(({ app }, previous) => {
          app.vault.setConfig('settingsPopoutWindow', previous);
        }, inWindow);
      });
      beforeEach(async function () {
        await resetWorkspace();
        await expectFocusedWindow();
      });

      it('the panel command shows the chat without waiting, and the main window has the cursor in its input once back in front', async function () {
        await createChatInRightSidebar();
        await openSettings();
        try {
          // A notice the command shows lands in the window in front, which closes with the settings.
          await recordSettingsNotices();
          await panel();
          await settled();
          await until((o) => o.chatVisible, 'the panel is shown');
        } finally {
          await closeSettings();
        }
        await bringToFront();
        await until(
          (o) => o.focus === 'chat-input' && o.mainWindowFocused && o.focusedWindows === 1,
          'back in front, the main window has the cursor in the chat input',
        );
      });
    });

    describe('with Claudian opening new chats at a place the plugin does not know,', function () {
      beforeEach(async function () {
        await resetWorkspace();
        await expectFocusedWindow();
      });

      it('each command says so once, creates no chat, and writes nothing', async function () {
        const text = await unknownPlacementText(UNKNOWN_PLACEMENT);
        const saved = await readSettingsText();
        const modified = await settingsModified();
        const placement = await setLivePlacement(UNKNOWN_PLACEMENT);
        try {
          await panel();
          await expectNotices(text, 1);
          await box();
          await expectNotices(text, 1);
          const observed = await observe();
          expect(observed.chatCount).toBe(0);
          expect(observed.zenSetting).toBe(false);
          expect(await readSettingsText()).toBe(saved);
          expect(await settingsModified()).toBe(modified);
        } finally {
          await setLivePlacement(placement);
        }
      });

      it('the background check still takes away a box Claudian shows unasked, and turns zen off', async function () {
        await createChatInRightSidebar();
        await setLivePlacement(UNKNOWN_PLACEMENT);
        try {
          await resetBoxPaints();
          await setZenSetting(true);
          await triggerLayoutChange();
          await until((o) => !o.boxShown && o.zenSetting === false, 'the plugin has taken the box away and zen off');
          await settled();
          expect(await boxPaints()).toBe(0);
          expect(await readZenSetting()).toBe(false);
          // Claudian checks the placement only as it loads its settings: the case under test held throughout.
          expect(await livePlacement()).toBe(UNKNOWN_PLACEMENT);
        } finally {
          // Each zen write saved Claudian's whole settings, the unknown placement included.
          await setPlacement('right-sidebar');
        }
      });
    });

    describe(
      zen
        ? 'a chat in the collapsed right sidebar at startup, which Claudian may load before the plugin turns zen off,'
        : 'a chat Obsidian deferred at startup',
      function () {
        beforeEach(async function () {
          await resetWorkspace();
          await restartWithChatInCollapsedSidebar(zen);
        });

        it(`is ${loaded(zen)}, shown, and given the cursor by the panel command, leaving Claudian's focus toggle a way back to the note`, async function () {
          await panel();
          await settled();
          await until(
            (o) => o.chatVisible && !o.chatDeferred && o.focus === 'chat-input',
            'the chat is loaded and shown with the cursor in its input',
          );
          await runCommand(TOGGLE_INPUT_FOCUS);
          await until(
            (o) => o.focus === 'note' && o.noteWindow === 'main',
            "Claudian's focus toggle returns to the note",
          );
        });

        it(`is ${loaded(zen)} and turned into the floating box by the box command, leaving Claudian's focus toggle a way back to the note`, async function () {
          await box();
          await settled();
          await until(
            (o) => o.boxShown && !o.chatDeferred && o.rightCollapsed && o.focus === 'box-input',
            'the chat is loaded and shown as the box with the cursor in its input',
          );
          await runCommand(TOGGLE_INPUT_FOCUS);
          await until(
            (o) => o.focus === 'note' && o.noteWindow === 'main',
            "Claudian's focus toggle returns to the note",
          );
        });

        it(`is ${loaded(zen)}, shown, and given the cursor by the panel command from a note in a pop-out window, keeps it, and gives it back to that note on the next`, async function () {
          await openNoteInPopout();
          await panel();
          await settled();
          await until(
            (o) =>
              o.chatVisible &&
              !o.chatDeferred &&
              o.focus === 'chat-input' &&
              o.mainWindowFocused &&
              o.focusedWindows === 1,
            'the chat is loaded and shown in the main window, which has the keyboard, with the cursor in its input',
          );
          await expectNever((o) => o.focus !== 'chat-input', 'the cursor left the chat input', REFOCUS_WINDOW_MS);
          await panel();
          await settled();
          await until(
            (o) =>
              o.rightCollapsed &&
              o.focus === 'note' &&
              o.noteWindow === 'popout' &&
              !o.mainWindowFocused &&
              o.focusedWindows === 1,
            'the sidebar is collapsed, the cursor in the note of the pop-out window, which has the keyboard',
          );
        });
      },
    );
  });
}

/** The right sidebar's width on screen, or 0 while an animation of the sidebar that ends is still running. */
async function rightSidebarWidth(): Promise<number> {
  return browser.executeObsidian(({ app }) => {
    const sidebar = app.workspace.containerEl.querySelector(':scope > .mod-right-split');
    if (!sidebar) return 0;
    const running = sidebar.getAnimations().filter((each) => each.playState === 'running');
    const ends = (each: Animation): boolean => Number.isFinite(each.effect?.getComputedTiming().endTime);
    return running.some(ends) ? 0 : sidebar.getBoundingClientRect().width;
  });
}

/** Several frames apart: two equal readings mean Obsidian's sidebar animation has ended. */
const SETTLED_POLL_MS = 100;

/** Expands the right sidebar and returns its width once Obsidian's animation has ended. */
async function expandRightSidebar(): Promise<number> {
  await browser.executeObsidian(({ app }) => {
    app.workspace.rightSplit.expand();
  });
  // Both readings come from the poll, its interval apart: two taken within one frame are equal mid-animation.
  let last = -1;
  let width = -1;
  await browser.waitUntil(
    async () => {
      [last, width] = [width, await rightSidebarWidth()];
      return width > 0 && width === last;
    },
    { interval: SETTLED_POLL_MS, timeoutMsg: 'the right sidebar did not settle at a width' },
  );
  return width;
}

/**
 * Resizes the right sidebar as a person does, by dragging its edge through the Chrome DevTools Protocol, so that
 * Obsidian keeps the size across collapsing, revealing, and restarting; then waits until `holds` accepts the width.
 */
async function dragRightSidebar(to: number, holds: (width: number) => boolean): Promise<void> {
  const width = await expandRightSidebar();
  const edge = await browser.executeObsidian(({ app }) => {
    const handle = app.workspace.containerEl.querySelector(':scope > .mod-right-split > .workspace-leaf-resize-handle');
    if (!handle) return null;
    const rect = handle.getBoundingClientRect();
    return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
  });
  if (!edge) throw new Error("Obsidian's right sidebar shows no edge to drag");
  const x = edge.x - (to - width);
  const mouse = (type: string, at: number, buttons: number): Promise<unknown> =>
    browser.sendCommandAndGetResult('Input.dispatchMouseEvent', {
      type,
      x: at,
      y: edge.y,
      button: 'left',
      buttons,
      clickCount: 1,
    });
  await mouse('mousePressed', edge.x, 1);
  await mouse('mouseMoved', (edge.x + x) / 2, 1);
  await mouse('mouseMoved', x, 1);
  await mouse('mouseReleased', x, 0);
  await browser.waitUntil(async () => holds(await rightSidebarWidth()), {
    timeoutMsg: `the right sidebar did not take a width near ${String(to)} px`,
  });
}

/** Whether Claudian has finished its dual-pane layout for the chat: the layout's class, and its preview as the tab. */
async function chatLaidOutWide(): Promise<boolean> {
  const { marked, preview } = await dualPaneLayout();
  return marked && preview;
}

/**
 * The width the drag aims for: past the 600 px Claudian's dual-pane layout needs, with room for the sidebar's frame.
 */
const WIDE_SIDEBAR_PX = 680;
/** The narrowest width accepted from a drag that lands short; each test checks the layout itself. */
const WIDE_ENOUGH_PX = 640;
/** How far a drag back to the width the tests found may land from it, by rounding. */
const DRAG_TOLERANCE_PX = 2;

// Last in the file: the wide sidebar outlives each test, and only the spec's own Obsidian session sees it.
for (const zen of [true, false]) {
  describe(`With zen saved ${zen ? 'on' : 'off'} when the plugin started, a chat in a right sidebar wide enough for Claudian's dual-pane layout, which focuses the input by itself,`, function () {
    let width = 0;
    before(async function () {
      await restartWithZenSaved(zen);
      await resetWorkspace();
      width = await expandRightSidebar();
      await dragRightSidebar(WIDE_SIDEBAR_PX, (now) => now >= WIDE_ENOUGH_PX);
    });
    after(async function () {
      await dragRightSidebar(width, (now) => Math.abs(now - width) <= DRAG_TOLERANCE_PX);
    });
    beforeEach(async function () {
      await resetWorkspace();
      await expectFocusedWindow();
    });

    it("is created on first use with the cursor in its input, leaving Claudian's focus toggle a way back to the note", async function () {
      await panel();
      await settled();
      await until(
        (o) => o.chatPlace === 'right' && o.chatVisible && o.focus === 'chat-input',
        'the chat has the cursor',
      );
      // The plugin entered the input only once the layout had replaced the tab, or the toggle would have no way back.
      if (!(await chatLaidOutWide()))
        throw new Error('the command ended before Claudian finished its dual-pane layout');
      await runCommand(TOGGLE_INPUT_FOCUS);
      await until((o) => o.focus === 'note' && o.noteWindow === 'main', "Claudian's focus toggle returns to the note");
    });

    it(`is ${loaded(zen)}, shown, and given the cursor after a start in the collapsed sidebar, leaving Claudian's focus toggle a way back to the note`, async function () {
      await restartWithChatInCollapsedSidebar(zen);
      await panel();
      await settled();
      await until((o) => o.chatVisible && !o.chatDeferred && o.focus === 'chat-input', 'the chat has the cursor');
      if (!(await chatLaidOutWide()))
        throw new Error('the command ended before Claudian finished its dual-pane layout');
      await runCommand(TOGGLE_INPUT_FOCUS);
      await until((o) => o.focus === 'note' && o.noteWindow === 'main', "Claudian's focus toggle returns to the note");
    });

    it("is shown from the floating box with the cursor in its input, leaving Claudian's focus toggle a way back to the note", async function () {
      // The box shows the chat's tab, which Claudian unloads as the revealed chat takes its dual-pane layout.
      await box();
      await settled();
      await until((o) => o.boxShown && o.focus === 'box-input', 'the box has the cursor');
      await panel();
      await settled();
      await until((o) => !o.boxShown && o.chatVisible && o.focus === 'chat-input', 'the chat has the cursor');
      if (!(await chatLaidOutWide()))
        throw new Error('the command ended before Claudian finished its dual-pane layout');
      await runCommand(TOGGLE_INPUT_FOCUS);
      await until((o) => o.focus === 'note' && o.noteWindow === 'main', "Claudian's focus toggle returns to the note");
    });
  });
}
