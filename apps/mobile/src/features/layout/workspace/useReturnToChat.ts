import { useAdaptiveWorkspaceLayout } from "../adaptive-workspace-context";
import { useSelectWorkspaceDetail } from "./useSelectWorkspaceDetail";
import { currentWorkspaceSelections, workspaceSelectionCheck } from "./workspace-selection-store";

export function useReturnToChat() {
  const { layout, setPrimarySidebarVisible } = useAdaptiveWorkspaceLayout();
  const selectDetail = useSelectWorkspaceDetail();
  return () => {
    const thread = currentWorkspaceSelections().threads;
    if (!thread || !workspaceSelectionCheck.thread(thread)) return;
    if (layout.usesSplitView) {
      setPrimarySidebarVisible(false);
      return;
    }
    selectDetail({
      name: "Thread",
      params: { environmentId: thread.environmentId, threadId: thread.threadId },
    });
  };
}
