// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Tristan Hoellinger

import { browser, expect } from '@wdio/globals';

import {
  AUTO_REPEATS,
  boxAttachments,
  boxPaints,
  checkEveryTest,
  createChatInRightSidebar,
  disableSubject,
  dualPaneLayout,
  enablePlugin,
  expectFocusedWindow,
  ignoreMenuShortcuts,
  mainWindowInside,
  openNote,
  press,
  PROBE,
  probeWindow,
  resetBoxPaints,
  resetWorkspace,
  runCommand,
  SETTINGS_FILE,
  settled,
  setZenSetting,
  SUBJECT,
  takeLog,
  TOGGLE_CHAT_VIEW,
  TOGGLE_INPUT_FOCUS,
  toggleSidebarByHand,
  uncaughtMessages,
  until,
  useNativeCodes,
} from '../support/page';

checkEveryTest();

/** The harness self-test's errors: thrown from a page timer, rejected unhandled, and thrown by the probe's command. */
const TIMER_PROBE = 'harness probe';
const REJECTION_PROBE = 'harness rejection probe';
const COMMAND_PROBE = 'harness command probe';

const reasonOf = (error: unknown): string => (error instanceof Error ? error.message : String(error));

/** The Claudian and Obsidian under test, read through unknown so that a registry of another shape still answers. */
async function versions(): Promise<{ readonly claudian: string; readonly obsidian: string }> {
  return browser.executeObsidian(({ app, obsidian }) => {
    const member = (owner: unknown, key: string): unknown =>
      typeof owner === 'object' && owner !== null ? Reflect.get(owner, key) : undefined;
    // The manifest Obsidian holds, which a Claudian that failed to load still has.
    const version = member(member(member(app.plugins, 'manifests'), 'realclaudian'), 'version');
    return { claudian: typeof version === 'string' ? version : 'absent', obsidian: obsidian.apiVersion };
  });
}

/** Runs a test body; a failure names the Claudian and Obsidian under test, which this spec exists to report. */
function named(body: () => Promise<void>): () => Promise<void> {
  return async () => {
    try {
      await body();
    } catch (error) {
      const { claudian, obsidian } = await versions();
      throw new Error(`Claudian ${claudian} on Obsidian ${obsidian}: ${reasonOf(error)}`, { cause: error });
    }
  };
}

interface ZenDom {
  readonly boxLeaf: boolean;
  readonly boxChild: boolean;
  readonly hostClass: boolean;
}

/** What Claudian's zen controller reports and what the main area's element holds, read in one turn. */
async function zenDom(): Promise<ZenDom> {
  return browser.executeObsidian(({ app }) => {
    const claudian = app.plugins.getPlugin('realclaudian');
    const host = app.workspace.containerEl.querySelector(':scope > .workspace-split.mod-root');
    return {
      boxLeaf: claudian !== null && claudian.zenMode.getActiveLeaf() !== null,
      boxChild: host !== null && host.querySelector(':scope > .claudian-zen') !== null,
      hostClass: host?.classList.contains('claudian-zen-host') === true,
    };
  });
}

/** Waits for Claudian to report a box, or none, then checks the marks the plugin and the probe find it by. */
async function expectZenDom(boxed: boolean): Promise<void> {
  await browser.waitUntil(async () => (await zenDom()).boxLeaf === boxed, {
    timeoutMsg: boxed ? 'no chat has the box with zen on' : 'a chat keeps the box with zen off',
  });
  const dom = await zenDom();
  if (dom.boxChild !== boxed || dom.hostClass !== boxed) {
    throw new Error(`the box no longer carries the marks the plugin expects: ${JSON.stringify(dom)}`);
  }
}

/** Waits for the probe to count a box still attached at the next frame. */
async function expectPainted(): Promise<void> {
  await browser.waitUntil(async () => (await boxPaints()) >= 1, { timeoutMsg: 'the probe counted no box painted' });
}

