// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Tristan Hoellinger

import { describe, expect, expectTypeOf, it } from 'vitest';

import {
  type Action,
  afterBoxChange,
  afterWrite,
  BOX_NEEDS_SIDEBAR,
  CLAUDIAN_FLOOR,
  CLAUDIAN_GONE,
  type ChatPlace,
  classify,
  type ClaudianFacts,
  type ClaudianStatus,
  claudianNotice,
  type Done,
  errorNotice,
  failureNotice,
  type Goal,
  goalOf,
  isAtLeast,
  isCleared,
  NEW_CHAT_OUTSIDE_SIDEBARS,
  type NewChatPlace,
  next,
  NO_NOTE,
  type NotePlace,
  observedRecord,
  parseVersion,
  readRecord,
  RECORD_NOT_EMPTIED,
  RECORD_NOT_SAVED,
  RECORD_UNREADABLE,
  type RestoreStep,
  restoreStep,
  restoreValue,
  sameRecord,
  type State,
  type Step,
  timeoutNotice,
  unknownPlacementNotice,
  unrestoredNotice,
  wantsBox,
  type ZenRecord,
} from '../../src/core';

const READY: Extract<ClaudianStatus, { kind: 'ready' }> = { kind: 'ready', version: '2.3.44' };
const NOT_READY = [
  { kind: 'obsidian-lacks', missing: 'app.plugins.getPlugin' },
  { kind: 'absent' },
  { kind: 'disabled' },
  { kind: 'not-loaded' },
  { kind: 'unreadable-version', version: 'v2' },
  { kind: 'unreadable-version', version: null },
  { kind: 'too-old', version: '2.3.25' },
  { kind: 'incompatible', version: '2.3.50', missing: 'zenMode.toggleVisibility' },
] as const satisfies readonly Exclude<ClaudianStatus, { kind: 'ready' }>[];
const PLACES = ['none', 'sidebar', 'main', 'window'] as const satisfies readonly ChatPlace[];
const NOTES = ['none', 'with-chat', 'shares-chat-tabs', 'elsewhere'] as const satisfies readonly NotePlace[];
const NEW_CHATS = [
  'sidebar',
  'main',
  { unknown: 'main-split' },
  { lacks: 'settings.chatViewPlacement' },
] as const satisfies readonly NewChatPlace[];
/** Members a chat's input may lack, as the adapter names them. */
const INPUT_LACKS = [null, 'view.getActiveTab().composer.toggleFocus', 'view.getActiveTab'] as const;
const GOALS = ['show-panel', 'hide-panel', 'show-box', 'hide-box', 'box-off'] as const satisfies readonly Goal[];
const BOOLS = [false, true] as const;
const NONE: Done = { input: false, note: false };
const DONES: readonly Done[] = BOOLS.flatMap((input) => BOOLS.map((note) => ({ input, note })));

describe('the state space', () => {
  it('lists every chat place, note place, goal, and unusable Claudian', () => {
    expectTypeOf<Exclude<ChatPlace, (typeof PLACES)[number]>>().toBeNever();
    expectTypeOf<Exclude<NotePlace, (typeof NOTES)[number]>>().toBeNever();
    expectTypeOf<Exclude<Goal, (typeof GOALS)[number]>>().toBeNever();
    expectTypeOf<Exclude<Exclude<ClaudianStatus['kind'], 'ready'>, (typeof NOT_READY)[number]['kind']>>().toBeNever();
    const kinds = NEW_CHATS.map((place) => (typeof place === 'object' ? Object.keys(place).join() : place));
    expect(new Set(kinds)).toEqual(new Set(['sidebar', 'main', 'unknown', 'lacks']));
  });
});

function* product(claudian: ClaudianStatus): Generator<State> {
  for (const chat of PLACES)
    for (const chatVisible of BOOLS)
      for (const chatActive of BOOLS)
        for (const chatDeferred of BOOLS)
          for (const chatSettling of BOOLS)
            for (const sidebarExpanded of BOOLS)
              for (const zenSetting of BOOLS)
                for (const boxShown of BOOLS)
                  for (const inChatInput of BOOLS)
                    for (const inputLacks of INPUT_LACKS)
                      for (const note of NOTES)
                        for (const inNote of BOOLS)
                          for (const newChat of NEW_CHATS)
                            yield {
                              claudian,
                              chat,
                              chatVisible,
                              chatActive,
                              chatDeferred,
                              chatSettling,
                              sidebarExpanded,
                              zenSetting,
                              boxShown,
                              inChatInput,
                              inputLacks,
                              note,
                              inNote,
                              newChat,
                            };
}

/**
 * Whether the adapter can report a combination, each exclusion following from how it computes the fields:
 * a field it derives from the chat, the box, or the note cannot hold without them.
 */
function reportable(s: State): boolean {
  const noChat = s.chat === 'none';
  // With no chat view at all there is no box either, and no input to hold the cursor or lack a member.
  if (noChat && (s.chatVisible || s.chatActive || s.chatDeferred || s.boxShown || s.inChatInput)) return false;
  if (noChat && s.inputLacks !== null) return false;
  if (s.chat !== 'sidebar' && s.sidebarExpanded) return false;
  // A note is placed relative to the chat: with none, it is elsewhere; a sidebar chat shares no tab group with it.
  if (noChat && (s.note === 'with-chat' || s.note === 'shares-chat-tabs')) return false;
  if (s.chat === 'sidebar' && s.note === 'shares-chat-tabs') return false;
  if (s.note === 'none' && s.inNote) return false;
  // Claudian lays out only a loaded chat on screen, and the adapter reads its layout only then.
  if (s.chatSettling && (!s.chatVisible || s.chatDeferred)) return false;
  // A deferred view has no input, so without the box nothing reports one.
  if (s.chatDeferred && !s.boxShown && (s.inputLacks !== null || s.inChatInput)) return false;
  // An input that lacks a member is never reported as holding the cursor.
  if (s.inputLacks !== null && s.inChatInput) return false;
  return true;
}

/** Every combination of the fields, reportable or not: the decision table covers them all. */
const EVERY = [...product(READY)];
const REPORTABLE = EVERY.filter(reportable);
type Situation = readonly [State, Done];
const SITUATIONS: readonly Situation[] = EVERY.flatMap((s) => DONES.map((done) => [s, done] as const));

