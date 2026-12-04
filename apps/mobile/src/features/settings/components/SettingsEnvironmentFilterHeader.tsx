import { useGT, plural, part } from "gt-react-native";
import { resolveEnvironmentMachineKind } from "@t3tools/contracts";

import type { AppBarMenu } from "../../../components/ui/AppBar.types";
import { ENVIRONMENT_MACHINE_SYMBOLS } from "../../../components/EnvironmentMachineSymbol";
import { useSettingsEnvironmentFilter } from "../settings-environment-filter";

/** The settings scope filter, as an `AppBar` menu. Only Projects offers archived projects. */
export function useSettingsEnvironmentMenu(
  options: { readonly archivedProjects?: boolean } = {},
): AppBarMenu {
  const gt = useGT();
  const {
    availableTargets,
    selectedTargets,
    selectedIds,
    selectAll,
    toggleEnvironment,
    selectableProjectGroups,
    selectedProjectKey,
    selectProject,
  } = useSettingsEnvironmentFilter();
  const projectItem = (group: (typeof selectableProjectGroups)[number]) => ({
    id: `project:${group.key}`,
    title: group.label,
    selected: selectedProjectKey === group.key,
    onPress: () => selectProject(group.key),
  });
  // A page keeps showing an archived project picked on Projects, so the filter can leave it.
  const openGroups = selectableProjectGroups.filter(
    (group) => !group.archived || (!options.archivedProjects && group.key === selectedProjectKey),
  );
  const archivedGroups = options.archivedProjects
    ? selectableProjectGroups.filter((group) => group.archived)
    : [];
  return {
    title: gt`Filter settings environments and projects`,
    icon:
      selectedIds === null && selectedProjectKey === null
        ? "line.3.horizontal.decrease"
        : "line.3.horizontal.decrease.circle.fill",
    items: [
      {
        id: "environments",
        title:
          selectedIds === null
            ? gt`All environments`
            : gt`${plural(
                { count: selectedTargets.length },
                {
                  one: part`${{ count: selectedTargets.length }} environment`,
                  other: part`${{ count: selectedTargets.length }} environments`,
                },
              )}`,
        items: [
          {
            id: "all",
            title: gt`All connected environments`,
            selected: selectedIds === null,
            onPress: selectAll,
          },
          ...availableTargets.map((entry) => ({
            id: `environment:${entry.environmentId}`,
            title: entry.label,
            icon: ENVIRONMENT_MACHINE_SYMBOLS[resolveEnvironmentMachineKind(entry.serverConfig)],
            subtitle: entry.displayUrl ?? undefined,
            selected: selectedIds === null || selectedIds.has(entry.environmentId),
            onPress: () => toggleEnvironment(entry.environmentId),
          })),
        ],
      },
      {
        id: "projects",
        title:
          selectableProjectGroups.find((group) => group.key === selectedProjectKey)?.label ??
          (selectedProjectKey === null ? gt`All projects` : gt`Unavailable project`),
        items: [
          {
            id: "project:all",
            title: gt`All projects`,
            selected: selectedProjectKey === null,
            onPress: () => selectProject(null),
          },
          ...openGroups.map(projectItem),
          ...(archivedGroups.length > 0
            ? [
                {
                  id: "projects:archived",
                  title: gt({ context: "project state" })`Archived`,
                  inline: true,
                  items: archivedGroups.map(projectItem),
                },
              ]
            : []),
        ],
      },
    ],
  };
}
