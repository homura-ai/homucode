#!/usr/bin/env bash
# Prepares the source, builds or signs an APK, or publishes an OTA from the prepared source.
# Usage: box-build.sh COMMIT VARIANT APP_NAME [apk|assemble|sign|ota|latest|publish]
set -euo pipefail
build_root=$(cd "$(dirname "$0")" && pwd)
revision=${1:?full commit required}; variant=${2:?variant required}; app_name=${3:?app name required}; mode=${4:-apk}
[[ "$revision" =~ ^[0-9a-f]{40}$ ]]
platform=${OTA_PLATFORM:-android}; pin=${OTA_RUNTIME:-}
[[ $platform == android || ( $platform == ios && ( $mode == ota || $mode == latest || $mode == publish ) ) ]]
[[ -z $pin || ( ( $mode == ota || $mode == latest || $mode == publish ) && $pin =~ ^[[:alnum:]_.-]+$ ) ]]
export PATH="$build_root/node-v26.13.1-linux-x64/bin:$build_root/tools/bin:$PATH"
export JAVA_HOME=/usr/lib/jvm/java-17-openjdk-amd64 ANDROID_HOME="$build_root/android-sdk" ANDROID_SDK_ROOT="$build_root/android-sdk"
export CI=1 EXPO_NO_TELEMETRY=1 EXPO_NO_GIT_STATUS=1 EXPO_NO_TYPESCRIPT_SETUP=1 NODE_OPTIONS=--max-old-space-size=6144
sign_apk() {
  local tools apk runtime
  tools=$(find "$ANDROID_HOME/build-tools" -mindepth 1 -maxdepth 1 -type d | sort -V | tail -1)
  apk="$build_root/artifacts/app.apk"
  "$tools/apksigner" sign --ks "$build_root/signing/t3-preview.p12" --ks-key-alias t3-preview --ks-pass "file:$build_root/signing/store-password" --out "$apk" "$build_root/src/apps/mobile/android/app/build/outputs/apk/release/app-release.apk"
  "$tools/apksigner" verify --print-certs "$apk" > "$apk.signing.txt"
  "$tools/zipalign" -c -P 16 4 "$apk"
  "$tools/aapt2" dump badging "$apk" > "$apk.badging.txt"
  unzip -l "$apk" assets/index.android.bundle > /dev/null  # fails if the JS bundle is missing
  if grep -q T3CODE_EAS_PROJECT_ID "$build_root/src/apps/mobile/app.config.ts"; then
    runtime=$(python3 -c 'import json,sys; print(json.load(open(sys.argv[1]))["runtimeVersion"])' "$build_root/artifacts/runtime-version.json")
    python3 "$build_root/verify-apk-updates.py" "$tools/aapt2" "$apk" \
      "$build_root/public.env" "$runtime"
  fi
  (cd "$build_root/artifacts" && sha256sum app.apk > app.apk.sha256)
  echo "BUILT $revision $variant"
}
if [[ $mode == sign ]]; then
  sign_apk
  exit 0
