# Updating T3 Code

T3 Code clients and servers can run on different machines and must share a compatible orchestration protocol. When a server or provider is behind, the sidebar update button and **Settings → Environments** handle updates.

## HomuCode builds

Linux AppImages from [HomuCode releases](https://github.com/homura-ai/homucode/releases/latest)
use the fork's update feed. Download the latest AppImage there if updating in the app fails.
Builds you package yourself need a rebuild unless you configured an update feed.
The upstream release channels, standalone CLI releases, and app-store updates described below
do not supply HomuCode's fork features.

For an AppImage staged to load on the next start, **Settings → HomuCode → Building Homu** shows the staged
build. When the **Building Homu** page is enabled, look there.
**Undo** disables that AppImage so the preceding staged build loads instead; the notice offers **Redo**.

## Update everything at once

The desktop app and servers running as a T3 Code background service download updates for their current track in advance. Preparing an update leaves the app and server running. Choose when to install it, since restarting can interrupt work. Nightly builds can download several times a day.

Click the **Update** button at the bottom of the sidebar (web or desktop) to update outdated providers, behind servers, and the desktop app in one step.

- Hover to preview what will update; click while running to view per-machine progress or retry failures.
- Confirmation dialogs show which machines are skipped (offline or manual-only) and how many active threads will pause/resume.
- Choose **Later** on the desktop restart countdown to restart when ready.

## Update automatically when agents are idle

Each machine installs updates on its own once its agents have stopped working
for five minutes. The desktop app installs a new version, downloading it first
if needed, once no thread on that machine has run for five minutes and nobody
has used the keyboard or mouse on that machine for five minutes. Each
provider updates once none of that provider's threads on that machine have run
for five minutes, so a busy Codex thread does not hold back a Claude update.
Each version is tried once per start, so a failed update waits for you.

It is on by default. Turn it off for a machine under **Settings → HomuCode → Misc.+Agent behavior →
Extra features → Update when agents are idle**.

## Switch between Stable and Nightly

In the desktop app, change **Settings → About → Update track** to switch connected machines together.

- Moving a background service to an older Stable release requires running `t3 update --channel stable --allow-downgrade` on that host.
- A switch is blocked if the machine's database has schema changes the target track doesn't support yet. macOS desktop apps must switch on that Mac.

## Continue threads after restarts

**Settings → Maintenance → Continue threads after restarts** is enabled by default. After an update, crash, or reboot (once T3 Code starts again), supported active threads automatically resume—and threads waiting on subagents or monitors are woken and notified that background work stopped.

- Threads waiting for your approval/answer/secret—or archived, snoozed, or settled—are not auto-resumed.
- After 3 consecutive crash recoveries of an unfinished turn, the thread waits for your next message.
- Claude background commands also count as background work when **Settings → HomuCode → Misc.+Agent behavior → Keep Claude threads working while background commands run** is on (off by default; applies to new background tasks without restarting). Other background shells and monitors, such as a dev server and its watchdog, do not wake the thread; it learns about them with your next message.

## Update a connected server manually

| Situation                           | Action                                                                                                |
| ----------------------------------- | ----------------------------------------------------------------------------------------------------- |
| Background service / desktop server | Click **Update server** in **Settings → Environments** (desktop hosts relaunch automatically).        |
| Installed `t3` CLI                  | Run `t3 update <version>` on the host (then `t3 service restart` if you declined the restart prompt). |
| `npx` server                        | Stop the server and relaunch with `npx t3@<version>` and your usual flags.                            |
| Package manager (Nix, AUR)          | Update via your package manager.                                                                      |

Each server checks npm/Homebrew/pnpm using its own local registry and proxy settings.

## Update providers

Open **Settings → Providers** and click **Update now** on individual providers or **Update all** across connected environments. Running chats keep using their current CLI until they end; new sessions and model catalogs refresh automatically. (Provider update checks in **Settings → Maintenance** must be enabled to fetch model catalog updates.)

Turn on **Automatically update provider CLIs** in **Settings → Providers → Advanced** to install compatible updates per environment when no agent is working or waiting for your approval. A new release is installed once it has been out for a day, and a failed update is retried once a day later (requires provider update checks).

## Mobile updates

- Update connected environments and providers from **Settings → Environments** on mobile.
- Update the mobile app via the App Store or Google Play (background over-the-air updates apply on next app switch and preserve drafts/queued messages).

## Troubleshooting

- **Version mismatch**: Update whichever side (app or server) the connection notice names.
- **Failed update**: Retry once; confirm you updated the host machine (not just the client) and that only one server owns the T3 home directory.
- **Update refused: run the command from the refusal on the server machine**: A background service last started by an older version may roll an update back when its database upgrade takes long. After an earlier timeout, or with a large database, the server refuses the update from the app and keeps running. Update on the host once instead, in a terminal outside T3 Code, since stopping the service closes T3 Code's terminals. It has no time limit but makes no backup, and the server is down until the upgrade ends. On Linux:
  1. Stop the service: `systemctl --user stop t3code`.
  2. Copy the database file that the message names, with any `-wal` and `-shm` files beside it. For the default T3 home: `mkdir -m 700 ~/t3-backup && cp ~/.t3/userdata/statev2.sqlite* ~/t3-backup/`. Versions before 0.1.0 use `state.sqlite` instead of `statev2.sqlite`.
  3. Run the command from the message (`t3 update --yes --base-dir <T3 home>`). It returns right away and the service finishes the upgrade; follow "Upgrading database (N of M)" in `userdata/logs/boot-service.log` in that T3 home. If the upgrade is interrupted, finished steps are kept and only the interrupted one starts over. Later updates can run from the app again, however long the database upgrade takes.
- **Desktop won't start?** If the recovery window reports an incompatible migration history, use the build that last wrote to the database or install a compatible update. Select **Update** if available or **Copy details** for a bug report.

## Build a development version

Enable **Show Building Homu settings** in **Settings → HomuCode → Building Homu**.
Choose the server's T3 Code checkout, boat CLI, machine type and output folder. Enable cloud
builds or Android APK builds, choose a committed ref (default `origin/main`), and confirm the
build. The boat CLI must be installed and signed in on that server. Status reports the result
and artifact path. Uncommitted edits are excluded.

Android builds return a signed development APK under `~/app/mobile`. **Serve APKs on LAN**
provides a phone download URL on port 8767. Turn it off when finished; serving also stops when
the server exits. The server needs its Android signing key configured before building.

On AppImage installs, enable loading builds, choose a staged AppImage and its SHA-256 checksum,
and confirm loading. T3 restarts and automatically rolls back if it fails to return. Set the
AppImage folder to control which folder the loader launches from. The running and next builds
are shown there; Undo excludes the newest build from the next launch, and Redo restores it.
On desktop, Undo is available in **Settings → HomuCode → Building Homu** while Building Homu is hidden.
