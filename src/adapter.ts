// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Tristan Hoellinger

// Observes Obsidian and Claudian and acts on them; src/core.ts decides what to do.
//
// Integrations, in order of preference, each step down justified where it is used:
// 1. Claudian's public plugin API (version 1): not used. It sends to and reads sessions; its
//    openSession, since 2.3.43, focuses a session's input without recording a way back, and
//    nothing in it hides the chat or touches zen mode.
// 2. Obsidian's public API: leaves, sidebars, and workspace events; revealing, loading, and creating a view.
// 3. Claudian's command ids: not used. "Toggle chat view" toggles and hides by switching tabs,
//    and "Toggle chat input focus" picks among every visible input; steps 2 and 4 act on the
//    chat itself.
// 4. Claudian's TypeScript-public members.
// 5. Claudian's private members, only where nothing else works.
// Every undocumented surface is declared in src/private.ts; each member is checked here before each use.

import { type App, ItemView, MarkdownView, View, type Workspace, WorkspaceLeaf } from 'obsidian';

import {
  type ChatPlace,
  CLAUDIAN_GONE,
  type ClaudianFacts,
  classify,
  type NewChatPlace,
  type NotePlace,
  type State,
  type Step,
  timeoutNotice,
} from './core';
import type {
  CentralHost,
  ChatComposer,
  ChatPlacement,
  ChatView,
  ChatViewType,
  Claudian,
  ClaudianId,
  OpenState,
  PluginRegistry,
  PreviewState,
  WideLayout,
  ZenWritable,
} from './private';

const CLAUDIAN_ID: ClaudianId = 'realclaudian';
const CHAT_VIEW: ChatViewType = 'claudian-view';
const CENTRAL_HOST: CentralHost = ':scope > .workspace-split.mod-root';
const WIDE_LAYOUT: WideLayout = 'claudian-wide-session-layout';
const PREVIEW: PreviewState = 'provisional';
const OPEN: OpenState = 'open';
/** How Obsidian's public API opens a leaf at each place Claudian's setting can name. */
const NEW_LEAF: Readonly<Record<ChatPlacement, (workspace: Workspace) => WorkspaceLeaf | null>> = {
  'right-sidebar': (workspace) => workspace.getRightLeaf(false),
  'left-sidebar': (workspace) => workspace.getLeftLeaf(false),
  'main-tab': (workspace) => workspace.getLeaf('tab'),
};

/**
 * A new chat view restores its tabs asynchronously, and a settings write waits its turn in Claudian's
 * queue; ten seconds covers a cold start on a loaded CI runner.
 */
const CHAT_TIMEOUT_MS = 10_000;
/**
 * Focus moves and the floating box follow within a frame or two, and a sidebar's animation ends in a fraction of a
 * second; five seconds leaves room for a loaded runner.
 */
const SETTLE_TIMEOUT_MS = 5_000;

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null;
const member = (owner: unknown, name: string): unknown => (isRecord(owner) ? owner[name] : undefined);
type Callable = (...args: never[]) => unknown;
const isFunction = (value: unknown): value is Callable => typeof value === 'function';
/** Settles a copy of a promise whose outcome its owner handles. */
const ignore = (): void => undefined;
/** A value Claudian holds, as a notice names it. */
const asText = (value: unknown): string => (typeof value === 'string' ? value : typeof value);

/** Thrown when an undocumented surface is missing at the moment of use. */
export class MissingSurface extends Error {
  constructor(readonly surface: string) {
    super(`${surface} is missing`);
  }
}

/** Ends a wait when this plugin unloads, so that nothing acts afterwards. */
export class Unloaded extends Error {
  constructor() {
    super('Chat panel toggle unloaded');
  }
}

/** Ends a command whose Claudian was turned off or reloaded: the instance it observed is no longer in use. */
export class Gone extends Error {
  constructor() {
    super(CLAUDIAN_GONE);
  }
}

/** Ends a wait at its limit. */
export class Timeout extends Error {
  constructor(what: string, milliseconds: number) {
    super(timeoutNotice(what, milliseconds));
  }
}

function registryLacks(registry: unknown): string | null {
  if (!isRecord(member(registry, 'manifests'))) return 'app.plugins.manifests';
  if (!(member(registry, 'enabledPlugins') instanceof Set)) return 'app.plugins.enabledPlugins';
  if (!isFunction(member(registry, 'getPlugin'))) return 'app.plugins.getPlugin';
  return null;
}

function isRegistry(registry: unknown): registry is PluginRegistry {
  return registryLacks(registry) === null;
}

