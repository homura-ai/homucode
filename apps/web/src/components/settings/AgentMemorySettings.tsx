import { useGT, T } from "gt-react";
import { AgentMemorySettings as MemorySchema } from "@t3tools/contracts/settings";
import * as Schema from "effect/Schema";

import { DraftInput } from "../ui/draft-input";
import { Switch } from "../ui/switch";
import { SettingsRow, SettingsSection } from "./settingsLayout";
import { useSearchableSetting } from "./settingsSearch";
import { useSettingsScope } from "./SettingsScopeContext";
import { useScopedSettings, useUpdateScopedSettings } from "./useScopedSettings";

const LIMITS = [
  ["perAgentHighBytes", "Per-agent throttle (bytes)"],
  ["perAgentMaxBytes", "Per-agent cap (bytes)"],
  ["groupHighBytes", "Group throttle (bytes)"],
  ["groupMaxBytes", "Group cap (bytes)"],
  ["minimumReservationBytes", "Minimum reservation (bytes)"],
  ["headroomPercent", "Reservation headroom (%)"],
  ["pollIntervalMs", "Poll interval (ms)"],
] as const;

export function AgentMemorySettings() {
  const searchableSetting = useSearchableSetting();
  const gt = useGT();
  const { scope, connectedEnvironments, targets } = useSettingsScope();
  const updateSettings = useUpdateScopedSettings();
  const linux = connectedEnvironments.some(
    (environment) => environment.serverConfig?.environment.platform.os === "linux",
  );
  const memory = useScopedSettings((settings) => settings.agentMemory);
  const mixed = (key: keyof typeof memory) =>
    targets.some((target) => target.settings.agentMemory[key] !== memory[key]);

  return (
    <SettingsSection id={searchableSetting("agent-memory").id} title={gt("Agent memory controls")}>
      {(scope.kind === "all" || scope.kind === "environment") && linux ? (
        <>
          <SettingsRow
            title={gt("Enable memory controls")}
            description={gt(
              "Limit memory for new agents on Linux with systemd and cgroups v2. New agents wait when the group memory budget is full.",
            )}
            serverScoped
            managedPaths={["agentMemory.enabled"]}
            mixed={mixed("enabled")}
            control={
              <Switch
                mixed={mixed("enabled")}
                checked={!mixed("enabled") && memory.enabled}
                aria-label={gt("Enable memory controls")}
                onCheckedChange={(enabled) => updateSettings({ agentMemory: { enabled } })}
              />
            }
          />
          {LIMITS.map(([key, label]) => {
            const isValid = Schema.is(MemorySchema.fields[key]);
            return (
              <SettingsRow
                key={key}
                title={label}
                serverScoped
                managedPaths={[`agentMemory.${key}`]}
                mixed={mixed(key)}
                control={
                  <DraftInput
                    key={scope.kind === "environment" ? scope.environmentId : scope.kind}
                    aria-label={label}
                    value={mixed(key) ? "" : (memory[key]?.toString() ?? "")}
                    placeholder={
                      mixed(key) ? gt("Mixed") : isValid(null) ? gt("Automatic") : undefined
                    }
                    inputMode="numeric"
                    onCommit={(draft) => {
                      const value = draft.trim() === "" ? null : Number(draft);
                      if (isValid(value) && (mixed(key) || value !== memory[key])) {
                        updateSettings({ agentMemory: { [key]: value } });
                      }
                    }}
                  />
                }
              />
            );
          })}
        </>
      ) : (
        <p className="text-sm text-muted-foreground">
          <T>Choose a Linux environment to configure memory controls.</T>
        </p>
      )}
    </SettingsSection>
  );
}
