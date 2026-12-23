// oxlint-disable effecttsgo/node-builtin-import -- Matches the cached launcher to the running executable before app readiness.
import * as NodePath from "node:path";
import { assert, describe, it } from "@effect/vitest";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { beforeEach, vi } from "vite-plus/test";

const {
  accessSyncMock,
  appendSwitchMock,
  getSwitchValueMock,
  hasSwitchMock,
  registerSchemesMock,
  setDesktopNameMock,
  mkdirSyncMock,
  writeFileSyncMock,
  copyFileSyncMock,
  execFileSyncMock,
  readFileSyncMock,
  symlinkSyncMock,
} = vi.hoisted(() => ({
  accessSyncMock: vi.fn(),
  appendSwitchMock: vi.fn(),
  getSwitchValueMock: vi.fn(),
  hasSwitchMock: vi.fn(),
  registerSchemesMock: vi.fn(),
  setDesktopNameMock: vi.fn(),
  mkdirSyncMock: vi.fn(),
  writeFileSyncMock: vi.fn(),
  copyFileSyncMock: vi.fn(),
  execFileSyncMock: vi.fn(),
  readFileSyncMock: vi.fn(),
  symlinkSyncMock: vi.fn(),
}));

vi.mock("electron", () => ({
  app: {
    setDesktopName: setDesktopNameMock,
    getVersion: () => "0.0.37",
    isPackaged: true,
    getAppPath: () => "/tmp/.mount_T3/resources/app.asar",
    commandLine: {
      appendSwitch: appendSwitchMock,
      getSwitchValue: getSwitchValueMock,
      hasSwitch: hasSwitchMock,
    },
  },
  protocol: {
    registerSchemesAsPrivileged: registerSchemesMock,
  },
}));

vi.mock("node:fs", () => ({
  constants: { X_OK: 1 },
  accessSync: accessSyncMock,
  readFileSync: readFileSyncMock,
  existsSync: () => false,
  mkdirSync: mkdirSyncMock,
  writeFileSync: writeFileSyncMock,
  copyFileSync: copyFileSyncMock,
  symlinkSync: symlinkSyncMock,
}));

vi.mock("node:child_process", () => ({
  execFileSync: execFileSyncMock,
}));

import { renderAppImageLauncher } from "./DesktopAppImageLauncher.ts";
import * as DesktopConfig from "./DesktopConfig.ts";
import * as DesktopPreReadyPlatform from "./DesktopPreReadyPlatform.ts";