const act = (action: Exclude<Action, 'focus-chat-input'>): Step => ({ kind: 'act', action });
const notice = (message: string): Step => ({ kind: 'notice', message });
const DONE: Step = { kind: 'done' };
const zenOn = (s: State): boolean => s.zenSetting || s.boxShown;
/** Claudian's focus toggle returns within the input's window, and the note takes the cursor without hiding the chat. */
const throughNote = (s: State): boolean => s.note === 'with-chat';
/** Claudian's setting names no place the plugin can open a chat at: one it does not know, or no text at all. */
const placeless = (s: State): boolean => typeof s.newChat === 'object';
const unknownPlace = (s: State): string | null =>
  typeof s.newChat === 'object' && 'unknown' in s.newChat ? s.newChat.unknown : null;
const settingLacked = (s: State): string | null =>
  typeof s.newChat === 'object' && 'lacks' in s.newChat ? s.newChat.lacks : null;
const incompatible = (missing: string): Step =>
  notice(claudianNotice({ kind: 'incompatible', version: READY.version, missing }));
const lacksNotice = (s: State): Step => incompatible(s.inputLacks ?? '');
const settingNotice = (s: State): Step => incompatible(settingLacked(s) ?? '');
const placementNotice = (s: State): Step => notice(unknownPlacementNotice(READY.version, unknownPlace(s) ?? ''));
const enter = (s: State): Step => ({ kind: 'act', action: 'focus-chat-input', throughNote: throughNote(s) });
/** Steps are small records; comparing their text keeps the loops over hundreds of thousands of cases fast. */
const sameStep = (a: Step, b: Step): boolean => JSON.stringify(a) === JSON.stringify(b);

interface Rule {
  readonly property: string;
  readonly when: (s: State, done: Done) => boolean;
  readonly then: Step | ((s: State) => Step);
}

/** How either command ends once the chat or the box is in place: the cursor enters through the input's own toggle. */
const ENTERING: readonly Rule[] = [
  {
    property: 'stops once this run has moved the cursor into the input',
    when: (s, done) => s.inChatInput && done.input,
    then: DONE,
  },
  {
    property: "stops with the cursor in an input from which Claudian's focus toggle cannot reach the note",
    when: (s) => s.inChatInput && !throughNote(s),
    then: DONE,
  },
  {
    property: "puts the cursor in the note first wherever Claudian's focus toggle can return to it",
    when: (s, done) => throughNote(s) && !s.inNote && !done.note,
    then: act('focus-note'),
  },
  {
    property: "moves the cursor into the input through the input's toggle, from the note wherever it can return there",
    when: () => true,
    then: enter,
  },
];

/** How either command leaves the chat or the box: the cursor goes to the note, if one is open. */
const LEAVING: readonly Rule[] = [
  { property: 'stops once the cursor is in the note', when: (s) => s.inNote, then: DONE },
  { property: 'stops when no note is open to take the cursor', when: (s) => s.note === 'none', then: DONE },
  {
    property: 'stops once this run has given the note the cursor, even if its view shows none',
    when: (_s, done) => done.note,
    then: DONE,
  },
  { property: 'puts the cursor in the note', when: () => true, then: act('focus-note') },
];

/** The behaviour of each goal as a decision table; the first matching rule decides. */
const TABLE: Readonly<Record<Goal, readonly Rule[]>> = {
  'show-panel': [
    { property: 'turns zen off before anything else', when: zenOn, then: act('box-off') },
    {
      property: 'creates the chat when none exists, where Claudian would',
      when: (s) => s.chat === 'none' && !placeless(s),
      then: act('create-chat'),
    },
    {
      property: 'names the setting that says where Claudian opens new chats when it holds no text',
      when: (s) => s.chat === 'none' && settingLacked(s) !== null,
      then: settingNotice,
    },
    {
      property: 'names the place Claudian opens new chats at when it is not one the plugin knows',
      when: (s) => s.chat === 'none',
      then: placementNotice,
    },
    {
      property: 'loads a deferred chat, so that its input is checked before it comes on screen',
      when: (s) => s.chatDeferred,
      then: act('load-chat'),
    },
    {
      property: 'names the member the input lacks before bringing the chat on screen',
      when: (s) => s.inputLacks !== null,
      then: lacksNotice,
    },
    { property: 'reveals a chat that is not on screen', when: (s) => !s.chatVisible, then: act('reveal-chat') },
    {
      property: "waits for Claudian's dual-pane layout, which replaces the input, before entering the input",
      when: (s) => s.chatSettling,
      then: act('settle-chat'),
    },
    ...ENTERING,
  ],
  'hide-panel': [
    { property: 'turns zen off before collapsing, so that no box flashes', when: zenOn, then: act('box-off') },
    {
      property: 'collapses the expanded sidebar holding the chat, never switching its tab',
      when: (s) => s.chat === 'sidebar' && s.sidebarExpanded,
      then: act('collapse-sidebar'),
    },
    {
      property: 'explains that a chat outside the sidebars cannot be hidden, when no note is open to take the cursor',
      when: (s) => s.chat !== 'sidebar' && s.note === 'none',
      then: notice(NO_NOTE),
    },
    {
      property: "waits for Claudian's dual-pane layout, whose end takes the cursor, before giving the note the cursor",
      when: (s) => s.chatSettling,
      then: act('settle-chat'),
    },
    ...LEAVING,
  ],
  'show-box': [
    {
      property: 'explains that Claudian would open the chat in the main area, where it cannot become a box',
      when: (s) => s.chat === 'none' && s.newChat === 'main',
      then: notice(NEW_CHAT_OUTSIDE_SIDEBARS),
    },
    {
      property: 'names the setting that says where Claudian opens new chats when it holds no text',
      when: (s) => s.chat === 'none' && settingLacked(s) !== null,
      then: settingNotice,
    },
    {
      property: 'names the place Claudian opens new chats at when it is not one the plugin knows',
      when: (s) => s.chat === 'none' && unknownPlace(s) !== null,
      then: placementNotice,
    },
    {
      property: 'creates the chat when none exists and Claudian would open it in a sidebar',
      when: (s) => s.chat === 'none',
      then: act('create-chat'),
    },
    {
      property: 'explains that a chat outside the sidebars cannot become a box',
      when: (s) => s.chat !== 'sidebar',
      then: notice(BOX_NEEDS_SIDEBAR),
    },
    {
      property: 'loads a deferred chat, so that its input is checked before zen is turned on',
      when: (s) => s.chatDeferred,
      then: act('load-chat'),
    },
    {
      property: 'names the member the input lacks before changing anything',
      when: (s) => s.inputLacks !== null,
      then: lacksNotice,
    },
    {
      property: "collapses the chat's expanded sidebar",
      when: (s) => s.sidebarExpanded,
      then: act('collapse-sidebar'),
    },
    { property: 'turns the box on once the sidebar is collapsed', when: (s) => !s.boxShown, then: act('box-on') },
    ...ENTERING,
  ],
  'hide-box': [{ property: 'turns the box and zen off', when: zenOn, then: act('box-off') }, ...LEAVING],
  'box-off': [
    { property: 'turns zen off when it is on', when: zenOn, then: act('box-off') },
    { property: 'does nothing when zen is off', when: () => true, then: DONE },
  ],
};

