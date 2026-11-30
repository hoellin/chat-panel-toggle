// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Tristan Hoellinger

// Every decision lives here, apart from Obsidian and Claudian, so that tests can cover the
// whole state space; the adapter only observes, acts, and waits.

export type Version = readonly [major: number, minor: number, patch: number];

/** The oldest Claudian release the plugin supports, on which the whole end-to-end suite passes. */
const FLOOR: Version = [2, 3, 26];
export const CLAUDIAN_FLOOR = FLOOR.join('.');

/**
 * The numbers of a version of the form x.y.z, with or without a suffix after - or +. Claudian has published releases
 * such as 2.0.4-fix-selection, whose suffix names a build of that release.
 */
export function parseVersion(text: string): Version | null {
  const match = /^(\d+)\.(\d+)\.(\d+)(?:[-+].*)?$/.exec(text);
  return match ? [Number(match[1]), Number(match[2]), Number(match[3])] : null;
}

export function isAtLeast([major, minor, patch]: Version, [floorMajor, floorMinor, floorPatch]: Version): boolean {
  return (major - floorMajor || minor - floorMinor || patch - floorPatch) >= 0;
}

export interface ClaudianFacts {
  /** The first undocumented Obsidian surface this plugin needs that Obsidian lacks. */
  readonly obsidianLacks: string | null;
  /** Obsidian knows Claudian's manifest or holds an instance of it. */
  readonly installed: boolean;
  /** Obsidian lists Claudian as enabled. */
  readonly enabled: boolean;
  /** Obsidian holds a Claudian instance: loading, loaded, or one whose load failed. */
  readonly present: boolean;
  /** Claudian holds its settings. */
  readonly loaded: boolean;
  readonly version: string | null;
  /** The first member this plugin needs that Claudian lacks, or holds with a value it cannot use. */
  readonly missing: string | null;
}

export type ClaudianStatus =
  | { readonly kind: 'obsidian-lacks'; readonly missing: string }
  | { readonly kind: 'absent' }
  | { readonly kind: 'disabled' }
  | { readonly kind: 'not-loaded' }
  | { readonly kind: 'unreadable-version'; readonly version: string | null }
  | { readonly kind: 'too-old'; readonly version: string }
  | { readonly kind: 'incompatible'; readonly version: string; readonly missing: string }
  | { readonly kind: 'ready'; readonly version: string };

export function classify(facts: ClaudianFacts): ClaudianStatus {
  // Without Obsidian's registries nothing about Claudian can be known.
  if (facts.obsidianLacks !== null) return { kind: 'obsidian-lacks', missing: facts.obsidianLacks };
  if (!facts.installed) return { kind: 'absent' };
  // Obsidian lists a plugin the person turns on only once it has loaded, so one it holds counts as on.
  if (!facts.enabled && !facts.present) return { kind: 'disabled' };
  // A load still running and one that failed look the same from outside.
  if (!facts.loaded) return { kind: 'not-loaded' };
  const { version } = facts;
  if (version === null) return { kind: 'unreadable-version', version };
  const parsed = parseVersion(version);
  if (!parsed) return { kind: 'unreadable-version', version };
  // An older release may lack surfaces too; its age is the useful thing to report.
  if (!isAtLeast(parsed, FLOOR)) return { kind: 'too-old', version };
  if (facts.missing !== null) return { kind: 'incompatible', version, missing: facts.missing };
  return { kind: 'ready', version };
}

/** Where the chat is: the first Claudian chat view in a sidebar, else the first one. */
export type ChatPlace = 'none' | 'sidebar' | 'main' | 'window';

/**
 * Where the note is, seen from the chat: in the chat's window but another tab group, where Claudian's focus toggle
 * can return to it with the chat still on screen; in the chat's tab group, where taking the cursor hides the chat;
 * or in another window, which the toggle cannot reach.
 */
export type NotePlace = 'none' | 'with-chat' | 'shares-chat-tabs' | 'elsewhere';

