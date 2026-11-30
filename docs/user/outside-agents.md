# Outside agents

Agents that T3 Code did not start can work with an environment through its MCP
server. They can read projects and threads, start and message threads, and
check which providers and models are available. This covers Claude Code or
Codex in your own terminal, ChatGPT, and bots that support MCP. Each agent signs
in once, and you choose what it may do.

## Add T3 Code to an assistant app

Open the command palette (`Cmd/Ctrl+K`) and choose **Use T3 Code in another
app (MCP)**, or use the button in **Settings → Sharing & access**. Pick the
app and follow the step for that app. Assistants like
Poke and Claude run in the cloud, so the wizard first asks you to sign in to T3
Connect and turn it on for the environment. To reach your other machines through
the same connection, turn on **Linked environments** in Labs and
[link them](./remote-access.md#link-another-environment).

When the app opens the sign-in page, choose what it may do and approve with your
T3 Connect account. On an older environment, the wizard asks for the level and
gives you a code to paste instead. A code works once, for 5 minutes, and
approves only that level.

For an app that is not listed, choose **Something else…**, add a remote MCP
server with OAuth in that app, and paste the URL. Apps that require their own
client ID cannot connect.

## Get the MCP URL

In **Settings → Environments**, open a saved environment's menu and choose
**Copy MCP URL**. The URL is the environment's address followed by `/mcp`, for
example:

```text
https://<environment-address>/mcp
```

When T3 Connect serves the environment, the copied URL is its T3 Connect
address, which agents can reach from anywhere. Otherwise it uses the route this
device is connected over, so an agent on the same device can reach it.

- **An agent on your own computers** can use `localhost` on the host, T3
  Connect, or any `https` address, such as
  [Tailscale HTTPS](./remote-access.md#tailscale-https). Signing in sends the
  agent's credentials to the environment, and agents only do that over `https`
  or to `localhost`. A plain-`http` LAN or Tailscale address, like
  `http://100.x.y.z:3773`, lets an agent find the environment but not finish
  signing in.
- **A hosted agent**, such as ChatGPT or a bot running in the cloud, must reach
  the environment from the internet. Use the T3 Connect address. A Tailscale
  address only works from your own tailnet.

## Approve a sign-in

The first time an agent connects, it opens a sign-in page. When the agent
reaches the environment through T3 Connect, the page opens on the T3 Code web
app: sign in with the T3 Connect account the environment is linked to and
approve there, without a code. Otherwise the page opens on the environment.
Either page names the agent and where its access goes:

- For an agent on your computer, approval returns to a `localhost` address on
  the computer that opened the page.
- For a hosted agent, approval goes to that service, such as `chatgpt.com`.
  Anyone who runs that service gets the access.

Only approve a sign-in you just started. On the environment's own page, enter a
code from **Use T3 Code in another app (MCP)**, **Settings → Sharing & access**,
or `t3 auth pairing create` on the host. A browser already signed in to the
environment with permission to manage access can approve without a code. On the
web app, **Use a sign-in code instead** opens the environment's own page.

A code from **Use T3 Code in another app (MCP)** already carries the level you
picked there. With another code, choose what the agent may do here: **Auto** is
selected by default, or the closest lower mode allowed by your organization’s
policy. Approving without a code starts at **Read only**:

- **Read only** lets the agent read projects and threads and see
  the available providers and models. It cannot change anything.
- **Supervised** through **Full access** also let it start, message and stop
  threads in every project. A thread it starts or steers cannot run with more
  permissions than the mode you chose.

## What outside agents can call

Some tools only work for an agent running inside a T3 thread, because they act
as that thread: subagents, secret requests, rendered HTML, the browser preview,
devices, and worktree handoff. They still appear in an outside agent's tool
list, but calling one returns an error saying it needs an agent running inside
T3 Code.

- To hand off work, start a thread with `t3_thread_launch`, then follow it with
  `t3_thread_wait` or `t3_thread_read`, instead of `create_threads` or
  `delegate_task`.
- Tools that default to the caller's own project or thread need an explicit
  `projectId` or `threadId`.
- To list threads across projects, call `t3_thread_list` with
  `allProjects: true`, or use `t3_thread_search`.

## Claude Code

```sh
claude mcp add --transport http t3 https://<environment-address>/mcp
claude mcp login t3
```

`claude mcp login` opens the sign-in page in your browser. On a machine
without a browser, add `--no-browser`, open the printed URL elsewhere, and
paste the final URL back when asked. `claude mcp list` shows `t3` as connected
once you approve.

## Codex

```sh
codex mcp add t3 --url https://<environment-address>/mcp
codex mcp login t3
```

`codex mcp login --no-browser` prints the sign-in URL instead of opening it.
`codex mcp list` shows `t3` with OAuth once you approve.

## ChatGPT

Add the environment as a custom MCP app in ChatGPT's apps settings:

1. Create a new app or plugin with a custom MCP server.
2. Set the server URL to `https://<environment-address>/mcp`, using the T3
   Connect address.
3. Choose **OAuth** for authentication. ChatGPT discovers the rest; you do not
   need a client ID or secret.
4. Create the app, then approve the sign-in page that opens.

## Other agents and bots

Any agent that supports remote MCP servers over HTTP with OAuth can connect. Give
it the MCP URL and choose OAuth, and the agent finds the sign-in settings itself.
Agents without OAuth support cannot connect.

## Find your thread ID

Inside T3 Code, use the MCP tool `t3_thread_id` with no arguments to get your
current thread ID. This also works inside a delegated thread. In an agent shell
that carries `T3CODE_THREAD_ID`, run `t3 thread id` or `t3 thread id --json`.

## Scripts on the host

On the machine that runs the environment, `t3 thread` uses the same tools
without a sign-in:

```sh
id=$(t3 thread start . "Find why the tests are slow")
t3 thread send "$id" "Now fix it" --wait
t3 thread show "$id"
t3 thread list
```

`.` means the project that contains the current folder, or a git worktree of
its repository; a project id also works. A new thread uses the project's
default model and permission mode, and runs in the project folder unless you
pass `--worktree <base-branch>`. `send` never interrupts: a busy thread gets
the message as its next turn. Pass `-` as the message to read it from stdin.

To choose the model, pass `--provider <instance-id> --model <slug>`. Add
`--option id=value` for each model option, such as `--option effort=high`.
Option ids and values depend on the model; `true` and `false` set on/off
options.

`--wait` prints the agent's reply. It exits 1 when the run fails or stops, and
2 when the agent waits for an answer you give in the app. Add `--json` for a
result that always includes the thread id.

`t3 thread stop THREAD` stops the active turn and delegated tasks, holds queued
messages, and ends pull request watches for that thread. Add `--json` for the
stop status and the interrupted run ID, if any.

`t3 thread organize THREAD ACTION` runs the thread menu's actions: pin, unpin,
reorder-pin, snooze (`--until`), settle, archive and their reverses, mark-read,
mark-unread, move-project (`--project`, an id or a folder inside it),
move-under (`--parent`), move-to-root, auto-settle-on and auto-settle-off,
stop-session and close-guest-share.

### Any server method

`t3 rpc` calls any method the app's windows call on the server, with its
input as JSON (or `-` to read it from stdin). Agents in a thread can do the
same with the `t3_rpc` tool, which asks you first below Full access.

```sh
t3 rpc --list
t3 rpc server.getSettings
t3 rpc projects.mutate --schema
t3 rpc projects.listEntries '{"cwd": "/home/me/app"}'
```

`--list` names each method and the permission it needs. `--schema` prints a
method's input as JSON Schema instead of calling it. A subscription prints
one JSON line per update until you stop it, or until `--limit` updates.

By default these calls can do anything the app can. In **Settings → Sharing &
access → Agent access**, turn off what agents may not do: sharing and access,
settings, provider accounts and secrets, terminals, approval requests and
questions, saving files, updates and restarts, and deleting projects and threads. Agents can turn more of these
off themselves, but only you can turn one back on there.

## Remove an agent

Approved agents appear under **Settings → Sharing & access** like other clients.
Revoke one there to cut off its access immediately. A sign-in lasts 30 days;
after that the agent asks you to approve it again.

For retry-safe starts, reuse `--client-request-id` on each attempt. The machine-owner
CLI shares its retry namespace across temporary authenticated sessions. Supply
`--provider` and `--model` with repeatable model options such as
`--option reasoningEffort=high --option fast=true`; `--effort high` is shorthand
for the reasoningEffort option. Reusing a key replays the original launch.

Use `t3 pending-request list THREAD --json`, `read THREAD REQUEST --json`, and
`respond THREAD REQUEST --answers-file /absolute/answers.json --json` to answer
pending user questions, or `dismiss THREAD REQUEST` to close one unanswered. `--answers-file -` reads a JSON object from stdin, mapping
question IDs to answers. Secret cards and approvals remain in T3's secure UI.

A project's `t3.json` can configure a local completion receiver:

```json
{ "completionSink": { "command": ["/absolute/receiver", "append-result", "-"] } }
```

T3 passes one JSON object on stdin with `schema: 1`, `project_id`, `thread_id`,
`run_id`, `title`, `status`, `created_at` and `text` (the last visible assistant
message, or an empty string). Reasoning and tool output are excluded. No shell
is used. Terminal outcomes enqueue atomically with the run update. Failed
commands retry after 5 seconds with exponential backoff capped at 5 minutes,
including after restart. The receiver must durably deduplicate `thread_id` plus
`run_id` before exiting zero: a crash after acceptance can repeat the invocation.
A nonzero exit, including an unknown task registration, retains the delivery.
Unreadable or invalid configuration is retried; an absent `t3.json` leaves the project unconfigured, and a valid config without
`completionSink` disables new deliveries. Once selected, a pending delivery keeps
its command and payload across retries. Removing the config does not cancel
already selected deliveries. Receivers run without any model turn.