describe('the decision table', () => {
  for (const goal of GOALS) {
    describe(`for ${goal}`, () => {
      const rules = TABLE[goal];
      const decided = rules.map((): Situation[] => []);
      for (const situation of SITUATIONS) {
        decided[rules.findIndex((rule) => rule.when(situation[0], situation[1]))]?.push(situation);
      }
      rules.forEach((rule, index) => {
        it(rule.property, () => {
          const cases = decided[index] ?? [];
          expect(cases.length).toBeGreaterThan(0);
          const expected = (s: State): Step => (typeof rule.then === 'function' ? rule.then(s) : rule.then);
          expect(cases.filter(([s, done]) => !sameStep(next(goal, s, done), expected(s))).slice(0, 3)).toEqual([]);
        });
      });
    });
  }
});

describe('the notice for a missing input member', () => {
  it('names the member observed and the version of the Claudian that lacks it', () => {
    const base = REPORTABLE.find((s) => s.chat === 'sidebar' && !s.chatDeferred && !zenOn(s) && s.inputLacks !== null);
    expect(base).toBeDefined();
    if (!base) return;
    for (const version of [CLAUDIAN_FLOOR, '2.3.44'])
      for (const missing of [INPUT_LACKS[1], INPUT_LACKS[2]]) {
        const s: State = { ...base, claudian: { kind: 'ready', version }, inputLacks: missing };
        const expected = notice(claudianNotice({ kind: 'incompatible', version, missing }));
        for (const goal of ['show-panel', 'show-box'] as const) expect(next(goal, s, NONE)).toEqual(expected);
      }
  });
});

describe('the panel command', () => {
  it('hides a sidebar chat that is on screen and shows it otherwise', () => {
    for (const s of EVERY.filter((s) => s.chat === 'sidebar'))
      expect(goalOf('panel', s)).toBe(s.chatVisible ? 'hide-panel' : 'show-panel');
  });
  it('moves between the note and a chat outside the sidebars, which cannot be hidden', () => {
    for (const s of EVERY.filter((s) => s.chat === 'main' || s.chat === 'window'))
      expect(goalOf('panel', s)).toBe(s.chatActive || s.inChatInput ? 'hide-panel' : 'show-panel');
  });
  it('shows the panel when there is no chat yet', () => {
    for (const s of EVERY.filter((s) => s.chat === 'none')) expect(goalOf('panel', s)).toBe('show-panel');
  });
});

describe('the box command', () => {
  it('hides the box when it is shown and shows it otherwise', () => {
    for (const s of EVERY) expect(goalOf('box', s)).toBe(s.boxShown ? 'hide-box' : 'show-box');
  });
  it('alone has a goal that wants the box: showing it', () => {
    expect(GOALS.filter(wantsBox)).toEqual(['show-box']);
  });
});

/**
 * A state as the model sees it, with what observation cannot show: where Claudian's focus toggle returns
 * from the input, and whether the note's view holds no cursor (an empty tab, a graph).
 */
interface Modelled extends State {
  readonly returnsTo: 'note' | 'other' | 'unknown';
  readonly noteCursorless: boolean;
}

const LACKING = INPUT_LACKS[1];

/**
 * An idealised Obsidian and Claudian: the states an action can leave behind when it succeeds. `opened` says
 * whether this run created or loaded the chat, after which Claudian may focus its input by itself, late.
 */
