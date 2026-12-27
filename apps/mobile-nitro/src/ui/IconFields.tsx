import {
  type IconDraft,
  groupIconNames,
  groupIconSvg,
  groupIconColorLabels,
} from "@t3tools/client-runtime/thread-group-editor";
import { ProjectIconColor, type ProjectIconOverride } from "@t3tools/contracts";
import { PROJECT_ICON_COLORS } from "@t3tools/shared/mobileTheme";
import { useState } from "react";
import { msg } from "gt-i18n";
import { Image, Text, TextInput, View } from "nitro-ui-renderer";
import { useMessages } from "../i18n/messages.ts";
import { MenuOverlay } from "./MenuButton.tsx";
import { ThreadGroupGlyph } from "./ProjectFavicon.tsx";
import { svgImageLoaderFor } from "./RemoteImage.tsx";
import { SegmentedControl } from "./SegmentedControl.tsx";
import { useTheme } from "./theme.ts";

export function ThreadGroupIcon({ icon, size }: { icon: ProjectIconOverride; size: number }) {
  if (icon.kind !== "lucide") return <ThreadGroupGlyph icon={icon} size={size} />;
  const uri = "data:image/svg+xml," + encodeURIComponent(groupIconSvg(icon));
  return <Image image={svgImageLoaderFor(uri, size * 3)} layout={{ width: size, height: size }} />;
}

const tile = { width: 44, height: 44, justifyContent: "center", alignItems: "center" } as const;
const grid = { flexDirection: "row", flexWrap: "wrap" } as const;

export function IconFields({
  draft,
  setDraft,
}: {
  readonly draft: IconDraft;
  readonly setDraft: (draft: IconDraft) => void;
}) {
  const m = useMessages();
  const theme = useTheme();
  const [search, setSearch] = useState("");
  const modes = [
    { value: "lucide", label: m(msg("Icon")) },
    { value: "emoji", label: m(msg("Emoji")) },
    { value: "monogram", label: m(msg("Monogram")) },
  ] as const;
  const field = draft.mode === "emoji" ? "emoji" : "letters";
  const inputLabel =
    draft.mode === "lucide"
      ? m(msg("Search"))
      : draft.mode === "emoji"
        ? m(msg("Emoji"))
        : m(msg("Letters"));
  const names = draft.mode === "lucide" ? groupIconNames(search) : [];
  const tileButton = (title: string, selected: boolean, onPress: () => void) => (
    <MenuOverlay
      items={[]}
      onSelect={() => {}}
      onPress={onPress}
      accessibilityTitle={
        selected ? m(msg`${{ title }} (selected)`) : m(msg`${{ title }} (not selected)`)
      }
    />
  );
  const inputStyle = { background: theme.inputBackground, cornerRadius: 12 };
  return (
    <>
      <SegmentedControl
        options={modes}
        selected={draft.mode}
        onSelect={(mode) => setDraft({ ...draft, mode })}
      />
      <View layout={{ paddingHorizontal: 12 }} style={inputStyle}>
        <TextInput
          key={draft.mode}
          layout={{ height: 48 }}
          placeholder={inputLabel}
          defaultValue={draft.mode === "lucide" ? search : draft[field]}
          onTextChanged={({ text }) =>
            draft.mode === "lucide" ? setSearch(text) : setDraft({ ...draft, [field]: text })
          }
        />
      </View>
      {draft.mode !== "emoji" ? (
        <View layout={grid}>
          {ProjectIconColor.literals.map((color) => (
            <View key={color} layout={tile}>
              <View
                layout={{
                  width: 32,
                  height: 32,
                  alignItems: "center",
                  justifyContent: "center",
                  borderWidth: draft.color === color ? 2 : 0,
                }}
                style={{ borderColor: PROJECT_ICON_COLORS[color], cornerRadius: 16 }}
              >
                <View
                  layout={{ width: 24, height: 24 }}
                  style={{ cornerRadius: 12, background: PROJECT_ICON_COLORS[color] }}
                />
              </View>
              {tileButton(m(groupIconColorLabels[color]), draft.color === color, () =>
                setDraft({ ...draft, color, iconName: draft.iconName ?? "folder-code" }),
              )}
            </View>
          ))}
        </View>
      ) : null}
      {draft.mode === "lucide" ? (
        <View layout={grid}>
          {names.length === 0 ? (
            <Text color={theme.muted} fontSize={14}>
              {m(msg("No results"))}
            </Text>
          ) : null}
          {names.map((name) => (
            <View key={name} layout={tile} style={draft.iconName === name ? inputStyle : {}}>
              <ThreadGroupIcon icon={{ kind: "lucide", name, color: draft.color }} size={22} />
              {tileButton(name, draft.iconName === name, () =>
                setDraft({ ...draft, iconName: name }),
              )}
            </View>
          ))}
        </View>
      ) : null}
    </>
  );
}
