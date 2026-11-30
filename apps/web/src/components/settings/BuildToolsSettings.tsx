import { T, useGT } from "gt-react";
import { useSearchableSetting } from "./settingsSearch";
import { useAtomValue } from "@effect/atom-react";
import { useState } from "react";
import type { BuildToolsRequest, EnvironmentId } from "@t3tools/contracts";
import { getBuildToolsUnavailableReason } from "@t3tools/client-runtime/feature-offers";
import { useEnvironment } from "../../state/environments";
import { useEnvironmentSettings } from "../../hooks/useSettings";
import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { Button } from "../ui/button";
import { Checkbox } from "../ui/checkbox";
import { Input } from "../ui/input";
import { SettingsRow, SettingsSection } from "./settingsLayout";
import { StagedBuildSettingsRow } from "./StagedBuildSettingsRow";

export function BuildToolsSetup({
  environmentId,
  environmentLabel,
  searchTargets = true,
  showStagedBuild = true,
}: {
  readonly environmentId: EnvironmentId;
  /** Names the environment in each section title when several are shown together. */
  readonly environmentLabel?: string;
  /** Only one copy on a page may carry the search anchors. */
  readonly searchTargets?: boolean;
  /** The staged build belongs to this desktop app, so a list of environments shows it once. */
  readonly showStagedBuild?: boolean;
}) {
  const searchable = useSearchableSetting();
  const searchableSetting = (id: Parameters<typeof searchable>[0]) =>
    searchTargets ? searchable(id) : { title: searchable(id).title };
  const gt = useGT();
  const sectionTitle = (title: string) =>
    environmentLabel === undefined
      ? title
      : gt("{title} · {environment}", { title, environment: environmentLabel });
  const settings = useEnvironmentSettings(environmentId);
  const update = useAtomCommand(serverEnvironment.updateSettings);
  const run = useAtomCommand(serverEnvironment.buildToolsRun);
  const canWrite = useAtomValue(serverEnvironment.updateSettings.permissionAtom(environmentId));
  const canRun = useAtomValue(serverEnvironment.buildToolsRun.permissionAtom(environmentId));
  const environment = useEnvironment(environmentId);
  const reason = getBuildToolsUnavailableReason(environment?.serverConfig?.environment, canWrite);
  const query = useEnvironmentQuery(
    reason ? null : serverEnvironment.buildToolsState({ environmentId, input: {} }),
  );
  const state = query.data;
  const [ref, setRef] = useState("origin/main");
  const [testFile, setTestFile] = useState("");
  const [stagedFile, setStagedFile] = useState("");
  const [sha256, setSha256] = useState("");
  const [confirmation, setConfirmation] = useState<BuildToolsRequest["action"] | null>(null);
  const action = (action: BuildToolsRequest["action"]) => {
    if (reason || !canRun || query.error) return;
    void run({
      environmentId,
      input: {
        action,
        ref,
        testFiles: testFile
          .split("\n")
          .map((file) => file.trim())
          .filter(Boolean),
        stagedFile,
        sha256,
        undoneAs: "",
      },
    });
  };
  const patch = (patch: Parameters<typeof update>[0]["input"]["patch"]) =>
    void update({ environmentId, input: { patch } });
  const actionsDisabled = !canRun || Boolean(query.error);
  const busy = state?.phase === "running";
  if (reason) return <p role="status">{reason}</p>;
  return (
    <div className="grid gap-6">
      {!canRun ? (
        <p>
          <T>This connection cannot run build tools.</T>
        </p>
      ) : null}
      <SettingsSection title={sectionTitle(gt("Build folder and launcher"))}>
        {(
          [
            ["buildRepoPath", "build-repo-path", "Path to this machine's HomuCode checkout"],
            ["buildBoatCliPath", "build-boat-cli", "boat"],
            ["buildMachineType", "build-machine-type", "large"],
            ["buildOutputFolder", "build-output-folder", "~/hold/t3-builds"],
            [
              "buildAppImageFolder",
              "build-appimage-folder",
              state?.buildFolder ?? "Folder containing the running AppImage",
            ],
          ] as const
        ).map(([key, id, placeholder]) => (
          <SettingsRow
            key={key}
            {...searchableSetting(id)}
            control={
              <Input
                key={`${key}:${settings[key]}`}
                defaultValue={settings[key]}
                placeholder={placeholder}
                disabled={!canWrite || busy}
                onBlur={(event) => {
                  if (event.target.value !== settings[key]) patch({ [key]: event.target.value });
                }}
              />
            }
          />
        ))}
        <p className="text-sm text-muted-foreground">
          <T>
            The build loader launches the newest AppImage in this folder. The default is the running
            AppImage's folder.
          </T>
        </p>
        {showStagedBuild ? <StagedBuildSettingsRow environmentId={environmentId} /> : null}
      </SettingsSection>
      <SettingsSection title={sectionTitle(gt("Cloud build"))}>
        <SettingsRow
          {...searchableSetting("enable-cloud-builds")}
          description={gt(
            "Build or test a committed revision on a disposable boat.dev machine. Install the boat CLI and run boat login on this machine first.",
          )}
          control={
            <Checkbox
              checked={settings.cloudBuildEnabled}
              disabled={!canWrite || busy}
              onCheckedChange={(value) => patch({ cloudBuildEnabled: Boolean(value) })}
            />
          }
        />
        <SettingsRow
          title={gt("Revision")}
          control={
            <Input
              value={ref}
              onChange={(event) => setRef(event.target.value)}
              aria-label={gt("Build revision")}
            />
          }
        />
        <SettingsRow
          title={gt("Focused test files")}
          description={gt("One path per line.")}
          control={
            <Input
              value={testFile}
              onChange={(event) => setTestFile(event.target.value)}
              aria-label={gt("Focused test files")}
            />
          }
        />
        <div className="flex gap-2">
          <Button
            disabled={!settings.cloudBuildEnabled || actionsDisabled || busy}
            onClick={() => setConfirmation("cloud-build")}
          >
            <T>Build AppImage</T>
          </Button>
          <Button
            variant="outline"
            disabled={!settings.cloudBuildEnabled || actionsDisabled || busy || !testFile.trim()}
            onClick={() => setConfirmation("cloud-test")}
          >
            <T>Run focused tests</T>
          </Button>
        </div>
      </SettingsSection>
      <SettingsSection title={sectionTitle(gt("Android APK"))}>
        <SettingsRow
          {...searchableSetting("enable-android-builds")}
          description={gt(
            "Build a signed development APK on boat.dev. Uses this machine's existing Android signing key.",
          )}
          control={
            <Checkbox
              checked={settings.androidBuildEnabled}
              disabled={!canWrite || busy}
              onCheckedChange={(value) => patch({ androidBuildEnabled: Boolean(value) })}
            />
          }
        />
        <Button
          disabled={!settings.androidBuildEnabled || actionsDisabled || busy}
          onClick={() => setConfirmation("android")}
        >
          <T>Build Android APK</T>
        </Button>
        <SettingsRow
          {...searchableSetting("serve-apks-on-lan")}
          description={gt(
            "Serve ~/app/mobile on port 8767 until switched off or this server stops.",
          )}
          control={
            <Checkbox
              checked={Boolean(state?.lanUrl)}
              disabled={actionsDisabled || (!settings.androidBuildEnabled && !state?.lanUrl)}
              onCheckedChange={(value) => action(value ? "serve" : "stop-serving")}
            />
          }
        />
        {state?.lanUrl ? (
          <p className="break-all text-sm">
            {state.lanUrl}
            {state.artifactPath?.split("/").at(-1) ?? <T>&lt;APK filename&gt;</T>}
          </p>
        ) : null}
      </SettingsSection>
      <SettingsSection title={sectionTitle(gt("Load build"))}>
        <SettingsRow
          {...searchableSetting("enable-loading-builds")}
          description={
            state?.appImageAvailable
              ? gt(
                  "Verify a staged AppImage and restart Homu on it, with automatic rollback if it fails to return.",
                )
              : gt("Not available: this server is not running inside an AppImage install.")
          }
          control={
            <Checkbox
              checked={settings.loadBuildEnabled}
              disabled={!canWrite || !state?.appImageAvailable || busy}
              onCheckedChange={(value) => patch({ loadBuildEnabled: Boolean(value) })}
            />
          }
        />
        <SettingsRow
          title={gt("Staged AppImage")}
          control={
            <Input
              value={stagedFile}
              onChange={(event) => setStagedFile(event.target.value)}
              placeholder="/path/to/build.AppImage.staged"
            />
          }
        />
        <SettingsRow
          title={gt("SHA-256")}
          control={<Input value={sha256} onChange={(event) => setSha256(event.target.value)} />}
        />
        <Button
          disabled={
            actionsDisabled ||
            !settings.loadBuildEnabled ||
            !state?.appImageAvailable ||
            busy ||
            !stagedFile ||
            !/^[a-f\d]{64}$/i.test(sha256)
          }
          onClick={() => setConfirmation("load")}
        >
          <T>Load staged build</T>
        </Button>
      </SettingsSection>
      {confirmation ? (
        <div className="grid gap-2">
          <p className="text-sm">
            {confirmation === "load"
              ? gt(
                  "This restarts HomuCode. The loader restores the previous build if the new one fails.",
                )
              : gt("This starts a disposable cloud machine using your boat.dev account.")}
          </p>
          <div className="flex gap-2">
            <Button
              disabled={actionsDisabled}
              onClick={() => {
                action(confirmation);
                setConfirmation(null);
              }}
            >
              <T>Confirm</T>
            </Button>
            <Button variant="ghost" onClick={() => setConfirmation(null)}>
              <T>Cancel</T>
            </Button>
          </div>
        </div>
      ) : null}
      <div role="status" className="grid gap-2 text-sm">
        <p>{query.error ?? state?.message ?? gt("Loading build tool status…")}</p>
        {state?.artifactPath ? <p className="break-all">{state.artifactPath}</p> : null}
        {state?.output ? (
          <pre className="max-h-64 overflow-auto whitespace-pre-wrap text-xs">{state.output}</pre>
        ) : null}
      </div>
    </div>
  );
}
