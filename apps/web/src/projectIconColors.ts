import type { ProjectIconColor, ProjectIconOverride } from "@t3tools/contracts";
import { msg, type Msg } from "gt-react";

export const PROJECT_ICON_COLORS: ReadonlyArray<{
  readonly value: ProjectIconColor;
  readonly label: string | Msg;
  readonly className: string;
  readonly swatchClassName: string;
  /** Fills the element itself, as thread folders do. */
  readonly tintClassName: string;
  /** Fills the `::before` layer thread groups draw behind their rows. */
  readonly groupTintClassName: string;
}> = [
  {
    value: "gray",
    label: msg({ context: "colour name, project icon colour" })`Gray`,
    className: "text-gray-600 dark:text-gray-400",
    swatchClassName: "bg-gray-500",
    tintClassName: "bg-gray-500/[0.09] dark:bg-gray-400/[0.11]",
    groupTintClassName: "before:bg-gray-500/8 dark:before:bg-gray-400/10",
  },
  {
    value: "red",
    label: msg({ context: "colour name, project icon colour" })`Red`,
    className: "text-red-600 dark:text-red-400",
    swatchClassName: "bg-red-500",
    tintClassName: "bg-red-500/[0.09] dark:bg-red-400/[0.11]",
    groupTintClassName: "before:bg-red-500/8 dark:before:bg-red-400/10",
  },
  {
    value: "orange",
    label: msg({ context: "colour name, project icon colour" })`Orange`,
    className: "text-orange-600 dark:text-orange-400",
    swatchClassName: "bg-orange-500",
    tintClassName: "bg-orange-500/[0.09] dark:bg-orange-400/[0.11]",
    groupTintClassName: "before:bg-orange-500/8 dark:before:bg-orange-400/10",
  },
  {
    value: "amber",
    label: msg({ context: "colour name, project icon colour" })`Amber`,
    className: "text-amber-600 dark:text-amber-400",
    swatchClassName: "bg-amber-500",
    tintClassName: "bg-amber-500/[0.09] dark:bg-amber-400/[0.11]",
    groupTintClassName: "before:bg-amber-500/8 dark:before:bg-amber-400/10",
  },
  {
    value: "yellow",
    label: msg({ context: "colour name, project icon colour" })`Yellow`,
    className: "text-yellow-600 dark:text-yellow-400",
    swatchClassName: "bg-yellow-500",
    tintClassName: "bg-yellow-500/[0.09] dark:bg-yellow-400/[0.11]",
    groupTintClassName: "before:bg-yellow-500/8 dark:before:bg-yellow-400/10",
  },
  {
    value: "lime",
    label: msg({ context: "colour name, project icon colour" })`Lime`,
    className: "text-lime-600 dark:text-lime-400",
    swatchClassName: "bg-lime-500",
    tintClassName: "bg-lime-500/[0.09] dark:bg-lime-400/[0.11]",
    groupTintClassName: "before:bg-lime-500/8 dark:before:bg-lime-400/10",
  },
  {
    value: "green",
    label: msg({ context: "colour name, project icon colour" })`Green`,
    className: "text-green-600 dark:text-green-400",
    swatchClassName: "bg-green-500",
    tintClassName: "bg-green-500/[0.09] dark:bg-green-400/[0.11]",
    groupTintClassName: "before:bg-green-500/8 dark:before:bg-green-400/10",
  },
  {
    value: "emerald",
    label: msg({ context: "colour name, project icon colour" })`Emerald`,
    className: "text-emerald-600 dark:text-emerald-400",
    swatchClassName: "bg-emerald-500",
    tintClassName: "bg-emerald-500/[0.09] dark:bg-emerald-400/[0.11]",
    groupTintClassName: "before:bg-emerald-500/8 dark:before:bg-emerald-400/10",
  },
  {
    value: "teal",
    label: msg({ context: "colour name, project icon colour" })`Teal`,
    className: "text-teal-600 dark:text-teal-400",
    swatchClassName: "bg-teal-500",
    tintClassName: "bg-teal-500/[0.09] dark:bg-teal-400/[0.11]",
    groupTintClassName: "before:bg-teal-500/8 dark:before:bg-teal-400/10",
  },
  {
    value: "cyan",
    label: msg({ context: "colour name, project icon colour" })`Cyan`,
    className: "text-cyan-600 dark:text-cyan-400",
    swatchClassName: "bg-cyan-500",
    tintClassName: "bg-cyan-500/[0.09] dark:bg-cyan-400/[0.11]",
    groupTintClassName: "before:bg-cyan-500/8 dark:before:bg-cyan-400/10",
  },
  {
    value: "sky",
    label: msg({ context: "colour name, project icon colour" })`Sky`,
    className: "text-sky-600 dark:text-sky-400",
    swatchClassName: "bg-sky-500",
    tintClassName: "bg-sky-500/[0.09] dark:bg-sky-400/[0.11]",
    groupTintClassName: "before:bg-sky-500/8 dark:before:bg-sky-400/10",
  },
  {
    value: "blue",
    label: msg({ context: "colour name, project icon colour" })`Blue`,
    className: "text-blue-600 dark:text-blue-400",
    swatchClassName: "bg-blue-500",
    tintClassName: "bg-blue-500/[0.09] dark:bg-blue-400/[0.11]",
    groupTintClassName: "before:bg-blue-500/8 dark:before:bg-blue-400/10",
  },
  {
    value: "indigo",
    label: msg({ context: "colour name, project icon colour" })`Indigo`,
    className: "text-indigo-600 dark:text-indigo-400",
    swatchClassName: "bg-indigo-500",
    tintClassName: "bg-indigo-500/[0.09] dark:bg-indigo-400/[0.11]",
    groupTintClassName: "before:bg-indigo-500/8 dark:before:bg-indigo-400/10",
  },
  {
    value: "violet",
    label: msg({ context: "colour name, project icon colour" })`Violet`,
    className: "text-violet-600 dark:text-violet-400",
    swatchClassName: "bg-violet-500",
    tintClassName: "bg-violet-500/[0.09] dark:bg-violet-400/[0.11]",
    groupTintClassName: "before:bg-violet-500/8 dark:before:bg-violet-400/10",
  },
  {
    value: "purple",
    label: msg({ context: "colour name, project icon colour" })`Purple`,
    className: "text-purple-600 dark:text-purple-400",
    swatchClassName: "bg-purple-500",
    tintClassName: "bg-purple-500/[0.09] dark:bg-purple-400/[0.11]",
    groupTintClassName: "before:bg-purple-500/8 dark:before:bg-purple-400/10",
  },
  {
    value: "fuchsia",
    label: msg({ context: "colour name, project icon colour" })`Fuchsia`,
    className: "text-fuchsia-600 dark:text-fuchsia-400",
    swatchClassName: "bg-fuchsia-500",
    tintClassName: "bg-fuchsia-500/[0.09] dark:bg-fuchsia-400/[0.11]",
    groupTintClassName: "before:bg-fuchsia-500/8 dark:before:bg-fuchsia-400/10",
  },
  {
    value: "pink",
    label: msg({ context: "colour name, project icon colour" })`Pink`,
    className: "text-pink-600 dark:text-pink-400",
    swatchClassName: "bg-pink-500",
    tintClassName: "bg-pink-500/[0.09] dark:bg-pink-400/[0.11]",
    groupTintClassName: "before:bg-pink-500/8 dark:before:bg-pink-400/10",
  },
  {
    value: "rose",
    label: msg({ context: "colour name, project icon colour" })`Rose`,
    className: "text-rose-600 dark:text-rose-400",
    swatchClassName: "bg-rose-500",
    tintClassName: "bg-rose-500/[0.09] dark:bg-rose-400/[0.11]",
    groupTintClassName: "before:bg-rose-500/8 dark:before:bg-rose-400/10",
  },
];

