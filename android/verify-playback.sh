#!/usr/bin/env bash
set -eu
cd "$(dirname "$0")"
report() {
  adb logcat -d -s MyLibProof:I -v raw | sed "s/^/::notice::/"
  # Surface test locations without exposing media URLs from exceptions.
  python3 - <<'PY'
import pathlib, re, xml.etree.ElementTree as ET
for report in pathlib.Path("app/build/outputs/androidTest-results/connected").rglob("TEST-*.xml"):
    for test in ET.parse(report).iter("testcase"):
        for failure in test.findall("failure"):
            positions = re.findall(r'\w+Test.kt:\d+', failure.text or '')
            print(f"::error::{test.get('name')} {failure.get('type')} {positions[:2]}")
PY
}
trap report EXIT
./gradlew connectedDebugAndroidTest
