// oxlint-disable effecttsgo/node-builtin-import -- Runs the rendered launcher in a real shell.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { afterEach, describe, expect, it } from "vite-plus/test";

import { renderAppImageLauncher } from "./DesktopAppImageLauncher.ts";
import { type CliShimTarget, renderCliShim } from "./DesktopCliShim.ts";

const directories: Array<string> = [];
afterEach(() => {
  for (const directory of directories.splice(0)) {
    NodeFS.rmSync(directory, { recursive: true, force: true });
  }
});

const tempRoot = () => {
  const root = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "t3-cli-shim-"));
  directories.push(root);
  return root;
};

const writeExecutable = (path: string, content: string) => {
  NodeFS.mkdirSync(NodePath.dirname(path), { recursive: true });
  NodeFS.writeFileSync(path, content, { mode: 0o755 });
};

const writeShim = (root: string, target: CliShimTarget) => {
  const shim = NodePath.join(root, "bin", "t3");
  writeExecutable(shim, renderCliShim({ target, shimPath: shim, t3Home: `${root}/home` }));
  return shim;
};

const run = (shim: string, args: ReadonlyArray<string>, env: NodeJS.ProcessEnv = {}) =>
  NodeChildProcess.spawnSync(shim, args, {
    encoding: "utf8",
    env: { PATH: process.env.PATH, ...env },
  });

const REPORTER =
  '#!/bin/sh\necho "node=$ELECTRON_RUN_AS_NODE cli=$T3CODE_CLI_PATH home=$T3CODE_HOME appimage=$APPIMAGE"\nprintf "%s\\n" "$@"\nexit 3\n';

const fakeAppImage = () => {
  const root = tempRoot();
  const image = NodePath.join(root, "image");
  writeExecutable(NodePath.join(image, "t3code"), REPORTER);
  NodeFS.mkdirSync(NodePath.join(image, "resources"), { recursive: true });
  NodeFS.writeFileSync(NodePath.join(image, "resources", "app.asar"), "fixture");
  const appImage = NodePath.join(root, "T3 Code.AppImage");
  writeExecutable(
    appImage,
    [
      "#!/bin/sh",
      '[ "$1" = --appimage-extract ] || exit 9',
      `echo extract >> '${root}/extractions'`,
      '[ "$FAIL_EXTRACT" = 1 ] && exit 1',
      `cp -R '${image}' squashfs-root`,
      "",
    ].join("\n"),
  );
  const shim = writeShim(root, { kind: "appimage", appImage, executableName: "t3code" });
  return { root, image, appImage, shim };
};

// Stays up after a signal until the test lets it finish, like a server shutting down. A group
// signal and the launcher's forwarded one can both arrive; a re-run trap would read stdin's EOF.
const SLOW_SERVER = [
  "#!/bin/sh",
  'trap \'trap "" TERM HUP; echo stopping >&3; read go; echo "stopped $go" >&3; exit 7\' TERM HUP',
  "echo ready",
  "while :; do sleep 0.05; done",
  "",
].join("\n");

const lines = (stream: NodeJS.ReadableStream) => {
  const seen: Array<string> = [];
  const waiters: Array<() => void> = [];
  let buffer = "";
  stream.setEncoding("utf8");
  stream.on("data", (chunk: string) => {
    buffer += chunk;
    const parts = buffer.split("\n");
    buffer = parts.pop()!;
    seen.push(...parts);
    for (const wake of waiters.splice(0)) wake();
  });
  const until = async (match: (line: string) => boolean) => {
    for (;;) {
      const line = seen.find(match);
      if (line !== undefined) return line;
      await new Promise<void>((resolve) => waiters.push(resolve));
    }
  };
  return { seen, until };
};

