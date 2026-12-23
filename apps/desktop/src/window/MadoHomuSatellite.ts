// oxlint-disable-next-line effecttsgo/node-builtin-import -- The satellite is a separate GUI process that outlives no Effect scope.
import * as NodeChildProcess from "node:child_process";
import * as Electron from "electron";

// Linux docks group windows by the process's app id, so MadoHomu needs its own process to get its own icon.
const MADOHOMU_SATELLITE_FLAG = "--madohomu-satellite";
const MADOHOMU_SATELLITE_DESKTOP_NAME = "t3code-madohomu.desktop";
const LAUNCH_ENV = "T3CODE_MADOHOMU_SATELLITE_LAUNCH";
const USER_DATA_ENV = "T3CODE_MADOHOMU_SATELLITE_USER_DATA";

export interface MadoHomuSatelliteLaunch {
  /** Origin that serves the web app and proxies `/api` to the local backend. */
  readonly origin: string;
  /** Path and query of the MadoHomu page on that origin. */
  readonly path: string;
  readonly credential: string;
  readonly newWindow: boolean;
}

export const isMadoHomuSatelliteLaunch = (argv: ReadonlyArray<string>) =>
  argv.includes(MADOHOMU_SATELLITE_FLAG);

const isLaunch = (value: unknown): value is MadoHomuSatelliteLaunch => {
  if (typeof value !== "object" || value === null) return false;
  const launch = value as Record<string, unknown>;
  return (
    typeof launch.origin === "string" &&
    typeof launch.path === "string" &&
    typeof launch.credential === "string" &&
    typeof launch.newWindow === "boolean"
  );
};

export function spawnMadoHomuSatellite(input: {
  readonly executable: string;
  /** Unpackaged Electron needs the app folder as its first argument. */
  readonly appPath: string | null;
  /** Startup switches the parent needed too, such as `--no-sandbox`. */
  readonly switches: ReadonlyArray<string>;
  readonly userDataDir: string;
  readonly launch: MadoHomuSatelliteLaunch;
}): NodeChildProcess.ChildProcess {
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    [LAUNCH_ENV]: JSON.stringify(input.launch),
    [USER_DATA_ENV]: input.userDataDir,
  };
  delete env.ELECTRON_RUN_AS_NODE;
  const child = NodeChildProcess.spawn(
    input.executable,
    [
      ...input.switches,
      ...(input.appPath === null ? [] : [input.appPath]),
      MADOHOMU_SATELLITE_FLAG,
    ],
    { env, stdio: "ignore" },
  );
  child.on("error", () => {});
  child.unref();
  return child;
}

/** Runs instead of the desktop app: one MadoHomu window per launch, signed in through the backend. */
export function runMadoHomuSatellite(): void {
  const app = Electron.app;
  let initial: unknown = null;
  try {
    initial = JSON.parse(process.env[LAUNCH_ENV] ?? "null");
  } catch {}
  const userData = process.env[USER_DATA_ENV];
  delete process.env[LAUNCH_ENV];
  delete process.env[USER_DATA_ENV];
  if (!isLaunch(initial) || !userData) {
    app.exit(1);
    return;
  }
  app.setDesktopName(MADOHOMU_SATELLITE_DESKTOP_NAME);
  app.setPath("userData", userData);
  // A running satellite takes later launches, so all MadoHomu windows share one dock entry.
  if (!app.requestSingleInstanceLock(initial)) {
    app.exit(0);
    return;
  }
  const windows = new Set<Electron.BrowserWindow>();

  const signIn = async (launch: MadoHomuSatelliteLaunch) => {
    const session = Electron.session.defaultSession;
    const state = await session
      .fetch(new URL("/api/auth/session", launch.origin).href, { credentials: "include" })
      .then((response) => (response.ok ? response.json() : null))
      .catch(() => null);
    if (state?.authenticated === true) return;
    await session.fetch(new URL("/api/auth/browser-session", launch.origin).href, {
      method: "POST",
      credentials: "include",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ credential: launch.credential }),
    });
  };

  const open = async (launch: MadoHomuSatelliteLaunch) => {
    const existing = [...windows].at(-1);
    if (existing && !launch.newWindow) {
      if (existing.isMinimized()) existing.restore();
      existing.show();
      existing.focus();
      return;
    }
    await signIn(launch).catch(() => {});
    const window = new Electron.BrowserWindow({
      width: 1100,
      height: 720,
      minWidth: 360,
      minHeight: 480,
      title: "MadoHomu",
      show: false,
      autoHideMenuBar: true,
      webPreferences: {
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        webviewTag: false,
      },
    });
    windows.add(window);
    window.once("closed", () => windows.delete(window));
    window.once("ready-to-show", () => window.show());
    window.on("page-title-updated", (event) => {
      event.preventDefault();
      window.setTitle("MadoHomu");
    });
    const allowed = (value: string) => {
      try {
        return new URL(value).origin === new URL(launch.origin).origin;
      } catch {
        return false;
      }
    };
    window.webContents.on("will-navigate", (event, url) => {
      if (!allowed(url)) event.preventDefault();
    });
    window.webContents.setWindowOpenHandler(({ url }) => {
      if (/^https?:|^mailto:/i.test(url) && !allowed(url)) void Electron.shell.openExternal(url);
      return { action: "deny" };
    });
    await window.loadURL(new URL(launch.path, launch.origin).href);
  };

  // One launch at a time, so a launch during startup sees the window the previous one opened.
  let opening = app.whenReady();
  const enqueue = (launch: MadoHomuSatelliteLaunch) => {
    opening = opening.then(() => open(launch)).catch(() => {});
  };
  app.on("second-instance", (_event, _argv, _cwd, data) => {
    if (isLaunch(data)) enqueue(data);
  });
  app.on("window-all-closed", () => app.quit());
  enqueue(initial);
}
