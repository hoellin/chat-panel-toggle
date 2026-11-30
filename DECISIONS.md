# Design decisions

Why the plugin works as it does; [README.md](README.md) says what it does. Here the panel command is "Show or hide the chat panel", the box command "Show or hide the floating chat box", and zen Claudian's setting "Enable zen mode"; a leaf is a tab, by the name Obsidian's API gives it.

## A pure core

Pure functions in `src/core.ts` choose the plugin's steps, from the state the adapter observes and the focus steps the command has already taken, which observation cannot always show: a view with no cursor of its own, such as an empty tab, cannot show that it took one. The unit tests check these functions over every state Obsidian and Claudian can report, including that each command, against an idealised Obsidian and Claudian in which every action succeeds, reaches its goal from each such state, or ends in the notice that says why it cannot, without repeating an action. A fresh observation follows each action, and a command asked for an action it has already taken stops with a notice, since the first had no effect. What turning the plugin off writes, or names for the person to set, is decided there too, from the record, a write Claudian may still hold, and the setting.

## Keeping the floating box off

Four ways to keep the box off are judged on three criteria, in order: every behaviour the README describes holds; Claudian's saved settings are written only if nothing else works, and then only on change, restored, if still as the plugin left them, when the plugin is turned off or uninstalled, and said in the README; the fewest undocumented surfaces.

- Turning zen off in Claudian's memory alone: each change Claudian saves includes all its settings, so the value would reach its file with the next change to any of them, at a moment the plugin does not choose.
- Hiding the box with a style sheet: Claudian stays in zen mode, with the chat's input and transcript moved into a box nobody sees, and its own "Toggle chat view" keeps toggling that box instead of the chat.
- Claudian's temporary hide, `zenMode.toggleVisibility()`, added in 2.3.26 by [#1718](https://github.com/YishenTu/claudian/pull/1718): it saves nothing, but expanding the sidebar ends it, and Claudian's own "Toggle chat view" undoes it.
- Keeping zen saved off, through Claudian, except while the box command shows the box.

The first writes the setting anyway, uncontrolled, and with the next two, Claudian's "Toggle chat view" acts on a box that should not be there. The last meets the first two criteria: the plugin writes the setting through Claudian, only on change, and restores it as the sections below describe. The temporary hide keeps one use: taking a shown box down at once, before zen is saved off, whether the box appeared unasked or a command turns it off. Called with no box shown, the same method clears a hide left in Claudian, as the box command does before turning zen on.

## Watching for the box

No event reports the box, so the plugin observes the main area's element, where Claudian puts the box, and follows that element whenever Obsidian replaces it on loading a layout. An observer's callback runs before the next paint, so a box that appears unasked is taken down there, before it reaches the screen, and zen then goes off. Claudian can show the box from its own layout-ready callback, and Obsidian runs each such callback in a task of its own, between which the window can paint, so the plugin starts watching in `onload`, leaving only the startup check of the setting to its layout-ready callback.

With the chat in an expanded sidebar or outside the sidebars, zen saved on shows nothing the watch could see, so background checks, at startup and after each layout change, also read the setting and turn it off whenever nothing wants the box.

The box command declares the box wanted before it acts, so that the watch leaves it alone. Once that box goes away some other way, such as the sidebar expanded by hand or Claudian's "Toggle chat view", the plugin stops wanting it and turns zen off: otherwise collapsing that sidebar by hand would bring the box back. A box command that ends without the box on screen turns zen off again too. A background check that cannot take a box down says so once and queues no other: the next layout change, command, or box the watch takes down does, whereas a check queued by its own failure would repeat without end.

## Zen off before a sidebar moves

The panel command turns zen off before it moves any sidebar, and the box command collapses the chat's sidebar before turning zen on: with zen on, Claudian turns the chat of a collapsing sidebar into the box at once, and the box would flash on the way.

## A chat not yet loaded

Obsidian defers loading a chat it does not show at startup, such as one in a collapsed sidebar. A command that shows the chat loads it first, through Obsidian's public `loadIfDeferred()`, so that it learns whether it can reach the chat's input before revealing the chat or turning it into the box.

