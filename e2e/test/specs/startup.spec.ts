// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Tristan Hoellinger

import { browser, expect } from '@wdio/globals';

import {
  box,
  boxPaints,
  bringToFront,
  checkEveryTest,
  createChatInLeftSidebar,
  createChatInRightSidebar,
  expectFocusedWindow,
  expectNotices,
  expectStartupRecord,
  observe,
  openNote,
  panel,
  type Place,
  readSettingsText,
  readZenSetting,
  resetPluginData,
  resetWorkspace,
  restartObsidian,
  SETTINGS_FILE,
  settled,
  until,
  writeZenSettingFile,
} from '../support/page';

checkEveryTest();

interface Layout {
  readonly where: string;
  /** Where the chat is when Obsidian starts. */
  readonly place: Place;
  /** Where the panel command shows the chat: where it was, or where Claudian opens a new one. */
  readonly shownIn: Place;
  /** The chat is on screen at startup, so the first panel command hides it. */
  readonly shownAtStart: boolean;
  /** Claudian shows the floating box only for a chat in a sidebar. */
  readonly boxAllowed: boolean;
  readonly setUp: () => Promise<void>;
}

const COLLAPSED_RIGHT: Layout = {
  where: 'for a chat in the collapsed right sidebar',
  place: 'right',
  shownIn: 'right',
  shownAtStart: false,
  boxAllowed: true,
  setUp: async () => {
    await createChatInRightSidebar();
    await until((o) => o.chatPlace === 'right' && o.rightCollapsed, 'a chat in the collapsed right sidebar');
  },
};

const LAYOUTS: readonly Layout[] = [
  COLLAPSED_RIGHT,
  {
    where: 'for a chat in the collapsed left sidebar',
    place: 'left',
    shownIn: 'left',
    shownAtStart: false,
    boxAllowed: true,
    setUp: createChatInLeftSidebar,
  },
  {
    where: 'for a chat in the expanded right sidebar',
    place: 'right',
    shownIn: 'right',
    shownAtStart: true,
    boxAllowed: true,
    setUp: async () => {
      await createChatInRightSidebar();
      await browser.executeObsidian(async ({ app }) => {
        const chat = app.workspace.getLeavesOfType('claudian-view')[0];
        if (!chat) throw new Error('no chat');
        await app.workspace.revealLeaf(chat);
      });
      await until((o) => o.chatPlace === 'right' && o.chatVisible, 'a chat in the expanded right sidebar');
    },
  },
  {
    where: 'for a chat in a background tab of the main area',
    place: 'main',
    shownIn: 'main',
    shownAtStart: false,
    boxAllowed: false,
    setUp: async () => {
      await browser.executeObsidian(async ({ app }) => {
        await app.workspace.getLeaf('tab').setViewState({ type: 'claudian-view', active: false });
      });
      await openNote();
      await until((o) => o.chatPlace === 'main' && !o.chatVisible, 'a chat behind the tab of the note');
    },
  },
  {
    where: 'with no chat',
    place: 'none',
    shownIn: 'right',
    shownAtStart: false,
    boxAllowed: true,
    setUp: async () => {
      await until((o) => o.chatPlace === 'none', 'no chat');
    },
  },
];

/**
 * Lays out the workspace with the plugin holding no record, prepares Claudian's settings file, and
 * restarts; returns what `prepare` read before the restart.
 */
async function restartWith<T>(layout: Layout, prepare: () => Promise<T>): Promise<T> {
  await resetPluginData();
  await layout.setUp();
  await openNote();
  const prepared = await prepare();
  await restartObsidian();
  return prepared;
}

/** Asserts how Obsidian started: the chat as laid out, no box ever painted, and zen off in memory and on disk. */
async function expectStartedWithZenOff(layout: Layout): Promise<void> {
  await until((o) => o.zenSetting === false, 'the plugin has turned zen off');
  await settled();
  const observed = await observe();
  expect(observed.chatPlace).toBe(layout.place);
  expect(observed.chatVisible).toBe(layout.shownAtStart);
  expect(observed.boxShown).toBe(false);
  // The probe restarted with Obsidian: -1 would mean it watched nothing.
  expect(await boxPaints()).toBe(0);
  expect(await readZenSetting()).toBe(false);
}

/**
 * The panel command shows the chat with the cursor in its input, hiding it first when it is on screen at
 * startup; the box command then shows the box, or says why it cannot.
 */
async function expectCommandsWork(layout: Layout): Promise<void> {
  await bringToFront();
  await openNote();
  await expectFocusedWindow();
  if (layout.shownAtStart) {
    await panel();
    await settled();
    await until(
      (o) => o.rightCollapsed && o.focus === 'note',
      'the chat shown at startup is hidden, the cursor in the note',
    );
  }
  await panel();
  await settled();
  const shown = await until(
    (o) => o.chatPlace === layout.shownIn && o.chatVisible && o.focus === 'chat-input',
    'the chat is shown with the cursor in its input',
  );
  expect(shown.chatCount).toBe(1);
  expect(shown.boxShown).toBe(false);
  await box();
  if (!layout.boxAllowed) {
    await expectNotices('The chat is outside the sidebars', 1);
    const after = await observe();
    expect(after.boxShown).toBe(false);
    expect(after.zenSetting).toBe(false);
    return;
  }
  await settled();
  await until(
    (o) => o.boxShown && o.focus === 'box-input' && (layout.shownIn === 'left' ? o.leftCollapsed : o.rightCollapsed),
    "the chat's sidebar is collapsed and the box shown with the cursor in its input",
  );
}

// Claudian saves zen on by default; the plugin must start the same whether it has to turn zen off or not.
for (const zen of [true, false]) {
  describe(`At startup with zen saved ${zen ? 'on' : 'off'}, the plugin`, function () {
    beforeEach(async function () {
      await resetWorkspace();
      await expectFocusedWindow();
    });

    for (const layout of LAYOUTS) {
      it(`keeps the floating box off ${layout.where}, saves only what it changes, and then answers both commands`, async function () {
        const expected = await restartWith(layout, async () => {
          await writeZenSettingFile(zen);
          const written: unknown = JSON.parse(await readSettingsText());
          if (typeof written !== 'object' || written === null) throw new Error(`${SETTINGS_FILE} is not an object`);
          // The plugin may turn zen off, and change nothing else.
          return { ...written, enableZenMode: false };
        });
        await expectStartedWithZenOff(layout);
        await expectStartupRecord(zen);
        // Claudian may save its settings again as it loads, in its own format, so what they hold is compared.
        const loaded: unknown = JSON.parse(await readSettingsText());
        expect(loaded).toEqual(expected);
        await expectCommandsWork(layout);
      });
    }
  });
}

describe("At Claudian's first start, with no settings file, the plugin", function () {
  beforeEach(async function () {
    await resetWorkspace();
    await expectFocusedWindow();
  });

  it('turns the default zen off before a box is painted, records the default as the original, and then answers both commands', async function () {
    await restartWith(COLLAPSED_RIGHT, async () => {
      await browser.executeObsidian(async ({ app }, path) => {
        await app.vault.adapter.remove(path);
      }, SETTINGS_FILE);
    });
    await expectStartedWithZenOff(COLLAPSED_RIGHT);
    await expectStartupRecord(true);
    await expectCommandsWork(COLLAPSED_RIGHT);
  });
});
