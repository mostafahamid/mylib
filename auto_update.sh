#!/usr/bin/env bash
# One entry point for the automatic update. Safe to run from Task Scheduler or cron.
#   auto_update.sh            quick refresh + deploy (new titles in about a minute)
#   FULL=1 auto_update.sh     also run the slow full source crawl
# Logs go to update.log; only one run at a time.
set -uo pipefail
cd "$(dirname "$0")"

LOG="update.log"
LOCK=".update.lock"

# TMDB key for posters/overviews of new titles. Keep it in .tmdb_key (ignored by git).
if [ -z "${TMDB_KEY:-}" ] && [ -f .tmdb_key ]; then
  TMDB_KEY="$(tr -d '\r\n' < .tmdb_key)"
  export TMDB_KEY
fi

if [ -f "$LOCK" ]; then
  pid="$(cat "$LOCK" 2>/dev/null || true)"
  if [ -n "$pid" ] && kill -0 "$pid" 2>/dev/null; then
    echo "$(date -u +%Y-%m-%dT%H:%M:%SZ) already running (pid $pid)" >>"$LOG"
    exit 0
  fi
fi
echo $$ >"$LOCK"
trap 'rm -f "$LOCK"' EXIT

{
  echo
  echo "===== $(date -u +%Y-%m-%dT%H:%M:%SZ) start (FULL=${FULL:-0}) ====="
} >>"$LOG"

if [ "${FULL:-0}" = "1" ]; then
  QUICK=0 bash update_sources.sh >>"$LOG" 2>&1
else
  QUICK=1 bash update_sources.sh >>"$LOG" 2>&1
fi
code=$?

echo "$(date -u +%Y-%m-%dT%H:%M:%SZ) end, exit $code" >>"$LOG"
tail -n 4000 "$LOG" >"$LOG.tmp" && mv "$LOG.tmp" "$LOG"
exit "$code"
