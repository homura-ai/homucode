#!/usr/bin/env bash
# Publishes the OTA matching the APK that box-build.sh just built in BUILD_ROOT, from the release workflow.
# Usage: publish-release-ota.sh BUILD_ROOT COMMIT RUNTIME   (env: EXPO_TOKEN, GH_TOKEN, GITHUB_REPOSITORY, GITHUB_RUN_ATTEMPT)
set -euo pipefail
umask 077
build_root=${1:?build root required}; revision=${2:?commit required}; runtime=${3:?runtime required}
[[ -n ${EXPO_TOKEN:-} ]] || { echo "::error::EXPO_TOKEN is not set in the android-release environment"; exit 1; }
token_file="$build_root/signing/expo-token"
trap 'rm -f "$token_file"' EXIT
printf '%s' "$EXPO_TOKEN" > "$token_file"
unset EXPO_TOKEN

box() { OTA_PLATFORM=android OTA_RUNTIME="$runtime" bash "$build_root/box-build.sh" "$revision" development HomuCode "$1"; }

# Rerunning an old release must not move phones back to older code.
box latest
current=$(<"$build_root/artifacts/latest-update.txt")
order=
if [[ $current =~ ^[0-9a-f]{40}$ ]]; then
  order=$(gh api "repos/$GITHUB_REPOSITORY/compare/$current...$revision" --jq .status)
  if [[ $order == identical || $order == behind ]]; then
    echo "Runtime $runtime already has the OTA for $current."
    exit 0
  fi
fi
if [[ -n $current && $order != ahead && ${GITHUB_RUN_ATTEMPT:-1} -gt 1 ]]; then
  echo "::error::Cannot tell whether the existing OTA ($current) is newer than this rerun"
  exit 1
fi

box publish
jq -e --arg runtime "$runtime" \
  'any(.[]; .platform == "android" and .runtimeVersion == $runtime and ((.group // "") | length > 0))' \
  "$build_root/artifacts/update.json" >/dev/null ||
  { echo "::error::The published OTA receipt does not match runtime $runtime"; exit 1; }
echo "Published the OTA for $revision to runtime $runtime."