/** The first member a write of the zen setting needs that is missing or has an unexpected shape. */
function zenWritableLacks(plugin: unknown): string | null {
  if (typeof member(member(plugin, 'settings'), 'enableZenMode') !== 'boolean') return 'settings.enableZenMode';
  // TypeScript-public, unlike the coordinator behind it, and the only route that saves the setting and applies it.
  if (!isFunction(member(member(plugin, 'providerHost'), 'mutateSettingsConditionally'))) {
    return 'providerHost.mutateSettingsConditionally';
  }
  return null;
}

function isZenWritable(plugin: unknown): plugin is ZenWritable {
  return zenWritableLacks(plugin) === null;
}

/** The first member of a loaded Claudian that is missing or has an unexpected shape. */
function claudianLacks(plugin: unknown): string | null {
  const writeLacks = zenWritableLacks(plugin);
  if (writeLacks !== null) return writeLacks;
  const zenMode = member(plugin, 'zenMode');
  // Private: the only record of whether the box is shown.
  if (!isFunction(member(zenMode, 'getActiveLeaf'))) return 'zenMode.getActiveLeaf';
  // Private: the only way to take the box down at once, and to clear a hide Claudian left.
  if (!isFunction(member(zenMode, 'toggleVisibility'))) return 'zenMode.toggleVisibility';
  return null;
}

function isClaudian(plugin: unknown): plugin is Claudian {
  return typeof member(member(plugin, 'manifest'), 'version') === 'string' && claudianLacks(plugin) === null;
}

function isChatView(view: unknown): view is ChatView {
  return isFunction(member(view, 'getActiveTab'));
}

function assertComposer(composer: unknown): asserts composer is ChatComposer {
  for (const name of ['isFocused', 'isVisible', 'toggleFocus']) {
    if (!isFunction(member(composer, name))) throw new MissingSurface(`view.getActiveTab().composer.${name}`);
  }
}

/** The animations of an element and its ancestors that end, which may still be changing its size. */
function resizing(element: Element): Animation[] {
  const animations: Animation[] = [];
  for (let current: Element | null = element; current !== null; current = current.parentElement) {
    for (const animation of current.getAnimations()) {
      // One that repeats for ever, as a theme may add, never settles a size.
      if (Number.isFinite(animation.effect?.getComputedTiming().endTime)) animations.push(animation);
    }
  }
  return animations;
}

function isPlacement(placement: unknown): placement is ChatPlacement {
  return typeof placement === 'string' && Object.hasOwn(NEW_LEAF, placement);
}

function newChatPlace(placement: unknown): NewChatPlace {
  // A setting that holds no text names no place; a notice then names the setting, as for any member missing.
  if (typeof placement !== 'string') return { lacks: 'settings.chatViewPlacement' };
  if (!isPlacement(placement)) return { unknown: placement };
  return placement === 'main-tab' ? 'main' : 'sidebar';
}

/** What one observation found, with the objects the next action needs. */
export interface Scene {
  readonly state: State;
  readonly claudian: Claudian | null;
  readonly chat: WorkspaceLeaf | null;
  readonly note: WorkspaceLeaf | null;
}

export class Adapter {
  /** The last leaf outside the sidebars that was not a chat; Obsidian keeps no such record. */
  note: WorkspaceLeaf | null = null;
  /**
   * The last write of the zen setting: when Claudian is done with it, and when this plugin has recorded it, however
   * long each takes. Claudian lands every earlier write before this one.
   */
  private lastWrite: {
    readonly value: boolean;
    readonly landed: Promise<void>;
    readonly recorded: Promise<void>;
  } | null = null;
  /**
   * The writes of the zen setting that Claudian has taken up and this plugin has yet to record: meanwhile the setting
   * may hold a value the record does not know, which is this plugin's own all the same.
   */
  private readonly unrecorded = new Set<{ readonly value: boolean }>();

  constructor(
    private readonly app: App,
    private readonly signal: AbortSignal,
  ) {}