/**
 * Where Claudian opens a new chat: in a sidebar, in the main area, or at a place this plugin does not know; `lacks`
 * names the setting that says where, when it holds no text to read a place from.
 */
export type NewChatPlace = 'sidebar' | 'main' | { readonly unknown: string } | { readonly lacks: string };

export interface State {
  readonly claudian: ClaudianStatus;
  readonly chat: ChatPlace;
  /** On screen: for a sidebar chat, the active tab of its expanded sidebar; elsewhere, the shown tab of its group. */
  readonly chatVisible: boolean;
  /** The chat is the active leaf. */
  readonly chatActive: boolean;
  /** Obsidian has not loaded the chat's view, as it leaves a chat in a collapsed sidebar at startup. */
  readonly chatDeferred: boolean;
  /**
   * Claudian is still moving the chat on screen into its dual-pane layout, which replaces the chat's tabs and their
   * inputs with a preview, and focuses the preview's input.
   */
  readonly chatSettling: boolean;
  /** The sidebar holding the chat is expanded; meaningful for a sidebar chat only. */
  readonly sidebarExpanded: boolean;
  /** Claudian's committed `enableZenMode`. */
  readonly zenSetting: boolean;
  readonly boxShown: boolean;
  /**
   * The cursor is in the chat's input, the floating box's while it is shown, in the workspace window keys go to, else
   * in the active leaf's window.
   */
  readonly inChatInput: boolean;
  /** The first member of the chat's input this plugin needs that the input lacks. */
  readonly inputLacks: string | null;
  /** The note: the last active leaf outside the sidebars that is not a chat, else the main area's first such leaf. */
  readonly note: NotePlace;
  /** The cursor is in the note's view, in the workspace window keys go to, else in the active leaf's window. */
  readonly inNote: boolean;
  readonly newChat: NewChatPlace;
}

/** What a run has already done that observation cannot show. */
export interface Done {
  /** It took the step that moves the cursor into the chat's input. */
  readonly input: boolean;
  /** It took the step that gives the note the cursor, which a view without a cursor cannot show. */
  readonly note: boolean;
}

export type Command = 'panel' | 'box';
export type Goal = 'show-panel' | 'hide-panel' | 'show-box' | 'hide-box' | 'box-off';
export type Action =
  | 'box-off'
  | 'box-on'
  | 'create-chat'
  | 'load-chat'
  | 'reveal-chat'
  | 'settle-chat'
  | 'collapse-sidebar'
  | 'focus-note'
  | 'focus-chat-input';
export type Step =
  | { readonly kind: 'act'; readonly action: Exclude<Action, 'focus-chat-input'> }
  /** `throughNote`: the cursor enters from the note, so that Claudian's focus toggle records the way back there. */
  | { readonly kind: 'act'; readonly action: 'focus-chat-input'; readonly throughNote: boolean }
  | { readonly kind: 'notice'; readonly message: string }
  | { readonly kind: 'done' };

const DONE: Step = { kind: 'done' };
const act = (action: Exclude<Action, 'focus-chat-input'>): Step => ({ kind: 'act', action });
const notice = (message: string): Step => ({ kind: 'notice', message });

/** Claudian may run, and show the box, in each of these states, so even the background checks report them. */
const RUNNING_BUT_UNUSABLE: readonly ClaudianStatus['kind'][] = [
  'obsidian-lacks',
  'unreadable-version',
  'too-old',
  'incompatible',
];

export function goalOf(command: Command, state: State): Goal {
  if (command === 'box') return state.boxShown ? 'hide-box' : 'show-box';
  // A chat outside the sidebars can never be hidden, so the panel command moves between it and the note.
  const shown = state.chat === 'sidebar' ? state.chatVisible : state.chatActive || state.inChatInput;
  return state.chat !== 'none' && shown ? 'hide-panel' : 'show-panel';
}

/** Only the box command wants the box; every other goal turns it off. */
export function wantsBox(goal: Goal): boolean {
  return goal === 'show-box';
}

