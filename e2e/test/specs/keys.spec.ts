// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Tristan Hoellinger

// Hotkeys pressed as a keyboard sends them. Obsidian matches a binding on the key or on the key
// code, never on the physical key, so the cases set the three apart, as other layouts do.

import { platform } from 'node:process';

import { browser, expect } from '@wdio/globals';

import {
  type Binding,
  boxAttachments,
  checkEveryTest,
  createChatInRightSidebar,
  disableSubject,
  enablePlugin,
  expectFocusedWindow,
  expectNever,
  expectNoOwnNotices,
  expectNotices,
  focusFileExplorer,
  type KeyVector,
  type Modifier,
  openChatInPopout,
  openNoteInPopout,
  press,
  readZenSetting,
  resetWorkspace,
  restartWithZenSaved,
  runCommand,
  setPlacement,
  settled,
  SUBJECT,
  TOGGLE_CHAT_VIEW,
  TOGGLE_INPUT_FOCUS,
  until,
  writeHotkeys,
} from '../support/page';

checkEveryTest();

const MAC = platform === 'darwin';

/**
 * The README's bindings: Cmd+Option+J and Cmd+Control+J on macOS; elsewhere Ctrl+Shift+J and
 * Ctrl+Shift+K, since Mod+Alt is AltGr on many Windows layouts and Mod+Ctrl compiles to Ctrl,Ctrl.
 */
const PANEL: Binding = MAC ? { modifiers: ['Mod', 'Alt'], key: 'J' } : { modifiers: ['Mod', 'Shift'], key: 'J' };
const BOX: Binding = MAC ? { modifiers: ['Mod', 'Ctrl'], key: 'J' } : { modifiers: ['Mod', 'Shift'], key: 'K' };
const PANEL_HELD: readonly Modifier[] = MAC ? ['Meta', 'Alt'] : ['Control', 'Shift'];
const BOX_HELD: readonly Modifier[] = MAC ? ['Meta', 'Control'] : ['Control', 'Shift'];
const BOX_KEY: KeyVector = MAC ? { key: 'j', code: 'KeyJ', keyCode: 74 } : { key: 'K', code: 'KeyK', keyCode: 75 };
/** The box's key on a Russian layout, whose J key sends о, and whose K key sends Л with Shift held. */
const BOX_KEY_RUSSIAN: KeyVector = { ...BOX_KEY, key: MAC ? 'о' : 'Л' };

/** The J key as a US layout sends it with the panel's modifiers held; Option turns it into ∆. */
const PANEL_KEY: KeyVector = MAC ? { key: '∆', code: 'KeyJ', keyCode: 74 } : { key: 'J', code: 'KeyJ', keyCode: 74 };
const DVORAK_J: KeyVector = { ...PANEL_KEY, code: 'KeyC' };
const LAYOUTS: readonly { readonly name: string; readonly vector: KeyVector }[] = [
  { name: 'a US layout', vector: PANEL_KEY },
  { name: 'Dvorak, where J sits on the C key', vector: DVORAK_J },
  { name: 'a Russian layout, where the J key sends О', vector: { ...PANEL_KEY, key: 'О' } },
];
/** On Dvorak the physical J key sends H, which must not run a binding of J. */
const DVORAK_PHYSICAL_J: KeyVector = MAC
  ? { key: '˙', code: 'KeyJ', keyCode: 72 }
  : { key: 'H', code: 'KeyJ', keyCode: 72 };

/** A note in reading view keeps the cursor in its rendered text, which Obsidian focuses with the leaf. */
async function setNoteMode(mode: 'source' | 'preview'): Promise<void> {
  await browser.executeObsidian(async ({ app }, wanted) => {
    const { workspace } = app;
    const leaf = workspace.getLeavesOfType('markdown').find((candidate) => candidate.getRoot() === workspace.rootSplit);
    if (!leaf) throw new Error('the main area has no note');
    const viewState = leaf.getViewState();
    await leaf.setViewState({ ...viewState, active: true, state: { ...viewState.state, mode: wanted } });
  }, mode);
  await until((o) => o.focus === 'note' && o.noteWindow === 'main', 'the cursor is in the note');
}

