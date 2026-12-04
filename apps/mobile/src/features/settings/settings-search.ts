import { FEATURE_OFFERS } from "@t3tools/client-runtime/feature-offers";
import { foldSearchQuery, rankSearchItems, scoreSearchTerms } from "@t3tools/shared/paletteSearch";
import { msg, type Msg } from "gt-react-native";

import { m, type MessageResolver } from "../../i18n/messages";

import type { SettingsPageTarget } from "./components/settings-page-targets";

const INTERFACE_OFFERS = new Set(["settings-sync", "faster-phone-launch"]);
const offerTitles = (include: (id: string) => boolean) =>
  FEATURE_OFFERS.filter((offer) => include(offer.id)).map((offer) => offer.title);

/** What each page holds besides its row's label, so search finds a setting by its own name. */
const SETTINGS_SEARCH_TERMS = {
  account: [
    msg({ context: "settings search keyword" })`sign in`,
    msg({ context: "settings search keyword" })`sign out`,
    msg({ context: "settings search keyword" })`login`,
    "clerk",
    msg({ context: "settings search keyword" })`connect`,
  ],
  SettingsEnvironments: [
    msg({ context: "settings search keyword" })`servers`,
    msg({ context: "settings search keyword" })`connections`,
    msg({ context: "settings search keyword" })`pair`,
    msg({ context: "settings search keyword" })`add environment`,
    msg({ context: "settings search keyword" })`remote`,
    "tailscale",
  ],
  SettingsNotifications: [
    msg({ context: "settings search keyword" })`push`,
    msg({ context: "settings search keyword" })`alerts`,
    msg({ context: "settings search keyword" })`live activity`,
    msg({ context: "settings search keyword" })`agent activity`,
  ],
  SettingsAppearance: [
    msg({ context: "settings search keyword" })`theme`,
    msg({ context: "settings search keyword" })`dark mode`,
    msg({ context: "settings search keyword" })`light mode`,
    msg({ context: "settings search keyword" })`colors`,
    msg({ context: "settings search keyword" })`font size`,
    msg({ context: "settings search keyword" })`text size`,
    msg({ context: "settings search keyword" })`code`,
    msg({ context: "settings search keyword" })`diffs`,
    msg({ context: "settings search keyword" })`terminal`,
    msg({ context: "settings search keyword" })`word break`,
    msg({ context: "settings search keyword" })`math`,
    msg({ context: "settings search keyword" })`tool calls in chat`,
    msg({ context: "settings search keyword" })`hide tool calls`,
    msg({ context: "settings search keyword" })`commands edits searches`,
    msg({ context: "settings search keyword" })`work log`,
    msg({ context: "settings search keyword" })`zen`,
    msg({ context: "settings search keyword" })`final answers only`,
  ],
  SettingsThreadRows: [
    msg({ context: "settings search keyword" })`thread list`,
    msg({ context: "settings search keyword" })`layout`,
    msg({ context: "settings search keyword" })`branch`,
    msg({ context: "settings search keyword" })`project name`,
    msg({ context: "settings search keyword" })`environment`,
    msg({ context: "settings search keyword" })`row height`,
  ],
  SettingsNavigation: [
    msg({ context: "settings search keyword" })`tabs`,
    msg({ context: "settings search keyword" })`tab order`,
    msg({ context: "settings search keyword" })`reorder`,
    msg({ context: "settings search keyword" })`hide tabs`,
  ],
  SettingsKeyboard: [
    msg({ context: "settings search keyword" })`return key`,
    msg({ context: "settings search keyword" })`send message`,
    msg({ context: "settings search keyword" })`new line`,
    msg({ context: "settings search keyword" })`hardware keyboard`,
  ],
  SettingsVoice: [
    msg({ context: "settings search keyword" })`microphone`,
    msg({ context: "settings search keyword" })`dictation`,
    msg({ context: "settings search keyword" })`transcription`,
    msg({ context: "settings search keyword" })`transcribe on`,
    msg({ context: "settings search keyword" })`transcription model`,
    msg({ context: "settings search keyword" })`this device`,
    msg({ context: "settings search keyword" })`environment`,
    msg({ context: "settings search keyword" })`on-device`,
    msg({ context: "settings search keyword" })`audio input`,
    msg({ context: "settings search keyword" })`preferred microphone`,
    msg({ context: "settings search keyword" })`microphone order`,
    msg({ context: "settings search keyword" })`bluetooth`,
  ],
  SettingsScheduledTasks: [
    msg({ context: "settings search keyword" })`automations`,
    msg({ context: "settings search keyword" })`schedule`,
    "cron",
    msg({ context: "settings search keyword" })`recurring`,
    msg({ context: "settings search keyword" })`webhook`,
  ],
  SettingsProjectOverview: [
    msg({ context: "settings search keyword" })`project`,
    msg({ context: "settings search keyword" })`overview`,
    msg({ context: "settings search keyword" })`checkouts`,
    msg({ context: "settings search keyword" })`delete project`,
    msg({ context: "settings search keyword" })`pin`,
    msg({ context: "settings search keyword" })`pinned projects`,
  ],
  SettingsHomuCode: [
    ...offerTitles((id) => INTERFACE_OFFERS.has(id)),
    msg({ context: "settings search keyword" })`settings sync`,
    msg({ context: "settings search keyword" })`sync devices`,
    msg({ context: "settings search keyword" })`faster phone launch`,
    msg({ context: "settings search keyword" })`show message sender labels`,
    msg({ context: "settings search keyword" })`hide sender line sent from device`,
    msg({ context: "settings search keyword" })`this phone`,
    msg({ context: "settings search keyword" })`device name`,
  ],
  SettingsMadoHomu: [
    ...offerTitles((id) => id === "madohomu"),
    msg({ context: "settings search keyword" })`show MadoHomu in the home thread list`,
    msg({ context: "settings search keyword" })`madohomu`,
    msg({ context: "settings search keyword" })`duet`,
    msg({ context: "settings search keyword" })`show madohomu threads in homu code`,
    msg({ context: "settings search keyword" })`hide threads`,
    msg({ context: "settings search keyword" })`scratch`,
    msg({ context: "settings search keyword" })`focused project`,
    msg({ context: "settings search keyword" })`morning brief`,
    msg({ context: "settings search keyword" })`daily time`,
  ],
  SettingsAgentBehavior: [
    ...offerTitles((id) => !INTERFACE_OFFERS.has(id) && id !== "madohomu" && id !== "building-t3"),
    msg({ context: "settings search keyword" })`extra features`,
    msg({ context: "settings search keyword" })`delegation`,
    msg({ context: "settings search keyword" })`subagents`,
    msg({ context: "settings search keyword" })`subagents inherit parent pin`,
    msg({ context: "settings search keyword" })`work assistance`,
    msg({ context: "settings search keyword" })`device names`,
    msg({ context: "settings search keyword" })`phone name`,
    msg({ context: "settings search keyword" })`stop wait`,
    msg({ context: "settings search keyword" })`claude steers survive stop`,
    msg({ context: "settings search keyword" })`resend unread steers after stop`,
    msg({ context: "settings search keyword" })`steers interrupt Claude's reply`,
    msg({ context: "settings search keyword" })`ask again after a restart`,
    msg({ context: "settings search keyword" })`update when agents are idle`,
    msg({ context: "settings search keyword" })`apply model and effort changes now`,
    msg({ context: "settings search keyword" })`message attribution`,
    msg({ context: "settings search keyword" })`thread title IDs`,
    msg({ context: "settings search keyword" })`background git`,
    msg({ context: "settings search keyword" })`claude background commands`,
    msg({ context: "settings search keyword" })`status line`,
    msg({ context: "settings search keyword" })`autoreviewers`,
    msg({ context: "settings search keyword" })`agent memory controls`,
    msg({ context: "settings search keyword" })`Start new local threads on the default branch`,
    msg({ context: "settings search keyword" })`status line command`,
  ],
  SettingsBuildingT3: [
    ...offerTitles((id) => id === "building-t3"),
    msg({ context: "settings search keyword" })`Show Building Homu settings`,
    msg({ context: "settings search keyword" })`HomuCode checkout`,
    msg({ context: "settings search keyword" })`Boat CLI`,
    msg({ context: "settings search keyword" })`Cloud machine type`,
    msg({ context: "settings search keyword" })`Build output folder`,
    msg({ context: "settings search keyword" })`AppImage build folder`,
    msg({ context: "settings search keyword" })`Enable cloud builds`,
    msg({ context: "settings search keyword" })`Enable Android APK builds`,
    msg({ context: "settings search keyword" })`Enable loading AppImages`,
    msg({ context: "settings search keyword" })`Serve APKs on LAN`,
    msg({ context: "settings search keyword" })`building homu`,
    msg({ context: "settings search keyword" })`cloud build`,
    msg({ context: "settings search keyword" })`android apk`,
    msg({ context: "settings search keyword" })`appimage`,
    msg({ context: "settings search keyword" })`boat`,
  ],
  SettingsOrganization: [
    msg({ context: "settings search keyword" })`language`,
    msg({ context: "settings search keyword" })`locale`,
    msg({ context: "settings search keyword" })`translation`,
    msg({ context: "settings search keyword" })`english`,
    msg({ context: "settings search keyword" })`project grouping`,
    msg({ context: "settings search keyword" })`group projects`,
    msg({ context: "settings search keyword" })`organization`,
    msg({ context: "settings search keyword" })`sidebar`,
    msg({ context: "settings search keyword" })`working section`,
    msg({ context: "settings search keyword" })`watched pull requests`,
    msg({ context: "settings search keyword" })`new threads`,
    msg({ context: "settings search keyword" })`last project`,
  ],
  SettingsThreads: [
    msg({ context: "settings search keyword" })`new threads`,
    msg({ context: "settings search keyword" })`default workspace`,
    msg({ context: "settings search keyword" })`default permissions`,
    msg({ context: "settings search keyword" })`access`,
    msg({ context: "settings search keyword" })`response streaming`,
    msg({ context: "settings search keyword" })`preview browser`,
    msg({ context: "settings search keyword" })`browser access`,
    msg({ context: "settings search keyword" })`auto-settle`,
    msg({ context: "settings search keyword" })`settle`,
    msg({ context: "settings search keyword" })`snooze`,
    msg({ context: "settings search keyword" })`usage limits`,
    msg({ context: "settings search keyword" })`auto-resume`,
    msg({ context: "settings search keyword" })`thread behavior`,
  ],
  SettingsFollowUp: [
    msg({ context: "settings search keyword" })`follow-ups`,
    msg({ context: "settings search keyword" })`queue`,
    msg({ context: "settings search keyword" })`steer`,
    msg({ context: "settings search keyword" })`while the agent is running`,
  ],
  SettingsArchive: [
    msg({ context: "settings search keyword" })`archive`,
    msg({ context: "settings search keyword" })`archived`,
    msg({ context: "settings search keyword" })`restore`,
    msg({ context: "settings search keyword" })`unarchive`,
  ],
  SettingsProviderAccounts: [
    msg({ context: "settings search keyword" })`provider accounts`,
    "codex",
    "claude",
    "cursor",
    "opencode",
    msg({ context: "settings search keyword" })`sign in`,
    msg({ context: "settings search keyword" })`login`,
    msg({ context: "settings search keyword" })`auth`,
  ],
  SettingsEnvironmentSourceControl: [
    "git",
    msg({ context: "settings search keyword" })`pull requests`,
    msg({ context: "settings search keyword" })`co-authors`,
    msg({ context: "settings search keyword" })`agent credits`,
    msg({ context: "settings search keyword" })`default branch`,
    msg({ context: "settings search keyword" })`automatically pull`,
    msg({ context: "settings search keyword" })`clone into host folders`,
    "ghq",
  ],
  SettingsWorktrees: [
    msg({ context: "settings search keyword" })`worktree`,
    msg({ context: "settings search keyword" })`branch naming`,
    msg({ context: "settings search keyword" })`branch prefix`,
    msg({ context: "settings search keyword" })`submodules`,
    msg({ context: "settings search keyword" })`start from remote`,
  ],
  SettingsLabs: [
    msg({ context: "settings search keyword" })`beta`,
    msg({ context: "settings search keyword" })`linked environments`,
    msg({ context: "settings search keyword" })`link machine`,
    msg({ context: "settings search keyword" })`fast worktree checkout`,
    msg({ context: "settings search keyword" })`clone cache`,
    msg({ context: "settings search keyword" })`agent feedback`,
  ],
  SettingsEnvironmentMaintenance: [
    msg({ context: "settings search keyword" })`updates`,
    msg({ context: "settings search keyword" })`provider updates`,
    msg({ context: "settings search keyword" })`restart`,
    msg({ context: "settings search keyword" })`manage environments`,
  ],
  SettingsAbout: [
    msg({ context: "settings search keyword" })`version`,
    msg({ context: "settings search keyword" })`diagnostics`,
    msg({ context: "settings search keyword" })`client storage`,
    msg({ context: "settings search keyword" })`cache`,
    msg({ context: "settings search keyword" })`legal`,
    msg({ context: "settings search keyword" })`privacy`,
    msg({ context: "settings search keyword" })`terms`,
    msg({ context: "settings search keyword" })`open source licenses`,
  ],
} satisfies Partial<Record<SettingsPageTarget | "account", readonly (string | Msg)[]>>;
const termsById: ReadonlyMap<string, readonly (string | Msg)[]> = new Map(
  Object.entries(SETTINGS_SEARCH_TERMS),
);