  /** Claudian, resolved afresh on every use: between two uses, it may have been turned off, reloaded, or updated. */
  private resolve(): { readonly facts: ClaudianFacts; readonly claudian: Claudian | null } {
    // Obsidian's public API finds no other plugin: its registry is the one way to Claudian.
    const registry = this.app.plugins;
    if (!isRegistry(registry)) {
      return {
        facts: {
          obsidianLacks: registryLacks(registry),
          installed: false,
          enabled: false,
          present: false,
          loaded: false,
          version: null,
          missing: null,
        },
        claudian: null,
      };
    }
    const manifest = registry.manifests[CLAUDIAN_ID];
    const plugin = registry.getPlugin(CLAUDIAN_ID);
    const present = plugin !== null && plugin !== undefined;
    // Claudian assigns its settings and providerHost in one step of its asynchronous load, and creates zenMode with
    // the plugin.
    const loaded = isRecord(member(plugin, 'settings'));
    const version = member(member(plugin, 'manifest'), 'version');
    return {
      facts: {
        obsidianLacks: null,
        // Obsidian empties its manifests while it reads them again; a Claudian it holds is installed all the same.
        installed: manifest !== undefined || present,
        enabled: registry.enabledPlugins.has(CLAUDIAN_ID),
        present,
        loaded,
        version: typeof version === 'string' ? version : null,
        missing: loaded ? claudianLacks(plugin) : null,
      },
      claudian: isClaudian(plugin) ? plugin : null,
    };
  }

  /** Whether Obsidian lists a plugin as enabled; false when the registry is not there to ask. */
  isEnabled(id: string): boolean {
    const registry = this.app.plugins;
    return isRegistry(registry) && registry.enabledPlugins.has(id);
  }

  /** Claudian when it is ready and every member this plugin needs is present, else null. */
  readyClaudian(): Claudian | null {
    const { facts, claudian } = this.resolve();
    return classify(facts).kind === 'ready' ? claudian : null;
  }

  /** Claudian as far as a write of its zen setting needs it, whatever its version or its other members. */
  writableClaudian(): ZenWritable | null {
    const registry = this.app.plugins;
    if (!isRegistry(registry)) return null;
    const plugin = registry.getPlugin(CLAUDIAN_ID);
    return isZenWritable(plugin) ? plugin : null;
  }

  private sidebarOf(leaf: WorkspaceLeaf): { readonly collapsed: boolean; collapse(): void } | null {
    const { leftSplit, rightSplit } = this.app.workspace;
    const root = leaf.getRoot();
    if (root === leftSplit) return leftSplit;
    if (root === rightSplit) return rightSplit;
    return null;
  }

  isNoteCandidate(leaf: WorkspaceLeaf): boolean {
    return this.sidebarOf(leaf) === null && leaf.view.getViewType() !== CHAT_VIEW;
  }

  private isAttached(leaf: WorkspaceLeaf): boolean {
    let found = false;
    this.app.workspace.iterateAllLeaves((candidate) => {
      found ||= candidate === leaf;
    });
    return found;
  }

  /** Makes `note` the note again if it still is one: Obsidian activates other leaves in reaction to a command. */
  keepNote(note: WorkspaceLeaf | null): void {
    if (note && this.isAttached(note) && this.isNoteCandidate(note)) this.note = note;
  }

  /** The note, as the core's State defines it. */
  private findNote(): WorkspaceLeaf | null {
    if (this.note && this.isAttached(this.note) && this.isNoteCandidate(this.note)) return this.note;
    // Without a root, Obsidian searches the main area and every pop-out window.
    const recent = this.app.workspace.getMostRecentLeaf();
    if (recent && this.isNoteCandidate(recent)) return recent;
    let first: WorkspaceLeaf | null = null;
    this.app.workspace.iterateRootLeaves((leaf) => {
      first ??= this.isNoteCandidate(leaf) ? leaf : null;
    });
    return first;
  }

  /** The chat, as the core's ChatPlace defines it. */
  private findChat(): WorkspaceLeaf | null {
    const leaves = this.app.workspace.getLeavesOfType(CHAT_VIEW);
    return leaves.find((leaf) => this.sidebarOf(leaf) !== null) ?? leaves[0] ?? null;
  }

  private placeOf(leaf: WorkspaceLeaf | null): ChatPlace {
    if (!leaf) return 'none';
    if (this.sidebarOf(leaf)) return 'sidebar';
    return leaf.getRoot() === this.app.workspace.rootSplit ? 'main' : 'window';
  }

  boxShown(claudian: Claudian): boolean {
    return this.boxLeaf(claudian) !== null;
  }

  /** The chat Claudian shows as the floating box, if any, whatever value its zen controller returns. */
  private boxLeaf(claudian: Claudian): WorkspaceLeaf | null {
    const leaf: unknown = claudian.zenMode.getActiveLeaf();
    return leaf instanceof WorkspaceLeaf ? leaf : null;
  }

