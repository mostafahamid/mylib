#!/usr/bin/env bash
# Refresh sources, metadata, and deploy. Schedule with cron/Task Scheduler.
set -euo pipefail
cd "$(dirname "$0")"

echo "== scrape sources =="
bun scrape_zardfilm.js || true
bun scrape_f2mland.js || true

echo "== quick update (new titles + dub/imdb tags) =="
bun refresh_f2mland.js || true

echo "== tmdb enrich (incremental) =="
TMDB_KEY="${TMDB_KEY:-}" TMDB_PROXY="${TMDB_PROXY:-http://127.0.0.1:10808}" bun enrich_tmdb.js || true
TMDB_KEY="${TMDB_KEY:-}" TMDB_PROXY="${TMDB_PROXY:-http://127.0.0.1:10808}" bun backfill_region.js || true
TMDB_KEY="${TMDB_KEY:-}" TMDB_PROXY="${TMDB_PROXY:-http://127.0.0.1:10808}" bun enrich_trending.js || true

echo "== rebuild site =="
bun build_site.js
if [ "${BUILD_APK:-0}" = "1" ]; then
  echo "== rebuild apk =="
  bash android/build.sh
fi

echo "== deploy =="
wrangler pages deploy site --project-name mylib-site

echo "== done =="
