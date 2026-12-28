#!/usr/bin/env bash
# Tests pairing, reconnection, sandbox grants and startup on a disposable emulator
# before signing and upload. The final smoke test installs the APK, starts its launcher
# activity and checks that the app is still running, in front, with no crash or
# ANR in the log. The package and activity are read from the APK itself.
#
#   fork-android-emulator-test.sh APK OUT_DIR
#
# OUT_DIR gets scenario.txt, logcat.txt, crash.txt and screen.png for the failure artifact.
# T3CODE_FORK_EMULATOR_SETTLE_SECONDS is how long the app must stay up (default 20).
#
# Needs: a booted emulator on adb, and ANDROID_HOME with build-tools.
set -euo pipefail

usage="usage: fork-android-emulator-test.sh APK OUT_DIR"
apk=${1:?$usage}
out=${2:?$usage}
settle=${T3CODE_FORK_EMULATOR_SETTLE_SECONDS:-20}
[ -f "$apk" ] || { echo "::error::fork-android-emulator-test: no APK at $apk"; exit 1; }
mkdir -p "$out"

build_tools=$(find "$ANDROID_HOME/build-tools" -mindepth 1 -maxdepth 1 | sort -V | tail -n 1)
badging=$("$build_tools/aapt2" dump badging "$apk")
package=$(sed -n "s/^package: name='\([^']*\)'.*/\1/p" <<<"$badging")
activity=$(sed -n "s/^launchable-activity: name='\([^']*\)'.*/\1/p" <<<"$badging" | head -n 1)
[ -n "$package" ] && [ -n "$activity" ] ||
  { echo "::error::fork-android-emulator-test: no package or launcher activity in $apk"; exit 1; }
echo "fork-android-emulator-test: $package/$activity"

failed=0
fail() {
  echo "::error::fork-android-emulator-test: $*"
  failed=1
}

adb wait-for-device
# The log needs a sign-in, an annotation does not: name the step that failed there.
node scripts/scenarios/android-release.ts "$(adb get-serialno)" "$apk" --screenshots "$out" 2>&1 |
  tee "$out/scenario.txt" || {
  reason=$(sed -n 's/.*ERROR ([^)]*): //p' "$out/scenario.txt" | head -n 1)
  fail "${reason:-the scenario stopped without a reason (scenario.txt)}"
  exit 1
}

# The scenario removed its installation. Check another fresh launch for crashes and ANRs.
# -g grants runtime permissions, so no permission dialog stands in front of the app.
adb install -r -g "$apk"
adb logcat -c
adb logcat -b crash -c || true

start=$(adb shell am start -W -n "$package/$activity" 2>&1) || true
echo "$start"
grep -q "Status: ok" <<<"$start" || fail "the launcher activity did not start"

sleep "$settle"

adb shell pidof "$package" >/dev/null || fail "$package is not running ${settle}s after launch"
adb shell dumpsys activity activities | grep -E "mResumedActivity|topResumedActivity" | grep -q "$package/" ||
  fail "$package is not in front ${settle}s after launch"

adb logcat -d >"$out/logcat.txt" || true
adb logcat -d -b crash >"$out/crash.txt" || true
grep -q -- "$package" "$out/crash.txt" && fail "$package crashed (crash.txt)"
grep -q -- "ANR in $package" "$out/logcat.txt" && fail "$package stopped responding (logcat.txt)"
# adb can exit successfully with an Android graphics assertion in place of a PNG.
adb exec-out screencap -p >"$out/screen.png" &&
  [ "$(od -An -N8 -tx1 "$out/screen.png" | tr -d ' \n')" = 89504e470d0a1a0a ] ||
  fail "Android could not capture the app screen (screen.png)"

if [ "$failed" = 0 ]; then
  echo "fork-android-emulator-test: $package started and ran ${settle}s with no crash or ANR"
fi
exit "$failed"
