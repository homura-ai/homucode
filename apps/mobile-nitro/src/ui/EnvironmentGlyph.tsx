import type { EnvironmentIcon, EnvironmentMachineKind } from "@t3tools/contracts";
import type { ColorValue } from "nitro-ui-renderer";
import { Icon } from "./Icon.tsx";
import { ThreadGroupIcon } from "./IconFields.tsx";

export const ENVIRONMENT_MACHINE_SYMBOLS: Record<EnvironmentMachineKind, string> = {
  server: "server.rack",
  cloud: "cloud",
  linux: "terminal",
  desktop: "desktopcomputer",
  laptop: "laptopcomputer",
  "mac-mini": "macmini",
  "mac-studio": "macstudio",
};

export function EnvironmentGlyph({
  machine,
  size,
  ...props
}: {
  readonly machine: EnvironmentIcon;
  readonly size: number;
  readonly color: ColorValue;
  readonly opacity?: number;
}) {
  return typeof machine === "string" ? (
    <Icon name={ENVIRONMENT_MACHINE_SYMBOLS[machine]} size={size} {...props} />
  ) : (
    <ThreadGroupIcon icon={machine} size={size} />
  );
}
