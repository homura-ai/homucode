import {
  STATUS_LINE_COLOR_EXAMPLE,
  parseStatusLineColorFunction,
} from "@t3tools/client-runtime/status-line";
import { useGT, useMessages } from "gt-react-native";
import { useAtomSet, useAtomValue } from "@effect/atom-react";
import { AuthSettingsWriteScope, type ServerSettingsPatch } from "@t3tools/contracts";
import { supportsSharedSettingsSync } from "@t3tools/client-runtime/state/shared-settings";
import { useRef, useState, type ReactNode } from "react";
import { TextInput, View } from "react-native";
import { AsyncResult } from "effect/reactivity";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { ListToggleRow } from "../../components/ui/ListToggleRow";
import { AppText as Text } from "../../components/ui/AppText";
import { ScreenScrollView } from "../../components/ui/ScreenScrollView";
import {
  mobilePreferencesAtom,
  mobileSettingsSyncEnabledAtom,
  updateMobilePreferencesAtom,
} from "../../state/preferences";
import { readEnvironmentScope, useEnvironmentsWithScope } from "../../state/session";
import { MobileAgentMemorySettings } from "./MobileAgentMemorySettings";
import { MobileExtraSettings, MobileThisDeviceName } from "./SetupBehaviorSettings";
import { useSettingsEnvironmentMenu } from "./components/SettingsEnvironmentFilterHeader";
import { SettingsScreen } from "./components/SettingsScreen";
import { SettingsSection } from "./components/SettingsSection";
import { StatusLineBurnTauControl } from "./components/StatusLineBurnTauControl";
import {
  StatusLineCustomBarsSettings,
  StatusLineTargetRateControl,
} from "./components/StatusLineCustomBarsSettings";
import {
  STATUS_LINE_INPUT_CLASS,
  StatusLineRateEstimatorControl,
  statusLineEstimatorKey,
} from "./components/StatusLineRateEstimatorControl";
import { SettingsSwitchRow } from "./components/SettingsSwitchRow";
import { useSettingsEnvironmentFilter } from "./settings-environment-filter";
import {
  managedSettingReason,
  planMobileScopedSettingsPatch,
  resolveMobileSettingsTargets,
  uniformMobileSetting,
} from "./settings-scoped-server";
import { useSettingsWriter } from "./useSettingsWriter";

function SettingsPage(props: { readonly title: string; readonly children: ReactNode }) {
  const menu = useSettingsEnvironmentMenu();
  const insets = useSafeAreaInsets();
  return (
    <SettingsScreen title={props.title} menus={[menu]}>
      <ScreenScrollView
        contentInsetAdjustmentBehavior="automatic"
        keyboardShouldPersistTaps="handled"
        showsVerticalScrollIndicator={false}
        contentContainerClassName="gap-5 px-5 pt-4"
        contentContainerStyle={{ paddingBottom: Math.max(insets.bottom, 18) + 18 }}
      >
        {props.children}
      </ScreenScrollView>
    </SettingsScreen>
  );
}

/** HomuCode's Interface page: settings that belong to this phone. */
export function SettingsHomuCodeRouteScreen() {
  const gt = useGT();
  const preferencesResult = useAtomValue(mobilePreferencesAtom);
  const savePreferences = useAtomSet(updateMobilePreferencesAtom);
  const settingsSyncEnabled = useAtomValue(mobileSettingsSyncEnabledAtom);
  const preferencesReady = AsyncResult.isSuccess(preferencesResult) && !preferencesResult.waiting;

  return (
    <SettingsPage title={gt`Interface`}>
      <SettingsSection title={gt`This phone`}>
        <MobileThisDeviceName />
        <ListToggleRow
          label={gt`Faster phone launch`}
          description={gt`Connect using the last signed-in account before sign-in loads. Applies next launch.`}
          value={
            AsyncResult.isSuccess(preferencesResult) &&
            preferencesResult.value.fasterPhoneLaunch === true
          }
          disabled={!preferencesReady}
          onValueChange={(fasterPhoneLaunch) => savePreferences({ fasterPhoneLaunch })}
        />
      </SettingsSection>
      <SettingsSection title={gt`Settings sync`}>
        <ListToggleRow
          label={gt`Sync settings`}
          description={gt`Keep theme, chat and other settings the same as your other devices, through connected servers.`}
          value={settingsSyncEnabled}
          disabled={!preferencesReady}
          onValueChange={(settingsSyncEnabled) => savePreferences({ settingsSyncEnabled })}
        />
      </SettingsSection>
      <SettingsSection title={gt`Sent messages`}>
        <ListToggleRow
          label={gt`Show message sender labels`}
          description={gt`Show who sent each message above its bubble in chat.`}
          value={
            AsyncResult.isSuccess(preferencesResult) &&
            preferencesResult.value.showMessageSenderLabels === true
          }
          disabled={!preferencesReady}
          onValueChange={(showMessageSenderLabels) => savePreferences({ showMessageSenderLabels })}
        />
      </SettingsSection>
    </SettingsPage>
  );
}

