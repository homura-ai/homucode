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
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import { msg } from "gt-i18n";
import { View } from "nitro-ui-renderer";
import { useMessages } from "../../i18n/messages.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { serverEnvironment, useEnvironmentScope } from "../../state/server.ts";
import { Button } from "../../ui/Button.tsx";
import { GroupedSection } from "../../ui/Grouped.tsx";
import { IconFields, ThreadGroupIcon } from "../../ui/IconFields.tsx";
import { ActionRow, Note } from "./controls.tsx";

export function EnvironmentIconSection({
  environmentId,
  config,
  label,
}: {
  readonly environmentId: EnvironmentId;
  readonly config: Pick<ServerConfig, "environment" | "settings">;
  readonly label: string;
}) {
  const m = useMessages();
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
    const result = await runAtomCommand(appAtomRegistry, serverEnvironment.updateSettings, {
      environmentId,
      input: { patch: { environmentIcon } },
    });
    setSaving(false);
    if (result._tag === "Success") setDraft(null);
    else setFailed(true);
  };
  if (!draft || !canWrite || !allowed)
    return (
      <GroupedSection>
        <ActionRow
          icon="paintbrush"
          title={m(msg("Icon"))}
          disabled={!canWrite || !allowed}
          onPress={() => setDraft(iconDraft(typeof icon === "string" ? undefined : icon, label))}
        />
      </GroupedSection>
    );
  return (
    <View layout={{ gap: 12 }}>
      {next ? <ThreadGroupIcon icon={next} size={28} /> : null}
      <IconFields draft={draft} setDraft={setDraft} />
      {failed ? <Note tone="danger">{m(msg("The settings could not be saved."))}</Note> : null}
      <Button
        fullWidth
        label={m(msg("Save"))}
        disabled={saving || !next}
        onPress={() => {
          if (next) void save(next);
        }}
      />
      {config.settings.environmentIcon !== null ? (
        <Button
          fullWidth
          tone="text"
          label={m(msg("Remove icon"))}
          disabled={saving}
          onPress={() => void save(null)}
        />
      ) : null}
      <Button
        fullWidth
        tone="text"
        label={m(msg("Cancel"))}
        disabled={saving}
        onPress={() => {
          setFailed(false);
          setDraft(null);
        }}
      />
    </View>
  );
}
