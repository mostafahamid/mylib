#!/usr/bin/env bash
# Rebuild everything in one go:
#   1. site data (index + shards) and the fresh upload zip
#   2. the android app (MyLibrary.apk)
# Usage: bash rebuild.sh
set -euo pipefail
cd "$(dirname "$0")"

echo "== 1/2  site data + site-upload.zip =="
bun build_site.js

echo
echo "== 2/2  android app =="
bash android/build.sh

echo
echo "== result =="
ls -lh site-upload.zip MyLibrary.apk