function outcomes(s: Modelled, step: Extract<Step, { kind: 'act' }>, opened: boolean): readonly Modelled[] {
  switch (step.action) {
    case 'box-off':
      return [{ ...s, zenSetting: false, boxShown: false, inChatInput: s.boxShown ? false : s.inChatInput }];
    case 'box-on': {
      const collapsedSidebar = s.chat === 'sidebar' && !s.sidebarExpanded;
      // Another chat, in the other sidebar while it is collapsed, may take the box instead.
      return [
        { ...s, zenSetting: true, boxShown: collapsedSidebar },
        { ...s, zenSetting: true, boxShown: true },
      ];
    }
    case 'create-chat': {
      const notes: readonly NotePlace[] =
        s.note === 'none'
          ? ['none']
          : s.newChat === 'main'
            ? ['with-chat', 'shares-chat-tabs', 'elsewhere']
            : ['with-chat', 'elsewhere'];
      const placed: readonly Partial<Modelled>[] =
        s.newChat === 'main'
          ? [{ chat: 'main', chatVisible: true, sidebarExpanded: false, boxShown: false }]
          : [
              { chat: 'sidebar', chatVisible: true, sidebarExpanded: true, boxShown: false },
              // A chat created in a collapsed sidebar stays there, active, and takes the box while zen is on.
              { chat: 'sidebar', chatVisible: false, sidebarExpanded: false, boxShown: s.zenSetting },
            ];
      return placed.flatMap((place) =>
        notes.flatMap((note) =>
          [null, LACKING].flatMap((inputLacks) =>
            // A chat opened on screen wide enough starts Claudian's dual-pane layout.
            (place.chatVisible === true ? BOOLS : [false]).map((chatSettling): Modelled => ({
              ...s,
              ...place,
              chatActive: true,
              chatDeferred: false,
              chatSettling,
              inputLacks,
              note,
              inNote: false,
              // Claudian focuses the input of a chat it opens on screen, which records no way back.
              inChatInput: inputLacks === null && place.chatVisible === true,
              returnsTo: 'other',
            })),
          ),
        ),
      );
    }
    case 'load-chat':
      return [null, LACKING].flatMap((inputLacks) =>
        (s.chatVisible ? BOOLS : [false]).map((chatSettling): Modelled => ({
          ...s,
          chatDeferred: false,
          chatSettling,
          inputLacks,
          // Claudian shows the box for a chat it has loaded in a collapsed sidebar while zen is on.
          boxShown: s.boxShown || (s.zenSetting && s.chat === 'sidebar' && !s.sidebarExpanded),
        })),
      );
    case 'reveal-chat':
      // A chat that comes on screen wide enough starts Claudian's dual-pane layout.
      return BOOLS.map((chatSettling): Modelled =>
        s.chat === 'sidebar'
          ? { ...s, sidebarExpanded: true, chatVisible: true, boxShown: false, chatSettling }
          : { ...s, chatVisible: true, inNote: false, chatSettling },
      );
    case 'settle-chat':
      // The preview replaces the chat's tabs, and Claudian focuses its input, which records no way back, unless keys
      // go to another window.
      return [null, LACKING].flatMap((inputLacks) =>
        (inputLacks === null ? BOOLS : [false]).map((focused): Modelled => ({
          ...s,
          chatSettling: false,
          inputLacks,
          inChatInput: focused,
          inNote: focused ? false : s.inNote,
          returnsTo: focused ? 'other' : s.returnsTo,
        })),
      );
    case 'collapse-sidebar': {
      const hidden = {
        sidebarExpanded: false,
        chatVisible: false,
        chatActive: false,
        chatSettling: false,
        inChatInput: false,
      };
      return [{ ...s, ...hidden, boxShown: s.zenSetting }];
    }
    case 'focus-note': {
      // A note that shares the chat's tab group hides the chat as it comes forward.
      const visible = s.note === 'shares-chat-tabs' ? false : s.chatVisible;
      const left = {
        inChatInput: false,
        chatActive: false,
        chatVisible: visible,
        chatSettling: visible && s.chatSettling,
      };
      const results: Modelled[] = [
        { ...s, ...left, inNote: true, noteCursorless: false },
        { ...s, ...left, inNote: false, noteCursorless: true },
      ];
      // Claudian, having opened the chat during this run, may focus its input after the note took the cursor.
      if (opened && s.inputLacks === null && (visible || s.boxShown)) {
        results.push({ ...s, ...left, inNote: false, inChatInput: true, returnsTo: 'other', noteCursorless: false });
      }
      return results;
    }
    case 'focus-chat-input': {
      // The adapter gives the note the cursor first whenever the way back goes through it.
      const returnsTo = step.throughNote && !s.noteCursorless ? 'note' : 'other';
      // Entering the box's input may leave the active leaf where it was, or make the box's chat active.
      const active = s.boxShown && !s.chatActive ? [false, true] : [true];
      return active.map((chatActive): Modelled => ({ ...s, inChatInput: true, inNote: false, chatActive, returnsTo }));
    }
  }
}

/** One way a goal ran, with the facts its tests check, so that the runs need not be kept whole. */
interface Run {
  readonly start: Modelled;
  readonly end: Modelled;
  readonly taken: readonly Action[];
  /** The step the run ends on: anything but an action, unless that action was already taken. */
  readonly last: Step;
  /** A step brought a box that was not shown before it. */
  readonly boxAppeared: boolean;
  /** Every box-on was taken from a state with the chat in a sidebar. */
  readonly boxOnFromSidebar: boolean;
}

/** Every way a goal can run from a state, each action taken at most once. */
function* runs(goal: Goal, start: Modelled): Generator<Run> {
  function* from(s: Modelled, taken: readonly Action[], appeared: boolean, sidebarOnly: boolean): Generator<Run> {
    const step = next(goal, s, { input: taken.includes('focus-chat-input'), note: taken.includes('focus-note') });
    if (step.kind !== 'act' || taken.includes(step.action)) {
      yield { start, end: s, taken, last: step, boxAppeared: appeared, boxOnFromSidebar: sidebarOnly };
      return;
    }
    const opened = taken.includes('create-chat') || taken.includes('load-chat');
    const fromSidebar = sidebarOnly && (step.action !== 'box-on' || s.chat === 'sidebar');
    for (const after of outcomes(s, step, opened)) {
      yield* from(after, [...taken, step.action], appeared || (after.boxShown && !s.boxShown), fromSidebar);
    }
  }
  yield* from(start, [], false, true);
}

/** The cursor is in the note, if one is open and its view can hold it. */
const atNote = (s: Modelled): boolean => s.inNote || s.note === 'none' || s.noteCursorless;
/** Claudian's focus toggle leads back to the note wherever it can. */
const wayBack = (s: Modelled): boolean => !throughNote(s) || s.noteCursorless || s.returnsTo === 'note';
const REACHED: Readonly<Record<Goal, (s: Modelled) => boolean>> = {
  'show-panel': (s) => s.chatVisible && !s.chatSettling && !zenOn(s) && s.inChatInput && wayBack(s),
  'hide-panel': (s) => !(s.chat === 'sidebar' && s.sidebarExpanded) && !s.chatSettling && !zenOn(s) && atNote(s),
  'show-box': (s) => s.boxShown && s.inChatInput && wayBack(s),
  'hide-box': (s) => !zenOn(s) && atNote(s),
  'box-off': (s) => !zenOn(s),
};

/** What alone stops a command short: a chat that cannot become a box or be left, a place or an input it cannot use. */
function stopsShort(goal: Goal, s: Modelled): boolean {
  const show = goal === 'show-panel' || goal === 'show-box';
  if (show && s.inputLacks !== null) return true;
  if (show && s.chat === 'none' && placeless(s)) return true;
  if (goal === 'show-box') return s.chat !== 'sidebar';
  return goal === 'hide-panel' && s.chat !== 'sidebar' && s.note === 'none';
}

