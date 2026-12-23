# Outside agents

Connect external agents (Claude Code or Codex in your terminal, ChatGPT, or any OAuth-capable MCP client) to your T3 Code environment over MCP to read projects/threads, launch and message threads, and monitor events.

## Quick setup

Open the command palette (`Cmd/Ctrl+K`) and run **Use T3 Code in another app (MCP)** (or open **Settings → Sharing & access**), pick your app, and follow the prompts.

- Cloud assistants (like ChatGPT or Claude) require **T3 Connect** enabled on the environment.
- To also reach other machines through the same connection, [link them](./remote-access.md#link-another-environment).
- On a headless host, run `t3 mcp url` to print the running server's MCP endpoint. Use `t3 mcp url --json` to also see whether the URL uses T3 Connect.
- To copy the raw MCP endpoint (`https://<environment-address>/mcp`) of the machine you are on, use **MCP URL** in **Settings → Sharing & access**: it is the T3 Connect address when the tunnel is on, otherwise a `localhost` or `https://` address. For a saved remote environment, open its menu in **Settings → Environments → Copy MCP URL**. OAuth requires `https://` or `localhost` (plain `http://` LAN/Tailscale addresses cannot complete OAuth).

### CLI clients and ChatGPT

- **Claude Code**:
  ```sh
  claude mcp add --transport http t3 https://<environment-address>/mcp
  claude mcp login t3   # add --no-browser on headless hosts
  ```
- **Codex**:
  ```sh
  codex mcp add t3 --url https://<environment-address>/mcp
  codex mcp login t3    # add --no-browser on headless hosts
  ```
- **ChatGPT / other OAuth MCP clients**: Add a custom remote MCP server pointing to `https://<environment-address>/mcp` with **OAuth** authentication (no client ID or secret needed).

## Approve access and permissions

The first time an outside agent connects, approve its sign-in page (via your T3 Connect account, an already-authorized browser, or a one-time pairing code from **Settings → Sharing & access** / `t3 auth pairing create`).

- **Read only**: Inspect projects, threads, providers, and models.
- **Supervised → Full access**: Also launch, message, and stop threads up to the granted permission mode. Managing [workflow runs](./workflows.md) or using approval-skipping agent modes requires **Full access** (or your policy's maximum mode).
- Sign-ins last **30 days**; revoke anytime in **Settings → Sharing & access**.

## Available tools and limits

Tools that act as a running T3 thread (`delegate_task`, `create_threads`, `request_secret`, `html_render`, `preview_*`, `device_*`, `t3_worktree_handoff`) only work for agents running **inside** T3 Code.

- Use `t3_thread_launch` + `t3_thread_wait` / `t3_thread_read` to run and follow work.
- If a launch reply is lost, call `t3_thread_list` from the same session with the original `clientRequestId`, project and environment. Use `allProjects: true` for Scratch. An empty list can mean the launch is still in flight. Retrying `t3_thread_launch` can start work if the first request never arrived.
- Pass `projectId` or `threadId` explicitly (or `allProjects: true` on `t3_thread_list`).
- **Find your thread ID**: Inside T3 Code, call `t3_thread_id` with no arguments to get your current thread ID; this also works inside a delegated thread. In an agent shell that carries `T3CODE_THREAD_ID`, run `t3 thread id` or `t3 thread id --json`.
- **MCP Events (`io.modelcontextprotocol/events`)**: Bots can poll, stream, or subscribe via HTTPS webhooks (up to 1-hour leases; latest 1,000 milestones buffered in memory) for turn, approval, guest, PR watch, and workflow events. For local webhook testing, set `T3CODE_MCP_WEBHOOK_ALLOWED_HOSTS=localhost,127.0.0.1` on the server.

## Host scripts (`t3 thread`)

On the server machine itself, drive threads directly without OAuth:

```sh
id=$(t3 thread start . "Find why the tests are slow")
t3 thread send "$id" "Now fix it" --wait
t3 thread show "$id"
t3 thread configure "$id" --provider codex --model gpt-5.5
t3 thread list
```

- Pass `--worktree <base-branch>`, `--title` / `--generate-title`, `--provider <id> --model <slug>`, `--option id=value` (e.g. `reasoningEffort=high` for Codex, `effort=high` for Claude), or `-` to read the prompt from stdin.
- `--wait` prints the reply and exits `1` on failure/stop or `2` when waiting for user input. Add `--json` for structured output including the thread ID.
- `t3 thread configure` prints a thread's provider and model. With `--provider` and `--model` (and `--option`), it saves them right away, as the `t3_thread_configure` tool does. A running turn keeps its model, and the next turn uses the new one. A running turn blocks a provider change.
- `t3 thread list` shows a thread that asked a question as `needs input`. `t3 thread send` answers that question instead of queuing a new turn.

- For retry-safe starts, reuse `--client-request-id` on each attempt; reusing a key replays the original launch. The machine-owner CLI shares its retry namespace across temporary authenticated sessions. `--effort high` is shorthand for `--option reasoningEffort=high`.
- `t3 thread stop THREAD` stops the active turn and delegated tasks, holds queued messages, and ends pull request watches for that thread. Add `--json` for the stop status and the interrupted run ID, if any.
- `t3 thread organize THREAD ACTION` runs the thread menu's actions: pin, unpin, reorder-pin, snooze (`--until`), settle, archive and their reverses, mark-read, mark-unread, move-project (`--project`, an id or a folder inside it), move-under (`--parent`), move-to-root, auto-settle-on and auto-settle-off, stop-session and close-guest-share.
- `t3 pending-request list THREAD --json`, `read THREAD REQUEST --json`, and `respond THREAD REQUEST --answers-file /absolute/answers.json --json` answer pending user questions, and `dismiss THREAD REQUEST` closes one unanswered. `--answers-file -` reads a JSON object from stdin, mapping question IDs to answers. Secret cards and approvals remain in T3's secure UI.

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

## Completion receiver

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
Unreadable or invalid configuration is retried; an absent `t3.json` leaves the project
unconfigured, and a valid config without `completionSink` disables new deliveries. Once
selected, a pending delivery keeps its command and payload across retries. Removing the
config does not cancel already selected deliveries. Receivers run without any model turn.
