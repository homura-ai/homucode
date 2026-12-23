import { expect, it } from "vite-plus/test";
import { DEFAULT_SERVER_SETTINGS, ProviderInstanceId } from "@t3tools/contracts";
import {
  FEATURE_OFFERS,
  featureOfferSettingsPatch,
  unseenFeatureOffers,
  featureOfferPages,
  getHomuSetupSupport,
  getHomuSettingUnavailableReason,
  pendingFeatureOfferPatch,
  prefilledFeatureOffers,
  supportsHomuSettingsSync,
} from "./featureOffers.ts";

it("marks every displayed offer seen while applying only opt-ins and preserving future offers", () => {
  const settings = { ...DEFAULT_SERVER_SETTINGS, featureOffersSeen: ["previous-feature"] };
  const offered = FEATURE_OFFERS.filter((offer) =>
    ["quick-model", "apply-model-change-now"].includes(offer.id),
  );
  const declined = featureOfferSettingsPatch(settings, offered, new Set());
  expect(declined).toEqual({
    applyModelChangeNow: false,
    featureOffersSeen: ["previous-feature", "quick-model", "apply-model-change-now"],
  });
  expect(unseenFeatureOffers({ ...settings, ...declined }).map((offer) => offer.id)).toEqual(
    FEATURE_OFFERS.filter((offer) => !offered.includes(offer) && !offer.platform).map(
      (offer) => offer.id,
    ),
  );
  expect(
    featureOfferSettingsPatch(settings, offered, new Set(["apply-model-change-now"])),
  ).toMatchObject({
    applyModelChangeNow: true,
  });
  expect(
    featureOfferSettingsPatch(settings, FEATURE_OFFERS, new Set(["quick-model"])),
  ).not.toHaveProperty("quickModelSelection");
  const instanceId = ProviderInstanceId.make("codex");
  const quickModelSelection = { instanceId, model: "gpt-6.2-sol" };
  const enabled = { ...settings, applyModelChangeNow: true, quickModelSelection };
  expect(featureOfferSettingsPatch(enabled, offered, new Set())).toMatchObject({
    applyModelChangeNow: false,
    quickModelSelection: null,
  });
  expect(
    featureOfferSettingsPatch(
      { ...enabled, defaultModelSelection: { instanceId, model: "gpt-6.2-astra" } },
      offered,
      new Set(["apply-model-change-now", "quick-model"]),
    ),
  ).toEqual({
    applyModelChangeNow: true,
    featureOffersSeen: ["previous-feature", "quick-model", "apply-model-change-now"],
  });
  const phoneOffer = FEATURE_OFFERS.filter((offer) => offer.platform === "mobile");
  expect(unseenFeatureOffers({ featureOffersSeen: ["faster-phone-launch"] }, "mobile")).toEqual(
    expect.arrayContaining(phoneOffer),
  );
  expect(unseenFeatureOffers(settings, "mobile", ["faster-phone-launch"])).not.toEqual(
    expect.arrayContaining(phoneOffer),
  );
  expect(featureOfferSettingsPatch(settings, phoneOffer, new Set()).featureOffersSeen).toEqual(
    settings.featureOffersSeen,
  );
  expect(unseenFeatureOffers(settings).some((offer) => offer.id === "connect-long-sessions")).toBe(
    true,
  );
  const connect = FEATURE_OFFERS.filter((offer) => offer.id === "connect-long-sessions");
  expect(
    featureOfferSettingsPatch(settings, connect, new Set(["connect-long-sessions"])),
  ).toMatchObject({
    connectDeviceLongSessions: true,
  });
  expect(
    unseenFeatureOffers(settings).some((offer) => offer.id === "claude-hold-background-commands"),
  ).toBe(true);
  const claude = FEATURE_OFFERS.filter((offer) => offer.id === "claude-hold-background-commands");
  expect(
    featureOfferSettingsPatch(settings, claude, new Set(["claude-hold-background-commands"])),
  ).toMatchObject({ claudeHoldBackgroundCommands: true });
});

it.each([
  [0, 0, 0],
  [0, 5, 1],
  [4, 0, 1],
  [2, 5, 1],
  [5, 2, 1],
  [3, 3, 2],
])("groups %s optional and %s extra offers into %s pages", (first, extra, pages) => {
  const offers = [
    ...Array.from({ length: first }, (_, index) => ({
      id: `first-${index}`,
      page: 1 as const,
      title: "",
      description: "",
    })),
    ...Array.from({ length: extra }, (_, index) => ({
      id: `extra-${index}`,
      page: 2 as const,
      title: "",
      description: "",
    })),
  ];
  const grouped = featureOfferPages(offers);
  expect(grouped).toHaveLength(pages);
  expect(grouped.flat()).toEqual(offers);
});

it("keeps device-local choices available on upstream and read-only connections", () => {
  const upstream = getHomuSetupSupport({
    serverVersion: "0.1.10",
    capabilities: { repositoryIdentity: true },
  });
  expect([...upstream.supportedFeatureIds]).toEqual(["settings-sync", "faster-phone-launch"]);
  expect(upstream.unavailableFeatureReasons.get("building-t3")).toContain("does not support");

  const advertised = {
    serverVersion: "0.1.10",
    capabilities: { repositoryIdentity: true, homuSetup: true, buildTools: true, statusLine: true },
  };
  const readOnly = getHomuSetupSupport(advertised, { canWrite: false });
  expect(readOnly.supportedFeatureIds).toEqual(upstream.supportedFeatureIds);
  expect(readOnly.buildToolsUnavailableReason).toContain("read-only");

  const restricted = getHomuSetupSupport(advertised, {
    canWrite: true,
    canWriteAccess: false,
    canRunBuildTools: false,
  });
  expect(restricted.supportedFeatureIds.has("building-t3")).toBe(true);
  expect(restricted.unavailableFeatureReasons.get("connect-long-sessions")).toContain("access");
  expect(restricted.buildToolsUnavailableReason).toContain("cannot run build tools");
});