/**
 * The longest sequence any goal needs: zen off and a new chat, then reveal or collapse, Claudian's dual-pane layout or
 * the box, and two focus moves.
 */
const LONGEST_PLAN = 6;
const MODELLED: readonly Modelled[] = REPORTABLE.map((s) => ({ ...s, returnsTo: 'unknown', noteCursorless: false }));
const RUNS = new Map(
  GOALS.map((goal): [Goal, readonly Run[]] => [goal, MODELLED.flatMap((start) => [...runs(goal, start)])]),
);
const runsOf = (goal: Goal): readonly Run[] => RUNS.get(goal) ?? [];
/** The first runs for which `check` fails, written out for the report; an empty list passes. */
const failing = (goal: Goal, check: (run: Run) => boolean): readonly string[] =>
  runsOf(goal)
    .filter((run) => !check(run))
    .slice(0, 3)
    .map((run) => JSON.stringify({ start: run.start, taken: run.taken, last: run.last, end: run.end }));

describe('every goal, run against an idealised Obsidian and Claudian from every state the adapter can report', () => {
  for (const goal of GOALS) {
    it(`ends within ${String(LONGEST_PLAN)} actions, never repeating one, at its goal or where it cannot get there: ${goal}`, () => {
      expect(runsOf(goal).length).toBeGreaterThan(MODELLED.length - 1);
      const ended = (run: Run): boolean => {
        if (run.last.kind === 'act' || run.taken.length > LONGEST_PLAN) return false;
        return run.last.kind === 'done' ? REACHED[goal](run.end) : stopsShort(goal, run.end);
      };
      expect(failing(goal, ended)).toEqual([]);
    });
  }
  it('turns zen on only for the box command, brings no box for any other, and leaves zen off after it', () => {
    for (const goal of GOALS.filter((g) => g !== 'show-box')) {
      expect(failing(goal, (run) => !run.taken.includes('box-on') && !run.boxAppeared && !zenOn(run.end))).toEqual([]);
    }
  });
  it('turns the box on only for a chat in a sidebar', () => {
    expect(failing('show-box', (run) => run.boxOnFromSidebar)).toEqual([]);
  });
  it('never creates, loads, or reveals the chat to hide it', () => {
    const opening: readonly Action[] = ['create-chat', 'load-chat', 'reveal-chat'];
    for (const goal of ['hide-panel', 'hide-box', 'box-off'] as const) {
      expect(failing(goal, (run) => run.taken.every((action) => !opening.includes(action)))).toEqual([]);
    }
  });
  it('changes nothing before naming a member the input is known to lack', () => {
    // Known from the start: a loaded chat whose input lacks a member; the box command needs a sidebar chat first.
    const known = (goal: Goal, s: Modelled): boolean =>
      s.inputLacks !== null && s.chat !== 'none' && !s.chatDeferred && (goal === 'show-panel' || s.chat === 'sidebar');
    // Only the panel command's turning zen off, which every goal but the box command starts with, may come first.
    const zenOffOnly = (run: Run): boolean =>
      !known('show-panel', run.start) || run.taken.every((action) => action === 'box-off');
    expect(failing('show-panel', zenOffOnly)).toEqual([]);
    expect(failing('show-box', (run) => !known('show-box', run.start) || run.taken.length === 0)).toEqual([]);
  });
});

/** Versions as Claudian may report them, with how each compares with the floor. */
const VERSIONS: readonly { readonly text: string | null; readonly age: 'unreadable' | 'old' | 'current' }[] = [
  { text: null, age: 'unreadable' },
  { text: '2.3', age: 'unreadable' },
  { text: 'v2.3.26', age: 'unreadable' },
  { text: '2.3.25', age: 'old' },
  { text: '2.3.25-fix-x', age: 'old' },
  { text: CLAUDIAN_FLOOR, age: 'current' },
  { text: '2.3.45-fix-x', age: 'current' },
  { text: '2.10.0', age: 'current' },
  { text: '10.0.0', age: 'current' },
];
const ageOf = (facts: ClaudianFacts): string | undefined => VERSIONS.find((v) => v.text === facts.version)?.age;

function* everyFacts(): Generator<ClaudianFacts> {
  for (const obsidianLacks of [null, 'app.plugins.manifests', 'app.plugins.getPlugin'])
    for (const installed of BOOLS)
      for (const enabled of BOOLS)
        for (const present of BOOLS)
          for (const loaded of BOOLS)
            for (const { text: version } of VERSIONS)
              for (const missing of [null, 'settings.enableZenMode', 'zenMode.getActiveLeaf'])
                yield { obsidianLacks, installed, enabled, present, loaded, version, missing };
}

interface FactsRule {
  readonly property: string;
  readonly when: (facts: ClaudianFacts) => boolean;
  readonly then: (facts: ClaudianFacts) => ClaudianStatus;
}

/** How Claudian is classified: a decision table over all that Obsidian can report; the first matching rule decides. */
const CLASSIFICATION: readonly FactsRule[] = [
  {
    property: 'by what Obsidian lacks, before anything about Claudian',
    when: (f) => f.obsidianLacks !== null,
    then: (f) => ({ kind: 'obsidian-lacks', missing: f.obsidianLacks ?? '' }),
  },
  { property: 'as absent when not installed', when: (f) => !f.installed, then: () => ({ kind: 'absent' }) },
  {
    property: 'as turned off when Obsidian neither lists it as enabled nor holds it',
    when: (f) => !f.enabled && !f.present,
    then: () => ({ kind: 'disabled' }),
  },
  {
    property: 'as not loaded until its settings exist, which a failed load never assigns',
    when: (f) => !f.loaded,
    then: () => ({ kind: 'not-loaded' }),
  },
  {
    property: 'as reporting no readable version when it reports none, or one parseVersion cannot read',
    when: (f) => ageOf(f) === 'unreadable',
    then: (f) => ({ kind: 'unreadable-version', version: f.version }),
  },
  {
    property: 'as too old below the floor, whatever it lacks',
    when: (f) => ageOf(f) === 'old',
    then: (f) => ({ kind: 'too-old', version: f.version ?? '' }),
  },
  {
    property: 'as incompatible when it lacks a member this plugin needs',
    when: (f) => f.missing !== null,
    then: (f) => ({ kind: 'incompatible', version: f.version ?? '', missing: f.missing ?? '' }),
  },
  {
    property: 'as ready otherwise, even before Obsidian lists a Claudian just turned on as enabled',
    when: () => true,
    then: (f) => ({ kind: 'ready', version: f.version ?? '' }),
  },
];