describe("renderCliShim", () => {
  it.each(["SIGTERM", "SIGHUP"] as const)(
    "keeps the cached runtime available until the server exits after %s to the process group",
    async (signal) => {
      const { image, shim } = fakeAppImage();
      writeExecutable(NodePath.join(image, "t3code"), SLOW_SERVER);
      const child = NodeChildProcess.spawn(shim, [], {
        detached: true,
        env: { PATH: process.env.PATH },
        stdio: ["pipe", "pipe", "ignore", "pipe"],
      });
      let closed = false;
      const exited = new Promise<number | null>((resolve) =>
        child.on("close", (code) => {
          closed = true;
          resolve(code);
        }),
      );
      try {
        const stdout = lines(child.stdout!);
        const events = lines(child.stdio[3] as NodeJS.ReadableStream);
        await stdout.until((line) => line === "ready");
        process.kill(-child.pid!, signal);
        await events.until((line) => line === "stopping");
        child.stdin!.end("go\n");
        expect(await exited).toBe(7);
        expect(events.seen).toEqual(["stopping", "stopped go"]);
      } finally {
        if (!closed) process.kill(-child.pid!, "SIGKILL");
      }
    },
  );

  it("extracts once per image hash and preserves arguments and exit status", () => {
    const { root, appImage, shim } = fakeAppImage();
    const first = run(shim, ["thread", "space and 'quote'"], { APPIMAGE_EXTRACT_AND_RUN: "1" });
    const second = run(shim, ["thread", "space and 'quote'"]);
    expect(first.status).toBe(3);
    expect(second.status).toBe(3);
    expect(second.stdout).toBe(first.stdout);
    expect(first.stdout).toContain("space and 'quote'");
    expect(first.stdout).toContain("/cli-runtime/");
    expect(NodeFS.readFileSync(NodePath.join(root, "extractions"), "utf8")).toBe("extract\n");
    NodeFS.appendFileSync(appImage, "# changed image\n");
    const changed = run(shim, ["--version"]);
    expect(changed.status).toBe(3);
    expect(changed.stdout.split("\n")[1]).not.toBe(first.stdout.split("\n")[1]);
    expect(NodeFS.readFileSync(NodePath.join(root, "extractions"), "utf8")).toBe(
      "extract\nextract\n",
    );
  });

  it("keeps runtime caches per invoking user without changing the install home", () => {
    const { root, shim } = fakeAppImage();
    const firstHome = NodePath.join(root, "first-user");
    const secondHome = NodePath.join(root, "second-user");
    const first = run(shim, [], { HOME: firstHome });
    const second = run(shim, [], { HOME: secondHome });
    expect(first.status).toBe(3);
    expect(second.status).toBe(3);
    expect(first.stdout).toContain(`home=${root}/home`);
    expect(second.stdout).toContain(`home=${root}/home`);
    expect(first.stdout).toContain(`${firstHome}/.cache/t3code/cli-runtime/`);
    expect(second.stdout).toContain(`${secondHome}/.cache/t3code/cli-runtime/`);
    const xdg = NodePath.join(root, "xdg-cache");
    expect(run(shim, [], { HOME: firstHome, XDG_CACHE_HOME: xdg }).stdout).toContain(
      `${xdg}/t3code/cli-runtime/`,
    );
  });

  it("retries failed extraction without publishing a partial runtime", () => {
    const { root, shim } = fakeAppImage();
    expect(run(shim, [], { FAIL_EXTRACT: "1" }).status).toBe(1);
    const cache = NodePath.join(root, "home", ".cache", "t3code", "cli-runtime");
    expect(NodeFS.readdirSync(cache).filter((name) => !name.endsWith(".lock"))).toEqual([]);
    expect(run(shim, []).status).toBe(3);
  });

  it("serializes concurrent extraction and forwards stdin", async () => {
    const { root, image, shim } = fakeAppImage();
    writeExecutable(NodePath.join(image, "t3code"), "#!/bin/sh\ncat\n");
    const invoke = () =>
      new Promise<{ status: number | null; stdout: string }>((resolve, reject) => {
        const child = NodeChildProcess.spawn(shim, [], { env: { PATH: process.env.PATH } });
        let stdout = "";
        child.stdout.on("data", (data) => {
          stdout += data;
        });
        child.on("error", reject);
        child.on("close", (status) => resolve({ status, stdout }));
        child.stdin.end("private input");
      });
    expect(await Promise.all([invoke(), invoke()])).toEqual([
      { status: 0, stdout: "private input" },
      { status: 0, stdout: "private input" },
    ]);
    expect(NodeFS.readFileSync(NodePath.join(root, "extractions"), "utf8")).toBe("extract\n");
  });

  it("tells the cached CLI which AppImage launched it", () => {
    const { appImage, shim } = fakeAppImage();
    const result = run(shim, ["--version"]);
    expect(result.status).toBe(3);
    expect(result.stdout).toContain(`appimage=${appImage}`);
    const closedStdin = NodeChildProcess.spawnSync("sh", ["-c", '"$0" --version <&-', shim]);
    expect(closedStdin.status).toBe(3);
  });

  it("keeps the install's T3 home under sudo, unless one is set", () => {
    const root = tempRoot();
    writeExecutable(NodePath.join(root, "app"), REPORTER);
    const shim = writeShim(root, {
      kind: "direct",
      executable: NodePath.join(root, "app"),
      entry: "/bin.mjs",
    });
    expect(run(shim, []).stdout).toContain(`home=${root}/home`);
    expect(run(shim, [], { T3CODE_HOME: "/elsewhere" }).stdout).toContain("home=/elsewhere");
    const relative = NodeChildProcess.spawnSync("./bin/t3", [], { cwd: root, encoding: "utf8" });
    expect(relative.stdout).toContain(`cli=${shim}`);
  });

  it("runs an installed app's server directly", () => {
    const root = tempRoot();
    const executable = NodePath.join(root, "opt", "T3 Code", "t3code");
    writeExecutable(executable, REPORTER);
    const shim = writeShim(root, {
      kind: "direct",
      executable,
      entry: "/opt/T3's/app.asar/bin.mjs",
    });
    expect(run(shim, ["browser", "setup"]).stdout.split("\n").slice(1)).toEqual([
      "/opt/T3's/app.asar/bin.mjs",
      "browser",
      "setup",
      "",
    ]);
  });

  it("writes a Windows launcher that keeps cmd from reinterpreting paths", () => {
    const executable = "C:\\Apps\\R&whoami&X 100%\\!CHANNEL!\\T3 Code.exe";
    const script = renderCliShim({
      target: { kind: "windows", executable, entry: "C:\\Apps\\server.asar\\bin.mjs" },
      shimPath: "C:\\Users\\José\\.t3\\bin\\t3.cmd",
      t3Home: "C:\\Users\\José\\.t3",
    });
    const lines = script.split("\r\n");
    expect(lines).toContain("setlocal EnableExtensions DisableDelayedExpansion");
    expect(lines).toContain("chcp 65001 >nul");
    expect(lines).toContain(
      'if exist "C:\\Apps\\R&whoami&X 100%%\\!CHANNEL!\\T3 Code.exe" goto run',
    );
    const bare = lines.filter(
      (line) => line.includes("whoami") && !/"[^"]*whoami[^"]*"/.test(line),
    );
    expect(bare).toEqual([]);
    expect(lines).toContain('set "T3CODE_CLI_PATH=C:\\Users\\José\\.t3\\bin\\t3.cmd"');
  });
});

