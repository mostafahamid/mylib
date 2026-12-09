#!/usr/bin/env bash
# Builds a signed APK that bundles ../site as assets.
# Needs: Android SDK (build-tools + a platform) and Android Studio's bundled JDK.
set -euo pipefail
cd "$(dirname "$0")"
ROOT="$(cd .. && pwd)"

SDK="${LOCALAPPDATA:-$HOME/AppData/Local}/Android/Sdk"
BT="$SDK/build-tools/36.0.0"
PLATFORM_JAR="$(ls -d "$SDK"/platforms/android-*/android.jar 2>/dev/null | tail -1)"
JBR="C:/Program Files/Android/Android Studio/jbr"

pick() { for c in "$@"; do [ -f "$c" ] && { echo "$c"; return 0; }; done; return 1; }

AAPT2="$(pick "$BT/aapt2.exe" "$BT/aapt2")" || { echo "!! aapt2 not found in $BT"; exit 1; }
ZIPALIGN="$(pick "$BT/zipalign.exe" "$BT/zipalign")" || { echo "!! zipalign not found"; exit 1; }
D8_JAR="$(pick "$BT/lib/d8.jar")" || { echo "!! $BT/lib/d8.jar not found"; exit 1; }
SIGNER_JAR="$(pick "$BT/lib/apksigner.jar")" || { echo "!! $BT/lib/apksigner.jar not found"; exit 1; }
JAVA="$(pick "$JBR/bin/java.exe" "$(command -v java)")"
JAVAC="$(pick "$JBR/bin/javac.exe" "$(command -v javac)")"
JARX="$(pick "$JBR/bin/jar.exe" "$(command -v jar)")"
KEYTOOL="$(pick "$JBR/bin/keytool.exe" "$(command -v keytool)")"

[ -f "$PLATFORM_JAR" ] || { echo "!! android.jar not found under $SDK/platforms"; exit 1; }
[ -f "$ROOT/site/index.html" ] || { echo "!! site/ is missing - run: bun build_site.js"; exit 1; }

echo "platform : $PLATFORM_JAR"
echo "java     : $JAVA"
echo "assets   : $ROOT/site"

rm -rf build
mkdir -p build/res build/gen build/classes build/dex

echo "[1/7] compiling resources"
"$AAPT2" compile --dir res -o build/res.zip

echo "[2/7] linking resources + assets"
"$AAPT2" link \
  -o build/base.apk \
  -I "$PLATFORM_JAR" \
  --manifest AndroidManifest.xml \
  --java build/gen \
  -A "$ROOT/site" \
  --min-sdk-version 24 \
  --target-sdk-version 36 \
  build/res.zip

echo "[3/7] compiling java"
"$JAVAC" -nowarn -source 8 -target 8 \
  -bootclasspath "$PLATFORM_JAR" \
  -classpath "$PLATFORM_JAR" \
  -d build/classes \
  $(find java build/gen -name '*.java')

echo "[4/7] dexing"
"$JAVA" -cp "$D8_JAR" com.android.tools.r8.D8 \
  --lib "$PLATFORM_JAR" --min-api 24 --output build/dex \
  $(find build/classes -name '*.class')

echo "[5/7] packing classes.dex into the apk"
cp build/base.apk build/unsigned.apk
"$JARX" uf build/unsigned.apk -C build/dex classes.dex

echo "[6/7] aligning"
"$ZIPALIGN" -f -p 4 build/unsigned.apk build/aligned.apk

if [ ! -f library.keystore ]; then
  echo "[6.5/7] creating keystore (android/android)"
  "$KEYTOOL" -genkeypair -keystore library.keystore \
    -storepass android -keypass android -alias library \
    -keyalg RSA -keysize 2048 -validity 10000 \
    -dname "CN=My Library, OU=Personal, O=Personal, L=NA, ST=NA, C=IR" >/dev/null 2>&1
fi

echo "[7/7] signing"
OUT="$ROOT/MyLibrary.apk"
"$JAVA" -jar "$SIGNER_JAR" sign \
  --ks library.keystore --ks-pass pass:android --key-pass pass:android \
  --ks-key-alias library \
  --out "$OUT" build/aligned.apk

echo
echo "APK: $OUT ($(du -h "$OUT" | cut -f1))"
echo "install: adb install -r \"$OUT\""
