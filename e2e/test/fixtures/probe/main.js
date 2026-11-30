// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Tristan Hoellinger

// A test-only plugin that loads before the others. It counts every floating box Claudian attaches,
// from the mutation records, so that a box taken down at once still counts, and every one still
// attached at the next frame, which is the one a person would see; until it watches the element
// Claudian attaches boxes to, `watching` stays false and the counts mean nothing. It records the
// text of every notice as it appears, in the main window, each pop-out, and any other window whose
// document `watch` is given, since Obsidian removes notices after a few seconds. Its one command
// throws, so that the harness can show it sees an error Obsidian catches. It cancels Chromium's
// report of a ResizeObserver loop deferred to the next frame, an error event without an error,
// which marks no fault and which the browser log shows as an uncaught error with no message:
// tiling Obsidian's other windows sets one off on installer 1.5.11. On macOS it marks each key
// down with Command handled once Obsidian has seen it: a key event the page leaves unhandled goes
// on to the application menu, where the harness's synthetic key down of Meta took the keyboard
// from Obsidian's window, which a real Command key, sending no key down there, never does.

const { Platform, Plugin } = require('obsidian');

const HOST = ':scope > .workspace-split.mod-root';
const RESIZE_LOOP = 'ResizeObserver loop completed with undelivered notifications.';

module.exports = class Probe extends Plugin {
  onload() {
    this.ignoreResizeLoops();
    this.keepCommandKeysFromMenu();
    this.countBoxes();
    this.recordNotices();
    this.addCommand({
      id: 'throw',
      name: 'Throw an error',
      callback: () => {
        throw new Error('harness command probe');
      },
    });
  }

  ignoreResizeLoops() {
    const ignore = (win) => {
      this.registerDomEvent(win, 'error', (event) => {
        if (event.error === null && event.message === RESIZE_LOOP) event.preventDefault();
      });
    };
    window.e2eIgnoreResizeLoops = ignore;
    ignore(window);
    this.registerEvent(this.app.workspace.on('window-open', (_workspaceWindow, win) => ignore(win)));
  }

  keepCommandKeysFromMenu() {
    if (!Platform.isMacOS) return;
    // On the window, last on an event's way, after Obsidian's own handlers.
    const keep = (win) => {
      this.registerDomEvent(win, 'keydown', (event) => {
        if (event.metaKey) event.preventDefault();
      });
    };
    keep(window);
    this.registerEvent(this.app.workspace.on('window-open', (_workspaceWindow, win) => keep(win)));
  }

  countBoxes() {
    const record = { watching: false, attached: 0, painted: 0 };
    window.e2eBoxPaints = record;
    const boxObserver = new MutationObserver((mutations) => {
      for (const mutation of mutations) {
        for (const node of mutation.addedNodes) {
          if (!(node instanceof HTMLElement) || !node.matches('.claudian-zen')) continue;
          record.attached += 1;
          window.requestAnimationFrame(() => {
            if (node.isConnected) record.painted += 1;
          });
        }
      }
    });
    let host = null;
    const follow = () => {
      const current = this.app.workspace.containerEl.querySelector(HOST);
      if (current === host) return;
      boxObserver.disconnect();
      host = current;
      record.watching = host !== null;
      if (host) boxObserver.observe(host, { childList: true });
    };
    // Each layout Obsidian loads brings a new element, which the watch follows.
    const layoutObserver = new MutationObserver(follow);
    layoutObserver.observe(this.app.workspace.containerEl, { childList: true });
    follow();
    this.register(() => {
      layoutObserver.disconnect();
      boxObserver.disconnect();
    });
  }

  recordNotices() {
    const texts = [];
    const seen = new WeakSet();
    const add = (notice) => {
      if (seen.has(notice)) return;
      seen.add(notice);
      texts.push(notice.textContent ?? '');
    };
    // A node of another window fails `instanceof` against this window's classes, so its type is read instead.
    const scan = (node) => {
      if (node.nodeType !== Node.ELEMENT_NODE) return;
      if (node.matches('.notice')) add(node);
      else if (node.matches('.notice-container')) for (const notice of node.querySelectorAll('.notice')) add(notice);
    };
    const observer = new MutationObserver((mutations) => {
      for (const mutation of mutations) for (const node of mutation.addedNodes) scan(node);
    });
    // Obsidian adds its notice container on demand, wherever in the body, so the whole body is watched.
    const watch = (doc) => {
      observer.observe(doc.body, { childList: true, subtree: true });
      for (const notice of doc.body.querySelectorAll('.notice')) add(notice);
    };
    window.e2eNotices = { texts, watch };
    watch(document);
    this.registerEvent(this.app.workspace.on('window-open', (_workspaceWindow, win) => watch(win.document)));
    this.register(() => observer.disconnect());
  }
};
