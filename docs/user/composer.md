# Messages and context

Use the composer to send prompts, attach files, reference threads or pull requests, invoke skills, and steer or queue follow-ups.

## Limits and large pastes

- **Message length**: Up to 120,000 characters.
- **Large pastes**: Pasting 32 KiB+ of text (or any paste that would exceed the message limit) turns it into a text-file attachment so it doesn't bloat the prompt. Use `Cmd+Shift+V` (Apple) or `Ctrl+Shift+V` (Windows/Linux) to paste inline instead.

## Formatting

The composer renders Markdown live as you type and reveals raw markers when your cursor enters styled text. The agent receives the exact Markdown you typed.

- Disable live styling, list continuation and nesting, and wrapping of selected text in **Settings → Chat → Rich text composer**.
- Standard Markdown triggers (`- `, `1. `, `- [ ] `, `> `, `# `, `---`, and ` ``` ` + Enter) create lists, quotes, headings, rules, and code blocks.
- In lists/quotes, `Shift+Enter` continues (or exits on an empty line), and `Tab` / `Shift+Tab` indents or outdents.
- In code blocks, `Enter` keeps indentation, `Tab` / `Shift+Tab` indents selected lines, and closing ` ``` ` + Enter (or two blank lines) exits the block.

## Attach files

Attach up to **100 files** per message:

- **Images**: Up to 10 MiB each, 80 MiB total per message. HEIC/HEIF photos are converted to JPEG, and oversized photos are resized automatically.
- **Other files (including videos)**: Up to 50 MiB each (subject to environment limits). On web and desktop, you can attach files up to 2 GiB each on this computer or over a direct LAN or Tailscale connection. Video attachments pass a file path. Only [Antigravity](./providers-antigravity.md#skills-and-attachments) sends supported videos natively to Gemini models.

Files upload to the environment's machine as soon as you attach them, and all uploads must finish before sending. Provider and model limits still apply.

- **Web and desktop**: Drag, paste, or pick files. Reloading before an upload finishes requires re-attaching.
- **Mobile**: Pick files, share into T3 Code via the system share sheet, or drag images in Android split screen.

In the desktop app, when the thread's environment runs on this computer, drag a
folder onto the composer or choose **Folder…** from the attach button to add its
path. Nothing is uploaded, so there is no size limit; the agent reads the folder
in place.

See [images and videos](#images-and-videos-in-messages) for previewing and saving media.

## Send while the agent is working

Choose your default follow-up behavior in **Settings → Chat → Follow-up behavior** (it follows [Settings sync](./project-settings.md#settings-sync)):

- **Queue**: Holds the message on the server for the next turn.
- **Steer**: Injects the message into the running turn (when supported by the agent).

Shortcuts while a turn is running:

- **Opposite action**: `Cmd+Enter` (macOS) or `Ctrl+Enter` (Windows/Linux) uses the non-default action. If your send shortcut already requires `Cmd/Ctrl+Enter`, add `Shift`. On mobile, long-press the send button or use `Cmd/Ctrl+Return` on a hardware keyboard.
- **Steer every queued message**: With the composer empty, `Cmd+Enter` (macOS) or `Ctrl+Enter` (Windows/Linux) steers every queued message into the running turn, in order, stopping before one that must start its own turn.
- **Steer oldest queued message**: `Cmd+Shift+Enter` (macOS) or `Ctrl+Shift+Enter` (Windows/Linux) sends the first queued message as a steer without touching your current draft. Remap `thread.steerQueuedMessage` in **Settings → Keybindings**, or add a rule in your [keybindings file](./keybindings.md#edit-the-configuration-file) to trigger it on `mod+enter` when the composer is empty instead:

```json
{
  "key": "mod+enter",
  "command": "thread.steerQueuedMessage",
  "when": "composerFocus && turnRunning && composerEmpty"
}
```

- **Edit most recently queued message**: `Option+Up` (macOS) or `Alt+Up` (Windows/Linux) at the start of the composer (`thread.editQueuedMessage`).

Slash commands (such as `/compact` or `/context`) wait for the current turn to finish rather than steering into it. [Goal](#goals) commands are the exception.

If you stop a turn before the agent confirms reading a steer, the message is marked **Cancelled**. Select **Resend** below it to send it again with its attachments: it joins the running turn, or starts a new one if nothing is running. The agent may have read the first copy just before it stopped.

**Settings → HomuCode → Misc.+Agent behavior → Extra features** has three related options. With **Stop or wait jumps
the queue**, a message containing only “stop” or “wait” interrupts the current
turn and goes ahead of queued messages. **Resend unread steers after Stop** covers a
message you steer to Claude while it runs a tool: Claude reads it only after the tool
finishes, so pressing Stop first would lose it, and this sends it again for you. It starts on. **Apply model and effort
changes now** makes a model or effort change on a working thread restart its turn on the
new setting, and the agent carries on without a new message; otherwise the change waits for
the next turn. The other two options start off.

On web and desktop, check **Apply instantly** in the model picker to apply each change to the
running turn regardless of the environment's setting. To apply only the final selection, leave
that checkbox off and enable **Apply model and effort when closing the picker** under
**Settings → HomuCode → Misc.+Agent behavior → Extra features**. With both picker options off, the environment setting
continues to apply. On an idle thread, saved model changes appear in the chat right away. The next
message uses the saved choice, including messages from another thread. Switching provider instances
during a running turn still waits until you send a message.

## Queue messages offline on mobile

Mobile keeps local copies of draft attachments so you can preview them and queue messages offline. Uploads resume on reconnect, and drafts/queued messages survive app restarts and T3 Connect sign-out (restored when signing back into the same account).

## Custom models and defaults

- **Remembered defaults**: T3 Code remembers your last provider, model, and options for new threads. A project's configured model overrides this. Leaving reasoning level or service tier unset uses the provider's default.
- **Custom models**: Add unlisted models in **Settings → Providers → Models** (web and desktop; not supported for Antigravity, which uses its account catalog).
- **Rename a built-in model across all clients**: Add an entry in the server's `userdata/settings.json`:

```json
{
  "providerInstances": {
    "codex": {
      "driver": "codex",
      "config": { "customModels": [{ "slug": "gpt-5.5", "name": "Team GPT" }] }
    }
  }
}
```

## Status line

Enable **Status line** under **Settings → HomuCode → Misc.+Agent behavior**. The context dial shows the percentage used and the
token count. The 5-hour and weekly dials show the percentage remaining. A tick marks
the projected remainder at reset. In a narrow bar, labels shorten and the weekly limit
stays visible longer than the 5-hour limit. The 5-hour dial appears when your provider
reports that limit. Each quota bar can be hidden independently. Use **Bar order** to
move the 5-hour, weekly, and custom bars.
On desktop and web, the model picker colors the reasoning effort. On mobile, the status
line colors the model and effort together. As space gets tight, it shortens the model
name while keeping its version, such as `A6.2 hi`.

The thread’s estimated share of the weekly limit covers recorded main-agent usage in the
active provider thread. For CLIProxyAPI it shows a separate estimate for each account
recorded in the usage ledger. Estimates use measured subscription rates for the model,
input, cache reads, cache writes and output. Estimates are unavailable for unmeasured
models and speed tiers. A trailing + indicates incomplete attribution or
pricing. Claude also reports API time and output style on completed turns.

When CLIProxyAPI omits the plan and every Claude account on that hub uses Ultra, set
`claudeUltra` to `true` on that entry in the server’s `usageLimitSources` settings.

Weekly bars go from green at 100% remaining to red at 0%. The 5-hour bar defaults to
coloring by the forecast at reset. To color either bar by burn rate, set its **Target rate**
in percentage points per hour. The target is the midpoint of the color scale. Slower
usage moves the color toward green and faster usage moves it toward red.

Hover or focus the status line on desktop and web, or tap it on mobile, to see the details
and open **Status line settings**. The smoothing controls adjust how much recent usage
affects the forecast. The defaults are 30 minutes for the 5-hour bar and one day for
weekly bars. Select **Exponential moving average**, **Sliding window**, or **Since last
reset** for each built-in quota bar. Set the length when using a sliding window.
An EMA decays between quota observations. For a supported weekly account with a
configured ledger, the status line also estimates the impact of HomuCode requests and
the previous interval's unexplained usage. It caps the estimated drop at one percentage
point between provider meter changes.

For a [configured CLIProxyAPI hub](usage.md#connect-a-cliproxyapi-hub), the percentages pool
the latest account readings, and the countdown shows the next reset.
Pooled weekly Codex and Claude quotas use monthly subscription prices as relative weights
when each account's tier and price are known. If a multi-account weekly quota cannot be
combined, the status line shows separate dials. Set an **Account name** in Status line
settings to label one. Unnamed accounts show just the quota.
**Quota pace** shows how much of the remaining quota you are on track to use before reset.
At 100%, you would run out right at reset. Above 100%, you would run out sooner.
A negative projected remainder shows how far past the limit that pace would take you.
Quota pace is on by default and can be hidden independently for each bar with a reset
forecast.

Select an environment in Status line settings and choose **Add custom bar** to show a tracked
quota, grouped usage, or a custom metric. Give the bar a label and optionally a target rate.
Grouped usage can cover every account behind a provider instance, accounts serving
selected models, or a list of accounts. It combines allowances using measured weekly
capacities. Choose quota percentages or HomuCode usage only, and an EMA, sliding window,
account reset, or start time returned by a command for that bar. The start-time command
reads the status-line JSON on stdin and prints one ISO timestamp. Historical windows
need quota readings or ledger entries for their selected interval.
If you choose a custom metric, set **Metrics command** to a command that reads
the status-line JSON on stdin and prints a JSON object keyed by metric name. For example,
`{"build":{"remainingPercent":64,"burnRatePercentPerHour":2.5}}` supplies the metric
`build`. The burn rate and an ISO `resetsAt` timestamp are optional. A bar for a metric the
command does not report shows a dash. If the command fails, its bars keep their last values.
After 10 minutes without a new reading they show a warning, and the details say when they
were last updated. The command can report this itself with an optional ISO `observedAt`
timestamp and `"stale": true` on a metric. Tracked quota and grouped usage bars appear when
their source reports a value.

On desktop and web, **All models** shows the environment's provider quotas. Turn on
**Show model names** in the section to see each provider's model list. Both preferences
are available under **Settings → HomuCode → Misc.+Agent behavior → Extra features**.

To draw your own, set **Status line command** to any shell command: it receives Claude
Code's status line JSON on stdin and runs in the thread's folder, so a script written for
Claude Code's `statusLine` setting works unchanged. Its output shows as a line of text in
place of the dials. Colors take the matching colors of your theme, percentages are drawn
as bars, and when room is short the version, `user@host` and the directory are left out
first.

On mobile, the status line sits beside the title when there is room and appears as a compact
button beneath the top bar on narrower screens. Tap it for the full details. A custom
command displays its text in the same place, with the full output available on tap.

## Quote an assistant response

- **Web and desktop**: Select text in an assistant message or an expanded proposed plan and click **Cite** in the toolbar next to the selection. Click the pencil on the chip to add or edit a comment; click the chip to jump back to the source.
- **Mobile**: Long-press an assistant response or proposed plan, select text, and tap **Cite**. Tap a quote chip to edit its comment, remove it, or jump to the source.

Quoted text and comments count toward the message length limit and are preserved across copy/paste and [stashed prompts](#prompt-stash).

## Recall a sent prompt

On web and desktop, press `ArrowUp` in an empty composer to recall earlier prompts in the thread. Older prompts load as you reach them. Press `ArrowDown` to move forward. Recall restores prompt text along with thread and machine mentions. Editing a recalled prompt turns it into a normal draft.

## Suggested next prompt

After a turn completes, the empty composer shows a predicted next message (tab complete) for providers that support it. It is on by default. Turn it off in **Settings → Threads → Suggest next prompt** (web and desktop). Each environment keeps its own setting.

- Press `Tab` or `Right Arrow` to accept or `Escape` to dismiss. On mobile, type a space in the empty composer to accept.
- Each suggestion uses one cached request against your plan's usage. Predictions never run tools.
- Open threads may need a restart to pick up a change to the setting. Codex needs CLI version 0.165+ (update in **Settings → Providers**).

## Edit an earlier prompt

On web and desktop, select **Edit from here** under a sent message to rewind the conversation to before that message and return it to the composer:

- **Revert and keep changes**: Rewinds the conversation only.
- **Revert files too**: Restores workspace files to the checkpoint before that message (including your own edits). Only available for worktree threads when no other thread or active session shares that directory.

Rewinding removes later messages from the active thread and provider history (requires provider rewind support), but cannot undo external actions or separate provider memory.

## Prompt stash

On web and desktop, press `Cmd+S` (macOS) or `Ctrl+S` (Windows/Linux) to stash the current draft and its attachments (wait for uploads to finish first). Press the same shortcut in an empty composer to restore the stash (or open the stash menu if you have multiple).

- Holds up to 100 prompts in browser storage; stashes are never auto-deleted.
- Stashes with uploaded files must be restored in their original environment. Uploads expire after 24 hours; use **Attach again** or remove expired files before sending.

## Read replies aloud

Choose a speech provider in **Settings → Voice → Read aloud**, then use **Read aloud**
beside a completed assistant reply. Select it again to stop playback. Leaving the
thread stops it; on mobile, screens opened over the thread, such as a file preview, keep it
reading. Code blocks are skipped by default.

The paragraph and the word being read are highlighted, and the thread scrolls along until
you scroll away. ElevenLabs reports when each word is spoken. For Grok TTS, OpenRouter and local
models, the highlighted word is an estimate unless you download **Word timing** (about 200 MB) in
**Settings → Voice → Read aloud**. With it, your environment lines the reply's words up with the
audio, and reading picked up at a word starts right on it rather than at its sentence. Words not
written in the Latin alphabet are still estimated.

While a reply is read, a small player above the composer pauses, stops, and changes the speed,
and brings you back to the word being read after you scroll away. Click or tap any word in the
reply to continue reading from it. You can also select text in a reply and choose **Read from
here**.

System voices run on your device. Grok TTS, OpenRouter, and ElevenLabs send the reply text
through your selected environment and use API billing. They share the API keys saved for dictation. Choose a model and
voice, then use the preview to try it. For OpenRouter, you can choose **Sign in with OpenRouter**
instead of pasting a key: OpenRouter creates a key for your environment after you approve it. If
your environment isn't reachable over HTTPS or on this computer, OpenRouter shows a code to paste
back into T3 Code instead.

**Local model** reads replies on your selected environment, so the text never leaves it.
Download a model once from the same settings page, where you can search models and filter them by
language. The list starts filtered to your language, so clear the filter to see every model.
Kokoro (about 220 MB) is the default, with natural English voices plus Spanish, French, Hindi,
Italian, and Portuguese. Qwen3-TTS 1.7B (about 2.8 GB) sounds the most natural and reads numbers
and units best in ten languages, but needs a GPU and about 7 GB of memory; Qwen3-TTS 0.6B (about
2 GB) is close behind and lighter. Tiny models such as Kale TTS, Piper, Kitten TTS Mini, and
Pocket TTS stay fast without a GPU, while the largest need a GPU and several gigabytes of memory.
Models with recorded voices imitate speakers from LibriTTS-R audiobook recordings. A few models
are licensed for non-commercial use only, and their descriptions say so. Like dictation models,
they reuse a copy already in the Hugging Face cache, and on web or desktop you can paste the path
of a copy elsewhere and choose **Use existing**. Local models use the GPU through Metal on Apple silicon Macs and Vulkan on Windows
and Linux, and run on macOS, Windows, and Linux with glibc 2.28 or newer.

On mobile, **Background playback** allows speech to continue while the app is in the background.

## Voice input

Dictate into the composer with the microphone button or `mod+shift+d` (web and desktop). Audio stays on-device or goes only to an environment/provider you explicitly choose in **Settings → Voice**. See [Voice input](./voice-input.md) for setup, mobile dictation, and microphone priority.

## Queued messages

Queued messages appear at the end of the thread (web/desktop) or above the composer (mobile). From a queued message you can:

- **Steer now**: Sends it into the running turn, or starts a turn with it when the thread is idle (a slash command moves to the front of the queue instead).
- **Edit**: Opens the message and its attachments in the composer without losing your existing draft.
- **Remove**: Cancels the queued message.

When Claude reports which messages it reads, **Send now** appears below a waiting steer. Use it to
interrupt the current work. On supported Claude versions, HomuCode stops a foreground Bash command
directly or tells Claude to make room for the steer within the current session. HomuCode resends any
steers Claude drops unread.

If you stop the agent or the server restarts, queued messages pause in order. Click **Resume** in an empty composer (or send a new message) to continue. When the provider supports native continuation, **Resume** continues without sending a new prompt.

## Commands and skills

Type `/` for commands or `$` for skills from the selected environment and provider.

Type `:skill-name` to use the same skill picker as a text expander on web, desktop, or mobile. Choosing a local skill inserts its instructions into your draft, without the YAML metadata. Edit or remove the text before sending; the skill file stays available for reuse. Unreadable or truncated files leave your draft unchanged. Remote-only skills still use `$` invocation.

- Skills also appear in the `/` menu unless you disable **Settings → Chat → Show skills in slash menu** (under Advanced).
- Provider commands must start the message. `/model` and `$` skills work on any line.
- `/fork` opens a new thread with the conversation through the last completed agent reply.
- `/compact` reduces context usage when supported by the provider.
- `/q <question>` (web and desktop) asks one question on the **Quick model** selected in **Settings → HomuCode → Misc.+Agent behavior**, then returns to the thread's model for the next message. Choose a quick model first; it is off until you do.
- `/cd <folder>` (web and desktop) changes the folder a thread works in. Relative paths start from its current folder, and `~` refers to the server's home directory. An existing thread must be idle; it keeps its conversation and uses the new folder on its next turn. In an unsent draft, `/cd` opens a new thread in the destination project, adding the project if it does not exist yet.
- `/clear` starts a fresh provider session in the same thread (earlier messages and diffs stay visible above a **New session** divider).
- After adding or changing skills, plugins, or MCP servers, run **Restart agent session** from the command palette so your next message picks up the new config.
- Turn on **Settings → Appearance → Thread details → Context window** to view reported context usage. For automatic idle compaction on Claude, see [compact long conversations](./providers-claude.md#compact-long-conversations).

## Goals

With Codex, Claude, and OpenCode 2.2.5+, send `/goal <criteria>` (for example, `/goal all tests in packages/api pass`) so the agent keeps working across turns until the goal is met.

- `/goal` shows the current goal; `/goal clear` removes it.
- Codex and OpenCode support `/goal pause` and `/goal resume` (stopping pauses the goal).
- On Claude, stopping ends the current turn but keeps the goal active for your next message.
- Sending a new goal or `/goal resume` while working interrupts the current turn unless queued; `/goal clear` and `/goal pause` interrupt only when the agent is actively working on the goal.

## Context in your message

Attached context—files, terminal excerpts, diff/file review comments, preview annotations, pull requests, and threads—appears as inline chips at your cursor. Click a chip to inspect or open its source; copy/paste and [Prompt stash](#prompt-stash) preserve chips across drafts.

- **Pull requests (`#`)**: On web and desktop, type `#` to browse recent PRs in the current repository (linked PRs appear first), type digits to match by number, or type a word to search by text.
- **Threads (`@`)**: Type `@` and part of a thread title to reference a thread on the same server (or on a linked machine when Linked environments is enabled). You can also drag threads from the sidebar onto the composer, or paste a copied thread link. The prompt carries only a reference—the agent reads the thread on demand. Dropping a thread from an unlinked environment attaches a snapshot transcript file instead.
- **Projects (`@`)**: Type `@` and part of a project name to insert its folder path. Projects on the thread's machine appear with their full paths, even outside the current workspace. This references the project folder without changing the thread's workspace; the agent's file access permissions still apply.
- **Models (`@`)**: Type `@` and part of a model or provider name (e.g. `@opus` or `@opus:opencode`) to reference a model in your prompt (such as for delegation) without changing the thread's model.
- **Images vs. files**: Images keep a thumbnail shelf above the composer plus optional inline chips; files live only as inline chips (deleting the last chip removes the file).

## Attached files

Select any file chip in a draft or sent message to preview it (syntax-highlighted code/JSON, rendered/raw Markdown/HTML/CSV/TSV, audio playback, and ZIP folder browsing). Select **Load anyway** when a remote attachment exceeds the preview download limit.

When a preview asks for a file password, enter it and select **Unlock**. T3 Code uses the password on your device. Web and desktop can unlock supported PDF, ZIP, Office, and OpenDocument files. The mobile app can unlock ZIP attachments, and Android can unlock PDFs. Ebooks protected by DRM need a compatible reader.

## Images and videos in messages

Select an image or video attachment or link to preview it.

- **Web and desktop**: Right-click media to save it or copy its path/URL.
- **Mobile**: Long-press a thumbnail and choose **Save or share**.

File links point to the file on the environment's machine, so moving or deleting the original breaks the preview—save a copy if you need to keep it.

## Files outside the workspace

Following an agent's file link to a file outside the workspace opens it read-only. External HTML files cannot load neighboring scripts, styles, or images.

## HTML and PDF files in the file viewer

On web and desktop, HTML and PDF files open rendered (HTML previews are sandboxed from your T3 Code session; line-specific HTML links open source view). On mobile, PDFs open in the native iOS viewer or an installed Android viewer.
