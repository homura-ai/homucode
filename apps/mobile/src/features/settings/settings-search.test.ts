import { describe, expect, it } from "vite-plus/test";

import { FEATURE_OFFERS } from "@t3tools/client-runtime/feature-offers";

import { filterSettingsSections } from "./settings-search";

const HOMUCODE_ROWS = [
  { id: "SettingsHomuCode", label: "Interface" },
  { id: "SettingsMadoHomu", label: "MadoHomu" },
  { id: "SettingsAgentBehavior", label: "Misc.+Agent behavior" },
  { id: "SettingsBuildingT3", label: "Building Homu" },
];

const SECTIONS = [
  { rows: [{ id: "usage", label: "Usage" }] },
  {
    title: "Connections",
    rows: [
      { id: "account", label: "T3 Account" },
      { id: "SettingsEnvironments", label: "Environments" },
    ],
  },
  {
    title: "Interface",
    rows: [
      { id: "SettingsAppearance", label: "Appearance" },
      { id: "SettingsKeyboard", label: "Keyboard" },
      { id: "SettingsVoice", label: "Voice" },
    ],
  },
  { title: "Code", rows: [{ id: "SettingsProjectOverview", label: "Projects" }] },
  {
    title: "HomuCode",
    rows: HOMUCODE_ROWS,
  },
  {
    title: "Server settings",
    rows: [
      { id: "SettingsProviderAccounts", label: "Provider accounts" },
      { id: "SettingsEnvironmentSourceControl", label: "Source control & issues" },
    ],
  },
];

function visible(query: string) {
  return filterSettingsSections(SECTIONS, query).map((section) => [
    section.title ?? null,
    section.rows.map((row) => row.label),
  ]);
}

describe("filterSettingsSections", () => {
  it.each([
    {
      query: "",
      expected: SECTIONS.map((section) => [
        section.title ?? null,
        section.rows.map((row) => row.label),
      ]),
    },
    { query: "   ", expected: visible("") },
    { query: "appear", expected: [["Interface", ["Appearance"]]] },
    { query: "KEYBOARD", expected: [["Interface", ["Keyboard"]]] },
    { query: "dark mode", expected: [["Interface", ["Appearance"]]] },
    { query: "settings sync", expected: [["HomuCode", ["Interface"]]] },
    { query: "building homu", expected: [["HomuCode", ["Building Homu"]]] },
    { query: "morning brief", expected: [["HomuCode", ["MadoHomu"]]] },
    { query: "autoreviewers", expected: [["HomuCode", ["Misc.+Agent behavior"]]] },
    { query: "status line command", expected: [["HomuCode", ["Misc.+Agent behavior"]]] },
    {
      query: "Start new local threads on the default branch",
      expected: [["HomuCode", ["Misc.+Agent behavior"]]],
    },
    { query: "Show Building Homu settings", expected: [["HomuCode", ["Building Homu"]]] },
    { query: "microphone", expected: [["Interface", ["Voice"]]] },
    { query: "agent credits", expected: [["Server settings", ["Source control & issues"]]] },
    {
      query: "server settings",
      expected: [["Server settings", ["Provider accounts", "Source control & issues"]]],
    },
    {
      query: "accounts",
      expected: [["Server settings", ["Provider accounts"]]],
    },
    { query: "usage", expected: [[null, ["Usage"]]] },
    // HomuCode's "subagents inherit parent pin" switch matches pin searches too.
    {
      query: "pin",
      expected: [
        ["Code", ["Projects"]],
        ["HomuCode", ["Misc.+Agent behavior"]],
      ],
    },
    {
      query: "pin project",
      expected: [
        ["Code", ["Projects"]],
        ["HomuCode", ["Misc.+Agent behavior"]],
      ],
    },
    { query: "pinned projects", expected: [["Code", ["Projects"]]] },
    { query: "zzzz", expected: [] },
  ])("$query", ({ query, expected }) => {
    expect(visible(query)).toEqual(expected);
  });

  it("drops sections that start empty", () => {
    expect(filterSettingsSections([{ rows: [] }, ...SECTIONS], "").length).toBe(SECTIONS.length);
  });
});

it.each(["Cloud machine type", "Build output folder", "Enable loading AppImages"])(
  "finds Building Homu controls by %s",
  (title) => {
    const row = { id: "SettingsBuildingT3", label: "Building Homu" };
    expect(filterSettingsSections([{ rows: [row] }], title)).toEqual([{ rows: [row] }]);
  },
);

describe("setup-wizard offers", () => {
  it.each(FEATURE_OFFERS)("$id is searchable under HomuCode", (offer) => {
    expect(filterSettingsSections([{ rows: HOMUCODE_ROWS }], offer.title)).toHaveLength(1);
  });
});
