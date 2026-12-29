import { createFileRoute } from "@tanstack/react-router";

import { MiscellaneousSettingsPanel } from "../components/settings/HomuCodeSettings";

export const Route = createFileRoute("/_chat/settings/miscellaneous")({
  component: MiscellaneousSettingsPanel,
});
