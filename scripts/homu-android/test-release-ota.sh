#!/usr/bin/env bash
# Exercises publish-release-ota.sh without GitHub, Android tooling, or EAS.
set -euo pipefail
publisher="$(dirname "$(realpath "$0")")/publish-release-ota.sh"
root=$(mktemp -d)
trap 'rm -rf "$root"' EXIT
export trace="$root/trace" GITHUB_REPOSITORY=fixture/repo
mkdir -p "$root/bin" "$root/build/signing" "$root/build/artifacts"
cat > "$root/build/box-build.sh" <<'EOF'
set -euo pipefail
here=$(dirname "$0")
[[ $OTA_PLATFORM == android && $OTA_RUNTIME == runtime && $2 == development && $3 == HomuCode ]]
[[ $(<"$here/signing/expo-token") == fixture && -z ${EXPO_TOKEN:-} ]]
echo "$4" >> "$trace"
case $4 in
  latest) printf '%s\n' "$latest" > "$here/artifacts/latest-update.txt" ;;
  publish)
    [[ ${fail_publish:-0} == 0 ]]
    printf '[{"platform":"android","runtimeVersion":"%s","group":"group"}]\n' "${receipt:-runtime}" > "$here/artifacts/update.json" ;;
esac
EOF
printf '#!/usr/bin/env bash\necho "$order"\n' > "$root/bin/gh"
chmod +x "$root/bin/gh"
export PATH="$root/bin:$PATH"
old=$(printf 'a%.0s' {1..40})
run() {
  rm -f "$trace" "$root/build/artifacts/"*
  local status=0
  EXPO_TOKEN=${token-fixture} bash "$publisher" "$root/build" "$(printf 'b%.0s' {1..40})" runtime > "$root/log" 2>&1 || status=$?
  [[ ! -e $root/build/signing/expo-token ]]
  return "$status"
}
published=$'latest\npublish'
latest='' order='' run; [[ $(<"$trace") == "$published" ]]
latest=unknown order='' run; [[ $(<"$trace") == "$published" ]]
latest=$old order=ahead run; [[ $(<"$trace") == "$published" ]]
latest=$old order=behind run; [[ $(<"$trace") == latest ]]
latest=$old order=identical run; [[ $(<"$trace") == latest ]]
if latest='' fail_publish=1 run; then exit 1; fi
if latest='' receipt=other run; then exit 1; fi
if token='' latest='' run; then exit 1; fi
[[ ! -e $trace ]]
echo "Release OTA fixture published new commits, kept newer OTAs and failed on every unpublished update."