/** Fails unless `messages` hold exactly one message per probe, and names every message found. */
function expectOnePerProbe(messages: readonly string[], probes: readonly string[]): void {
  const matched = messages.map((message) => probes.find((probe) => message.includes(probe)) ?? message).sort();
  if (JSON.stringify(matched) !== JSON.stringify([...probes].sort())) {
    throw new Error(`expected one message for each of ${JSON.stringify(probes)}, found ${JSON.stringify(messages)}`);
  }
}

/** Shows a new chat in the right sidebar and waits for its tabs, which Claudian builds after the view has loaded. */
async function openChatWithTab(): Promise<void> {
  await resetWorkspace();
  await createChatInRightSidebar();
  await toggleSidebarByHand('right');
  await browser.executeObsidian(async ({ app }) => {
    const leaf = app.workspace.getLeavesOfType('claudian-view')[0];
    if (leaf) await app.workspace.revealLeaf(leaf);
  });
  await browser.waitUntil(
    async () =>
      browser.executeObsidian(({ app }) => {
        const view = app.workspace.getLeavesOfType('claudian-view')[0]?.view;
        // A missing view or getActiveTab is for the test to name.
        if (!view || typeof view.getActiveTab !== 'function') return true;
        return view.getActiveTab() !== null;
      }),
    { timeoutMsg: 'its chat view shows no active tab' },
  );
}

describe('The Claudian under test', function () {
  it(
    'runs on an Obsidian release its manifest allows',
    named(async () => {
      const failure = await browser.executeObsidian(({ app, obsidian }) => {
        const manifest = app.plugins.getPlugin('realclaudian')?.manifest;
        if (!manifest) return 'Obsidian has not loaded it';
        const needs = manifest.minAppVersion;
        return obsidian.requireApiVersion(needs) ? null : `its manifest needs Obsidian ${needs} or later`;
      });
      if (failure !== null) throw new Error(failure);
    }),
  );
});

describe('The surfaces the plugin relies on', function () {
  it(
    'are all present in this Claudian, which a failure names',
    named(async () => {
      const missing = await browser.executeObsidian(
        ({ app }, commands) => {
          const claudian: unknown = app.plugins.getPlugin('realclaudian');
          const at = (owner: unknown, path: string): unknown =>
            path
              .split('.')
              .reduce<unknown>(
                (value, key) => (typeof value === 'object' && value !== null ? Reflect.get(value, key) : undefined),
                owner,
              );
          const lacks: string[] = [];
          if (typeof at(claudian, 'settings.enableZenMode') !== 'boolean') lacks.push('settings.enableZenMode');
          const placement = String(at(claudian, 'settings.chatViewPlacement'));
          if (!['right-sidebar', 'left-sidebar', 'main-tab'].includes(placement)) {
            lacks.push('settings.chatViewPlacement');
          }
          for (const path of [
            'providerHost.mutateSettingsConditionally',
            'zenMode.getActiveLeaf',
            'zenMode.toggleVisibility',
          ]) {
            if (typeof at(claudian, path) !== 'function') lacks.push(path);
          }
          for (const id of commands) {
            if (app.commands.commands[id] === undefined) lacks.push(`the command ${id}`);
          }
          return lacks;
        },
        [TOGGLE_CHAT_VIEW, TOGGLE_INPUT_FOCUS],
      );
      if (missing.length > 0) throw new Error(`it lacks ${missing.join(', ')}`);
    }),
  );

  it(
    'include the active tab of a Claudian chat view, its state, and the members of its input the plugin calls',
    named(async () => {
      await openChatWithTab();
      const missing = await browser.executeObsidian(({ app }) => {
        const view = app.workspace.getLeavesOfType('claudian-view')[0]?.view;
        if (!view) return ['a chat view'];
        if (typeof view.getActiveTab !== 'function') return ['view.getActiveTab'];
        const tab: unknown = view.getActiveTab();
        const member = (owner: unknown, name: string): unknown =>
          typeof owner === 'object' && owner !== null ? Reflect.get(owner, name) : undefined;
        const composer = member(tab, 'composer');
        const absent = ['isFocused', 'isVisible', 'toggleFocus']
          .filter((name) => typeof member(composer, name) !== 'function')
          .map((name) => `view.getActiveTab().composer.${name}`);
        // A chat in a sidebar shows an opened tab, whose state ends a wait on the dual-pane layout, as the preview's.
        if (member(tab, 'lifecycleState') !== 'open') absent.push("view.getActiveTab().lifecycleState, 'open'");
        return absent;
      });
      if (missing.length > 0) throw new Error(`it lacks ${missing.join(', ')}`);
    }),
  );

  it(
    "include Obsidian's plugin registry and the element Claudian attaches its box to",
    named(async () => {
      const missing = await browser.executeObsidian(({ app }) => {
        // As strict as the plugin's own checks in src/adapter.ts, so that this fails wherever the plugin would.
        const registry: unknown = app.plugins;
        const member = (name: string): unknown =>
          typeof registry === 'object' && registry !== null ? Reflect.get(registry, name) : undefined;
        const manifests = member('manifests');
        const lacks: string[] = [];
        if (typeof manifests !== 'object' || manifests === null) lacks.push('app.plugins.manifests');
        if (!(member('enabledPlugins') instanceof Set)) lacks.push('app.plugins.enabledPlugins');
        if (typeof member('getPlugin') !== 'function') lacks.push('app.plugins.getPlugin');
        if (!app.workspace.containerEl.querySelector(':scope > .workspace-split.mod-root')) {
          lacks.push('.workspace-split.mod-root');
        }
        return lacks;
      });
      expect(missing).toEqual([]);
    }),
  );
});

