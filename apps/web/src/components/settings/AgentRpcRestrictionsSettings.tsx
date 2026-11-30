import {
  AuthSettingsWriteScope,
  type AgentRpcRestriction,
  type EnvironmentId,
} from "@t3tools/contracts";
import { T, useGT } from "gt-react";

import { useUpdateEnvironmentSettings } from "~/hooks/useSettings";
import { useEnvironmentScope } from "~/state/session";
import { Switch } from "../ui/switch";
import { SettingsRow, SettingsSection } from "./settingsLayout";
import { useSearchableSetting } from "./settingsSearch";

/** What agents may do through `t3 rpc` and the `t3_rpc` tool. Agents can only turn these off. */
export function AgentRpcRestrictionsSettings({
  environmentId,
  restrictions,
}: {
  readonly environmentId: EnvironmentId;
  readonly restrictions: ReadonlyArray<AgentRpcRestriction>;
}) {
  const gt = useGT();
  const searchableSetting = useSearchableSetting();
  const canWrite = useEnvironmentScope(environmentId, AuthSettingsWriteScope);
  const updateSettings = useUpdateEnvironmentSettings(environmentId);
  const rows: ReadonlyArray<readonly [AgentRpcRestriction, string, string]> = [
    [
      "access",
      gt("Sharing and access"),
      gt("Pairing links, sessions, guest links and sharing, linked environments, and T3 Connect."),
    ],
    ["settings", gt("Settings"), gt("Change this environment's settings and keyboard shortcuts.")],
    [
      "credentials",
      gt("Provider accounts and secrets"),
      gt("Sign providers in and out, manage API keys, and answer secret requests."),
    ],
    ["shell", gt("Terminals"), gt("Open terminals and type into them, which can run any command.")],
    [
      "approvals",
      gt("Approval requests"),
      gt(
        "Approve or deny commands, file changes and other permission requests, and answer questions from agents.",
      ),
    ],
    ["files", gt("Save files"), gt("Write files through the app's file editor.")],
    [
      "maintenance",
      gt("Updates and restarts"),
      gt("Update or restart the server and stop its processes."),
    ],
    ["delete", gt("Delete projects and threads"), gt("Remove projects and delete threads.")],
  ];

  return (
    <SettingsSection {...searchableSetting("agent-rpc-access")}>
      <p className="px-3 pt-2 text-xs text-muted-foreground sm:px-4">
        <T>
          Agents can do what this app does through <code>t3 rpc</code> and the <code>t3_rpc</code>{" "}
          tool. Turn off what they may not do. Agents can turn these off too, but only you can turn
          them back on here.
        </T>
      </p>
      {rows.map(([restriction, title, description]) => (
        <SettingsRow
          key={restriction}
          title={title}
          description={description}
          control={
            <Switch
              checked={!restrictions.includes(restriction)}
              disabled={!canWrite}
              aria-label={gt("Let agents: {action}", { action: title })}
              onCheckedChange={(allowed) =>
                updateSettings({
                  agentRpcRestrictions: allowed
                    ? restrictions.filter((entry) => entry !== restriction)
                    : [...restrictions, restriction],
                })
              }
            />
          }
        />
      ))}
    </SettingsSection>
  );
}