  /**
   * The input of a chat view's active tab: null while the view is deferred or still restoring its
   * tabs, and a missing surface if a loaded view no longer offers it.
   */
  private composerOf(leaf: WorkspaceLeaf | null): ChatComposer | null {
    if (!leaf || leaf.isDeferred || leaf.view.getViewType() !== CHAT_VIEW) return null;
    const { view } = leaf;
    if (!isChatView(view)) throw new MissingSurface('view.getActiveTab');
    // Checked rather than trusted: the declared type is what Claudian returns today.
    const tab: unknown = view.getActiveTab();
    if (tab === null || tab === undefined) return null;
    const composer = member(tab, 'composer');
    assertComposer(composer);
    return composer;
  }

  /** The leaf whose input the cursor goes to: the floating box's chat while it is shown, else the chat. */
  private inputLeaf(claudian: Claudian, chat: WorkspaceLeaf | null): WorkspaceLeaf | null {
    return this.boxLeaf(claudian) ?? chat;
  }

  private targetComposer(claudian: Claudian, chat: WorkspaceLeaf | null): ChatComposer | null {
    return this.composerOf(this.inputLeaf(claudian, chat));
  }

  /** The workspace window keys go to: none with Obsidian in the background or its settings window in front. */
  private keyboardDoc(): Document | null {
    const { workspace } = this.app;
    const docs = new Set([workspace.containerEl.doc]);
    workspace.iterateAllLeaves((leaf) => docs.add(leaf.view.containerEl.doc));
    return [...docs].find((doc) => doc.hasFocus()) ?? null;
  }

  /**
   * Whether the leaf's window holds the cursor. A window that lost the keyboard keeps its focused element,
   * which is then no cursor; while no workspace window has the keyboard, the active leaf's window, the
   * last to have had it, still counts.
   */
  private hasKeyboard(leaf: WorkspaceLeaf): boolean {
    const doc = this.keyboardDoc() ?? this.activeLeaf()?.view.containerEl.doc;
    return leaf.view.containerEl.doc === doc;
  }

  /**
   * Whether the target input has the cursor and Claudian is still laying the chat out, or else the member they lack,
   * which stops only the commands needing it.
   */
  private inspectInput(
    claudian: Claudian,
    chat: WorkspaceLeaf | null,
  ): { readonly focused: boolean; readonly settling: boolean; readonly lacks: string | null } {
    const leaf = this.inputLeaf(claudian, chat);
    try {
      const focused = this.composerOf(leaf)?.isFocused() === true;
      const settling = chat !== null && this.layingOut(chat);
      return { focused: focused && leaf !== null && this.hasKeyboard(leaf), settling, lacks: null };
    } catch (error) {
      // A changed input is reported as state: it stops the commands that enter the input, and nothing else.
      if (error instanceof MissingSurface) return { focused: false, settling: false, lacks: error.surface };
      throw error;
    }
  }

  /**
   * Whether Claudian is still moving the chat into its dual-pane layout: it has marked the view's content element,
   * which it measures, and shows no tab yet, or one closing, in place of the preview that replaces the view's tabs and
   * focuses its own input. An opened tab counts as laid out, since no preview comes to replace one that a race or a
   * failure leaves active. The class, which is only observed, and the tab's state, which is TypeScript-public, are the
   * only signs of the layout and its end.
   */
  private layingOut(chat: WorkspaceLeaf): boolean {
    const { view } = chat;
    if (chat.isDeferred || !(view instanceof ItemView) || !view.contentEl.classList.contains(WIDE_LAYOUT)) return false;
    if (!isChatView(view)) throw new MissingSurface('view.getActiveTab');
    const tab: unknown = view.getActiveTab();
    // Between the tabs it unloads and the preview it shows, the view has no active tab.
    if (tab === null || tab === undefined) return true;
    const state = member(tab, 'lifecycleState');
    if (typeof state !== 'string') throw new MissingSurface('view.getActiveTab().lifecycleState');
    return state !== PREVIEW && state !== OPEN;
  }