describe('The test harness', function () {
  it(
    "finds in Claudian what it alone uses: the input's focus method and class, the settings coordinator, and providerHost.mutateSettings",
    named(async () => {
      await openChatWithTab();
      const missing = await browser.executeObsidian(({ app }) => {
        const view = app.workspace.getLeavesOfType('claudian-view')[0]?.view;
        const composer: unknown = view?.getActiveTab?.()?.composer;
        const absent: string[] = [];
        // lifecycle.spec.ts calls focus, as Claudian does when it builds a chat.
        if (typeof composer !== 'object' || composer === null || typeof Reflect.get(composer, 'focus') !== 'function') {
          absent.push('view.getActiveTab().composer.focus');
        }
        if (!view?.containerEl.querySelector('.claudian-input')) absent.push('an element .claudian-input in the chat');
        const coordinator = app.plugins.getPlugin('realclaudian')?.settingsCoordinator;
        if (typeof coordinator?.mutate !== 'function') absent.push('settingsCoordinator.mutate');
        // lifecycle.spec.ts queues a write of its own behind the plugin's, through mutateSettings.
        const host = app.plugins.getPlugin('realclaudian')?.providerHost;
        if (typeof host?.mutateSettings !== 'function') absent.push('providerHost.mutateSettings');
        return absent;
      });
      if (missing.length > 0) throw new Error(`it lacks ${missing.join(', ')}`);
    }),
  );

  it(
    "reports any uncaught error or rejection, and an error raised in a plugin's code against that plugin alone",
    named(async () => {
      await browser.execute(
        (timerProbe: string, rejectionProbe: string) => {
          window.setTimeout(() => {
            throw new Error(timerProbe);
          }, 0);
          void Promise.reject(new Error(rejectionProbe));
        },
        TIMER_PROBE,
        REJECTION_PROBE,
      );
      const ran = await browser.executeObsidian(({ app }, id) => app.commands.executeCommandById(id), `${PROBE}:throw`);
      // Obsidian catches what a command's callback throws, logs it, and reports the command as not run.
      expect(ran).toBe(false);
      // takeLog empties what it returns: every batch is kept, so that this test judges all it reads.
      const entries: unknown[] = [];
      const probes = [TIMER_PROBE, REJECTION_PROBE, COMMAND_PROBE];
      try {
        await browser.waitUntil(async () => {
          entries.push(...(await takeLog()));
          const text = JSON.stringify(entries);
          return probes.every((probe) => text.includes(probe));
        });
      } catch (error) {
        throw new Error(`the browser log lacks a probe: ${JSON.stringify(entries)}`, { cause: error });
      }
      // The probe's error was raised in the probe's own code, which counts only for a check that names the probe.
      expectOnePerProbe(uncaughtMessages(entries, [SUBJECT.id, PROBE]), probes);
      expectOnePerProbe(uncaughtMessages(entries), [TIMER_PROBE, REJECTION_PROBE]);
    }),
  );

  it(
    'delivers key events with any key, code, key code, modifiers, and repeat through the Chrome DevTools Protocol',
    named(async () => {
      await resetWorkspace();
      await expectFocusedWindow();
      await browser.execute(() => {
        const seen: unknown[] = [];
        const done = new AbortController();
        Reflect.set(window, 'e2eKeys', seen);
        Reflect.set(window, 'e2eKeysDone', done);
        document.addEventListener(
          'keydown',
          (event) => {
            // The modifiers' own events are not under test.
            if (event.code !== 'KeyJ') return;
            // Obsidian matches on the key code, which the DOM typings mark as deprecated.
            const keyCode: unknown = Reflect.get(event, 'keyCode');
            seen.push({
              key: event.key,
              code: event.code,
              keyCode,
              ctrlKey: event.ctrlKey,
              shiftKey: event.shiftKey,
              altKey: event.altKey,
              metaKey: event.metaKey,
              repeat: event.repeat,
            });
          },
          { capture: true, signal: done.signal },
        );
      });
      const vector = { key: 'О', code: 'KeyJ', keyCode: 74 };
      await press([], vector);
      await press(['Control', 'Shift', 'Alt', 'Meta'], vector, { autoRepeat: true });
      const seen = await browser.execute((): unknown => {
        const done: unknown = Reflect.get(window, 'e2eKeysDone');
        if (done instanceof AbortController) done.abort();
        const keys: unknown = Reflect.get(window, 'e2eKeys');
        Reflect.deleteProperty(window, 'e2eKeys');
        Reflect.deleteProperty(window, 'e2eKeysDone');
        return keys;
      });
      const plain = { ...vector, ctrlKey: false, shiftKey: false, altKey: false, metaKey: false, repeat: false };
      const chord = { ...vector, ctrlKey: true, shiftKey: true, altKey: true, metaKey: true };
      const repeats = Array.from({ length: AUTO_REPEATS }, () => ({ ...chord, repeat: true }));
      expect(seen).toEqual([plain, { ...chord, repeat: false }, ...repeats]);
    }),
  );

  it(
    'diagnosis: says which key events the app menu answers by resizing the window',
    named(async () => {
      const vector = { key: 'О', code: 'KeyJ', keyCode: 74 };
      const probes: readonly (readonly [string, boolean, 'windows' | 'mac' | 'none'])[] = [
        ['menu shortcuts allowed, Windows key codes', false, 'windows'],
        ['menu shortcuts ignored, Windows key codes', true, 'windows'],
        ['menu shortcuts allowed, macOS key codes', false, 'mac'],
        ['menu shortcuts allowed, no native key code', false, 'none'],
        ['menu shortcuts allowed, Windows key codes again', false, 'windows'],
        ['menu shortcuts ignored, Windows key codes again', true, 'windows'],
      ];
      await probeWindow('before the first chord');
      for (const [label, ignored, codes] of probes) {
        await ignoreMenuShortcuts(ignored);
        useNativeCodes(codes);
        await press(['Control', 'Shift'], vector);
        await probeWindow(label);
      }
      useNativeCodes('windows');
    }),
  );
});