export function SettingsMiscellaneousRouteScreen() {
  const gt = useGT();
  return <EnvironmentPage title={gt`Miscellaneous`} page="miscellaneous" />;
}

export function SettingsHomuCodeAppearanceRouteScreen() {
  const gt = useGT();
  return (
    <SettingsPage title={gt`Appearance`}>
      <HomuCodeServerSettings page="appearance" />
    </SettingsPage>
  );
}

export function SettingsAgentBehaviorRouteScreen() {
  const gt = useGT();
  return <EnvironmentPage title={gt`Agent behavior`} page="behavior" />;
}

function EnvironmentPage({
  title,
  page,
}: {
  readonly title: string;
  readonly page: "behavior" | "miscellaneous";
}) {
  const gt = useGT();
  const { selectedTargets, selectedProjectKey } = useSettingsEnvironmentFilter();
  const notice =
    selectedTargets.length === 0
      ? gt`Select a connected environment.`
      : selectedProjectKey !== null
        ? gt`Environment-wide setting. Select All projects to change it.`
        : null;
  if (notice) {
    return (
      <SettingsPage title={title}>
        <Text className="text-foreground-muted">{notice}</Text>
      </SettingsPage>
    );
  }
  return (
    <SettingsPage title={title}>
      {selectedTargets.map((target) => (
        <MobileExtraSettings
          page={page}
          key={target.environmentId}
          environmentId={target.environmentId}
          label={target.label}
        />
      ))}
      {page === "behavior" ? (
        <>
          <HomuCodeServerSettings page="behavior" />
          {selectedTargets
            .filter((target) => target.serverConfig.environment.platform.os === "linux")
            .map((target) => (
              <MobileAgentMemorySettings
                key={target.environmentId}
                environmentId={target.environmentId}
                label={target.label}
              />
            ))}
        </>
      ) : null}
    </SettingsPage>
  );
}