  /**
   * Resolves once the chat's window has drawn a frame at the chat's final size, so that Claudian has measured the chat
   * and, wide enough, marked it for its dual-pane layout. Claudian measures in a frame only, so a window that draws
   * none leaves nothing to wait for: the wait ends at once for a hidden window, and at its limit, with the command
   * going on, for one that stops drawing meanwhile.
   */
  private drawn(leaf: WorkspaceLeaf): Promise<void> {
    const { signal } = this;
    const { containerEl } = leaf.view;
    const { win } = containerEl;
    if (signal.aborted) return Promise.reject(new Unloaded());
    if (win.document.visibilityState === 'hidden') return Promise.resolve();
    return new Promise((resolve, reject) => {
      const timer = window.setTimeout(() => {
        settle();
      }, SETTLE_TIMEOUT_MS);
      const onAbort = (): void => {
        settle(new Unloaded());
      };
      signal.addEventListener('abort', onAbort);
      function settle(error?: Error): void {
        window.clearTimeout(timer);
        signal.removeEventListener('abort', onAbort);
        if (error) reject(error);
        else resolve();
      }
      // An expanding sidebar animates its width; the chat has its final size once the animations around it end.
      void Promise.allSettled(resizing(containerEl).map((animation) => animation.finished)).then(() => {
        // Resize observations follow a frame's animation callbacks: the next frame's callback comes after them.
        win.requestAnimationFrame(() => {
          win.requestAnimationFrame(() => {
            settle();
          });
        });
      });
    });
  }

  private activeLeaf(): WorkspaceLeaf | null {
    return this.app.workspace.getActiveViewOfType(View)?.leaf ?? null;
  }

  /** The core's inNote; Obsidian focuses even a reading view inside the leaf. */
  private inNote(note: WorkspaceLeaf | null): boolean {
    if (note === null || !this.hasKeyboard(note)) return false;
    const { containerEl } = note.view;
    return containerEl.contains(containerEl.doc.activeElement);
  }

  /**
   * Whether giving the note the cursor took effect: the cursor is in its view or, for a view that holds no cursor
   * (an empty tab, a graph), the note is the active leaf and nothing else holds the cursor.
   */
  private noteTookCursor(note: WorkspaceLeaf): boolean {
    if (this.inNote(note)) return true;
    const { doc } = note.view.containerEl;
    const editable = note.view instanceof MarkdownView && note.view.getMode() === 'source';
    return !editable && this.hasKeyboard(note) && this.activeLeaf() === note && doc.activeElement === doc.body;
  }

  private notePlace(note: WorkspaceLeaf | null, chat: WorkspaceLeaf | null): NotePlace {
    if (!note) return 'none';
    if (note.view.containerEl.doc !== chat?.view.containerEl.doc) return 'elsewhere';
    // A tab group shows one leaf at a time, so the note's taking the cursor would hide a chat it shares one with.
    return note.parent === chat.parent ? 'shares-chat-tabs' : 'with-chat';
  }

  /**
   * `pinned` keeps a command on the note it started from: hiding a sidebar makes Obsidian activate a note
   * of the main window, which would otherwise take that note's place in the middle of the command.
   */
  observe(pinned: WorkspaceLeaf | null = null): Scene {
    const resolved = this.resolve();
    const status = classify(resolved.facts);
    const claudian = status.kind === 'ready' ? resolved.claudian : null;
    const chat = claudian ? this.findChat() : null;
    const note = pinned && this.isAttached(pinned) && this.isNoteCandidate(pinned) ? pinned : this.findNote();
    const sidebar = chat ? this.sidebarOf(chat) : null;
    const input = claudian ? this.inspectInput(claudian, chat) : { focused: false, settling: false, lacks: null };
    const chatVisible = chat !== null && !(sidebar?.collapsed ?? false) && chat.view.containerEl.isShown();
    const state: State = {
      claudian: status,
      chat: this.placeOf(chat),
      chatVisible,
      chatActive: chat !== null && this.activeLeaf() === chat,
      chatDeferred: chat?.isDeferred === true,
      chatSettling: chatVisible && input.settling,
      sidebarExpanded: sidebar !== null && !sidebar.collapsed,
      zenSetting: claudian?.settings.enableZenMode === true,
      boxShown: claudian !== null && this.boxShown(claudian),
      inChatInput: input.focused,
      inputLacks: input.lacks,
      note: this.notePlace(note, chat),
      inNote: this.inNote(note),
      newChat: claudian ? newChatPlace(claudian.settings.chatViewPlacement) : 'sidebar',
    };
    return { state, claudian, chat, note };
  }