export interface SettingsSearchRow {
  readonly id: string;
  readonly label: string;
}

export interface SettingsSearchSection<Row extends SettingsSearchRow> {
  readonly title?: string;
  readonly rows: readonly Row[];
}

/**
 * Keeps the rows whose label, section, or page contents match `query`, in list order, and drops
 * sections left empty. Matching is the command palette's, so both searches agree.
 */
export function filterSettingsSections<
  Row extends SettingsSearchRow,
  Section extends SettingsSearchSection<Row>,
>(sections: readonly Section[], query: string, resolve: MessageResolver = m): Section[] {
  const normalizedQuery = foldSearchQuery(query);
  const rows = sections.flatMap((section) =>
    section.rows.map((row) => ({ row, section: section.title })),
  );
  const matched = normalizedQuery
    ? new Set(
        rankSearchItems(rows, ({ row, section }, options) =>
          scoreSearchTerms(
            normalizedQuery,
            [
              row.label,
              ...(section ? [section] : []),
              ...(termsById.get(row.id) ?? []).map((term) => resolve(term)),
            ],
            options,
          ),
        ).map(({ item }) => item.row),
      )
    : null;
  return sections.flatMap((section) => {
    const kept = matched ? section.rows.filter((row) => matched.has(row)) : section.rows;
    return kept.length ? [{ ...section, rows: kept }] : [];
  });
}