describe('Claudian is classified', () => {
  const all = [...everyFacts()];
  CLASSIFICATION.forEach((rule, index) => {
    it(rule.property, () => {
      const decided = all.filter((f) => rule.when(f) && CLASSIFICATION.slice(0, index).every((r) => !r.when(f)));
      expect(decided.length).toBeGreaterThan(0);
      for (const f of decided) expect(classify(f)).toEqual(rule.then(f));
    });
  });
});

describe('a version', () => {
  it.each<[string, [number, number, number]]>([
    ['2.3.26', [2, 3, 26]],
    ['2.10.0', [2, 10, 0]],
    ['10.0.1', [10, 0, 1]],
    ['2.0.4-fix-selection', [2, 0, 4]],
    ['2.3.45+build.7', [2, 3, 45]],
  ])('of the form x.y.z, with or without a suffix after - or +, is read as its three numbers: %j', (text, version) => {
    expect(parseVersion(text)).toEqual(version);
  });
  it.each(['2.3', 'v2.3.26', ' 2.3.26', '2.3.26 ', '2..26', '2.3.26beta', ''])(
    'of any other form is unreadable: %j',
    (text) => {
      expect(parseVersion(text)).toBeNull();
    },
  );
  it.each<[[number, number, number], [number, number, number], boolean]>([
    [[2, 3, 26], [2, 3, 26], true],
    [[2, 3, 27], [2, 3, 26], true],
    [[2, 3, 25], [2, 3, 26], false],
    [[2, 4, 0], [2, 3, 26], true],
    [[2, 2, 99], [2, 3, 26], false],
    [[3, 0, 0], [2, 3, 26], true],
    [[1, 9, 99], [2, 3, 26], false],
  ])('at or above the floor qualifies, the first differing part deciding: %j, %j, %s', (version, floor, atLeast) => {
    expect(isAtLeast(version, floor)).toBe(atLeast);
  });
});

describe('a change in the box', () => {
  it('turns off a box that appears unasked', () => {
    expect(afterBoxChange(false, true)).toEqual({ wanted: false, turnOff: true });
  });
  it('leaves a wanted box that appears alone', () => {
    expect(afterBoxChange(true, true)).toEqual({ wanted: true, turnOff: false });
  });
  it('stops wanting a box that went away and switches zen off, so that it cannot come back', () => {
    expect(afterBoxChange(true, false)).toEqual({ wanted: false, turnOff: true });
  });
  it('ignores the disappearance of a box nobody wanted', () => {
    expect(afterBoxChange(false, false)).toEqual({ wanted: false, turnOff: false });
  });
});

const RECORDS: readonly ZenRecord[] = [
  { originalZen: false, lastZen: false },
  { originalZen: false, lastZen: true },
  { originalZen: true, lastZen: false },
  { originalZen: true, lastZen: true },
];

describe('the record of what this plugin wrote to the zen setting', () => {
  it('starts, at the first change, from the value that change replaced', () => {
    for (const value of BOOLS) expect(afterWrite(null, value)).toEqual({ originalZen: !value, lastZen: value });
  });
  it('keeps its original while the value replaced is the one this plugin wrote', () => {
    for (const originalZen of BOOLS)
      for (const value of BOOLS)
        expect(afterWrite({ originalZen, lastZen: !value }, value)).toEqual({ originalZen, lastZen: value });
  });
  it('takes as its original a value the person set since this plugin last wrote', () => {
    // The change replaced the opposite of `value`, yet this plugin had last written `value`.
    for (const originalZen of BOOLS)
      for (const value of BOOLS)
        expect(afterWrite({ originalZen, lastZen: value }, value)).toEqual({ originalZen: !value, lastZen: value });
  });
  it('goes once the setting is seen changed since this plugin last wrote it, and stays otherwise', () => {
    for (const record of RECORDS)
      for (const current of BOOLS) {
        expect(observedRecord(record, current, false)).toEqual(current === record.lastZen ? record : null);
      }
    for (const current of BOOLS) for (const own of BOOLS) expect(observedRecord(null, current, own)).toBeNull();
  });
  it('stays while the setting holds a write of this plugin still to be recorded', () => {
    for (const record of RECORDS)
      for (const current of BOOLS) expect(observedRecord(record, current, true)).toEqual(record);
  });
  it('restores, after any sequence of changes by hand and of writes, some seen before they are recorded, the value last set by hand', () => {
    // Each step sets a value by hand or writes one, as this plugin does; a late write is seen before it is recorded.
    type Kind = 'write' | 'late' | 'hand';
    function* sequences(length: number): Generator<readonly (readonly [Kind, boolean])[]> {
      if (length === 0) {
        yield [];
        return;
      }
      for (const rest of sequences(length - 1))
        for (const kind of ['write', 'late', 'hand'] as const)
          for (const value of BOOLS) yield [...rest, [kind, value]];
    }
    for (const initial of BOOLS)
      for (const steps of sequences(4)) {
        let current = initial;
        let byHand = initial;
        let record: ZenRecord | null = null;
        for (const [kind, value] of steps) {
          // Only a change can be seen: setting the value it already holds writes nothing.
          if (value === current) continue;
          current = value;
          if (kind === 'hand') byHand = value;
          // A check that runs between Claudian saving a write and the plugin recording it sees the plugin's own value.
          if (kind === 'late') record = observedRecord(record, current, true);
          // The plugin records each change once Claudian has saved it.
          if (kind !== 'hand') record = afterWrite(record, value);
          // Every command and check, at each layout change, sees the setting first.
          record = observedRecord(record, current, false);
        }
        const restored = restoreValue(record, current);
        expect(restored ?? current).toBe(byHand);
      }
  });
  it('is read back from saved data, whatever else the data holds', () => {
    for (const record of RECORDS) expect(readRecord({ ...record, other: 1 })).toEqual(record);
  });
  it('is absent from saved data that holds no complete record', () => {
    const incomplete: readonly unknown[] = [
      null,
      undefined,
      'text',
      7,
      {},
      { originalZen: true },
      { lastZen: false },
      { originalZen: 'true', lastZen: false },
      { originalZen: true, lastZen: 0 },
      [true, false],
    ];
    for (const saved of incomplete) expect(readRecord(saved)).toBeNull();
  });
  it('compares equal only to the same record, or no record to none', () => {
    for (const a of [null, ...RECORDS])
      for (const b of [null, ...RECORDS]) expect(sameRecord(a, b)).toBe(JSON.stringify(a) === JSON.stringify(b));
  });
  it('counts as cleared only the empty object restoring leaves, not the null Obsidian reads from a missing file', () => {
    expect(isCleared({})).toBe(true);
    for (const saved of [null, undefined, { originalZen: true }, [], 'text', 0, false]) {
      expect(isCleared(saved)).toBe(false);
    }
  });
});

