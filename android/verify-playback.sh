#!/usr/bin/env bash
set -eu
cd "$(dirname "$0")"
report() {
  adb logcat -d -s MyLibProof:I -v raw | sed '/^--------- beginning of/d; s/^/::notice::/'
  # Surface test locations without exposing media URLs from exceptions.
  python3 - <<'PY'
import pathlib, re, xml.etree.ElementTree as ET
for report in pathlib.Path("app/build/outputs/androidTest-results/connected").rglob("TEST-*.xml"):
    for test in ET.parse(report).iter("testcase"):
        for failure in test.findall("failure"):
            trace = (failure.get("message") or "") + "\n" + (failure.text or "")
            errors = re.findall(r'[\w.]+(?:Error|Exception|Failure)\b', trace)
            frames = re.findall(r'\w+\.(?:java|kt):\d+', trace)
            locations = [f for f in frames if "Test.kt:" in f] + frames[:3]
            print(f"::error::{test.get('name')} {errors[:2]} {locations[:6]}")
PY
}
trap report EXIT
./gradlew connectedDebugAndroidTest