  /**
   * Sets Claudian's zen setting, waiting no longer for Claudian than for any other effect. `when` is checked
   * inside Claudian's write queue, so the write happens only if it still holds there; an unchanged value is
   * not written. `saved` runs once a change is on disk, even after the wait has given up.
   */
  async writeZen(
    claudian: ZenWritable,
    value: boolean,
    when: (current: boolean) => boolean,
    saved: () => Promise<void>,
  ): Promise<void> {
    // An object, since recordZen reads the outcome after Claudian's queue has run the callback.
    const change = { made: false, value };
    const applied = Promise.resolve(
      claudian.providerHost.mutateSettingsConditionally((draft) => {
        // A Claudian turned off or reloaded since would save its stale settings over those in use.
        if (this.writableClaudian() !== claudian) return false;
        // The draft is Claudian's clone of its settings; one without a boolean setting comes from a Claudian of
        // another shape, which is never written.
        const current = draft.enableZenMode;
        change.made = typeof current === 'boolean' && current !== value && when(current);
        if (change.made) {
          draft.enableZenMode = value;
          this.unrecorded.add(change);
        }
        return change.made;
      }),
    );
    const commit = this.recordZen(claudian, change, applied, saved);
    // Only pendingZen() follows these copies; the caller below gets the failure itself.
    this.lastWrite = { value, landed: applied.then(ignore, ignore), recorded: commit.then(ignore, ignore) };
    await this.bounded(commit, 'Claudian did not save its settings', CHAT_TIMEOUT_MS);
  }

  /**
   * Waits, as long as for any write, for Claudian to land or fail the last zen write. If it does not, returns the value
   * of the write Claudian is saving, else that of the last write: one Claudian takes up after this plugin unloads is
   * declined there.
   */
  async pendingZen(): Promise<boolean | null> {
    const write = this.lastWrite;
    if (write === null) return null;
    let timer = 0;
    const limit = new Promise<boolean>((resolve) => {
      timer = window.setTimeout(() => {
        resolve(false);
      }, CHAT_TIMEOUT_MS);
    });
    try {
      if (!(await Promise.race([write.landed.then(() => true), limit]))) {
        return [...this.unrecorded].at(-1)?.value ?? write.value;
      }
    } finally {
      window.clearTimeout(timer);
    }
    // Claudian is done with the write; what remains is this plugin's record of it, which the restore reads.
    await write.recorded;
    return null;
  }

  /** Records a change once Claudian has saved it, even after the wait for it has given up. */
  private async recordZen(
    claudian: ZenWritable,
    change: { readonly made: boolean; readonly value: boolean },
    applied: Promise<void>,
    saved: () => Promise<void>,
  ): Promise<void> {
    try {
      await applied;
    } finally {
      // Claudian saves a changed draft before it applies it, and rejects when applying fails: the setting
      // it then holds tells whether the write was made.
      const landed = change.made && claudian.settings.enableZenMode === change.value;
      // In one step with the record's update, which `saved` starts with, so that no observation falls between them.
      this.unrecorded.delete(change);
      if (landed) await saved();
    }
    if (this.writableClaudian() !== claudian) throw new Gone();
  }

  /** Whether the setting holds the value of a write of this plugin's that is yet to be recorded. */
  awaitsRecording(current: boolean): boolean {
    return [...this.unrecorded].some((write) => write.value === current);
  }

  /**
   * Waits, as long as for any write, until Claudian has finished every settings write it holds, among them one an
   * earlier load of this plugin asked for before an update or a reload: a conditional write that changes nothing takes
   * its turn behind them, and that load queues the save of its record before this one's turn comes. No public API
   * waits for Claudian's settings queue.
   */
  async settleWrites(): Promise<void> {
    const claudian = this.writableClaudian();
    if (claudian === null) return;
    await this.bounded(
      Promise.resolve(claudian.providerHost.mutateSettingsConditionally(() => false)),
      'Claudian did not finish its settings writes',
      CHAT_TIMEOUT_MS,
    );
  }

  /** Claudian's code runs inside this work and may never finish, so the wait for it has a limit too. */
  private async bounded(work: Promise<void>, what: string, timeoutMs: number): Promise<void> {
    let timer = 0;
    const expiry = new Promise<never>((_resolve, reject) => {
      timer = window.setTimeout(() => {
        reject(new Timeout(what, timeoutMs));
      }, timeoutMs);
    });
    try {
      await Promise.race([work, expiry]);
    } finally {
      window.clearTimeout(timer);
    }
  }

  /** Takes a shown box down at once without saving anything, ahead of the write that keeps it down. */
  hideBoxNow(claudian: Claudian): void {
    if (this.boxShown(claudian)) claudian.zenMode.toggleVisibility();
  }

  /** With no box shown, the toggle only clears a hide Claudian keeps, which would keep the box away. */
  clearHide(claudian: ZenWritable): void {
    if (isClaudian(claudian) && !this.boxShown(claudian)) claudian.zenMode.toggleVisibility();
  }