## The record of zen writes

The record keeps `lastZen`, the value the plugin last wrote, to tell its own writes from other changes: a setting holding neither `lastZen` nor the value of a write Claudian has taken up and the plugin has yet to record is taken as changed by hand, whatever changed it. The command or background check that finds such a change forgets the record before anything else, so that a later change back to `lastZen` cannot pass for the plugin's own write and be undone at turn-off; the next write starts the record again, with the value it replaced as `originalZen`, the value to restore. Turning the plugin off or uninstalling it thus leaves the setting as it was last set by hand, before the plugin's first write or since, unless a change by hand was undone before any command or background check saw it.

The record lives in `data.json`, where Obsidian keeps a plugin's data and deletes it with the plugin: quitting Obsidian unloads nothing and an update reloads the plugin, so the next load must find it. No record is saved before the plugin first changes the setting, so a plugin that never changed it leaves the setting alone at turn-off. Since a failed save of a plugin's data raises no error in Obsidian, each save is read back: a record that reads back otherwise gets a notice, and so does a file that reads back as neither emptied nor gone after its emptying. A `data.json` that loads as anything but a record or an empty object gets a notice too; turning the plugin off, if it has recorded no write since and Claudian holds none, reads such a file once more, restores from a record it then gives, and empties it.

A vault synced as files carries the record with Claudian's settings, so both stay consistent. A sync that carries `data.json` without Claudian's `.claudian` folder, as Obsidian Sync does once set to sync community plugins, carries the record alone; the plugin forgets it wherever the setting no longer holds `lastZen`, which covers most cases, and the README states the one it does not.

## Writes inside Claudian's queue

Every write goes through `providerHost.mutateSettingsConditionally`, whose callback Claudian runs in its own write queue, on a copy of its settings. The plugin changes the copy there only if the Claudian it observed is still the one in use, the copy holds a boolean other than the value to write, and the caller's condition still holds: for a command or a background check, that the plugin is still loaded; for the restore, that the setting still holds `lastZen`. Otherwise Claudian saves nothing. Checked any earlier, these conditions could be out of date when the write runs.

Claudian applies a change only after saving it, and reports a failure to apply it by rejecting. The plugin records a write whenever it changed the copy and Claudian's live setting then holds the new value, rejected or not, so that a saved write escapes the record only if Claudian never answers the call or Obsidian stops before the plugin saves its record. Between Claudian applying a write and the plugin recording it, a check can find the setting holding a value the record does not know yet: it counts as the plugin's own, since, taken for a change by hand, a write that lands after its wait gave up would cost the record its value to restore.

## Restoring only when turned off or uninstalled

In Obsidian 1.13.4 and 1.15.1, turning a plugin off or uninstalling it removes it from the list of enabled plugins before unloading it, while an update or a reload unloads it and keeps it listed, and quitting unloads nothing. Claudian's setting is restored only when the plugin unloads unlisted. After an update or a reload, its next load would turn the setting off again; after a quit, the record waits for the next start.

The restore needs from Claudian only the setting and the call that saves it, both TypeScript-public, so it goes ahead with a Claudian the commands refuse, older than the floor or lacking a member they use: turning the plugin off because of such a notice still puts the setting back. It first waits for a write still in Claudian's hands, as long as for any write, so that it compares the setting with the value last written. Claudian lands its writes in order, one at a time, so the last write landing means every earlier one has. A write still held after that wait is left alone: a command's write that Claudian takes up later finds the plugin unloaded and is declined, and nothing is written over the one being saved, since its outcome is unknown; a notice names the value to set, derived from the record as the write being saved would leave it; a write that repeats the value the setting holds changes nothing, and the record alone decides.

The restore also clears any temporary hide left in Claudian, whether or not it writes the setting. A hide lasts while its sidebar stays collapsed, whatever the setting, so zen turned on after the plugin has gone would show no box until that sidebar was expanded again. With no hide to clear, the call does nothing.

