import { useGT } from "gt-react-native";
import type { ReactElement } from "react";

import { AppBar, type AppBarMenu } from "../../components/ui/AppBar";
import { SheetHeader } from "../../components/ui/SheetHeader";
import { ThreadStatusBar, type ThreadStatusSource } from "./ThreadStatusBar";

/** A thread shown outside its route: in the inspector pane, or presented full screen with a close. */
export type ThreadInspectorPresentation =
  | { readonly onMaximize: () => void; readonly onBack?: () => void }
  | { readonly onClose: () => void };

export function ThreadInspectorHeader(
  props: ThreadInspectorPresentation & {
    readonly title: string;
    readonly subtitle?: string;
    readonly statusLine?: ThreadStatusSource | undefined;
    readonly activityMenu?: AppBarMenu | null;
  },
) {
  const gt = useGT();
  const menus = props.activityMenu ? [props.activityMenu] : [];
  const renderHeader = (titleAccessory?: ReactElement) =>
    "onMaximize" in props ? (
      <AppBar
        title={props.title}
        subtitle={props.subtitle}
        titleAccessory={titleAccessory ?? null}
        onBack={props.onBack}
        menus={menus}
        actions={[
          {
            accessibilityLabel: gt`Maximize thread`,
            icon: "arrow.up.left.and.arrow.down.right",
            onPress: props.onMaximize,
          },
        ]}
      />
    ) : (
      <SheetHeader
        title={props.title}
        subtitle={props.subtitle}
        onClose={props.onClose}
        menus={menus}
        accessibilityLabel={gt`Close thread`}
        titleAccessory={titleAccessory ?? null}
      />
    );
  if (props.statusLine === undefined) return renderHeader();
  return (
    <ThreadStatusBar
      key={`${props.statusLine.environmentId}:${props.statusLine.source.threadId}`}
      {...props.statusLine}
      controlsWidth={"onMaximize" in props ? 96 : 48}
      renderHeader={renderHeader}
    />
  );
}
