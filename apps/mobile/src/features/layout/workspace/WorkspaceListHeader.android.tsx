import { useTaskHardwareBack } from "../../../lib/backHandler";
import { useGT } from "gt-react-native";
import { useEffect, useRef, useState } from "react";
import { useNavigation, useNavigationState } from "@react-navigation/native";
import { Keyboard, type TextInputInstance } from "react-native";

import { AppBar } from "../../../components/ui/AppBar";
import { useWorkspaceConnectionState } from "../../../state/workspace";
import { coverHomeForLaunchSnapshot } from "../../home/home-launch-snapshot";
import { useHardwareKeyboardCommand } from "../../keyboard/hardwareKeyboardCommands";
import { WorkspaceBrandTitle } from "./WorkspaceBrandTitle";
import { useWorkspaceTabControls, useWorkspaceTabsSelector } from "./WorkspaceTabsContext";
import { useRememberThreadSearch } from "../../home/useThreadSearchHistory";
import {
  workspaceListFilterIcon,
  type WorkspaceListHeaderProps,
} from "./WorkspaceListHeader.types";

export function WorkspaceListHeader(props: WorkspaceListHeaderProps) {
  const gt = useGT();
  const navigation = useNavigation();
  const workspace = useWorkspaceTabControls();
  const threadsSelected = useWorkspaceTabsSelector((state) => state.selectedTab === "threads");
  const isTabActive = workspace?.isTabActive;
  const homeFocused = useNavigationState((state) => state.routes[state.index]?.name === "Home");
  const listFocused = homeFocused && (workspace === null || threadsSelected === true);
  const connectionState = useWorkspaceConnectionState();
  const { search, sidebar } = props;
  const onSearchQueryChange = search.onChangeText;
  const searchInputRef = useRef<TextInputInstance>(null);
  const rememberSearch = useRememberThreadSearch();
  const [searchOpen, setSearchOpen] = useState(() => search.value.length > 0);
  const searching = searchOpen || search.value.length > 0;
  const openSearch = () => {
    sidebar?.onRequestVisibility();
    setSearchOpen(true);
    search.onActiveChange?.(true);
    return true;
  };
  useHardwareKeyboardCommand("focusSearch", openSearch);

  const closeSearch = () => {
    rememberSearch(search.value);
    onSearchQueryChange("");
    setSearchOpen(false);
    search.onActiveChange?.(false);
    Keyboard.dismiss();
  };

  useTaskHardwareBack(searching && listFocused, () => {
    // Frozen Home screens can keep effects alive after a detail route opens.
    const state = navigation.getState();
    if (!state || state.routes[state.index]?.name !== "Home" || isTabActive?.("threads") === false)
      return false;
    if (Keyboard.isVisible()) Keyboard.dismiss();
    else closeSearch();
    return true;
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- tells the launch picture, taken outside React, that the search field is drawn in place of the title
  useEffect(() => (searching ? coverHomeForLaunchSnapshot() : undefined), [searching]);

  return (
    <AppBar
      title="HomuCode"
      titleContent={
        <WorkspaceBrandTitle
          accessibilityLabel={props.accessibilityLabel}
          onOpenEnvironments={props.onOpenEnvironments}
        />
      }
      search={{
        inputRef: searchInputRef,
        value: search.value,
        onChangeText: (value) => {
          if (searching && !searchOpen) {
            setSearchOpen(true);
            search.onActiveChange?.(true);
          }
          onSearchQueryChange(value);
        },
        placeholder: search.placeholder,
        accessibilityLabel: search.accessibilityLabel,
        active: searching,
        onOpen: openSearch,
        onClose: closeSearch,
        onSubmit: () => rememberSearch(search.value),
        onClear: () => {
          rememberSearch(search.value);
          setSearchOpen(true);
          search.onActiveChange?.(true);
        },
      }}
      menus={
        connectionState.hasConnections
          ? [
              {
                title: gt`Filter threads`,
                icon: workspaceListFilterIcon(props.filter.customized),
                items: props.filter.items,
              },
            ]
          : undefined
      }
    />
  );
}