Restoring goes through Claudian like every write, so it needs a Claudian that can take the write: writing Claudian's settings file directly would bypass the queue that orders Claudian's own writes, and Claudian, which keeps its settings in memory and saves them whole, would neither read the change nor keep it. When no Claudian can take the write, or Claudian refuses it or does not finish it within the limit, a notice names the value to set by hand, since uninstalling deletes the record with the plugin's folder; the record stays for a next load. A restore that Claudian saves and then fails to apply, as when a listener of the change throws, has put the value back: the record, which counts every change Claudian saved, then leaves nothing to set, and the failure is reported as such.

The restore runs to its end even when the plugin is turned on again meanwhile: the new load may be unable to read a record that only the old one holds, and a file whose emptying failed would otherwise stay. A load that starts before the restore has reached Claudian, as while Claudian holds a write, therefore reads the record the restore is about to use up and keeps it until its next check. A change by hand to the value that record gives as last written, made before that check, passes for the plugin's own write and is not put back at the next turn-off.

## Finding Claudian

Claudian can be turned off, reloaded, or updated at any moment, so the plugin looks it up again at every use. It counts Claudian as:

- turned on when Obsidian lists it as enabled or holds an instance of it, since Obsidian lists a plugin turned on by hand only once its load has finished, by which time it may show the box;
- installed when Obsidian has its manifest or holds an instance of it, since Obsidian reads the manifests again from an empty list;
- loaded once its `settings` exist, since everything else the plugin needs from it is in place by then; a failed load and one still running cannot be told apart, so one notice covers both.

A version counts by the x.y.z it starts with, alone or followed by `-` or `+`, since Claudian has published versions such as 2.0.4-fix-selection. A member of the chat's input, or a place to open new chats, that the plugin cannot use stops only the commands that need it, so that hiding and the background checks still keep the box off.

## Ending a command when Claudian goes away

When Claudian is turned off, reloaded, or updated while a command waits on it or writes through it, the command stops with a notice saying that Claudian was turned off or reloaded. A wait for an effect on Claudian checks for this each time it checks again, a wait on Claudian's own work once that work settles, and a write inside Claudian's queue as well; any later step observes Claudian afresh, as every step does. Waiting on an instance no longer in use could only time out, and writing through it would replace the settings of the instance that took its place with its own older copy, since every save includes all of Claudian's settings.

## One queue

Commands, the reading of the record at load, the background checks at startup and after layout and box changes, and the restore at unload run one at a time, in one queue, where at most one background check waits. A check thus cannot undo a command halfway through; a quick second press acts on the state the first left; the record an earlier load saved is read before any write, once Claudian has finished the writes it holds, so that an update or a reload while Claudian saves that load's last write still finds its record; and the restore follows the last write of the command before it.

## Waiting

After each action the plugin waits until its effect can be observed, checking again whenever the workspace, the DOM, or the focus changes in any window, a window takes the keyboard, or a transition ends, instead of polling; unloading the plugin ends these waits at once, and a command takes no step after it. Each wait has a limit: ten seconds for what follows a new, loaded, or revealed chat view, which builds Claudian's tabs inside it asynchronously (the chat appearing or coming into view, its input, and the box appearing), enough for a cold start on a busy CI runner; five seconds for the box going away, a window coming forward, and the cursor reaching the note or the input, which take a frame or two. A wait that gives up ends in a notice naming what did not happen, bar one: the wait for a frame drawn with a chat newly on screen goes on to the next step after five seconds, since a window that has stopped drawing gives Claudian no frame to measure the chat in.

Saving the setting, opening a chat, loading it, and revealing it run Claudian's code inside promises the plugin can only await, and nothing guarantees that they settle. Each of these waits ends at ten seconds too, which also covers a settings write waiting its turn in Claudian's queue, so that a stalled Claudian ends the command with a notice and frees the queue for later commands. These waits end at their limit, not at unload; a write that lands after its wait gave up is still recorded, and the restore waits for it within the same limit.

## The note

