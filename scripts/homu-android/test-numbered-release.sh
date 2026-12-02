#!/usr/bin/env bash
set -euo pipefail
runner="$(dirname "$(realpath "$0")")/publish-numbered-release.sh"
root=$(mktemp -d)
trap 'rm -rf "$root"' EXIT
export XDG_STATE_HOME="$root/state" HOMUCODE_ANDROID_ENV="$root/env" trace="$root/trace" fake_release="$root/release.json" fake_manifest="$root/manifest.json"
mkdir -p "$root/repo/scripts/homu-android" "$root/bin"
git init -qb main "$root/repo"
git -C "$root/repo" remote add origin "$root/repo"
cat > "$root/repo/scripts/homu-android/build.sh" <<'EOF'
[[ $MODE == ota && $VARIANT == development && $HOMUCODE_REPO ]]
printf '%s %s %s %s\n' "$OTA_PLATFORM" "$OTA_RUNTIME" "$APP_NAME" "$1" >> "$trace"
[[ ${FAIL_IOS:-0} == 0 || $OTA_PLATFORM == android ]]
EOF
echo T3CODE_MOBILE_UPDATES_CHANNEL=homucode > "$root/repo/scripts/homu-android/public.env"
git -C "$root/repo" add .
git -C "$root/repo" -c user.name=fixture -c user.email=fixture@example.test commit -qm fixture
revision=$(git -C "$root/repo" rev-parse HEAD)
tag=v0.0.0-rc.2.123
git -C "$root/repo" tag "$tag"
printf 'T3CODE_EAS_PROJECT_ID=fixture-id\nT3CODE_EAS_OWNER=fixture-owner\n' > "$HOMUCODE_ANDROID_ENV"
printf '{"tag_name":"%s","assets":[]}' "$tag" > "$fake_release"
jq -n --arg commit "$revision" '{commit:$commit,project:{id:"fixture-id",owner:"fixture-owner"},channel:"homucode",runtimes:{android:"android-runtime",ios:"ios-runtime"}}' > "$fake_manifest"
cat > "$root/bin/gh" <<'EOF'
#!/usr/bin/env bash
case $1 in
api) cat "$fake_release" ;;
release) cp "$fake_manifest" "${@: -1}" ;;
*) exit 1 ;;
esac
EOF
chmod +x "$root/bin/gh"
export PATH="$root/bin:$PATH"
bash "$runner" "$root/repo"
[[ ! -f $trace ]]
printf '{"tag_name":"%s","assets":[{"name":"mobile-update-runtimes.json","state":"uploaded"}]}' "$tag" > "$fake_release"
cp "$fake_manifest" "$root/valid.json"
jq '.runtimes.ios="bad runtime"' "$root/valid.json" > "$fake_manifest"
if bash "$runner" "$root/repo"; then exit 1; fi
[[ ! -f $trace ]]
cp "$root/valid.json" "$fake_manifest"
if FAIL_IOS=1 bash "$runner" "$root/repo"; then exit 1; fi
[[ $(wc -l < "$trace") == 2 ]]
bash "$runner" "$root/repo"
bash "$runner" "$root/repo"
[[ $(wc -l < "$trace") == 3 ]]
[[ $(head -1 "$trace") == "android android-runtime HomuCode $revision" ]]
[[ $(tail -1 "$trace") == "ios ios-runtime HomuCode Dev $revision" ]]
echo "Release OTA fixture skipped releases without metadata, rejected an invalid runtime and retried only the failed platform."