  private async createChat(claudian: Claudian): Promise<void> {
    // Claudian opens a new chat the same way, at the place its setting names; the core stops at any other value.
    const placement = claudian.settings.chatViewPlacement;
    const leaf = isPlacement(placement) ? NEW_LEAF[placement](this.app.workspace) : null;
    if (!leaf) throw new Error(`Obsidian has no leaf for a new chat at "${asText(placement)}"`);
    await this.bounded(
      leaf.setViewState({ type: CHAT_VIEW, active: true }),
      'Claudian did not open the chat',
      CHAT_TIMEOUT_MS,
    );
  }

  /** The chat's view has loaded and shows a tab, so whether its input has every member is known. */
  private chatSettled(leaf: WorkspaceLeaf): boolean {
    if (leaf.isDeferred) return false;
    try {
      return this.composerOf(leaf) !== null;
    } catch (error) {
      // A missing member is an answer too: the next observation names it.
      if (error instanceof MissingSurface) return true;
      throw error;
    }
  }

  /**
   * Makes a leaf active and focused. Only Obsidian can raise its windows, which it does for the leaf it
   * focuses; while keys go to another of its windows, this waits for the leaf's window to take them.
   */
  private async activate(leaf: WorkspaceLeaf): Promise<void> {
    const { doc } = leaf.view.containerEl;
    const from = this.keyboardDoc();
    this.app.workspace.setActiveLeaf(leaf, { focus: true });
    if (from === null || from === doc) return;
    await this.until(() => doc.hasFocus(), 'Obsidian did not bring the window forward', SETTLE_TIMEOUT_MS);
  }

  private async focusNote(note: WorkspaceLeaf): Promise<void> {
    await this.activate(note);
    if (note.view instanceof MarkdownView && note.view.getMode() === 'source') note.view.editor.focus();
    await this.until(() => this.noteTookCursor(note), 'the cursor did not reach the note', SETTLE_TIMEOUT_MS);
  }

  /**
   * Performs one step's action and waits until its effect can be observed, naming what did not happen if
   * the wait gives up; `zen` writes Claudian's zen setting.
   */
  async perform(
    step: Extract<Step, { kind: 'act' }>,
    scene: Scene,
    zen: (claudian: ZenWritable, value: boolean) => Promise<void>,
  ): Promise<void> {
    const claudian = this.required(scene.claudian, 'Claudian');
    const { chat, note } = scene;
    // A Claudian turned off or reloaded under the command leaves nothing to wait for.
    const wait = (condition: () => boolean, what: string, timeoutMs: number): Promise<void> =>
      this.until(
        () => {
          if (this.readyClaudian() !== claudian) throw new Gone();
          return condition();
        },
        what,
        timeoutMs,
      );
    const drawn = async (leaf: WorkspaceLeaf): Promise<void> => {
      await this.drawn(leaf);
      if (this.readyClaudian() !== claudian) throw new Gone();
    };
    switch (step.action) {
      case 'box-off':
        this.hideBoxNow(claudian);
        if (claudian.settings.enableZenMode) await zen(claudian, false);
        await wait(
          () => !this.boxShown(claudian) && !claudian.settings.enableZenMode,
          'the floating box did not go away',
          SETTLE_TIMEOUT_MS,
        );
        return;
      case 'box-on':
        this.clearHide(claudian);
        if (!claudian.settings.enableZenMode) await zen(claudian, true);
        await wait(() => this.boxShown(claudian), 'the floating box did not appear', CHAT_TIMEOUT_MS);
        return;
      case 'create-chat': {
        await this.createChat(claudian);
        await wait(() => this.findChat() !== null, 'the chat did not appear', CHAT_TIMEOUT_MS);
        const created = this.findChat();
        if (created) await drawn(created);
        return;
      }
      case 'load-chat': {
        const leaf = this.required(chat, 'the chat');
        await this.bounded(leaf.loadIfDeferred(), 'Obsidian did not load the chat', CHAT_TIMEOUT_MS);
        await wait(() => this.chatSettled(leaf), "the chat's input did not appear", CHAT_TIMEOUT_MS);
        await drawn(leaf);
        return;
      }
      case 'reveal-chat': {
        const leaf = this.required(chat, 'the chat');
        // One call brings the chat on screen: revealing also expands a collapsed sidebar and selects the chat's tab.
        await this.bounded(this.app.workspace.revealLeaf(leaf), 'Obsidian did not reveal the chat', CHAT_TIMEOUT_MS);
        await wait(() => this.observe().state.chatVisible, 'the chat did not come into view', CHAT_TIMEOUT_MS);
        await drawn(leaf);
        return;
      }
      case 'settle-chat': {
        const leaf = this.required(chat, 'the chat');
        await wait(() => !this.layingOut(leaf), 'Claudian did not finish its dual-pane layout', CHAT_TIMEOUT_MS);
        return;
      }
      case 'collapse-sidebar':
        // The flag flips at once while the sidebar animates; the next observation reads the flag.
        this.required(chat ? this.sidebarOf(chat) : null, "the chat's sidebar").collapse();
        return;
      case 'focus-note':
        await this.focusNote(this.required(note, 'the note'));
        return;
      case 'focus-chat-input': {
        const input = (): ChatComposer | null => this.targetComposer(claudian, chat);
        await wait(() => input()?.isVisible() === true, "the chat's input did not appear", CHAT_TIMEOUT_MS);
        const leaf = this.required(this.inputLeaf(claudian, chat), 'the chat');
        // A chat in another window than the one keys go to is activated, which raises its window; in the
        // window in use, activating it would blur the note and lose Claudian's way back there.
        if (!this.hasKeyboard(leaf)) await this.activate(leaf);
        // Claudian focuses its own input as a chat loads or takes its dual-pane layout; toggled then, the input
        // would send the cursor away. Where the way back goes through the note, the note takes the cursor first.
        const entered = this.required(input(), "the chat's input").isFocused();
        if (entered && step.throughNote) await this.focusNote(this.required(note, 'the note'));
        // Entered through its own toggle, the input records the way back for Claudian's "Toggle chat input focus".
        if (!entered || step.throughNote) this.required(input(), "the chat's input").toggleFocus();
        // A window just raised can hold the cursor before the one it replaced lets the keyboard go.
        await wait(
          () => input()?.isFocused() === true && this.hasKeyboard(leaf),
          "the cursor did not reach the chat's input",
          SETTLE_TIMEOUT_MS,
        );
        return;
      }
    }
  }

