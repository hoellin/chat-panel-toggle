// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Tristan Hoellinger

// Every undocumented surface this plugin relies on, in one place. None is trusted as declared:
// src/adapter.ts checks each member against the running app before every use and names the first
// one missing in a notice. Claudian's id, its view type, a tab's state, or a piece of markup
// that changed raises no notice of its own, since nothing tells one renamed from one not there;
// the end-to-end contract spec names such a change. The README lists them all with the versions
// checked.

import type { WorkspaceLeaf } from 'obsidian';

declare module 'obsidian' {
  interface App {
    /** Obsidian's plugin registry, which no public API replaces. */
    readonly plugins?: unknown;
  }
}

/** The members of Obsidian's plugin registry this plugin reads. */
export interface PluginRegistry {
  readonly manifests: Readonly<Record<string, unknown>>;
  readonly enabledPlugins: ReadonlySet<string>;
  getPlugin(id: string): unknown;
}

/** Claudian's manifest id, which differs from its name. */
export type ClaudianId = 'realclaudian';

/** Claudian's view type, which Obsidian also stores in saved workspace layouts. */
export type ChatViewType = 'claudian-view';

/**
 * The main area's element, a direct child of `workspace.containerEl`. Claudian adds its floating box to it as a
 * direct child, and marks it with a class while the box is shown. Observed only.
 */
export type CentralHost = ':scope > .workspace-split.mod-root';

/**
 * The class Claudian gives a chat view's content element once it has chosen its dual-pane layout, from 600 px wide; the
 * preview that layout shows replaces the view's tabs a moment later. Observed only.
 */
export type WideLayout = 'claudian-wide-session-layout';

/** The `lifecycleState` of the preview that the dual-pane layout shows in place of the view's tabs. */
export type PreviewState = 'provisional';
/** The `lifecycleState` of an opened tab, which the dual-pane layout keeps active only after a race or a failure. */
export type OpenState = 'open';

/** Where Claudian opens a new chat, among the values of its setting this plugin knows. */
export type ChatPlacement = 'right-sidebar' | 'left-sidebar' | 'main-tab';

/** The members of Claudian that a write of its zen setting needs, all TypeScript-public. */
export interface ZenWritable {
  /** Claudian's live, committed settings. */
  readonly settings: { readonly enableZenMode: boolean };
  /** Commits a settings change, which saves it and applies it. */
  readonly providerHost: {
    mutateSettingsConditionally(mutation: (draft: Record<string, unknown>) => boolean): Promise<void>;
  };
}

/** The members of the Claudian plugin this plugin uses. */
export interface Claudian extends ZenWritable {
  readonly manifest: { readonly version: string };
  /** TypeScript-public; the placement is checked against the known values where a chat is created. */
  readonly settings: { readonly enableZenMode: boolean; readonly chatViewPlacement: unknown };
  /** Private: Claudian's floating box (zen mode). */
  readonly zenMode: {
    getActiveLeaf(): WorkspaceLeaf | null;
    toggleVisibility(): boolean;
  };
}

/** TypeScript-public members of a Claudian chat view. */
export interface ChatView {
  /** The tab on screen, null while the view restores its tabs or changes its layout. */
  getActiveTab(): { readonly composer: ChatComposer; readonly lifecycleState: unknown } | null;
}

/** TypeScript-public members of the input of a Claudian chat view's active tab. */
export interface ChatComposer {
  isFocused(): boolean;
  isVisible(): boolean;
  /** Focuses the input and records where the cursor was; pressed again, returns there. */
  toggleFocus(): void;
}