describe("DesktopPreReadyPlatform", () => {
  beforeEach(() => {
    accessSyncMock.mockReset();
    appendSwitchMock.mockReset();
    getSwitchValueMock.mockReset();
    hasSwitchMock.mockReset();
    registerSchemesMock.mockReset();
    setDesktopNameMock.mockReset();
    mkdirSyncMock.mockReset();
    writeFileSyncMock.mockReset();
    copyFileSyncMock.mockReset();
    execFileSyncMock.mockReset();
    readFileSyncMock.mockReset().mockReturnValue("{}");
    symlinkSyncMock.mockReset();
  });

  it.effect.each([
    { previousEntry: undefined, label: "missing" },
    { previousEntry: 'Exec="/Applications/deleted-previous.AppImage" %U', label: "stale" },
  ])("prepares a $label Linux desktop entry before startup yields", ({ previousEntry }) => {
    vi.stubEnv("VITE_DEV_SERVER_URL", "");
    getSwitchValueMock.mockReturnValue("");
    let desktopName = "t3code.desktop";
    let desktopEntry = previousEntry;
    let iconInstalled = false;
    let handler: string | undefined;
    const iconSource = "/tmp/.mount_T3/resources/app.asar/apps/desktop/prod-resources/icon.png";
    const iconPath = "/xdg/icons/com.t3tools.T3Code.desktop.png";
    const iconBytes = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
    readFileSyncMock.mockImplementation((path: string) => {
      if (path === iconSource) return iconBytes;
      return "{}";
    });
    setDesktopNameMock.mockImplementation((name: string) => {
      desktopName = name;
    });
    writeFileSyncMock.mockImplementation((path: string, contents: string | Buffer) => {
      if (path === "/xdg/applications/com.t3tools.T3Code.desktop") desktopEntry = String(contents);
      if (path === "/xdg/com.t3tools.T3Code/open-url") handler = String(contents);
      if (path === iconPath) iconInstalled = Buffer.compare(Buffer.from(contents), iconBytes) === 0;
    });

    return Effect.scoped(
      Effect.gen(function* () {
        const portalIdentity = Promise.resolve().then(() => ({
          desktopName,
          desktopEntry,
          iconInstalled,
          handler,
        }));
        yield* Layer.build(
          DesktopPreReadyPlatform.layer.pipe(
            Layer.provide(Layer.succeed(HostProcess.Platform, "linux")),
            Layer.provide(
              DesktopConfig.layerTest({
                XDG_DATA_HOME: "/xdg",
                APPIMAGE: "/Applications/current.AppImage",
                T3CODE_HOME: " /home/alice/.t3-desktop ",
              }),
            ),
          ),
        );
        const identity = yield* Effect.promise(() => portalIdentity);
        assert.equal(identity.desktopName, "com.t3tools.T3Code.desktop");
        assert.include(identity.desktopEntry ?? "", "Exec=/xdg/com.t3tools.T3Code/open-url %U");
        assert.include(identity.handler ?? "", "app='/Applications/current.AppImage'");
        assert.include(identity.handler ?? "", "T3CODE_HOME='/home/alice/.t3-desktop'");
        assert.include(identity.desktopEntry ?? "", "Name=HomuCode (Beta)");
        assert.include(identity.desktopEntry ?? "", "MimeType=x-scheme-handler/t3code;");
        assert.include(
          identity.desktopEntry ?? "",
          "Icon=/xdg/icons/com.t3tools.T3Code.desktop.png",
        );
        assert.equal(
          copyFileSyncMock.mock.calls.length,
          0,
          "icon must not be copied out of the app bundle",
        );
        assert.isTrue(identity.iconInstalled, "icon must be written from the bundled bytes");
      }),
    ).pipe(Effect.ensuring(Effect.sync(() => vi.unstubAllEnvs())));
  });

  it.effect.each(["current", "stale", "not-executable"] as const)(
    "keeps a %s cached URL launcher correct across successive second-instance startups",
    (state) => {
      vi.stubEnv("VITE_DEV_SERVER_URL", "");
      getSwitchValueMock.mockReturnValue("");
      const appImage = "/Applications/current.AppImage";
      const launcher = "/isolated/bin/t3-desktop";
      const script = renderAppImageLauncher({
        appImage: state === "stale" ? "/Applications/old.AppImage" : appImage,
        executableName: NodePath.posix.basename(process.execPath),
        t3Home: "/isolated",
      });
      readFileSyncMock.mockImplementation((path: string) => (path === launcher ? script : "{}"));
      if (state === "not-executable") {
        accessSyncMock.mockImplementation(() => {
          throw new Error("EACCES");
        });
      }
      return Effect.gen(function* () {
        for (const _launch of [1, 2]) {
          yield* DesktopPreReadyPlatform.make;
          const entry = writeFileSyncMock.mock.calls
            .filter(([path]) => path === "/xdg/applications/com.t3tools.T3Code.desktop")
            .at(-1)?.[1];
          assert.include(entry, "Exec=/xdg/com.t3tools.T3Code/open-url %U");
          const handler = writeFileSyncMock.mock.calls
            .filter(([path]) => path === "/xdg/com.t3tools.T3Code/open-url")
            .at(-1)?.[1];
          if (state === "current") assert.include(handler, `exec '${launcher}'`);
          else assert.notInclude(handler, `exec '${launcher}'`);
        }
      }).pipe(
        Effect.provideService(HostProcess.Platform, "linux"),
        Effect.provide(
          DesktopConfig.layerTest({
            XDG_DATA_HOME: "/xdg",
            APPIMAGE: appImage,
            T3CODE_HOME: "/isolated",
          }),
        ),
        Effect.ensuring(Effect.sync(() => vi.unstubAllEnvs())),
      );
    },
  );

  it.effect.each([
    { relaunchedByUpdater: "true", restored: true },
    { relaunchedByUpdater: "", restored: false },
  ])(
    "restores the versioned AppImage path an update removed (updater relaunch: $relaunchedByUpdater)",
    ({ relaunchedByUpdater, restored }) => {
      vi.stubEnv("VITE_DEV_SERVER_URL", "");
      getSwitchValueMock.mockReturnValue("");
      const entryPath = "/xdg/applications/com.t3tools.T3Code.desktop";
      const files = new Map([[entryPath, "Exec=/Applications/T3-Code-0.1.8-x86_64.AppImage %U\n"]]);
      readFileSyncMock.mockImplementation((path: string) => files.get(path) ?? "{}");
      writeFileSyncMock.mockImplementation((path: string, contents: string | Buffer) => {
        files.set(path, String(contents));
      });

      return Effect.scoped(
        Effect.gen(function* () {
          yield* Layer.build(
            DesktopPreReadyPlatform.layer.pipe(
              Layer.provide(Layer.succeed(HostProcess.Platform, "linux")),
              Layer.provide(
                DesktopConfig.layerTest({
                  XDG_DATA_HOME: "/xdg",
                  APPIMAGE: "/Applications/T3-Code-x86_64.AppImage",
                  APPIMAGE_SILENT_INSTALL: relaunchedByUpdater,
                }),
              ),
            ),
          );
          assert.deepEqual(
            symlinkSyncMock.mock.calls,
            restored
              ? [["T3-Code-x86_64.AppImage", "/Applications/T3-Code-0.1.8-x86_64.AppImage"]]
              : [],
          );
          assert.include(
            files.get("/xdg/com.t3tools.T3Code/open-url"),
            "app='/Applications/T3-Code-x86_64.AppImage'",
          );
        }),
      ).pipe(Effect.ensuring(Effect.sync(() => vi.unstubAllEnvs())));
    },
  );
});