describe('restoring zen on unload', () => {
  const cases = RECORDS.flatMap((record) => BOOLS.map((current) => ({ record, current })));
  const restored = (c: (typeof cases)[number]): boolean | null => restoreValue(c.record, c.current);
  it('leaves Claudian alone when this plugin never changed the setting', () => {
    for (const current of BOOLS) expect(restoreValue(null, current)).toBeNull();
  });
  it('leaves a setting changed since this plugin last wrote it', () => {
    for (const c of cases.filter((c) => c.current !== c.record.lastZen)) expect(restored(c)).toBeNull();
  });
  it('writes nothing when the setting already holds the original', () => {
    for (const c of cases.filter((c) => c.current === c.record.originalZen)) expect(restored(c)).toBeNull();
  });
  it('restores the original while the setting is as this plugin last wrote it', () => {
    const restorable = cases.filter((c) => c.current === c.record.lastZen && c.current !== c.record.originalZen);
    expect(restorable.length).toBe(2);
    for (const c of restorable) expect(restored(c)).toBe(c.record.originalZen);
  });
});

describe('the restore when this plugin is turned off', () => {
  const MAYBE = [null, ...BOOLS] as const;
  const NOTHING: RestoreStep = { kind: 'none' };
  const steps = [null, ...RECORDS].flatMap((record) =>
    MAYBE.flatMap((pending) => MAYBE.map((current) => ({ record, pending, current }))),
  );
  it('writes only through a Claudian that can take the write, and never over a write of its own still pending', () => {
    expect(steps.length).toBe(45);
    for (const { record, pending, current } of steps) {
      if (pending !== null || current === null) expect(restoreStep(record, pending, current).kind).not.toBe('write');
    }
  });
  it('writes, through a Claudian that can take it, what restoring the record calls for, and nothing where it calls for nothing', () => {
    for (const record of [null, ...RECORDS])
      for (const current of BOOLS) {
        const value = restoreValue(record, current);
        expect(restoreStep(record, null, current)).toEqual(value === null ? NOTHING : { kind: 'write', value });
      }
  });
  it('names, while a write of its own that would change the setting is pending, the value the setting must end with whether or not that write lands', () => {
    for (const record of [null, ...RECORDS])
      for (const pending of BOOLS) {
        // Landed, the write leaves its own record; declined, the setting keeps the value the write would have replaced.
        const landed = restoreValue(afterWrite(record, pending), pending) ?? pending;
        const declined = restoreValue(record, !pending) ?? !pending;
        expect(landed).toBe(declined);
        for (const current of [null, !pending])
          expect(restoreStep(record, pending, current)).toEqual({ kind: 'tell', value: landed });
      }
  });
  it('names, while a write of the value the setting already holds is pending, only what restoring the record calls for', () => {
    // Such a write changes nothing, landed or declined: an earlier write, or the person, set the value it repeats.
    for (const record of [null, ...RECORDS])
      for (const pending of BOOLS) {
        const value = restoreValue(record, pending);
        expect(restoreStep(record, pending, pending)).toEqual(value === null ? NOTHING : { kind: 'tell', value });
      }
  });
  it('names, when Claudian cannot take the write, the original of a setting this plugin left changed, and nothing otherwise', () => {
    expect(restoreStep(null, null, null)).toEqual(NOTHING);
    for (const record of RECORDS) {
      const { originalZen, lastZen } = record;
      expect(restoreStep(record, null, null)).toEqual(
        originalZen === lastZen ? NOTHING : { kind: 'tell', value: originalZen },
      );
    }
  });
  it('names, after a restore write fails, the value to set only if Claudian did not save it', () => {
    for (const record of RECORDS.filter((r) => r.originalZen !== r.lastZen)) {
      const value = record.originalZen;
      expect(restoreStep(record, null, record.lastZen)).toEqual({ kind: 'write', value });
      // Saved, the change is in the record, as the write's bookkeeping leaves it.
      expect(restoreStep(afterWrite(record, value), null, null)).toEqual(NOTHING);
      expect(restoreStep(record, null, null)).toEqual({ kind: 'tell', value });
    }
  });
});