  /** What an action needs and the scene it was decided on should hold. */
  private required<T>(value: T | null, what: string): T {
    if (value === null) throw new Error(`${what} is missing`);
    return value;
  }

  /**
   * Resolves once `condition` holds, re-checking on every event that can change what this plugin
   * observes: workspace events, DOM changes, focus moves, windows taking or losing the keyboard, and
   * finished transitions, in every window.
   */
  until(condition: () => boolean, what: string, timeoutMs: number): Promise<void> {
    const { signal } = this;
    if (signal.aborted) return Promise.reject(new Unloaded());
    if (condition()) return Promise.resolve();
    const { workspace } = this.app;
    return new Promise((resolve, reject) => {
      const docs = new Set<Document>([workspace.containerEl.doc]);
      workspace.iterateAllLeaves((leaf) => docs.add(leaf.view.containerEl.doc));
      const observer = new MutationObserver(check);
      const refs = [
        workspace.on('resize', check),
        workspace.on('layout-change', check),
        workspace.on('active-leaf-change', check),
        workspace.on('css-change', check),
      ];
      const timer = window.setTimeout(() => {
        settle(new Timeout(what, timeoutMs));
      }, timeoutMs);
      const onAbort = (): void => {
        settle(new Unloaded());
      };
      signal.addEventListener('abort', onAbort);
      for (const doc of docs) {
        observer.observe(doc.body, { subtree: true, childList: true, attributes: true });
        doc.addEventListener('focusin', check, true);
        doc.addEventListener('transitionend', check, true);
        doc.defaultView?.addEventListener('focus', check);
        doc.defaultView?.addEventListener('blur', check);
      }
      function settle(error?: Error): void {
        window.clearTimeout(timer);
        signal.removeEventListener('abort', onAbort);
        observer.disconnect();
        for (const ref of refs) workspace.offref(ref);
        for (const doc of docs) {
          doc.removeEventListener('focusin', check, true);
          doc.removeEventListener('transitionend', check, true);
          doc.defaultView?.removeEventListener('focus', check);
          doc.defaultView?.removeEventListener('blur', check);
        }
        if (error) reject(error);
        else resolve();
      }
      function check(): void {
        try {
          if (condition()) settle();
        } catch (error) {
          // A surface that vanished mid-wait ends the wait with its error instead of escaping from an event handler.
          settle(error instanceof Error ? error : new Error(String(error)));
        }
      }
    });
  }

  /** The main area's element, where Claudian attaches the floating box; no API reports the box. */
  centralHost(): Element | null {
    return this.app.workspace.containerEl.querySelector(CENTRAL_HOST);
  }
}