/** The next action towards `goal`; the adapter observes again after each one. */
export function next(goal: Goal, state: State, done: Done): Step {
  const { claudian } = state;
  if (claudian.kind !== 'ready') {
    if (goal === 'box-off' && !RUNNING_BUT_UNUSABLE.includes(claudian.kind)) return DONE;
    return notice(claudianNotice(claudian));
  }
  const zenOn = state.zenSetting || state.boxShown;
  switch (goal) {
    case 'box-off':
      return zenOn ? act('box-off') : DONE;
    case 'hide-box':
      return zenOn ? act('box-off') : toNote(state, done);
    case 'show-panel':
      // Zen goes off first, so that the box cannot take the chat's place while its sidebar moves.
      if (zenOn) return act('box-off');
      if (state.chat === 'none') return create(state, claudian.version);
      // Loading the view tells whether its input can be used, before the chat comes on screen.
      if (state.chatDeferred) return act('load-chat');
      if (state.inputLacks !== null) return lacking(claudian.version, state.inputLacks);
      if (!state.chatVisible) return act('reveal-chat');
      // Entered before the layout replaced it, the input would leave Claudian's focus toggle no way back.
      if (state.chatSettling) return act('settle-chat');
      return enterChat(state, done);
    case 'hide-panel':
      if (zenOn) return act('box-off');
      if (state.chat === 'sidebar' && state.sidebarExpanded) return act('collapse-sidebar');
      // Outside the sidebars the chat stays on screen: without a note, the command has nothing to do.
      if (state.chat !== 'sidebar' && state.note === 'none') return notice(NO_NOTE);
      // Claudian focuses the preview's input when its layout ends, which would take the cursor back from the note.
      if (state.chatSettling) return act('settle-chat');
      return toNote(state, done);
    case 'show-box':
      if (state.chat === 'none') {
        if (state.newChat === 'main') return notice(NEW_CHAT_OUTSIDE_SIDEBARS);
        return create(state, claudian.version);
      }
      if (state.chat !== 'sidebar') return notice(BOX_NEEDS_SIDEBAR);
      if (state.chatDeferred) return act('load-chat');
      if (state.inputLacks !== null) return lacking(claudian.version, state.inputLacks);
      if (state.sidebarExpanded) return act('collapse-sidebar');
      if (!state.boxShown) return act('box-on');
      return enterChat(state, done);
  }
}

/** Creates the chat where Claudian would, if this plugin knows the place. */
function create(state: State, version: string): Step {
  const { newChat } = state;
  if (typeof newChat !== 'object') return act('create-chat');
  if ('lacks' in newChat) return lacking(version, newChat.lacks);
  return notice(unknownPlacementNotice(version, newChat.unknown));
}

/** A show command stops at a member of Claudian it cannot use, before the chat comes on screen. */
function lacking(version: string, missing: string): Step {
  return notice(claudianNotice({ kind: 'incompatible', version, missing }));
}

/** Leaves the chat: the cursor goes to the note, when there is one. */
function toNote(state: State, done: Done): Step {
  return state.inNote || state.note === 'none' || done.note ? DONE : act('focus-note');
}

function enterChat(state: State, done: Done): Step {
  // Claudian's focus toggle returns where the cursor was when it entered through it, within the input's window: the
  // note takes the cursor first wherever the toggle can return to it with the chat still on screen.
  const throughNote = state.note === 'with-chat';
  // An input Claudian focused by itself recorded no way back, so the cursor enters again where there can be one.
  if (state.inChatInput && (done.input || !throughNote)) return DONE;
  if (throughNote && !state.inNote && !done.note) return act('focus-note');
  return { kind: 'act', action: 'focus-chat-input', throughNote };
}

export interface BoxChange {
  readonly wanted: boolean;
  readonly turnOff: boolean;
}

/**
 * A box that appears unasked is turned off; a wanted box that goes away by any other route
 * stops being wanted, and zen goes off so that collapsing a sidebar cannot bring it back.
 */