fi
if [[ $mode == latest || $mode == publish ]]; then
  cd "$build_root/src/apps/mobile"
  channel=$(python3 - "$build_root/artifacts/config.json" <<'PY'
import json,sys
updates = json.load(open(sys.argv[1])).get("updates", {})
channel = updates.get("requestHeaders", {}).get("expo-channel-name")
if not updates.get("enabled") or not channel:
    sys.exit("OTA requires enabled updates and a configured channel.")
print(channel)
PY
)
  token=$(cat "$build_root/signing/expo-token")
  if [[ -z $token ]]; then
    echo "Expo token file is empty." >&2
    exit 1
  fi
  export EXPO_TOKEN=$token EAS_NO_VCS=1 EAS_PROJECT_ROOT=$PWD
  eas=(pnpm dlx eas-cli@27.10.0)
  if [[ $mode == latest ]]; then
    branch=$("${eas[@]}" channel:view "$channel" --json | jq -er '.currentPage.updateBranches | select(length == 1) | .[0].name')
    group=$("${eas[@]}" update:list --branch "$branch" --platform "$platform" --runtime-version "$pin" --limit 1 --json \
      | jq -er '.currentPage | if length == 0 then "" else .[0].group end')
    latest="$build_root/artifacts/latest-update.txt"
    if [[ -n $group ]]; then
      "${eas[@]}" update:view "$group" --json \
        | jq -er --arg platform "$platform" --arg runtime "$pin" '
            first(.[] | select(.platform == $platform and .runtimeVersion == $runtime))
            | if .isRollBackToEmbedded then "rollback"
              elif ((.message // "") | length == 40 and test("^[0-9a-f]{40}$")) then .message
              else "unknown"
              end
          ' > "$latest"
    else
      : > "$latest"
    fi
  else
    set -a
    source ../../.env
    set +a
    "${eas[@]}" env:exec development 'pnpm exec expo config --type public --json' --non-interactive \
      | jq -e --slurpfile expected "$build_root/artifacts/config.json" '
          def ota_config: {version, owner, project: .extra.eas.projectId, updates, runtimeVersion};
          ota_config == ($expected[0] | ota_config)
        ' >/dev/null
    "${eas[@]}" update --platform "$platform" --channel "$channel" --environment development \
      --message "$revision" --non-interactive --json > "$build_root/artifacts/update.json"
  fi
  exit 0
fi
[[ $mode == apk || $mode == assemble || $mode == ota ]]
mkdir -p "$build_root/src" "$build_root/artifacts"
cd "$build_root/src"
tar -xzf "$build_root/source-$revision.tar.gz"
{ cat "$build_root/public.env"; echo "APP_VARIANT=$variant"; } > .env
if ! grep -q T3CODE_EAS_PROJECT_ID apps/mobile/app.config.ts; then  # ref predates HomuCode's EAS project
  [[ $mode != ota ]]; echo "T3CODE_MOBILE_UPDATES_ENABLED=0" >> .env
fi
python3 - "$app_name" <<'PY'
import json,pathlib,re,sys
p=pathlib.Path('apps/mobile/app.config.ts')
s,n=re.subn(r'appName: "(?:T3 Code|Homu ?Code)[^"]*"', lambda _: "appName: " + json.dumps(sys.argv[1]), p.read_text())
assert n==3, n
p.write_text(s)
PY
pnpm install --frozen-lockfile --filter=@t3tools/mobile...
node "$build_root/link-widget-deps.cjs"
cd apps/mobile
# Fingerprint before prebuild and pin it: Gradle's own fingerprint also hashes the generated android/.
if [[ -n $pin ]]; then
  runtime=$pin
  printf '{"runtimeVersion":"%s"}\n' "$runtime" > "$build_root/artifacts/runtime-version.json"
else
  runtime=$(pnpm exec expo-updates runtimeversion:resolve --platform "$platform" | tee "$build_root/artifacts/runtime-version.json" | python3 -c 'import json,sys; print(json.load(sys.stdin)["runtimeVersion"])')
fi
echo "T3CODE_MOBILE_RUNTIME_VERSION=$runtime" >> ../../.env
# Pin compatibility before setting the release label, since fingerprint.config.js hashes the major version.
if [[ -n ${HOMUCODE_RELEASE_VERSION:-} ]]; then
  echo "T3CODE_MOBILE_VERSION=$HOMUCODE_RELEASE_VERSION" >> ../../.env
fi
pnpm exec expo config --type public --json > "$build_root/artifacts/config.json"
if [[ $mode == ota ]]; then exit 0; fi
pnpm exec expo prebuild --clean --platform android --no-install
python3 - "$(date -u +%y%m%d%H)" <<'PY'
import pathlib,re,sys
p=pathlib.Path('android/app/build.gradle')
s,n=re.subn(r'versionCode \d+','versionCode '+sys.argv[1],p.read_text()); assert n==1
s=s.replace('react {','react {\n    extraPackagerArgs = ["--max-workers", "2"]',1)
p.write_text(s)
PY
cd android
./gradlew :app:assembleRelease --no-daemon --max-workers=4 -PreactNativeArchitectures=arm64-v8a,x86_64
if [[ $mode == apk ]]; then sign_apk; fi
