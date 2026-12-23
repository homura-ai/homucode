// oxlint-disable effecttsgo/node-builtin-import -- CLI integration exercises the filesystem boundary.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as NetService from "@t3tools/shared/Net";
import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as TestConsole from "effect/testing/TestConsole";
import { vi } from "vite-plus/test";

import { chmodDeniesAccess } from "../testUtils/filePermissions.ts";
import { symlinksSupported } from "@t3tools/shared/testing/symlinks";
import { runCliWith } from "../binCli.ts";
import { resolveHostCliCommand } from "./invocation.ts";
import * as HostProcess from "@t3tools/shared/HostProcess";

// Windows chmod cannot force these directory or file permission failures.
const windowsHost = HostProcess.Platform.defaultValue() === "win32";

vi.mock("node:fs", { spy: true });

const runCli = (args: ReadonlyArray<string>) =>
  runCliWith(args, { version: "0.0.0" }).pipe(
    Effect.provide(
      Layer.mergeAll(
        NodeServices.layer,
        NodeCrypto.layer,
        NetService.layer,
        FetchHttpClient.layer,
        TestConsole.layer,
      ),
    ),
  );

const runCliIn = (cwd: string, args: ReadonlyArray<string>) =>
  Effect.acquireUseRelease(
    Effect.sync(() => {
      const previous = process.cwd();
      process.chdir(cwd);
      return previous;
    }),
    () => runCli(args),
    (previous) => Effect.sync(() => process.chdir(previous)),
  );

const makeBaseDir = () => NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "t3code-theme-cli-"));

const settingsPathFor = (baseDir: string) => NodePath.join(baseDir, "userdata", "settings.json");

const NIGHTFALL_THEME_JSON = `${JSON.stringify({
  name: "Nightfall",
  appearance: "dark",
  canvas: "#1a1b26",
  accent: "#7aa2f7",
})}\n`;
const JUNK_THEME_JSON = `${JSON.stringify({ name: "Junk" })}\n`;

const readSettings = (baseDir: string): Record<string, unknown> => {
  const raw = NodeFS.readFileSync(settingsPathFor(baseDir), "utf8");
  return JSON.parse(raw) as Record<string, unknown>;
};

const writeSettings = (baseDir: string, settings: Record<string, unknown>) => {
  NodeFS.mkdirSync(NodePath.dirname(settingsPathFor(baseDir)), { recursive: true });
  NodeFS.writeFileSync(settingsPathFor(baseDir), `${JSON.stringify(settings, null, 2)}\n`);
};