function HomuCodeServerSettings({ page }: { readonly page: "behavior" | "appearance" }) {
  const gt = useGT();
  const resolve = useMessages();
  const { selectedTargets, projectGroups, selectedProjectKey } = useSettingsEnvironmentFilter();
  const selectedProject = projectGroups.find((group) => group.key === selectedProjectKey);
  const projectSelected = selectedProjectKey !== null;
  const targets = resolveMobileSettingsTargets(
    selectedTargets,
    projectSelected ? (selectedProject?.members.map((member) => member.project) ?? []) : null,
  );
  const autoreviewTargets = targets.filter((target) =>
    supportsSharedSettingsSync(target.environment),
  );
  const statusLineTargets = targets.filter(
    (target) =>
      target.environment.serverConfig.environment.capabilities.statusLineCustomBars === true,
  );
  const writable = useEnvironmentsWithScope(selectedTargets, AuthSettingsWriteScope);
  const writeSettings = useSettingsWriter();
  const writing = useRef(false);
  const [pending, setPending] = useState(false);
  const canWrite =
    !projectSelected && targets.every((target) => writable.has(target.environment.environmentId));

  const write = async (patch: ServerSettingsPatch, destinations = targets) => {
    if (
      writing.current ||
      projectSelected ||
      destinations.some(
        (target) => !readEnvironmentScope(target.environment.environmentId, AuthSettingsWriteScope),
      )
    )
      return false;
    writing.current = true;
    setPending(true);
    return writeSettings(
      destinations,
      planMobileScopedSettingsPatch(destinations, false, patch),
    ).finally(() => {
      writing.current = false;
      setPending(false);
    });
  };

  if (targets.length === 0)
    return <Text className="text-foreground-muted">{gt`Select a connected environment.`}</Text>;
  if (page === "behavior")
    return (
      <>
        <SettingsSection title={gt`Subagents`}>
          <SettingsSwitchRow
            icon="pin"
            label={gt`Subagents inherit parent pin`}
            subtitle={gt`Pin new subagents on the devices where their parent is pinned. Applies to subagents on the same server.`}
            value={uniformMobileSetting(targets, "subagentsInheritParentPin")}
            disabled={
              !canWrite ||
              pending ||
              managedSettingReason(targets, ["subagentsInheritParentPin"], resolve) !== undefined
            }
            onValueChange={(enabled) => void write({ subagentsInheritParentPin: enabled })}
          />
        </SettingsSection>
        {autoreviewTargets.length > 0 ? (
          <SettingsSection title={gt`Autoreviewers`}>
            <SettingsSwitchRow
              icon="checkmark.circle"
              label={gt`Autoreviewers (not recommended)`}
              subtitle={gt`Lets agents attach reviewer subagents. Findings can lag behind the thread. Turning this off pauses attached reviewers.`}
              value={uniformMobileSetting(autoreviewTargets, "autoreviewEnabled")}
              disabled={
                !canWrite ||
                pending ||
                managedSettingReason(targets, ["autoreviewEnabled"], resolve) !== undefined
              }
              onValueChange={(enabled) => void write({ autoreviewEnabled: enabled })}
            />
          </SettingsSection>
        ) : null}
        <SettingsSection title={gt`New threads`}>
          <SettingsSwitchRow
            icon="arrow.triangle.branch"
            label={gt`Start new local threads on the default branch`}
            subtitle={gt`New threads in the project folder switch it to the default branch first. Skipped when it has uncommitted changes or another thread there is working.`}
            value={uniformMobileSetting(targets, "newLocalThreadsUseDefaultBranch")}
            disabled={
              !canWrite ||
              pending ||
              managedSettingReason(targets, ["newLocalThreadsUseDefaultBranch"], resolve) !==
                undefined
            }
            onValueChange={(enabled) => void write({ newLocalThreadsUseDefaultBranch: enabled })}
          />
        </SettingsSection>
      </>
    );
  const quotaPaceDescription = gt`100% means the quota is projected to run out just at reset.`;
  return (
    <>
      <SettingsSection title={gt`Status line`}>
        <SettingsSwitchRow
          icon="terminal"
          label={gt`Status line`}
          subtitle={gt`Show the model, context, usage limits, and estimated weekly usage per thread in the top bar.`}
          value={uniformMobileSetting(targets, "statusLineEnabled")}
          disabled={
            !canWrite ||
            pending ||
            managedSettingReason(targets, ["statusLineEnabled"], resolve) !== undefined
          }
          onValueChange={(enabled) => void write({ statusLineEnabled: enabled })}
        />
        {(
          [
            [
              "statusLineHideSessionLimit",
              gt`Hide 5-hour limit`,
              gt`When off, show the 5-hour limit when it is available.`,
            ],
            [
              "statusLineHideWeeklyLimit",
              gt`Hide weekly limit`,
              gt`When off, show the weekly limit when it is available.`,
            ],
            ["statusLineShowSessionDepletionRatio", gt`5-hour quota pace`, quotaPaceDescription],
            ["statusLineShowWeeklyDepletionRatio", gt`Weekly quota pace`, quotaPaceDescription],
          ] as const
        ).map(([setting, label, description]) => (
          <SettingsSwitchRow
            key={setting}
            icon="timer"
            label={label}
            subtitle={description}
            value={uniformMobileSetting(targets, setting)}
            disabled={
              !canWrite ||
              pending ||
              managedSettingReason(targets, [setting], resolve) !== undefined
            }
            onValueChange={(enabled) => void write({ [setting]: enabled })}
          />
        ))}
        {(["statusLineSessionBurnTauMinutes", "statusLineWeeklyBurnTauMinutes"] as const).map(
          (setting) => (
            <StatusLineBurnTauControl
              key={setting}
              setting={setting}
              value={uniformMobileSetting(targets, setting)}
              disabled={
                !canWrite ||
                pending ||
                managedSettingReason(targets, [setting], resolve) !== undefined
              }
              onChange={(minutes) => void write({ [setting]: minutes })}
            />
          ),
        )}
        {statusLineTargets.length > 0 && !projectSelected ? (
          <View className="gap-3 px-4 py-3">
            {(
              [
                ["statusLineSessionRateEstimator", gt`5-hour rate estimator`, 30],
                ["statusLineWeeklyRateEstimator", gt`Weekly rate estimator`, 1440],
              ] as const
            ).map(([setting, label, defaultMinutes]) => {
              const first = statusLineTargets[0]?.settings[setting];
              const value =
                first !== undefined &&
                statusLineTargets.every((target) => {
                  const estimator = target.settings[setting];
                  return (
                    estimator && statusLineEstimatorKey(estimator) === statusLineEstimatorKey(first)
                  );
                })
                  ? first
                  : null;
              return (
                <StatusLineRateEstimatorControl
                  key={setting}
                  label={label}
                  value={value}
                  defaultMinutes={defaultMinutes}
                  disabled={
                    pending ||
                    statusLineTargets.some(
                      (target) => !writable.has(target.environment.environmentId),
                    ) ||
                    managedSettingReason(statusLineTargets, [setting], resolve) !== undefined
                  }
                  onChange={(estimator) => write({ [setting]: estimator }, statusLineTargets)}
                />
              );
            })}
            {(
              [
                ["statusLineSessionTargetPercentPerHour", gt`5-hour target rate (pp/hour)`],
                ["statusLineWeeklyTargetPercentPerHour", gt`Weekly target rate (pp/hour)`],
              ] as const
            ).map(([setting, label]) => {
              const value = uniformMobileSetting(statusLineTargets, setting);
              return (
                <StatusLineTargetRateControl
                  key={`${setting}:${JSON.stringify(statusLineTargets.map((target) => target.environment.environmentId))}`}
                  label={label}
                  value={value}
                  mixed={
                    value === null &&
                    statusLineTargets.some((target) => target.settings[setting] !== null)
                  }
                  disabled={
                    pending ||
                    statusLineTargets.some(
                      (target) => !writable.has(target.environment.environmentId),
                    ) ||
                    managedSettingReason(statusLineTargets, [setting], resolve) !== undefined
                  }
                  onChange={(rate) => write({ [setting]: rate }, statusLineTargets)}
                />
              );
            })}
            <Text className="text-xs text-foreground-muted">
              {gt`Leave blank to use the default target rate.`}
            </Text>
          </View>
        ) : null}
        {!projectSelected
          ? (["statusLineColorFunction", "statusLineCommand"] as const).map((setting) => (
              <StatusLineTextControl
                colors={setting === "statusLineColorFunction"}
                key={`${setting}:${JSON.stringify(targets.map((target) => target.environment.environmentId))}`}
                value={uniformMobileSetting(targets, setting)}
                disabled={
                  !canWrite ||
                  pending ||
                  managedSettingReason(targets, [setting], resolve) !== undefined
                }
                onChange={(value) => write({ [setting]: value })}
              />
            ))
          : null}
      </SettingsSection>
      {!projectSelected
        ? statusLineTargets.map((target) => (
            <StatusLineCustomBarsSettings
              key={target.environment.environmentId}
              target={target}
              canWrite={writable.has(target.environment.environmentId)}
            />
          ))
        : null}
    </>
  );
}

