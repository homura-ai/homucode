import { describe, expect, it } from "vite-plus/test";

import { FEATURE_OFFERS } from "@t3tools/client-runtime/feature-offers";

import { filterSettingsSections } from "./settings-search";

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
      { id: "SettingsHomuCode", label: "HomuCode" },
      { id: "SettingsKeyboard", label: "Keyboard" },
      { id: "SettingsVoice", label: "Voice" },
    ],
  },
  { title: "Code", rows: [{ id: "SettingsProjectOverview", label: "Projects" }] },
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
    { query: "settings sync", expected: [["Interface", ["HomuCode"]]] },
    { query: "building homu", expected: [["Interface", ["HomuCode"]]] },
    { query: "morning brief", expected: [["Interface", ["HomuCode"]]] },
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
        ["Interface", ["HomuCode"]],
        ["Code", ["Projects"]],
      ],
    },
    {
      query: "pin project",
      expected: [
        ["Interface", ["HomuCode"]],
        ["Code", ["Projects"]],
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
  "finds HomuCode’s Building Homu controls by %s",
  (title) => {
    const row = { id: "SettingsHomuCode", label: "HomuCode" };
    expect(filterSettingsSections([{ rows: [row] }], title)).toEqual([{ rows: [row] }]);
  },
);

describe("setup-wizard offers", () => {
  it.each(FEATURE_OFFERS)("$id is searchable under HomuCode", (offer) => {
    const sections = [{ rows: [{ id: "SettingsHomuCode", label: "HomuCode" }] }];
    expect(filterSettingsSections(sections, offer.title)).toHaveLength(1);
  });
});
