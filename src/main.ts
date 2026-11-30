// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Tristan Hoellinger

import { normalizePath, Notice, Plugin } from 'obsidian';

import { Adapter, Gone, type Scene, Unloaded } from './adapter';
import {
  type Action,
  afterBoxChange,
  afterWrite,
  type Command,
  errorNotice,
  failureNotice,
  type Goal,
  goalOf,
  isCleared,
  next,
  observedRecord,
  readRecord,
  RECORD_NOT_EMPTIED,
  RECORD_NOT_SAVED,
  RECORD_UNREADABLE,
  restoreStep,
  sameRecord,
  type State,
  unrestoredNotice,
  wantsBox,
  type ZenRecord,
} from './core';
import type { ZenWritable } from './private';

/** An action that failed, whose message is the notice to show. */
class ActionFailed extends Error {
  constructor(action: Action, reason: string, cause: unknown) {
    super(failureNotice(action, reason), { cause });
  }
}

const reasonOf = (error: unknown): string => (error instanceof Error ? error.message || error.name : String(error));

export default class ChatPanelToggle extends Plugin {
  private readonly lifetime = new AbortController();
  private readonly adapter = new Adapter(this.app, this.lifetime.signal);
  /** Whether the box command wants the box; a box shown otherwise is one Claudian shows unasked. */
  private wanted = false;
  private boxSeen = false;
  /** What this plugin did to Claudian's zen setting, which unloading undoes; null while it did nothing. */
  private record: ZenRecord | null = null;
  /** The last read of data.json found a damaged file, and no write has been recorded since. */
  private damaged = false;
  /** An emptying of data.json failed, so turning the plugin off empties the file again. */
  private stale = false;
  /** Every notice shown: a background check, which runs on each layout change, repeats none of them. */
  private readonly reported = new Set<string>();
  private queue: Promise<void> = Promise.resolve();
  private checkPending = false;
  /** A command is running; the leaves Obsidian activates meanwhile react to it and are no new note. */
  private running = false;

  override onload(): void {
    // First in the queue: no zen write may run before what an earlier load saved is read back, once Claudian has
    // finished the writes it holds, among them one that load asked for before an update or a reload.
    this.enqueue(false, async () => {
      try {
        await this.adapter.settleWrites();
      } catch (error) {
        // A Claudian that does not finish its writes within the limit leaves the record to read as it stands.
        this.notify(error, true);
      }
      await this.readSaved();
      if (this.damaged) this.say(RECORD_UNREADABLE, false);
    });
    // Obsidian runs a hotkey without asking whether the command applies, so both commands always
    // run and say why when they cannot act.
    this.addCommand({
      id: 'toggle-panel',
      name: 'Show or hide the chat panel',
      callback: () => {
        this.enqueueCommand('panel');
      },
    });
    this.addCommand({
      id: 'toggle-floating-box',
      name: 'Show or hide the floating chat box',
      callback: () => {
        this.enqueueCommand('box');
      },
    });
    this.registerEvent(
      this.app.workspace.on('active-leaf-change', (leaf) => {
        if (!this.running && leaf && this.adapter.isNoteCandidate(leaf)) this.adapter.note = leaf;
      }),
    );
    // Obsidian runs each plugin's layout-ready callback a task apart, so Claudian can show the box
    // before this plugin's callback: the watch starts at load, and only the startup check waits.
    this.watchBox();
    this.app.workspace.onLayoutReady(() => {
      this.checkZen();
    });
  }

  override onunload(): void {
    this.lifetime.abort();
    // Before this runs, Obsidian unlists a plugin it turns off or uninstalls, not one it updates or reloads, whose
    // next load carries on from the saved record.
    if (this.adapter.isEnabled(this.manifest.id)) return;
    // Queued behind a command in flight so that its last write is known: the abort ends its waits on events, and
    // its calls into Claudian end within their limit.
    this.enqueue(false, () => this.restore());
  }