const PROJECT_ICON_COLOR_CLASSES = Object.fromEntries(
  PROJECT_ICON_COLORS.map(({ value, className }) => [value, className]),
) as Record<ProjectIconColor, string>;

export function projectIconColorClassName(color: ProjectIconColor): string {
  return PROJECT_ICON_COLOR_CLASSES[color];
}

const PROJECT_ICON_TINT_CLASSES = Object.fromEntries(
  PROJECT_ICON_COLORS.map(({ value, tintClassName }) => [value, tintClassName]),
) as Record<ProjectIconColor, string>;

export function projectIconTintClassName(color: ProjectIconColor): string {
  return PROJECT_ICON_TINT_CLASSES[color];
}

const PROJECT_ICON_GROUP_TINT_CLASSES = Object.fromEntries(
  PROJECT_ICON_COLORS.map(({ value, groupTintClassName }) => [value, groupTintClassName]),
) as Record<ProjectIconColor, string>;

export function projectIconGroupTintClassName(color: ProjectIconColor): string {
  return PROJECT_ICON_GROUP_TINT_CLASSES[color];
}

/** The color behind a group, or undefined for no icon or an emoji, which have no color. */
export function groupIconColor(
  icon: ProjectIconOverride | undefined,
): ProjectIconColor | undefined {
  return icon && icon.kind !== "emoji" ? icon.color : undefined;
}