describe('Claudian, with the plugin under test turned off,', function () {
  before(async function () {
    await disableSubject();
  });
  after(async function () {
    await setZenSetting(false);
    await enablePlugin(SUBJECT.id);
    await settled();
  });
  beforeEach(async function () {
    await resetWorkspace();
    await createChatInRightSidebar();
  });

  it(
    'lays a chat as wide as the main area out in two panes, marking its content and making a provisional tab active',
    named(async () => {
      await browser.executeObsidian(async ({ app }) => {
        await app.workspace.getLeaf('split', 'horizontal').setViewState({ type: 'claudian-view', active: false });
      });
      let layout = await dualPaneLayout('main');
      const laidOut = async (): Promise<boolean> => {
        layout = await dualPaneLayout('main');
        return layout.marked && layout.preview;
      };
      try {
        await browser.waitUntil(laidOut, { timeoutMsg: 'no dual-pane layout with a provisional tab' });
      } catch (error) {
        // A window too narrow for the layout is the runner's doing, not a change in Claudian.
        const marks = `layout marked: ${String(layout.marked)}, preview active: ${String(layout.preview)}`;
        const found = `${marks}, main window ${await mainWindowInside()}`;
        throw new Error(`it no longer marks its dual-pane layout, or its preview, as the plugin expects (${found})`, {
          cause: error,
        });
      }
    }),
  );

  it(
    'paints a box the probe counts, so that a count of none elsewhere means no box reached the screen',
    named(async () => {
      await setZenSetting(true);
      await until((o) => o.boxShown, 'Claudian shows the box for the chat in the collapsed sidebar');
      expect(await boxAttachments()).toBeGreaterThanOrEqual(1);
      await expectPainted();
    }),
  );

  it(
    "attaches its box to the main area's element, which it marks, only while a chat has the box",
    named(async () => {
      await setZenSetting(true);
      await expectZenDom(true);
      await setZenSetting(false);
      await expectZenDom(false);
    }),
  );

  it(
    'saves a conditional settings change before it resolves, and writes nothing when the change is declined',
    named(async () => {
      const report = await browser.executeObsidian(async ({ app }, path) => {
        const claudian = app.plugins.getPlugin('realclaudian');
        const host = claudian?.providerHost;
        if (!claudian?.settings || !host) throw new Error('Claudian is not loaded');
        const modified = async (): Promise<number> => (await app.vault.adapter.stat(path))?.mtime ?? 0;
        const first = await modified();
        await host.mutateSettingsConditionally(() => false);
        const declined = (await modified()) === first;
        const wanted = !claudian.settings.enableZenMode;
        await host.mutateSettingsConditionally((draft) => {
          draft.enableZenMode = wanted;
          return true;
        });
        const saved: unknown = JSON.parse(await app.vault.adapter.read(path));
        return {
          declined,
          live: claudian.settings.enableZenMode === wanted,
          saved: typeof saved === 'object' && saved !== null && Reflect.get(saved, 'enableZenMode') === wanted,
        };
      }, SETTINGS_FILE);
      if (!report.declined || !report.live || !report.saved) {
        throw new Error(`it no longer saves a conditional change as expected: ${JSON.stringify(report)}`);
      }
    }),
  );

  it(
    'returns the cursor, through Toggle chat input focus, from its input to where toggleFocus entered from',
    named(async () => {
      // The command toggles only an input on screen: the chat in front in its expanded sidebar.
      await browser.executeObsidian(async ({ app }) => {
        const leaf = app.workspace.getLeavesOfType('claudian-view')[0];
        if (!leaf) throw new Error('no chat');
        await app.workspace.revealLeaf(leaf);
      });
      await until((o) => o.chatVisible, 'the chat is in front in its expanded sidebar');
      // Claudian builds the view's tabs after Obsidian loads it.
      await browser.waitUntil(
        async () =>
          browser.executeObsidian(
            ({ app }) =>
              app.workspace.getLeavesOfType('claudian-view')[0]?.view.getActiveTab?.()?.composer?.isVisible() === true,
          ),
        { timeoutMsg: "the chat's input is not on screen" },
      );
      await openNote();
      await browser.executeObsidian(({ app, obsidian }) => {
        const note = app.workspace.getActiveViewOfType(obsidian.MarkdownView);
        const composer = app.workspace.getLeavesOfType('claudian-view')[0]?.view.getActiveTab?.()?.composer;
        if (!note || !composer) throw new Error('the note or the chat input is missing');
        // In one task, so that nothing Claudian schedules can move the cursor between the note and the toggle.
        note.editor.focus();
        composer.toggleFocus();
      });
      await until((o) => o.focus === 'chat-input', 'toggleFocus puts the cursor in the chat input');
      try {
        await runCommand(TOGGLE_INPUT_FOCUS);
        await until((o) => o.focus === 'note', 'the cursor is back in the note');
      } catch (error) {
        throw new Error(
          `the cursor no longer returns from Claudian's input to where toggleFocus entered from: ${reasonOf(error)}`,
          { cause: error },
        );
      }
    }),
  );
});