export function afterBoxChange(wanted: boolean, shown: boolean): BoxChange {
  if (shown) return { wanted, turnOff: !wanted };
  return { wanted: false, turnOff: wanted };
}

/** What this plugin did to Claudian's `enableZenMode`, saved so that unloading can undo it. */
export interface ZenRecord {
  /** The setting before this plugin's writes, which unloading restores. */
  readonly originalZen: boolean;
  /** The value this plugin last wrote: a setting that differs from it has been changed since. */
  readonly lastZen: boolean;
}

/** The record in this plugin's saved data; anything else reads as no record. */
export function readRecord(saved: unknown): ZenRecord | null {
  if (typeof saved !== 'object' || saved === null) return null;
  const originalZen: unknown = Reflect.get(saved, 'originalZen');
  const lastZen: unknown = Reflect.get(saved, 'lastZen');
  return typeof originalZen === 'boolean' && typeof lastZen === 'boolean' ? { originalZen, lastZen } : null;
}

/**
 * The data restoring leaves: an empty object. Obsidian reads a missing file as null, and one it cannot read or parse
 * as undefined, after logging the error.
 */
export function isCleared(saved: unknown): boolean {
  return typeof saved === 'object' && saved !== null && !Array.isArray(saved) && Object.keys(saved).length === 0;
}

export function sameRecord(a: ZenRecord | null, b: ZenRecord | null): boolean {
  return a === null || b === null ? a === b : a.originalZen === b.originalZen && a.lastZen === b.lastZen;
}

/** The record once this plugin has changed the setting to `value`, from its opposite. */
export function afterWrite(record: ZenRecord | null, value: boolean): ZenRecord {
  // The replaced value is the original, unless this plugin wrote it: a setting changed since starts afresh.
  return { originalZen: record?.lastZen === !value ? record.originalZen : !value, lastZen: value };
}

/**
 * The record once the setting has been seen: changed since this plugin last wrote it, the setting belongs to the person
 * again, and the record goes, so that a later change back cannot pass for this plugin's own value. `own` says that the
 * setting holds a write of this plugin's still to be recorded, which is no change by hand.
 */
export function observedRecord(record: ZenRecord | null, current: boolean, own: boolean): ZenRecord | null {
  return record !== null && current !== record.lastZen && !own ? null : record;
}

/** The `enableZenMode` to restore when this plugin unloads, or null to leave Claudian's setting alone. */
export function restoreValue(record: ZenRecord | null, current: boolean): boolean | null {
  return record !== null && current === record.lastZen && current !== record.originalZen ? record.originalZen : null;
}

/** What turning this plugin off does to Claudian's zen setting. */
export type RestoreStep =
  | { readonly kind: 'write'; readonly value: boolean }
  | { readonly kind: 'tell'; readonly value: boolean }
  | { readonly kind: 'none' };

const NO_RESTORE: RestoreStep = { kind: 'none' };

/**
 * The restore when this plugin is turned off, from `pending`, the value of a write Claudian may still land, and
 * `current`, the setting, or null when Claudian cannot take a write. Nothing is written over a write whose outcome is
 * unknown, or through a Claudian that cannot take it: the person is told the value to set instead.
 */
export function restoreStep(record: ZenRecord | null, pending: boolean | null, current: boolean | null): RestoreStep {
  // A pending write of the value the setting holds changes nothing, landed or declined. Any other gives the value the
  // setting must end with whether or not that write lands, computed as if it lands.
  if (pending !== null && pending !== current) return { kind: 'tell', value: afterWrite(record, pending).originalZen };
  if (record === null) return NO_RESTORE;
  // A Claudian that cannot take a write is taken to hold the setting as this plugin left it.
  const value = restoreValue(record, current ?? record.lastZen);
  if (value === null) return NO_RESTORE;
  return current === null || pending !== null ? { kind: 'tell', value } : { kind: 'write', value };
}

const NEEDS = `Chat panel toggle needs Claudian ${CLAUDIAN_FLOOR} or later.`;

