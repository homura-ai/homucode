import { createFileRoute } from "@tanstack/react-router";

import { HomuCodeAppearanceSettingsPanel } from "../components/settings/HomuCodeSettings";

export const Route = createFileRoute("/_chat/settings/homucode-appearance")({
  component: HomuCodeAppearanceSettingsPanel,
});
