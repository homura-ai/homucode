#!/usr/bin/env bash
# Exercises publish-release-ota.sh without GitHub, Android tooling, or EAS.
set -euo pipefail
publisher="$(dirname "$(realpath "$0")")/publish-release-ota.sh"
root=$(mktemp -d)
trap 'rm -rf "$root"' EXIT
export trace="$root/trace" GITHUB_REPOSITORY=fixture/repo GITHUB_RUN_ATTEMPT=1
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
printf '#!/usr/bin/env bash\necho "$compared"\n' > "$root/bin/gh"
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
latest='' compared='' run; [[ $(<"$trace") == "$published" ]]
latest=unknown compared='' run; [[ $(<"$trace") == "$published" ]]
latest=$old compared=ahead run; [[ $(<"$trace") == "$published" ]]
latest=$old compared=behind run; [[ $(<"$trace") == latest ]]
latest=$old compared=identical run; [[ $(<"$trace") == latest ]]
for current in unknown rollback "$old"; do
  if GITHUB_RUN_ATTEMPT=2 latest=$current compared=diverged run; then exit 1; fi
  [[ $(<"$trace") == latest ]]
done
GITHUB_RUN_ATTEMPT=2 latest='' compared='' run; [[ $(<"$trace") == "$published" ]]
GITHUB_RUN_ATTEMPT=2 latest=$old compared=ahead run; [[ $(<"$trace") == "$published" ]]
if latest='' fail_publish=1 run; then exit 1; fi
if latest='' receipt=other run; then exit 1; fi
if token='' latest='' run; then exit 1; fi
[[ ! -e $trace ]]
echo "Release OTA fixture published new commits, kept newer OTAs and failed on every unpublished update."