  /**
   * Puts Claudian back as it would be without this plugin: its zen setting, if still as this plugin left it. Where
   * that cannot be done, the record stays saved for the next load, and the person learns the value to set by hand:
   * uninstalling the plugin deletes the record.
   */
  private async restore(): Promise<void> {
    // A write still in Claudian's hands decides what there is to restore.
    const pending = await this.adapter.pendingZen();
    // A file that could not be read at load, as one a sync client held, may read now: its record then restores as if
    // read at load. With no write in Claudian's hands, none records itself during the read.
    const reread = pending === null && this.record === null && this.damaged;
    if (reread) await this.readSaved();
    const { record } = this;
    const claudian = this.adapter.writableClaudian();
    const step = restoreStep(record, pending, claudian?.settings.enableZenMode ?? null);
    try {
      if (step.kind === 'tell') {
        this.say(unrestoredNotice(step.value), false);
        return;
      }
      if (step.kind === 'write' && claudian !== null) {
        try {
          // Checked again inside Claudian's write queue: a setting changed since belongs to the person.
          await this.writeZen(claudian, step.value, (current) => current === record?.lastZen);
        } catch (error) {
          // Claudian may save the value and fail afterwards, as when a listener of the change throws: the record,
          // which counts a saved change, tells whether there is still a value to set.
          const after = restoreStep(this.record, null, null);
          if (after.kind === 'tell') {
            this.say(unrestoredNotice(after.value), false);
            // The value to set is for the person; why the write failed is for a bug report.
            console.error(error);
            return;
          }
          // A Claudian turned off or reloaded after saving the value still holds it: nothing to report.
          if (!(error instanceof Gone)) this.notify(error, false);
        }
      }
    } finally {
      // A hide this plugin left in Claudian would outlive it, and keep the box away from a person who wants it.
      if (claudian !== null) this.adapter.clearHide(claudian);
    }
    // Nothing is saved for a plugin that never changed the setting, except over a file read again above and still
    // damaged, which the next load would otherwise report again, or after an emptying that failed.
    if (this.record === null && !(reread && this.damaged) && !this.stale) return;
    this.record = null;
    // Turned on again meanwhile, the plugin has a new load, whose file this is.
    if (!(await this.empties()) && !this.adapter.isEnabled(this.manifest.id)) this.say(RECORD_NOT_EMPTIED, false);
  }

  /** A file that yields neither a record nor what restoring leaves counts as damaged. */
  private async readSaved(): Promise<void> {
    const saved: unknown = await this.loadData();
    this.record = readRecord(saved);
    this.damaged = this.record === null && !isCleared(saved) && (await this.dataFileExists());
  }

  /**
   * Empties data.json and tells whether it reads back emptied: Obsidian reports no failure to save, and what stays
   * there a later load may take for its own record. A file that uninstalling removed counts as emptied.
   */
  private async empties(): Promise<boolean> {
    await this.saveData({});
    const saved: unknown = await this.loadData();
    return isCleared(saved) || !(await this.dataFileExists());
  }

  /** Whether this plugin's data.json exists, which tells a damaged file from none. */
  private async dataFileExists(): Promise<boolean> {
    const { dir } = this.manifest;
    return dir !== undefined && (await this.app.vault.adapter.exists(normalizePath(`${dir}/data.json`)));
  }

  /** Watches for the floating box, which no event reports. */
  private watchBox(): void {
    let host: Element | null = null;
    const boxObserver = new MutationObserver(() => {
      this.onBoxMutation();
    });
    const attach = (): void => {
      const current = this.adapter.centralHost();
      if (current === host) return;
      boxObserver.disconnect();
      host = current;
      // Claudian adds the box to that element and marks it with a class; either change prompts a check.
      // Without that element Claudian cannot show the box either, so there is nothing to watch.
      if (host) boxObserver.observe(host, { childList: true, attributes: true, attributeFilter: ['class'] });
      this.onBoxMutation();
    };
    // Obsidian creates the main area's element, and replaces it, whenever it loads a layout.
    const layoutObserver = new MutationObserver(attach);
    layoutObserver.observe(this.app.workspace.containerEl, { childList: true });
    attach();
    this.register(() => {
      layoutObserver.disconnect();
      boxObserver.disconnect();
    });
    // A Claudian loaded with zen saved on shows no box while its chat is out of a collapsed sidebar.
    this.registerEvent(
      this.app.workspace.on('layout-change', () => {
        this.checkZen();
      }),
    );
  }

  private onBoxMutation(): void {
    try {
      const claudian = this.adapter.readyClaudian();
      const shown = claudian !== null && this.adapter.boxShown(claudian);
      if (shown === this.boxSeen) return;
      this.boxSeen = shown;
      const change = afterBoxChange(this.wanted, shown);
      this.wanted = change.wanted;
      if (!change.turnOff) return;
      // Taken down inside the mutation callback, before the next paint, an unasked box never shows.
      if (claudian !== null) this.adapter.hideBoxNow(claudian);
      this.checkZen();
    } catch (error) {
      // This runs inside a DOM callback: a failure becomes a notice instead of an uncaught error.
      this.notify(error, true);
    }
  }

  /** Switches zen off when nothing wants the box; queued, so that it never undoes a command in progress. */
  private checkZen(): void {
    if (this.checkPending) return;
    this.checkPending = true;
    this.enqueue(true, async () => {
      this.checkPending = false;
      if (!this.wanted) await this.run(() => 'box-off', true);
    });
  }

  private enqueueCommand(command: Command): void {
    this.enqueue(false, async () => {
      await this.run((state) => goalOf(command, state), false);
    });
  }

