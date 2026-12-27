import * as Application from "expo-application";
import * as Updates from "expo-updates";
// Metro namespace imports evaluate unrelated React Native getters, including unavailable native modules.
import { AppState, Platform } from "react-native";
import { msg } from "gt-react-native";

import { m } from "../../i18n/messages";
import { tryOpenExternalUrl } from "../../lib/openExternalUrl";
import { isAppUpdateCheckAvailable } from "./app-updates";

// GitHub's "latest" release skips releases that lack a desktop platform, so look through recent ones.
const RELEASES_URL = "https://api.github.com/repos/homura-ai/homucode/releases?per_page=20";
const RUNTIMES_ASSET = "mobile-update-runtimes.json";
const RECHECK_AFTER_MS = 15 * 60 * 1000;

export interface ReleaseAsset {
  readonly name: string;
  readonly browser_download_url: string;
}

export interface AndroidRelease {
  readonly tag_name: string;
  readonly published_at: string | null;
  readonly assets: ReadonlyArray<ReleaseAsset>;
}

export interface NativeUpdateNotice {
  readonly tag: string;
  readonly downloadUrl: string;
}

/** Release builds set versionCode to the UTC build hour as yymmddHH (scripts/homu-android/box-build.sh). */
function buildHourOf(date: Date): number {
  const pad = (value: number) => String(value).padStart(2, "0");
  return Number(
    `${pad(date.getUTCFullYear() % 100)}${pad(date.getUTCMonth() + 1)}${pad(date.getUTCDate())}${pad(date.getUTCHours())}`,
  );
}

/**
 * A notice is due when the newest Android release ships a different native runtime than the installed
 * app and was published after the app was built, so its OTA updates no longer reach this install.
 */
export function nativeUpdateNoticeFor(input: {
  readonly release: AndroidRelease;
  readonly releaseRuntime: string | undefined;
  readonly installedRuntime: string | null;
  readonly installedBuild: string | null;
}): NativeUpdateNotice | null {
  const { release, releaseRuntime, installedRuntime, installedBuild } = input;
  if (!releaseRuntime || !installedRuntime || releaseRuntime === installedRuntime) return null;
  const buildHour = Number(installedBuild);
  if (!release.published_at || !Number.isInteger(buildHour) || buildHour <= 0) return null;
  if (buildHourOf(new Date(release.published_at)) <= buildHour) return null;
  const apk = release.assets.find((asset) => asset.name.endsWith("-android.apk"));
  if (!apk) return null;
  return { tag: release.tag_name, downloadUrl: apk.browser_download_url };
}

/** GitHub lists releases newest first. */
export function newestAndroidRelease(releases: ReadonlyArray<AndroidRelease>) {
  for (const release of releases) {
    const manifest = release.assets.find((asset) => asset.name === RUNTIMES_ASSET);
    if (manifest) return { release, manifest };
  }
  return null;
}

async function fetchJson(url: string): Promise<unknown> {
  const response = await fetch(url, { headers: { Accept: "application/json" } });
  if (!response.ok) throw new Error(`GET ${url} failed with ${response.status}`);
  return response.json();
}

async function checkNativeUpdate(): Promise<NativeUpdateNotice | null> {
  if (Platform.OS !== "android" || !isAppUpdateCheckAvailable()) return null;
  const newest = newestAndroidRelease(
    (await fetchJson(RELEASES_URL)) as ReadonlyArray<AndroidRelease>,
  );
  if (!newest) return null;
  const { release, manifest } = newest;
  const runtimes = (await fetchJson(manifest.browser_download_url)) as {
    readonly runtimes?: { readonly android?: unknown };
  };
  const releaseRuntime = runtimes.runtimes?.android;
  return nativeUpdateNoticeFor({
    release,
    releaseRuntime: typeof releaseRuntime === "string" ? releaseRuntime : undefined,
    installedRuntime: Updates.runtimeVersion,
    installedBuild: Application.nativeBuildVersion,
  });
}

let currentNotice: NativeUpdateNotice | null = null;
const listeners = new Set<(notice: NativeUpdateNotice | null) => void>();

export function getNativeUpdateNotice(): NativeUpdateNotice | null {
  return currentNotice;
}

export function subscribeNativeUpdateNotice(
  listener: (notice: NativeUpdateNotice | null) => void,
): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function openNativeUpdateDownload(notice: NativeUpdateNotice): void {
  void tryOpenExternalUrl(notice.downloadUrl);
}

async function promptNativeUpdate(notice: NativeUpdateNotice): Promise<void> {
  const Dialog = await import("../../components/ui/Dialog");
  Dialog.alert(
    m(msg("New app install needed")),
    m(
      msg`HomuCode ${{ tag: notice.tag }} needs a newer app build. Updates no longer reach this install until you install the new APK.`,
    ),
    [
      { style: "cancel", text: m(msg("Later")) },
      { onPress: () => openNativeUpdateDownload(notice), text: m(msg("Download APK")) },
    ],
    { cancelable: true },
  );
}

const promptedTags = new Set<string>();

async function refreshNativeUpdateNotice(): Promise<void> {
  let notice: NativeUpdateNotice | null;
  try {
    notice = await checkNativeUpdate();
  } catch {
    // Offline or rate-limited: keep showing the last confirmed notice.
    return;
  }
  currentNotice = notice;
  for (const listener of Array.from(listeners)) listener(notice);
  // One prompt per release per app run; Settings → About keeps showing it afterwards.
  if (notice && !promptedTags.has(notice.tag)) {
    promptedTags.add(notice.tag);
    await promptNativeUpdate(notice);
  }
}

/** Checks at launch, then again when the app returns from a long stay in the background. */
export function installNativeUpdateChecks(): () => void {
  if (Platform.OS !== "android" || !isAppUpdateCheckAvailable()) return () => undefined;
  void refreshNativeUpdateNotice();
  let backgroundedAtMs: number | null = null;
  const subscription = AppState.addEventListener("change", (state) => {
    if (state === "background") {
      backgroundedAtMs = Date.now();
      return;
    }
    if (state !== "active") return;
    const due = backgroundedAtMs !== null && Date.now() - backgroundedAtMs >= RECHECK_AFTER_MS;
    backgroundedAtMs = null;
    if (due) void refreshNativeUpdateNotice();
  });
  return () => subscription.remove();
}