// Why the plugin keeps Claudian's zen setting off rather than relying on Claudian's temporary hide.
describe("Claudian's temporary hide, with the plugin under test turned off,", function () {
  before(async function () {
    await disableSubject();
  });
  after(async function () {
    await setZenSetting(false);
    await enablePlugin(SUBJECT.id);
    await settled();
  });
  beforeEach(async function () {
    await resetWorkspace();
    await createChatInRightSidebar();
  });

  /** Claudian's hide toggle, as the plugin calls it: true when it took a shown box down. */
  const toggle = async (): Promise<boolean | null> =>
    browser.executeObsidian(({ app }) => app.plugins.getPlugin('realclaudian')?.zenMode.toggleVisibility() ?? null);

  it(
    "is undone by Claudian's own Toggle chat view, so it cannot keep the box off",
    named(async () => {
      await setZenSetting(true);
      await until((o) => o.boxShown, 'Claudian shows the box for the chat in the collapsed sidebar');
      await expectPainted();
      await toggle();
      await until((o) => !o.boxShown, 'the temporary hide takes the box down');
      await resetBoxPaints();
      await runCommand(TOGGLE_CHAT_VIEW);
      await until((o) => o.boxShown, 'Toggle chat view brings the box back');
      await expectPainted();
    }),
  );

  it(
    'is cleared by the call that set it, with no box shown, which is how the plugin clears one',
    named(async () => {
      await setZenSetting(true);
      await until((o) => o.boxShown, 'Claudian shows the box for the chat in the collapsed sidebar');
      await toggle();
      await until((o) => !o.boxShown, 'the temporary hide takes the box down');
      await toggle();
      await until((o) => o.boxShown, 'the same call clears the hide, and the box is back');
    }),
  );

  it(
    'is not set by zenMode.toggleVisibility while no box is shown and none is hidden',
    named(async () => {
      await setZenSetting(false);
      expect(await toggle()).toBe(false);
      // Had the call left a hide, zen turned on would show no box.
      await setZenSetting(true);
      await until((o) => o.boxShown, 'Claudian shows the box for the chat in the collapsed sidebar');
    }),
  );

  it(
    'gives way, once zen is off, to Toggle chat view, which reveals the chat in its sidebar and shows no box',
    named(async () => {
      await setZenSetting(true);
      await until((o) => o.boxShown, 'Claudian shows the box for the chat in the collapsed sidebar');
      expect(await toggle()).toBe(true);
      await until((o) => !o.boxShown, 'the temporary hide takes the box down');
      await setZenSetting(false);
      await runCommand(TOGGLE_CHAT_VIEW);
      const observed = await until((o) => o.chatVisible, 'Toggle chat view reveals the sidebar chat');
      expect(observed.boxShown).toBe(false);
    }),
  );
});