async function noteMode(): Promise<string | null> {
  return browser.executeObsidian(({ app, obsidian }) => {
    const { workspace } = app;
    const leaf = workspace.getLeavesOfType('markdown').find((candidate) => candidate.getRoot() === workspace.rootSplit);
    const view = leaf?.view;
    return view instanceof obsidian.MarkdownView ? view.getMode() : null;
  });
}

/** An empty tab holds no cursor: Obsidian blurs whatever had it when the tab becomes the active leaf. */
async function focusEmptyTab(): Promise<void> {
  await browser.executeObsidian(({ app }) => {
    app.workspace.setActiveLeaf(app.workspace.getLeaf('tab'), { focus: true });
  });
  await browser.waitUntil(
    async () =>
      browser.executeObsidian(({ app, obsidian }) => {
        const { workspace } = app;
        const view = workspace.getActiveViewOfType(obsidian.View);
        return view?.getViewType() === 'empty' && view.leaf.getRoot() === workspace.rootSplit;
      }),
    { timeoutMsg: 'an empty tab of the main area is not the active leaf' },
  );
}

async function closeEmptyTabs(): Promise<void> {
  await browser.executeObsidian(({ app }) => {
    for (const leaf of app.workspace.getLeavesOfType('empty')) {
      if (leaf.getRoot() === app.workspace.rootSplit) leaf.detach();
    }
  });
}

/** The key that runs the command the palette offers first. */
const ENTER: KeyVector = { key: 'Enter', code: 'Enter', keyCode: 13 };

async function modalOpen(): Promise<boolean> {
  return browser.execute(() => document.querySelector('.modal-container') !== null);
}

describe('The commands', function () {
  it('come with no hotkey, repeat on no held key, and the plugin adds no settings tab', async function () {
    const report = await browser.executeObsidian(
      ({ app }, ids, id) => {
        const commands = ids.map((commandId) => {
          const command = app.commands.commands[commandId];
          return {
            registered: command !== undefined,
            hotkeys: command?.hotkeys ?? [],
            defaults: app.hotkeyManager.defaultKeys[commandId] ?? [],
            repeatable: command?.repeatable ?? false,
          };
        });
        const tabs = app.setting.pluginTabs.map((tab) => tab.id);
        return { commands, ownTab: tabs.includes(id), claudianTab: tabs.includes('realclaudian') };
      },
      [SUBJECT.panel, SUBJECT.box],
      SUBJECT.id,
    );
    const expected = { registered: true, hotkeys: [], defaults: [], repeatable: false };
    // Claudian's tab shows that the list holds what plugins add: without it, the plugin's absence would show nothing.
    expect(report).toEqual({ commands: [expected, expected], ownTab: false, claudianTab: true });
  });

  it('can take the bindings the README suggests, which no Obsidian or Claudian command takes by default', async function () {
    const suggested = [
      { mac: true, modifiers: ['Mod', 'Alt'], key: 'J' },
      { mac: true, modifiers: ['Mod', 'Ctrl'], key: 'J' },
      { mac: false, modifiers: ['Mod', 'Shift'], key: 'J' },
      { mac: false, modifiers: ['Mod', 'Shift'], key: 'K' },
    ];
    const clashes = await browser.executeObsidian(({ app }, wanted) => {
      // Obsidian's own rule: Mod is Cmd on macOS and Ctrl elsewhere; the modifiers compare as a sorted list.
      const compile = (modifiers: readonly string[], mac: boolean): string =>
        modifiers
          .map((modifier) => (modifier === 'Mod' ? (mac ? 'Meta' : 'Ctrl') : modifier))
          .sort()
          .join(',');
      const defaults: [string, readonly { modifiers: readonly string[]; key: string }[]][] = [
        ...Object.entries(app.hotkeyManager.defaultKeys).map(
          ([id, keys]): [string, readonly { modifiers: readonly string[]; key: string }[]] => [id, keys ?? []],
        ),
        ...Object.entries(app.commands.commands).map(
          ([id, command]): [string, readonly { modifiers: readonly string[]; key: string }[]] => [
            id,
            command?.hotkeys ?? [],
          ],
        ),
      ];
      const found: string[] = [];
      for (const { mac, modifiers, key } of wanted) {
        for (const [id, keys] of defaults) {
          for (const hotkey of keys) {
            if (
              compile(hotkey.modifiers, mac) === compile(modifiers, mac) &&
              hotkey.key.toLowerCase() === key.toLowerCase()
            ) {
              found.push(`${id} takes ${modifiers.join('+')}+${key}${mac ? ' on macOS' : ' on Windows and Linux'}`);
            }
          }
        }
      }
      return found;
    }, suggested);
    expect(clashes).toEqual([]);
  });
});

