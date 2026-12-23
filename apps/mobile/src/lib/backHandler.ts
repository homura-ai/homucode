import { useIsFocused } from "@react-navigation/native";
import { use, useEffect, useEffectEvent } from "react";
import { BackHandler } from "react-native";

import { usePaneRole } from "../components/ui/Pane";
import { NativeWorkspaceTabActivityContext } from "../native/v5-workspace-context";

/** Android hardware back while `active`, whether or not the owning screen is focused. */
export function useTaskHardwareBack(active: boolean, onBack: () => boolean) {
  const handleBack = useEffectEvent(onBack);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- subscribes to BackHandler while active
  useEffect(() => {
    if (!active) return;
    const subscription = BackHandler.addEventListener("hardwareBackPress", () => handleBack());
    return () => subscription.remove();
  }, [active]);
}

/**
 * Android hardware back while `active` and the owning screen is focused.
 * Keyed on those alone, not `onBack`: BackHandler calls the newest listener
 * first, so re-registering per render lets a covered screen consume Back.
 */
export function useHardwareBack(active: boolean, onBack: () => boolean) {
  // The sidebar's route stays unfocused under the page beside it.
  const inSidebar = usePaneRole() === "sidebar";
  // A retained tab stays mounted while another tab is shown.
  const tabActive = use(NativeWorkspaceTabActivityContext)?.active ?? true;
  const focused = (useIsFocused() || inSidebar) && tabActive;
  useTaskHardwareBack(active && focused, onBack);
}
