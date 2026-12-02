#!/usr/bin/env bash
set -euo pipefail
umask 077
repo=${1:?HomuCode checkout required}
state=${XDG_STATE_HOME:-$HOME/.local/state}/homucode/release-ota
mkdir -p "$state"
exec 9>"$state/lock"
flock -n 9 || exit 0

release=$(gh api repos/homura-ai/homucode/releases/latest)
tag=$(jq -er '.tag_name' <<< "$release")
[[ $tag =~ ^v0\.0\.0-rc\.[0-9]+\.[0-9]+$ ]] || exit 0
jq -e 'any(.assets[]; .name == "mobile-update-runtimes.json" and .state == "uploaded")' <<< "$release" >/dev/null || exit 0
receipts="$state/$tag"
if [[ -f $receipts/android && -f $receipts/ios ]]; then exit 0; fi

tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
manifest="$tmp/mobile-update-runtimes.json"
gh release download "$tag" --repo homura-ai/homucode --pattern mobile-update-runtimes.json --output "$manifest"
revision=$(jq -er '.commit | select(test("^[0-9a-f]{40}$"))' "$manifest")
git -C "$repo" fetch --quiet --no-tags origin \
  refs/heads/main:refs/remotes/origin/main "refs/tags/$tag:refs/tags/$tag"
[[ $(git -C "$repo" rev-parse "$tag^{commit}") == "$revision" ]]
git -C "$repo" merge-base --is-ancestor "$revision" origin/main
git -C "$repo" archive "$revision" scripts/homu-android | tar -xf - -C "$tmp"
scripts="$tmp/scripts/homu-android"

eas_env=${HOMUCODE_ANDROID_ENV:-${XDG_CONFIG_HOME:-$HOME/.config}/homucode/android.env}
[[ $(sed -n 's/^T3CODE_EAS_PROJECT_ID=//p' "$eas_env") == "$(jq -er '.project.id' "$manifest")" ]]
[[ $(sed -n 's/^T3CODE_EAS_OWNER=//p' "$eas_env") == "$(jq -er '.project.owner' "$manifest")" ]]
[[ $(sed -n 's/^T3CODE_MOBILE_UPDATES_CHANNEL=//p' "$scripts/public.env") == "$(jq -er '.channel' "$manifest")" ]]
jq -e '[.runtimes.android, .runtimes.ios] | all(test("^[a-zA-Z0-9_.-]+$"))' "$manifest" >/dev/null
mkdir -p "$receipts"
status=0
for platform in android ios; do
  [[ -f $receipts/$platform ]] && continue
  runtime=$(jq -er --arg platform "$platform" '.runtimes[$platform]' "$manifest")
  name=HomuCode
  if [[ $platform == ios ]]; then name="HomuCode Dev"; fi
  if MODE=ota VARIANT=development APP_NAME="$name" OTA_PLATFORM="$platform" OTA_RUNTIME="$runtime" \
    HOMUCODE_REPO="$repo" bash "$scripts/build.sh" "$revision"; then
    printf '%s %s\n' "$revision" "$runtime" > "$receipts/$platform.tmp"
    mv "$receipts/$platform.tmp" "$receipts/$platform"
  else
    status=1
  fi
done
exit "$status"