describe("renderAppImageLauncher", () => {
  it("reuses the CLI cache and forwards exact desktop URLs without Node mode or a CLI entry", () => {
    const { root, image, appImage, shim } = fakeAppImage();
    writeExecutable(
      NodePath.join(image, "t3code"),
      '#!/bin/sh\nprintf "%s\\n" "node=$ELECTRON_RUN_AS_NODE" "image=$APPIMAGE" "activation=$XDG_ACTIVATION_TOKEN startup=$DESKTOP_STARTUP_ID" "$@"\nexit 3\n',
    );
    expect(run(shim, []).status).toBe(3);
    const desktop = NodePath.join(root, "bin", "t3-desktop");
    writeExecutable(
      desktop,
      renderAppImageLauncher({ appImage, executableName: "t3code", t3Home: `${root}/home` }),
    );
    const url = "t3code://threads/env/mcp%3Alaunch%3Atarget%2520id";
    const result = run(desktop, [url, "space and 'quote'"], {
      ELECTRON_RUN_AS_NODE: "1",
      APPIMAGE_EXTRACT_AND_RUN: "1",
      XDG_ACTIVATION_TOKEN: "user-launch-token",
      DESKTOP_STARTUP_ID: "user-startup-id",
    });
    expect(result.status).toBe(3);
    expect(result.stdout.split("\n")).toEqual([
      "node=",
      `image=${appImage}`,
      "activation=user-launch-token startup=user-startup-id",
      url,
      "space and 'quote'",
      "",
    ]);
    expect(NodeFS.readFileSync(NodePath.join(root, "extractions"), "utf8")).toBe("extract\n");
  });

  it("falls back to the pinned AppImage when the cache cannot be prepared", () => {
    const { root, appImage } = fakeAppImage();
    writeExecutable(
      appImage,
      '#!/bin/sh\nprintf "%s\\n" "node=$ELECTRON_RUN_AS_NODE" "$@"\nexit 7\n',
    );
    const desktop = NodePath.join(root, "bin", "t3-desktop");
    writeExecutable(
      desktop,
      renderAppImageLauncher({ appImage, executableName: "t3code", t3Home: `${root}/home` }),
    );
    const invalidCache = NodePath.join(root, "not-a-directory");
    NodeFS.writeFileSync(invalidCache, "fixture");
    const url = "t3code://threads/env/target";
    const result = run(desktop, [url], { XDG_CACHE_HOME: invalidCache, ELECTRON_RUN_AS_NODE: "1" });
    expect(result.status).toBe(7);
    expect(result.stdout).toBe(`node=\n${url}\n`);
  });
});
