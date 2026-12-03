import { describe, expect, it, vi } from "vite-plus/test";

import { nativeUpdateNoticeFor, type LatestRelease } from "./native-update-notice";

vi.mock("expo-application", () => ({ nativeBuildVersion: null }));
vi.mock("expo-updates", () => ({ isEnabled: true, runtimeVersion: null }));
vi.mock("react-native", () => ({
  AppState: { currentState: "active", addEventListener: vi.fn(() => ({ remove: vi.fn() })) },
  Linking: { openURL: vi.fn() },
  Platform: { OS: "android" },
}));

const apkUrl =
  "https://github.com/homura-ai/homucode/releases/download/v0.0.0-rc.2.182/HomuCode-0.0.0-rc.2.182-android.apk";

const release: LatestRelease = {
  tag_name: "v0.0.0-rc.2.182",
  published_at: "2026-12-04T10:20:00Z",
  assets: [
    { name: "mobile-update-runtimes.json", browser_download_url: "https://example.invalid/m.json" },
    { name: "HomuCode-0.0.0-rc.2.182-android.apk", browser_download_url: apkUrl },
  ],
};

describe("nativeUpdateNoticeFor", () => {
  it.each([
    ["the release has a new runtime after this build", "new", "26120304", release, true],
    ["the runtime matches", "same", "26120304", release, false],
    ["this build is newer than the release", "new", "26120411", release, false],
    ["this build is from the release's hour", "new", "26120410", release, false],
    ["the build number is not a build hour", "new", null, release, false],
    ["the release has no APK", "new", "26120304", { ...release, assets: [] }, false],
  ] as const)("when %s", (_case, releaseRuntime, installedBuild, latest, expected) => {
    const notice = nativeUpdateNoticeFor({
      release: latest,
      releaseRuntime,
      installedRuntime: "same",
      installedBuild,
    });
    expect(notice).toEqual(expected ? { tag: "v0.0.0-rc.2.182", downloadUrl: apkUrl } : null);
  });
});
