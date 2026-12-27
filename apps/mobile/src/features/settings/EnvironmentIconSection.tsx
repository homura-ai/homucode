import { AppText } from "../../components/ui/AppText";
import { useAtomValue } from "@effect/atom-react";
import { editedIcon, iconDraft, type IconDraft } from "@t3tools/client-runtime/thread-group-editor";
import {
  AuthSettingsWriteScope,
  type EnvironmentId,
  type ServerConfig,
  type ProjectIconOverride,
  resolveEnvironmentIcon,
} from "@t3tools/contracts";
import { useState } from "react";
import { useGT } from "gt-react-native";
import { View } from "react-native";
import { serverEnvironment } from "../../state/server";
import { useEnvironmentScope } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";
import { IconFields, ThreadGroupIcon } from "../../components/IconFields";
import { Button } from "../../components/ui/Button";
import { ListActionRow } from "../../components/ui/ListActionRow";
import { EnvironmentMachineSymbol } from "../../components/EnvironmentMachineSymbol";
import { SettingsSection } from "./components/SettingsSection";

export function EnvironmentIconSection({
  environmentId,
  config,
  label,
}: {
  readonly environmentId: EnvironmentId;
  readonly config: Pick<ServerConfig, "environment" | "settings">;
  readonly label: string;
}) {
  const gt = useGT();
  const update = useAtomCommand(serverEnvironment.updateSettings);
  const canWrite = useEnvironmentScope(environmentId, AuthSettingsWriteScope);
  const allowed = useAtomValue(serverEnvironment.updateSettings.permissionAtom(environmentId));
  const [draft, setDraft] = useState<IconDraft | null>(null);
  const [failed, setFailed] = useState(false);
  const [saving, setSaving] = useState(false);
  const icon = resolveEnvironmentIcon(config);
  const next = draft ? editedIcon(draft) : undefined;
  const save = async (environmentIcon: ProjectIconOverride | null) => {
    if (saving || !allowed || !canWrite) return;
    setFailed(false);
    setSaving(true);
    const result = await update({ environmentId, input: { patch: { environmentIcon } } });
    setSaving(false);
    if (result._tag === "Success") setDraft(null);
    else setFailed(true);
  };
  if (!draft || !canWrite || !allowed)
    return (
      <SettingsSection>
        <ListActionRow
          label={gt`Icon`}
          leading={
            <EnvironmentMachineSymbol kind={icon} size={22} tintColorClassName="accent-icon" />
          }
          disabled={!canWrite || !allowed}
          onPress={() => setDraft(iconDraft(typeof icon === "string" ? undefined : icon, label))}
        />
      </SettingsSection>
    );
  return (
    <View className="gap-3">
      {next ? <ThreadGroupIcon icon={next} size={28} /> : null}
      <IconFields draft={draft} setDraft={setDraft} />
      {failed ? (
        <AppText className="text-sm text-danger-foreground">{gt`The settings could not be saved.`}</AppText>
      ) : null}
      <Button
        fullWidth
        label={gt`Save`}
        disabled={saving || !next}
        onPress={() => {
          if (next) void save(next);
        }}
      />
      {config.settings.environmentIcon !== null ? (
        <Button
          fullWidth
          tone="text"
          label={gt`Remove icon`}
          disabled={saving}
          onPress={() => void save(null)}
        />
      ) : null}
      <Button
        fullWidth
        tone="text"
        label={gt`Cancel`}
        disabled={saving}
        onPress={() => {
          setFailed(false);
          setDraft(null);
        }}
      />
    </View>
  );
}
