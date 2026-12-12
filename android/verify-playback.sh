#!/usr/bin/env bash
set -eu
cd "$(dirname "$0")"
trap 'adb logcat -d -s MyLibProof:I -v raw | sed "s/^/::notice::/"' EXIT
./gradlew connectedDebugAndroidTest