Obsidian keeps no record of the last active leaf outside the sidebars other than a chat, so the plugin follows active-leaf changes, falling back on the leaf Obsidian reports as most recent, in the main area or a pop-out window, and then on the first such leaf of the main area. The note is fixed when a command starts and kept after it, since Obsidian activates other leaves in reaction to a command: when the active leaf is in a sidebar that collapses, Obsidian activates the most recent leaf of the main area, which would otherwise become the note and take the cursor. A background check fixes no note: it moves no leaf, so a leaf that becomes active while one runs is the person's choice.

The cursor counts as in the note only while the note's view holds the focused element. A view with no cursor of its own never does, so the note counts as reached once the command has made it the active leaf and nothing else holds the cursor.

Without a note, a sidebar chat can still be shown and hidden, but the panel command has nothing to do for a chat outside the sidebars, which it can only leave for the note, and says so.

## Where the cursor counts

Each window keeps its focused element when another takes the keyboard, and no key reaches that element until its window has the keyboard again. So the cursor counts as in the note or the chat's input only within the workspace window that has the keyboard. When none has it, as with Obsidian in the background or its settings in a window of their own, only the active leaf's window counts, the last one in use: counting every window's focused element would let the note and the input hold the cursor at once. No command then waits for a window to take the keyboard, which may not happen.

## A chat outside the sidebars

Only a sidebar chat can be hidden, by collapsing its sidebar, and only it can become the floating box, so the chat is looked for in the sidebars first. Elsewhere no sidebar collapses to hide the chat, so the closest analogue of hiding it is leaving it: the panel command counts such a chat as shown while it is the active leaf or holds the cursor. With no chat, the box command creates none where Claudian would open it in the main area, since that chat could not become the box either.

## A chat or a note in another window

Keys reach one window at a time, and Obsidian brings a window forward when it focuses one of its leaves while keys go to another of its windows. A command whose chat or note is in another window than the one keys go to therefore makes that leaf active through Obsidian, and waits for its window to take the keyboard.

## The way back to the note

Claudian's "Toggle chat input focus" calls the input's own toggle: moving the cursor in, the toggle records where it was in the input's window, and pressed again, it returns there. The plugin enters the input through that toggle too. Wherever the note is in the chat's window but not in the chat's tab group, whatever the chat's place, the plugin puts the cursor in the note first, so that the way back leads to the note wherever the command was pressed. It does so even when Claudian has focused its input itself as the chat opened, which records nothing: the cursor leaves the input for the note and enters again through the toggle. Within that window the chat is not made the active leaf first, since that would take the cursor from the note before the toggle records it. A note in the chat's tab group would hide the chat by taking the cursor, and the toggle cannot reach a note in another window: there the cursor goes straight to the input, an input that already holds it is left as it is, and the command's next press is the way back.

## Claudian's dual-pane layout

A chat 600 px wide or more takes Claudian's dual-pane layout, on by default, once Claudian has measured it at that width: Claudian then replaces the chat's tabs with a preview and focuses the preview's input, and an input the plugin entered before, with the way back it recorded, is gone. So once a command has brought the chat on screen, the plugin waits for the chat's final size, which an expanding sidebar reaches as its animation ends, and for a frame drawn at that size, in which Claudian measures it; then, while the chat carries the layout's class and shows no tab, or one closing, it waits for the preview, within the ten seconds of the other waits on Claudian. An opened tab active in that layout is left by a race or a failure of Claudian's, which nothing ends: the plugin takes it as laid out rather than wait for a preview that will not come. Hiding the panel waits likewise, since the layout's end would take the cursor back from the note. Claudian announces neither the layout nor its end, so the plugin reads the class, which it only observes, and the tab's `lifecycleState`, public in Claudian's TypeScript; a release that renamed the class would break the way back, which the end-to-end suite's surface check would report.

## Notices instead of hidden commands

Obsidian runs the command bound to a key without first asking it whether it applies, so a command hidden from the palette would still take its key and do nothing. Both commands therefore always run, and one that cannot act says why in a single notice. The background checks stay silent about a Claudian that is off, absent, or not loaded, which shows no box, but report one that runs and cannot be used, which may show a box the plugin cannot keep away. They repeat no notice already shown since the plugin loaded, which would otherwise return at every layout change.