function StatusLineTextControl(props: {
  readonly colors?: boolean;
  readonly value: string | null;
  readonly disabled: boolean;
  readonly onChange: (command: string) => Promise<boolean>;
}) {
  const gt = useGT();
  const label = props.colors ? gt`Bar color function` : gt`Status line command`;
  const changed = useRef(false);
  const [revision, setRevision] = useState(0);
  return (
    <View className="gap-2 px-4 py-3">
      <Text className="text-sm">{label}</Text>
      <TextInput
        key={`${props.value}:${revision}`}
        accessibilityLabel={label}
        placeholder={props.value === null ? gt`Mixed` : props.colors ? gt`Automatic` : gt`Built-in`}
        defaultValue={props.value ?? ""}
        className={STATUS_LINE_INPUT_CLASS}
        style={props.colors ? { minHeight: 48 } : undefined}
        autoCapitalize="none"
        autoCorrect={false}
        spellCheck={false}
        editable={!props.disabled}
        onChangeText={() => {
          changed.current = true;
        }}
        onEndEditing={({ nativeEvent }) => {
          if (!changed.current) return;
          changed.current = false;
          const command = nativeEvent.text.trim();
          if (props.disabled || command === props.value) return;
          void props.onChange(command).then((saved) => {
            if (!saved) setRevision((value) => value + 1);
          });
        }}
      />
      <Text className="text-xs text-foreground-muted">
        {props.colors
          ? gt`Map percent used (0–100) to hex colors. Chain comparisons or leave blank for automatic colors. Example: ${{ example: STATUS_LINE_COLOR_EXAMPLE }}`
          : gt`A command that reads Claude Code's status line JSON on stdin and prints a line of text, shown in place of the dials. Leave empty for the built-in status line.`}
      </Text>
      {props.colors && props.value && !parseStatusLineColorFunction(props.value) ? (
        <Text className="text-xs text-destructive">{gt`Invalid function. Automatic colors are active.`}</Text>
      ) : null}
    </View>
  );
}