describe("t3 theme", () => {
  it.effect("preserves settings it does not recognise", () =>
    Effect.gen(function* () {
      const baseDir = makeBaseDir();
      writeSettings(baseDir, {
        enableProviderUpdateChecks: false,
        somethingFromANewerBuild: { nested: true },
      });

      yield* runCli(["theme", "set", "ocean", "--base-dir", baseDir]);

      const settings = readSettings(baseDir);
      assert.equal(settings.defaultTheme, "ocean");
      assert.equal(settings.enableProviderUpdateChecks, false);
      assert.deepEqual(settings.somethingFromANewerBuild, { nested: true });
    }),
  );

  it.effect("publishes a .json theme file under its filename and sets it", () =>
    Effect.gen(function* () {
      const baseDir = makeBaseDir();
      const themeFile = NodePath.join(baseDir, "nightfall.json");
      NodeFS.writeFileSync(themeFile, NIGHTFALL_THEME_JSON);
      NodeFS.writeFileSync(`${themeFile} `, JUNK_THEME_JSON);

      yield* runCli(["theme", "set", `${themeFile} `, "--base-dir", baseDir]).pipe(
        Effect.provideService(HostProcess.Platform, "win32"),
      );

      const published = NodePath.join(baseDir, "userdata", "themes", "nightfall.json");
      assert.equal(NodeFS.readFileSync(published, "utf8"), NIGHTFALL_THEME_JSON);
    }),
  );

  it.effect("still trims a path that only names a file once trimmed", () =>
    Effect.gen(function* () {
      const baseDir = makeBaseDir();
      const themeFile = NodePath.join(baseDir, "palettes", "nightfall.json");
      NodeFS.mkdirSync(NodePath.dirname(themeFile));
      NodeFS.writeFileSync(themeFile, NIGHTFALL_THEME_JSON);
      NodeFS.mkdirSync(NodePath.join(baseDir, " palettes", "nightfall.json"), { recursive: true });

      yield* runCliIn(baseDir, ["theme", "set", " palettes/nightfall.json", "--base-dir", "."]);
      assert.equal(readSettings(baseDir).defaultTheme, "nightfall");
    }),
  );

  it.effect("publishes a theme file built on a base theme", () =>
    Effect.gen(function* () {
      const baseDir = makeBaseDir();
      const themeFile = NodePath.join(baseDir, "lavender-darker.json");
      NodeFS.writeFileSync(
        themeFile,
        JSON.stringify({
          name: "Lavender Darker",
          appearance: "dark",
          colors: { messageSurface: "#1a0030" },
        }),
      );

      yield* runCli(["theme", "set", themeFile, "--base", "lavender", "--base-dir", baseDir]);

      const published = JSON.parse(
        NodeFS.readFileSync(
          NodePath.join(baseDir, "userdata", "themes", "lavender-darker.json"),
          "utf8",
        ),
      );
      assert.equal(published.appearance, "light");
      assert.equal(published.variants.dark.messageSurface, "#1a0030");
      assert.isString(published.variants.dark.text);
      assert.match(published.css, /Adwaita Sans/);
      assert.equal(readSettings(baseDir).defaultTheme, "lavender-darker");
    }),
  );

  it.effect("refuses to publish over a directory with the theme's file name", () =>
    Effect.gen(function* () {
      const baseDir = makeBaseDir();
      const taken = NodePath.join(baseDir, "userdata", "themes", "nightfall.json");
      NodeFS.mkdirSync(taken, { recursive: true });
      NodeFS.writeFileSync(NodePath.join(taken, "notes.txt"), "notes");
      const themeFile = NodePath.join(baseDir, "nightfall.json");
      NodeFS.writeFileSync(themeFile, NIGHTFALL_THEME_JSON);

      const failure = yield* runCli(["theme", "set", themeFile, "--base-dir", baseDir]).pipe(
        Effect.flip,
      );

      assert.include(String(failure), "is a directory");
      assert.equal(NodeFS.readFileSync(NodePath.join(taken, "notes.txt"), "utf8"), "notes");
      assert.deepEqual(NodeFS.readdirSync(NodePath.dirname(taken)), ["nightfall.json"]);
      assert.equal(NodeFS.existsSync(settingsPathFor(baseDir)), false);
    }),
  );

  it.effect("refuses to publish over a directory created just before backup", () =>
    Effect.gen(function* () {
      const baseDir = makeBaseDir();
      const themeFile = NodePath.join(baseDir, "nightfall.json");
      NodeFS.writeFileSync(themeFile, NIGHTFALL_THEME_JSON);
      const themesDir = NodePath.join(baseDir, "userdata", "themes");
      const destination = NodePath.join(themesDir, "nightfall.json");
      const notes = NodePath.join(destination, "notes.txt");
      const { renameSync } = yield* Effect.promise(() => vi.importActual<typeof NodeFS>("node:fs"));
      using _insertDirectory = vi.spyOn(NodeFS, "renameSync").mockImplementationOnce((from, to) => {
        NodeFS.mkdirSync(destination);
        NodeFS.writeFileSync(notes, "notes");
        renameSync(from, to);
      });

      const failure = yield* runCli(["theme", "set", themeFile, "--base-dir", baseDir]).pipe(
        Effect.flip,
      );

      assert.include(String(failure), "is a directory");
      assert.equal(NodeFS.readFileSync(notes, "utf8"), "notes");
      assert.deepEqual(NodeFS.readdirSync(themesDir), ["nightfall.json"]);
      assert.equal(NodeFS.existsSync(settingsPathFor(baseDir)), false);
    }),
  );

  it.effect("publishes a theme despite a rollback file left by an earlier process", () =>
    Effect.gen(function* () {
      const baseDir = makeBaseDir();
      const themeFile = NodePath.join(baseDir, "nightfall.json");
      NodeFS.writeFileSync(themeFile, NIGHTFALL_THEME_JSON);
      const themesDir = NodePath.join(baseDir, "userdata", "themes");
      const destination = NodePath.join(themesDir, "nightfall.json");
      const staleBackup = `${destination}.rollback-${process.pid}`;
      NodeFS.mkdirSync(themesDir, { recursive: true });
      NodeFS.writeFileSync(staleBackup, "previous theme");

      yield* runCli(["theme", "set", themeFile, "--base-dir", baseDir]);

      assert.equal(readSettings(baseDir).defaultTheme, "nightfall");
      assert.equal(NodeFS.readFileSync(destination, "utf8"), NIGHTFALL_THEME_JSON);
      assert.equal(NodeFS.readFileSync(staleBackup, "utf8"), "previous theme");
      assert.deepEqual(NodeFS.readdirSync(themesDir).sort(), [
        "nightfall.json",
        NodePath.basename(staleBackup),
      ]);
    }),
  );

  it.effect("names the clear command for the same home when no theme is given", () =>
    Effect.gen(function* () {
      const baseDir = makeBaseDir();

      const failure = yield* runCli(["theme", "set", "  ", "--base-dir", baseDir]).pipe(
        Effect.flip,
      );

      const { command } = yield* resolveHostCliCommand("theme clear", ["--base-dir", baseDir]);
      assert.include(String(failure), `run \`${command}\` to remove the theme`);
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("rejects a file that is not a theme and sets nothing", () =>
    Effect.gen(function* () {
      const baseDir = makeBaseDir();
      const themeFile = NodePath.join(baseDir, "junk.json");
      NodeFS.writeFileSync(themeFile, JUNK_THEME_JSON);

      const failure = yield* runCli(["theme", "set", themeFile, "--base-dir", baseDir]).pipe(
        Effect.flip,
      );

      assert.include(String(failure), "not a valid theme file");
      assert.equal(NodeFS.existsSync(NodePath.join(baseDir, "userdata", "themes")), false);
      assert.equal(NodeFS.existsSync(settingsPathFor(baseDir)), false);
    }),
  );

  it.effect("rejects a theme whose CSS loads remote files and sets nothing", () =>
    Effect.gen(function* () {
      const baseDir = makeBaseDir();
      const themeFile = NodePath.join(baseDir, "remote-css.json");
      NodeFS.writeFileSync(
        themeFile,
        `${JSON.stringify({
          name: "Remote CSS",
          appearance: "dark",
          canvas: "#1a1b26",
          accent: "#7aa2f7",
          css: '@import url("https://example.com/theme.css");',
        })}\n`,
      );

      const failure = yield* runCli(["theme", "set", themeFile, "--base-dir", baseDir]).pipe(
        Effect.flip,
      );

      assert.include(
        String(failure),
        'Theme "remote-css" has CSS that loads files. Remove @import, image-set(), and url() that is not data: or #id.',
      );
      assert.equal(NodeFS.existsSync(NodePath.join(baseDir, "userdata", "themes")), false);
      assert.equal(NodeFS.existsSync(settingsPathFor(baseDir)), false);
    }),
  );

  it.effect.skipIf(windowsHost)("restores the previous theme when a re-publish fails to set", () =>
    Effect.gen(function* () {
      const baseDir = makeBaseDir();
      writeSettings(baseDir, {});
      const userdataDir = NodePath.dirname(settingsPathFor(baseDir));
      const themesDir = NodePath.join(userdataDir, "themes");
      NodeFS.mkdirSync(themesDir, { recursive: true });
      const publishedPath = NodePath.join(themesDir, "nightfall.json");
      const previous =
        '{ "name": "Old Nightfall", "appearance": "dark", "canvas": "#000000", "accent": "#ffffff" }\n';
      NodeFS.writeFileSync(publishedPath, previous);
      const themeFile = NodePath.join(baseDir, "nightfall.json");
      NodeFS.writeFileSync(themeFile, NIGHTFALL_THEME_JSON);

      NodeFS.chmodSync(userdataDir, 0o555);
      try {
        yield* runCli(["theme", "set", themeFile, "--base-dir", baseDir]).pipe(Effect.flip);
        assert.equal(NodeFS.readFileSync(publishedPath, "utf8"), previous);
      } finally {
        NodeFS.chmodSync(userdataDir, 0o755);
      }
    }),
  );

  it.effect.skipIf(!chmodDeniesAccess)(
    "refuses to write when the settings file cannot be read",
    () =>
      Effect.gen(function* () {
        const baseDir = makeBaseDir();
        writeSettings(baseDir, { enableProviderUpdateChecks: false });
        NodeFS.chmodSync(settingsPathFor(baseDir), 0o000);

        const failure = yield* runCli(["theme", "set", "ocean", "--base-dir", baseDir]).pipe(
          Effect.flip,
        );

        NodeFS.chmodSync(settingsPathFor(baseDir), 0o644);
        assert.include(String(failure), "Could not read");
        assert.equal(readSettings(baseDir).enableProviderUpdateChecks, false);
        assert.equal(Object.hasOwn(readSettings(baseDir), "defaultTheme"), false);
      }),
  );
});