for (const zen of [true, false]) {
  describe(`Hotkeys, with zen saved ${zen ? 'on' : 'off'} when the plugin started,`, function () {
    before(async function () {
      await restartWithZenSaved(zen);
      await writeHotkeys({ [SUBJECT.panel]: [PANEL], [SUBJECT.box]: [BOX] });
    });
    after(async function () {
      await writeHotkeys({});
    });
    beforeEach(async function () {
      await resetWorkspace();
      await expectFocusedWindow();
    });

    it('from the note, show the chat with the cursor in its input', async function () {
      await press(PANEL_HELD, PANEL_KEY);
      await settled();
      await until((o) => o.chatVisible && o.focus === 'chat-input', 'the panel is shown with the cursor in its input');
    });

    it('from the chat input, hide the chat and return to the note', async function () {
      await press(PANEL_HELD, PANEL_KEY);
      await settled();
      await until((o) => o.focus === 'chat-input', 'the cursor is in the chat input');
      await press(PANEL_HELD, PANEL_KEY);
      await settled();
      await until((o) => o.rightCollapsed && o.focus === 'note', 'the panel is hidden, the cursor in the note');
    });

    it('from the box input, turn the box off and return to the note', async function () {
      await press(BOX_HELD, BOX_KEY);
      await settled();
      await until((o) => o.boxShown && o.focus === 'box-input', 'the box is shown with the cursor in its input');
      await press(BOX_HELD, BOX_KEY);
      await settled();
      await until((o) => !o.boxShown && o.focus === 'note', 'the box is gone, the cursor in the note');
    });

    it('from the box input, replace the box with the panel', async function () {
      await press(BOX_HELD, BOX_KEY);
      await settled();
      await until((o) => o.focus === 'box-input', 'the cursor is in the box input');
      await press(PANEL_HELD, PANEL_KEY);
      await settled();
      await until((o) => !o.boxShown && o.chatVisible && o.focus === 'chat-input', 'the panel replaces the box');
    });

    it('from the file explorer, show the chat, whose focus toggle then returns to the note', async function () {
      await focusFileExplorer();
      await press(PANEL_HELD, PANEL_KEY);
      await settled();
      await until((o) => o.chatVisible && o.focus === 'chat-input', 'the panel is shown with the cursor in its input');
      await runCommand(TOGGLE_INPUT_FOCUS);
      await until((o) => o.focus === 'note', 'the cursor is in the note');
    });

    it('from a note in reading view, show the chat with the cursor in its input, then return to the note', async function () {
      try {
        await setNoteMode('preview');
        await expectFocusedWindow();
        await press(PANEL_HELD, PANEL_KEY);
        await settled();
        await until(
          (o) => o.chatVisible && o.focus === 'chat-input',
          'the panel is shown with the cursor in its input',
        );
        await press(PANEL_HELD, PANEL_KEY);
        await settled();
        await until((o) => o.rightCollapsed && o.focus === 'note', 'the panel is hidden, the cursor in the note');
        expect(await noteMode()).toBe('preview');
      } finally {
        await setNoteMode('source');
      }
    });

    // Taking the box down leaves the cursor on no element while the note stays the active leaf; a reading view, which
    // has no editor to focus, must take the cursor all the same.
    it('from a note in reading view, show the box, then turn it off with the cursor back in the note', async function () {
      try {
        await setNoteMode('preview');
        await expectFocusedWindow();
        await press(BOX_HELD, BOX_KEY);
        await settled();
        await until((o) => o.boxShown && o.focus === 'box-input', 'the box is shown with the cursor in its input');
        await press(BOX_HELD, BOX_KEY);
        await settled();
        await until((o) => !o.boxShown && o.focus === 'note', 'the box is gone, the cursor in the note');
        expect(await noteMode()).toBe('preview');
      } finally {
        await setNoteMode('source');
      }
    });

    it("from a note in reading view, replace the box with the panel, whose input Claudian's focus toggle then leaves for the note", async function () {
      try {
        await setNoteMode('preview');
        await expectFocusedWindow();
        await press(BOX_HELD, BOX_KEY);
        await settled();
        await until((o) => o.boxShown && o.focus === 'box-input', 'the box is shown with the cursor in its input');
        await press(PANEL_HELD, PANEL_KEY);
        await settled();
        await until((o) => !o.boxShown && o.chatVisible && o.focus === 'chat-input', 'the panel replaces the box');
        await runCommand(TOGGLE_INPUT_FOCUS);
        await until((o) => o.focus === 'note', "Claudian's focus toggle returns the cursor to the note");
        expect(await noteMode()).toBe('preview');
      } finally {
        await setNoteMode('source');
      }
    });

    it('from an empty tab of the main area, show the chat with the cursor in its input', async function () {
      try {
        await focusEmptyTab();
        await expectFocusedWindow();
        await press(PANEL_HELD, PANEL_KEY);
        await settled();
        await until(
          (o) => o.chatVisible && o.focus === 'chat-input',
          'the panel is shown with the cursor in its input',
        );
      } finally {
        await closeEmptyTabs();
      }
    });

    it('from a note in a pop-out window, show the chat in the main window with the cursor in its input, then return to that note', async function () {
      await createChatInRightSidebar();
      await openNoteInPopout();
      await press(PANEL_HELD, PANEL_KEY, { window: 'popout' });
      await settled();
      await until(
        (o) => o.chatVisible && o.focus === 'chat-input' && o.mainWindowFocused && o.focusedWindows === 1,
        'the chat is shown in the main window, which has the keyboard, with the cursor in its input',
      );
      await press(PANEL_HELD, PANEL_KEY, { window: 'main' });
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

    it('from a note in a pop-out window, show the box in the main window with the cursor in its input, then return to that note', async function () {
      await createChatInRightSidebar();
      await openNoteInPopout();
      await press(BOX_HELD, BOX_KEY, { window: 'popout' });
      await settled();
      await until(
        (o) => o.boxShown && o.focus === 'box-input' && o.mainWindowFocused && o.focusedWindows === 1,
        'the box is shown in the main window, which has the keyboard, with the cursor in its input',
      );
      await press(BOX_HELD, BOX_KEY, { window: 'main' });
      await settled();
      await until(
        (o) =>
          !o.boxShown &&
          o.focus === 'note' &&
          o.noteWindow === 'popout' &&
          !o.mainWindowFocused &&
          o.focusedWindows === 1,
        'the box is gone, the cursor in the note of the pop-out window, which has the keyboard',
      );
    });

    it('from the note, put the cursor in the input of a chat in a pop-out window, then from that input return to the note', async function () {
      await openChatInPopout();
      await press(PANEL_HELD, PANEL_KEY);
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
      await press(PANEL_HELD, PANEL_KEY, { window: 'popout' });
      await settled();
      await until(
        (o) => o.focus === 'note' && o.noteWindow === 'main' && o.mainWindowFocused && o.focusedWindows === 1,
        'the cursor is back in the note of the main window, which has the keyboard',
      );
    });

    it('from the input of a chat in a pop-out window, say once that the box needs a chat in a sidebar, and leave the cursor there', async function () {
      await openChatInPopout();
      await press(PANEL_HELD, PANEL_KEY);
      await settled();
      await until(
        (o) => o.chatPlace === 'window' && o.focus === 'chat-input' && o.chatWindowFocused && o.focusedWindows === 1,
        'the cursor is in the input of the chat in the pop-out window, which has the keyboard',
      );
      await press(BOX_HELD, BOX_KEY, { window: 'popout' });
      await expectNotices('The chat is outside the sidebars', 1);
      await expectNever(
        (o) => o.boxShown || o.focus !== 'chat-input' || !o.chatWindowFocused,
        'a box is shown, or the cursor left the input of the chat in the pop-out window',
      );
      expect(await readZenSetting()).toBe(false);
    });

    it('from the note, create a chat in the main area with the cursor in its input, then from that input return to the note', async function () {
      await setPlacement('main-tab');
      try {
        await press(PANEL_HELD, PANEL_KEY);
        await settled();
        const created = await until(
          (o) => o.chatPlace === 'main' && o.chatVisible && o.focus === 'chat-input',
          'the chat tab has the cursor',
        );
        expect(created.chatCount).toBe(1);
        await press(PANEL_HELD, PANEL_KEY);
        await settled();
        await until(
          (o) => o.chatPlace === 'main' && o.focus === 'note' && o.noteWindow === 'main',
          'the cursor is back in the note',
        );
      } finally {
        await setPlacement('right-sidebar');
      }
    });

    for (const { name, vector } of LAYOUTS) {
      it(`fire on ${name}`, async function () {
        await press(PANEL_HELD, vector);
        await settled();
        await until((o) => o.chatVisible && o.focus === 'chat-input', 'the panel is shown');
      });
    }

    it("fire the box's binding on a Russian layout", async function () {
      await press(BOX_HELD, BOX_KEY_RUSSIAN);
      await settled();
      await until((o) => o.boxShown && o.focus === 'box-input', 'the box is shown with the cursor in its input');
    });

    it('ignore the physical J key of a Dvorak layout, which sends H, and fire on the key that sends J', async function () {
      await press(PANEL_HELD, DVORAK_PHYSICAL_J);
      await expectNever((o) => o.chatVisible, 'the panel opened for H');
      await press(PANEL_HELD, DVORAK_J);
      await settled();
      await until((o) => o.chatVisible && o.focus === 'chat-input', 'the panel is shown');
    });

    it('run once for a held key that repeats', async function () {
      await press(PANEL_HELD, PANEL_KEY, { autoRepeat: true });
      await settled();
      await until((o) => o.chatVisible && o.focus === 'chat-input', 'the panel is shown');
      await expectNever((o) => !o.chatVisible, 'a repeated keydown hid the panel again');
    });

    it('run twice for two quick presses, which leave the panel hidden', async function () {
      await press(PANEL_HELD, PANEL_KEY);
      await press(PANEL_HELD, PANEL_KEY);
      await settled();
      const observed = await until(
        (o) => o.rightCollapsed && o.focus === 'note',
        'the second press hides the panel the first showed',
      );
      // A single chat proves that the first press created it before the second hid it.
      expect(observed.chatCount).toBe(1);
      await expectNever((o) => o.chatVisible, 'the panel came back');
    });

    it("run twice for two quick presses of the box's binding, which leave the box off and the cursor in the note", async function () {
      await press(BOX_HELD, BOX_KEY);
      await press(BOX_HELD, BOX_KEY);
      await settled();
      const observed = await until(
        (o) => !o.boxShown && o.focus === 'note',
        'the second press turns off the box the first showed',
      );
      // An attached box proves that the first press showed it before the second turned it off, and a single chat that
      // the second created none.
      expect(await boxAttachments()).toBeGreaterThanOrEqual(1);
      expect(observed.chatCount).toBe(1);
      expect(await readZenSetting()).toBe(false);
      await expectNoOwnNotices();
      await expectNever((o) => o.boxShown, 'the box came back');
    });

    it('do nothing while a modal is open, since Obsidian then runs no hotkey, and work once it closes', async function () {
      await runCommand('command-palette:open');
      try {
        await browser.waitUntil(modalOpen, { timeoutMsg: 'the command palette did not open' });
        await press(PANEL_HELD, PANEL_KEY);
        await expectNever((o) => o.chatVisible, 'a hotkey ran under the modal');
      } finally {
        await browser.keys('Escape');
        await browser.waitUntil(async () => !(await modalOpen()), { timeoutMsg: 'the command palette did not close' });
      }
      await press(PANEL_HELD, PANEL_KEY);
      await settled();
      await until((o) => o.chatVisible && o.focus === 'chat-input', 'the panel is shown with the cursor in its input');
    });
  });

  describe(`The command palette, with zen saved ${zen ? 'on' : 'off'} when the plugin started,`, function () {
    before(async function () {
      await restartWithZenSaved(zen);
    });
    beforeEach(async function () {
      await resetWorkspace();
      await expectFocusedWindow();
    });

    it('runs the panel command, the chat shown with a way back to the note, then hidden', async function () {
      for (const step of ['show', 'hide'] as const) {
        await runCommand('command-palette:open');
        await browser.waitUntil(modalOpen, { timeoutMsg: 'the command palette did not open' });
        await browser.keys('Show or hide the chat panel');
        await browser.waitUntil(
          async () =>
            browser.execute(() =>
              (document.querySelector('.suggestion-item.is-selected')?.textContent ?? '').includes(
                'Show or hide the chat panel',
              ),
            ),
          { timeoutMsg: 'the command palette does not offer the panel command first' },
        );
        await press([], ENTER);
        await settled();
        if (step === 'show') {
          await until(
            (o) => o.chatVisible && o.focus === 'chat-input',
            'the panel is shown with the cursor in its input',
          );
          await runCommand(TOGGLE_INPUT_FOCUS);
          await until(
            (o) => o.chatVisible && o.focus === 'note',
            "Claudian's focus toggle returns the cursor to the note",
          );
        } else {
          await until((o) => o.rightCollapsed && o.focus === 'note', 'the panel is hidden, the cursor in the note');
        }
      }
    });
  });

  // Obsidian tries the commands bound to a key in the order of hotkeys.json and stops at the first that runs.
  describe(`A key bound to several commands, with zen saved ${zen ? 'on' : 'off'} when the plugin started,`, function () {
    before(async function () {
      await restartWithZenSaved(zen);
    });
    after(async function () {
      await writeHotkeys({});
    });
    beforeEach(async function () {
      await resetWorkspace();
      await expectFocusedWindow();
    });

    it('runs the first command bound to it in hotkeys.json', async function () {
      await writeHotkeys({ [SUBJECT.box]: [PANEL], [SUBJECT.panel]: [PANEL] });
      await press(PANEL_HELD, PANEL_KEY);
      await settled();
      const observed = await until((o) => o.boxShown && o.focus === 'box-input', 'the box command ran');
      expect(observed.chatVisible).toBe(false);
    });

    it('runs the next command bound to it once the first is gone', async function () {
      await writeHotkeys({ [SUBJECT.panel]: [PANEL], [TOGGLE_CHAT_VIEW]: [PANEL] });
      await disableSubject();
      try {
        await press(PANEL_HELD, PANEL_KEY);
        await until((o) => o.chatVisible, "Claudian's Toggle chat view ran");
      } finally {
        await enablePlugin(SUBJECT.id);
        await settled();
      }
    });
  });
}
