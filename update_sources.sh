#!/usr/bin/env bash
# Refresh sources, metadata, and deploy. Schedule with cron/Task Scheduler.
#   QUICK=1     skip the slow full sitemap crawl (daily runs)
#   NO_DEPLOY=1 build only, do not publish (local test)
#   BUILD_APK=1 also rebuild the APK
set -euo pipefail
cd "$(dirname "$0")"

QUICK="${QUICK:-0}"
if [ -f .pause-zardfilm ]; then
  export PAUSE_ZARDFILM=1
  echo "Zardfilm is paused; keeping stored posts and artwork"
fi

if [ "$QUICK" = "1" ]; then
  echo "== full scrape skipped (QUICK=1) =="
else
  echo "== scrape sources =="
  if [ "${PAUSE_ZARDFILM:-0}" != 1 ]; then bun scrape_zardfilm.js || true; fi
  bun scrape_f2mland.js || true
fi

if [ "${PAUSE_ZARDFILM:-0}" != 1 ]; then
  echo "== quick check: new zardfilm posts =="
  bun refresh_zardfilm.js || true
  echo "== repair old zardfilm pages (episode/quality structure) =="
  bun repair_zardfilm.js || true
fi

echo "== quick update (new titles + dub/hardsub/imdb tags) =="
bun refresh_f2mland.js || true

echo "== quick update: f2mreel titles/series not in f2mland =="
bun refresh_f2mreel.js || true
node reel_restore.mjs || echo "Keeping previously verified archive pages"

echo "== covers for titles TMDB does not have =="
POSTER_FETCH_MAX="${POSTER_FETCH_MAX:-200}" bun enrich_posters.js || true

echo "== tmdb enrich (incremental) =="
TMDB_KEY="${TMDB_KEY:-}" TMDB_PROXY="${TMDB_PROXY-http://127.0.0.1:10808}" bun enrich_tmdb.js || true
TMDB_KEY="${TMDB_KEY:-}" TMDB_PROXY="${TMDB_PROXY-http://127.0.0.1:10808}" bun backfill_region.js || true
TMDB_KEY="${TMDB_KEY:-}" TMDB_PROXY="${TMDB_PROXY-http://127.0.0.1:10808}" bun enrich_trending.js || true

echo "== rotating media health sample =="
node check_catalog.mjs || echo "Health check unavailable, keeping previous results"
echo "== rebuild site =="
if [ -n "${GITHUB_ACTIONS:-}" ]; then
  curl -fsS --max-time 25 --max-filesize 12000000 https://app.khouzkhabar.cv/data-index.js -o .tmp-previous.download &&
    grep -q '^window.LIB_INDEX=' .tmp-previous.download &&
    mv .tmp-previous.download .tmp-previous.js || echo "No previous live index, using bundled data"
fi
PREVIEW_LIMIT="${PREVIEW_LIMIT:-100}" TRANSLATE_LIMIT="${TRANSLATE_LIMIT:-100}" bun build_site.js
if [ "${BUILD_APK:-0}" = "1" ]; then
  echo "== rebuild apk =="
  (cd android && ./gradlew assembleDebug)
fi

if [ "${NO_DEPLOY:-0}" = "1" ]; then
  echo "== deploy skipped (NO_DEPLOY=1) =="
else
  echo "== deploy =="
  wrangler pages deploy site --project-name mylib-site
fi

echo "== done =="
