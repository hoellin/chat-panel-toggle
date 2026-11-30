// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Tristan Hoellinger

import { browser, expect } from '@wdio/globals';

import {
  checkEveryTest,
  expectNoOwnNotices,
  observe,
  readZenSetting,
  resetWorkspace,
  startWithZenSavedOn,
  SUBJECT,
} from '../support/page';

checkEveryTest();

// Its own file, and so its own Obsidian session: nothing can run after the plugin is gone.
describe('The plugin uninstalled', function () {
  beforeEach(async function () {
    await resetWorkspace();
  });

  it("restores Claudian's zen setting, saved on before the plugin turned it off, and leaves no folder behind", async function () {
    await startWithZenSavedOn();
    const folder = await browser.executeObsidian(async ({ app }, id) => {
      const plugin = app.plugins.getPlugin(id);
      const dir = app.plugins.manifests[id]?.dir;
      if (!plugin || dir === undefined) throw new Error(`${id} is not installed and loaded`);
      await app.plugins.uninstallPlugin(id);
      // The plugin restores the setting in its queue as it unloads; Obsidian no longer lists it by then.
      for (;;) {
        const queue: unknown = Reflect.get(plugin, 'queue');
        if (!(queue instanceof Promise)) throw new Error('the plugin under test keeps no queue to wait on');
        await queue;
        if (Reflect.get(plugin, 'queue') === queue) return dir;
      }
    }, SUBJECT.id);
    expect((await observe()).zenSetting).toBe(true);
    expect(await readZenSetting()).toBe(true);
    expect(await browser.executeObsidian(({ app }, path) => app.vault.adapter.exists(path), folder)).toBe(false);
    await expectNoOwnNotices();
  });
});