  private enqueue(background: boolean, task: () => Promise<void>): void {
    this.queue = this.queue.then(task).catch((error: unknown) => {
      // Every failure, whatever its cause, ends in a notice and leaves the queue running.
      this.notify(error, background);
    });
  }

  /** Read through a call, which TypeScript does not narrow across the awaits that can see it change. */
  private unloaded(): boolean {
    return this.lifetime.signal.aborted;
  }

  private async run(choose: (state: State) => Goal, background: boolean): Promise<void> {
    if (this.unloaded()) return;
    const scene = this.adapter.observe();
    if (scene.state.claudian.kind === 'ready') await this.observeRecord(scene.state.zenSetting);
    const goal = choose(scene.state);
    // Set before any action, so that the box this command turns on is not taken for an unasked one.
    if (goal !== 'box-off') this.wanted = wantsBox(goal);
    // False for a check, which moves no leaf: a note the person turns to meanwhile becomes the note.
    this.running = !background;
    try {
      await this.steps(goal, scene, background);
    } finally {
      this.running = false;
      if (!background) this.adapter.keepNote(scene.note);
      // As after any change of the box: one the command stopped short of showing is not wanted, and zen goes off again.
      if (!this.unloaded()) {
        const change = afterBoxChange(this.wanted, this.boxShownNow());
        this.wanted = change.wanted;
        // Only after a command: checks that each queued another on failure would run for as long as the box stays up.
        if (change.turnOff && !background) this.checkZen();
      }
    }
  }

  private boxShownNow(): boolean {
    const claudian = this.adapter.readyClaudian();
    return claudian !== null && this.adapter.boxShown(claudian);
  }

  private async steps(goal: Goal, first: Scene, background: boolean): Promise<void> {
    const performed = new Set<Action>();
    // A write still queued in Claudian when this plugin unloads is declined there.
    const zen = (claudian: ZenWritable, value: boolean): Promise<void> =>
      this.writeZen(claudian, value, () => !this.unloaded());
    let scene = first;
    for (;;) {
      // Nothing acts once the plugin has unloaded, whichever wait the unload found the command in.
      if (this.unloaded()) return;
      const done = { input: performed.has('focus-chat-input'), note: performed.has('focus-note') };
      const step = next(goal, scene.state, done);
      if (step.kind === 'done') return;
      if (step.kind === 'notice') {
        this.say(step.message, background);
        return;
      }
      // No goal needs an action twice from any state the unit tests model: one asked for again did not take effect.
      if (performed.has(step.action)) throw new ActionFailed(step.action, 'it had no effect', null);
      performed.add(step.action);
      try {
        await this.adapter.perform(step, scene, zen);
      } catch (error) {
        // Unloading ends waits on purpose and owes no notice; naming the action tells the person what did not happen.
        if (error instanceof Unloaded) return;
        throw new ActionFailed(step.action, reasonOf(error), error);
      }
      scene = this.adapter.observe(first.note);
    }
  }

  /** Forgets the record once the setting is seen changed by someone else since this plugin last wrote it. */
  private async observeRecord(current: boolean): Promise<void> {
    const kept = observedRecord(this.record, current, this.adapter.awaitsRecording(current));
    if (kept === this.record) return;
    this.record = kept;
    const emptied = await this.empties();
    // A zen write recorded during the emptying saved its own record after it.
    if (this.record !== null) return;
    // Unloaded meanwhile, the plugin reports from the emptying of its turn-off instead.
    this.stale = !emptied;
    if (!emptied && !this.unloaded()) this.say(RECORD_NOT_EMPTIED, true);
  }

  /** Writes Claudian's zen setting where `when` holds, and saves the record of each change. */
  private async writeZen(claudian: ZenWritable, value: boolean, when: (current: boolean) => boolean): Promise<void> {
    await this.adapter.writeZen(claudian, value, when, async () => {
      const record = afterWrite(this.record, value);
      this.record = record;
      // A write recorded here supersedes a file that could not be read: turning the plugin off reads it no more.
      this.damaged = false;
      await this.saveData(record);
      // Read back, as an emptying is; uninstalling may remove the folder first.
      const read = readRecord(await this.loadData());
      // A write that landed meanwhile has saved its own record over this one, and reads that one back.
      if (!this.unloaded() && this.record === record && !sameRecord(read, record)) this.say(RECORD_NOT_SAVED, true);
    });
  }

  /** Shows a notice, and says whether it did: a background check stays silent about what was already said. */
  private say(message: string, background: boolean): boolean {
    if (background && this.reported.has(message)) return false;
    this.reported.add(message);
    new Notice(message);
    return true;
  }

  private notify(error: unknown, background: boolean): void {
    if (error instanceof Unloaded) return;
    const message = error instanceof ActionFailed ? error.message : errorNotice(reasonOf(error));
    // The notice is for the person; the stack, and that of its cause, is for a bug report.
    if (this.say(message, background)) console.error(error);
  }
}