describe('the notices', () => {
  it.each<[Exclude<ClaudianStatus, { kind: 'ready' }>, string]>([
    [
      { kind: 'obsidian-lacks', missing: 'app.plugins.getPlugin' },
      'This version of Obsidian has no app.plugins.getPlugin that Chat panel toggle can use.',
    ],
    [{ kind: 'absent' }, 'Claudian is not installed. Chat panel toggle needs Claudian 2.3.26 or later.'],
    [{ kind: 'disabled' }, 'Claudian is turned off. Chat panel toggle needs it turned on.'],
    [
      { kind: 'not-loaded' },
      'Claudian has not loaded: it is still loading, or failed to load. Chat panel toggle needs it loaded.',
    ],
    [
      { kind: 'unreadable-version', version: 'v2' },
      'Claudian reports version "v2", which is not of the form x.y.z. Chat panel toggle needs Claudian 2.3.26 or later.',
    ],
    [
      { kind: 'unreadable-version', version: null },
      'Claudian reports no version. Chat panel toggle needs Claudian 2.3.26 or later.',
    ],
    [
      { kind: 'too-old', version: '2.3.25' },
      'Claudian 2.3.25 is installed. Chat panel toggle needs Claudian 2.3.26 or later.',
    ],
    [
      { kind: 'incompatible', version: '2.3.50', missing: 'zenMode.toggleVisibility' },
      'Claudian 2.3.50 has no zenMode.toggleVisibility that Chat panel toggle can use.',
    ],
  ])('say what was found and what is needed for %j', (status, message) => {
    expect(claudianNotice(status)).toBe(message);
  });
  it('name a place to open new chats at that the plugin does not know', () => {
    expect(unknownPlacementNotice('2.4.0', 'main-split')).toBe(
      'Claudian 2.4.0 opens new chats at "main-split", which Chat panel toggle does not know.',
    );
  });
  it('say what to set by hand when Claudian cannot take the restore', () => {
    expect(unrestoredNotice(true)).toBe(
      'Chat panel toggle could not turn Claudian\'s "Enable zen mode" back on, since Claudian cannot take the change now. Turn it on in Claudian\'s settings.',
    );
    expect(unrestoredNotice(false)).toBe(
      'Chat panel toggle could not turn Claudian\'s "Enable zen mode" back off, since Claudian cannot take the change now. Turn it off in Claudian\'s settings.',
    );
  });
  it('explain what a failure to save the record, to empty the file, or to read it means', () => {
    expect(RECORD_NOT_SAVED).toBe(
      'Chat panel toggle could not save its record of Claudian\'s "Enable zen mode" in data.json, so once Obsidian restarts or Chat panel toggle updates or reloads, turning it off may not restore the setting.',
    );
    expect(RECORD_NOT_EMPTIED).toBe(
      'Chat panel toggle could not empty its data.json, so turning it off after its next load may not leave Claudian\'s "Enable zen mode" as it was last set by hand.',
    );
    expect(RECORD_UNREADABLE).toBe(
      'Chat panel toggle cannot read its data.json, so turning it off may not restore Claudian\'s "Enable zen mode".',
    );
  });
  it('explain why a chat outside the sidebars gets no box', () => {
    expect(BOX_NEEDS_SIDEBAR).toBe(
      'The chat is outside the sidebars, and Claudian shows the floating box only for a chat in a sidebar.',
    );
  });
  it('explain why no chat is created for the box when Claudian would open it in the main area', () => {
    expect(NEW_CHAT_OUTSIDE_SIDEBARS).toBe(
      'Claudian opens new chats in the main area, and shows the floating box only for a chat in a sidebar.',
    );
  });
  it('explain why a chat outside the sidebars is not left when no note is open', () => {
    expect(NO_NOTE).toBe(
      'The chat is outside the sidebars, where it cannot be hidden, and no note is open to take the cursor.',
    );
  });
  it('explain a command cut short by Claudian going away', () => {
    expect(CLAUDIAN_GONE).toBe('Claudian was turned off or reloaded');
  });
  it('explain a wait that gave up with what did not happen and its limit', () => {
    expect(timeoutNotice('the chat did not appear', 10_000)).toBe('the chat did not appear within 10 s');
    expect(timeoutNotice('the chat did not appear', 500)).toBe('the chat did not appear within 0.5 s');
  });
  it.each([
    ['it broke', 'it broke.'],
    ['It broke.', 'It broke.'],
    ['It broke!', 'It broke!'],
    ['Did it break?', 'Did it break?'],
    ['It broke…', 'It broke…'],
    ['It broke.\n', 'It broke.'],
    ['no chat within 0.5 s', 'no chat within 0.5 s.'],
  ])('end a reason once, whether or not it ends its own sentence: %j', (reason, ended) => {
    expect(errorNotice(reason)).toBe(`Chat panel toggle failed: ${ended}`);
  });
  it.each<[Action, string]>([
    ['box-off', 'turn the floating box off'],
    ['box-on', 'turn the floating box on'],
    ['create-chat', 'create the chat'],
    ['load-chat', 'load the chat'],
    ['reveal-chat', 'reveal the chat'],
    ['settle-chat', 'let Claudian lay the chat out in two panes'],
    ['collapse-sidebar', 'collapse the sidebar'],
    ['focus-note', 'put the cursor in the note'],
    ['focus-chat-input', "move the cursor into the chat's input"],
  ])('name the failed action %s', (action, text) => {
    expect(failureNotice(action, 'it broke')).toBe(`Chat panel toggle could not ${text}: it broke.`);
  });
});

// These tests, the slowest, come last, so that only the mutants no other test kills reach them: Stryker runs a
// mutant's tests in the order of this file and stops at the first failure.
describe('a Claudian that cannot be used', () => {
  it('gets one notice from each command, naming what was found', () => {
    // Only the first three failures are kept: a change that fails every case yields millions of them.
    const wrong: string[] = [];
    for (const status of NOT_READY) {
      const expected = notice(claudianNotice(status));
      for (const s of product(status))
        for (const done of DONES)
          for (const goal of GOALS.filter((g) => g !== 'box-off'))
            if (!sameStep(next(goal, s, done), expected) && wrong.length < 3)
              wrong.push(`${goal} ${JSON.stringify([s, done])}`);
    }
    expect(wrong).toEqual([]);
  });
  it('is reported by the background checks while it may run and show the box', () => {
    const running = NOT_READY.filter((status) => !['absent', 'disabled', 'not-loaded'].includes(status.kind));
    expect(running.map((status) => status.kind)).toEqual([
      'obsidian-lacks',
      'unreadable-version',
      'unreadable-version',
      'too-old',
      'incompatible',
    ]);
    const wrong: string[] = [];
    for (const status of running) {
      const expected = notice(claudianNotice(status));
      for (const s of product(status))
        for (const done of DONES)
          if (!sameStep(next('box-off', s, done), expected) && wrong.length < 3) wrong.push(JSON.stringify([s, done]));
    }
    expect(wrong).toEqual([]);
  });
  it('is left alone by the background checks while it is off, absent, or not loaded, and shows no box', () => {
    const quiet = NOT_READY.filter((status) => ['absent', 'disabled', 'not-loaded'].includes(status.kind));
    const wrong: string[] = [];
    for (const status of quiet)
      for (const s of product(status))
        for (const done of DONES)
          if (!sameStep(next('box-off', s, done), DONE) && wrong.length < 3) wrong.push(JSON.stringify([s, done]));
    expect(wrong).toEqual([]);
  });
});