export function claudianNotice(status: Exclude<ClaudianStatus, { kind: 'ready' }>): string {
  switch (status.kind) {
    case 'obsidian-lacks':
      return `This version of Obsidian has no ${status.missing} that Chat panel toggle can use.`;
    case 'absent':
      return `Claudian is not installed. ${NEEDS}`;
    case 'disabled':
      return 'Claudian is turned off. Chat panel toggle needs it turned on.';
    case 'not-loaded':
      return 'Claudian has not loaded: it is still loading, or failed to load. Chat panel toggle needs it loaded.';
    case 'unreadable-version':
      return status.version === null
        ? `Claudian reports no version. ${NEEDS}`
        : `Claudian reports version "${status.version}", which is not of the form x.y.z. ${NEEDS}`;
    case 'too-old':
      return `Claudian ${status.version} is installed. ${NEEDS}`;
    case 'incompatible':
      return `Claudian ${status.version} has no ${status.missing} that Chat panel toggle can use.`;
  }
}

export function unknownPlacementNotice(version: string, placement: string): string {
  return `Claudian ${version} opens new chats at "${placement}", which Chat panel toggle does not know.`;
}

/** At turn-off, with Claudian unable to take the write: the value to set by hand. */
export function unrestoredNotice(original: boolean): string {
  const value = original ? 'on' : 'off';
  return (
    `Chat panel toggle could not turn Claudian's "Enable zen mode" back ${value}, since Claudian cannot take the ` +
    `change now. Turn it ${value} in Claudian's settings.`
  );
}

export const RECORD_NOT_SAVED =
  'Chat panel toggle could not save its record of Claudian\'s "Enable zen mode" in data.json, so once Obsidian ' +
  'restarts or Chat panel toggle updates or reloads, turning it off may not restore the setting.';

export const RECORD_NOT_EMPTIED =
  'Chat panel toggle could not empty its data.json, so turning it off after its next load may not leave ' +
  'Claudian\'s "Enable zen mode" as it was last set by hand.';

export const RECORD_UNREADABLE =
  'Chat panel toggle cannot read its data.json, so turning it off may not restore Claudian\'s "Enable zen mode".';

export const BOX_NEEDS_SIDEBAR =
  'The chat is outside the sidebars, and Claudian shows the floating box only for a chat in a sidebar.';

export const NEW_CHAT_OUTSIDE_SIDEBARS =
  'Claudian opens new chats in the main area, and shows the floating box only for a chat in a sidebar.';

export const NO_NOTE =
  'The chat is outside the sidebars, where it cannot be hidden, and no note is open to take the cursor.';

/** Why a command stops when Claudian goes away under it. */
export const CLAUDIAN_GONE = 'Claudian was turned off or reloaded';

/** Why a wait gave up; `what` says what did not happen. */
export function timeoutNotice(what: string, milliseconds: number): string {
  return `${what} within ${String(milliseconds / 1000)} s`;
}

/** A reason from Obsidian or Claudian may or may not end its sentence; a notice ends it once. */
function ended(reason: string): string {
  const text = reason.trimEnd();
  return /[.!?…]$/u.test(text) ? text : `${text}.`;
}

export function failureNotice(action: Action, reason: string): string {
  return `Chat panel toggle could not ${ACTION_TEXT[action]}: ${ended(reason)}`;
}

/** For a failure outside any action. */
export function errorNotice(reason: string): string {
  return `Chat panel toggle failed: ${ended(reason)}`;
}

const ACTION_TEXT: Readonly<Record<Action, string>> = {
  'box-off': 'turn the floating box off',
  'box-on': 'turn the floating box on',
  'create-chat': 'create the chat',
  'load-chat': 'load the chat',
  'reveal-chat': 'reveal the chat',
  'settle-chat': 'let Claudian lay the chat out in two panes',
  'collapse-sidebar': 'collapse the sidebar',
  'focus-note': 'put the cursor in the note',
  'focus-chat-input': "move the cursor into the chat's input",
};