it("uses the tagged legacy HomuCode support and honors explicit capability denial", () => {
  const capabilities = { repositoryIdentity: true, statusLine: true };
  const old = getHomuSetupSupport({ serverVersion: "0.1.10-homu.31", capabilities });
  expect(old.buildToolsUnavailableReason).toContain("0.1.10-homu.31");
  const firstBuild = getHomuSetupSupport({ serverVersion: "0.1.10-homu.32", capabilities });
  expect(firstBuild.supportedFeatureIds.has("building-t3")).toBe(true);
  expect(firstBuild.unavailableFeatureReasons.get("reask-after-restart")).toContain("Update");

  const supported = getHomuSetupSupport({ serverVersion: "0.1.10-homu.98", capabilities });
  expect(supported.buildToolsUnavailableReason).toBeNull();
  expect(supported.supportedFeatureIds).toEqual(new Set(FEATURE_OFFERS.map((offer) => offer.id)));
  const denied = getHomuSetupSupport({
    serverVersion: "0.1.10-homu.98",
    capabilities: { ...capabilities, buildTools: false },
  });
  expect(denied.supportedFeatureIds.has("building-t3")).toBe(false);
  expect(denied.supportedFeatureIds.has("background-git")).toBe(true);
});

it("reports managed settings and Connect policy per offer while keeping local choices available", () => {
  const environment = {
    serverVersion: "0.1.10",
    capabilities: { repositoryIdentity: true, homuSetup: true, buildTools: true, statusLine: true },
  };
  const permissions = {
    managedPolicy: {
      organization: "Example Corp",
      lockedSettings: [
        "quickModelSelection.model",
        "bareStopWaitEnabled",
        "featureOffersSeen",
        "deviceNames",
      ],
      limits: { connect: false },
    },
  };
  const support = getHomuSetupSupport(environment, permissions);
  expect(support.unavailableFeatureReasons.get("quick-model")).toBe(
    "Example Corp manages this setting.",
  );
  expect(support.supportedFeatureIds.has("bare-stop-wait")).toBe(false);
  expect(support.unavailableFeatureReasons.get("connect-long-sessions")).toBe(
    "Example Corp's policy does not allow T3 Connect.",
  );
  expect(support.featureOffersSeenUnavailableReason).toBe("Example Corp manages this setting.");
  expect(support.supportedFeatureIds.has("settings-sync")).toBe(true);
  expect(support.supportedFeatureIds.has("building-t3")).toBe(true);
  expect(getHomuSettingUnavailableReason(environment, "deviceNames", permissions)).toBe(
    "Example Corp manages this setting.",
  );
});

it.each([
  ["0.1.10", undefined, false],
  ["0.1.10-homu.2", undefined, false],
  ["0.1.10-homu.3", undefined, true],
  ["0.1.10-homu.98", false, false],
  ["0.1.10-homu.99", undefined, false],
  ["0.1.10-homu.99", true, true],
])(
  "checks settings sync server support for %s with homuSetup %s",
  (serverVersion, homuSetup, supported) => {
    expect(
      supportsHomuSettingsSync({
        serverVersion,
        capabilities: {
          repositoryIdentity: true,
          ...(homuSetup === undefined ? {} : { homuSetup }),
        },
      }),
    ).toBe(supported);
  },
);

it("starts from another server's answers only for offers this server has not seen", () => {
  const done = {
    ...DEFAULT_SERVER_SETTINGS,
    featureOffersSeen: FEATURE_OFFERS.map((offer) => offer.id),
    applyModelChangeNow: true,
    statusLineEnabled: false,
    messageSentFromEnabled: false,
  };
  const fresh = {
    ...DEFAULT_SERVER_SETTINGS,
    featureOffersSeen: ["sent-from"],
    messageSentFromEnabled: true,
  };
  const prefilled = prefilledFeatureOffers(fresh, { settingsSyncEnabled: true }, [
    { label: "msi", settings: done },
  ]);
  expect(prefilled.sourceLabel).toBe("msi");
  expect(prefilled.selected.has("apply-model-change-now")).toBe(true);
  expect(prefilled.selected.has("status-line")).toBe(false);
  expect(prefilled.selected.has("sent-from")).toBe(true);
  expect(prefilled.selected.has("settings-sync")).toBe(true);
  expect(prefilledFeatureOffers(done, {}, [{ label: "fresh", settings: fresh }])).toEqual({
    selected: prefilledFeatureOffers(done, {}, []).selected,
    sourceLabel: null,
  });
});

it("sends a saved offline choice only for offers the reconnected server supports", () => {
  const settings = { ...DEFAULT_SERVER_SETTINGS, featureOffersSeen: ["previous-feature"] };
  const save = {
    selected: ["status-line"],
    offered: ["status-line", "background-git", "settings-sync"],
  };
  const homu = getHomuSetupSupport({
    serverVersion: "0.1.10-homu.98",
    capabilities: { repositoryIdentity: true, homuSetup: true, buildTools: true, statusLine: true },
  });
  expect(pendingFeatureOfferPatch(settings, homu, save)).toEqual({
    statusLineEnabled: true,
    backgroundGitEnabled: false,
    featureOffersSeen: ["previous-feature", "status-line", "background-git"],
  });
  const upstream = getHomuSetupSupport({
    serverVersion: "0.1.10",
    capabilities: { repositoryIdentity: true },
  });
  expect(pendingFeatureOfferPatch(settings, upstream, save)).toBeNull();
});
