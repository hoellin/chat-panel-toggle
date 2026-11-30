// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Tristan Hoellinger

// What the tests use of Obsidian's and Claudian's undocumented surfaces, typed for this test
// program only; the plugin checks each surface itself before use.

// Inside the augmentation below, Obsidian's own names resolve without an import.
import type { Plugin, WorkspaceLeaf } from 'obsidian';

export interface ChatComposer {
  isFocused(): boolean;
  isVisible(): boolean;
  toggleFocus(): void;
}

export interface ClaudianInternals extends Plugin {
  settings?: { enableZenMode: boolean; chatViewPlacement: string };
  settingsCoordinator?: { mutate(mutation: (draft: { enableZenMode: boolean }) => void): Promise<void> };
  providerHost?: {
    mutateSettings(mutation: (draft: Record<string, unknown>) => Promise<void>): Promise<void>;
    mutateSettingsConditionally(
      mutation: (draft: Record<string, unknown>) => boolean | Promise<boolean>,
    ): Promise<void>;
  };
  zenMode: { getActiveLeaf(): WorkspaceLeaf | null; toggleVisibility(): boolean };
}

declare global {
  interface Window {
    /** Obsidian's Electron window for this window: focused only while the system gives it the keyboard. */
    readonly electronWindow?: {
      isFocused(): boolean;
      show(): void;
      blur(): void;
      setBounds(bounds: { x: number; y: number; width: number; height: number }): void;
      getBounds(): unknown;
      getNormalBounds(): unknown;
      getMinimumSize(): unknown;
      getMaximumSize(): unknown;
      isFullScreen(): boolean;
      isSimpleFullScreen(): boolean;
      isMaximized(): boolean;
      isMinimized(): boolean;
      isVisible(): boolean;
      isResizable(): boolean;
      setFullScreen(flag: boolean): void;
      unmaximize(): void;
      setSize(width: number, height: number): void;
      readonly webContents: { setIgnoreMenuShortcuts(ignore: boolean): void };
    };
  }
}

declare module 'obsidian' {
  interface Vault {
    /** Obsidian's own options, such as whether its settings open in a window of their own. */
    getConfig(key: string): unknown;
    setConfig(key: string, value: unknown): void;
  }
  interface View {
    /** Present on Claudian's chat view only. */
    getActiveTab?(): { composer?: ChatComposer } | null;
  }
  interface App {
    plugins: {
      manifests: Record<string, PluginManifest | undefined>;
      enabledPlugins: Set<string>;
      getPlugin(id: 'realclaudian'): ClaudianInternals | null;
      getPlugin(id: string): Plugin | null;
      disablePluginAndSave(id: string): Promise<boolean>;
      /** Loads a plugin without saving it as enabled; `isUserEnabled` as when Obsidian updates a plugin. */
      enablePlugin(id: string, isUserEnabled?: boolean): Promise<boolean>;
      /** Unloads a plugin without saving it as disabled, leaving its views in place. */
      disablePlugin(id: string): Promise<void>;
      /** Disables a plugin as a person does, then deletes its folder. */
      uninstallPlugin(id: string): Promise<void>;
      /** Reads every plugin's manifest again, as Obsidian does once it has installed or updated a plugin. */
      loadManifests(): Promise<void>;
    };
    commands: {
      commands: Record<string, Command | undefined>;
      executeCommandById(id: string): boolean;
    };
    /**
     * Obsidian's settings, a modal that can open in a window of its own; there, only `modalEl` moves into that window.
     * `pluginTabs` holds the settings tab of each plugin that adds one, under the plugin's id.
     */
    setting: {
      open(): void;
      close(): void;
      readonly modalEl: HTMLElement;
      readonly pluginTabs: readonly { readonly id: string }[];
    };
    hotkeyManager: {
      defaultKeys: Record<string, { modifiers: string[]; key: string }[] | undefined>;
      /** A copy of the custom hotkeys since Obsidian 1.15.1. */
      readonly customKeys: Record<string, { modifiers: string[]; key: string }[] | undefined>;
    };
  }
}
