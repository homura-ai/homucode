# Working with threads

Use a separate thread for each task. Choose **New worktree** when a task needs its own Git branch and working directory; threads sharing a checkout share its branch, so T3 Code blocks branch switches while one is running.

## Start a thread

- **Web and desktop**: **New thread** opens the project picker when you have multiple open projects (unless the sidebar is filtered to one project). `Shift`-click to start in the current project. To reuse an existing worktree, choose **New thread in this worktree** from the branch toolbar.
- **Mobile**: **New thread** uses the current, filtered, or last-opened project. Disable **Settings → General → Use last project** to pick every time.
- **Defaults**: New threads inherit your last model and mode unless the project sets its own model default.

### Start without a project

Threads don't require a project. Pick **No project** (or press `mod+alt+n` on web/desktop) to start a scratch thread in `~/.t3/scratch/<date>-<slug>-<id>`.

- These threads start on your current machine. To start them on a different machine by default, choose it in **Settings > Connections > Threads without a project**.
- Deleting a scratch thread leaves its folder on disk.
- Git branch, worktree, and diff controls are hidden (and scratch threads are unavailable if your T3 data directory itself is inside a Git repo).
- Choose **Turn into project** from the thread menu to promote the folder into a real project in place, then **Initialize Git** if needed.

### Move a thread to another project

On web or desktop, choose **Move to project** from the thread's menu, then select
an existing project on the same machine or **New project…**. The thread must be
idle. Files opens the destination folder, and the provider resumes the conversation
in that folder on the next turn. The thread's children move with it in the sidebar
and keep their own working folders.

The menu also lists projects on other connected machines you can operate. Moving to one
rebuilds the conversation there and archives the original; **Undo** restores the original.
The source must be idle before a move to another machine. **Copy to project** rebuilds the
conversation in a project on this machine or another and leaves the original alone.
Copies carry the whole history: messages, reasoning, tool activity, and attachments. A
Claude or Codex agent resumes its own session there with full context. With a different
provider, the agent receives the history on its first turn instead. Child threads,
checkpoints, and the worktree stay behind.

### Start in the background and multi-model runs

- **Background start** (web/desktop): Press `Cmd+Enter` (macOS) or `Ctrl+Enter` (Windows/Linux) in a new thread to submit it and immediately open another draft with the same workspace mode and base branch.
- **Same prompt, multiple models** (web/desktop, Git projects): `Shift`-click models in a new thread's model picker to select several. Sending starts a separate thread and worktree for each model.

## Move a thread on the same machine

Choose **Move to project…** from an idle thread's menu or the command palette. The thread keeps its conversation and link. The next message runs in the destination project folder. Files stay in the folder where you left them.

If a turn fails because its workspace folder is missing, T3 pauses sending and shows recovery options at the end of the conversation. If you restore the folder yourself, use **Check again** to re-enable sending.

- **Change project folder** opens the folder picker on the thread's machine. Threads that use the project folder pick up the new path. For a thread in a missing worktree, **Choose folder** changes that thread's workspace.
- **Continue without project** moves only this thread to an empty folder managed by T3 Code. Use **Move to project…** when you want to attach it to a project again.

## Sidebar layout and organization

- **Resize or hide** (web/desktop): Drag the sidebar's right edge past its minimum width to hide it; hover the left window edge and click or drag the handle to bring it back.
- **Drop files onto a thread** (web/desktop): Drag files from your computer onto any thread row to open it and attach them to its composer.
- **Pin and reorder**: Pin a thread from its menu or drag threads between **Pinned**, **Active**, and **Settled** (or drag out of **Snoozed** to wake). On mobile, use **Arrange threads** or **Move up / Move down** in the thread menu. Custom order syncs across devices.
  - Thread and project pins belong to the device you are using, including their pinned order. Pinning or unpinning on your phone does not change your desktop pins.
  - New subagents start unpinned. Turn on **Settings → HomuCode → Misc.+Agent behavior → Subagents → Subagents inherit parent pin** to pin new subagents on the same server on each device where their parent is pinned.
  - A thread pinned on any device is protected from automatic settlement. Settling a pinned thread yourself keeps its pins: it sits at the top of **Settled**, and un-settling it puts it back in the pinned section.
  - Pin commands that do not name a device, such as the `t3` CLI, apply to every device. Each device can hide a shared pin independently. A shared pin protects the thread from automatic settlement, and a shared unpin clears the thread's pins on every device.
- **Undo** (web/desktop): Unpinning, settling, snoozing, archiving, or discarding a draft shows a 5-second **Undo** toast (`mod+z`).
- **Titles**: Choose **Regenerate title** from a thread's menu, or customize title style in **Settings → Threads → Text generation → Thread title instructions** (global or per-project).

### Working section (beta)