A member missing from the chat's input stops either command that shows the chat before the chat comes on screen, once the command has created or loaded the chat, which tells whether the input can be used. The panel command turns zen off before that, as it never wants the box.

## Claudian's commands are not called

Claudian's "Toggle chat view" toggles: it hides a shown sidebar chat by bringing another tab of its group to the front when there is one, leaving the sidebar open, and it undoes the temporary hide. Its "Toggle chat input focus" acts on whichever visible input it picks. Neither does one fixed thing to one given chat, and Obsidian reports a command as run whenever it does not throw, so a call would not tell whether it acted: the plugin works on the chat directly.

## Integration order

Claudian's public plugin API comes first, then Obsidian's public API, Claudian's command ids, Claudian's TypeScript-public members, and its private members last; each step down is taken only where the steps above cannot do the job, and `src/adapter.ts` gives the reason where it happens. Obsidian's internal members serve only where neither app's public API reaches: finding Claudian among Obsidian's plugins, telling whether the plugin is being turned off or uninstalled rather than updated or reloaded, and seeing the box appear. `src/private.ts` declares each surface outside both public APIs. The plugin API is not used: releases 2.3.26 to 2.3.29 have none; from 2.3.30, its version 1 works on Claudian's sessions, sending prompts to them and reading their replies; and `openSession`, added in 2.3.43, shows a session and can focus its input, but leaves Claudian's focus toggle no way back. None of its calls can hide a chat or change zen mode. The chat is therefore created and revealed through Obsidian's public API, at the place Claudian's setting names; a value the plugin does not know stops a command that would create a chat, since the plugin cannot tell where Claudian would put it.

## Supported versions

The supported Claudian range is the unbroken run of releases, from the newest down, on which the whole suite passes on Linux with the code written for the newest; the Obsidian range is every public release from the oldest that the range's oldest Claudian admits. There are no degraded modes: a release lacking something the plugin needs gets a notice, never a partial behaviour the suite does not cover. Nor is there an upper bound: Claudian releases every few days, and a newer release is used as long as every surface passes its check.

## Releasing

Every checkout in the release workflow takes the commit the tag named when it was pushed, even if the tag moves later. The first job stops unless `ci.yml` passed on that commit, pushed to `main` or as the head of a pull request based on `main`'s tip, so that the checks only `ci.yml` runs (the community directory's scanner, the lint rules from the `master` branch of `eslint-plugin-obsidianmd`, mutation testing, and the workflow linters) stand behind every release. Every release after the first comes from its pull request, merged with a merge commit only once the release is published: `main`'s manifest, which clients read, never names a version whose release does not exist, and the tag stays reachable from `main`. The next checks the version and the changelog, hashes the manifest before installing anything, then runs `npm run check`, which builds `main.js`; the end-to-end suite runs on that file, and three fresh checkouts, with esbuild alone installed, rebuild it, which must give the same bytes. A job that checks out nothing and runs no build tool then attests the two digests by value, so that no installed package runs beside the identity token it signs with; since it runs before the draft exists, every draft carries its attestation before anyone can publish it. Last, the one job that can write to the repository's contents rebuilds `main.js` the same way and drafts the release only if its build and its manifest match the attested digests and the tag still names the commit built. Publishing stays manual: once published, a release is immutable. A second workflow then refuses a release holding any other file, since Obsidian would also install a `styles.css` unverified, and checks and tests the published files as the README describes.

The root lockfile holds esbuild and Obsidian's typings, which the build does not need but which the type checker, the type-aware lint rules, and the directory's scanner find only at the root. `package.json` names the typings as a peer dependency, which is what Obsidian is to a plugin: a plain `npm ci` installs them, and `npm ci --omit=peer`, in the jobs that build a release, leaves them out with all they bring. Each of those jobs then checks that `node_modules` holds esbuild and its binary alone, so that in the release job nothing else is installed beside the permission to write. The peer's exact version is that of the typings checked against, not a range of supported Obsidian releases, which `manifest.json` and the README state. Dependabot updates no peer dependency, so a unit test holds the typings at the version the end-to-end suite pins, which Dependabot does update.