Enabled by default (**Settings → General → Working section**; the choice follows [Settings sync](./project-settings.md#settings-sync)). Unpinned threads that are actively running—or waiting on subagents, watched PRs, or monitors—collapse into a **Working** section below Active, and return to the top of Active when they finish, fail, or need input.

- To include new Claude background commands automatically, turn on **Settings → HomuCode → Misc.+Agent behavior → Keep Claude threads working while background commands run** on web or desktop. This is off by default and applies without restarting. When enabled, a command keeps the thread there until it ends, unless the agent releases it. Other processes an agent leaves running do not keep a thread there.
- To keep threads watching a pull request in **Working** after their checks finish, turn on **Settings → General → Keep watched pull requests in Working**. The option is off by default.

While enabled, Active is sorted by most recent return (manual reordering is paused until you turn it off).

### Group threads by project (beta)

Enable **Settings → Labs → Boring sidebar (group by project)** on web/desktop (the choice follows [Settings sync](./project-settings.md#settings-sync)) to group active threads into collapsible project folders. Pinned threads stay above; Snoozed and Settled stay below. In this mode, the Working section and sidebar drag-reordering are disabled (dragging a thread onto the composer still works).

### Thread folders

Folders group threads from one environment and sync between web, desktop, and mobile.
On mobile, tap a folder to open or collapse it. Long-press a thread and choose **Move to folder**
to file it, create a new folder, or remove it from its folder. The phone remembers which folders
you open or collapse. A folder whose threads are all settled sits under **Settled**, as below.

On web and desktop, right-click empty space in the sidebar and choose **New folder**, open a
thread's menu and choose **Move to folder → New folder…**, or press `mod+g` on the open thread.
A folder created from empty space uses the project filter if it covers one environment.
Otherwise, it uses the open thread or draft, or the primary environment if neither is open.
To start one from several threads, select them and right-click → **New folder from selection**.
Type the name right away, or double-click a folder later to rename it. Drag a thread onto a folder
to file it, or drag it onto a loose thread to take it out. Press `mod+g` again, or choose
**Remove from folder**, to do the same from the keyboard or menu. Drag an open folder to reorder it.
**Move to folder** lists settled folders under **Settled folders**.

To start a thread in a folder, hover the folder and click the pen, or right-click it and choose
**New thread in folder**. The thread starts in the project of the folder's most recent thread and
joins the folder when you send its first message.

A folder holds all of its threads, including pinned, snoozed, and settled ones, so they collapse
with it. Choose **Customize…** in its menu to set an icon (any Lucide icon, an emoji, or letters)
and a color. Hover a folder and click the check to settle every thread in it. When every thread in
a folder is settled, the folder moves to **Settled**, collapsed, still holding its threads. There
it sits among the settled threads by its most recent thread. Click the undo arrow to bring it back. **Delete folder** asks whether to keep its threads, which move
back to your thread list, or to delete them too. To show folders as tab groups, with a colored
name and a line beside their threads, set **Settings → General → Folder style** to **Tab groups**.

A folder can also collect new threads for you. Open its menu and choose **Collect new threads**:

- **By topic** files new threads whose work fits the folder's name. Your text model judges this
  while it titles the thread, so it costs no extra call. Threads you filed there by hand teach it
  what the folder means.
- **By branch** or **By worktree** lists recent branches and worktrees to pick from.
- **Off** stops collecting.

Turn on as many as you need. A folder that collects by topic, two branches, and a worktree files
a new thread that fits its name or is on any of them. Choose an option again to turn it off.

A folder named for a branch or worktree that one of its threads uses collects that branch or
worktree by itself. For example, a "Login" folder that holds a thread on `feature/login` collects
new threads on `feature/login`. Choose **Off** to stop it.

**Add related threads** files the unfiled, unsettled threads that belong in the folder now: the ones
that match how it collects, or, when it collects nothing, the ones that fit its name. Threads whose
project, branch, worktree, or title names the folder go in at once; your text model judges the rest.
New threads you move out by hand are never collected automatically again.

Agents connected through T3 Code can create folders, set rules, and file threads for you. For
example, ask for "put the review threads in a Reviews folder".

## Settle, snooze, and archive

| Action      | When to use          | Effect                                                                                                                                         |
| ----------- | -------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| **Settle**  | Task is done for now | Moves to **Settled**; stays searchable; any new message reactivates it. Closes idle terminals (and stops actions with `stopOnSettle: true`).   |
| **Snooze**  | Defer until later    | Hides until wake time (thread keeps working in the background). Wakes early on approvals, questions, errors, or new messages.                  |
| **Archive** | Out of the way       | Leaves sidebar and search; lives in **Settings → Archive**. Refuses new messages (including from agents and scheduled tasks) until unarchived. |

> Tip: If a scheduled task targets a thread, settle it instead of archiving—archiving causes scheduled runs to fail.

Settling a thread while its agent is still working keeps it with your active work until the turn finishes, then moves it to Settled. Un-settle it before then to keep it.

### Settlement rules and hooks

- **Automatic settlement**: By default, environments settle threads after 7 days of inactivity or when their linked PR merges/closes (even while your apps are closed). Active work, pending questions/approvals, and waited-on background work block auto-settlement. Configure rules in **Settings → Threads** (per environment or **All environments**), including **Keep threads with a PR**.
- **Per-thread override**: Open a thread's menu → **Auto-settle behavior → Never** to exempt a single thread.
- **Drag-to-settle** (web/desktop): Press and drag down/up from a thread's **Settle**, **Un-settle**, or **Wake** button to act on a contiguous range (`Esc` cancels).
- **Offline settle/snooze**: Queues locally (**Pending** / **Waiting to sync**) and syncs on reconnect; remote changes take precedence if the thread changed in the meantime.
- **Worktree cleanup on settle**: Enable **Run in the thread's worktree when the thread settles** on a project action (or `"runOnSettle": true` in `t3.json`), e.g. `cargo clean`, to reclaim disk space automatically in worktree threads.

![Dragging down from one thread's Settle button selects the threads below it; releasing settles all of them and the Settled count goes up](./images/drag-to-settle.webp)

### Snooze options

Customize presets in **Settings → Threads → Snooze options** (durations like `3 hours`, times like `9:00 PM tomorrow`, or a time a number of days from today, like `9:00 AM in 4 days`), or pick **Snooze → Custom…** for an exact date/time or duration. **Snooze → Indefinitely** keeps a thread snoozed until you wake it (it still wakes early on approvals, questions, errors, or new messages). To change an existing wake time, right-click a snoozed thread and choose **Snooze** again. Choose **Wake thread** to bring a thread back early.

## Link a pull request

The server automatically links open PRs matching an unsettled thread's branch. On web/desktop, right-click any PR link in a thread and choose **Link to thread** or **Unlink from thread** to override it. Linked PRs participate in auto-settlement.

## Find and reference work

- **Command palette** (`Cmd/Ctrl+K`): Searches threads across connected environments by title, branch, PR, project, and message contents (use `"exact phrase"` for exact matches). On mobile, use the thread list search (or `Cmd+K` on iPad with a keyboard).
- **Copy reference**: Copies the linked PR URL if one exists, otherwise a thread link that pastes into any composer as a thread chip. Use **Copy → Thread** (or **Copy thread** on mobile) to force a thread link, or **Thread ID** for scripts and the `t3` CLI.

## Usage limits, subagents, and thread details

- **Usage limits**: When a provider hits a rate/usage limit (**Limited**), press **Resume** in an empty composer after reset (or send a message). If the provider reports a reset time, choose **Resume at reset** or **Snooze until reset**—or enable defaults in **Settings → Threads** (**Resume after usage limits** / **Snooze until limits reset**).
- **Subagents**: Follow delegated work from the conversation card or **Agents**. Stop ends only the current thread by default. Shift-click Stop, use background Stop, or send `/stopall` to stop its subagents too. To make ordinary Stop include subagents, change **Stop behavior** in **Settings → HomuCode → Misc.+Agent behavior → Extra features**. Subagents started internally by the provider can't take messages; message the parent thread instead. T3-delegated subagents have their own threads and can receive messages; their approval requests and questions also appear in the parent conversation.
- **Running dev servers** (web/desktop): The thread details card lists local servers started by the thread's terminals or Claude agent with their ports. Click one to open it in the browser panel, or **Stop** to end it (macOS/Linux only).
- **Customize thread details**: Right-click the thread details card or open **Settings → Appearance → Thread details** to show/hide rows.

## Open a thread beside the one you are in

On web and desktop, subagents, side chats, and [threads on linked machines](./remote-access.md#read-a-linked-machines-threads) open as a tab in the right panel by default so your main thread stays visible.

![The right panel, highlighted, open beside a thread. Its + button opens a new tab: Browser, Terminal, Files, Diff, Pull request, Linked items, Device, or Side chat](./images/right-panel.webp)

- Hold `Cmd`/`Ctrl` while clicking (or middle-click) to open in the main view instead.
- Change the default in **Settings → Chat → Open subagents and side chats in**.
- From a right-panel tab, choose **Open in main view** to promote it.
- On mobile, they open in the inspector where available, or full screen otherwise.

## Side chats

Ask a quick side question about a thread without polluting its history. A side chat starts with the parent thread's context, folder, model, and permissions while the parent keeps working.

- **Start** (web/desktop): Send `/side <question>` or `/btw <question>`, or choose **Side chat** from the right panel's **+** menu.
- **Find later**: Listed under **Side chats** in thread details (web/desktop) or above the composer (mobile); hidden from the main sidebar.
- **Bring results back**: Click **Add to chat** in the side chat, or `@`-mention its title in the parent composer (not readable by external OpenCode servers).
- **Lifecycle**: Closing an unused side chat deletes it. Deleting or archiving the parent thread deletes or archives its side chats.
